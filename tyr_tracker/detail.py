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
HEALTH_NOW = 3      # TyrAttributeSetHealth handle of current health (1 is the maximum)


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
    """actor -> [(seconds, health)], only where the value changed.

    The health attribute set replicates several attributes that are all named
    CurrentValue: handle 1 is the maximum (it grows when a talent or component
    raises it) and handle 3 is the health the tank has now. Reading every
    CurrentValue mixed the two, so each rise in maximum health looked like a hit,
    so only handle 3 is read when handles are known."""
    series = {}
    handled = getattr(state, "handle_rows", None) or {}
    rows = handled.get(("TyrAttributeSetHealth", HEALTH_NOW))
    if rows is None:
        rows = state.raw_prop_samples.get(("TyrAttributeSetHealth", "CurrentValue"), [])
    for t, _, actor, bits, payload in (r[:5] for r in rows):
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


def fill_missing_tanks(state, players, skip=()):
    """Fill missing player tanks from their pawn's blueprint archetypePath.

    Some matches omit VehicleTag on PlayerState/PlayerRecord (e.g. Drone/Kestrel
    in no-scoreboard replays). Only fills when every recognized pawn for that
    player agrees on a single known codename; never overrides an existing tank
    or any player in `skip`. Returns how many players were filled."""
    missing = [p for p in players if p["tank"] is None and p["name"] not in skip]
    if not missing or not getattr(state, "avatar_links", None):
        return 0
    actor_of = {rec["name"]: rec["actorGuid"] for rec in state.player_identity.values()
                if rec.get("class") == PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
    arch_of = {o["actorGuid"]: o.get("archetypePath") for o in (getattr(state, "channel_opens", None) or ())
               if o.get("actorGuid") is not None}
    pawns = {}
    for _, carrier, pawn in state.avatar_links:
        if pawn:
            pawns.setdefault(carrier, set()).add(pawn)
    filled = 0
    for player in missing:
        actor = actor_of.get(player["name"])
        found = {code for pawn in pawns.get(actor, ())
                 if (code := tanks.codename_from_archetype(arch_of.get(pawn)))}
        if len(found) == 1:
            player["tank"] = found.pop()
            filled += 1
    return filled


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


# --- Shells, running stats, team counts and the match phase -----------------------

AMMO = "Gameplay.Ammunition.Type."
AMMO_PROPERTY = "AmmunitionTagContainer"


def read_ammo_slots(reader, table):
    """A replicated array of shell slots: packed slot count, then per changed slot its
    handle (slot + 1), inner property handles each with a bit size and a payload of one
    flag bit and a packed tag index, a 0 ending the slot, and a 0 ending the array.
    Slot 0 is the standard shell, which never changes and so is never sent.
    Returns (count, {slot: shell}) or None if the data doesn't fit that shape exactly."""
    try:
        count, slots = reader.int_packed(), {}
        while True:
            handle = reader.int_packed()
            if handle == 0:
                break
            while True:
                inner = reader.int_packed()
                if inner == 0:
                    break
                size, start = reader.int_packed(), reader.pos
                reader.read_bit()
                name = table.get(reader.int_packed(), "")
                if reader.pos - start != size or not name.startswith(AMMO):
                    return None
                slots[handle - 1] = name[len(AMMO):]
        return (count, slots) if reader.at_end() else None
    except Exception:  # the decoder raises its own error type on short data
        return None


def collect_shells(decoder, state, table):
    """PlayerState actor -> its chosen shells in slot order (the standard shell left out)."""
    found = {}
    for (cls, prop), rows in state.raw_prop_samples.items():
        if cls != PLAYER_STATE or prop != AMMO_PROPERTY:
            continue
        for _, _, actor, bits, payload in sorted(rows, key=lambda r: r[0]):
            read = read_ammo_slots(decoder.BitReader(payload, bits), table)
            if read:
                count, slots = read
                mine = found.setdefault(actor, {})
                mine.update(slots)
                for slot in [s for s in mine if s >= count]:
                    del mine[slot]
    return {actor: [slots[s] for s in sorted(slots)] for actor, slots in found.items() if slots}


def read_tag_stacks(decoder, payload, bits, table, prefix):
    """One change to a replicated tag-stack list (StatTags, TeamTags): a flag bit, four
    32-bit numbers (two replication keys, how many entries were removed, how many
    changed), the removed entries' ids, then per changed entry its id and the entry:
    a few bits, a packed tag index padded to 32 bits, a 32-bit count and 8 more bits.
    Returns (removed ids, [(id, tag, count)]) or None if it doesn't fit exactly."""
    try:
        reader = decoder.BitReader(payload, bits)
        reader.read_bit()
        _, _, removed, changed = (reader.read_bits_int(32) for _ in range(4))
        if removed > 64 or changed > 64:
            return None
        gone = [reader.read_bits_int(32) for _ in range(removed)]
        if changed == 0:
            return (gone, []) if reader.at_end() else None
        left = bits - reader.pos
        if left % changed:
            return None
        size, items = left // changed - 32, []
        for _ in range(changed):
            entry_id = reader.read_bits_int(32)
            start = reader.pos
            lead = size - 72  # the bits before the tag differ between lists
            reader.pos = start + lead
            tag = table.get(reader.int_packed(), "")
            if lead >= 0 and tag.startswith(prefix) and reader.pos <= start + lead + 32:
                reader.pos = start + lead + 32
                value = reader.read_bits_int(32)
                items.append((entry_id, tag[len(prefix):], value - (1 << 32) if value >= 1 << 31 else value))
                reader.pos = start + size
            else:
                return None
        return (gone, items) if reader.at_end() else None
    except Exception:  # the decoder raises its own error type on short data
        return None


PLAYER_RECORD = "BP_PlayerRecord_C"
STAT = "Gameplay.Stats."
# Running totals the game sends each player, and the scoreboard column each one is.
STATS = {"Damage": "damage", "DamageTaken": "damage_taken", "Blocked": "blocked",
         "AssistDamage": "assist", "Destroyed": "kills"}
SERIES_POINTS = 120


def collect_stats(decoder, state, table):
    """Player name -> [(seconds, {column: running total})], one point per change.
    A total the game never sent is still 0 for a player it sent others for."""
    name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
               if rec.get("class") == PLAYER_RECORD and rec.get("name") and rec.get("actorGuid") is not None}
    out, totals, ids = {}, {}, {}
    for t, _, actor, _, bits, payload in state.event_rpcs.get("StatTags", ()):
        name = name_of.get(actor)
        read = read_tag_stacks(decoder, payload, bits, table, STAT) if name else None
        if not read:
            continue
        mine = totals.setdefault(name, dict.fromkeys(STATS.values(), 0))
        for gone in read[0]:
            if ids.get((name, gone)) in mine:
                mine[ids[(name, gone)]] = 0
        for entry, stat, value in read[1]:
            if stat in STATS:
                ids[(name, entry)] = STATS[stat]
                mine[STATS[stat]] = value
        out.setdefault(name, []).append((round(t, 2), dict(mine)))
    return out


def downsample(points, most=SERIES_POINTS):
    """At most `most` points, evenly spread, always keeping the first and the last."""
    if len(points) <= most:
        return list(points)
    step = (len(points) - 1) / (most - 1)
    return [points[round(i * step)] for i in range(most)]


def collect_team_counts(decoder, state, table):
    """Team -> [(seconds, tanks still in play)], from the team's PlayerCount score.
    When the game removes the count entirely, the team has none left."""
    team_of = {actor: info.get("teamId") for actor, info in state.team_info.items()}
    out, ids = {}, {}
    for t, _, actor, _, bits, payload in state.event_rpcs.get("TeamTags", ()):
        team = team_of.get(actor)
        read = read_tag_stacks(decoder, payload, bits, table, "Gameplay.Score.") if team in (0, 1) else None
        if not read:
            continue
        line = out.setdefault(team, [])
        for gone in read[0]:
            if ids.get((team, gone)) == "PlayerCount":
                line.append((round(t, 2), 0))
        for entry, tag, value in read[1]:
            ids[(team, entry)] = tag
            if tag == "PlayerCount":
                line.append((round(t, 2), value))
    return out


MATCH_PHASE = ("BP_TyrGameState_C", "CurrentMatchPhase")
PLAYING = 3  # phases 1 and 2 are the countdown before the tanks may move


def phase_start(state):
    """Seconds into the replay when the match proper began, or None."""
    for t, _, _, bits, payload in sorted(state.raw_prop_samples.get(MATCH_PHASE, ()), key=lambda r: r[0]):
        if 0 < bits <= 8 and payload and payload[0] & ((1 << bits) - 1) == PLAYING:
            return round(t, 2)
    return None


