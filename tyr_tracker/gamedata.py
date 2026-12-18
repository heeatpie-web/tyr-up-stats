"""Official names, talents and pictures from Stoke Games' GameData repository."""
import csv
import json
import os
import sys
from functools import lru_cache
from pathlib import Path

BASE = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
ROOT = Path(os.environ.get("TYR_GAMEDATA", BASE / "vendor" / "GameData"))
COMMUNITY = BASE / "vendor" / "community" / "tanks.csv"
IMAGES = ("vehicles", "components", "talents", "ammo", "abilities", "minimap")


@lru_cache(maxsize=1)
def catalog():
    """Everything the dashboard needs, keyed by the last part of each tag.
    Empty when the submodule is missing; the app then shows codenames."""
    out = {"changelist": None, "tanks": {}, "components": {}, "talents": {}, "ammo": {}, "trees": {}}
    try:
        data = json.loads((ROOT / "generated" / "runtime.json").read_text(encoding="utf-8"))
    except OSError:
        return out
    last = lambda item: item["key"].rsplit(".", 1)[-1]
    out["changelist"] = data["metadata"]["sourceChangelist"]
    codename = {v["id"]: last(v) for v in data["vehicles"]}
    out["tanks"] = {last(v): {"id": v["id"], "name": v["name"], "class": v["classLabel"], "tag": v["key"],
                              "ability": (v.get("ability") or {}).get("name"),
                              "weight_kg": v.get("weightKg"),
                              "stats": v.get("stats") or {},
                              "native_components": [c["key"].rsplit(".", 1)[-1] for c in (v.get("nativeComponents") or ()) if isinstance(c, dict) and c.get("key")]}
                    for v in data["vehicles"]}
    out["components"] = {last(c): {"id": c["id"], "name": c["name"].title(), "tag": c["key"], "text": c["description"],
                                   "category": c["category"]} for c in data["components"]}
    out["ammo"] = {last(a): {"id": a["id"], "name": a.get("displayName") or a["name"], "tag": a["key"],
                             "text": a.get("description", ""), "selectable": a["selectable"]} for a in data["ammo"]}
    by_id = {t["id"]: t for t in data["talents"]}
    for t in data["talents"]:
        out["talents"][t["key"].split("TalentTree.", 1)[-1]] = {
            "id": t["id"], "name": t["name"], "text": t["description"], "max": t["maxPoints"], "tag": t["key"]}
    for tree in data["talentTrees"]:
        out["trees"][codename[tree["vehicleId"]]] = {"version": tree["version"], "nodes": [
            {"talent": by_id[n["talentId"]]["key"].split("TalentTree.", 1)[-1], "tier": n["tier"], "row": n["row"],
             "max": n["maxPoints"], "main": n["isKeystone"]} for n in tree["nodes"] if n["talentId"] in by_id]}
    return out


def part_name(tank, kind, part):
    """The in-game name of a talent, component or shell, or None if it isn't known."""
    if kind == "shell":
        found = catalog()["ammo"].get(part)
    else:
        found = catalog()["components"].get(part) if kind == "component" else catalog()["talents"].get(f"{tank}.{part}")
    return found["name"] if found else None


LOADOUT_APPLIED = "Gameplay.Event.LoadoutApplied"


@lru_cache(maxsize=1)
def effects():
    """Which talents and components each game effect belongs to, keyed by the effect's
    package path as a replay names it ('/Game/.../GE_MaxHealth'). `loadout` holds the
    effects a part applies the moment your loadout is applied; `any` every effect.
    Talents are 'Slow.Talent011', components 'RedirectorGear'. Empty without GameData."""
    out = {"loadout": {}, "any": {}, "keystones": set(), "detectable": set()}
    try:
        data = json.loads((ROOT / "generated" / "runtime.json").read_text(encoding="utf-8"))
    except OSError:
        return out
    for kind in ("talents", "components"):
        for item in data[kind]:
            key = item["key"].split("TalentTree.", 1)[-1] if kind == "talents" else item["key"].rsplit(".", 1)[-1]
            for binding in item.get("effectBindings") or ():
                path = binding["effectPath"].split(".", 1)[0]
                out["any"].setdefault(path, set()).add(key)
                if binding["eventTag"] == LOADOUT_APPLIED:
                    out["loadout"].setdefault(path, set()).add(key)
                    out["detectable"].add(key)
    by_id = {t["id"]: t["key"].split("TalentTree.", 1)[-1] for t in data["talents"]}
    out["keystones"] = {by_id[n["talentId"]] for tree in data["talentTrees"] for n in tree["nodes"]
                        if n["isKeystone"] and n["talentId"] in by_id}
    return out


def image(kind, name):
    """A picture's path, or None. Only plain names in known folders are allowed."""
    if kind not in IMAGES or not name.replace("-", "").isalnum():
        return None
    path = ROOT / "assets" / "images" / ("maps/minimap" if kind == "minimap" else kind) / f"{name}.png"
    return path if path.is_file() else None


@lru_cache(maxsize=1)
def community():
    """Averages from 938 matches shared by other players (CC0, August 2026)."""
    from .tanks import DISPLAY
    codes = {name: code for code, name in DISPLAY.items()}
    try:
        with COMMUNITY.open(encoding="utf-8", newline="") as file:
            return {codes[r["tank"]]: {"games": int(r["games"]), "winrate": float(r["winrate"]) / 100,
                                       "damage": float(r["avg_damage"]), "kills": float(r["avg_kills"]),
                                       "assist": float(r["avg_assist"]), "blocked": float(r["avg_blocked"])}
                    for r in csv.DictReader(file) if r["tank"] in codes}
    except OSError:
        return {}
