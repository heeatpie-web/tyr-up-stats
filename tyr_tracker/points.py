"""Talent points from the stats a tank really had.

A replay gives every tank's base stats and the stats it spawned with. What lies between
is the player's talents and components, and GameData says how much each point of each
talent adds. So the points are found by trying them all and keeping the ones that give
exactly the number the replay has: no fit, no guess. A stat with no exact answer, or with
more than one, is left out. (The idea of comparing base with real stats is PoPi's.)

It doesn't find components that only act on an event, such as Kinetic Absorber: they change
no stat. See HIDDEN.
"""
import re
from itertools import product

from . import gamedata

# Components seen on nobody in 149 matches, while every other one was. So a slot the replay doesn't name
# is most likely one of these; it could also be empty, or missed.
HIDDEN = ("CatalyticReservoir", "KineticAbsorber", "WeaknessAnalyzer")
SLOTS = 3

# stat -> what the text of a talent that changes it looks like, and how its value applies.
TALENTS = (("MaxHealth", r"^Increases Max Health by [\d.]+ \(", "add"),
           ("ShellDamage", r"^Increases base Shell Damage by [\d.]+ \(", "add"),
           ("HullTraverseSpeed", r"^Increases Hull Rotation Speed by [\d.]+% \(", "times"),
           ("TurretTraverseSpeed", r"^Increases Turret Rotation Speed by [\d.]+% \(", "times"),
           ("ReloadTime", r"^Reduces Reload Time by [\d.]+ seconds? \(", "add"),
           ("IntraClipReloadTime", r"^Reduces Intraclip Reload Time by [\d.]+ seconds? \(", "add"),
           ("AbilityCost", r"^Reduces Ability Energy Cost by [\d.]+ \(", "add"),
           ("MaxReverseSpeed", r"^Increases Max Reverse Speed by [\d.]+ kph \(", "add"),
           ("ShellVelocity", r"^Increases base Shell Velocity by [\d.]+% \(", "times"),
           ("CamoPercentage", r"^Adds [\d.]+% Camouflage \(", "add"),
           ("InitialAbilityResource", r"^Increases Starting Energy by [\d.]+ \(", "add"),
           ("DamageDealtEnergy", r"^Amplifies Energy gain from dealing damage by ", "times"),
           ("DamageTakenEnergy", r"^Amplifies Energy gain from taking damage by ", "times"),
           ("BounceEnergy", r"^Amplifies Energy gain from bouncing enemy shots by ", "times"),
           ("SpottingAssistEnergy", r"^Amplifies Energy gain from spotting assists by ", "times"),
           ("TrackingAssistEnergy", r"^Amplifies Energy gain from tracking assists by ", "times"),
           ("AbilityCooldown", r"^Reduces Ability Cooldown by ", "add"),
           ("GunMaxDepression", r"^Increases Max Gun Depression by ", "add"),
           ("BaseDispersionPenalty", r"^Reduces base Aiming Dispersion by ", "times"),
           ("MovementDispersionPenalty", r"^Reduces Movement Dispersion on aiming by ", "times"),
           ("HullTraverseDispersionPenalty", r"^Reduces Hull Rotation Dispersion on aiming by ", "times"),
           ("TurretTraverseDispersionPenalty", r"^Reduces Turret Rotation Dispersion on aiming by ", "times"),
           ("FiringDispersionPenalty", r"^Reduces Firing Dispersion on aiming by ", "times"),
           ("DispersionReductionSpeed", r"^Increases Aim Speed by ", "times"),
           ("PreciseDispersionTime", r"^Reduces time to enter Precision Aiming by ", "add"),
           ("ShellSwapTime", r"^Reduces Shell Swap Time by ", "add"),
           ("MaxStrafingSpeed", r"^Increases Max Strafing Speed by ", "add"),
           ("AccelerationTime", r"^Increases Acceleration by ", "times"),
           ("SecondaryShells", r"^Increases Starting Secondary Shells by ", "add"),
           ("TertiaryShells", r"^Increases Starting Tertiary Shells by ", "add"),
           ("MaxAbilityResource", r"^Increases Max Energy by ", "add"),                    # these two come from seen()
           ("AbilityDuration", r"^Increases the duration of the Repulsor bubble by ", "add"))
# Components that change one of those stats for the whole match.
COMPONENTS = {"Bulkheads": [("MaxHealth", "times", 1.085)], "ModuleSurger": [("MaxHealth", "add", 100)], "Duplicator": [("ShellDamage", "add", 5), ("SecondaryShells", "times", 2)],
              "CoreInjector": [("AbilityCost", "times", 0.9)], "RedirectorGear": [("HullTraverseSpeed", "times", 1.12)],
              "EnergyExpander": [("InitialAbilityResource", "times", 1.3), ("MaxAbilityResource", "times", 1.3)], "PowerConverter": [("AbilityCooldown", "times", 0.75)],
              "Synchronizer": [("InitialAbilityResource", "add", 7.5), ("SpottingAssistEnergy", "times", 1.5), ("TrackingAssistEnergy", "times", 1.5)],
              "Agitator": [("DispersionReductionSpeed", "times", 1.1), ("BaseDispersionPenalty", "times", 0.9)]}
