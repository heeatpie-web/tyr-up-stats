"""State the replay carries that the older extraction never read: energy, the recorder's own
shots, effective stats, gameplay cues, driving state, turret aim, the match clock and zone
timers. Everything needs the fixes in decoder_fixes (abilities lookup, handle rows).

How each stream was read (all checked on real replays, see AGENTS.md):

- Energy: TyrAttributeSetAbilityResource, property handle 3 (current; 2 is the same value as
  base), handle 1 is the maximum when it differs from GameData. A cast is a drop of at least
  0.7 x the player's current AbilityCost (VehicleStats handle 23). Inferred, never exact.
- Ammunition: TyrAmmunitionComponent.State on the pawn: 0 ready, 1 reloading, 2 reloading
  between shells of a clip, 3 and 5 other waits (shell swap). A shot is a
  MulticastStartVisualTrail on the same pawn, whose first vector (bit 17, scale 1) is the muzzle.
- Effective stats: TyrAttributeSetVehicleStats, handle h is Base and h + 1 Current. Base equals
  GameData's value; Current at spawn is what the build made of it. Only handles named in STATS
  were matched to a stat by value against GameData over 1761 players.
- Cues: NetMulticast_InvokeGameplayCue{Executed,Added}_WithParams on the PlayerState: 17 header
  bits, a flag, then a packed tag index. A module crit is cued on the player whose module broke.
- Loose tags: TyrAbilitySystemComponent.ReplicatedLooseTags, the same list format as
  MinimalReplicationTags, sent for every player including the recorder.
- Turret: BPC_TurretBaseComponent_C.ReplicatedPitchAndYaw, low 12 bits only: turret yaw
  relative to the hull, 2048 = straight ahead. World aim = hull yaw + relative yaw (median
  error 0.8 degrees over 147 traced shells). The high 12 bits are not validated and unused.
"""
import bisect
import math
import struct
from collections import defaultdict

from . import detail, gamedata, loadout

ENERGY, STATS_SET, HEALTH_SET = "TyrAttributeSetAbilityResource", "TyrAttributeSetVehicleStats", "TyrAttributeSetHealth"
ENERGY_CURRENT, ENERGY_MAX = 3, 1
CAST_DROP = 0.7       # of the ability cost
CAST_MERGE = 0.6      # seconds: drops closer than this are one cast
ENERGY_POINTS = 90    # most points kept per player

# VehicleStats base handle -> stat name; current is the next handle.
STATS = {2: "MaxReverseSpeed", 6: "AccelerationTime", 10: "ReloadTime", 14: "IntraClipReloadTime", 22: "AbilityCost",
         28: "ShellDamage", 30: "ShellPenetration", 32: "HullTraverseSpeed", 34: "TurretTraverseSpeed",
         36: "GunTraverseSpeed", 44: "ShellVelocity", 64: "CamoPercentage"}
HEALTH_MAX = 0  # TyrAttributeSetHealth: 0 base, 1 current maximum

AMMO = "TyrAmmunitionComponent"
RELOADING = {1, 2}    # 3 and 5 are shell swaps and other waits: the gun is not ready but not reloading
GRID = 2              # seconds between sample rows and turret samples
SEEN_GAP = 3.0        # seconds between track points that still count as seen

LOOSE = "ReplicatedLooseTags"
STATE_TAGS = {        # state name -> loose tag, and its bit in the samples' state column
    "bush": ("Gameplay.Event.WhileInBush", 1), "still": ("Gameplay.Event.WhileStationary", 2),
    "precise": ("Gameplay.Event.WhilePrecisionActive", 4), "air": ("Gameplay.Event.WhileAirborne", 8),
    "rooted": ("Gameplay.Abilities.Rooted", 16), "fast": ("Gameplay.Event.WhileSpeedOverKph40", 32)}
RELOAD_BIT = 64      # state column: the gun is reloading

CUE_PREFIX = "GameplayCue."
CUE_RPCS = ("NetMulticast_InvokeGameplayCueExecuted_WithParams", "NetMulticast_InvokeGameplayCueAdded_WithParams",
            "MulticastExecuteGameplayCueOnOwner")
