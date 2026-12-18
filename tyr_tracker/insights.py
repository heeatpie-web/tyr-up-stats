"""Patterns across your matches: form, streaks, sessions, times, opponents, talents,
and habits from each match's review. Every figure carries its sample size, and
nothing is called a pattern below MIN games."""
import json
from datetime import datetime, timedelta

from . import analytics, review, tanks

MIN = 5             # fewest games behind any finding
SESSION_GAP = 45    # minutes between games that start a new session
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _when(g):
    return datetime.fromisoformat(g["started_at"])


def _rate(rows):
    known = [r for r in rows if r["won"] is not None]
    wins = sum(r["won"] for r in known)
    return {**analytics.rate(wins, len(known)), "played": len(rows),
            "damage": analytics._mean(r.get("damage") for r in rows), "kills": analytics._mean(r.get("kills") for r in rows)}


def streaks(games):
    """Runs of wins and losses. A game without a result breaks a run, since it may have
    gone either way; the *_max values are the longest runs if every unknown had gone
    that way, so the page can show the honest number and how high it could be."""
    ordered = sorted(games, key=_when)

    def runs(fill):
        best = {True: 0, False: 0}
        run, last = 0, None
        for g in ordered:
            won = g["won"] if g["won"] is not None else fill
            if won is None:
                run, last = 0, None
                continue
            run = run + 1 if won == last else 1
            last = won
            best[last] = max(best[last], run)
        return best, run, last

    strict, run, last = runs(None)
    if_won, _, _ = runs(True)
    if_lost, _, _ = runs(False)
    return {"current": run, "current_won": last, "longest_win": strict[True], "longest_loss": strict[False],
            "longest_win_max": if_won[True], "longest_loss_max": if_lost[False]}


def sessions(games):
    ordered = sorted(games, key=_when)
    out, current = [], []
    for g in ordered:
        if current and _when(g) - _when(current[-1]) > timedelta(minutes=SESSION_GAP):
            out.append(current)
            current = []
        current.append(g)
    if current:
        out.append(current)
    return [{"start": s[0]["started_at"], "end": s[-1]["started_at"], **_rate(s),
             "losses": sum(g["won"] is False for g in s)} for s in reversed(out)]


def tilt(games):
    """How you do in the game after a loss, against after a win, and late in a session."""
    ordered = sorted(games, key=_when)
    after = {True: [], False: []}
    for a, b in zip(ordered, ordered[1:]):
        if a["won"] is not None and _when(b) - _when(a) <= timedelta(minutes=SESSION_GAP):
            after[a["won"]].append(b)
    early, late = [], []
    for s in _session_lists(ordered):
        early += s[:3]
        late += s[3:]
    return {"after_win": _rate(after[True]), "after_loss": _rate(after[False]),
            "first_three": _rate(early), "later": _rate(late)}


def _session_lists(ordered):
    out, current = [], []
    for g in ordered:
        if current and _when(g) - _when(current[-1]) > timedelta(minutes=SESSION_GAP):
            out.append(current)
            current = []
        current.append(g)
    return out + ([current] if current else [])


def by_time(games):
    hours, days = {}, {}
    for g in games:
        w = _when(g)
        hours.setdefault(w.hour, []).append(g)
        days.setdefault(w.weekday(), []).append(g)
    return {"hours": [{"hour": h, **_rate(rows)} for h, rows in sorted(hours.items())],
            "days": [{"day": DAYS[d], **_rate(rows)} for d, rows in sorted(days.items())]}


def periods(games, now=None):
    now = now or datetime.now()
    week = now - timedelta(days=7)
    this = [g for g in games if _when(g) >= week]
    last = [g for g in games if week - timedelta(days=7) <= _when(g) < week]
    recent = sorted(games, key=_when)[-10:]
    return {"this_week": _rate(this), "last_week": _rate(last), "last_ten": _rate(recent), "all": _rate(games)}


def match_length(games):
    timed = [g for g in games if g["duration_s"]]
    return [{"band": name, **_rate([g for g in timed if lo <= g["duration_s"] < hi])}
            for name, lo, hi in (("Under 3 minutes", 0, 180), ("3 to 5 minutes", 180, 300), ("Over 5 minutes", 300, 10 ** 6))]


def squad(db, me, games):
    ids = {g["match_id"] for g in games}
    rows = db.execute(
        "SELECT p.match_id, EXISTS (SELECT 1 FROM match_players o WHERE o.match_id = p.match_id AND o.steam_id != p.steam_id"
        " AND o.party_id IS NOT NULL AND o.party_id = p.party_id) AS grouped FROM match_players p WHERE p.steam_id = ?", (me,)).fetchall()
    grouped = {r["match_id"] for r in rows if r["grouped"]}
    known = {r["match_id"] for r in rows}
    return {"squad": _rate([g for g in games if g["match_id"] in grouped]),
            "solo": _rate([g for g in games if g["match_id"] in known - grouped and g["match_id"] in ids])}


