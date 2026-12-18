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
    return stats


# --- Verified replay telemetry: latency, spotting, modules, zones, callouts, team HP ---

ZONE_CLASSES = {
    "BP_HealZone_C": "heal",
    "BP_AmmunitionZone_C": "ammo",
    "BP_AbilityResourceZone_C": "ability",
}
PING_PREFIX = "Gameplay.Ping."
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


def collect_zone_events(decoder, state):
    """[{t, kind, x, y}] when a Heal, Ammo or Ability zone enters cooldown (rising edge)."""
    positions = {}
    for cls in ZONE_CLASSES:
        for t, _, actor, bits, payload in state.raw_prop_samples.get((cls, "ReplicatedMovement"), ()):
            if actor in positions:
                continue
            moved = decoder.try_decode_rep_movement(payload, bits)
            if moved:
                x, y = moved[0]["loc"][:2]
                positions[actor] = (round(x), round(y))
    out = []
    for cls, kind in ZONE_CLASSES.items():
        on_cd = {}
        for t, _, actor, bits, payload in sorted(
                state.raw_prop_samples.get((cls, "bIsOnCooldown"), ()), key=lambda r: r[0]):
            if not payload or not (0 < bits <= 8):
                continue
            active = bool(payload[0] & 1)
            prev = on_cd.get(actor, False)
            on_cd[actor] = active
            if active and not prev:
                xy = positions.get(actor)
                out.append({"t": round(t, 1), "kind": kind, "x": xy[0] if xy else None, "y": xy[1] if xy else None})
    return sorted(out, key=lambda x: (x["t"], x["kind"]))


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


def collect_player_events(decoder, state, table, name_of, deaths, duration_s):
    """Per-player tag transition counts from MinimalReplicationTags: spotting duration,
    first spot, reloads, commander abilities, track/gun breaks, fires and flips."""
    died_at = {}
    for d in deaths:
        died_at.setdefault(d["victim"], d["t"])
    seq_by_player = {}
    for t, _, actor, bits, payload in sorted(_tag_rows(state), key=lambda r: r[0]):
        name = name_of.get(actor)
        if not name:
            continue
        names = read_tag_list(decoder.BitReader(payload, bits), table)
        if names is None:
            continue
        seq_by_player.setdefault(name, []).append((t, set(names)))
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


def collect_team_health(state):
    """{team_id: [[t, hp], ...]} from TyrTeamPublicInfo.CurrentTeamHealth, downsampled."""
    out = {}
    for info in (state.team_info or {}).values():
        team = info.get("teamId")
        pts = info.get("health") or []
        if team in (0, 1) and pts:
            out[str(team)] = [[round(t, 1), round(hp)] for t, hp in downsample(pts)]
    return out


DEPLOYABLE_CLASSES = {
    "BP_AbilityBush_C": "bush",
    "BP_SmokeWall_C": "smoke",
    "BP_ForcePush_C": "push",
    "BP_BurnMortarBomb_C": "mortar",
    "BP_SpottingShellPulse_C": "spot_pulse",
}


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


def collect_deployables(decoder, state, name_of, pawn_of):
    """Player name -> {kind: count} for tactical deployables (bush, smoke, push, mortar, spot_pulse)."""
    out = {}
    for cls, kind in DEPLOYABLE_CLASSES.items():
        seen = set()
        for _, _, actor, bits, payload in state.raw_prop_samples.get((cls, "Instigator"), ()):
            if actor in seen:
                continue
            seen.add(actor)
            try:
                guid = decoder.BitReader(payload, bits).int_packed()
            except Exception:
                continue
            player = pawn_of.get(guid) or name_of.get(guid)
            if player:
                counts = out.setdefault(player, {})
                counts[kind] = counts.get(kind, 0) + 1
    return out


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
        rows = state.raw_prop_samples.get(("BP_TyrGameState_C", prop), ())
        if rows and rows[0][3] == 32 and len(rows[0][4]) == 4:
            val = struct.unpack("<f", rows[0][4])[0]
            if math.isfinite(val):
                out[key] = round(val, 3)
    return out


def collect_telemetry(decoder, state, match, table):
    """Extra verified match telemetry derived from already-captured replay data."""
    name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
               if rec.get("class") == PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
    rec_name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
                   if rec.get("class") == PLAYER_RECORD and rec.get("name") and rec.get("actorGuid") is not None}
    pawn_of = {pawn: name_of[carrier] for _, carrier, pawn in (getattr(state, "avatar_links", None) or ())
               if pawn and carrier in name_of}
    deaths = match.get("deaths") or ()
    return {
        "pings": collect_pings(state, name_of),
        "disconnects": collect_disconnects(state, rec_name_of, deaths),
        "ping_wheel": collect_ping_wheel(decoder, state, table, name_of),
        "zones": collect_zone_events(decoder, state),
        "player_events": collect_player_events(decoder, state, table, name_of, deaths, match.get("duration_s")),
        "team_health": collect_team_health(state),
        "titles": collect_titles(decoder, state, table, rec_name_of),
        "deployables": collect_deployables(decoder, state, name_of, pawn_of),
        "turret_states": collect_turret_states(decoder, state, table),
        "dispersion": collect_dispersion(state),
        "game_constants": collect_game_constants(state),
    }