CUE_HEADER = 17       # bits before the flag and the packed tag index
CRITS = {"Module.Engine.Destruct": "engine", "Module.Gun.Destruct": "gun", "Module.Turret.Destruct": "turret",
         "Module.Track.Destruct": "track", "Module.Fire.Destruct": "fire", "Module.Ability.Destruct": "ability"}
PICKUPS = ("Pickup.",)
COLLISIONS = ("Vehicle.Impact",)
ABILITY_CUES = "CommanderAbilities."
COUNTED = ("Vehicle.Scraping", "Vehicle.SpeedBuff", "Vehicle.SpeedDebuff", "Components.DriftSparker")  # kept as counts only
# Never kept, not even as counts: Vehicle.LastStand marks the team already losing, so it would
# only restate the result.
CUE_DEDUPE = 0.3

TRAIL = "MulticastStartVisualTrail"
TRAIL_ORIGIN_BIT = 17

PITCH_YAW = ("BPC_TurretBaseComponent_C", "ReplicatedPitchAndYaw")
ZONE_KINDS = {"BP_HealZone_C": "heal", "BP_AmmunitionZone_C": "ammo", "BP_AbilityResourceZone_C": "ability"}


# --- Small readers --------------------------------------------------------------------

def _num(payload, bits):
    """A float32 or float64 property, or None."""
    if bits == 32 and len(payload) >= 4:
        value = struct.unpack("<f", payload[:4])[0]
    elif bits == 64 and len(payload) >= 8:
        value = struct.unpack("<d", payload[:8])[0]
    else:
        return None
    return value if math.isfinite(value) else None


def _int(payload):
    return int.from_bytes(payload, "little")


def turret_relative(payload):
    """Turret yaw against the hull, degrees in [-180, 180), from a ReplicatedPitchAndYaw value."""
    return ((_int(payload) & 0xFFF) - 2048) * 360 / 4096


def _wrap(angle):
    return (angle + 180) % 360 - 180


def _by_actor(rows):
    found = defaultdict(list)
    for row in rows:
        found[row[2]].append(row)
    for rows_ in found.values():
        rows_.sort(key=lambda r: r[0])
    return found


def _series(rows):
    """[(t, value)] of a float property, in time order."""
    return [(r[0], v) for r in sorted(rows, key=lambda r: r[0]) for v in [_num(r[4], r[3])] if v is not None]


def _round(v, places=1):
    """Rounded, and a whole number when it is one (smaller JSON)."""
    out = round(v, places) if places else int(round(v))
    return int(out) if out == int(out) else out


def _at(points, t):
    """Value of the last (time, value) point at or before t, else None. points are sorted."""
    i = bisect.bisect_right([p[0] for p in points], t)
    return points[i - 1][1] if i else None


def _windows(points, on, end):
    """[[start, end]] while on(value) holds in a [(t, value)] step series; open at `end`."""
    out, start = [], None
    for t, v in points:
        if on(v) and start is None:
            start = t
        elif not on(v) and start is not None:
            out.append([round(start, 1), round(t, 1)])
            start = None
    if start is not None and end is not None and end > start:
        out.append([round(start, 1), round(end, 1)])
    return out


def _overlap(windows, spans):
    """Seconds that [[a, b]] windows spend inside [[c, d]] spans (both sorted, spans disjoint)."""
    total = 0.0
    for a, b in windows:
        for c, d in spans:
            if d <= a:
                continue
            if c >= b:
                break
            total += min(b, d) - max(a, c)
    return total


# --- Who is who ---------------------------------------------------------------------------

