"""Read-only statistics for the dashboard. Every rate comes with its game count."""
import copy
import json
import math
import re
from collections import OrderedDict
from datetime import datetime, timedelta

from . import builds as saved_builds
from . import gamedata, review, tanks
from .store import REAL_MATCH

PRIOR_GAMES = 10  # pulls small samples toward 50% when ranking
MIN_SUGGEST = 5   # games before a part may be suggested


def label(part, tank=None, kind=None):
    """The in-game name if we have it, else a readable version of the tag:
    'ShellStabilizer' -> 'Shell Stabilizer', 'Talent026' -> 'Talent 26'"""
    known = gamedata.part_name(tank, kind, part) if kind else None
    if known:
        return known
    part = re.sub(r"^Talent0*(\d+)$", r"Talent \1", part)
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", part)


def rate(wins, games):
    """Win rate, its 95% Wilson range, and a cautious score for ranking."""
    if not games:
        return {"wins": 0, "games": 0, "rate": None, "low": None, "high": None, "score": 0.5}
    z, p = 1.96, wins / games
    mid, spread = p + z * z / (2 * games), z * math.sqrt(p * (1 - p) / games + z * z / (4 * games * games))
    scale = 1 + z * z / games
    return {"wins": wins, "games": games, "rate": p, "low": (mid - spread) / scale,
            "high": (mid + spread) / scale, "score": (wins + PRIOR_GAMES / 2) / (games + PRIOR_GAMES)}


def ranged(results):
    """rate() for a list of True / False / None results. While any are unknown there is no
    single rate, only the lowest and highest it could be; the score uses the middle."""
    games, wins = len(results), sum(r is True or r == 1 for r in results)
    unknown = sum(r is None for r in results)
    out = rate(wins, games)
    if unknown:
        out.update(rate=None, low=wins / games, high=(wins + unknown) / games,
                   score=(wins + unknown / 2 + PRIOR_GAMES / 2) / (games + PRIOR_GAMES))
    return {**out, "unknown": unknown, "losses": games - wins - unknown}


def _mean(values):
    known = [v for v in values if v is not None]
    return round(sum(known) / len(known), 1) if known else None


def _group(rows, key):
    groups = {}
    for row in rows:
        groups.setdefault(row[key], []).append(row)
    return groups


def my_games(db, me):
    """Your replay matches, newest first. When the replay has no winner, the game's
    log may still know; if neither does and the replay never got the end-of-match
    scoreboard, you left before the end."""
    rows = db.execute(
        "SELECT m.match_id, m.started_at, m.duration_s, m.map, m.game_version, m.warnings, m.status, p.name, p.team, p.tank,"
        # Without a scoreboard the replay's numbers stop when it did; the Battles page has the final ones.
        + "".join(f" CASE WHEN m.status = 'no_scoreboard' THEN COALESCE(b.{c}, p.{c}) ELSE COALESCE(p.{c}, b.{c}) END AS {c},"
                  for c in ("kills", "damage", "blocked", "assist")) +
        " p.damage_taken, p.main_talent,"
        " CASE WHEN m.winning_team IS NULL OR p.team IS NULL THEN NULL ELSE m.winning_team = p.team END AS won,"
        " COALESCE(b.result, l.result, x.xp_result) AS logged, COALESCE(x.left_early, 0) AS left_early,"
        " CASE WHEN b.result IS NOT NULL THEN 'battles' WHEN l.result IS NOT NULL THEN 'log' WHEN x.xp_result IS NOT NULL THEN 'xp' END AS logged_from,"
        " (SELECT MIN(t) FROM deaths d WHERE d.match_id = m.match_id AND d.victim = p.name) AS died_at"
        " FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        " LEFT JOIN log_matches l ON l.match_id = m.match_id LEFT JOIN battles b ON b.match_id = m.match_id"
        " LEFT JOIN match_xp x ON x.match_id = m.match_id AND x.steam_id = p.steam_id"
        f" WHERE {REAL_MATCH} ORDER BY m.started_at DESC", (me,)).fetchall()
    out = []
    for r in rows:
        won = bool(r["won"]) if r["won"] is not None else {"win": True, "loss": False}.get(r["logged"])
        game = {**dict(r), "won": won, "left": bool(r["left_early"]) or (won is None and r["status"] == "no_scoreboard"),
                "result_source": "replay" if r["won"] is not None else r["logged_from"] if won is not None else None,
                "tank_name": tanks.display_name(r["tank"]) or "Unknown", "detail": True, "warnings": json.loads(r["warnings"])}
        del game["logged"], game["status"], game["logged_from"], game["left_early"]
        out.append(game)
    return out


def log_games(db, me, known):
    """Matches with no replay: from the game's log, plus its Battles page where that
    was read. `won` is None when neither says."""
    return [{**dict(r), "died_at": None, "won": {"win": True, "loss": False}.get(r["result"]), "left": bool(r["left_early"]), "detail": False,
             "result_source": r["result_from"], "main_talent": None,
             "tank_name": tanks.display_name(r["tank"]) or "Unknown", "warnings": []}
            for r in db.execute(
                "SELECT l.match_id, l.started_at, l.duration_s, l.map, l.tank, l.steam_id, COALESCE(b.result, l.result, x.xp_result) AS result,"
                " CASE WHEN b.result IS NOT NULL THEN 'battles' WHEN l.result IS NOT NULL THEN 'log' WHEN x.xp_result IS NOT NULL THEN 'xp' END AS result_from,"
                " COALESCE(x.left_early, 0) AS left_early, b.kills, b.damage, b.blocked, b.assist FROM log_matches l LEFT JOIN battles b USING (match_id)"
                " LEFT JOIN match_xp x ON x.match_id = l.match_id AND x.steam_id = l.steam_id WHERE l.steam_id = ?", (me,)) if r["match_id"] not in known]


