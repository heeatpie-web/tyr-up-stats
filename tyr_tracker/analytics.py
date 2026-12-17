"""Read-only statistics for the dashboard. Every rate comes with its game count."""
import json
import math
import re

from . import tanks

PRIOR_GAMES = 10  # pulls small samples toward 50% when ranking
MIN_SUGGEST = 5   # games before a part may be suggested


def label(part):
    """'ShellStabilizer' -> 'Shell Stabilizer', 'Talent026' -> 'Talent 26'"""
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


def _mean(values):
    known = [v for v in values if v is not None]
    return round(sum(known) / len(known), 1) if known else None


def _group(rows, key):
    groups = {}
    for row in rows:
        groups.setdefault(row[key], []).append(row)
    return groups


def my_games(db, me):
    """Finished matches with a known result, newest first."""
    rows = db.execute(
        "SELECT m.match_id, m.started_at, m.duration_s, m.map, m.game_version, m.warnings, p.name, p.team, p.tank,"
        " p.kills, p.damage, p.blocked, p.assist, m.winning_team = p.team AS won,"
        " (SELECT MIN(t) FROM deaths d WHERE d.match_id = m.match_id AND d.victim = p.name) AS died_at"
        " FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        " WHERE m.status = 'complete' AND m.winning_team IS NOT NULL AND p.team IS NOT NULL"
        " ORDER BY m.started_at DESC", (me,)).fetchall()
    return [{**dict(r), "won": bool(r["won"]), "tank_name": tanks.display_name(r["tank"]) or "Unknown", "detail": True,
             "warnings": json.loads(r["warnings"])} for r in rows]


def log_games(db, known):
    """Matches only the game's log knows about. `won` is None when it doesn't say."""
    blank = dict.fromkeys(("kills", "damage", "blocked", "assist", "died_at"))
    return [{**blank, **dict(r), "won": {"win": True, "loss": False}.get(r["result"]), "detail": False,
             "tank_name": tanks.display_name(r["tank"]) or "Unknown", "warnings": []}
            for r in db.execute("SELECT * FROM log_matches") if r["match_id"] not in known]


def summarise(rows):
    """Averages use replays only. While some results are unknown there is no
    single win rate, only the lowest and highest it could be."""
    wins, unknown = sum(r["won"] is True for r in rows), sum(r["won"] is None for r in rows)
    detailed = [r for r in rows if r["detail"]]
    out = rate(wins, len(rows))
    if unknown:
        out.update(rate=None, low=wins / len(rows), high=(wins + unknown) / len(rows))
    return {**out, "losses": len(rows) - wins - unknown, "unknown": unknown, "detailed": len(detailed),
            **{k: _mean(r[k] for r in rows) for k in ("kills", "damage", "blocked", "assist")},
            "survived": sum(r["died_at"] is None for r in detailed)}


def teammates(db, me):
    rows = db.execute(
        "SELECT o.steam_id, o.name, m.winning_team = p.team AS won, p.damage, m.started_at,"
        " o.party_id IS NOT NULL AND o.party_id = p.party_id AS squad"
        " FROM match_players p JOIN matches m USING (match_id)"
        " JOIN match_players o ON o.match_id = p.match_id AND o.team = p.team AND o.steam_id != p.steam_id"
        " WHERE p.steam_id = ? AND m.status = 'complete' AND m.winning_team IS NOT NULL"
        " ORDER BY m.started_at DESC", (me,)).fetchall()
    people = [{"name": g[0]["name"], "squad": any(r["squad"] for r in g),
               "my_damage": _mean(r["damage"] for r in g), **rate(sum(r["won"] for r in g), len(g))}
              for g in _group(rows, "steam_id").values()]
    return sorted(people, key=lambda p: (-p["score"], -p["games"], p["name"].lower()))


def builds(db, tank):
    """Parts used on one tank by every player in the saved matches."""
    rows = db.execute(
        "SELECT b.kind, b.part, m.winning_team = p.team AS won FROM build_parts b"
        " JOIN match_players p USING (match_id, name) JOIN matches m USING (match_id)"
        " WHERE p.tank = ? AND m.status = 'complete' AND m.winning_team IS NOT NULL AND p.team IS NOT NULL",
        (tank,)).fetchall()
    out = {"tank": tank, "tank_name": tanks.display_name(tank), "min_games": MIN_SUGGEST}
    for kind in ("component", "talent"):
        parts = [{"part": part, "label": label(part), **rate(sum(r["won"] for r in g), len(g))}
                 for part, g in _group([r for r in rows if r["kind"] == kind], "part").items()]
        out[kind + "s"] = sorted(parts, key=lambda p: (-p["score"], -p["games"], p["part"]))
    # Enough games alone isn't a reason to suggest a part: it must also win more than it loses.
    out["suggested"] = [p for p in out["components"] if p["games"] >= MIN_SUGGEST and p["score"] > 0.5][:3]
    out["samples"] = db.execute(
        "SELECT COUNT(*) FROM (SELECT DISTINCT b.match_id, b.name FROM build_parts b JOIN match_players p"
        " USING (match_id, name) JOIN matches m USING (match_id) WHERE p.tank = ? AND m.status = 'complete')",
        (tank,)).fetchone()[0]
    return out