class Context:
    """Names for the actors a replay's rows are keyed by, and the player-level facts the
    collectors share. `players` is the match's player list after detail.collect."""

    def __init__(self, state, match, table):
        self.state, self.match, self.table = state, match, table
        self.name_of = {rec["actorGuid"]: rec["name"] for rec in state.player_identity.values()
                        if rec.get("class") == detail.PLAYER_STATE and rec.get("name") and rec.get("actorGuid") is not None}
        self.pawn_name = {pawn: self.name_of[carrier] for _, carrier, pawn in (getattr(state, "avatar_links", None) or ())
                          if pawn and carrier in self.name_of}
        actor = loadout.recorder(state)
        self.recorder = self.name_of.get(actor)
        self.players = {p["name"]: p for p in match.get("players") or ()}
        self.end = match.get("duration_s") or 0
        self.died = {}
        for d in match.get("deaths") or ():
            self.died.setdefault(d["victim"], d["t"])
        self.handles = getattr(state, "handle_rows", None) or {}

    def base_stat(self, name, stat):
        """GameData's value of a stat for the player's tank, or None."""
        tank = (self.players.get(name) or {}).get("tank")
        value = (gamedata.catalog()["tanks"].get(tank) or {}).get("stats", {}).get(stat)
        return _round(value, 3) if isinstance(value, (int, float)) else None

    def last(self, name):
        """Where a player's data stops: the death, else the end of the replay."""
        return min(self.died.get(name, self.end) or self.end, self.end) if self.end else self.died.get(name)

    def track(self, name):
        return (self.players.get(name) or {}).get("track") or []

    def seen(self, name):
        """[[start, end]] while the tank's position was known, up to its death. The recorder's team
        is always sent; others only while the recorder's side can see them, so shares of time in a
        state are shares of the time we could watch it."""
        points, stop = [p[0] for p in self.track(name)], self.last(name)
        spans = []
        for a, b in zip(points, points[1:]):
            if b - a <= SEEN_GAP and (stop is None or a < stop):
                end = min(b, stop) if stop is not None else b
                if spans and abs(spans[-1][1] - a) < 1e-6:
                    spans[-1][1] = end
                else:
                    spans.append([a, end])
        return spans


# --- Energy -------------------------------------------------------------------------------

def find_casts(points, cost_points):
    """Times energy fell by about an ability's cost: [(t, spent)]. points [(t, energy)] and
    cost_points [(t, cost)] in time order. Drops within CAST_MERGE of each other add up."""
    found = []
    for (_, before), (t, after) in zip(points, points[1:]):
        cost = _at(cost_points, t)
        if not cost or cost <= 0 or before - after < CAST_DROP * cost:
            continue
        if found and t - found[-1][0] <= CAST_MERGE:
            found[-1] = (t, found[-1][1] + before - after)
        else:
            found.append((t, before - after))
    return found


def _thin(points, most=ENERGY_POINTS):
    """Evenly keep at most `most` points, always the first and last."""
    if len(points) <= most:
        return points
    step = (len(points) - 1) / (most - 1)
    return [points[round(i * step)] for i in range(most)]


def collect_energy(ctx):
    """{name: {max, cost, pts: [[t, energy]], casts: [t], spent}} for every player, recorder
    included. max is the replay's own when it sends one (only when the build changes it), else
    GameData's for the tank, else None. casts are inferred from energy drops."""
    current = _by_actor(ctx.handles.get((ENERGY, ENERGY_CURRENT), ()))
    maximum = _by_actor(ctx.handles.get((ENERGY, ENERGY_MAX), ()))
    cost = _by_actor(ctx.handles.get((STATS_SET, 23), ()))
    out = {}
    for actor, rows in current.items():
        name = ctx.name_of.get(actor)
        points = _series(rows)
        if not name or not points:
            continue
        stop = ctx.last(name)
        if stop is not None:
            points = [p for p in points if p[0] <= stop + 1]
        costs = _series(cost.get(actor, ()))
        casts = find_casts(points, costs)
        top = _series(maximum.get(actor, ()))
        out[name] = {"max": _round(top[-1][1]) if top else ctx.base_stat(name, "MaxAbilityResource"), "cost": _round(costs[0][1]) if costs else None,
                     "pts": [[round(t, 1), _round(v)] for t, v in _thin(points)],
                     "casts": [round(t, 1) for t, _ in casts], "spent": _round(sum(s for _, s in casts))}
    return out


# --- Guns: reloads, clip, muzzle flashes ---------------------------------------------------------