def summarise(rows):
    """Averages skip games without those numbers. While some results are unknown there is no
    single win rate, only the lowest and highest it could be."""
    wins, unknown = sum(r["won"] is True for r in rows), sum(r["won"] is None for r in rows)
    detailed = [r for r in rows if r["detail"]]
    out = rate(wins, len(rows))
    if unknown:
        out.update(rate=None, low=wins / len(rows), high=(wins + unknown) / len(rows))
    return {**out, "losses": len(rows) - wins - unknown, "unknown": unknown, "left": sum(bool(r.get("left")) for r in rows), "detailed": len(detailed),
            "scored": sum(r["damage"] is not None for r in rows), **{k: _mean(r[k] for r in rows) for k in ("kills", "damage", "blocked", "assist")},
            "survived": sum(r["died_at"] is None for r in detailed)}


def teammates(db, me, only=None):
    rows = db.execute(
        "SELECT m.match_id, o.steam_id, o.name, w.winner = p.team AS won, p.damage, m.started_at,"
        " o.party_id IS NOT NULL AND o.party_id = p.party_id AS squad"
        " FROM match_players p JOIN matches m USING (match_id) JOIN match_winner w USING (match_id)"
        " JOIN match_players o ON o.match_id = p.match_id AND o.team = p.team AND o.steam_id != p.steam_id"
        " WHERE p.steam_id = ? AND m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom'"
        " ORDER BY m.started_at DESC", (me,)).fetchall()
    rows = [r for r in rows if only is None or r["match_id"] in only]
    people = [{"name": g[0]["name"], "squad": any(r["squad"] for r in g),
               "my_damage": _mean(r["damage"] for r in g), **ranged([r["won"] for r in g])}
              for g in _group(rows, "steam_id").values()]
    return sorted(people, key=lambda p: (-p["score"], -p["games"], p["name"].lower()))


def builds(db, tank, min_games=MIN_SUGGEST):
    """Parts used on one tank by every player in the saved matches."""
    rows = db.execute(
        "SELECT b.kind, b.part, w.winner = p.team AS won FROM build_parts b"
        " JOIN match_players p USING (match_id, name) JOIN matches m USING (match_id) JOIN match_winner w USING (match_id)"
        " WHERE p.tank = ? AND b.kind != 'shell' AND m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom' AND w.winner IS NOT NULL AND p.team IS NOT NULL",
        (tank,)).fetchall()
    out = {"tank": tank, "tank_name": tanks.display_name(tank), "min_games": min_games}
    for kind in ("component", "talent"):
        parts = [{"part": part, "label": label(part, tank, kind), **rate(sum(r["won"] for r in g), len(g))}
                 for part, g in _group([r for r in rows if r["kind"] == kind], "part").items()]
        out[kind + "s"] = sorted(parts, key=lambda p: (-p["score"], -p["games"], p["part"]))
    # Enough games alone isn't a reason to suggest a part: it must also win more than it loses.
    out["suggested"] = [p for p in out["components"] if p["games"] >= min_games and p["score"] > 0.5][:3]
    out["matchups"] = matchups(db, tank, min_games)
    out["samples"] = db.execute(
        "SELECT COUNT(*) FROM (SELECT DISTINCT b.match_id, b.name FROM build_parts b JOIN match_players p"
        " USING (match_id, name) JOIN matches m USING (match_id) WHERE p.tank = ? AND b.kind != 'shell' AND m.status = 'complete')",
        (tank,)).fetchone()[0]
    return out


def matchups(db, tank, min_games=MIN_SUGGEST):
    """Each talent and component on this tank: damage, and how it does against each
    enemy tank. Every player of the tank in your matches counts."""
    rows = db.execute(
        "SELECT b.kind, b.part, p.match_id, p.team, p.damage, w.winner = p.team AS won FROM build_parts b"
        " JOIN match_players p USING (match_id, name) JOIN matches m USING (match_id) JOIN match_winner w USING (match_id)"
        " WHERE p.tank = ? AND b.kind != 'shell' AND m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom' AND w.winner IS NOT NULL AND p.team IS NOT NULL", (tank,)).fetchall()
    foes = {}
    for r in db.execute("SELECT DISTINCT p.match_id, p.team, e.tank FROM match_players p JOIN match_players e"
                        " ON e.match_id = p.match_id AND e.team != p.team WHERE p.tank = ? AND e.tank IS NOT NULL", (tank,)):
        foes.setdefault((r["match_id"], r["team"]), set()).add(r["tank"])

    out = []
    for (kind, part), group in _group_by(rows, ("kind", "part")).items():
        if len(group) < min_games:
            continue
        overall = rate(sum(r["won"] for r in group), len(group))
        versus = {}
        for r in group:
            for e in foes.get((r["match_id"], r["team"]), ()):
                versus.setdefault(e, []).append(r)
        against = [{"tank": tanks.display_name(e), **rate(sum(r["won"] for r in v), len(v))} for e, v in versus.items() if len(v) >= min_games]
        against.sort(key=lambda a: -a["rate"])
        out.append({"kind": kind, "part": part, "label": label(part, tank, kind), **overall, "damage": _mean(r["damage"] for r in group),
                    "best": against[0] if against else None, "worst": against[-1] if len(against) > 1 else None})
    return sorted(out, key=lambda r: (-r["games"], r["label"]))


