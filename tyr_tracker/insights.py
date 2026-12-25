"""Patterns across your matches: form, streaks, sessions, times, opponents, talents,
and habits from each match's review. Every figure carries its sample size, and
nothing is called a pattern below MIN games."""
import bisect
import json
import statistics
import threading
from datetime import datetime, timedelta

from . import analytics, review, tanks
from .store import SIZE

MIN = 5             # fewest games behind any finding
SESSION_GAP = 45    # minutes between games that start a new session
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _when(g):
    return datetime.fromisoformat(g["started_at"])


def _rate(rows):
    return {**analytics.ranged([r["won"] for r in rows]), "played": len(rows),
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


# --- Across matches: every tank in your replays, from store.match_samples ---------------
# Each of your replays records all 16 players, so the other 15 show how winners and losers
# of each tank play. Only matches with a known winner (match_winner) split them; a match
# always has as many winners as losers, so the comparison is balanced even though your own
# results are not all known. Routes and tags are complete only for the recorder's team
# (enemies are sent while seen), so position, spotting and ability figures use that side.
# Running damage totals and deaths are sent for everyone.

CROSS_MIN = 6       # player-games on each side before a comparison shows at all
CROSS_SOLID = 15    # below this on either side the page marks it as thin
NEAR_M, CLOSE_M = 120, 60   # metres to the nearest teammate: within reach, close
PHASES = (("early", "Opening 1:30", 0, 90), ("mid", "1:30 to 3:00", 90, 180), ("late", "After 3:00", 180, None))
REACT_S = 6         # an ability used this soon after taking damage counts as a reaction
_cross_cache = {}
_cross_lock = threading.Lock()

METRICS = {  # key: (label, unit, which way winners lean is "better" for advice, scope)
    "near_share": ("Time within 120 m of a teammate", "share", "higher", "team"),
    "ally_m": ("Middle distance to the nearest teammate", "m", "lower", "team"),
    "spotted_share": ("Time spotted by the enemy", "share", "lower", "team"),
    "first_damage_s": ("First damage dealt", "clock", None, "all"),
    "dpm_early": ("Damage a minute, opening 1:30", "num", "higher", "all"),
    "dpm_mid": ("Damage a minute, 1:30 to 3:00", "num", "higher", "all"),
    "dpm_late": ("Damage a minute, after 3:00", "num", "higher", "all"),
    "taken_pm": ("Damage taken a minute", "num", "lower", "all"),
    "died_early": ("Destroyed in the opening 1:30", "share", "lower", "all"),
    "react_share": ("Abilities used within 6 s of taking damage", "share", None, "team"),
    # Spotting. Assist and enemies spotted come from the running totals the game sends for every
    # player; enemies spotted and first spot are estimates (matched on time, see spotting.py).
    "assist_pm": ("Spotting assist a minute", "num", "higher", "all"),
    "spots_pm": ("Enemies spotted a minute (estimated)", "num", "higher", "all"),
    "first_spot_s": ("First enemy spotted (estimated)", "clock", "lower", "all"),
    "assisted_dmg_pm": ("Ally damage on your spotted targets a minute (estimated)", "num", "higher", "all"),
    # From the replay's own state tags, energy and gameplay cues. Whether the tank shows is not
    # random, so these are the recorder's team only (every state is known there).
    "bush_share": ("Time in a bush", "share", None, "team"),
    "still_share": ("Time standing still", "share", None, "team"),
    "reload_share": ("Time with the gun reloading", "share", None, "team"),
    "energy_mid": ("Ability energy held, middle of the match", "pct", None, "team"),
    "crits_pm": ("Modules knocked out a minute (crit cues)", "rate", "lower", "team"),
}
SPOTTING = ("spotted_share", "assist_pm", "spots_pm", "first_spot_s", "assisted_dmg_pm")
STATES = ("bush_share", "still_share", "reload_share", "energy_mid", "crits_pm")
# replay_state.STATE_TAGS and RELOAD_BIT, as bits of the samples' state column
BUSH, STILL, RELOADING = 1, 2, 64


def _spread(values):
    """Median and middle half (25th to 75th percentile) of a list, with n."""
    v = sorted(x for x in values if x is not None)
    if not v:
        return {"n": 0, "mid": None, "low": None, "high": None}
    at = lambda q: v[min(len(v) - 1, int(q * (len(v) - 1) + 0.5))]
    return {"n": len(v), "mid": at(0.5), "low": at(0.25), "high": at(0.75)}


def _share(flags):
    flags = [f for f in flags if f is not None]
    return {"n": len(flags), "mid": sum(flags) / len(flags) if flags else None, "low": None, "high": None}


def _pooled(pairs):
    """(hits, tries) per game -> the share over every try; n counts games."""
    pairs = [p for p in pairs if p]
    tries = sum(t for _, t in pairs)
    return {"n": len(pairs), "mid": sum(h for h, _ in pairs) / tries if tries else None, "low": None, "high": None, "tries": tries}


def _window(rows, a, b):
    """Change in a running total per minute between a and b seconds into the match, and
    the seconds that rests on. rows: [(rel t, value)], value None when unknown."""
    inside = [r for r in rows if r[0] >= a and (b is None or r[0] < b) and r[1] is not None]
    if len(inside) < 2:
        return None, 0
    before = [r for r in rows if r[0] < a and r[1] is not None]
    start = before[-1] if before else inside[0]
    span = inside[-1][0] - start[0]
    return (60 * (inside[-1][1] - start[1]) / span if span > 0 else None), span


def player_metrics(rows, phase_start=None, died_at=None, full_side=True, casts=None):
    """One player's figures for one match from their samples:
    rows [(t, x, y, hp, dealt, taken, spotted, fired, ability, ally, energy, state)] in time order.
    Position, spotting and ability figures only when full_side (the recorder's team).
    casts: when they used their ability (energy drops). Without it, the samples' own column: when its cooldown began."""
    if not rows:
        return None
    ps = phase_start or 0
    rel = lambda t: t - ps
    out = {"seconds": rows[-1][0] - rows[0][0]}
    allies = [r[9] for r in rows if r[9] is not None] if full_side else []
    out["near_share"] = sum(a <= NEAR_M for a in allies) / len(allies) if len(allies) >= 15 else None
    out["ally_m"] = _spread(allies)["mid"] if len(allies) >= 15 else None
    spots = [r[6] for r in rows if r[6] is not None] if full_side else []
    out["spotted_share"] = sum(spots) / len(spots) if len(spots) >= 15 else None
    hit = next((r for r in rows if r[4]), None)
    out["first_damage_s"] = round(rel(hit[0])) if hit else None
    dealt = [(rel(r[0]), r[4]) for r in rows]
    for key, _, a, b in PHASES:
        value, span = _window(dealt, a, b)
        out[f"dpm_{key}"] = round(value) if value is not None and span >= 30 else None
    taken, span = _window([(rel(r[0]), r[5]) for r in rows], 0, None)
    out["taken_pm"] = round(taken) if taken is not None and span >= 30 else None
    seen_to = rel(rows[-1][0])
    out["died_early"] = (True if died_at is not None and rel(died_at) < 90 else False if seen_to >= 90 or died_at is not None else None)
    # Exposure: seconds isolated / close / between, and the state the tank died in.
    steps = [b[0] - a[0] for a, b in zip(rows, rows[1:]) if b[0] > a[0]]
    step = max(1.0, statistics.median(steps)) if steps else 2.0
    out["exposure"] = {"isolated": 0, "close": 0, "between": 0}
    for a in allies:
        out["exposure"]["isolated" if a > NEAR_M else "close" if a <= CLOSE_M else "between"] += step
    last = next((r for r in reversed(rows) if r[9] is not None), None) if full_side else None
    out["died_state"] = (None if died_at is None or last is None or died_at - last[0] > 2 * step
                         else "isolated" if last[9] > NEAR_M else "close" if last[9] <= CLOSE_M else "between")
    # State and energy: shares of the rows that have the value, shown from 15 rows (30 s) up.
    held = [r[11] for r in rows if len(r) > 11 and r[11] is not None] if full_side else []
    for key, bit in (("bush_share", BUSH), ("still_share", STILL), ("reload_share", RELOADING)):
        out[key] = sum(bool(s & bit) for s in held) / len(held) if len(held) >= 15 else None
    charge = [r[10] for r in rows if len(r) > 10 and r[10] is not None] if full_side else []
    out["energy_mid"] = _spread(charge)["mid"] if len(charge) >= 15 else None
    if not full_side:
        uses = []
    elif casts is None:
        uses = [i for i, r in enumerate(rows) if r[8]]
    else:   # the first row at or after each cast
        times = [r[0] for r in rows]
        uses = sorted({i for i in (bisect.bisect_left(times, c) for c in casts) if i < len(rows)})
    lookback = int(REACT_S // step)
    reacted = [any((rows[j][5] or 0) > (rows[j - 1][5] or 0) for j in range(max(1, i - lookback), i + 1)) for i in uses]
    out["react_share"] = (sum(reacted), len(reacted)) if reacted else None  # pooled across games
    return out


def spotting_metrics(players, phase_start, name, assist, seconds):
    """Spotting figures for one player-game. assist is the scoreboard number (None when the
    replay had no scoreboard); the rest need the replay's spotting section."""
    out = {"assist_pm": None, "spots_pm": None, "first_spot_s": None, "assisted_dmg_pm": None}
    if not seconds or seconds < 60:
        return out
    if assist is not None:
        out["assist_pm"] = round(60 * assist / seconds)
    mine = players.get(name)
    if mine:
        out["spots_pm"] = round(60 * (mine.get("spots") or 0) / seconds, 2)
        out["assisted_dmg_pm"] = round(60 * (mine.get("assisted_damage") or 0) / seconds)
        if mine.get("first_spot_t") is not None:
            out["first_spot_s"] = round(mine["first_spot_t"] - phase_start)
    return out


def crit_metrics(crits, name, seconds):
    """Modules knocked out a minute, from the gameplay cues the game sends when one breaks
    (crits: {name: {module: count}}). None for a short stay or a match with no cues at all."""
    if not crits or not seconds or seconds < 60:
        return {"crits_pm": None}
    return {"crits_pm": round(60 * sum((crits.get(name) or {}).values()) / seconds, 2)}


def _version(db):
    db_file = db.execute("PRAGMA database_list").fetchone()["file"]
    winners = tuple((r[0], r[1]) for r in db.execute("SELECT match_id, winner FROM match_winner ORDER BY match_id"))
    extra = tuple(db.execute(f"SELECT COUNT(*), COALESCE(SUM({SIZE}(data)), 0) FROM match_extra").fetchone())
    return (db_file or id(db),) + tuple(
        db.execute("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM sample_keys").fetchone()) + extra + (winners,)


def cross_rows(db):
    """Every player-game with samples: [{match_id, name, team, tank, steam_id, map, won,
    full_side, full_length, metrics}]. won is None when the match winner isn't known.
    Cached until the samples or results change."""
    version = _version(db)
    with _cross_lock:
        if _cross_cache.get("version") == version:
            return _cross_cache["rows"]
    died = {(r["match_id"], r["victim"]): r["t"] for r in db.execute(
        "SELECT match_id, victim, MIN(t) AS t FROM deaths GROUP BY match_id, victim")}
    samples = {}
    for r in db.execute("SELECT key, t, x, y, hp, dealt, taken, spotted, fired, ability, ally, energy, state FROM match_samples ORDER BY key, t"):
        samples.setdefault(r[0], []).append(tuple(r)[1:])
    spotting = {}
    for r in db.execute("SELECT match_id, json_extract(data, '$.telemetry.spotting.players') AS sp,"
                        " json_extract(data, '$.phase_start') AS ps FROM match_extra"):
        if r["sp"]:
            spotting[r["match_id"]] = (json.loads(r["sp"]), r["ps"] or 0)
    crits, casts = {}, {}   # read together: SQLite then parses each match's data once
    for r in db.execute(
            "SELECT match_id, c, (SELECT json_group_object(key, json_extract(value, '$.casts')) FROM json_each(energy)) AS e FROM (SELECT match_id,"
            " json_extract(data, '$.telemetry.cue_log.crits') AS c, json_extract(data, '$.telemetry.energy') AS energy FROM match_extra)"):
        if r["c"]:
            crits[r["match_id"]] = json.loads(r["c"])
        for name, times in json.loads(r["e"] or "{}").items():
            if times is not None:
                casts[r["match_id"], name] = json.loads(times) if isinstance(times, str) else times
    out = []
    for r in db.execute(
            "SELECT k.id, k.match_id, k.name, p.team, p.tank, p.steam_id, p.assist, m.map, m.status, w.winner,"
            " json_extract(e.data, '$.phase_start') AS ps, json_extract(e.data, '$.recorder') AS recorder,"
            " (SELECT q.team FROM match_players q WHERE q.match_id = k.match_id AND q.name = json_extract(e.data, '$.recorder')) AS rec_team"
            " FROM sample_keys k JOIN matches m USING (match_id) JOIN match_players p ON p.match_id = k.match_id AND p.name = k.name"
            " LEFT JOIN match_winner w ON w.match_id = k.match_id LEFT JOIN match_extra e ON e.match_id = k.match_id"
            f" WHERE {analytics.REAL_MATCH}"):
        full_side = r["rec_team"] is not None and r["team"] == r["rec_team"]
        metrics = player_metrics(samples.get(r["id"], []), r["ps"], died.get((r["match_id"], r["name"])), full_side,
                                 casts.get((r["match_id"], r["name"])))
        if not metrics:
            continue
        metrics.update(spotting_metrics(*spotting.get(r["match_id"], ({}, 0)), r["name"], r["assist"], metrics["seconds"]))
        metrics.update(crit_metrics(crits.get(r["match_id"]), r["name"], metrics["seconds"]))
        won = None if r["winner"] is None or r["team"] is None else r["winner"] == r["team"]
        out.append({"match_id": r["match_id"], "name": r["name"], "team": r["team"], "tank": r["tank"], "steam_id": r["steam_id"],
                    "map": r["map"], "won": won, "full_side": full_side, "full_length": r["status"] == "complete",
                    "recorder": r["name"] == r["recorder"], "metrics": metrics})
    with _cross_lock:
        _cross_cache.update(version=version, rows=out)
    return out


def _compare(rows, key, mine=()):
    kind = METRICS[key][1]
    pick = _share if key == "died_early" else _pooled if key == "react_share" else _spread
    winners = pick([r["metrics"].get(key) for r in rows if r["won"] is True])
    losers = pick([r["metrics"].get(key) for r in rows if r["won"] is False])
    you = pick([r["metrics"].get(key) for r in mine])
    label, unit, better, scope = METRICS[key]
    shown = winners["n"] >= CROSS_MIN and losers["n"] >= CROSS_MIN
    return {"key": key, "label": label, "group": "spotting" if key in SPOTTING else "states" if key in STATES else None, "unit": unit if kind != "share" else "share", "better": better, "players": scope,
            "winners": winners, "losers": losers, "you": you, "shown": shown,
            "thin": shown and min(winners["n"], losers["n"]) < CROSS_SOLID}


def _others(rows, me):
    return [r for r in rows if not (me and r["steam_id"] == me)]


def isolation(rows):
    """How often tanks were destroyed per minute spent isolated, between, or close to a
    teammate (recorder's team only, where every position is known)."""
    out = {}
    for state in ("close", "between", "isolated"):
        seconds = sum(r["metrics"]["exposure"][state] for r in rows if r["full_side"])
        deaths = sum(r["metrics"]["died_state"] == state for r in rows if r["full_side"])
        out[state] = {"minutes": round(seconds / 60, 1), "deaths": deaths,
                      "per_10_min": round(10 * deaths * 60 / seconds, 2) if seconds else None}
    return out


def cross_match(db, me):
    """Winners against losers of the same tank across your replays, and you against the
    winners of your tanks. Every figure carries n; comparisons under CROSS_MIN per side
    are marked not shown."""
    rows = cross_rows(db)
    others, mine = _others(rows, me), [r for r in rows if me and r["steam_id"] == me]
    decided = [r for r in others if r["won"] is not None]
    overall = [_compare(decided if METRICS[k][3] == "all" else [r for r in decided if r["full_side"]], k,
                        mine if METRICS[k][3] == "all" else [r for r in mine if r["full_side"]]) for k in METRICS]
    tanks_played = {}
    for r in mine:
        tanks_played.setdefault(r["tank"], []).append(r)
    by_tank = [{"tank": tank, "tank_name": tanks.display_name(tank), "games": len(own),
                "reference": sum(r["tank"] == tank for r in decided), "metrics": tank_compare(db, me, tank)}
               for tank, own in sorted(tanks_played.items(), key=lambda kv: -len(kv[1])) if tank]
    return {"player_games": len(others), "decided": len(decided), "matches": len({r["match_id"] for r in rows}),
            "decided_matches": len({r["match_id"] for r in decided}), "your_games": len(mine),
            "min": CROSS_MIN, "solid": CROSS_SOLID, "overall": overall, "by_tank": by_tank,
            "isolation": isolation(others), "your_isolation": isolation(mine), "early_leaves": early_leaves(db, me)}


def _tank_class(tank):
    from .gamedata import catalog
    return (catalog()["tanks"].get(tank) or {}).get("class")


def tank_compare(db, me, tank, map_name=None):
    """Each figure for one tank, compared within the narrowest group that has CROSS_MIN
    player-games on each side: this tank on map_name, this tank on every map, then every
    tank of its class. Your own figures are always from this tank (on that map for the
    first group). Only shown comparisons, each with its scope."""
    rows = cross_rows(db)
    decided = [r for r in _others(rows, me) if r["won"] is not None]
    mine = [r for r in rows if me and r["steam_id"] == me and r["tank"] == tank]
    kind, name = _tank_class(tank), tanks.display_name(tank) or tank
    scopes = ([(f"{name} on {map_name}", lambda r: r["tank"] == tank and r["map"] == map_name, True)] if map_name else []) + [
        (name, lambda r: r["tank"] == tank, False)] + ([(f"{kind.lower()} tanks", lambda r: _tank_class(r["tank"]) == kind, False)] if kind else [])
    out = []
    for key in METRICS:
        team = METRICS[key][3] == "team"
        for scope, fits, on_map in scopes:
            pool = [r for r in decided if fits(r) and (r["full_side"] or not team)]
            own = [r for r in mine if (not on_map or r["map"] == map_name) and (r["full_side"] or not team)]
            found = _compare(pool, key, own)
            if found["shown"]:
                out.append({**found, "scope": scope, "map": map_name if on_map else None})
                break
    return out


def early_leaves(db, me):
    """Your replays that stopped before the scoreboard, and how many of those have no
    result at all (no winner in the replay, the Battles page or the log)."""
    if not me:
        return {"replays": 0, "stopped": 0, "no_result": 0}
    row = db.execute(
        "SELECT COUNT(*) AS replays, SUM(m.status = 'no_scoreboard') AS stopped,"
        " SUM(m.status = 'no_scoreboard' AND w.winner IS NULL) AS no_result"
        " FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        f" LEFT JOIN match_winner w ON w.match_id = m.match_id WHERE {analytics.REAL_MATCH}", (me,)).fetchone()
    return {"replays": row["replays"] or 0, "stopped": row["stopped"] or 0, "no_result": row["no_result"] or 0}