def add_extras(decoder, state, match):
    """Shells and damage taken for every player, scoreboard numbers from the running
    totals when the replay has no scoreboard, and the match-wide timelines.
    Returns {name: [(seconds, totals)]} for every player the totals were sent for."""
    table = tags.tag_table(state)
    actor_of = {rec["name"]: rec["actorGuid"] for rec in state.player_identity.values()
                if rec.get("class") == PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
    shells, stats = collect_shells(decoder, state, table), collect_stats(decoder, state, table)
    for player in match["players"]:
        player["shells"] = shells.get(actor_of.get(player["name"]), [])
        final = stats[player["name"]][-1][1] if stats.get(player["name"]) else {}
        player["damage_taken"] = final.get("damage_taken")
        if not state.endgame_stats:  # the totals when the replay stopped
            for column in ("kills", "damage", "blocked", "assist"):
                if player[column] is None:
                    player[column] = final.get(column)
    match["phase_start"] = phase_start(state)
    match["team_alive"] = {team: [list(p) for p in line] for team, line in collect_team_counts(decoder, state, table).items()}
    match["telemetry"] = collect_telemetry(decoder, state, match, table)
    from . import damage, spotting  # spotting after the timelines it reads
    match["telemetry"]["spotting"] = spotting.collect(stats, match)
    match["telemetry"]["damage_log"] = damage.log(stats)
    from . import replay_state  # energy, the recorder's shots, effective stats, cues, driving state, aim, clock
    extra, match["series"] = replay_state.collect(decoder, state, match, table)
    match["telemetry"].update(extra)
    return stats


# --- Verified replay telemetry: latency, spotting, modules, zones, callouts, team HP ---

ZONE_CLASSES = {
    "BP_HealZone_C": "heal",
    "BP_AmmunitionZone_C": "ammo",
    "BP_AbilityResourceZone_C": "ability",
}
PING_PREFIX = "Gameplay.Ping."
DISABLE_TAGS = {"track": "Gameplay.Module.Track.Damaged", "gun": "Gameplay.Module.Gun.Damaged",
                "engine": "Gameplay.Module.Engine.Damaged", "ability": "Gameplay.Module.Ability.Suppressed"}
PLAYER_EVENT_TAGS = {
    "reloads": "Ammunition.Cooldown",
    "abilities": "Ability.CommanderAbility.Cooldown",
    "track_breaks": "Gameplay.Module.Track.Damaged",
    "gun_breaks": "Gameplay.Module.Gun.Damaged",
    "fires": "Gameplay.Module.Fire.Damaged",
    "flips": "Ability.AutoFlip.IsFlipped",
}


def collect_pings(state, name_of):
    """Player name -> {min, avg, max, samples} in ms from CompressedPing (UE uint8 * 4)."""
    raw = {}
    for _, _, actor, bits, payload in state.raw_prop_samples.get((PLAYER_STATE, "CompressedPing"), ()):
        name = name_of.get(actor)
        if name and bits == 8 and payload:
            raw.setdefault(name, []).append(payload[0] * 4)
    return {name: {"min": min(vals), "avg": round(sum(vals) / len(vals), 1), "max": max(vals), "samples": len(vals)}
            for name, vals in sorted(raw.items())}


def collect_disconnects(state, rec_name_of, deaths):
    """Players whose ConnectionState transitioned to 2 (disconnected), noting if alive."""
    died_at = {}
    for d in deaths:
        died_at.setdefault(d["victim"], d["t"])
    seen, out = set(), []
    for t, _, actor, bits, payload in sorted(
            state.raw_prop_samples.get((PLAYER_RECORD, "ConnectionState"), ()), key=lambda r: r[0]):
        if not payload or not (0 < bits <= 8):
            continue
        val = payload[0] & ((1 << bits) - 1)
        name = rec_name_of.get(actor)
        if val == 2 and name and name not in seen:
            seen.add(name)
            died = died_at.get(name)
            out.append({"player": name, "t": round(t, 1), "alive": died is None or t < died - 0.5})
    return out


def collect_ping_wheel(decoder, state, table, name_of):
    """[{t, player, tag}] for ping wheel callouts (Core, Caution, Enemy, Help.Self...)."""
    by_actor = {}
    for t, _, actor, bits, payload in state.raw_prop_samples.get(("BP_TyrPingWheelActor_C", "PingTag"), ()):
        try:
            reader = decoder.BitReader(payload, bits)
            reader.read_bit()
            name = table.get(reader.int_packed(), "")
        except Exception:
            continue
        if name.startswith(PING_PREFIX):
            by_actor.setdefault(actor, []).append((round(t, 1), name[len(PING_PREFIX):]))
    senders = {}
    for t, _, actor, bits, payload in state.raw_prop_samples.get(("BP_TyrPingWheelActor_C", "InstigatorPlayerState"), ()):
        try:
            guid = decoder.BitReader(payload, bits).int_packed()
        except Exception:
            continue
        if guid in name_of:
            senders.setdefault(actor, []).append((t, name_of[guid]))
    for actor in senders:
        senders[actor].sort()
    out = []
    for actor, entries in by_actor.items():
        actor_senders = senders.get(actor, ())
        for t, tag in entries:
            who = next((nm for st, nm in reversed(actor_senders) if st <= t + 0.5), None)
            out.append({"t": t, "player": who, "tag": tag})
    return sorted(out, key=lambda x: (x["t"], x["tag"]))


# Zones, deployables and projectiles decode at 1/100 scale through the decoder's movement
# reader (tanks decode at full scale): ForcePush [350, 305] opens at [34969, 30487] cm.
# A channel-open location is exact, so it wins when there is one.
NON_PAWN_SCALE = 100


def _scaled_move(decoder, payload, bits):
    moved = decoder.try_decode_rep_movement(payload, bits)
    if not moved:
        return None
    m = moved[0]
    loc = m.get("loc") or ()
    if len(loc) < 2 or not all(math.isfinite(v) for v in loc[:2]):
        return None
    x, y = round(loc[0] * NON_PAWN_SCALE), round(loc[1] * NON_PAWN_SCALE)
    z = round(loc[2] * NON_PAWN_SCALE) if len(loc) >= 3 and math.isfinite(loc[2]) else None
    vel = m.get("vel")
    if vel and len(vel) >= 3 and all(math.isfinite(v) for v in vel[:3]):
        vel = (float(vel[0]), float(vel[1]), float(vel[2]))
    else:
        vel = None
    rot = m.get("rot")
    if rot and len(rot) >= 2 and all(math.isfinite(v) for v in rot[:2]):
        # Normalize UE 0..360 pitch to -180..180 for intuitive uphill/downhill angles.
        pitch = ((float(rot[0]) + 180.0) % 360.0) - 180.0
        yaw = float(rot[1]) % 360.0
        rot = (pitch, yaw)
    else:
        rot = None
    return (x, y, z, vel, rot)


def _scaled_xy(decoder, payload, bits):
    moved = _scaled_move(decoder, payload, bits)
    return (moved[0], moved[1]) if moved else None


def _open_xyz(opened):
    loc = opened.get("location")
    if not loc or not all(math.isfinite(v) for v in loc[:2]):
        return None
    z = round(loc[2]) if len(loc) >= 3 and math.isfinite(loc[2]) else None
    return (round(loc[0]), round(loc[1]), z)


def _open_xy(opened):
    xyz = _open_xyz(opened)
    return (xyz[0], xyz[1]) if xyz else None


def collect_zone_sites(decoder, state):
    """{actor: (kind, x, y)} for every Heal, Ammo and Ability zone on the map, used or not.
    They are level actors without an open location, so their movement is scaled up."""
    sites = {}
    for cls, kind in ZONE_CLASSES.items():
        for _, _, actor, bits, payload in state.raw_prop_samples.get((cls, "ReplicatedMovement"), ()):
            if actor not in sites:
                xy = _scaled_xy(decoder, payload, bits)
                if xy:
                    sites[actor] = (kind, *xy)
    return sites


def collect_zone_events(decoder, state, sites=None):
    """[{t, kind, x, y, ready}] when a Heal, Ammo or Ability zone is taken and starts to recharge, and
    when it was ready again (None if the replay ends first)."""
    sites = collect_zone_sites(decoder, state) if sites is None else sites
    out = []
    for cls, kind in ZONE_CLASSES.items():
        on_cd, last = {}, {}
        for t, _, actor, bits, payload in sorted(
                state.raw_prop_samples.get((cls, "bIsOnCooldown"), ()), key=lambda r: r[0]):
            if not payload or not (0 < bits <= 8):
                continue
            active = bool(payload[0] & 1)
            prev = on_cd.get(actor, False)
            on_cd[actor] = active
            if active and not prev:
                site = sites.get(actor)
                last[actor] = {"t": round(t, 1), "kind": kind, "x": site[1] if site else None, "y": site[2] if site else None, "ready": None}
                out.append(last[actor])
            elif prev and not active and actor in last:
                last[actor]["ready"] = round(t, 1)
    return sorted(out, key=lambda x: (x["t"], x["kind"]))


def collect_zone_captures(state, sites):
    """[{kind, x, y, done, points: [[t, seconds left], ...]}]: every time a tank sat on a zone to take it.
    The zone counts down from 10 while somebody is on it, jumps to 0 when they leave, and stops just
    below 0 when it is taken. Only the points where the pace changes are kept."""
    out = []
    for cls, kind in ZONE_CLASSES.items():
        by_actor = {}
        for t, _, actor, bits, payload in sorted(state.raw_prop_samples.get((cls, "CurrentCaptureTimer"), ()), key=lambda r: r[0]):
            if bits == 64 and len(payload) >= 8:
                left = struct.unpack("<d", bytes(payload[:8]))[0]
                if math.isfinite(left) and -1 <= left <= 60:
                    by_actor.setdefault(actor, []).append((t, left))
        for actor, rows in by_actor.items():
            site, run = sites.get(actor), []
            if not site:
                continue

            def close(done):
                if len(run) > 1:
                    points = [run[0]]
                    for k in range(1, len(run) - 1):   # the line from the last kept point to the next row misses this one
                        (t0, v0), (t1, v1), (t2, v2) = points[-1], run[k], run[k + 1]
                        if abs(v0 + (v2 - v0) * (t1 - t0) / ((t2 - t0) or 1) - v1) > 0.25:
                            points.append(run[k])
                    points.append(run[-1])
                    out.append({"kind": kind, "x": site[1], "y": site[2], "done": done, "points": [[round(t, 1), round(max(0.0, v), 1)] for t, v in points]})
                run.clear()
            for t, left in rows:
                if left <= 0:   # taken (it had run down) or left early (it jumped here)
                    done = bool(run) and run[-1][1] < 0.6
                    if run:
                        run.append((t, 0.0 if done else run[-1][1]))
                    close(done)
                elif run and left > run[-1][1] + 1:   # started again
                    close(False)
                    run.append((t, left))
                else:
                    run.append((t, left))
            close(False)
    return sorted(out, key=lambda c: (c["points"][0][0], c["kind"]))


def _edge_stats(seq, tag_name, end):
    on, start, count, total, first = False, None, 0, 0.0, None
    for t, s in seq:
        has = tag_name in s
        if has and not on:
            on, start, count = True, t, count + 1
            if first is None:
                first = round(t, 1)
        elif not has and on:
            on = False
            total += max(0.0, t - start)
    if on and start is not None:
        total += max(0.0, end - start)
    return count, round(total, 1), first


def _tag_sequences(decoder, state, table, name_of):
    """Player name -> [(seconds, {tag names})] from MinimalReplicationTags, in time order."""
    seq_by_player = {}
    for t, _, actor, bits, payload in sorted(_tag_rows(state), key=lambda r: r[0]):
        name = name_of.get(actor)
        if not name:
            continue
        names = read_tag_list(decoder.BitReader(payload, bits), table)
        if names is None:
            continue
        seq_by_player.setdefault(name, []).append((t, set(names)))
    return seq_by_player


def _windows(seq, tag_name, end):
    """[[start, end], ...] while the tag is present; an open window ends at `end`."""
    out, start = [], None
    for t, s in seq:
        if tag_name in s and start is None:
            start = t
        elif tag_name not in s and start is not None:
            out.append([round(start, 1), round(t, 1)])
            start = None
    if start is not None and end is not None and end > start:
        out.append([round(start, 1), round(end, 1)])
    return out


def collect_player_events(decoder, state, table, name_of, deaths, duration_s, seq_by_player=None):
    """Per-player tag transition counts from MinimalReplicationTags: spotting duration,
    first spot, reloads, commander abilities, track/gun breaks, fires and flips."""
    died_at = {}
    for d in deaths:
        died_at.setdefault(d["victim"], d["t"])
    if seq_by_player is None:
        seq_by_player = _tag_sequences(decoder, state, table, name_of)
    out = {}
    for name, seq in sorted(seq_by_player.items()):
        alive_end = died_at.get(name, duration_s or seq[-1][0])
        sp_n, sp_s, sp_first = _edge_stats(seq, "Gameplay.Vision.Spotted", alive_end)
        entry = {"spotted_count": sp_n, "spotted_s": sp_s, "first_spotted_s": sp_first,
                 "alive_s": round(alive_end, 1) if alive_end is not None else None}
        for field, tag_name in PLAYER_EVENT_TAGS.items():
            entry[field] = _edge_stats(seq, tag_name, alive_end)[0]
        out[name] = entry
    return out


def collect_timelines(seq_by_player, deaths, duration_s):
    """Player name -> {spotted: [[start, end]], abilities: [start], reloads: [start]}: when
    the game marked the tank spotted, and when its ability and gun went on cooldown (a
    reload starts when a shell is fired). Like the counts, never sent for the recorder."""
    died_at = {}
    for d in deaths:
        died_at.setdefault(d["victim"], d["t"])
    out = {}
    for name, seq in sorted(seq_by_player.items()):
        end = died_at.get(name, duration_s or seq[-1][0])
        line = {"spotted": _windows(seq, "Gameplay.Vision.Spotted", end),
                "abilities": [w[0] for w in _windows(seq, PLAYER_EVENT_TAGS["abilities"], end)],
                "reloads": [w[0] for w in _windows(seq, PLAYER_EVENT_TAGS["reloads"], end)]}
        # Seen through a proxy rather than a tank's own sight, and modules knocked out.
        proxy = _windows(seq, "Gameplay.Vision.ProxySpotted", end)
        disabled = {kind: ws for kind, tag in DISABLE_TAGS.items() for ws in [_windows(seq, tag, end)] if ws}
        if proxy:
            line["proxy"] = proxy
        if disabled:
            line["disabled"] = disabled
        if any(line.values()):
            out[name] = line
    return out


def collect_team_health(state):
    """{team_id: [[t, hp], ...]} from TyrTeamPublicInfo.CurrentTeamHealth, downsampled."""
    out = {}
    for info in (state.team_info or {}).values():
        team = info.get("teamId")
        pts = info.get("health") or []
        if team in (0, 1) and pts:
            out[str(team)] = [[round(t, 1), round(hp)] for t, hp in downsample(pts)]
    return out


# Ability actors. BP_ForcePush_C is Helio's Repulsor bubble: its Instigator is a Helio
# pawn (class BP_SlowZone_C, codename Slow) and its Duration is 15 s, as GameData says.
# BP_SmokeWall_C is Tricera's (Sentinel) smoke screen: it tears off 25 s after it opens,
# Tricera's AbilityDuration, and names no instigator.
# BP_LaunchRamp_C is Ranger's ramp. Its yaw is the way it throws tanks. It goes quiet
# ("Dormancy") within half a second but stays until it is destroyed, as does
# BP_EngineerWall_C, Rook's wall. Both can be placed any number of times.
DEPLOYABLE_CLASSES = {
    "BP_AbilityBush_C": "bush",
    "BP_SmokeWall_C": "smoke",
    "BP_ForcePush_C": "bubble",
    "BP_BurnMortarBomb_C": "mortar",
    "BP_SpottingShellPulse_C": "spot_pulse",
    "BP_LaunchRamp_C": "ramp",
    "BP_EngineerWall_C": "wall",
}
STAYS = {"ramp", "wall", "bush"}   # goes quiet but stays until the game destroys it, and may be sent more than once
BUILT = {"ramp": ("BP_LaunchRamp_C", "Ranger"), "wall": ("BP_EngineerWall_C", "Wall")}   # what stays, and who builds it
SMOKE_OWNER = "Sentinel"
SMOKE_REACH = 15000  # cm; with two or more Tricera alive, a wall goes to one only this close and twice as close as the next


def collect_titles(decoder, state, table, rec_name_of):
    """Player name -> {title, mastery} from BP_PlayerRecord_C."""
    out = {}
    for _, _, actor, bits, payload in state.raw_prop_samples.get((PLAYER_RECORD, "PlayerTitle"), ()):
        name = rec_name_of.get(actor)
        if not name:
            continue
        try:
            reader = decoder.BitReader(payload, bits)
            reader.read_bit()
            tag = table.get(reader.int_packed(), "")
        except Exception:
            continue
        if tag:
            out.setdefault(name, {})["title"] = tag.rsplit(".", 1)[-1]
    for _, _, actor, bits, payload in state.raw_prop_samples.get((PLAYER_RECORD, "PlayerTitleMasteryLevel"), ()):
        name = rec_name_of.get(actor)
        if name and bits == 32 and len(payload) == 4:
            level = struct.unpack("<i", payload)[0]
            if 0 < level < 1000:
                out.setdefault(name, {})["mastery"] = level
    return out


def _fstring(payload):
    """Decode an Unreal FString (UTF-8 positive length, UTF-16LE negative length)."""
    if len(payload) < 4:
        return None
    length = struct.unpack("<i", payload[:4])[0]
    if length == 0:
        return ""
    if length > 0 and 4 + length <= len(payload):
        text = payload[4:4 + length].rstrip(b"\x00").decode("utf-8", "replace")
    elif length < 0 and 4 + (-length) * 2 <= len(payload):
        text = payload[4:4 + (-length) * 2].decode("utf-16-le", "replace").rstrip("\x00")
    else:
        return None
    # Remove any lone surrogate code units and trim whitespace.
    cleaned = "".join(ch for ch in text if not (0xD800 <= ord(ch) <= 0xDFFF)).strip()
    return cleaned[:64] if cleaned else None


def collect_clans(state, rec_name_of):
    """Player name -> clan name from BP_PlayerRecord_C.PlayerClan."""
    out = {}
    for _, _, actor, _, payload in state.raw_prop_samples.get((PLAYER_RECORD, "PlayerClan"), ()):
        name = rec_name_of.get(actor)
        if not name:
            continue
        clan = _fstring(payload)
        if clan:
            out[name] = clan
    return out


CUE_TAG_OFFSET = 18  # bit offset of the packed GameplayCue tag index in both Cue RPCs
CUE_RPCS = ("NetMulticast_InvokeGameplayCueExecuted_WithParams", "NetMulticast_InvokeGameplayCueAdded_WithParams")


def _cue_tag(decoder, payload, bits, table):
    if bits < CUE_TAG_OFFSET + 2:
        return None
    try:
        reader = decoder.BitReader(payload, bits)
        reader.pos = CUE_TAG_OFFSET
        return table.get(reader.int_packed())
    except Exception:
        return None


def collect_cues(decoder, state, table, name_of, pawn_of):
    """Exact gameplay cues from NetMulticast_InvokeGameplayCue{Executed,Added}_WithParams.
    Covers every player (including the recorder): exact gunshots (Vehicle.Fire), ability
    cues, track damage/breaks, vehicle impacts, ammo pickups, and triggered components."""
    fires, ability_cues, track_hits, impacts = [], [], [], []
    comp_triggers = {}
    pickup_times = []
    rpcs = getattr(state, "event_rpcs", None) or {}
    for rpc in CUE_RPCS:
        for t, _, actor, _, bits, payload in rpcs.get(rpc, ()):
            tag = _cue_tag(decoder, payload, bits, table)
            if not tag or tag == "GameplayCue.Vehicle.Scraping":
                continue
            who = name_of.get(actor) or pawn_of.get(actor)
            ts = round(t, 2)
            if tag == "GameplayCue.Vehicle.Fire":
                fires.append([ts, who])
            elif tag == "GameplayCue.Vehicle.Impact":
                impacts.append([ts, who])
            elif tag == "GameplayCue.Pickup.Ammo":
                pickup_times.append(ts)
            elif tag.startswith("GameplayCue.CommanderAbilities."):
                ability_cues.append([ts, who, tag.removeprefix("GameplayCue.CommanderAbilities.")])
            elif tag.startswith("GameplayCue.Module.Track."):
                track_hits.append([ts, who, tag.rsplit(".", 1)[-1].lower()])
            elif tag.startswith("GameplayCue.Components.") and who:
                comp = tag.removeprefix("GameplayCue.Components.")
                counts = comp_triggers.setdefault(who, {})
                counts[comp] = counts.get(comp, 0) + 1
    # Collapse per-team simultaneous Pickup.Ammo cues (all teammates fire within ~1 s) into waves.
    pickup_waves = []
    for ts in sorted(pickup_times):
        if pickup_waves and ts - pickup_waves[-1][0] <= 1.5:
            pickup_waves[-1][1] += 1
        else:
            pickup_waves.append([ts, 1])
    if not any((fires, ability_cues, track_hits, impacts, comp_triggers, pickup_waves)):
        return {}
    fires.sort(key=lambda x: (x[0], x[1] or ""))
    ability_cues.sort(key=lambda x: (x[0], x[1] or "", x[2]))
    track_hits.sort(key=lambda x: (x[0], x[1] or "", x[2]))
    impacts.sort(key=lambda x: (x[0], x[1] or ""))
    return {
        "fires": fires[:600],
        "ability_cues": ability_cues[:200],
        "track_hits": track_hits[:200],
        "impacts": impacts[:200],
        "pickup_waves": pickup_waves,
        "component_triggers": comp_triggers,
    }


def collect_capture_zones(state):
    """Base capture zone summaries from BP_CaptureZone_C (team, max points, events)."""
    by_actor = {}
    for prop in ("PubTeamID", "CapturePoints", "NumAllies", "NumEnemies"):
        for t, _, actor, bits, payload in state.raw_prop_samples.get(("BP_CaptureZone_C", prop), ()):
            if bits != 32 or len(payload) != 4:
                continue
            val = struct.unpack("<i", payload)[0]
            entry = by_actor.setdefault(actor, {"team": None, "max_points": 0, "events": []})
            if prop == "PubTeamID":
                entry["team"] = val
            else:
                if prop == "CapturePoints":
                    entry["max_points"] = max(entry["max_points"], val)
                entry["events"].append([round(t, 1), prop, val])
    out = []
    for entry in by_actor.values():
        entry["events"].sort()
        entry["events"] = entry["events"][:60]
        if entry["team"] is not None or entry["events"]:
            out.append(entry)
    return sorted(out, key=lambda z: (z["team"] if z["team"] is not None else 9, -z["max_points"]))


def collect_blocked_messages(state):
    """Timestamps of BroadcastBlockedMessage RPCs (shell bounces/blocks)."""
    rows = (getattr(state, "event_rpcs", None) or {}).get("BroadcastBlockedMessage") or ()
    # Deduplicate pooled bursts fired in the exact same frame.
    times = sorted({round(r[0], 2) for r in rows})
    return times[:200]


def _guid(decoder, payload, bits):
    try:
        return decoder.BitReader(payload, bits).int_packed()
    except Exception:  # the decoder raises its own error type on short data
        return None


def _rows_by_actor(state, cls, prop):
    found = {}
    for row in state.raw_prop_samples.get((cls, prop), ()):
        found.setdefault(row[2], []).append(row)
    for rows in found.values():
        rows.sort(key=lambda r: r[0])
    return found


def _closes_by_actor(state):
    found = {}
    for closed in getattr(state, "channel_closes", None) or ():
        found.setdefault(closed.get("actorGuid"), []).append(closed)
    for rows in found.values():
        rows.sort(key=lambda c: c["time"])
    return found


def _opens(state, prefix):
    """(class, open) for every channel opened for an archetype whose class starts with prefix."""
    for opened in getattr(state, "channel_opens", None) or ():
        cls = (opened.get("archetypePath") or "").removeprefix("Default__")
        if cls.startswith(prefix):
            yield cls, opened


def _who(decoder, rows, t0, t1, pawn_of, name_of):
    """The player a nonzero Instigator or Owner sent between t0 and t1 points to."""
    for t, _, _, bits, payload in rows:
        if t0 - 0.2 <= t <= t1:
            guid = _guid(decoder, payload, bits)
            if guid and (guid in pawn_of or guid in name_of):
                return pawn_of.get(guid) or name_of.get(guid)
    return None


def _position(track, t, gap=3.0):
    """Where a [(t, x, y)] track was at t, straight between samples, None across a gap."""
    before = after = None
    for q in track:
        if q[0] <= t:
            before = q
        else:
            after = q
            break
    if before and after and after[0] - before[0] <= gap:
        f = (t - before[0]) / (after[0] - before[0])
        return before[1] + (after[1] - before[1]) * f, before[2] + (after[2] - before[2]) * f
    near = before if before and t - before[0] <= 1.0 else after if after and after[0] - t <= 1.0 else None
    return (near[1], near[2]) if near else None


def _nearest(players, t, x, y, keep=lambda p: True, died=None):
    """[(distance cm, name)] of tanks alive at t, nearest first."""
    out = []
    for p in players:
        if not keep(p) or (died and died.get(p["name"], math.inf) < t):
            continue
        at = _position(p.get("track") or (), t)
        if at:
            out.append((math.hypot(at[0] - x, at[1] - y), p["name"]))
    return sorted(out)


def _double(payload, bits):
    if bits == 64 and len(payload) == 8:
        value = struct.unpack("<d", payload)[0]
        return value if math.isfinite(value) else None
    return None


def _signed(degrees):
    """An angle as -180 to 180."""
    return (degrees + 180.0) % 360.0 - 180.0


def collect_abilities(decoder, state, name_of, pawn_of, players=(), deaths=()):
    """[{kind, t, end, x, y, player, likely}] for every ability actor the replay shows: Helio
    bubbles, Tricera smoke walls, Ark bushes, Pyre mortars, spotting pulses, Ranger ramps and
    Rook walls. A smoke wall also has `yaw`, the way it faces; the wall itself runs across that.
    A ramp has `yaw`, the way it launches, and a Rook wall the way it faces; both have `pitch`
    and `roll`, how they lie on the ground. end is None when unknown, or for a ramp or a wall
    when it stood to the end. A bush stands until it is burned; likely marks a smoke wall credited to the only Tricera near it,
    or a ramp or wall credited to the only tank alive on its team that builds them."""
    closes, died = _closes_by_actor(state), {}
    for d in deaths:
        died.setdefault(d["victim"], d["t"])
    by_cls = {cls: (_rows_by_actor(state, cls, "Instigator"), _rows_by_actor(state, cls, "Owner"),
                    _rows_by_actor(state, cls, "Duration"), _rows_by_actor(state, cls, "ReplicatedMovement"))
              for cls in DEPLOYABLE_CLASSES}
    built_teams, built = {kind: _rows_by_actor(state, cls, "TeamId") for kind, (cls, _) in BUILT.items()}, {}
    out = []
    for cls, opened in _opens(state, "BP_"):
        kind = DEPLOYABLE_CLASSES.get(cls)
        if not kind:
            continue
        instigators, owners, durations, moves = by_cls[cls]
        actor, t0 = opened.get("actorGuid"), opened["time"]
        xyz = _open_xyz(opened)
        if not xyz:
            mv = next((m for r in moves.get(actor, ()) if r[0] >= t0 - 0.1
                       for m in [_scaled_move(decoder, r[4], r[3])] if m), None)
            xyz = (mv[0], mv[1], mv[2]) if mv else None
        if not xyz:
            continue
        xy = (xyz[0], xyz[1])
        closed = next((c for c in closes.get(actor, ()) if c["time"] > t0), None)
        end = closed["time"] if closed and closed.get("reason") in ("Destroyed", "TearOff") else None
        if kind in STAYS:
            # The same one is sent again when something about it changes, such as a bush catching fire.
            old = built.get((kind, actor))
            if old and math.dist(old, xy) < 100:
                continue
            built[kind, actor] = xy
            end = next((c["time"] for c in closes.get(actor, ()) if c["time"] > t0 and c.get("reason") in ("Destroyed", "TearOff")), None)
        if kind == "bubble":
            length = next((v for r in durations.get(actor, ()) if abs(r[0] - t0) < 1
                           for v in [_double(r[4], r[3])] if v and 0 < v < 120), None)
            if length:
                end = t0 + length
        player = (_who(decoder, instigators.get(actor, ()), t0, t0 + 1, pawn_of, name_of)
                  or _who(decoder, owners.get(actor, ()), t0, t0 + 1, pawn_of, name_of))
        likely = False
        if not player and kind == "smoke":
            alive = [p["name"] for p in players if p.get("tank") == SMOKE_OWNER and died.get(p["name"], math.inf) >= t0]
            near = _nearest(players, t0, *xy, keep=lambda p: p.get("tank") == SMOKE_OWNER, died=died)
            if len(alive) == 1:
                player, likely = alive[0], True
            elif near and near[0][0] <= SMOKE_REACH and (len(near) == 1 or near[1][0] > 2 * near[0][0]):
                player, likely = near[0][1], True
        if not player and kind in BUILT:
            team = _team_int(built_teams[kind].get(actor, ()), t0, t0 + 1)
            alive = [p["name"] for p in players if p.get("tank") == BUILT[kind][1] and team is not None and p.get("team") == team
                     and died.get(p["name"], math.inf) >= t0]
            if len(alive) == 1:
                player, likely = alive[0], True
        entry = {"kind": kind, "t": round(t0, 1), "end": round(end, 1) if end else None,
                 "x": xy[0], "y": xy[1], "player": player, "likely": likely}
        if xyz[2] is not None:
            entry["z"] = xyz[2]
        turn = opened.get("rotation")
        if kind == "smoke" and turn and math.isfinite(turn[1]):
            entry["yaw"] = round(turn[1] % 360, 1)   # the way the wall faces, usually away from whoever placed it
        if kind in BUILT and turn and all(math.isfinite(v) for v in turn[:3]):
            entry.update(yaw=round(turn[1] % 360, 1), pitch=round(_signed(turn[0]), 1), roll=round(_signed(turn[2]), 1))
        out.append(entry)
    return sorted(out, key=lambda a: (a["t"], a["kind"], a["x"], a["y"]))


def collect_burns(decoder, state, name_of, pawn_of, abilities=()):
    """[{t, end, x, y, z, radius, player}]: the ground Pyre's Burn leaves scorched. radius is in cm. end is
    None for one still burning when the replay ends (Endless Scorch never goes out). Whoever fired the
    mortar that landed there is the player when the ground itself doesn't say."""
    cls = "BP_BurnZoneLingering_C"
    closes = _closes_by_actor(state)
    instigators, owners, radii = (_rows_by_actor(state, cls, p) for p in ("Instigator", "Owner", "ExplosionRadius"))
    out, sent = [], {}
    for _, opened in _opens(state, cls):
        actor, t0, xyz = opened.get("actorGuid"), opened["time"], _open_xyz(opened)
        if not xyz or (actor in sent and math.dist(sent[actor], xyz[:2]) < 100):
            continue
        sent[actor] = xyz[:2]
        end = next((c["time"] for c in closes.get(actor, ()) if c["time"] > t0 and c.get("reason") in ("Destroyed", "TearOff")), None)
        size = next((struct.unpack("<f", r[4])[0] for r in radii.get(actor, ()) if r[0] >= t0 - 0.2 and r[3] == 32 and len(r[4]) == 4), None)
        player = (_who(decoder, instigators.get(actor, ()), t0, t0 + 1, pawn_of, name_of)
                  or _who(decoder, owners.get(actor, ()), t0, t0 + 1, pawn_of, name_of))
        if not player:
            fired = [a for a in abilities if a["kind"] == "mortar" and a.get("player") and -8 <= a["t"] - t0 <= 0.2
                     and math.hypot(a["x"] - xyz[0], a["y"] - xyz[1]) < 300]
            player = fired[-1]["player"] if len({a["player"] for a in fired}) == 1 else None
        out.append({"t": round(t0, 1), "end": round(end, 1) if end else None, "x": xyz[0], "y": xyz[1], "z": xyz[2],
                    "radius": round(size) if size and 0 < size < 10000 else None, "player": player})
    return sorted(out, key=lambda b: b["t"])


def ability_cue_rows(decoder, state, table, name_of, pawn_of, start):
    """[(t, player, cue)] of every ability cue whose name starts with `start`. A stuck missile going off
    is only told to whoever fired it, in the third kind of message."""
    out = []
    for rpc in (*CUE_RPCS, "MulticastExecuteGameplayCueOnOwner"):
        for t, _, actor, _, bits, payload in (getattr(state, "event_rpcs", None) or {}).get(rpc, ()):
            tag = (_cue_tag(decoder, payload, bits, table) or "").removeprefix("GameplayCue.CommanderAbilities.")
            if tag.startswith(start):
                out.append((t, name_of.get(actor) or pawn_of.get(actor), tag))
    return sorted(out, key=lambda r: r[0])


GLOM_ON = 1000   # cm between a stuck missile and the middle of the tank it is on; the longest tank is about 10 m


def collect_gloms(decoder, state, name_of, pawn_of, players=(), cues=(), missiles=()):
    """[{t, end, x, y, z, on, popped, owner, team}] for every Fuse missile that stuck. It doesn't go off by
    itself: `popped` is True only when the game played the detonation as it went. Otherwise it left with the
    tank it was on, or `end` is None and it was still there when the replay ended. `on` is the tank it hit."""
    cls = "BP_MissileAttached_C"
    closes = _closes_by_actor(state)
    instigators, owners, teams = (_rows_by_actor(state, cls, p) for p in ("Instigator", "Owner", "TeamId"))
    pops = [t for t, _, tag in cues if tag == "Missile.Pop"]
    out, sent = [], {}
    for _, opened in _opens(state, cls):
        actor, t0, xyz = opened.get("actorGuid"), opened["time"], _open_xyz(opened)
        if not xyz:
            continue
        gone = next((c["time"] for c in closes.get(actor, ()) if c["time"] > t0 and c.get("reason") == "Destroyed"), None)
        if actor in sent and (sent[actor] is None or t0 < sent[actor]):
            continue   # the same one, sent again
        sent[actor] = gone
        flown = min((m for m in missiles if abs(m["end"] - t0) <= 0.5 and math.hypot(m["x1"] - xyz[0], m["y1"] - xyz[1]) < 3000),
                    key=lambda m: math.hypot(m["x1"] - xyz[0], m["y1"] - xyz[1]), default={})
        struck = []
        for t, name, tag in cues:
            if tag == "Missile.OnHit" and name and abs(t - t0) <= 0.5:
                at = next((_position(p.get("track") or (), t0) for p in players if p["name"] == name), None)
                if at and math.hypot(at[0] - xyz[0], at[1] - xyz[1]) <= GLOM_ON:
                    struck.append((abs(t - t0), name))
        t1 = gone or t0 + 1
        team = _team_int(teams.get(actor, ()), t0, t1)
        out.append({"t": round(t0, 1), "end": round(gone, 1) if gone else None, "x": xyz[0], "y": xyz[1], "z": xyz[2],
                    "on": min(struck)[1] if struck else None, "popped": bool(gone) and any(abs(p - gone) <= 0.45 for p in pops),
                    "owner": (_who(decoder, instigators.get(actor, ()), t0, t1, pawn_of, name_of)
                              or _who(decoder, owners.get(actor, ()), t0, t1, pawn_of, name_of) or flown.get("owner")),
                    "team": flown.get("team") if team is None else team})
    return sorted(out, key=lambda g: g["t"])


def collect_deployables(abilities):
    """Player name -> {kind: uses}. Bushes come several to a use, so actors placed by one
    player within a second count once."""
    out, last = {}, {}
    for a in abilities:
        if not a["player"]:
            continue
        key = (a["player"], a["kind"])
        if key in last and a["t"] - last[key] <= 1.0:
            continue
        last[key] = a["t"]
        counts = out.setdefault(a["player"], {})
        counts[a["kind"]] = counts.get(a["kind"], 0) + 1
    return out


AMMO_ACTOR = "BP_Ammunition_"
SHOT_MIN_MOVE = 1000   # cm; a pooled shell that never flew this far isn't a shot
# A shell is first sent some way into its flight (50-150 m out at about 850 m/s), so the
# gun is found by following its path backwards: the one tank close to that line.
BACK_REACH = 40000     # cm behind the first sighting
BACK_WIDTH = 800       # cm off the line, or 4% of the way back if that is more


def _shooter(players, t, start, stop, died):
    """The only tank on the backward line of a flight, or None."""
    dx, dy = start[0] - stop[0], start[1] - stop[1]
    length = math.hypot(dx, dy)
    if not length:
        return None
    dx, dy = dx / length, dy / length
    fits = []
    for p in players:
        if died.get(p["name"], math.inf) < t:
            continue
        at = _position(p.get("track") or (), t)
        if not at:
            continue
        vx, vy = at[0] - start[0], at[1] - start[1]
        along, off = vx * dx + vy * dy, abs(vx * dy - vy * dx)
        if 0 < along <= BACK_REACH:
            fits.append((off / max(BACK_WIDTH, 0.04 * along), p["name"]))
    fits.sort()
    if fits and fits[0][0] <= 1 and (len(fits) == 1 or fits[1][0] > 2):
        return fits[0][1]
    return None


def _is_zero_vel(vel):
    return vel is not None and abs(vel[0]) < 1.0 and abs(vel[1]) < 1.0 and abs(vel[2]) < 1.0


def _team_int(rows, t0, t1):
    for t, _, _, bits, payload in rows:
        if t0 - 0.05 <= t <= t1 + 0.05 and bits >= 8 and payload:
            val = struct.unpack("<i", payload)[0] if bits == 32 and len(payload) == 4 else payload[0]
            if val in (0, 1):
                return val
    return None


def collect_shots(decoder, state, name_of, pawn_of, players=(), deaths=()):
    """[{t, end, x0, y0, z0?, x1, y1, z1?, z_max?, arc_m?, dist_m?, speed0?, vz0?, vz1?,
    pitch0?, pitch1?, vel_stop?, blocked?, ammo, by, exact}] for every shell in flight.
    Prefers ReplicatedMovement over open_loc when both share the start timestamp (open_loc
    often sits 50-100 m downrange). Marks blocked=True when BroadcastBlockedMessage fired
    on that exact shell's actorGuid."""
    closes, died = _closes_by_actor(state), {}
    for d in deaths:
        died.setdefault(d["victim"], d["t"])
    blocked_by_actor = {}
    for t, _, actor, _, _, _ in (getattr(state, "event_rpcs", None) or {}).get("BroadcastBlockedMessage") or ():
        if actor is not None:
            blocked_by_actor.setdefault(actor, []).append(t)
    cache, out = {}, []
    for cls, opened in _opens(state, AMMO_ACTOR):
        if cls not in cache:
            cache[cls] = (_rows_by_actor(state, cls, "ReplicatedMovement"), _rows_by_actor(state, cls, "Instigator"))
        moves, instigators = cache[cls]
        actor, t0 = opened.get("actorGuid"), opened["time"]
        closed = next((c for c in closes.get(actor, ()) if c["time"] > t0), None)
        t1 = closed["time"] if closed else t0 + 5
        path = []  # (t, x, y, z, vel, rot)
        for t, _, _, bits, payload in moves.get(actor, ()):
            if t0 - 0.05 <= t <= t1:
                mv = _scaled_move(decoder, payload, bits)
                if mv:
                    path.append((t, *mv))
        path.sort(key=lambda p: p[0])
        open_xyz = _open_xyz(opened)
        # Only prepend open_loc when there is no movement sample at or right after t0;
        # otherwise the first movement sample is closer to the muzzle (open_loc lags downrange).
        if open_xyz and (not path or t0 < path[0][0] - 0.05):
            path.insert(0, (t0, open_xyz[0], open_xyz[1], open_xyz[2], None, None))
        if len(path) < 2:
            continue
        # Stop at the first zero-velocity sample (exact impact point), else trim repeated spots.
        zero_idx = next((i for i in range(1, len(path)) if _is_zero_vel(path[i][4])), None)
        vel_stop = zero_idx is not None
        if vel_stop:
            last = zero_idx
        else:
            last = len(path) - 1
            while last > 0 and math.hypot(
                path[last][1] - path[last - 1][1],
                path[last][2] - path[last - 1][2],
                (path[last][3] or 0) - (path[last - 1][3] or 0),
            ) < 50:
                last -= 1
        start, stop = path[0], path[last]
        dx, dy = stop[1] - start[1], stop[2] - start[2]
        dz = (stop[3] - start[3]) if (start[3] is not None and stop[3] is not None) else 0
        dist_cm = math.sqrt(dx * dx + dy * dy + dz * dz)
        if dist_cm < SHOT_MIN_MOVE:
            continue
        by = _who(decoder, instigators.get(actor, ()), t0, t1, pawn_of, name_of)
        exact = by is not None
        if not by:
            by = _shooter(players, start[0], start[1:3], stop[1:3], died)
        shot = {"t": round(start[0], 2), "end": round(stop[0], 2),
                "x0": start[1], "y0": start[2], "x1": stop[1], "y1": stop[2],
                "ammo": cls[len(AMMO_ACTOR):].removesuffix("_C"),
                "by": by, "exact": exact}
        if start[3] is not None and stop[3] is not None:
            zs = [p[3] for p in path[:last + 1] if p[3] is not None]
            z_max = max(zs)
            shot["z0"] = start[3]
            shot["z1"] = stop[3]
            shot["z_max"] = z_max
            t_mid = (start[0] + stop[0]) / 2.0
            mid_pt = min(path[:last + 1], key=lambda p: abs(p[0] - t_mid))
            if mid_pt[3] is not None:
                shot["z_mid"] = mid_pt[3]
            shot["arc_m"] = round(max(0, z_max - max(start[3], stop[3])) / 100.0, 1)
            shot["dist_m"] = round(dist_cm / 100.0, 1)
        first_vel = next((p[4] for p in path[:last + 1] if p[4] is not None and not _is_zero_vel(p[4])), None)
        last_vel = next((p[4] for p in reversed(path[:last + 1]) if p[4] is not None and not _is_zero_vel(p[4])), None)
        if first_vel is not None:
            shot["speed0"] = round(math.sqrt(first_vel[0] ** 2 + first_vel[1] ** 2 + first_vel[2] ** 2) / 100.0, 1)
            shot["vz0"] = round(first_vel[2] / 100.0, 1)
        if last_vel is not None:
            shot["vz1"] = round(last_vel[2] / 100.0, 1)
        first_rot = next((p[5] for p in path[:last + 1] if p[5] is not None), None)
        last_rot = next((p[5] for p in reversed(path[:last + 1]) if p[5] is not None), None)
        if first_rot is not None:
            shot["pitch0"] = round(first_rot[0], 1)
        if last_rot is not None:
            shot["pitch1"] = round(last_rot[0], 1)
        if vel_stop:
            shot["vel_stop"] = True
        b_times = blocked_by_actor.get(actor)
        if b_times and any(t0 - 0.05 <= bt <= stop[0] + 0.25 for bt in b_times):
            shot["blocked"] = True
        out.append(shot)
    return sorted(out, key=lambda s: s["t"])


def collect_mines(decoder, state, name_of, pawn_of):
    """Sentinel mines deployed from BP_SentinelMine_C: [{t, end, x, y, z, owner, team}]."""
    closes = _closes_by_actor(state)
    moves = _rows_by_actor(state, "BP_SentinelMine_C", "ReplicatedMovement")
    owners = _rows_by_actor(state, "BP_SentinelMine_C", "Owner")
    teams = _rows_by_actor(state, "BP_SentinelMine_C", "TeamId")
    out = []
    for _, opened in _opens(state, "BP_SentinelMine_C"):
        actor, t0 = opened.get("actorGuid"), opened["time"]
        closed = next((c for c in closes.get(actor, ()) if c["time"] > t0), None)
        t1 = closed["time"] if closed else None
        pts = [(t, mv) for t, _, _, bits, payload in moves.get(actor, ())
               if t0 - 0.1 <= t <= (t1 + 0.1 if t1 else t0 + 180)
               for mv in [_scaled_move(decoder, payload, bits)] if mv]
        pts.sort(key=lambda r: r[0])
        if pts:
            _, (x, y, z, _, _) = pts[-1]
        else:
            xyz = _open_xyz(opened)
            if not xyz:
                continue
            x, y, z = xyz
        owner = _who(decoder, owners.get(actor, ()), t0, t1 or t0 + 2, pawn_of, name_of)
        team = _team_int(teams.get(actor, ()), t0, t1 or t0 + 2)
        entry = {"t": round(t0, 1), "end": round(t1, 1) if t1 else None, "x": x, "y": y, "owner": owner, "team": team}
        if z is not None:
            entry["z"] = z
        out.append(entry)
    return sorted(out, key=lambda m: m["t"])[:120]


def collect_missiles(decoder, state, name_of, pawn_of):
    """Attached/homing missiles from BP_AttachMissile_C."""
    closes = _closes_by_actor(state)
    moves = _rows_by_actor(state, "BP_AttachMissile_C", "ReplicatedMovement")
    instigators = _rows_by_actor(state, "BP_AttachMissile_C", "Instigator")
    owners = _rows_by_actor(state, "BP_AttachMissile_C", "Owner")
    teams = _rows_by_actor(state, "BP_AttachMissile_C", "TeamId")
    ks27 = _rows_by_actor(state, "BP_AttachMissile_C", "bHasKeystone27")
    out = []
    for _, opened in _opens(state, "BP_AttachMissile_C"):
        actor, t0 = opened.get("actorGuid"), opened["time"]
        closed = next((c for c in closes.get(actor, ()) if c["time"] > t0), None)
        t1 = closed["time"] if closed else t0 + 15
        pts = [(t, mv) for t, _, _, bits, payload in moves.get(actor, ())
               if t0 - 0.1 <= t <= t1 + 0.1
               for mv in [_scaled_move(decoder, payload, bits)] if mv]
        pts.sort(key=lambda r: r[0])
        if not pts:
            continue
        p0, p1 = pts[0][1], pts[-1][1]
        owner = (_who(decoder, instigators.get(actor, ()), t0, t1, pawn_of, name_of)
                 or _who(decoder, owners.get(actor, ()), t0, t1, pawn_of, name_of))
        team = _team_int(teams.get(actor, ()), t0, t1)
        has_ks = any(bool(r[4][0] & 1) for r in ks27.get(actor, ()) if t0 - 0.1 <= r[0] <= t1 and r[4])
        entry = {"t": round(t0, 1), "end": round(pts[-1][0], 1),
                 "x0": p0[0], "y0": p0[1], "x1": p1[0], "y1": p1[1],
                 "owner": owner, "team": team}
        if p0[2] is not None and p1[2] is not None:
            entry["z0"], entry["z1"] = p0[2], p1[2]
        if has_ks:
            entry["ks27"] = True
        out.append(entry)
    return sorted(out, key=lambda m: m["t"])[:120]


def collect_clip_stats(state):
    """Recorder's clip capacity and reload habits from TyrAmmunitionComponent."""
    def _f32_rows(prop):
        out = []
        for t, _, actor, bits, payload in state.raw_prop_samples.get(("TyrAmmunitionComponent", prop), ()):
            if bits == 32 and len(payload) == 4:
                val = struct.unpack("<f", payload)[0]
                if math.isfinite(val) and 0 <= val <= 32:
                    out.append((t, actor, round(val)))
        return sorted(out)

    caps = _f32_rows("AuthoritativeClipSize")
    rems = _f32_rows("RemainingClipCapacity")
    cap_by_actor = {}
    for _, actor, v in caps:
        if v > 0:
            cap_by_actor[actor] = v
    if not cap_by_actor and not rems:
        return {}
    empty_reloads = early_reloads = 0
    last_rem = {}
    for _, actor, v in rems:
        prev = last_rem.get(actor)
        cap = cap_by_actor.get(actor)
        if prev is not None and cap and v > prev and v == cap:
            if prev == 0:
                empty_reloads += 1
            elif cap > 1:
                early_reloads += 1
        last_rem[actor] = v
    clip_vals = list(cap_by_actor.values())
    clip_size = max(set(clip_vals), key=clip_vals.count) if clip_vals else None
    if clip_size is None and not (empty_reloads or early_reloads):
        return {}
    return {"clip_size": clip_size, "empty_reloads": empty_reloads, "early_reloads": early_reloads}


def collect_turret_states(decoder, state, table):
    """Counts of turret control state tag changes (HoldAim, Free, AutoLock)."""
    counts = {}
    for _, _, _, bits, payload in state.raw_prop_samples.get(("BPC_TurretBaseComponent_C", "TurretControlStateTag"), ()):
        try:
            reader = decoder.BitReader(payload, bits)
            reader.read_bit()
            tag = table.get(reader.int_packed(), "")
        except Exception:
            continue
        if tag:
            short = tag.rsplit(".", 1)[-1]
            counts[short] = counts.get(short, 0) + 1
    return counts


def collect_dispersion(state):
    """Recorder's shot dispersion summary from BPC_ShellFiringComponent_C."""
    vals = []
    for _, _, _, bits, payload in state.raw_prop_samples.get(("BPC_ShellFiringComponent_C", "CurrentShotDispersion"), ()):
        if bits == 32 and len(payload) == 4:
            v = struct.unpack("<f", payload)[0]
            if math.isfinite(v) and 0 <= v < 20:
                vals.append(v)
    if not vals:
        return None
    precise = [p[0] & 1 for _, _, _, b, p in state.raw_prop_samples.get(("BPC_ShellFiringComponent_C", "bIsPreciseDispersion"), ()) if p and 0 < b <= 8]
    return {"min": round(min(vals), 3), "avg": round(sum(vals) / len(vals), 3), "max": round(max(vals), 3),
            "samples": len(vals), "precise_events": sum(precise)}


def collect_game_constants(state):
    """Match-level balance constants replicated on BP_TyrGameState_C."""
    out = {}
    for prop, key in (("MaxSpottingTime", "max_spot_s"), ("GunFireCamoAddition", "fire_camo_add"),
                      ("GunFireCamoScalar", "fire_camo_scale"), ("MaxCamoValue", "max_camo")):
        rows = sorted(state.raw_prop_samples.get(("BP_TyrGameState_C", prop), ()), key=lambda r: r[0])
        if rows and rows[0][3] == 32 and len(rows[0][4]) == 4:
            val = struct.unpack("<f", rows[0][4])[0]
            if math.isfinite(val):
                out[key] = round(val, 3)
    return out


def _turret_rel_yaw_pitch(payload, bits):
    """(rel_yaw_deg, pitch_deg) from BPC_TurretBaseComponent_C.ReplicatedPitchAndYaw.
    24 bits: low 12 bits are hull-relative yaw centered at 2048 (0x800); high 12 bits are
    gun pitch centered at 1024/3072 (mod 2048), both scaled over 360/4096 deg."""
    if bits != 24 or len(payload) != 3:
        return None
    raw = int.from_bytes(payload, "little")
    yaw = ((raw & 0xFFF) - 2048) * (360.0 / 4096.0)
    p = ((raw >> 12) - 1024) % 2048
    if p > 1024:
        p -= 2048
    pitch = p * (360.0 / 4096.0)
    return yaw, pitch


def _turret_rel_yaw(payload, bits):
    yp = _turret_rel_yaw_pitch(payload, bits)
    return yp[0] if yp is not None else None


def collect_orientations(decoder, state, pawn_of, step=0.5):
    """{player: [[t, hull_deg, turret_deg_or_None, z_m, pitch_deg_or_None]]} about every `step` s.
    Hull yaw is ReplicatedMovement.rot[1]; turret yaw adds the 12-bit hull-relative offset from
    ReplicatedPitchAndYaw (verified to <0.6 deg against fired shots); z_m is elevation in metres."""
    turret_by_pawn = {}
    for t, _, actor, bits, payload in state.raw_prop_samples.get(("BPC_TurretBaseComponent_C", "ReplicatedPitchAndYaw"), ()):
        if actor not in pawn_of:
            continue
        yp = _turret_rel_yaw_pitch(payload, bits)
        if yp is not None:
            turret_by_pawn.setdefault(actor, []).append((t, yp[0], yp[1]))
    for rows in turret_by_pawn.values():
        rows.sort(key=lambda x: x[0])

    def latest_yp(rows, t):
        val = None
        for rt, rel, pitch in rows:
            if rt > t + 0.05:
                break
            val = (rel, pitch)
        return val

    out = {}
    for (_, prop), rows in state.raw_prop_samples.items():
        if prop != "ReplicatedMovement":
            continue
        for t, _, actor, bits, payload in sorted(rows, key=lambda r: r[0]):
            name = pawn_of.get(actor)
            if not name:
                continue
            pts = out.setdefault(name, [])
            if pts and t - pts[-1][0] < step:
                continue
            moved = decoder.try_decode_rep_movement(payload, bits)
            if not moved or len(moved[0].get("rot") or ()) < 2:
                continue
            hull = moved[0]["rot"][1] % 360.0
            loc = moved[0].get("loc") or ()
            z_m = round(loc[2] / 100.0, 1) if len(loc) >= 3 and math.isfinite(loc[2]) else None
            yp = latest_yp(turret_by_pawn.get(actor, ()), t)
            turret = round((hull + yp[0]) % 360.0, 1) if yp is not None else None
            pitch = round(yp[1], 1) if yp is not None else None
            pts.append([round(t, 1), round(hull, 1), turret, z_m, pitch])
    for pts in out.values():
        pts.sort(key=lambda x: x[0])
    return out


FLIGHT_AFTER = 12.0  # seconds after the last flight cue that the landing is still recorded; one can glide a while
FLIGHT_MOST = 45.0  # and at most this long after take-off, when no cue ended it


def collect_flights(decoder, state, table, name_of, pawn_of, step=0.2):
    """{player: [[t, x, y, z, yaw, pitch, roll]]} for an Ikarus from the cue that starts its jet
    until a little after it lands: centimetres and degrees, about every `step` seconds. Closer
    together than `orientations`, because a jet turns and climbs far faster than a tank."""
    cues = {}
    for rpc in CUE_RPCS:
        for t, _, actor, _, bits, payload in (getattr(state, "event_rpcs", None) or {}).get(rpc, ()):
            tag = _cue_tag(decoder, payload, bits, table) or ""
            who = name_of.get(actor) or pawn_of.get(actor)
            if who and tag.startswith("GameplayCue.CommanderAbilities.VTOL."):
                cues.setdefault(who, []).append((t, tag.rsplit(".", 1)[-1]))
    spans = {}
    for who, seen in cues.items():
        seen.sort()
        for t, name in seen:
            if name == "Windup":
                end = next((u for u, other in seen if u > t and other in ("Complete", "ErrorOut")), t + FLIGHT_MOST)
                spans.setdefault(who, []).append((t - 0.5, min(end, t + FLIGHT_MOST) + FLIGHT_AFTER))
    if not spans:
        return {}
    out = {}
    for (_, prop), rows in state.raw_prop_samples.items():
        if prop != "ReplicatedMovement":
            continue
        for t, _, actor, bits, payload in sorted(rows, key=lambda r: r[0]):
            who = pawn_of.get(actor)
            if who not in spans or not any(a <= t <= b for a, b in spans[who]):
                continue
            points = out.setdefault(who, [])
            if points and 0 <= t - points[-1][0] < step:
                continue
            moved = decoder.try_decode_rep_movement(payload, bits)
            loc, rot = (moved[0].get("loc") or (), moved[0].get("rot") or ()) if moved else ((), ())
            if len(loc) < 3 or len(rot) < 3 or not all(math.isfinite(v) for v in (*loc[:3], *rot[:3])):
                continue
            points.append([round(t, 2), *(round(v) for v in loc[:3]), round(rot[1] % 360.0, 1),
                           round(_signed(rot[0]), 1), round(_signed(rot[2]), 1)])
    for points in out.values():
        points.sort(key=lambda q: q[0])
    return out


def collect_elevation(decoder, state, pawn_of, cell_cm=500):
    """Sparse 3D terrain elevation grid measured directly from tank positions (x, y, z).
    Returns {z_min, z_max, cell_cm, points: [[cx, cy, z_m], ...]} or {} when no Z data."""
    buckets = {}
    for (_, prop), rows in state.raw_prop_samples.items():
        if prop != "ReplicatedMovement":
            continue
        for _, _, actor, bits, payload in rows:
            if actor not in pawn_of:
                continue
            moved = decoder.try_decode_rep_movement(payload, bits)
            if not moved:
                continue
            loc = moved[0].get("loc") or ()
            if len(loc) < 3 or not all(math.isfinite(c) for c in loc[:3]):
                continue
            gx, gy = round(loc[0] / cell_cm), round(loc[1] / cell_cm)
            acc = buckets.setdefault((gx, gy), [0.0, 0])
            acc[0] += loc[2] / 100.0
            acc[1] += 1
    if not buckets:
        return {}
    points = [[int(gx * cell_cm), int(gy * cell_cm), round(s / n, 1)]
              for (gx, gy), (s, n) in sorted(buckets.items())]
    zs = [p[2] for p in points]
    return {"z_min": min(zs), "z_max": max(zs), "cell_cm": cell_cm,
            "points": points if len(points) <= 10000 else points[::-(-len(points) // 10000)]}


def collect_telemetry(decoder, state, match, table):
    """Extra verified match telemetry derived from already-captured replay data."""
    name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
               if rec.get("class") == PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
    rec_name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
                   if rec.get("class") == PLAYER_RECORD and rec.get("name") and rec.get("actorGuid") is not None}
    pawn_of = {pawn: name_of[carrier] for _, carrier, pawn in (getattr(state, "avatar_links", None) or ())
               if pawn and carrier in name_of}
    deaths = match.get("deaths") or ()
    players = match.get("players") or ()
    sequences = _tag_sequences(decoder, state, table, name_of)
    sites = collect_zone_sites(decoder, state)
    abilities = collect_abilities(decoder, state, name_of, pawn_of, players, deaths)
    missiles = collect_missiles(decoder, state, name_of, pawn_of)
    return {
        "pings": collect_pings(state, name_of),
        "disconnects": collect_disconnects(state, rec_name_of, deaths),
        "ping_wheel": collect_ping_wheel(decoder, state, table, name_of),
        "zones": collect_zone_events(decoder, state, sites),
        "zone_captures": collect_zone_captures(state, sites),
        "zone_sites": sorted(({"kind": k, "x": x, "y": y} for k, x, y in sites.values()), key=lambda z: (z["kind"], z["x"], z["y"])),
        "player_events": collect_player_events(decoder, state, table, name_of, deaths, match.get("duration_s"), sequences),
        "timelines": collect_timelines(sequences, deaths, match.get("duration_s")),
        "team_health": collect_team_health(state),
        "titles": collect_titles(decoder, state, table, rec_name_of),
        "clans": collect_clans(state, rec_name_of),
        "cues": collect_cues(decoder, state, table, name_of, pawn_of),
        "capture": collect_capture_zones(state),
        "blocked_events": collect_blocked_messages(state),
        "abilities": abilities,
        "deployables": collect_deployables(abilities),
        "shots": collect_shots(decoder, state, name_of, pawn_of, players, deaths),
        "mines": collect_mines(decoder, state, name_of, pawn_of),
        "missiles": missiles,
        "gloms": collect_gloms(decoder, state, name_of, pawn_of, players, ability_cue_rows(decoder, state, table, name_of, pawn_of, "Missile."), missiles),
        "burns": collect_burns(decoder, state, name_of, pawn_of, abilities),
        "clip_stats": collect_clip_stats(state),
        "orientations": collect_orientations(decoder, state, pawn_of),
        "flights": collect_flights(decoder, state, table, name_of, pawn_of),
        "elevation": collect_elevation(decoder, state, pawn_of),
        "turret_states": collect_turret_states(decoder, state, table),
        "dispersion": collect_dispersion(state),
        "game_constants": collect_game_constants(state),
    }


# --- Samples: every tank's state every few seconds, for questions across matches ---

SAMPLE_STEP = 2  # seconds between samples
SAMPLE_COLUMNS = ("t", "x", "y", "hp", "dealt", "taken", "spotted", "fired", "ability", "ally", "energy", "state")
DEATH_SETTLE = 1.5  # seconds after a death that its damage still arrives


def _at(points, t, default=None):
    """The value of the last [(t, value)] change point at or before t."""
    value = default
    for point in points:
        if point[0] > t:
            break
        value = point[1]
    return value


def _count_in(times, a, b):
    return sum(1 for x in times if a < x <= b)


def samples(match, stats, step=SAMPLE_STEP):
    """Player name -> [(t, x, y, hp, dealt, taken, spotted, fired, ability, ally, energy, state)], one row
    every `step` seconds of replay time from when the match proper began (or the tank's
    first sign of life) until the tank died or the replay stopped. Whole numbers only:
    t in seconds, x and y in decimetres, hp in health points, dealt and taken as running
    totals, ally in metres to the nearest living teammate whose position is known.
    x, y and ally are None where the replay has no position (enemies are only sent while
    the recorder's team can see them, so their routes have gaps); spotted, fired and
    ability are None for a player the game sends no tags for (the recorder). energy is whole
    percent of the tank's maximum and state a bit mask (replay_state.STATE_TAGS and RELOAD_BIT),
    None where the replay has no such data or, for state, where the tank's position is unknown."""
    end = match.get("duration_s") or 0
    if not end:
        return {}
    lines = (match.get("telemetry") or {}).get("timelines") or {}
    died = {}
    for d in match.get("deaths") or ():
        died.setdefault(d["victim"], d["t"])
    begin = match.get("phase_start")
    rows, where = {}, {}
    for p in match.get("players") or ():
        name, track, health = p["name"], p.get("track") or [], p.get("health") or []
        series = [(t, totals) for t, totals in stats.get(name) or ()]
        signs = [s[0] for s in (track[:1], health[:1], series[:1]) if s]
        if not signs:
            continue
        first = begin if begin is not None else min(signs)
        stop = min(died.get(name, end), end)
        t = math.ceil(first / step) * step
        line = lines.get(name)
        energy, bits = ((match.get("series") or {}).get(kind, {}).get(name) for kind in ("energy", "state"))
        out = []
        while t <= stop:
            at = _position(track, t)
            # The last row before a death carries the killing hit, which the totals and
            # health report a moment after the death itself.
            read = stop + DEATH_SETTLE if name in died and t + step > stop else t
            totals = _at(series, read, {} if series else None)
            spotted = None if line is None else int(any(a <= t < b for a, b in line.get("spotted", ())))
            out.append([int(t), None if at is None else round(at[0] / 10), None if at is None else round(at[1] / 10),
                        _at(health, read), None if totals is None else totals.get("damage", 0),
                        None if totals is None else totals.get("damage_taken", 0), spotted,
                        None if line is None else _count_in(line.get("reloads", ()), t - step, t),
                        None if line is None else _count_in(line.get("abilities", ()), t - step, t), None,
                        _at(energy, t) if energy else None, _at(bits, t) if bits and at is not None else None])
            if at is not None:
                where.setdefault(int(t), []).append((p.get("team"), name, at))
            t += step
        if out:
            rows[name] = out
    for name, out in rows.items():
        for row in out:
            here = [w for w in where.get(row[0], ()) if w[1] == name]
            if not here:
                continue
            team, _, (x, y) = here[0]
            gaps = [math.hypot(x - ox, y - oy) for tm, other, (ox, oy) in where[row[0]] if other != name and tm == team and team is not None]
            row[9] = round(min(gaps) / 100) if gaps else None
    return {name: [tuple(r) for r in out] for name, out in rows.items()}