def _tally_list(items):
    """[(item, count)], most common first, skipping empty items."""
    counts = {}
    for item in items:
        if item:
            counts[item] = counts.get(item, 0) + 1
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))


def _group_by(rows, keys):
    out = {}
    for r in rows:
        out.setdefault(tuple(r[k] for k in keys), []).append(r)
    return out


CELL = 2000  # world units, about 20 metres
STILL = 5    # seconds a tank may go unseen and still count as being where it was


def square(x, y, fit):
    """The in-game map square, such as 'C4', or None if it's off the map."""
    col, row = math.floor((x / fit["size"] + fit["x"]) * 10), math.floor((y / fit["size"] + fit["y"]) * 10)
    return "ABCDEFGHIJ"[row] + "1234567890"[col] if 0 <= col < 10 and 0 <= row < 10 else None


def time_spent(track):
    """[(x, y, seconds)]: how long a tank was at each recorded position."""
    return [(a[1], a[2], min(b[0] - a[0], STILL)) for a, b in zip(track, track[1:]) if b[0] > a[0]]


def result_ids(db, me, result):
    """Match ids you won ("win"), lost ("loss") or have no known winner for ("none"),
    all from the match_winner view; None for no filter."""
    if result == "none":
        return {r[0] for r in db.execute(
            "SELECT p.match_id FROM match_players p JOIN match_winner w USING (match_id)"
            " WHERE p.steam_id = ? AND (w.winner IS NULL OR p.team IS NULL)", (me,))}
    if result not in ("win", "loss"):
        return None
    return {r[0] for r in db.execute(
        "SELECT p.match_id FROM match_players p JOIN match_winner w USING (match_id)"
        " WHERE p.steam_id = ? AND w.winner IS NOT NULL AND p.team IS NOT NULL AND (w.winner = p.team) = ?", (me, result == "win"))}


def heat_result_counts(db, me, map_name=None, tank=None):
    """How many of your replay matches (on one map and tank when given) you won, lost, or
    have no known winner for: {"all", "win", "loss", "none"}. Same winner logic as the
    heatmap filter, so the counts match what each choice then draws."""
    ids = [r[0] for r in db.execute(
        f"SELECT m.match_id FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        f" WHERE {REAL_MATCH} AND m.replay_sha256 IS NOT NULL AND (? IS NULL OR m.map = ?) AND (? IS NULL OR p.tank = ?)",
        (me, map_name or None, map_name or None, tank or None, tank or None))]
    out = {"all": len(ids)}
    for kind in ("win", "loss", "none"):
        found = result_ids(db, me, kind)
        out[kind] = sum(i in found for i in ids)
    return out


def death_map(db, me, map_name, fit=None, tank=None, result=None):
    """Where tanks died and spent their time on one map, split into you, your team
    and the enemy. `tank` keeps only matches where you drove it; `result` ("win" or
    "loss") only matches you won or lost."""
    mine = {r["match_id"]: r for r in db.execute("SELECT match_id, team, tank FROM match_players WHERE steam_id = ?", (me,))}
    only = result_ids(db, me, result)
    if only is not None:
        mine = {k: v for k, v in mine.items() if k in only}

    def side(row):
        my = mine.get(row["match_id"])
        if my and row["steam_id"] == me:
            return "me"
        return "other" if not my or my["team"] is None or row["team"] is None else "ally" if row["team"] == my["team"] else "enemy"

    def rows(table, name):
        found = db.execute(
            f"SELECT d.*, p.tank, p.team, p.steam_id FROM {table} d JOIN matches m USING (match_id)"
            f" LEFT JOIN match_players p ON p.match_id = d.match_id AND p.name = d.{name}"
            " WHERE m.map = ? AND m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom' ORDER BY m.started_at DESC", (map_name,))
        return [(side(r), r) for r in found if (only is None or r["match_id"] in only)
                and (not tank or (r["match_id"] in mine and mine[r["match_id"]]["tank"] == tank))]

    deaths = [{"x": r["x"], "y": r["y"], "t": r["t"], "side": who, "mine": who == "me", "match_id": r["match_id"],
               "tank": tanks.display_name(r["tank"]), "square": fit and square(r["x"], r["y"], fit)}
              for who, r in rows("deaths", "victim") if r["x"] is not None]
    cells, squares, routes, matches = {}, {}, [], set()
    blank = lambda: {"seconds": 0, "me": 0, "ally": 0, "enemy": 0, "other": 0}
    for who, r in rows("timelines", "name"):
        track = json.loads(r["track"] or "[]")
        matches.add(r["match_id"])
        if len(track) > 1 and len(routes) < 160:
            routes.append([p[1:] for p in track[::2]])
        for x, y, seconds in time_spent(track):
            spot = (who, round(x / CELL), round(y / CELL))
            cells[spot] = cells.get(spot, 0) + seconds
            name = fit and who == "me" and square(x, y, fit)
            if name:
                squares.setdefault(name, blank())["seconds"] += seconds
    for d in deaths:
        if d["square"]:
            squares.setdefault(d["square"], blank())[d["side"]] += 1
    return {"map": map_name, "deaths": deaths, "routes": routes, "matches": len(matches | {d["match_id"] for d in deaths}),
            "time": [{"side": who, "x": x * CELL, "y": y * CELL, "seconds": round(s, 1)} for (who, x, y), s in cells.items()],
            "squares": sorted(({"square": k, **v, "seconds": round(v["seconds"])} for k, v in squares.items()),
                              key=lambda s: (-s["me"], -s["seconds"], s["square"]))}