def killers(db, me):
    """Who and what kills you, and whom you kill."""
    rows = db.execute(
        "SELECT d.killer, k.tank AS killer_tank, v.tank AS victim_tank, d.victim, v.steam_id = ? AS me_died, k.steam_id = ? AS me_killed"
        f" FROM deaths d JOIN matches m USING (match_id) LEFT JOIN match_players k ON k.match_id = d.match_id AND k.name = d.killer"
        " LEFT JOIN match_players v ON v.match_id = d.match_id AND v.name = d.victim"
        f" WHERE {analytics.REAL_MATCH} AND (v.steam_id = ? OR k.steam_id = ?)", (me, me, me, me)).fetchall()
    count = lambda pairs: sorted(((k, n) for k, n in _tally(pairs).items() if k), key=lambda kv: -kv[1])
    return {"killed_by_tank": count(tanks.display_name(r["killer_tank"]) for r in rows if r["me_died"]),
            "killed_by_player": count(r["killer"] for r in rows if r["me_died"]),
            "you_killed_tank": count(tanks.display_name(r["victim_tank"]) for r in rows if r["me_killed"]),
            "deaths": sum(bool(r["me_died"]) for r in rows), "kills": sum(bool(r["me_killed"]) for r in rows)}


def _tally(items):
    out = {}
    for item in items:
        out[item] = out.get(item, 0) + 1
    return out


def keystones(db, me, games):
    """Your main talent: record and numbers, and how each does against each enemy tank."""
    by_id = {g["match_id"]: g for g in games if g.get("main_talent")}
    enemies = {}
    for r in db.execute("SELECT DISTINCT p.match_id, e.tank FROM match_players p JOIN match_players e"
                        " ON e.match_id = p.match_id AND e.team != p.team WHERE p.steam_id = ? AND e.tank IS NOT NULL", (me,)):
        enemies.setdefault(r["match_id"], set()).add(r["tank"])
    groups = {}
    for g in by_id.values():
        key = g["main_talent"].removeprefix("Gameplay.TalentTree.")
        groups.setdefault((g["tank"], key), []).append(g)
    out = []
    for (tank, key), rows in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        part = key.rsplit(".", 1)[-1]
        versus = {}
        for g in rows:
            for e in enemies.get(g["match_id"], ()):
                versus.setdefault(e, []).append(g)
        out.append({"tank": tank, "tank_name": tanks.display_name(tank), "key": key, "name": analytics.label(part, tank, "talent"), **_rate(rows),
                    "blocked": analytics._mean(r["blocked"] for r in rows), "survived": sum(r["died_at"] is None for r in rows if r["detail"]),
                    "against": sorted(({"tank": tanks.display_name(e), **_rate(v)} for e, v in versus.items()), key=lambda x: -x["played"])})
    return out


def habits(db, me, games, limit=60):
    """Averages from each match's review: how you fight, not just how it ended."""
    rows = []
    for g in [g for g in games if g["detail"]][:limit]:
        found = analytics.match(db, me, g["match_id"], shared=True)
        s = found and found["review"]["me"]
        if s:
            rows.append({**s, "kills": g["kills"], "damage": g["damage"], "won": g["won"], "duration": found["duration_s"],
                         "fights": found["review"]["fights"], "first_kill_ours": _first_kill_ours(found),
                         "hit_range": _middle([h["range"] for h in found["review"]["hits"] if h["source"] == g["name"] and h.get("range")])})
    if not rows:
        return None
    died = [r for r in rows if r["died"]]
    alone = [r for r in died if r["ally_gap_at_death_m"] is not None and r["ally_gap_at_death_m"] > 120]
    fights = [f for r in rows for f in r["fights"]]
    first = [r for r in rows if r["first_kill_ours"] is not None and r["won"] is not None]
    by_tank = {}
    for r in rows:
        for tank, amount in r["taken_by"]:
            by_tank[tank] = by_tank.get(tank, 0) + amount
    total_taken = sum(by_tank.values()) or 1
    return {"matches": len(rows),
            "taken": analytics._mean(r["taken"] for r in rows), "alive_share": analytics._mean(r["alive"] / r["duration"] for r in rows if r["duration"]),
            "ally_gap_m": analytics._mean(r["ally_gap_m"] for r in rows), "travelled_m": analytics._mean(r["travelled_m"] for r in rows),
            "died": len(died), "died_alone": len(alone), "lasted_after_first_hit": analytics._mean(r["lasted_after_first_hit"] for r in died),
            "fights": len(fights), "fights_ahead": sum(f["killed"] > f["lost"] for f in fights), "fights_behind": sum(f["lost"] > f["killed"] for f in fights),
            "first_kill": {"ours": _rate([r for r in first if r["first_kill_ours"]]), "theirs": _rate([r for r in first if not r["first_kill_ours"]])},
            "taken_by": [(t, round(a / total_taken, 3)) for t, a in sorted(by_tank.items(), key=lambda kv: -kv[1])][:8],
            "hit_range_m": _middle([r["hit_range"] for r in rows if r["hit_range"]], 1),
            "hit_range_won_m": _middle([r["hit_range"] for r in rows if r["hit_range"] and r["won"] is True], 1),
            "hit_range_lost_m": _middle([r["hit_range"] for r in rows if r["hit_range"] and r["won"] is False], 1)}