def collect_ammo(decoder, ctx):
    """({name: {reload: [[start, end]], waits: [[start, end]], shots: n, clip: [[t, shells left]]}},
    {name: [(t, state)]}) from TyrAmmunitionComponent. Each pawn a player drove adds up."""
    state = ctx.state
    states, clips = defaultdict(list), defaultdict(list)
    for t, _, actor, bits, payload in state.raw_prop_samples.get((AMMO, "State"), ()):
        name = ctx.pawn_name.get(actor)
        if name:
            states[name].append((t, _int(payload)))
    for t, _, actor, bits, payload in state.raw_prop_samples.get((AMMO, "RemainingClipCapacity"), ()):
        name = ctx.pawn_name.get(actor)
        value = _num(payload, bits)
        if name and value is not None:
            clips[name].append((t, value))
    out = {}
    for name, seq in states.items():
        seq.sort()
        stop = ctx.last(name)
        reload = _windows(seq, lambda v: v in RELOADING, stop)
        waits = _windows(seq, lambda v: v not in RELOADING and v != 0, stop)
        clip = sorted(clips.get(name, ()))
        out[name] = {"reload": reload, "waits": waits, "clip": [[round(t, 1), _round(v)] for t, v in _dedupe(clip)][:60]}
    return out, {n: sorted(s) for n, s in states.items()}


def _dedupe(points):
    out = []
    for t, v in points:
        if not out or out[-1][1] != v:
            out.append((t, v))
    return out


def collect_trails(decoder, ctx):
    """Every gun fired the replay shows: [{t, by, x, y}], x and y the muzzle in cm."""
    out = []
    for t, _, actor, _, bits, payload in ctx.state.event_rpcs.get(TRAIL, ()):
        name = ctx.pawn_name.get(actor)
        if not name:
            continue
        try:
            reader = decoder.BitReader(payload, bits)
            reader.pos = TRAIL_ORIGIN_BIT
            x, y, z = reader.read_quantized_vector(1)
        except Exception:  # the decoder raises its own error type on short data
            continue
        if all(map(math.isfinite, (x, y, z))) and abs(x) < 2e6 and abs(y) < 2e6:
            out.append({"t": round(t, 2), "by": name, "x": round(x), "y": round(y)})
    return sorted(out, key=lambda s: (s["t"], s["by"]))


def merge_recorder_shots(shots, trails, recorder, aim_at):
    """Add the recorder's own shots to the shell list, marked rec. A shell the replay followed
    that left the recorder's gun at the same moment is kept (it has a path) and marked. Else
    the shot has only its muzzle, so x1 and y1 are None and az is the aim direction in
    degrees when the turret was known. Returns the new list, in time order."""
    out = [dict(s) for s in shots]
    mine = [t for t in trails if t["by"] == recorder]
    for trail in mine:
        shell = next((s for s in out if s.get("by") == recorder and abs(s["t"] - trail["t"]) <= 0.6), None)
        if shell:
            shell["rec"] = True
            continue
        az = aim_at(recorder, trail["t"])
        out.append({"t": trail["t"], "end": trail["t"], "x0": trail["x"], "y0": trail["y"], "x1": None, "y1": None,
                    "ammo": None, "by": recorder, "exact": True, "rec": True, "az": None if az is None else round(az)})
    return sorted(out, key=lambda s: s["t"])


# --- Effective build ---------------------------------------------------------------------------

def collect_build(ctx):
    """{name: {stat: [effective, base]}}: Current at spawn against Base, from the stat sets. Base
    is what GameData lists; Current is what the player's talents and components made of it. A
    stat is left out when the replay never sent it."""
    out = {}
    by = {h + f: _by_actor(ctx.handles.get((STATS_SET, h + f), ())) for h in STATS for f in (0, 1)}
    for base, name in STATS.items():
        for actor, rows in by[base].items():
            player = ctx.name_of.get(actor)
            cur = by[base + 1].get(actor)
            low, high = _num(rows[0][4], rows[0][3]), _num(cur[0][4], cur[0][3]) if cur else None
            if player and low is not None:
                out.setdefault(player, {})[name] = [_round(high if high is not None else low, 3), _round(low, 3)]
    health = _by_actor(ctx.handles.get((HEALTH_SET, HEALTH_MAX), ())), _by_actor(ctx.handles.get((HEALTH_SET, HEALTH_MAX + 1), ()))
    for actor, rows in health[0].items():
        player, cur = ctx.name_of.get(actor), health[1].get(actor)
        low = _num(rows[0][4], rows[0][3])
        if player and low is not None:
            high = _num(cur[0][4], cur[0][3]) if cur else None
            out.setdefault(player, {})["MaxHealth"] = [_round(high if high is not None else low, 3), _round(low, 3)]
    return out