def team_map(db, me, map_name, tank=None, limit=60, result=None):
    """Across your matches on one map, from each match review: where the two teams
    were in contact, where you took damage and from where, and where fights were."""
    ids = [r["match_id"] for r in db.execute(
        f"SELECT m.match_id FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        f" WHERE m.map = ? AND {REAL_MATCH} AND (? IS NULL OR p.tank = ?) ORDER BY m.started_at DESC LIMIT ?",
        (me, map_name, tank or None, tank or None, limit * 3))]
    only = result_ids(db, me, result)
    ids = [i for i in ids if only is None or i in only][:limit]
    contact, hurt, fought = [], [], []
    for match_id in ids:
        found = match(db, me, match_id, shared=True)
        if not found or not found.get("review"):
            continue
        r, me_name = found["review"], next((p["name"] for p in found["players"] if p["me"]), None)
        contact += [[round(x), round(y)] for _, x, y in r["contacts"][::2]]
        hurt += [{"x": round(h["x"]), "y": round(h["y"]), "amount": h["amount"], "tank": tanks.display_name(h["source_tank"]) if h["source_tank"] else None,
                  "from": h.get("from"), "exact": bool(h.get("exact")), "match_id": match_id}
                 for h in r["hits"] if h["victim"] == me_name and h["x"] is not None]
        fought += [{"x": round(f["x"]), "y": round(f["y"]), "killed": f["killed"], "lost": f["lost"], "match_id": match_id} for f in r["fights"]]
    return {"matches": len(ids), "contact": contact, "hurt": hurt, "fights": fought}


def positions(db, me, map_name, tank, fit, limit=80, least=60):
    """Where a tank does well on one map, from every player of that tank in your
    replays: for each map square, time spent there, damage dealt from there (the
    shooter is the likely source of each hit), damage taken and deaths there."""
    shown = tanks.display_name(tank)
    ids = [r["match_id"] for r in db.execute(
        f"SELECT DISTINCT m.match_id FROM matches m JOIN match_players p USING (match_id)"
        f" WHERE m.map = ? AND p.tank = ? AND {REAL_MATCH} ORDER BY m.started_at DESC LIMIT ?", (map_name, tank, limit))]
    cells, dealt_at, taken_at, players = {}, [], [], 0
    blank = lambda: {"seconds": 0.0, "dealt": 0, "taken": 0, "deaths": 0, "mine": 0.0}
    put = lambda x, y: fit and square(x, y, fit)
    for match_id in ids:
        found = match(db, me, match_id, shared=True)
        if not found:
            continue
        drivers = {p["name"]: p["me"] for p in found["players"] if p["tank"] == shown}
        players += len(drivers)
        for p in found["players"]:
            if p["name"] in drivers:
                for x, y, seconds in time_spent(p["track"]):
                    if (name := put(x, y)):
                        cell = cells.setdefault(name, blank())
                        cell["seconds"] += seconds
                        cell["mine"] += seconds if p["me"] else 0
        for h in found["review"]["hits"]:
            if h["source"] in drivers and h.get("from"):
                dealt_at.append(h["from"] + [h["amount"]])
                if (name := put(*h["from"])):
                    cells.setdefault(name, blank())["dealt"] += h["amount"]
            if h["victim"] in drivers and h["x"] is not None:
                taken_at.append([round(h["x"]), round(h["y"]), h["amount"]])
                if (name := put(h["x"], h["y"])):
                    cells.setdefault(name, blank())["taken"] += h["amount"]
        for d in found["deaths"]:
            if d["victim"] in drivers and d["x"] is not None and (name := put(d["x"], d["y"])):
                cells.setdefault(name, blank())["deaths"] += 1
    squares = []
    for name, c in cells.items():
        if c["seconds"] < least:
            continue
        minutes = c["seconds"] / 60
        squares.append({"square": name, "minutes": round(minutes, 1), "your_minutes": round(c["mine"] / 60, 1),
                        "dealt": c["dealt"], "taken": c["taken"], "deaths": c["deaths"],
                        "dealt_per_min": round(c["dealt"] / minutes), "taken_per_min": round(c["taken"] / minutes),
                        "net_per_min": round((c["dealt"] - c["taken"]) / minutes)})
    squares.sort(key=lambda s: -s["net_per_min"])
    return {"map": map_name, "tank": shown, "matches": len(ids), "players": players, "squares": squares,
            "dealt": dealt_at[:3000], "taken": taken_at[:3000]}


_reviews = OrderedDict()  # LRU (match_id, me, replay, winner) -> match with review; a replay never changes once saved
_MAX_REVIEWS = 300