def _middle(values, unit=100):
    """Median in metres: world units are 100 to a metre (pass unit=1 for metres)."""
    values = sorted(values)
    return round(values[len(values) // 2] / unit) if values else None


def _first_kill_ours(found):
    me = next((p for p in found["players"] if p["me"]), None)
    team = {p["name"]: p["team"] for p in found["players"]}
    first = next((d for d in found["deaths"] if team.get(d["victim"]) in (0, 1)), None)
    return None if not (me and first) else team[first["victim"]] != me["team"]


def findings(o):
    """Plain sentences for what stands out. Each says how many games it rests on."""
    out = []

    def gap(a, b):
        return a["rate"] is not None and b["rate"] is not None and a["games"] >= MIN and b["games"] >= MIN and abs(a["rate"] - b["rate"]) >= 0.15
    t = o["tilt"]
    if gap(t["after_loss"], t["after_win"]):
        worse = t["after_loss"]["rate"] < t["after_win"]["rate"]
        out.append(("tilt", f"After a loss you win {round(t['after_loss']['rate'] * 100)}% of the next games, against {round(t['after_win']['rate'] * 100)}% after a win"
                    f" ({t['after_loss']['games']} and {t['after_win']['games']} games)." + (" A short break after a loss may help." if worse else "")))
    if gap(t["later"], t["first_three"]):
        out.append(("sessions", f"Your first three games of a session win {round(t['first_three']['rate'] * 100)}%; later ones win {round(t['later']['rate'] * 100)}%."))
    s = o["squad"]
    if gap(s["squad"], s["solo"]):
        out.append(("squad", f"In a squad you win {round(s['squad']['rate'] * 100)}% ({s['squad']['games']} games); alone {round(s['solo']['rate'] * 100)}% ({s['solo']['games']} games)."))
    h = o["habits"]
    if h and h["died"] >= MIN and h["died_alone"] / h["died"] >= 0.4:
        out.append(("alone", f"{h['died_alone']} of your {h['died']} deaths came more than 120 m from any teammate. Staying closer gives them time to help."))
    if h and h["first_kill"]["ours"]["games"] >= 3 and h["first_kill"]["theirs"]["games"] >= 3:
        a, b = h["first_kill"]["ours"], h["first_kill"]["theirs"]
        if a["rate"] is not None and b["rate"] is not None:
            out.append(("first", f"When your team gets the first kill you win {round(a['rate'] * 100)}% ({a['games']} games); when the enemy does, {round(b['rate'] * 100)}% ({b['games']} games)."))
    if h and h["taken_by"]:
        tank, share = h["taken_by"][0]
        if tank != "Unseen" and share >= 0.2:
            out.append(("threat", f"{tank} is the likely source of {round(share * 100)}% of the damage you take, more than any other tank."))
    k = o["killers"]
    if k["killed_by_player"] and k["killed_by_player"][0][1] >= 3:
        name, n = k["killed_by_player"][0]
        out.append(("nemesis", f"{name} has killed you {n} times, more than anyone else."))
    for ks in o["keystones"]:
        for vs in ks["against"]:
            if vs["games"] >= MIN and vs["rate"] is not None and ks["rate"] is not None and vs["rate"] <= ks["rate"] - 0.2:
                out.append(("keystone", f"With {ks['name']} on {ks['tank_name']}, you win {round(vs['rate'] * 100)}% when the enemy has {vs['tank']}, "
                                        f"against {round(ks['rate'] * 100)}% overall ({vs['games']} games)."))
    return out


def everything(db, me):
    games = [g for g in analytics.all_games(db, me) if g["started_at"]]
    o = {"games": len(games), "streaks": streaks(games), "sessions": sessions(games)[:12], "tilt": tilt(games), "times": by_time(games),
         "periods": periods(games), "lengths": match_length(games), "squad": squad(db, me, games), "killers": killers(db, me),
         "keystones": keystones(db, me, games), "habits": habits(db, me, games)}
    o["findings"] = findings(o)
    return o
