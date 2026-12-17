"""Saved builds, and which one you were using when.

Replays leave out the recording player's own build, so the app can't see yours.
Instead you mark a saved build as in use, and later matches on that tank count
toward it until you pick another.
"""
from datetime import datetime

from . import buildcode, gamedata


def last(tag):
    return tag.rsplit(".", 1)[-1]


def describe(code):
    """A code as names. `problems` lists anything the current game data disagrees with."""
    build, data = buildcode.decode(code), gamedata.catalog()
    tank, problems = last(build["tank"]), []
    tree = data["trees"].get(tank)
    # Each tank's tree sets its own limits; the talent's general limit can differ.
    limits = {n["talent"]: n["max"] for n in tree["nodes"]} if tree else {}
    talents = []
    for tag, points in build["talents"]:
        key = tag.split("TalentTree.", 1)[-1]
        known = data["talents"].get(key)
        if not known:
            problems.append(f"Talent {last(tag)} isn't in the current game data")
        elif not 0 < points <= limits.get(key, known["max"]):
            problems.append(f"{known['name']} has {points} points, but the maximum is {limits.get(key, known['max'])}")
        talents.append({"key": key, "name": known["name"] if known else last(tag), "points": points,
                        "text": known["text"] if known else ""})
    for tag in build["components"]:
        if tag and last(tag) not in data["components"]:
            problems.append(f"Component {last(tag)} isn't in the current game data")
    if not tree:
        problems.append(f"Tank {tank} isn't in the current game data")
    elif tree["version"] != build["tree_version"]:
        problems.append("This build was made for a different version of the talent tree")
    mains = {n["talent"] for n in tree["nodes"] if n["main"]} if tree else set()
    return {"tank": tank, "name": build["name"], "components": [last(c) for c in build["components"] if c],
            "ammo": [last(a) for a in build["ammo"] if a], "talents": talents,
            "keystone": next((t["key"] for t in talents if t["key"] in mains), None),
            "points": sum(t["points"] for t in talents), "problems": problems}


def make_code(tank, name, components, ammo, points):
    """Build a code from the editor's choices, refusing anything the game data doesn't allow."""
    data = gamedata.catalog()
    tree = data["trees"].get(tank)
    if not tree:
        raise buildcode.BadCode("Unknown tank.")
    if len(components) > 3 or len(set(components)) != len(components) or any(c not in data["components"] for c in components):
        raise buildcode.BadCode("Pick up to three different components.")
    if len(ammo) != 2 or any(a not in data["ammo"] for a in ammo):
        raise buildcode.BadCode("Pick two extra shell types.")
    nodes = {n["talent"]: n for n in tree["nodes"]}
    if any(key not in nodes or type(n) is not int or not 0 <= n <= nodes[key]["max"] for key, n in points.items()):
        raise buildcode.BadCode("A talent has too many points.")
    tags = [data["components"][c]["tag"] for c in components]
    return buildcode.encode({
        "tank": data["tanks"][tank]["tag"], "components": tags + [""] * (3 - len(tags)),
        "ammo": [data["ammo"][a]["tag"] for a in ammo], "name": name.strip()[:40] or "Tyr Up Stats build",
        "tree_name": name.strip()[:40] or "Tyr Up Stats build", "tree_version": tree["version"],
        "talents": [(data["talents"][n["talent"]]["tag"], points[n["talent"]]) for n in tree["nodes"]
                    if points.get(n["talent"])]})


def add(store, text, source=""):
    """Save every code found in some text. Returns (added, already saved, error messages)."""
    added, repeated, errors = 0, 0, []
    codes = buildcode.find_codes(text)
    if not codes:
        errors.append("No build code found. They start with TYR01_.")
    for code in codes:
        try:
            build = describe(code)
        except buildcode.BadCode as error:
            errors.append(f"{code[:16]}…: {error}")
            continue
        with store.db:
            new = store.db.execute("INSERT OR IGNORE INTO builds (code, tank, name, source, created_at) VALUES (?,?,?,?,?)",
                                   (code, build["tank"], build["name"], source[:200], _now())).rowcount
        added, repeated = added + new, repeated + 1 - new
    return added, repeated, errors


def _now():
    return datetime.now().isoformat(timespec="seconds")


def use(store, me, build_id):
    row = store.db.execute("SELECT tank FROM builds WHERE id=?", (build_id,)).fetchone()
    if not row or not me:
        raise buildcode.BadCode("That build no longer exists." if not row else "Choose the active player first.")
    with store.db:
        store.db.execute("INSERT INTO build_use (steam_id, tank, build_id, since) VALUES (?,?,?,?)",
                         (me, row["tank"], build_id, _now()))


def stop(store, me, tank):
    with store.db:
        store.db.execute("INSERT INTO build_use (steam_id, tank, build_id, since) VALUES (?,?,NULL,?)", (me, tank, _now()))


def remove(store, build_id):
    with store.db:
        store.db.execute("DELETE FROM builds WHERE id=?", (build_id,))


def used_in(uses, game):
    """The build in use when a match started, or None."""
    found = None
    for use_ in uses:  # oldest first
        if use_["tank"] == game["tank"] and use_["since"] <= (game["started_at"] or ""):
            found = use_["build_id"]
    return found


def played_keystone(game):
    """The main talent a replay saw you take, as a talent key, or None when unknown."""
    tag = game.get("main_talent")
    return tag.split("TalentTree.", 1)[-1] if tag else None


def saved(store, me, games, summarise):
    """Saved builds with their record. A match counts toward the build in use unless its
    replay shows a different main talent, which means another build was actually played."""
    uses = store.db.execute("SELECT * FROM build_use WHERE steam_id=? ORDER BY id", (me,)).fetchall()
    current = {u["tank"]: u["build_id"] for u in uses}
    rows = [{**dict(row), "detail": describe(row["code"])} for row in store.db.execute("SELECT * FROM builds ORDER BY tank, id DESC")]
    keystone = {row["id"]: row["detail"]["keystone"] for row in rows}
    groups, skipped = {}, {}
    for game in games:
        build_id, played = used_in(uses, game), played_keystone(game)
        if build_id is not None and played and keystone.get(build_id) and played != keystone[build_id]:
            skipped[build_id] = skipped.get(build_id, 0) + 1
            continue
        groups.setdefault(build_id, []).append(game)
    return [{**row, "in_use": current.get(row["tank"]) == row["id"], "skipped": skipped.get(row["id"], 0),
             "record": summarise(groups[row["id"]]) if groups.get(row["id"]) else None} for row in rows]