def match(db, me, match_id, shared=False):
    """One match with its review. shared=True returns the cached object itself,
    which is faster for callers that only read it; never change it."""
    row = db.execute("SELECT * FROM matches WHERE match_id = ?", (match_id,)).fetchone()
    if not row:
        return None
    key = (match_id, me, row["replay_sha256"], row["winning_team"])
    if key in _reviews:
        _reviews.move_to_end(key)
    else:
        if len(_reviews) >= _MAX_REVIEWS:
            _reviews.popitem(last=False)
        _reviews[key] = _match(db, me, match_id, row)
    if shared:
        return _reviews[key]
    # Saved builds change while the replay doesn't, so this is never cached.
    found = copy.deepcopy(_reviews[key])
    found["loadout"] = saved_builds.match_loadout(db, found)
    found["result"] = result(db, me, match_id)
    found["result_note"] = result_note(db, me, match_id)
    return found


def result_note(db, me, match_id):
    """Plain words for where an XP-based result came from, and how long the server went on
    after you left. None when there is nothing to add."""
    r = db.execute(
        "SELECT x.xp, x.xp_source, x.xp_result, x.score, x.score_exact, x.server_end_at, x.left_early, x.conflict,"
        " m.winning_team, p.team, b.result AS battles, l.result AS logged, l.started_at, l.duration_s"
        " FROM match_xp x LEFT JOIN matches m ON m.match_id = x.match_id LEFT JOIN match_players p ON p.match_id = x.match_id AND p.steam_id = x.steam_id"
        " LEFT JOIN battles b ON b.match_id = x.match_id LEFT JOIN log_matches l ON l.match_id = x.match_id"
        " WHERE x.match_id = ? AND x.steam_id = ?", (match_id, me)).fetchone()
    if not r:
        return None
    known = ("the replay" if r["winning_team"] is not None and r["team"] is not None else "Tyr's Battles page" if r["battles"]
             else "Tyr's log" if r["logged"] else None)
    words = []
    if r["xp_result"] and r["xp"] and r["score"]:
        ratio = f"{r['xp'] / r['score']:.2f}"
        if known and r["conflict"]:
            words.append(f"Your XP ({r['xp']:,}, {ratio} x damage + assist) points to a {r['xp_result']}, but {known} says otherwise, so that is used.")
        elif not known:
            words.append(f"Result from your XP: {r['xp']:,} XP = {ratio} x {'' if r['score_exact'] else 'at least '}{r['score']:,} damage + assist, "
                         f"which only a {r['xp_result']} gives.")
    if r["left_early"] and r["server_end_at"] and r["started_at"] and r["duration_s"] is not None:
        late = (datetime.fromisoformat(r["server_end_at"]) - datetime.fromisoformat(r["started_at"])).total_seconds() - r["duration_s"]
        if 0 <= late <= 1800:
            words.append(f"The server ended the match {round(late)} s after you left.")
    return " ".join(words) or None


def result(db, me, match_id):
    """"win", "loss" or None, from match_winner (replay, Battles page or Tyr's log),
    the same source as the match list."""
    row = db.execute("SELECT w.winner, p.team FROM match_winner w JOIN match_players p USING (match_id)"
                     " WHERE match_id = ? AND p.steam_id = ?", (match_id, me)).fetchone()
    if not row or row["winner"] is None:
        return None
    return "win" if row["winner"] == row["team"] else "loss"


def _match(db, me, match_id, row):
    parts = {}
    for r in db.execute("SELECT b.name, kind, part, p.tank FROM build_parts b LEFT JOIN match_players p"
                        " USING (match_id, name) WHERE match_id = ?", (match_id,)):
        parts.setdefault((r["name"], r["kind"]), []).append(label(r["part"], r["tank"], r["kind"]))
    players = []
    for p in db.execute("SELECT p.*, t.health, t.track FROM match_players p LEFT JOIN timelines t"
                        " USING (match_id, name) WHERE match_id = ? ORDER BY team, damage DESC", (match_id,)):
        players.append({
            **{k: p[k] for k in ("name", "team", "kills", "damage", "blocked", "assist", "damage_taken")},
            "me": p["steam_id"] is not None and p["steam_id"] == me, "tank": tanks.display_name(p["tank"]) or "Unknown",
            "components": parts.get((p["name"], "component"), []), "talents": parts.get((p["name"], "talent"), []),
            "shells": parts.get((p["name"], "shell"), []),
            "keystone": label(p["main_talent"].rsplit(".", 1)[-1], p["tank"], "talent") if p["main_talent"] else None,
            "health": json.loads(p["health"] or "[]"), "track": json.loads(p["track"] or "[]")})
    deaths = [dict(d) for d in db.execute("SELECT victim, killer, t, x, y FROM deaths WHERE match_id = ? ORDER BY t", (match_id,))]
    found = {"match_id": match_id, "map": row["map"], "started_at": row["started_at"], "duration_s": row["duration_s"],
             "winning_team": row["winning_team"], "warnings": json.loads(row["warnings"]),
             "status": row["status"],  # 'no_scoreboard': the replay stopped before the end
             "players": players, "deaths": deaths}
    me_name = next((p["name"] for p in players if p["me"]), None)
    found["review"] = review.review(found, me_name)
    extra = saved_builds.extra(db, match_id)
    mine = (extra.get("loadout") or {}).get("player") == me_name and me_name is not None
    found["review"].update(
        phase_start=extra.get("phase_start"),  # seconds into the replay when the match proper began
        team_alive={int(team): line for team, line in (extra.get("team_alive") or {}).items()},
        my_stats_over_time=(extra.get("my_stats") or []) if mine else [])
    found["telemetry"] = extra.get("telemetry")
    return found