# Components that change one while something holds, which it may or may not at the moment you spawn.
MAYBE = {"SidescrapeGear": [("HullTraverseSpeed", "times", 1.35)], "SensitiveSights": [("ReloadTime", "times", 0.85), ("DispersionReductionSpeed", "times", 1.15)],
         "ShiftCloak": [("CamoPercentage", "add", 6)], "CamoWeb": [("CamoPercentage", "times", 1.25)], "ShellStabilizer": [("ShellDamage", "add", 10)]}


def seen(tank, name, telemetry, end, catalog=None):
    """{stat: [effective, base]} for what a replay shows without sending it as a stat: how much energy the tank can
    hold, and how long a Helio's bubbles stood (they go up in steps of 1.2 s; one cut short by the match's end says nothing)."""
    stats = ((catalog or gamedata.catalog())["tanks"].get(tank) or {}).get("stats") or {}
    most, out = ((telemetry or {}).get("energy") or {}).get(name, {}).get("max"), {}
    if most and stats.get("MaxAbilityResource"):
        out["MaxAbilityResource"] = [most, stats["MaxAbilityResource"]]
    base = stats.get("AbilityDuration")
    if tank == "Slow" and base:
        stood = [b["end"] - b["t"] for b in (telemetry or {}).get("abilities") or () if b["kind"] == "bubble" and b.get("player") == name
                 and b.get("end") is not None and b["end"] < end - 0.5]
        steps = [round((s - base) / 1.2) for s in stood if s > base - 0.15 and abs((s - base) / 1.2 - round((s - base) / 1.2)) < 0.15]
        if steps:
            out["AbilityDuration"] = [round(base + 1.2 * max(steps), 1), base]
    return out


_trees = {}   # tank -> (the catalog it was read from, _talents): asked for every player of every match


def _talents(tank, catalog):
    """{stat: [(talent key, name, how, [value at 1 point, 2, ...])]} for one tank's tree. Don't change what it returns."""
    known = _trees.get(tank)
    if known and known[0] is catalog:
        return known[1]
    out = {}
    for node in (catalog["trees"].get(tank) or {}).get("nodes", ()):
        talent = catalog["talents"].get(node["talent"]) or {}
        if node["main"] or not talent.get("point_values"):
            continue
        for stat, pattern, how in TALENTS:
            if re.match(pattern, talent.get("text") or ""):
                out.setdefault(stat, []).append((node["talent"], talent["name"], how, talent["point_values"][:node["max"]]))
    _trees[tank] = (catalog, out)
    return out


def solve(tank, build, components, catalog=None, named=None):
    """[{key, name, points, max}] for the talents whose points the numbers settle, 0 included.
    build: {stat: [effective, base]} from replay_state.collect_build. named: the talents the replay
    names for this player, or None when it names none: an answer must take exactly those."""
    catalog = catalog or gamedata.catalog()
    found = []
    for stat, talents in _talents(tank, catalog).items():
        if stat not in (build or {}):
            continue
        real, base = build[stat]
        always = [e[1:] for c in components for e in COMPONENTS.get(c, ()) if e[0] == stat]
        maybe = [e[1:] for c in components for e in MAYBE.get(c, ()) if e[0] == stat]
        # Health is a whole number; an energy gain or a dispersion is so small that only its own size is a fair measure.
        near = 0.51 if stat == "MaxHealth" else 0.06 if stat == "MaxAbilityResource" else max(0.006, abs(real) * 2e-4) if abs(base) >= 2 or not base else abs(real) * 1.2e-3
        exact = set()
        for points in product(*(range(len(values) + 1) for *_, values in talents)):
            chosen = always + [(how, values[n - 1]) for (_, _, how, values), n in zip(talents, points) if n]
            for steps in (chosen + [m for m, on in zip(maybe, held) if on] for held in product((False, True), repeat=len(maybe))):
                # The game adds the flat bonuses first, then all percentages together (12% and 15% make 27%).
                total = (base + sum(v for how, v in steps if how == "add")) * (1 + sum(v - 1 for how, v in steps if how == "times"))
                if abs(total - real) <= near:
                    exact.add(points)
        if named:
            exact = {e for e in exact if all((n > 0) == (key.split(".", 1)[-1] in named) for (key, *_), n in zip(talents, e))}
        if len(exact) == 1:
            found += [{"key": key.split(".", 1)[-1], "name": name, "points": n, "max": len(values)}
                      for (key, name, _, values), n in zip(talents, next(iter(exact)))]
    return found
