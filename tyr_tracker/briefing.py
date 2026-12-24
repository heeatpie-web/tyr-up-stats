"""Briefings: what your matches say about a map before you play it, and a short
read-out of one match after it. Every line says how much it rests on."""
import sys
from datetime import date, datetime, timedelta

from . import analytics, builds, casting, gamedata, tanks, tips
from .analytics import REAL_MATCH, square, summarise, time_spent

ENOUGH = 3  # games before a tank or square is worth naming
BUILD_ENOUGH = 5  # a build needs more: the Builds page ranks from five games


def _pct(value):
    return f"{round(value * 100)}%"


def _record(s):
    if s["rate"] is None:
        return f"{_pct(s['low'])} to {_pct(s['high'])} won over {s['games']} games (some results unknown)"
    return f"{_pct(s['rate'])} won over {s['games']} games"


def _smoothed(group):
    """Win rate pulled toward 50% by two imaginary games, so three lucky wins
    don't outrank thirty solid ones. None without ENOUGH known results."""
    known = [g for g in group if g["won"] is not None]
    if len(known) < ENOUGH:
        return None
    return (sum(g["won"] for g in known) + 1) / (len(known) + 2), len(known)


def pick(games, every):
    """Which tank to bring to this map, and why. Your record here first, then your
    record everywhere, then the community's numbers."""
    def best(rows):
        scored = [(s, n, key, group[0]["tank_name"]) for key, group in analytics._group(rows, "tank").items()
                  if key and (sn := _smoothed(group)) for s, n in [sn]]
        return max(scored, default=None)
    here = best(games)
    if here:
        score, n, key, name = here
        return {"tank": key, "name": name, "why": f"your best record on this map ({_pct(score)} after allowing for few games, {n} games with a result)"}
    anywhere = best(every)
    if anywhere:
        score, n, key, name = anywhere
        return {"tank": key, "name": name, "why": f"not enough games here yet, so your best record anywhere ({_pct(score)} after allowing for few games, {n} games)"}
    usual = gamedata.community()
    if usual:
        key = max(usual, key=lambda k: usual[k]["winrate"])
        return {"tank": key, "name": tanks.display_name(key), "why": f"too few of your own games, so the community's best ({_pct(usual[key]['winrate'])} over {usual[key]['games']} games)"}
    return None


def build_pick(store, me, map_name, tank, every=None):
    """Which saved build to bring: the best record on this map, else anywhere.
    A build needs BUILD_ENOUGH counted games with a result."""
    every = analytics.all_games(store.db, me) if every is None else every
    for where, games in (("on this map", analytics.keep(every, map_name=map_name)), ("overall", every)):
        rows = [b for b in builds.saved(store, me, games, summarise) if b["tank"] == tank and b["record"]]
        scored = [(s, n, b) for b in rows for s, n in [_smoothed_record(b["record"], BUILD_ENOUGH) or (None, 0)] if s is not None]
        if scored:
            score, n, best = max(scored, key=lambda x: (x[0], x[1]))
            return {"id": best["id"], "name": best["name"], "code": best["code"],
                    "why": f"best record {where} of your saved {tanks.display_name(tank)} builds ({_pct(score)} after allowing for few games, {n} games with a result)"}
    return None


def _smoothed_record(record, least=ENOUGH):
    known = record["games"] - record.get("unknown", 0)
    if known < least:
        return None
    return (record["wins"] + 1) / (known + 2), known