def all_games(db, me):
    games = my_games(db, me)
    games += log_games(db, me, {g["match_id"] for g in games})
    return sorted(games, key=lambda g: g["started_at"] or "", reverse=True)


def keep(games, days=None, tank=None, map_name=None, now=None):
    since = ((now or datetime.now()) - timedelta(days=days)).isoformat() if days else ""
    return [g for g in games if (g["started_at"] or "") >= since
            and (not tank or g["tank"] == tank) and (not map_name or g["map"] == map_name)]


def against(db, me, only):
    """Your record when each tank is on the enemy team, and who kills whom."""
    rows = db.execute(
        "SELECT DISTINCT m.match_id, e.tank, w.winner = p.team AS won FROM match_players p"
        " JOIN matches m USING (match_id) JOIN match_winner w USING (match_id) JOIN match_players e ON e.match_id = p.match_id AND e.team != p.team"
        " WHERE p.steam_id = ? AND m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom' AND e.tank IS NOT NULL", (me,))
    groups = _group([r for r in rows if r["match_id"] in only], "tank")
    kills = db.execute(
        "SELECT d.match_id, v.steam_id = :me AS lost, CASE WHEN v.steam_id = :me THEN k.tank ELSE v.tank END AS tank"
        " FROM deaths d JOIN match_players v ON v.match_id = d.match_id AND v.name = d.victim"
        " JOIN match_players k ON k.match_id = d.match_id AND k.name = d.killer"
        " WHERE (v.steam_id = :me OR k.steam_id = :me) AND v.name != k.name", {"me": me}).fetchall()
    kills = [k for k in kills if k["match_id"] in only]
    return sorted(({"key": tank, "name": tanks.display_name(tank), **ranged([r["won"] for r in g]),
                    "you_killed": sum(k["tank"] == tank and not k["lost"] for k in kills),
                    "killed_you": sum(k["tank"] == tank and bool(k["lost"]) for k in kills)}
                   for tank, g in groups.items()), key=lambda r: (-r["killed_you"], -r["games"], r["name"]))


def by_day(games):
    days = _group([{**g, "day": g["started_at"][:10]} for g in games if g["started_at"]], "day")
    return [{"day": day, "wins": sum(g["won"] is True for g in rows), "losses": sum(g["won"] is False for g in rows),
             "unknown": sum(g["won"] is None for g in rows)} for day, rows in sorted(days.items())]


def overview(db, me, days=None, tank=None, map_name=None, every=None):
    every = all_games(db, me) if every is None else every
    games = keep(every, days, tank, map_name)
    only = {g["match_id"] for g in games}
    usual = gamedata.community()

    def table(key):
        return sorted(({"key": k, "name": g[0]["tank_name"] if key == "tank" else k or "Unknown",
                        "community": usual.get(k) if key == "tank" else None, **summarise(g)}
                       for k, g in _group(games, key).items()), key=lambda r: (-r["games"], r["name"]))
    maps = [r[0] for r in db.execute("SELECT m.map FROM deaths d JOIN matches m USING (match_id) LEFT JOIN match_players p"
                                     " ON p.match_id = d.match_id AND p.name = d.victim WHERE m.status != 'sandbox'"
                                     " AND m.map IS NOT NULL GROUP BY m.map ORDER BY SUM(p.steam_id = ?) DESC, COUNT(*) DESC", (me,))]
    choices = {t for t in gamedata.catalog()["tanks"]} | {r[0] for r in db.execute(
        "SELECT DISTINCT tank FROM match_players WHERE tank IS NOT NULL")}
    return {"total": summarise(games), "games": games, "tanks": table("tank"), "maps": table("map"),
            "teammates": teammates(db, me, only), "against": against(db, me, only), "days": by_day(games),
            "death_maps": maps, "played_tanks": sorted({(g["tank"], g["tank_name"]) for g in every if g["tank"]}, key=lambda t: t[1]),
            "played_maps": sorted({g["map"] for g in every if g["map"]}), "every": len(every),
            "all_tanks": sorted(({"key": t, "name": tanks.display_name(t)} for t in choices), key=lambda t: t["name"])}


def my_builds(store, me):
    return saved_builds.saved(store, me, all_games(store.db, me), summarise)


def build_bests(store, me, days=None, tank=None, map_name=None):
    """Top matches per figure with the build behind each, and per-build averages."""
    games = keep(all_games(store.db, me), days, tank, map_name)
    return saved_builds.bests(store, me, games, summarise)


def replay_builds(store, me):
    """Loadouts your replays show you played that match none of your saved builds."""
    return saved_builds.unsaved(store, me, all_games(store.db, me), summarise) if me else []


# ---------- Meta from your own replays: game updates and damage per tank ----------
MIN_META = 50  # player-games before a tank's averages are more than a hint (as on the Meta page)


