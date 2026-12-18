"""Saved builds, and which one you were using when.

Replays leave out the recording player's own build, so the app can't see yours.
Instead you mark a saved build as in use, and later matches on that tank count
toward it until you pick another.
"""
import json
from datetime import datetime, timedelta
from itertools import permutations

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


# How sure a HUD read must be before a match is put on a build. Each saved build gets
# the sum of its five icons' scores (two shells, three components), so 5 is perfect.
HUD_MIN = 3.5          # average 0.7 per icon; the right build scores about 4.3
HUD_LEAD = 0.2         # ahead of the next saved build by this much (one wrong icon costs about 0.3)
HUD_NEAR_BEST = 0.08   # each of its icons within this of the best icon in that box
HUD_MATCH = 30 * 60    # seconds after a match starts that reads count, when its length is unknown


def save_hud_read(store, at, slots):
    """Keep one HUD read from the desktop app. Raises ValueError if it isn't one."""
    try:
        when = datetime.fromtimestamp(float(at) / 1000).isoformat(timespec="seconds")
        clean = [{"kind": s["kind"], "scores": [[str(k), round(float(v), 3)] for k, v in s["scores"][:8]]} for s in slots]
    except (TypeError, ValueError, KeyError, OSError, OverflowError):
        raise ValueError("That HUD read is incomplete.") from None
    if [s["kind"] for s in clean] != ["ammo", "ammo", "components", "components", "components"]:
        raise ValueError("That HUD read is incomplete.")
    with store.db:
        store.db.execute("INSERT OR IGNORE INTO hud_reads (at, slots) VALUES (?,?)", (when, json.dumps(clean)))


def _fit(slots, parts):
    """How well one read fits a build's parts, trying every order of the parts within
    each kind, and whether every part is close to the best icon in its box."""
    total, near = 0.0, True

    for kind, boxes in (("ammo", slots[:2]), ("components", slots[2:])):
        wanted = list(parts[kind]) + [None] * (len(boxes) - len(parts[kind]))
        options = []
        for order in set(permutations(wanted)):
            score, close = 0.0, True
            for part, box in zip(order, boxes):
                top = box["scores"][0][1] if box["scores"] else 0.0
                got = dict(box["scores"]).get(part, 0.0) if part else 0.0
                score += got
                # An empty slot in the build should be an empty box on the HUD.
                close = close and (got >= top - HUD_NEAR_BEST if part else top < 0.6)
            options.append((score, close))
        score, close = max(options)
        total, near = total + score, near and close
    return total, near


def from_hud(reads, game, candidates):
    """The saved build a match was played with, judged from HUD reads during it.
    Returns a build id, "other" when the HUD was read but no saved build fits, or None
    when there was no read. `candidates` are this tank's saved builds as (id, parts)."""
    start = game.get("started_at")
    if not start:
        return None
    end = (datetime.fromisoformat(start) + timedelta(seconds=(game.get("duration_s") or HUD_MATCH) + 60)).isoformat()
    during = [r for r in reads if start <= r["at"] <= end]
    if not during:
        return None
    totals = []
    for build_id, parts in candidates:
        fits = [_fit(r["slots"], parts) for r in during]
        totals.append((sum(f[0] for f in fits) / len(fits), sum(f[1] for f in fits) * 2 > len(fits), build_id))
    totals.sort(reverse=True)
    if not totals:
        return "other"
    score, near, build_id = totals[0]
    lead = score - (totals[1][0] if len(totals) > 1 else 0)
    return build_id if score >= HUD_MIN and near and lead >= HUD_LEAD else "other"


LOADOUT_SOURCES = ("your Tyr loadout screen", "Exported from Tyr")


def by_keystone(rows, tank, played):
    """The one saved build a match must have been, when the replay shows your main
    talent and exactly one of your own builds (from Tyr's loadout screen or exported
    from Tyr) for that tank has it. None when that's not certain."""
    if not played:
        return None
    mine = [r for r in rows if r["tank"] == tank and r["source"] in LOADOUT_SOURCES and r["detail"]["keystone"]]
    fits = [r["id"] for r in mine if r["detail"]["keystone"] == played]
    return fits[0] if len(fits) == 1 else None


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
    reads = [{"at": r["at"], "slots": json.loads(r["slots"])} for r in store.db.execute("SELECT * FROM hud_reads ORDER BY at")]
    groups, skipped, seen, guessed = {}, {}, {}, {}
    for game in games:
        played = played_keystone(game)
        candidates = [(row["id"], row["detail"]) for row in rows if row["tank"] == game["tank"]
                      and not (played and row["detail"]["keystone"] and row["detail"]["keystone"] != played)]
        found = from_hud(reads, game, candidates) if reads else None
        if found == "other":
            continue  # the HUD showed a build that isn't saved
        if found is not None:
            seen[found] = seen.get(found, 0) + 1
            groups.setdefault(found, []).append(game)
            continue
        build_id = used_in(uses, game)
        if build_id is not None and played and keystone.get(build_id) and played != keystone[build_id]:
            skipped[build_id] = skipped.get(build_id, 0) + 1
            build_id = None
        if build_id is None:
            build_id = by_keystone(rows, game["tank"], played)
            if build_id is not None:
                guessed[build_id] = guessed.get(build_id, 0) + 1
        if build_id is not None:
            groups.setdefault(build_id, []).append(game)
    return [{**row, "in_use": current.get(row["tank"]) == row["id"], "skipped": skipped.get(row["id"], 0),
             "from_hud": seen.get(row["id"], 0), "from_talent": guessed.get(row["id"], 0),
             "record": summarise(groups[row["id"]]) if groups.get(row["id"]) else None} for row in rows]
