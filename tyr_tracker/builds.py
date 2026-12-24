"""Saved builds, and which one you were using when.

A replay shows which talents (not how many points), components and shells you took
(see loadout.py), so a match goes on the saved build that has exactly those talents.
Otherwise HUD reads decide, or the build you marked as in use, or your main talent.
"""
import copy
import json
from datetime import datetime, timedelta
from itertools import permutations

from . import buildcode, gamedata, tanks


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
        raise buildcode.BadCode("That build no longer exists." if not row else "The app doesn't know which player is you yet. That comes with your first match; the build is saved until then.")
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


def extra(db, match_id):
    """The replay's extra data for one match (store.EXTRA keys), or {}."""
    row = db.execute("SELECT data FROM match_extra WHERE match_id=?", (match_id,)).fetchone()
    return json.loads(row["data"]) if row else {}


_loadouts = {}  # (database file, match id, size of its extra data) -> loadout or None


def replay_loadouts(db):
    """match id -> the loadout the replay shows for its recording player. A match's extra
    data is megabytes of telemetry, so it is read once; only a changed size reads it again."""
    out, where = {}, db.execute("PRAGMA database_list").fetchone()["file"] or id(db)
    for row in db.execute("SELECT match_id, LENGTH(CAST(data AS BLOB)) AS size FROM match_extra").fetchall():
        key = (where, row["match_id"], row["size"])
        if key not in _loadouts:
            found = db.execute("SELECT json_extract(data, '$.loadout') FROM match_extra WHERE match_id = ?", (row["match_id"],)).fetchone()[0]
            _loadouts[key] = json.loads(found) if found else None
        if _loadouts[key]:
            out[row["match_id"]] = copy.deepcopy(_loadouts[key])
    return out


def own_loadout(loadouts, game):
    """The replay loadout of this match, if the replay was recorded by you in it."""
    found = loadouts.get(game.get("match_id"))
    return found if found and game.get("name") and found["player"] == game["name"] else None


def _talents(row):
    """A saved build's (keystone, other talents) as short names like 'Talent011'."""
    keystones = gamedata.effects()["keystones"]
    detail = row["detail"]
    return (last(detail["keystone"]) if detail["keystone"] else None,
            {last(t["key"]) for t in detail["talents"] if t["key"] not in keystones and t["key"] != detail["keystone"]})


def fits(loadout, row):
    """The replay shows exactly this saved build's talents and main talent."""
    if row["tank"] != loadout["tank"] or loadout.get("talents") is None or not loadout.get("keystone"):
        return False
    keystone, others = _talents(row)
    return keystone == loadout["keystone"] and others == set(loadout["talents"])


def contradicts(loadout, row):
    """The replay's talents can't be this build's. Talents the replay can't show at all
    (GameData has no effect for them at spawn) are left out of the comparison."""
    if not loadout or row["tank"] != loadout["tank"] or loadout.get("talents") is None:
        return False
    keystone, others = _talents(row)
    seen = {last(k) for k in gamedata.effects()["detectable"] if k.startswith(f"{row['tank']}.")}
    return (keystone is not None and loadout.get("keystone") is not None and keystone != loadout["keystone"]) \
        or others & seen != set(loadout["talents"])


def from_replay(rows, loadout):
    """The one saved build the replay's loadout is, or None. When several builds share
    those talents, the shells and components the replay shows must pick out one."""
    if not loadout:
        return None
    found = [r for r in rows if fits(loadout, r)]
    if len(found) > 1:
        found = [r for r in found if (not loadout["shells"] or set(r["detail"]["ammo"]) == set(loadout["shells"]))
                 and set(loadout["components"]) <= set(r["detail"]["components"])]
    return found[0]["id"] if len(found) == 1 else None


def _rows(db):
    return [{**dict(row), "detail": describe(row["code"])} for row in db.execute("SELECT * FROM builds ORDER BY tank, id DESC")]