def map_briefing(db, me, map_name, fit, tank=None):
    every = analytics.all_games(db, me)
    games = analytics.keep(every, map_name=map_name)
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
    out["pick"] = pick(games, every)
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

    if out["pick"]:
        lines.append(f"Bring {out['pick']['name']}: {out['pick']['why']}.")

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
        middle = int(times[len(times) // 2])
        early = sum(t < 90 for t in times)
        lines.append(f"Half your deaths here come before {middle // 60}:{middle % 60:02d}." +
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
    lines = []
    taken = sum(t["taken"] for t in thirds)
    dealt = sum(t["dealt"] for t in thirds)
    worst = max(squares, key=lambda s: s["taken"], default=None)
    if worst and taken and worst["taken"] / taken >= 0.4:
        lines.append(f"{_pct(worst['taken'] / taken)} of the damage you took landed in {worst['square']}.")
    names = ["opening", "middle", "last"]
    for kind, total in (("dealt", dealt), ("took", taken)):
        key = "dealt" if kind == "dealt" else "taken"
        heavy = max(range(3), key=lambda i: thirds[i][key])
        if total and thirds[heavy][key] / total >= 0.6:
            share = "All" if thirds[heavy][key] == total else _pct(thirds[heavy][key] / total) + " of"
            lines.append(f"{share} the damage you {kind} came in the {names[heavy]} third.")
    def middle(values):
        values = sorted(values)
        return round(values[len(values) // 2] / 100) if values else None
    hits = found["review"]["hits"]
    ranges = {"dealt": middle([h["range"] for h in hits if h["source"] == me["name"] and h.get("range")]),
              "taken": middle([h["range"] for h in hits if h["victim"] == me["name"] and h.get("range")])}
    if ranges["dealt"] is not None and ranges["taken"] is not None:
        lines.append(f"You usually hit from about {ranges['dealt']} m and were hit from about {ranges['taken']} m (middle values, to the likely source).")
    if not dealt and taken:
        lines.append("No damage from you was seen in the replay: you may have been out of sight or out of range.")
    return {"squares": squares, "thirds": thirds, "lines": lines, "ranges": ranges}


# ---------------------------------------------------------------------------
# A day's sessions: what happened in one sitting of matches.

SESSION_GAP = 45 * 60  # seconds between one match ending and the next starting before it is a new sitting
PART_WORDS = {"turret": "turret", "hull": "hull", "lower": "tracks or lower hull"}
PEN_ENOUGH = 5         # shells that hurt you before a side or square is worth naming
LATEST_DAYS = 21       # days offered in the day picker


def _when(game):
    try:
        return datetime.fromisoformat(game["started_at"])
    except (TypeError, ValueError):
        return None


def split_sessions(games, gap=SESSION_GAP):
    """Your games, oldest first, cut into sittings: a new one starts when more than `gap`
    seconds pass between one match ending and the next starting. Each is
    {"start", "end", "games"}; a sitting that crosses midnight belongs to the day it began."""
    out = []
    for game in sorted((g for g in games if _when(g)), key=lambda g: g["started_at"]):
        start = _when(game)
        end = start + timedelta(seconds=game.get("duration_s") or 0)
        if out and (start - out[-1]["end"]).total_seconds() <= gap:
            out[-1]["games"].append(game)
            out[-1]["end"] = max(out[-1]["end"], end)
        else:
            out.append({"start": start, "end": end, "games": [game]})
    return out


def _usual(others, key, tank=None):
    """Your average of `key` over games outside the session (those with a number), for one
    tank when there are enough of its games, else for every tank. (average, games, "tank" or "all")."""
    pool = [g[key] for g in others if g.get(key) is not None and g["detail"] and (not tank or g["tank"] == tank)]
    if tank and len(pool) >= ENOUGH:
        return round(sum(pool) / len(pool)), len(pool), "tank"
    pool = [g[key] for g in others if g.get(key) is not None and g["detail"]]
    return (round(sum(pool) / len(pool)), len(pool), "all") if pool else (None, 0, None)


def _ratio_text(count, total):
    return f"{count} of {total}"


def _zone_word(zone):
    return (zone or "").lower()


def session_pens(db, me, session, fits):
    """Shells that hit or bounced off you in this sitting, grouped by the armour side,
    the part, the enemy tank and the map square, from the replays' shell and health data.
    The side and part are worked out from where the shell ended and how your tank was
    facing, so they are estimates; `pens` counts shells that took health off you."""
    from . import shots
    rows, seen, skipped = [], 0, 0
    for game in session:
        if not game["detail"]:
            continue
        try:
            found = analytics.match(db, me, game["match_id"], shared=True)
            classified = shots.classify_match(found) if found else []
        except Exception as error:  # one odd replay must not hide the rest of the day
            print(f"session shots({game['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            skipped += 1
            continue
        if not classified:
            continue
        seen += 1
        tank_of = {p["name"]: p["tank"] for p in found["players"]}
        fit = fits.get(game["map"])
        for s in classified:
            if not s["me_target"] or s["outcome"] not in ("hit", "deflect"):
                continue
            where = analytics.square(s["x1"], s["y1"], fit) if fit and s["x1"] is not None else None
            rows.append({"match_id": game["match_id"], "map": game["map"], "square": where, "pen": s["outcome"] == "hit",
                         "zone": s["zone"], "part": s["part"], "panel": s["panel"], "exact": bool(s["exact_panel"]),
                         "damage": s["damage"] or 0, "tank": tank_of.get(s["by"]) if s["by"] else None,
                         "my_tank": game["tank_name"]})
    pens = [r for r in rows if r["pen"]]

    def tally(key):
        """Pens and bounces for each value of `key`; a square is only the same square on the same map."""
        found = {}
        for r in rows:
            if r[key] is not None:
                row = found.setdefault((r["map"] if key == "square" else None, r[key]), {"name": r[key], "map": r["map"] if key == "square" else None, "pens": 0, "bounced": 0})
                row["pens" if r["pen"] else "bounced"] += 1
        return sorted(found.values(), key=lambda r: (-r["pens"], -r["bounced"], r["name"]))

    # Per-tank (part, zone) cells so the Briefing page can draw the real 3D armor model shaded by session pens.
    by_model = {}
    for r in rows:
        mt = r.get("my_tank")
        if not mt or not r.get("zone"):
            continue
        part = r.get("part") or "hull"
        entry = by_model.setdefault(mt, {})
        cell = entry.setdefault((part, r["zone"]), {"part": part, "zone": r["zone"], "hits": 0, "bounces": 0})
        cell["hits" if r["pen"] else "bounces"] += 1
    models = {mt: list(cells.values()) for mt, cells in by_model.items()}

    return {"matches": seen, "skipped": skipped, "shells": len(rows), "pens": len(pens), "bounced": len(rows) - len(pens),
            "by_zone": tally("zone"), "by_part": tally("part"), "by_tank": tally("tank"), "by_square": tally("square"),
            "models": models,
            "exact": sum(r["exact"] for r in rows), "inferred": sum(r["damage"] == 0 for r in pens),
            "damage": sum(r["damage"] for r in pens),
            "estimated": "Side, part and square come from where each shell ended and how your tank was facing, so they are "
                         "estimates. A pen is a shell that took health off you; a bounce is one the armour stopped. "
                         "Shells that missed you are not counted."}


def session_casting(db, me, session):
    """Your ability over one sitting: casts against what your energy and cooldown allowed, and the fights
    it sat ready in without being used. None when no match can tell."""
    rows, missed = [], []
    for game in session:
        if not game["detail"]:
            continue
        try:
            found = analytics.match(db, me, game["match_id"], shared=True)
            name = next((p["name"] for p in found["players"] if p["me"]), None) if found else None
            main = db.execute("SELECT main_talent FROM match_players WHERE match_id = ? AND steam_id = ?", (game["match_id"], me)).fetchone()
            one = casting.of_player(found, name, game["tank"], main and main["main_talent"]) if name else None
        except Exception as error:  # one odd replay must not hide the rest of the day
            print(f"session casting({game['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            continue
        if one:
            rows.append(one)
            missed += [{"match_id": game["match_id"], "map": game["map"], "tank_name": game["tank_name"], "start": f["start"], "end": f["end"], "ready_s": f["ready_s"]}
                       for f in one["fights"] if f["missed"]]
    if not rows:
        return None
    return {**casting.total(rows), "fights": sum(len(r["fights"]) for r in rows), "missed": sorted(missed, key=lambda f: -f["ready_s"])}


def session_takeaways(out, when="this session"):
    """Two to four plain lines about the sitting, each with the count it rests on."""
    lines, pens = [], out["pens"]
    total = pens["pens"]
    if total >= PEN_ENOUGH:
        sides = pens["by_zone"]
        if sides and sides[0]["pens"] / total >= 0.4:
            lines.append({"text": f"{_pct(sides[0]['pens'] / total)} of the shells that hurt you {when} hit your {_zone_word(sides[0]['name'])} "
                                  f"({_ratio_text(sides[0]['pens'], total)}). The side is an estimate.", "n": total})
        parts = [p for p in pens["by_part"] if p["pens"]]
        known = sum(p["pens"] for p in parts)
        if parts and known >= PEN_ENOUGH and parts[0]["pens"] / known >= 0.6:
            lines.append({"text": f"{_ratio_text(parts[0]['pens'], known)} pens with a known part went through your {PART_WORDS.get(parts[0]['name'], parts[0]['name'])}.", "n": known})
        tanks_ = [t for t in pens["by_tank"] if t["pens"]]
        if tanks_ and tanks_[0]["pens"] >= 3 and tanks_[0]["pens"] / total >= 0.35:
            lines.append({"text": f"{tanks_[0]['name']} landed {_ratio_text(tanks_[0]['pens'], total)} of the pens on you.", "n": total})
        spots = [s for s in pens["by_square"] if s["pens"]]
        if spots and spots[0]["pens"] >= 3 and spots[0]["pens"] / total >= 0.3:
            lines.append({"text": f"You were hit most in {spots[0]['name']} on {spots[0]['map']}: {_ratio_text(spots[0]['pens'], total)} pens.", "n": total})
    shells = pens["shells"]
    if shells >= 8 and (pens["bounced"] / shells >= 0.5 or pens["bounced"] / shells <= 0.15):
        share = pens["bounced"] / shells
        lines.append({"text": (f"Your armour stopped {_ratio_text(pens['bounced'], shells)} shells that hit you." if share >= 0.5
                               else f"Only {_ratio_text(pens['bounced'], shells)} shells that hit you bounced; most went through."), "n": shells})
    used = out.get("casting")
    if used and used["could"] >= 8 and used["share"] <= 0.6:
        lines.append({"text": f"You cast your ability {used['casts']} times; your energy and cooldown allowed up to {used['could']}.", "n": used["games"]})
    deaths = out["deaths"]
    if len(deaths["list"]) >= 3 and deaths["squares"] and deaths["squares"][0]["n"] / len(deaths["list"]) >= 0.5 and deaths["squares"][0]["n"] >= 2:
        top = deaths["squares"][0]
        lines.append({"text": f"{_ratio_text(top['n'], len(deaths['list']))} of your deaths were in {top['name']} on {top['map']}.", "n": len(deaths["list"])})
    killers = deaths["killers"]
    if len(deaths["list"]) >= 4 and killers and killers[0][1] >= 2 and killers[0][1] / len(deaths["list"]) >= 0.3:
        lines.append({"text": f"{killers[0][0]} killed you {killers[0][1]} times out of {len(deaths['list'])} deaths.", "n": len(deaths["list"])})
    for key, word in (("taken", "took"), ("dealt", "dealt")):
        mine, usual, n = out["damage"][key], out["damage"]["usual_" + key], out["damage"]["games"]
        if mine and usual and n >= 3 and abs(mine / usual - 1) >= 0.2:
            more = mine > usual
            lines.append({"text": f"You {word} {_pct(abs(mine / usual - 1))} {'more' if more else 'less'} damage a match than usual ({mine:,} against {usual:,}).", "n": n})
    damage = out["damage"]
    if len(lines) < 2 and damage["games"] >= 3 and damage["dealt"] and damage["usual_dealt"]:
        lines.append({"text": f"Your damage was close to usual: {damage['dealt']:,} dealt a match against {damage['usual_dealt']:,} normally.", "n": damage["games"]})
    return lines[:4]


def day_sessions(db, me, fits, day=None, number=None, today=None):
    """The session page: the days you played, the sittings of the chosen day, and one
    sitting in full. `day` is "YYYY-MM-DD" (default: today if it has matches, else your
    latest day); `number` counts the day's sittings from 1 (default: the last one), and 0 is
    all of them together."""
    today = (today or date.today()).isoformat()
    every = analytics.all_games(db, me)
    sittings = split_sessions(every)
    by_day = {}
    for s in sittings:
        by_day.setdefault(s["start"].date().isoformat(), []).append(s)
    days = sorted(by_day, reverse=True)
    out = {"today": today, "days": [{"day": d, "matches": sum(len(s["games"]) for s in by_day[d]), "sessions": len(by_day[d])} for d in days[:LATEST_DAYS]],
           "day": None, "number": None, "sessions": [], "session": None}
    if not days:
        return out
    day = day if day in by_day else today if today in by_day else days[0]
    mine = by_day[day]
    number = number if isinstance(number, int) and 0 <= number <= len(mine) else len(mine)
    out.update(day=day, number=number, sessions=[
        {"number": i + 1, "start": s["start"].isoformat(timespec="minutes"), "end": s["end"].isoformat(timespec="minutes"),
         "games": len(s["games"])} for i, s in enumerate(mine)])
    chosen = mine[number - 1] if number else {"start": mine[0]["start"], "end": max(s["end"] for s in mine), "games": [g for s in mine for g in s["games"]]}
    games = sorted(chosen["games"], key=lambda g: g["started_at"])
    ids = {g["match_id"] for g in games}
    others = [g for g in every if g["match_id"] not in ids and not g.get("left")]
    total = summarise(games)
    rows = []
    for g in games:
        usual_dealt = _usual(others, "damage", g["tank"])
        usual_taken = _usual(others, "damage_taken", g["tank"])
        rows.append({"match_id": g["match_id"], "started_at": g["started_at"], "map": g["map"], "tank": g["tank"], "tank_name": g["tank_name"],
                     "won": g["won"], "left": bool(g.get("left")), "detail": g["detail"], "kills": g["kills"], "damage": g["damage"],
                     "damage_taken": g.get("damage_taken"), "died_at": g.get("died_at"), "duration_s": g["duration_s"],
                     "usual_damage": usual_dealt[0], "usual_taken": usual_taken[0], "usual_from": usual_dealt[2]})
    fair = [g for g in games if g["detail"] and not g.get("left") and g["damage"] is not None]
    mean = lambda key: round(sum(v) / len(v)) if (v := [g[key] for g in fair if g.get(key) is not None]) else None
    usual_all = {k: _usual(others, k) for k in ("damage", "damage_taken")}
    damage = {"games": len(fair), "dealt": mean("damage"), "taken": mean("damage_taken"),
              "usual_dealt": usual_all["damage"][0], "usual_taken": usual_all["damage_taken"][0], "usual_games": usual_all["damage"][1]}
    tank_rows = [{"key": key, "name": group[0]["tank_name"], **summarise(group)}
                 for key, group in analytics._group(games, "tank").items() if key]
    tank_rows.sort(key=lambda r: (-r["games"], r["name"]))
    marks = ",".join("?" * len(ids))
    killed = db.execute(
        f"SELECT d.match_id, d.t, d.x, d.y, d.killer, d.victim, k.tank AS killer_tank, m.map FROM deaths d JOIN matches m USING (match_id)"
        f" JOIN match_players v ON v.match_id = d.match_id AND v.name = d.victim AND v.steam_id = ?"
        f" LEFT JOIN match_players k ON k.match_id = d.match_id AND k.name = d.killer"
        f" WHERE d.match_id IN ({marks}) ORDER BY m.started_at, d.t", (me, *ids)).fetchall()
    death_list = []
    for r in killed:
        fit = fits.get(r["map"])
        death_list.append({"match_id": r["match_id"], "map": r["map"], "t": r["t"], "square": analytics.square(r["x"], r["y"], fit) if fit and r["x"] is not None else None,
                           "killer_tank": tanks.display_name(r["killer_tank"]) if r["killer_tank"] else None, "self": r["killer"] == r["victim"]})
    squares = {}
    for d in death_list:
        if d["square"]:
            squares[(d["map"], d["square"])] = squares.get((d["map"], d["square"]), 0) + 1
    killers = analytics._tally_list([d["killer_tank"] for d in death_list if d["killer_tank"] and not d["self"]])
    out["session"] = {
        "start": chosen["start"].isoformat(timespec="minutes"), "end": chosen["end"].isoformat(timespec="minutes"), "total": total,
        "with_replay": sum(g["detail"] for g in games), "matches": rows, "tanks": tank_rows, "damage": damage,
        "deaths": {"list": death_list, "killers": killers,
                   "squares": sorted(({"map": m, "name": q, "n": n} for (m, q), n in squares.items()), key=lambda s: (-s["n"], s["name"]))},
        "pens": session_pens(db, me, games, fits), "casting": session_casting(db, me, games)}
    out["session"]["takeaways"] = session_takeaways(out["session"], "this session" if number else "that day")
    return out
