"""Per-player detail from a decoded replay: builds, health, movement, deaths.

Everything here is keyed by the PlayerState's actor id, because channel numbers
are reused during a match. Players without data get empty results, never guesses.
"""
import math
import struct

from . import tags, tanks

TALENTS = "Gameplay.TalentTree."
COMPONENTS = "Gameplay.Components."
PLAYER_STATE = "BP_TyrPlayerState_C"
TAG_PROPERTY = "MinimalReplicationTags"
WRECK_WINDOW = 1.0  # seconds between a death and its wreck appearing


def capture_everything(decoder):
    """Ask the decoder to keep raw properties. Call before decode()."""
    decoder.CAPTURE_ALL_PROPS = True
    decoder.CAPTURE_PER_KEY = 10 ** 9


def read_tag_list(reader, table):
    """5-bit count, then per tag a validity bit and a packed index.
    None if the data doesn't fit that shape exactly."""
    try:
        names = []
        for _ in range(reader.read_bits_int(5)):
            valid, index = reader.read_bit(), reader.int_packed()
            if not valid or index not in table:
                return None
            names.append(table[index])
        return names if reader.at_end() else None
    except Exception:  # the decoder raises its own error type on short data
        return None


def split_build(names, tank):
    """Tag names -> (talents, components), without temporary in-match buffs."""
    prefix = f"{TALENTS}{tank}."
    talents = {n[len(prefix):] for n in names if tank and n.startswith(prefix)}
    components = {n[len(COMPONENTS):] for n in names if n.startswith(COMPONENTS)}
    return sorted(talents), sorted(c for c in components if "." not in c)


def _tag_rows(state):
    """The property has a name in one group and only a number in another."""
    names = {TAG_PROPERTY}
    for path, group in state.groups_by_path.items():
        if path.endswith(".TyrAbilitySystemComponent"):
            names |= {f"handle{h}" for h, n in group["fields"].items() if n == TAG_PROPERTY}
    for (cls, prop), rows in state.raw_prop_samples.items():
        if cls.endswith("AbilitySystemComponent") and prop in names:
            yield from rows


def collect_tags(decoder, state, table):
    found = {}
    for _, _, actor, bits, payload in _tag_rows(state):
        names = read_tag_list(decoder.BitReader(payload, bits), table)
        if names:
            found.setdefault(actor, set()).update(names)
    return found


def collect_health(state):
    """actor -> [(seconds, health)], only where the value changed."""
    series = {}
    for t, _, actor, bits, payload in state.raw_prop_samples.get(
            ("TyrAttributeSetHealth", "CurrentValue"), []):
        value = struct.unpack("<f", payload)[0] if bits == 32 else math.nan
        if math.isfinite(value):
            points = series.setdefault(actor, [])
            if not points or points[-1][1] != round(value):
                points.append((round(t, 2), round(value)))
    return series


def collect_movement(decoder, state, pawns, step=1.0):
    """pawn -> [(seconds, x, y)] about once per `step`. Reads the raw property
    because the decoder's own list stops after 5000 points."""
    tracks = {}
    for (_, prop), rows in state.raw_prop_samples.items():
        if prop != "ReplicatedMovement":
            continue
        for t, _, actor, bits, payload in rows:
            if actor not in pawns:
                continue
            points = tracks.setdefault(actor, [])
            if points and t - points[-1][0] < step:
                continue
            moved = decoder.try_decode_rep_movement(payload, bits)
            if moved:
                x, y = moved[0]["loc"][:2]
                points.append((round(t, 1), round(x), round(y)))
    return tracks


def repair_links(decoder, state):
    """Game version 41548 renamed the component that says which tank a player
    drives, so the decoder finds no links there, and no killers either. Read the
    links from the raw values and work the deaths out again."""
    if state.avatar_links:
        return
    for (cls, prop), rows in state.raw_prop_samples.items():
        if prop == "AvatarActor" and cls.endswith("AbilitySystemComponent"):
            for t, _, carrier, bits, payload in rows:
                try:
                    state.avatar_links.append((round(t, 3), carrier, decoder.BitReader(payload, bits).int_packed()))
                except Exception:  # the decoder raises its own error type on short data
                    continue
    if state.avatar_links:
        state.avatar_links.sort()
        state.death_events = decoder.derive_death_events(state)


def wrecks(state):
    """[(seconds, class text, x, y)] for every destroyed tank that appeared."""
    found = []
    for opened in state.channel_opens:
        path = opened.get("archetypePath") or ""
        if "_Destroyed" in path and opened.get("location"):
            x, y = opened["location"][:2]
            if math.isfinite(x) and math.isfinite(y):
                found.append((opened["time"], path.rsplit("BP_", 1)[-1], round(x), round(y)))
    return found


def place_deaths(deaths, found, tank_of):
    """Give each death its wreck. The tank must match, and a wreck is used once.
    With an unknown tank, a wreck counts only if it is the only one nearby."""
    free, placed = list(found), []
    for death in sorted(deaths, key=lambda d: d["t"]):
        tank = tank_of.get(death["victim"])
        near = [w for w in free if abs(w[0] - death["t"]) <= WRECK_WINDOW]
        fits = [w for w in near if tank and w[1].startswith(tank)]
        if not tank and len(near) == 1:
            fits = near
        wreck = min(fits, key=lambda w: abs(w[0] - death["t"]), default=None)
        if wreck:
            free.remove(wreck)
        placed.append({"victim": death["victim"], "killer": death["killer"], "t": round(death["t"], 1),
                       "x": wreck and wreck[2], "y": wreck and wreck[3]})
    return placed


def collect(decoder, state, players):
    """Adds detail to each player dict and returns the list of deaths."""
    table = tags.tag_table(state)
    actor_of = {rec["name"]: rec["actorGuid"] for rec in state.player_identity.values()
                if rec.get("class") == PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
    pawns = {}
    for _, carrier, pawn in state.avatar_links:
        if pawn:
            pawns.setdefault(carrier, set()).add(pawn)
    tag_sets, health = collect_tags(decoder, state, table), collect_health(state)
    movement = collect_movement(decoder, state, set().union(*pawns.values()) if pawns else set())
    for player in players:
        actor = actor_of.get(player["name"])
        talents, components = split_build(tag_sets.get(actor, ()), player["tank"])
        player["talents"], player["components"] = talents, components
        player["health"] = health.get(actor, [])
        player["track"] = sorted(p for pawn in pawns.get(actor, ()) for p in movement.get(pawn, []))
    return place_deaths(state.death_events or [], wrecks(state), {p["name"]: p["tank"] for p in players})