def game_updates(db):
    """Every game version in your replays, newest first: the first and last time it was
    seen, its real matches, and a readable label. Two versions can start on the same day,
    so the label keeps the version number. The first row is the current update."""
    rows = db.execute(
        "SELECT m.game_version AS version, MIN(m.started_at) AS first_seen, MAX(m.started_at) AS last_seen,"
        f" SUM(CASE WHEN {REAL_MATCH} THEN 1 ELSE 0 END) AS matches"
        " FROM matches m WHERE m.game_version IS NOT NULL GROUP BY m.game_version"
        " ORDER BY MAX(m.started_at) DESC, m.game_version DESC").fetchall()
    out = []
    for r in rows:
        try:
            when = datetime.fromisoformat((r["first_seen"] or "")[:19])
            label = f"Update of {when:%b} {when.day} ({r['version']})"
        except ValueError:
            label = f"Update {r['version']}"
        out.append({"version": r["version"], "label": label, "first_seen": r["first_seen"],
                    "last_seen": r["last_seen"], "matches": r["matches"] or 0})
    return out


def tank_damage(db, version=None):
    """Per tank, every player in your replays (you included): games, the win rate as a
    range while winners are unknown, and average damage dealt, damage a minute, blocked,
    damage taken, assist and kills. Averages use only matches with the end-of-match
    scoreboard, since a replay that stops early has totals that stop early too.
    `version` keeps one game update; None keeps all."""
    rows = db.execute(
        "SELECT p.tank, p.damage, p.blocked, p.damage_taken, p.assist, p.kills, m.duration_s, m.status,"
        " CASE WHEN w.winner IS NULL OR p.team IS NULL THEN NULL ELSE w.winner = p.team END AS won"
        " FROM match_players p JOIN matches m USING (match_id) JOIN match_winner w USING (match_id)"
        f" WHERE {REAL_MATCH} AND p.tank IS NOT NULL" + (" AND m.game_version = ?" if version is not None else ""),
        (version,) if version is not None else ()).fetchall()
    out = []
    for tank, group in _group(rows, "tank").items():
        full = [r for r in group if r["status"] == "complete" and r["damage"] is not None]
        per_min = [r["damage"] / (r["duration_s"] / 60) for r in full if (r["duration_s"] or 0) >= 60]
        dealt = sorted(r["damage"] for r in full)
        out.append({"key": tank, "name": tanks.display_name(tank) or tank, "games": len(group), "n": len(full),
                    "few": len(full) < MIN_META, **ranged([r["won"] for r in group]),
                    "damage": _mean(r["damage"] for r in full), "dpm": _mean(per_min),
                    "median_damage": (dealt[len(dealt) // 2] if len(dealt) % 2 else (dealt[len(dealt) // 2 - 1] + dealt[len(dealt) // 2]) / 2) if dealt else None,
                    **{k: _mean(r[src] for r in full) for k, src in (("blocked", "blocked"), ("taken", "damage_taken"),
                                                                      ("assist", "assist"), ("kills", "kills"))}})
    return sorted(out, key=lambda r: (r["damage"] is None, -(r["damage"] or 0), r["name"]))


def local_meta(db, version=""):
    """The Meta page's own-replay section. `version`: "" for the current update, "all",
    or a version number."""
    updates = game_updates(db)
    current = updates[0]["version"] if updates else None
    if version == "all":
        chosen = None
    elif str(version).isdigit() and any(u["version"] == int(version) for u in updates):
        chosen = int(version)
    else:
        chosen = current
    picked = next((u for u in updates if u["version"] == chosen), None)
    rows = tank_damage(db, chosen) if updates else []
    count = db.execute(f"SELECT COUNT(*) AS n, SUM(m.status = 'complete') AS full FROM matches m WHERE {REAL_MATCH}"
                       + (" AND m.game_version = ?" if chosen is not None else ""), (chosen,) if chosen is not None else ()).fetchone()
    return {"updates": updates, "current": current, "version": chosen, "label": picked["label"] if picked else "All updates",
            "matches": count["n"] or 0, "scored_matches": count["full"] or 0, "min_games": MIN_META, "tanks": rows}


# Primary ability cues: one cue per cast so multi-phase abilities (AnimStart/Launch/AnimEnd) aren't triple-counted.
PRIMARY_ABILITY_CUES = {
    "ForcePush.Spawn": "Repulsor bubble",
    "BurnDrone.Launch": "Burn mortar",
    "Drone.Launch": "Scout drone",
    "Stealth.Cast": "Stealth cloak",
    "VTOL.Thrust": "VTOL thrust",
    "HealingShot.Active": "Healing shot",
    "SiegeMode.ShellBoost": "Siege boost",
    "Missile.Duration": "Missile",
    "Aiming": "Precision aiming",
    "Bush": "Deployed bush",
    "SmokeWall.Burst": "Smoke wall",
    "Sonar.TargetPinged": "Sonar ping",
    "Ram": "Ram charge",
}


def activations(db, me=None):
    """Separate cross-match summary of how often components and abilities activated across both teams.
    Only components that emit gameplay cues in replays report activation counts; passive components
    are counted under passive_equipped so nothing is misrepresented as zero."""
    rows = db.execute(
        f"SELECT m.match_id, e.data FROM matches m JOIN match_extra e USING (match_id) WHERE {REAL_MATCH}"
    ).fetchall()
    if not rows:
        return {"matches": 0, "components": [], "abilities": [], "passive_equipped": 0, "passive_distinct": 0}

    players_by_match = {}
    for r in db.execute("SELECT match_id, name, team, tank, steam_id FROM match_players"):
        players_by_match.setdefault(r["match_id"], {})[r["name"]] = (
            r["team"], tanks.display_name(r["tank"]) or r["tank"] or "Unknown", r["steam_id"])

    comp_stats = {}   # key -> dict
    ab_stats = {}     # key -> dict
    matches_seen = 0

    def ensure(table, key, label_text):
        return table.setdefault(key, {
            "key": key, "name": label_text, "total": 0, "ally_total": 0, "enemy_total": 0,
            "matches": set(), "tanks": {},
        })

    for row in rows:
        mid = row["match_id"]
        tel = (json.loads(row["data"]).get("telemetry") or {})
        cues = tel.get("cues") or {}
        deploy = tel.get("deployables") or {}
        if not cues and not deploy:
            continue
        matches_seen += 1
        pmap = players_by_match.get(mid, {})
        my_team = next((team for team, _, sid in pmap.values() if me and sid == me), None)

        def bump(table, key, label_text, who, count=1):
            entry = ensure(table, key, label_text)
            entry["total"] += count
            entry["matches"].add(mid)
            team, tname, _ = pmap.get(who, (None, "Unknown", None))
            if my_team is not None and team is not None:
                entry["ally_total" if team == my_team else "enemy_total"] += count
            entry["tanks"][tname] = entry["tanks"].get(tname, 0) + count

        for who, cmap in (cues.get("component_triggers") or {}).items():
            for comp, count in (cmap or {}).items():
                if count:
                    cname = gamedata.part_name(None, "component", comp) or comp
                    bump(comp_stats, comp, cname, who, int(count))

        smoke_cue_seen = False
        for item in (cues.get("ability_cues") or ()):
            if len(item) >= 3 and item[2] in PRIMARY_ABILITY_CUES:
                if item[2] == "SmokeWall.Burst":
                    smoke_cue_seen = True
                bump(ab_stats, item[2], PRIMARY_ABILITY_CUES[item[2]], item[1], 1)

        if not smoke_cue_seen:
            for who, dmap in deploy.items():
                if dmap.get("smoke"):
                    bump(ab_stats, "SmokeWall.Burst", PRIMARY_ABILITY_CUES["SmokeWall.Burst"], who, int(dmap["smoke"]))

    equipped = {r["part"]: r["c"] for r in db.execute(
        f"SELECT bp.part, COUNT(*) AS c FROM build_parts bp JOIN matches m USING (match_id)"
        f" WHERE {REAL_MATCH} AND bp.kind = 'component' GROUP BY bp.part")}
    passive_parts = {k: v for k, v in equipped.items() if k not in comp_stats}

    def finish(table, is_comp=False):
        out = []
        for e in table.values():
            top = sorted(e["tanks"].items(), key=lambda x: (-x[1], x[0]))[:3]
            eq = equipped.get(e["key"], 0) if is_comp else None
            out.append({
                "key": e["key"], "name": e["name"], "total": e["total"],
                "ally_total": e["ally_total"], "enemy_total": e["enemy_total"],
                "matches": len(e["matches"]),
                "per_match": round(e["total"] / matches_seen, 1) if matches_seen else 0,
                "equipped": eq,
                "per_equipped": round(e["total"] / eq, 1) if eq else None,
                "top_tanks": [[t, n] for t, n in top],
            })
        return sorted(out, key=lambda x: (-x["total"], x["name"]))

    return {
        "matches": matches_seen,
        "components": finish(comp_stats, is_comp=True),
        "abilities": finish(ab_stats, is_comp=False),
        "passive_equipped": sum(passive_parts.values()),
        "passive_distinct": len(passive_parts),
    }


def map_elevation(db, map_name):
    """Aggregate terrain elevation across every saved replay on `map_name`.
    Uses median height per 30 m cell and clips z_min/z_max to the 2nd-98th percentile so
    flying VTOL (Ikarus) or falling outliers never flatten the real ground contours."""
    if not map_name:
        return {}
    import statistics
    cells, cell_cm, matches = {}, 3000, 0
    for (raw,) in db.execute(
        "SELECT json_extract(e.data, '$.telemetry.elevation') FROM matches m JOIN match_extra e USING (match_id)"
        " WHERE m.map = ? AND m.status != 'sandbox'", (map_name,)
    ):
        if not raw:
            continue
        d = json.loads(raw)
        pts = d.get("points") or ()
        if not pts:
            continue
        matches += 1
        cell_cm = d.get("cell_cm") or cell_cm
        for x, y, z in pts:
            cells.setdefault((x, y), []).append(z)
    if not cells:
        return {}
    points = [[int(x), int(y), round(statistics.median(zs), 1)] for (x, y), zs in sorted(cells.items())]
    vals = sorted(p[2] for p in points)
    n = len(vals)
    z_min = vals[int(n * 0.02)]
    z_max = vals[min(n - 1, int(n * 0.98))]
    if z_max <= z_min:
        z_min, z_max = vals[0], vals[-1]
    return {"map": map_name, "matches": matches, "cell_cm": cell_cm, "z_min": z_min, "z_max": z_max, "points": points}