def _part(tank, kind, key):
    return {"key": key, "name": gamedata.part_name(tank, kind, key) or key}


def match_loadout(db, match):
    """Your loadout in one match as the replay shows it, for the match page, or None."""
    me = next((p["name"] for p in match["players"] if p["me"]), None)
    found = extra(db, match["match_id"]).get("loadout")
    if not found or not me or found["player"] != me:
        return None
    tank, rows = found["tank"], _rows(db)
    build_id = from_replay(rows, found)
    build = next((r for r in rows if r["id"] == build_id), None)
    # Effects that fire later in a match can come from anyone; they count only for your build.
    used = [c for c in found["event_components"] if build and c in build["detail"]["components"]]
    return {"shells": [_part(tank, "shell", s) for s in found["shells"]],
            "talents": None if found["talents"] is None else [_part(tank, "talent", t) for t in found["talents"]],
            "components": [_part(tank, "component", c) for c in sorted(set(found["components"]) | set(used))],
            "keystone": _part(tank, "talent", found["keystone"]) if found["keystone"] else None,
            "matched_build": {"id": build["id"], "name": build["name"]} if build else None}


def unsaved(store, me, games, summarise):
    """Loadouts your replays show you played that no saved build has the talents of,
    identical ones grouped, most played first."""
    rows, loadouts, groups = _rows(store.db), replay_loadouts(store.db), {}
    for game in games:
        found = own_loadout(loadouts, game)
        if not found or found["talents"] is None or any(fits(found, r) for r in rows):
            continue
        key = (found["tank"], found["keystone"], tuple(found["talents"]), tuple(sorted(found["shells"])), tuple(found["components"]))
        groups.setdefault(key, []).append(game)
    out = []
    for (tank, keystone, talents, shells, components), played in groups.items():
        out.append({"tank": tank, "tank_name": tanks.display_name(tank),
                    "keystone": _part(tank, "talent", keystone) if keystone else None,
                    "talents": [_part(tank, "talent", t) for t in talents],
                    "components": [_part(tank, "component", c) for c in components],
                    "shells": [_part(tank, "shell", s) for s in shells],
                    "games": len(played), "record": summarise(played),
                    "last_played": max((g["started_at"] or "" for g in played), default=None),
                    # Saved builds this could still be: they have a talent a replay can't show.
                    "could_be": [{"id": r["id"], "name": r["name"]} for r in rows if r["tank"] == tank and not contradicts(
                        {"tank": tank, "keystone": keystone, "talents": list(talents)}, r)],
                    "match_ids": [g["match_id"] for g in played]})
    for b in out:
        b["label"] = _label(b, [o for o in out if o is not b and o["tank"] == b["tank"]])
    return sorted(out, key=lambda b: (-b["games"], b["tank"] or "", b["last_played"] or ""))


def _label(build, others):
    """A short name from what sets this loadout apart from your other ones on the tank:
    its parts and shells, plus talents the others don't have."""
    names = lambda items: [i["name"] for i in items if i and i.get("name")]
    common = set.intersection(*[set(names(o["talents"])) for o in others]) if others else set()
    own = [t for t in names(build["talents"]) if t not in common] if others else []
    bits = [build["tank_name"]]
    if build["components"]:
        bits.append(" + ".join(names(build["components"])[:3]))
    if build["shells"]:
        bits.append("/".join(names(build["shells"])))
    if own:
        bits.append("with " + ", ".join(own[:2]) + (" +" if len(own) > 2 else ""))
    return " · ".join(b for b in bits if b)