def death_map(db, me, map_name):
    """Deaths on one map, over the routes tanks drove (which draw the terrain)."""
    deaths = [{"x": r["x"], "y": r["y"], "t": r["t"], "mine": bool(r["mine"]), "match_id": r["match_id"],
               "tank": tanks.display_name(r["tank"])} for r in db.execute(
        "SELECT d.x, d.y, d.t, d.match_id, p.tank, p.steam_id = ? AS mine FROM deaths d JOIN matches m USING (match_id)"
        " LEFT JOIN match_players p ON p.match_id = d.match_id AND p.name = d.victim"
        " WHERE m.map = ? AND m.status != 'sandbox' AND d.x IS NOT NULL", (me, map_name))]
    routes = [[p[1:] for p in json.loads(r["track"])[::2]] for r in db.execute(
        "SELECT t.track FROM timelines t JOIN matches m USING (match_id) WHERE m.map = ? AND m.status != 'sandbox'"
        " ORDER BY m.started_at DESC LIMIT 160", (map_name,))]
    return {"map": map_name, "deaths": deaths, "routes": [r for r in routes if len(r) > 1]}


def match(db, me, match_id):
    row = db.execute("SELECT * FROM matches WHERE match_id = ?", (match_id,)).fetchone()
    if not row:
        return None
    parts = {}
    for r in db.execute("SELECT name, kind, part FROM build_parts WHERE match_id = ?", (match_id,)):
        parts.setdefault((r["name"], r["kind"]), []).append(label(r["part"]))
    players = []
    for p in db.execute("SELECT p.*, t.health, t.track FROM match_players p LEFT JOIN timelines t"
                        " USING (match_id, name) WHERE match_id = ? ORDER BY team, damage DESC", (match_id,)):
        players.append({
            **{k: p[k] for k in ("name", "team", "kills", "damage", "blocked", "assist")},
            "me": p["steam_id"] is not None and p["steam_id"] == me, "tank": tanks.display_name(p["tank"]) or "Unknown",
            "components": parts.get((p["name"], "component"), []), "talents": parts.get((p["name"], "talent"), []),
            "health": json.loads(p["health"] or "[]"), "track": json.loads(p["track"] or "[]")})
    deaths = [dict(d) for d in db.execute("SELECT victim, killer, t, x, y FROM deaths WHERE match_id = ? ORDER BY t", (match_id,))]
    return {"match_id": match_id, "map": row["map"], "started_at": row["started_at"], "duration_s": row["duration_s"],
            "winning_team": row["winning_team"], "warnings": json.loads(row["warnings"]),
            "players": players, "deaths": deaths}


def overview(db, me):
    games = my_games(db, me)
    name = games[0]["name"] if games else None
    games += log_games(db, {g["match_id"] for g in games})
    games.sort(key=lambda g: g["started_at"] or "", reverse=True)
    def table(key):
        return sorted(({"key": k, "name": g[0]["tank_name"] if key == "tank" else k or "Unknown", **summarise(g)}
                       for k, g in _group(games, key).items()), key=lambda r: (-r["games"], r["name"]))
    seen = [r[0] for r in db.execute("SELECT DISTINCT tank FROM match_players WHERE tank IS NOT NULL")]
    maps = [r[0] for r in db.execute("SELECT m.map FROM deaths d JOIN matches m USING (match_id) LEFT JOIN match_players p"
                                     " ON p.match_id = d.match_id AND p.name = d.victim WHERE m.status != 'sandbox'"
                                     " AND m.map IS NOT NULL GROUP BY m.map ORDER BY SUM(p.steam_id = ?) DESC, COUNT(*) DESC", (me,))]
    return {"name": name, "total": summarise(games), "games": games,
            "tanks": table("tank"), "maps": table("map"), "teammates": teammates(db, me), "death_maps": maps,
            "all_tanks": sorted(({"key": t, "name": tanks.display_name(t)} for t in seen), key=lambda t: t["name"])}
