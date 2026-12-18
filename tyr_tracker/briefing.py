"""Briefings: what your matches say about a map before you play it, and a short
read-out of one match after it. Every line says how much it rests on."""
from . import analytics, tanks, tips
from .analytics import REAL_MATCH, square, summarise, time_spent

ENOUGH = 3  # games before a tank or square is worth naming


def _pct(value):
    return f"{round(value * 100)}%"


def _record(s):
    if s["rate"] is None:
        return f"{_pct(s['low'])} to {_pct(s['high'])} won over {s['games']} games (some results unknown)"
    return f"{_pct(s['rate'])} won over {s['games']} games"


def map_briefing(db, me, map_name, fit, tank=None):
    games = analytics.keep(analytics.all_games(db, me), map_name=map_name)
    out = {"map": map_name, "games": len(games), "total": summarise(games) if games else None, "lines": [], "fit": fit}
    by_tank = []
    for key, group in analytics._group(games, "tank").items():
        if key:
            by_tank.append({"key": key, "name": group[0]["tank_name"], **summarise(group)})
    by_tank.sort(key=lambda r: (-r["games"], r["name"]))
    out["tanks"] = by_tank
    tank = tank or (by_tank[0]["key"] if by_tank else None)
    out["tank"] = tank
    out["tank_name"] = tanks.display_name(tank) if tank else None
    lines = out["lines"]
    if not games:
        lines.append(f"No matches on {map_name} yet.")
    else:
        lines.append(f"On {map_name}: {_record(out['total'])}.")
        ranked = [t for t in by_tank if t["games"] >= ENOUGH and t["rate"] is not None]
        if len(ranked) > 1:
            best = max(ranked, key=lambda t: t["rate"])
            worst = min(ranked, key=lambda t: t["rate"])
            if best["key"] != worst["key"]:
                lines.append(f"Your best tank here is {best['name']} ({_record(best)}); your weakest is {worst['name']} ({_record(worst)}).")

    # Where and when you die here.
    mine = db.execute(
        f"SELECT d.t, d.x, d.y, k.tank AS killer_tank FROM deaths d JOIN matches m USING (match_id)"
        f" JOIN match_players v ON v.match_id = d.match_id AND v.name = d.victim"
        f" LEFT JOIN match_players k ON k.match_id = d.match_id AND k.name = d.killer"
        f" WHERE m.map = ? AND v.steam_id = ? AND {REAL_MATCH}", (map_name, me)).fetchall()
    out["deaths"] = len(mine)
    where = analytics._tally_list([square(r["x"], r["y"], fit) for r in mine if fit and r["x"] is not None])
    out["death_squares"] = where
    if where and where[0][1] >= 2:
        lines.append(f"You die most in {where[0][0]} ({where[0][1]} of {len(mine)} deaths here).")
    times = sorted(r["t"] for r in mine if r["t"] is not None)
    if len(times) >= ENOUGH:
        middle = times[len(times) // 2]
        early = sum(t < 90 for t in times)
        lines.append(f"Half your deaths here come before {middle // 60:.0f}:{middle % 60:02.0f}." +
                     (f" {early} came in the first minute and a half." if early >= 2 else ""))
    killers = analytics._tally_list([tanks.display_name(r["killer_tank"]) for r in mine if r["killer_tank"]])
    out["killers"] = killers
    if killers and killers[0][1] >= 2:
        lines.append(f"{killers[0][0]} kills you most here ({killers[0][1]} times). Know where it likes to sit.")

    # Where the chosen tank does well, from everyone who drove it in your replays.
    out["positions"] = analytics.positions(db, me, map_name, tank, fit) if tank and fit else None
    spots = out["positions"]["squares"] if out["positions"] else []
    good = [s for s in spots if s["minutes"] >= 1 and s["net_per_min"] > 0]
    if good:
        top = good[0]
        lines.append(f"{out['tank_name']} has done best from {top['square']}: {top['dealt_per_min']} damage dealt and "
                     f"{top['taken_per_min']} taken a minute ({top['minutes']} minutes over {out['positions']['matches']} matches).")
    risky = [s for s in spots if s["minutes"] >= 1 and s["net_per_min"] < 0 and s["deaths"] + s["taken"] > 0]
    if risky:
        bad = min(risky, key=lambda s: s["net_per_min"])
        lines.append(f"Careful in {bad['square']}: {out['tank_name']} takes {bad['taken_per_min']} a minute there and deals {bad['dealt_per_min']}.")
    out["tips"] = tips.for_tank(tank) if tank else []
    out["tips_source"] = tips.SOURCE
    return out


def match_squares(found, fit):
    """For one match: your time, damage dealt and taken in each map square, and
    damage dealt and taken in each third of the match."""
    me = next((p for p in found["players"] if p["me"]), None)
    if not me:
        return None
    cells = {}
    blank = lambda: {"seconds": 0.0, "dealt": 0, "taken": 0}
    for x, y, seconds in time_spent(me["track"]):
        if fit and (name := square(x, y, fit)):
            cells.setdefault(name, blank())["seconds"] += seconds
    end = found["duration_s"] or 1
    thirds = [{"dealt": 0, "taken": 0} for _ in range(3)]
    for h in found["review"]["hits"]:
        part = thirds[min(2, int(3 * h["t"] / end))]
        if h["source"] == me["name"]:
            part["dealt"] += h["amount"]
            if fit and h.get("from") and (name := square(*h["from"], fit)):
                cells.setdefault(name, blank())["dealt"] += h["amount"]
        if h["victim"] == me["name"]:
            part["taken"] += h["amount"]
            if fit and h["x"] is not None and (name := square(h["x"], h["y"], fit)):
                cells.setdefault(name, blank())["taken"] += h["amount"]
    squares = sorted(({"square": k, "seconds": round(v["seconds"]), "dealt": v["dealt"], "taken": v["taken"]}
                      for k, v in cells.items() if v["seconds"] >= 10 or v["dealt"] or v["taken"]),
                     key=lambda s: -s["seconds"])
    return {"squares": squares, "thirds": thirds}