# --- Gameplay cues ---------------------------------------------------------------------------

def collect_cues(decoder, ctx):
    """{players, tags, ev: [[t, player, tag]], crits, counts}: crits per player by module,
    pickups, collisions and ability cues as events; high-volume ones as counts."""
    table, names = ctx.table, ctx.name_of
    seen, counts, crits = {}, defaultdict(lambda: defaultdict(int)), defaultdict(lambda: defaultdict(int))
    taken = []
    for rpc in CUE_RPCS:
        for t, _, actor, _, bits, payload in ctx.state.event_rpcs.get(rpc, ()):
            name = names.get(actor)
            if not name:
                continue
            try:
                reader = decoder.BitReader(payload, bits)
                reader.pos = CUE_HEADER
                reader.read_bit()
                tag = table.get(reader.int_packed(), "")
            except Exception:  # the decoder raises its own error type on short data
                continue
            if not tag.startswith(CUE_PREFIX):
                continue
            short = tag[len(CUE_PREFIX):]
            if short.startswith("Vehicle.LastStand"):
                continue
            key = (name, short)
            if t - seen.get(key, -9) < CUE_DEDUPE:
                continue
            seen[key] = t
            if short in CRITS:
                crits[name][CRITS[short]] += 1
                taken.append((t, name, short))
            elif short in COUNTED:
                counts[name][short] += 1
            elif short.startswith(PICKUPS) or short in COLLISIONS or short.startswith(ABILITY_CUES):
                taken.append((t, name, short))
    taken.sort()
    order = sorted({n for _, n, _ in taken})
    kinds = sorted({s for _, _, s in taken})
    return {"players": order, "tags": kinds, "ev": [[round(t, 1), order.index(n), kinds.index(s)] for t, n, s in taken],
            "crits": {n: dict(c) for n, c in sorted(crits.items())}, "counts": {n: dict(c) for n, c in sorted(counts.items())}}


# --- Driving state ----------------------------------------------------------------------------

def loose_sequences(decoder, ctx):
    """{name: [(t, {tag names})]} from ReplicatedLooseTags, in time order. The decoder names the
    property in one group and only numbers it in another, like MinimalReplicationTags."""
    state, names = ctx.state, {LOOSE}
    for path, group in state.groups_by_path.items():
        if path.endswith(".TyrAbilitySystemComponent"):
            names |= {f"handle{h}" for h, n in group["fields"].items() if n == LOOSE}
    seqs = defaultdict(list)
    for (cls, prop), rows in state.raw_prop_samples.items():
        if cls.endswith("AbilitySystemComponent") and prop in names:
            for t, _, actor, bits, payload in rows:
                name = ctx.name_of.get(actor)
                listed = detail.read_tag_list(decoder.BitReader(payload, bits), ctx.table) if name else None
                if listed is not None:
                    seqs[name].append((t, set(listed)))
    for seq in seqs.values():
        seq.sort(key=lambda r: r[0])
    return dict(seqs)


def time_in_state(seq, spans, stop):
    """Seconds spent in each STATE_TAGS state while the tank was seen, and the seconds seen."""
    out = {"seen": round(sum(b - a for a, b in spans), 1)}
    for key, (tag, _) in STATE_TAGS.items():
        windows = _windows([(t, tag in s) for t, s in seq], bool, stop)
        out[key] = round(_overlap(windows, spans), 1)
    return out


def collect_states(decoder, ctx):
    """({name: seconds per state}, {name: [(t, bits)]}): the loose tags as time in each state
    over the time the tank was seen, and the same as a bit mask for the sample rows."""
    seqs = loose_sequences(decoder, ctx)
    totals, steps = {}, {}
    for name, seq in seqs.items():
        spans = ctx.seen(name)
        totals[name] = time_in_state(seq, spans, ctx.last(name))
        steps[name] = [(t, sum(bit for tag, bit in STATE_TAGS.values() if tag in s)) for t, s in seq]
    return totals, steps


