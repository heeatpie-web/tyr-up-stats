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
           ("CamoPercentage", r"^Adds [\d.]+% Camouflage \(", "add"))
# Components that change one of those stats for the whole match.
COMPONENTS = {"Bulkheads": ("MaxHealth", "times", 1.085), "ModuleSurger": ("MaxHealth", "add", 100), "Duplicator": ("ShellDamage", "add", 5),
              "CoreInjector": ("AbilityCost", "times", 0.9), "RedirectorGear": ("HullTraverseSpeed", "times", 1.12)}
# Components that change one while something holds, which it may or may not at the moment you spawn.
MAYBE = {"SidescrapeGear": ("HullTraverseSpeed", "times", 1.35), "SensitiveSights": ("ReloadTime", "times", 0.85),
         "ShiftCloak": ("CamoPercentage", "add", 6), "ShellStabilizer": ("ShellDamage", "add", 10)}


def _talents(tank, catalog):
    """{stat: [(talent key, name, how, [value at 1 point, 2, ...])]} for one tank's tree."""
    out = {}
    for node in (catalog["trees"].get(tank) or {}).get("nodes", ()):
        talent = catalog["talents"].get(node["talent"]) or {}
        if node["main"] or not talent.get("point_values"):
            continue
        for stat, pattern, how in TALENTS:
            if re.match(pattern, talent.get("text") or ""):
                out.setdefault(stat, []).append((node["talent"], talent["name"], how, talent["point_values"][:node["max"]]))
    return out


def solve(tank, build, components, catalog=None):
    """[{key, name, points, max}] for the talents whose points the numbers settle, 0 included.
    build: {stat: [effective, base]} from replay_state.collect_build."""
    catalog = catalog or gamedata.catalog()
    found = []
    for stat, talents in _talents(tank, catalog).items():
        if stat not in (build or {}):
            continue
        real, base = build[stat]
        always = [COMPONENTS[c][1:] for c in components if COMPONENTS.get(c, ("",))[0] == stat]
        maybe = [MAYBE[c][1:] for c in components if MAYBE.get(c, ("",))[0] == stat]
        near = 0.51 if stat == "MaxHealth" else max(0.006, abs(real) * 2e-4)   # health is a whole number
        exact = set()
        for points in product(*(range(len(values) + 1) for *_, values in talents)):
            chosen = always + [(how, values[n - 1]) for (_, _, how, values), n in zip(talents, points) if n]
            for steps in ([chosen, chosen + maybe] if maybe else [chosen]):
                # The game adds the flat bonuses first, then all percentages together (12% and 15% make 27%).
                total = (base + sum(v for how, v in steps if how == "add")) * (1 + sum(v - 1 for how, v in steps if how == "times"))
                if abs(total - real) <= near:
                    exact.add(points)
        if len(exact) == 1:
            found += [{"key": key.split(".", 1)[-1], "name": name, "points": n, "max": len(values)}
                      for (key, name, _, values), n in zip(talents, next(iter(exact)))]
    return found