def saved(store, me, games, summarise):
    """Saved builds with their record. A match counts toward the build in use unless its
    replay shows a different main talent, which means another build was actually played."""
    uses = store.db.execute("SELECT * FROM build_use WHERE steam_id=? ORDER BY id", (me,)).fetchall()
    current = {u["tank"]: u["build_id"] for u in uses}
    rows = _rows(store.db)
    by_id = {row["id"]: row for row in rows}
    keystone = {row["id"]: row["detail"]["keystone"] for row in rows}
    loadouts = replay_loadouts(store.db)
    reads = [{"at": r["at"], "slots": json.loads(r["slots"])} for r in store.db.execute("SELECT * FROM hud_reads ORDER BY at")]
    groups, skipped, seen, guessed, replayed = {}, {}, {}, {}, {}
    for game in games:
        played, mine = played_keystone(game), own_loadout(loadouts, game)
        candidates = [(row["id"], row["detail"]) for row in rows if row["tank"] == game["tank"]
                      and not (played and row["detail"]["keystone"] and row["detail"]["keystone"] != played)]
        found = from_hud(reads, game, candidates) if reads else None
        if found == "other":
            continue  # the HUD showed a build that isn't saved
        if found is not None:
            seen[found] = seen.get(found, 0) + 1
            groups.setdefault(found, []).append(game)
            continue
        build_id = from_replay([r for r in rows if r["tank"] == game["tank"]], mine)
        if build_id is not None:
            replayed[build_id] = replayed.get(build_id, 0) + 1
            groups.setdefault(build_id, []).append(game)
            continue
        build_id = used_in(uses, game)
        if build_id is not None and ((played and keystone.get(build_id) and played != keystone[build_id])
                                     or (build_id in by_id and contradicts(mine, by_id[build_id]))):
            skipped[build_id] = skipped.get(build_id, 0) + 1
            build_id = None
        if build_id is None:
            build_id = by_keystone(rows, game["tank"], played)
            if build_id is not None and contradicts(mine, by_id[build_id]):
                build_id = None
            if build_id is not None:
                guessed[build_id] = guessed.get(build_id, 0) + 1
        if build_id is not None:
            groups.setdefault(build_id, []).append(game)
    return [{**row, "in_use": current.get(row["tank"]) == row["id"], "skipped": skipped.get(row["id"], 0),
             "from_hud": seen.get(row["id"], 0), "from_talent": guessed.get(row["id"], 0),
             "from_replay": replayed.get(row["id"], 0),
             "match_ids": [g["match_id"] for g in groups.get(row["id"], []) if "match_id" in g],
             "record": summarise(groups[row["id"]]) if groups.get(row["id"]) else None} for row in rows]


# ---------- Which build was behind your best matches ----------
BEST_METRICS = ("damage", "blocked", "assist", "kills", "survival")
BEST_TOP = 5          # matches listed per metric
BEST_MIN_GAMES = 3    # a build's average is a hint below this many games


def _parts(tank, keystone, components, shells):
    return {"keystone": _part(tank, "talent", keystone)["name"] if keystone else None,
            "components": [_part(tank, "component", c)["name"] for c in components],
            "shells": [_part(tank, "shell", s)["name"] for s in shells]}


def _best_build(game, saved_row, loadouts):
    """(key, info) for the build behind one replay match: the saved build it counts for,
    else the loadout the replay shows, else only the main talent. None when unknown."""
    tank = game["tank"]
    if saved_row:
        d = saved_row["detail"]
        keystone = last(d["keystone"]) if d["keystone"] else None
        return f"saved:{saved_row['id']}", {"source": "saved", "saved_id": saved_row["id"], "label": saved_row["name"] or d["name"] or "Unnamed build",
                                           **_parts(tank, keystone, d["components"], d["ammo"])}
    found = own_loadout(loadouts, game)
    if found:
        key = f"replay:{tank}:{found['keystone']}:{','.join(found['talents'] or ['?'])}:{','.join(sorted(found['shells']))}:{','.join(found['components'])}"
        info = {"source": "replay", "saved_id": None, **_parts(tank, found["keystone"], found["components"], found["shells"])}
    elif played_keystone(game):
        keystone = last(played_keystone(game))
        key, info = f"keystone:{tank}:{keystone}", {"source": "keystone", "saved_id": None, **_parts(tank, keystone, [], [])}
    else:
        return None
    info["label"] = " + ".join(info["components"] + info["shells"]) or info["keystone"] or "Unknown parts"
    return key, info