# --- Turret aim --------------------------------------------------------------------------------

def collect_aim(decoder, ctx, step=GRID):
    """{name: {t0, step, rel: [degrees], hull: [degrees]}}: the turret's yaw against the hull and
    the hull's own yaw every `step` seconds while the tank was alive and data was fresh."""
    pitch = _by_actor(ctx.state.raw_prop_samples.get(PITCH_YAW, ()))
    hull = defaultdict(list)
    for (cls, prop), rows in ctx.state.raw_prop_samples.items():
        if prop != "ReplicatedMovement":
            continue
        for t, _, actor, bits, payload in rows:
            name = ctx.pawn_name.get(actor)
            if name and (not hull[name] or t - hull[name][-1][0] >= 0.5):
                moved = decoder.try_decode_rep_movement(payload, bits)
                if moved and math.isfinite(moved[0]["rot"][1]):
                    hull[name].append((t, moved[0]["rot"][1]))
    turret = defaultdict(list)
    for actor, rows in pitch.items():
        name = ctx.pawn_name.get(actor)
        if name:
            turret[name] += [(t, turret_relative(p)) for t, _, _, _, p in rows]
    out = {}
    for name, points in turret.items():
        points.sort()
        yaws = sorted(hull.get(name, ()))
        if not points or not yaws:
            continue
        stop = ctx.last(name) or points[-1][0]
        times, hull_times = [p[0] for p in points], [h[0] for h in yaws]
        rel, face, t, first = [], [], math.ceil(points[0][0] / step) * step, None
        while t <= stop:
            i, j = bisect.bisect_right(times, t) - 1, bisect.bisect_right(hull_times, t) - 1
            fresh = i >= 0 and j >= 0 and t - times[i] <= 3 * step and t - hull_times[j] <= 3 * step
            if fresh and first is None:
                first = t
            if first is not None:
                rel.append(round(points[i][1]) if fresh else None)
                face.append(round(yaws[j][1]) if fresh else None)
            t += step
        while rel and rel[-1] is None:
            rel.pop()
            face.pop()
        if rel:
            out[name] = {"t0": first, "step": step, "rel": rel, "hull": face}
    return out


def aim_lookup(aim):
    """aim_at(name, t) -> world azimuth in degrees, or None."""
    def at(name, t):
        line = aim.get(name)
        if not line:
            return None
        i = round((t - line["t0"]) / line["step"])
        if 0 <= i < len(line["rel"]) and line["rel"][i] is not None:
            return (line["hull"][i] + line["rel"][i]) % 360
        return None
    return at


# --- Match clock and objectives ---------------------------------------------------------------------

