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
- Component triggers: the recorder's own TyrAbilitySystemComponent.ActiveGameplayEffects (a fast
  array, see parse_active_effects) names every effect that is active on you, with the time it
  arrived, so a component that applies an effect when it fires (CascadeGate, CoreAmp, HotChamber,
  ExtendedGearing's speed buff, ...) shows exactly when. Everyone's NetMulticast_InvokeGameplayCue*_FromSpec
  RPCs name the effect behind a cue (the effect class is at bit 17), and everyone's
  MinimalReplicationTags carry short-lived component tags (Gameplay.Components.CoreAmp.Buff, ...).
  See collect_component_events.
- Turret: BPC_TurretBaseComponent_C.ReplicatedPitchAndYaw, low 12 bits only: turret yaw
  relative to the hull, 2048 = straight ahead. World aim = hull yaw + relative yaw (median
  error 0.8 degrees over 147 traced shells). The high 12 bits are not validated and unused.
"""
import bisect
import math
import re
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
         36: "GunTraverseSpeed", 44: "ShellVelocity", 64: "CamoPercentage",
         4: "MaxStrafingSpeed", 26: "AbilityCooldown", 38: "GunMaxDepression", 48: "BaseDispersionPenalty",
         50: "MovementDispersionPenalty", 52: "HullTraverseDispersionPenalty", 54: "TurretTraverseDispersionPenalty",
         56: "FiringDispersionPenalty", 58: "DispersionReductionSpeed", 60: "PreciseDispersionTime", 80: "ShellSwapTime",
         82: "SecondaryShells", 84: "TertiaryShells"}
# The same for the energy set. The names of the five gains are ours: each was found by which talent goes with a
# change in it, in 255 players with no exception.
ENERGY_STATS = {4: "InitialAbilityResource", 6: "DamageDealtEnergy", 8: "DamageTakenEnergy", 10: "BounceEnergy",
                14: "SpottingAssistEnergy", 18: "TrackingAssistEnergy"}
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
    for group, stats in ((STATS_SET, STATS), (ENERGY, ENERGY_STATS)):
        by = {h + f: _by_actor(ctx.handles.get((group, h + f), ())) for h in stats for f in (0, 1)}
        for base, name in stats.items():
            for actor, rows in by[base].items():
                player = ctx.name_of.get(actor)
                cur = by[base + 1].get(actor)
                low, high = _num(rows[0][4], rows[0][3]), _num(cur[0][4], cur[0][3]) if cur else None
                if player and low is not None:
                    places = 3 if abs(low) >= 2 else 6   # an energy gain is 0.005 to 0.035
                    out.setdefault(player, {})[name] = [_round(high if high is not None else low, places), _round(low, places)]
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


# --- Component triggers ------------------------------------------------------------------------

ACTIVE_EFFECTS = "ActiveGameplayEffects"
SPEC_CUES = ("NetMulticast_InvokeGameplayCueExecuted_FromSpec", "NetMulticast_InvokeGameplayCueAddedAndWhileActive_FromSpec",
             "NetMulticast_InvokeGameplayCueAdded_FromSpec")
SPEC_EFFECT_BIT = 17      # an effect-spec cue RPC: 17 header bits, then the effect class as a packed net guid
EFFECT_DEF_HANDLE, EFFECT_DURATION_HANDLE, EFFECT_START_HANDLE = 27, 34, 52   # properties of an active effect: its class, its duration (-1 = until removed), the server time it was applied
EFFECT_PREFIX = "GE_Components_"
START_SAME = 0.05        # seconds: the same application listed again
LOADOUT_WINDOW = 1.0      # seconds after the first effect list: those are the permanent loadout effects
MAX_EVENTS = 300          # per player
# Effects that stay on you or refresh every second are state, not a trigger.
PASSIVE_EFFECT = re.compile(r"(Timer|Tracker|Remover|PeriodicBuff)$|^(ExtendedGearing|OverflowShunt)$")
# effect class -> (component, how, counted). counted events are what the per-player count adds up;
# the others (a payoff after the trigger) are only listed. Everything below was seen in real
# replays; an effect not listed falls back to its name (GE_Components_<Component><What>).
EFFECT_TRIGGERS = {
    "GE_Components_CascadeGateActivationEffect": ("CascadeGate", "ability used", True),
    "GE_Components_CascadeGateBuff": ("CascadeGate", "energy boost", False),
    "GE_Components_CoreAmpBuff": ("CoreAmp", "next shot armed", True),
    "GE_AmmunitionHit_CoreAmpAbilityResourceGrant": ("CoreAmp", "energy from the armed shot", False),
    "GE_Components_ExtendedGearing_SpeedBuff": ("ExtendedGearing", "speed buff", True),
    "GE_Components_SenseOverdrive": ("SenseOverdrive", "spotted", True),
    "GE_Components_AdaptiveHardeningPeriodicApplier": ("AdaptiveHardening", "spotted", True),
    "GE_Components_ShellDamagePercentTimed_2secs": ("HotChamber", "reload complete, 2 s damage window", True),
    "GE_Components_RedirectorGearBuff": ("RedirectorGear", "reloading", True),
    "GE_Components_HullBellowsHeal": ("HullBellows", "ram heal", True),
    "GE_Components_HullBellowsStackTracker": ("HullBellows", "stack gained", False),  # the heal is the trigger
    "GE_Components_CalibrationAgitatorActiveBuff": ("Agitator", "bounce or hit", True),
    "GE_Components_AdvancedRepairGearEnergyGain": ("RepairMechanism", "repair finished", True),
    "GE_Components_DriftSparker_OverflowTrigger": ("DriftSparker", "drift boost", True),
}
# Short-lived component tags on a player (MinimalReplicationTags), seen when the tag appears.
TAG_TRIGGERS = {
    "CoreAmp.Buff": ("CoreAmp", "next shot armed", True),
    "HullBellows.Stack": ("HullBellows", "stack gained", False),
    "WeaknessAnalyzer.Cooldown": ("WeaknessAnalyzer", "module damaged", True),
}
COMPONENT_TAG = "Gameplay.Components."
HEAL_COMPONENT, HEAL_WINDOW, HEAL_SHARE = "PowerConverter", (-0.3, 0.9), 0.6   # seconds around a cast; of the ability cost
SOURCE_ORDER = ("cue", "effect", "spec", "tag", "health")   # which source wins when two report the same component of one player


def _leaf(path):
    """'Default__GE_Components_CoreAmpBuff_C' -> 'GE_Components_CoreAmpBuff'."""
    leaf = (path or "").rsplit("/", 1)[-1].rsplit(".", 1)[-1]
    leaf = leaf[len("Default__"):] if leaf.startswith("Default__") else leaf
    return leaf[:-2] if leaf.endswith("_C") else leaf


def component_names(table):
    """Names of the components the replay's tag table knows ('CoreAmp'), longest first."""
    names = {t[len(COMPONENT_TAG):] for t in table.values() if t.startswith(COMPONENT_TAG) and t.count(".") == 2}
    return sorted(names, key=len, reverse=True)


def classify_effect(leaf, names):
    """(component, how, counted) for an effect class that a component applies when it fires, or
    None for the permanent loadout and tracking effects."""
    if leaf in EFFECT_TRIGGERS:
        return EFFECT_TRIGGERS[leaf]
    if not leaf.startswith(EFFECT_PREFIX):
        return None
    rest = leaf[len(EFFECT_PREFIX):]
    if PASSIVE_EFFECT.search(rest):
        return None
    comp = next((n for n in names if rest.startswith(n)), None)
    return (comp, "effect applied", True) if comp else None


def parse_active_effects(decoder, payload, bits, paths):
    """([removed ids], [{id, effect, duration, start}]) from one ActiveGameplayEffects update, or None
    when it does not read cleanly. The update is a fast-array delta behind one flag bit:
    key, base key, removed count, changed count, the removed ids, then per changed effect its id
    and its properties as (packed handle, packed bit size, value) until handle 0. The effect's
    class is a packed net guid; `paths` names it (Default__GE_..._C)."""
    try:
        reader = decoder.BitReader(payload, bits)
        reader.read_bit()
        reader.u32(), reader.u32()
        removed_n, changed_n = reader.u32(), reader.u32()
        if removed_n > 500 or changed_n > 500:
            return None
        removed = [reader.u32() for _ in range(removed_n)]
        items = []
        for _ in range(changed_n):
            item = {"id": reader.u32(), "effect": None, "duration": None, "start": None}
            while True:
                handle = reader.int_packed()
                if handle == 0:
                    break
                size = reader.int_packed()
                if size > reader.bits_left():
                    return None
                value = reader.read_bits_bytes(size) if size else b""
                if handle == EFFECT_DEF_HANDLE and size:
                    item["effect"] = _leaf(paths.get(decoder.BitReader(value, size).int_packed()))
                elif handle == EFFECT_DURATION_HANDLE and size == 32:
                    item["duration"] = struct.unpack("<f", value)[0]
                elif handle == EFFECT_START_HANDLE and size == 32:
                    item["start"] = struct.unpack("<f", value)[0]
            items.append(item)
        return removed, items
    except Exception:  # the decoder raises its own error type on short data
        return None


def _effect_events(decoder, ctx, names):
    """[(t, who, component, how, counted, end)] for the recorder's own effects, from the
    ActiveGameplayEffects updates. An effect first listed within LOADOUT_WINDOW of the first list,
    or one a component applies when your loadout is applied, is permanent state, not a trigger.
    An id listed again with a new start time (or another class) is a new application. `end` is
    when the effect was removed again (None when it never was)."""
    paths = getattr(ctx.state, "guid_paths", {})
    permanent = {p.rsplit("/", 1)[-1] for p in gamedata.effects()["loadout"]} - set(EFFECT_TRIGGERS)
    rows = sorted(ctx.state.event_rpcs.get(ACTIVE_EFFECTS, ()), key=lambda r: r[0])
    out, live, first = [], {}, {}
    for t, _, actor, _, bits, payload in rows:
        who = ctx.name_of.get(actor)
        parsed = parse_active_effects(decoder, payload, bits, paths) if who else None
        if parsed is None:
            continue
        removed, items = parsed
        first.setdefault(who, t)
        for key in removed:
            if (who, key) in live:
                out[live.pop((who, key))[0]][5] = round(t, 2)
        for item in items:
            key, known = (who, item["id"]), live.get((who, item["id"]))
            if known and known[1] == item["effect"] and (item["start"] is None or known[2] is None or abs(item["start"] - known[2]) < START_SAME):
                continue
            if known:                                   # the same id applied again: the old one is over
                out[known[0]][5] = round(t, 2)
                live.pop(key)
            if t - first[who] <= LOADOUT_WINDOW or item["effect"] in permanent:
                continue
            found = classify_effect(item["effect"] or "", names)
            if found:
                live[key] = (len(out), item["effect"], item["start"])
                out.append([t, who, *found, None])
    return out


def _spec_events(decoder, ctx, names):
    """[(t, who, component, how, counted, None)] from cues that name the effect behind them (any player)."""
    paths, out = getattr(ctx.state, "guid_paths", {}), []
    for rpc in SPEC_CUES:
        for t, _, actor, _, bits, payload in ctx.state.event_rpcs.get(rpc, ()):
            who = ctx.name_of.get(actor)
            try:
                reader = decoder.BitReader(payload, bits)
                reader.pos = SPEC_EFFECT_BIT
                leaf = _leaf(paths.get(reader.int_packed()))
            except Exception:  # the decoder raises its own error type on short data
                continue
            found = classify_effect(leaf, names) if who else None
            if found:
                out.append([t, who, *found, None])
    return out


def _cue_events(decoder, ctx):
    """[(t, who, component, how, True, None)] from GameplayCue.Components.* cues (every player but you)."""
    out = []
    for rpc in CUE_RPCS:
        for t, _, actor, _, bits, payload in ctx.state.event_rpcs.get(rpc, ()):
            who = ctx.name_of.get(actor)
            try:
                reader = decoder.BitReader(payload, bits)
                reader.pos = CUE_HEADER
                reader.read_bit()
                tag = ctx.table.get(reader.int_packed(), "")
            except Exception:  # the decoder raises its own error type on short data
                continue
            if who and tag.startswith(CUE_PREFIX + COMPONENT_TAG[len("Gameplay."):]):
                out.append([t, who, tag[len(CUE_PREFIX + COMPONENT_TAG[len("Gameplay."):]):], "cue", True, None])
    return out


def _tag_events(seqs):
    """[(t, who, component, how, True, end)] when a short-lived component tag appears on a player.
    seqs is detail._tag_sequences."""
    out = []
    for who, seq in seqs.items():
        open_, prev = {}, set()
        for t, tags in seq:
            for tag in tags - prev:
                short = tag[len(COMPONENT_TAG):] if tag.startswith(COMPONENT_TAG) else None
                if short in TAG_TRIGGERS:
                    comp, how, counted = TAG_TRIGGERS[short]
                    open_[tag] = len(out)
                    out.append([t, who, comp, how, counted, None])
            for tag in prev - tags:
                if tag in open_:
                    out[open_.pop(tag)][5] = round(t, 2)
            prev = tags
    return out


def owned_components(ctx, seqs):
    """{player: {component}}: the components a player carries. Everyone else's are in their tags
    (Gameplay.Components.X, no deeper); yours are read from the effects sent at spawn."""
    out = {who: {tag[len(COMPONENT_TAG):] for _, tags in seq for tag in tags
                 if tag.startswith(COMPONENT_TAG) and tag.count(".") == 2} for who, seq in seqs.items()}
    mine = loadout.collect(ctx.state, ctx.match.get("players") or []) if hasattr(ctx.state, "guid_paths") else None
    if mine:
        out.setdefault(mine["player"], set()).update(mine.get("components") or ())
    return out


def _heal_events(ctx, energy, owners):
    """[(t, who, 'PowerConverter', how, True, None)]: the component heals you for the energy an
    ability cost, which shows as a health rise of about that much within a second of the cast.
    Only read for the recorder: over 7 casts it was exact (+28 or +29 for a cost of 28.5, about
    0.2 s after each cast), while another player's health is only sampled now and then, so a
    heal zone could pass for it."""
    health = detail.collect_health(ctx.state)
    actor_of = {name: actor for actor, name in ctx.name_of.items()}
    out = []
    for who, line in energy.items():
        if who != ctx.recorder or HEAL_COMPONENT not in owners.get(who, ()) or not line.get("cost"):
            continue
        points = health.get(actor_of.get(who), [])
        for cast in line["casts"]:
            for (_, before), (t, after) in zip(points, points[1:]):
                if cast + HEAL_WINDOW[0] <= t <= cast + HEAL_WINDOW[1] and after - before >= HEAL_SHARE * line["cost"]:
                    out.append([t, who, HEAL_COMPONENT, "healed for the ability's energy cost", True, None])
                    break
    return out


def collect_shell_blocks(ctx):
    """{name: [[t, blocks left], ...]} for Terrapin's Armored Shell: 3 when it closes, one less for each
    shot it stops, 0 when it breaks, runs out or is dropped. The exact end the ability cues don't give."""
    seqs = defaultdict(list)
    for t, _, actor, bits, payload in ctx.state.raw_prop_samples.get(("TyrAttributeSetTerrapin", "CurrentValue"), ()):
        name, left = ctx.name_of.get(actor), _num(payload, bits)
        if name and left is not None and math.isfinite(left) and 0 <= left <= 20:
            seqs[name].append((round(t, 1), round(left)))
    out = {}
    for name, seq in seqs.items():
        steps = []
        for t, left in sorted(seq, key=lambda r: r[0]):
            if not steps or steps[-1][1] != left:
                steps.append([t, left])
        out[name] = steps
    return out


def collect_component_events(decoder, ctx, energy=None):
    """{events: {player: [{t, component, how, end?}]}, counts: {player: {component: n}}, sources}.
    Five readings of "this component just fired", each exact in time:
      cue    GameplayCue.Components.* on any player but you (DriftSparker, FrictionCapacitor);
      effect the recorder's own ActiveGameplayEffects list: the effect a component applies when it fires;
      spec   the effect class behind an effect-spec cue, any player;
      tag    a short-lived component tag on any player;
      health PowerConverter, recorder only: a health rise of about the ability's cost right after a cast.
    When two sources report the same component of one player only the best one is kept (SOURCE_ORDER),
    so nothing is counted twice. Passive components (a stat on your tank for the whole match) leave
    no trace and are never listed. counts only add events marked counted, not a payoff after one."""
    names = component_names(ctx.table)
    seqs = detail._tag_sequences(decoder, ctx.state, ctx.table, ctx.name_of)
    by_source = {"cue": _cue_events(decoder, ctx), "effect": _effect_events(decoder, ctx, names),
                 "spec": _spec_events(decoder, ctx, names), "tag": _tag_events(seqs),
                 "health": _heal_events(ctx, energy or {}, owned_components(ctx, seqs))}
    best = {}
    for rank, source in enumerate(SOURCE_ORDER):
        for t, who, comp, how, counted, end in by_source[source]:
            if counted:
                best.setdefault((who, comp), rank)
    events, counts = defaultdict(list), defaultdict(lambda: defaultdict(int))
    sources = defaultdict(set)
    for rank, source in enumerate(SOURCE_ORDER):
        for t, who, comp, how, counted, end in by_source[source]:
            if counted and best.get((who, comp), rank) != rank:
                continue
            stop = ctx.last(who)
            if stop is not None and t > stop + 1:
                continue
            row = {"t": round(t, 2), "component": comp, "how": how}
            if end is not None:
                row["end"] = end
            events[who].append(row)
            sources[who].add(source)
            if counted:
                counts[who][comp] += 1
    return {"events": {w: sorted(e, key=lambda r: (r["t"], r["component"]))[:MAX_EVENTS] for w, e in sorted(events.items())},
            "counts": {w: dict(sorted(c.items())) for w, c in sorted(counts.items())},
            "sources": {w: sorted(s) for w, s in sorted(sources.items())}}


def merge_component_counts(cues, found):
    """Add the new per-player counts to the cue summary's component_triggers without changing a
    count the cues already have. cues is the telemetry's `cues` dict (changed in place)."""
    if not found["counts"]:
        return
    merged = cues.setdefault("component_triggers", {})
    for who, comps in found["counts"].items():
        mine = merged.setdefault(who, {})
        for comp, n in comps.items():
            mine.setdefault(comp, n)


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
    components = collect_component_events(decoder, ctx, energy)
    if isinstance((match.get("telemetry") or {}).get("cues"), dict):
        merge_component_counts(match["telemetry"]["cues"], components)
    extra = {"energy": energy, "ammo": ammo, "component_events": components["events"], "component_sources": components["sources"], "build": collect_build(ctx), "cue_log": collect_cues(decoder, ctx), "shell_blocks": collect_shell_blocks(ctx),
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