def bests(store, me, games, summarise):
    """Your top matches per figure and the build behind each, plus every build's averages.
    `games` are your games (analytics.all_games); only replay matches whose build is known
    count. Survival ranks the longest you stayed alive; a build's survival is the share of
    its games you outlived. `best` holds, per tank, the build with the best average for each
    figure, preferring builds with at least BEST_MIN_GAMES games."""
    rows = saved(store, me, games, summarise)
    saved_of = {mid: row for row in rows for mid in row["match_ids"]}
    loadouts, builds_, plays = replay_loadouts(store.db), {}, []
    skipped = 0
    for game in games:
        if not game.get("detail") or not game.get("tank") or not game.get("match_id"):
            continue
        found = _best_build(game, saved_of.get(game["match_id"]), loadouts)
        if not found:
            skipped += 1
            continue
        key, info = found
        alive = None if not game.get("duration_s") else (game["duration_s"] if game.get("died_at") is None else min(game["died_at"], game["duration_s"]))
        play = {"match_id": game["match_id"], "started_at": game["started_at"], "map": game["map"], "won": game["won"], "tank": game["tank"],
                "tank_name": game["tank_name"], "build": key, "survived": game.get("died_at") is None, "alive": alive,
                **{m: game.get(m) for m in ("damage", "blocked", "assist", "kills")}}
        plays.append(play)
        b = builds_.setdefault(key, {"key": key, "tank": game["tank"], "tank_name": game["tank_name"], **info, "games": 0, "wins": 0, "losses": 0, "unknown": 0})
        b["games"] += 1
        b["wins" if game["won"] is True else "losses" if game["won"] is False else "unknown"] += 1
    out = []
    for key, b in builds_.items():
        mine = [p for p in plays if p["build"] == key]
        avg, n = {}, {}
        for m in ("damage", "blocked", "assist", "kills"):
            vals = [p[m] for p in mine if p[m] is not None]
            avg[m], n[m] = (sum(vals) / len(vals) if vals else None), len(vals)
        avg["survival"], n["survival"] = sum(p["survived"] for p in mine) / len(mine), len(mine)
        out.append({**b, "avg": avg, "n": n, "few": b["games"] < BEST_MIN_GAMES})
    top = {}
    for m in BEST_METRICS:
        field = "alive" if m == "survival" else m
        ranked = sorted((p for p in plays if p[field]), key=lambda p: (-p[field], p["started_at"] or ""))
        top[m] = [{**{k: p[k] for k in ("match_id", "started_at", "map", "won", "tank", "tank_name", "build", "survived")}, "value": p[field]} for p in ranked[:BEST_TOP]]
    best = {}
    for m in BEST_METRICS:
        per_tank = []
        for tank in sorted({b["tank"] for b in out}):
            pool = [b for b in out if b["tank"] == tank and b["avg"][m] is not None]
            solid = [b for b in pool if not b["few"] and b["n"][m] >= BEST_MIN_GAMES]
            pick = max(solid or pool, key=lambda b: (b["avg"][m], b["games"]), default=None)
            if pick:
                per_tank.append({"tank": tank, "tank_name": pick["tank_name"], "build": pick["key"], "value": pick["avg"][m], "n": pick["n"][m],
                                 "few": pick["n"][m] < BEST_MIN_GAMES, "builds": len([b for b in out if b["tank"] == tank]),
                                 "games": sum(b["games"] for b in out if b["tank"] == tank)})
        best[m] = sorted(per_tank, key=lambda r: (-r["games"], r["tank_name"]))
    return {"min_games": BEST_MIN_GAMES, "metrics": list(BEST_METRICS), "builds": sorted(out, key=lambda b: (-b["games"], b["key"])),
            "top": top, "best": best, "attributed": len(plays), "unattributed": skipped}