def collect_clock(state):
    """{t0, left0, world}: at replay second t0 the match clock showed left0 seconds, counting
    down one a second (so it ends at t0 + left0), and world is the offset to the server's clock
    (server seconds = replay seconds + world). None when the replay has neither."""
    game = "BP_TyrGameState_C"
    clock = [(r[0], _num(r[4], r[3])) for r in sorted(state.raw_prop_samples.get((game, "MatchTime"), ()), key=lambda r: r[0])]
    clock = [(t, v) for t, v in clock if v is not None]
    # The 9 to 0 countdown before the match uses the same property; the match itself starts above that.
    live = next(((t, v) for t, v in clock if v > 60), None)
    world = sorted(w - r[0] for r in state.raw_prop_samples.get((game, "ReplicatedWorldTimeSecondsDouble"), ())
                   for w in [_num(r[4], r[3])] if w is not None)
    if not live and not world:
        return None
    return {"t0": round(live[0], 1) if live else None, "left0": round(live[1]) if live else None,
            "world": round(world[len(world) // 2], 1) if world else None}


def collect_objectives(decoder, state):
    """The capture zones' progress and the pickup zones' hold timers.
    capture: [{team, points: [[t, points]], allies: [[t, n]], enemies: [[t, n]]}], one per zone
    that ever sent any, each list thinned to 80 points.
    timers: [{kind, t, end, low}]: each stretch a pickup zone's CurrentCaptureTimer ran down (it
    counts from about 10 s; low 0 means the zone was taken), low the least it reached."""
    zones = defaultdict(dict)
    for key, prop in (("points", "CapturePoints"), ("allies", "NumAllies"), ("enemies", "NumEnemies"), ("team", "PubTeamID")):
        for actor, rows in _by_actor(state.raw_prop_samples.get(("BP_CaptureZone_C", prop), ())).items():
            values = [[round(r[0], 1), struct.unpack("<i", r[4])[0]] for r in rows if r[3] == 32 and len(r[4]) == 4]
            if values:
                zones[actor][key] = values[-1][1] if key == "team" else _thin(values, 80)
    capture = [{"team": z.get("team"), **{k: z[k] for k in ("points", "allies", "enemies") if k in z}}
               for z in zones.values() if any(k in z for k in ("points", "allies", "enemies"))]
    timers = []
    for cls, kind in ZONE_KINDS.items():
        for actor, rows in _by_actor(state.raw_prop_samples.get((cls, "CurrentCaptureTimer"), ())).items():
            run = None
            for t, _, _, bits, payload in rows:
                value = _num(payload, bits)
                if value is None:
                    continue
                value = max(0.0, value)
                if run and (t - run["last"] > 1.5 or value > run["prev"] + 0.3):
                    timers.append(run)
                    run = None
                if run is None:
                    if value <= 0:
                        continue
                    run = {"kind": kind, "t": round(t, 1), "start": t, "low": value, "prev": value, "last": t}
                else:
                    run["low"], run["prev"], run["last"] = min(run["low"], value), value, t
            if run:
                timers.append(run)
    return {"capture": capture, "timers": [{"kind": r["kind"], "t": r["t"], "end": round(r["last"], 1), "low": round(r["low"], 1)}
                                           for r in sorted(timers, key=lambda r: r["t"]) if r["last"] - r["start"] >= 0.5]}


# --- Putting it together ------------------------------------------------------------------------

def collect(decoder, state, match, table):
    """Everything above for one decoded replay: (telemetry additions, per-player series for the
    samples). Adds nothing a replay does not carry; every part may be empty."""
    ctx = Context(state, match, table)
    energy = collect_energy(ctx)
    ammo, ammo_steps = collect_ammo(decoder, ctx)
    trails = collect_trails(decoder, ctx)
    totals, state_steps = collect_states(decoder, ctx)
    aim = collect_aim(decoder, ctx)  # only to point the recorder's muzzle-only shots; orientations (detail.py) carry the turret for the map
    shots = (match.get("telemetry") or {}).get("shots") or []
    for name, line in ammo.items():
        line["shots"] = sum(t["by"] == name for t in trails)
    extra = {"energy": energy, "ammo": ammo, "build": collect_build(ctx), "cue_log": collect_cues(decoder, ctx),
             "states": totals, "clock": collect_clock(state), "objectives": collect_objectives(decoder, state),
             "shots": merge_recorder_shots(shots, trails, ctx.recorder, aim_lookup(aim)), "recorder_shots": sum(t["by"] == ctx.recorder for t in trails)}
    series = {"energy": {n: _series_pct(e, n) for n, e in energy.items()},
              "state": _merge_state(state_steps, ammo_steps)}
    return extra, series


def _series_pct(line, name):
    """Energy as a share of the most the tank can hold, in whole percent: [(t, pct)]."""
    top = line["max"]
    return [(t, min(100, round(100 * v / top))) for t, v in line["pts"]] if top else []


def _merge_state(loose, ammo):
    """{name: [(t, bits)]}: driving state and the reloading bit, one step series per player."""
    out = {}
    for name in set(loose) | set(ammo):
        steps = sorted({t for t, _ in loose.get(name, ())} | {t for t, _ in ammo.get(name, ())})
        l_t, a_t = [t for t, _ in loose.get(name, ())], [t for t, _ in ammo.get(name, ())]
        series = []
        for t in steps:
            i, j = bisect.bisect_right(l_t, t) - 1, bisect.bisect_right(a_t, t) - 1
            bits = loose[name][i][1] if i >= 0 else 0
            if j >= 0 and ammo[name][j][1] in RELOADING:
                bits |= RELOAD_BIT
            series.append((t, bits))
        out[name] = series
    return out
