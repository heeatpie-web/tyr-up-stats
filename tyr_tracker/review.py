"""A detailed look at one match, worked out from its replay.

What a replay gives, and so what is exact here: where every tank the recording player
could see was, once a second; every change to each tank's health; and every kill with
its killer. Who hit whom is never sent as such, but every player's running damage total is,
and damage.py matches those to the health losses; `proof` on a hit says how sure that is.
Replays without the totals fall back to the nearest enemy in range, a guess.
"""
import bisect
import math

from . import damage

FRESH = 3          # seconds a position stays usable after it was recorded
REACH = 25_000     # world units (about 250 m): farther than this, an enemy isn't a likely source
CONTACT = 15_000   # tanks of both teams this close count as being in contact
STEP = 2           # seconds between contact checks
GAP = 10           # seconds without contact that end one fight
AREA = 30_000      # contact farther than this (about 300 m) from a fight is another fight


def distance(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


class Tracks:
    """Where each tank was at a given moment, if the replay knows."""

    def __init__(self, players):
        self.times = {p["name"]: [q[0] for q in p["track"]] for p in players}
        self.points = {p["name"]: p["track"] for p in players}

    def at(self, name, t):
        times = self.times.get(name) or []
        i = bisect.bisect_right(times, t) - 1
        if i < 0:
            nxt = self.points[name][0] if times else None
            return (nxt[1], nxt[2]) if nxt and nxt[0] - t <= FRESH else None
        q = self.points[name][i]
        return (q[1], q[2]) if t - q[0] <= FRESH else None


def _alive(deaths):
    died = {}
    for d in deaths:
        died.setdefault(d["victim"], d["t"])
    return lambda name, t: t < died.get(name, math.inf)


def hits(players, deaths, tracks):
    """Every loss of health, where it happened, and the likely source."""
    team = {p["name"]: p["team"] for p in players}
    tank = {p["name"]: p["tank"] for p in players}
    alive = _alive(deaths)
    out = []
    for p in players:
        for (t0, before), (t, after) in zip(p["health"], p["health"][1:]):
            if after >= before:
                continue
            where = tracks.at(p["name"], t)
            source, gap, there_at = None, None, None
            if where:
                for q in players:
                    if q["team"] == p["team"] or not alive(q["name"], t - 1):
                        continue
                    there = tracks.at(q["name"], t)
                    if there and (d := distance(where, there)) <= REACH and (gap is None or d < gap):
                        source, gap, there_at = q["name"], d, there
            out.append({"t": t, "victim": p["name"], "team": team[p["name"]], "amount": before - after,
                        "x": where[0] if where else None, "y": where[1] if where else None,
                        "source": source, "source_tank": tank.get(source), "range": round(gap) if gap else None,
                        "from": [round(there_at[0]), round(there_at[1])] if there_at else None})
    # A kill names its killer exactly; give the killing blow to them.
    for d in deaths:
        near = sorted((h for h in out if h["victim"] == d["victim"] and abs(h["t"] - d["t"]) <= 1.5),
                      key=lambda h: h["t"])
        for h in near[-1:]:  # only the last hit before the death is the killing blow
            if d["killer"] in team:
                h["source"], h["source_tank"], h["exact"] = d["killer"], tank.get(d["killer"]), True
                there = tracks.at(d["killer"], h["t"])
                h["from"] = [round(there[0]), round(there[1])] if there else None
    return sorted(out, key=lambda h: h["t"])


def contacts(players, deaths, tracks, end):
    """[(t, x, y)]: midpoints between opposing tanks that were close, every STEP seconds."""
    alive = _alive(deaths)
    out = []
    for step in range(0, int(end) + 1, STEP):
        here = [(p["team"], where) for p in players if alive(p["name"], step) and (where := tracks.at(p["name"], step))]
        for i, (ta, a) in enumerate(here):
            for tb, b in here[i + 1:]:
                if ta != tb and distance(a, b) <= CONTACT:
                    out.append((step, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2))
    return out


def fights(touches, hit_list, deaths, team_of, my_team):
    """Group contact into fights by time and place: when, where, and what each side lost.
    Several fights can happen at once in different parts of the map."""
    open_, done = [], []
    for c in touches:
        for g in [g for g in open_ if c[0] - g["points"][-1][0] > GAP]:
            open_.remove(g)
            done.append(g)
        near = min(open_, key=lambda g: distance(c[1:], g["centre"]), default=None)
        if near is None or distance(c[1:], near["centre"]) > AREA:
            near = {"points": [], "centre": c[1:]}
            open_.append(near)
        near["points"].append(c)
        n = len(near["points"])
        near["centre"] = ((near["centre"][0] * (n - 1) + c[1]) / n, (near["centre"][1] * (n - 1) + c[2]) / n)
    done += open_
    out = []
    windows = []
    for g in sorted(done, key=lambda g: g["points"][0][0]):
        pts = g["points"]
        start, end = pts[0][0], pts[-1][0] + STEP
        if end - start < 4:
            continue
        cx, cy = g["centre"]
        windows.append((pts, start, end, cx, cy, {0: 0, 1: 0}, {0: 0, 1: 0}))

    def assign(t, x, y):
        if x is None:
            # Positionless event: assign only when a single fight window covers it, never double-count.
            hits_w = [i for i, (_, s, e, _, _, _, _) in enumerate(windows) if s - 2 <= t <= e + 2]
            return hits_w if len(hits_w) == 1 else []
        return [i for i, (_, s, e, cx, cy, _, _) in enumerate(windows)
                if s - 2 <= t <= e + 2 and distance((x, y), (cx, cy)) <= AREA]

    for d in deaths:
        if team_of.get(d["victim"]) in (0, 1):
            for i in assign(d["t"], d.get("x"), d.get("y")):
                windows[i][5][team_of[d["victim"]]] += 1
    for h in hit_list:
        if h["team"] in (0, 1):
            for i in assign(h["t"], h["x"], h["y"]):
                windows[i][6][h["team"]] += h["amount"]

    mine, theirs = (my_team, 1 - my_team) if my_team in (0, 1) else (0, 1)
    for pts, start, end, _, _, lost, taken in windows:
        out.append({"start": start, "end": end, "x": sum(c[1] for c in pts) / len(pts), "y": sum(c[2] for c in pts) / len(pts),
                    "lost": lost[mine], "killed": lost[theirs], "taken": taken[mine], "dealt": taken[theirs]})
    return out


def summary(me, players, hit_list, deaths, tracks, end):
    """Numbers about your own match."""
    if not me:
        return None
    death = next((d for d in deaths if d["victim"] == me["name"]), None)
    alive_until = death["t"] if death else end
    taken = [h for h in hit_list if h["victim"] == me["name"]]
    by_tank = {}
    for h in taken:
        key = h["source_tank"] or "Unseen"
        by_tank[key] = by_tank.get(key, 0) + h["amount"]
    dealt = [h for h in hit_list if h["source"] == me["name"]]
    travelled = sum(distance(a[1:], b[1:]) for a, b in zip(me["track"], me["track"][1:]) if b[0] - a[0] <= FRESH)
    allies = [p for p in players if p["team"] == me["team"] and p["name"] != me["name"]]
    alive = _alive(deaths)
    gaps = []
    for step in range(0, int(alive_until), 5):
        mine = tracks.at(me["name"], step)
        near = [distance(mine, w) for p in allies if alive(p["name"], step) and (w := tracks.at(p["name"], step))] if mine else []
        if near:
            gaps.append(min(near))
    at_death = None
    if death and (where := tracks.at(me["name"], death["t"] - 0.5)):
        near = [distance(where, w) for p in allies if alive(p["name"], death["t"] - 0.5) and (w := tracks.at(p["name"], death["t"] - 0.5))]
        at_death = round(min(near)) if near else None
    first_hit = taken[0]["t"] if taken else None
    return {"alive": round(alive_until, 1), "died": death is not None, "killer": death["killer"] if death else None,
            "killer_tank": next((p["tank"] for p in players if death and p["name"] == death["killer"]), None),
            "taken": sum(h["amount"] for h in taken), "taken_by": sorted(by_tank.items(), key=lambda kv: -kv[1]),
            "likely_dealt": sum(h["amount"] for h in dealt),
            "kills": [d["victim"] for d in deaths if d["killer"] == me["name"]],
            "travelled_m": round(travelled / 100), "ally_gap_m": round(sum(gaps) / len(gaps) / 100) if gaps else None,
            "ally_gap_at_death_m": round(at_death / 100) if at_death is not None else None,
            "first_hit": first_hit, "lasted_after_first_hit": round(alive_until - first_hit, 1) if first_hit is not None else None}


def lessons(me_summary, fight_list, deaths, team_of, my_team, duration):
    """Plain observations about this match. Only what the numbers show."""
    if not me_summary:
        return []
    out = []
    s = me_summary
    if s["died"] and s["ally_gap_at_death_m"] is not None and s["ally_gap_at_death_m"] > 120:
        out.append(f"You died {s['ally_gap_at_death_m']} m from the nearest teammate. Tanks that die alone usually die before help can arrive.")
    if s["died"] and s["alive"] < duration * 0.4:
        out.append(f"You went down at {int(s['alive'] // 60)}:{int(s['alive'] % 60):02}, before 40% of the match had passed.")
    if s["lasted_after_first_hit"] is not None and s["died"] and s["lasted_after_first_hit"] < 25:
        out.append(f"You lasted {round(s['lasted_after_first_hit'])} s after the first hit. Backing off at the first hit may keep you in the fight longer.")
    if s["ally_gap_m"] is not None and s["ally_gap_m"] > 150:
        out.append(f"On average your nearest teammate was {s['ally_gap_m']} m away. Your team fought apart from you for much of the match.")
    if s["taken_by"] and s["taken_by"][0][0] != "Unseen" and s["taken"]:
        tank, amount = s["taken_by"][0]
        out.append(f"Most of your damage likely came from {tank} ({round(amount / s['taken'] * 100)}%).")
    lost_first = [f for f in fight_list if f["lost"] > f["killed"]]
    if fight_list:
        out.append(f"{len(fight_list)} fights: your team came out ahead in {sum(f['killed'] > f['lost'] for f in fight_list)} "
                   f"and behind in {len(lost_first)}.")
    first_blood = next((d for d in deaths if team_of.get(d["victim"]) in (0, 1)), None)
    if first_blood and my_team in (0, 1):
        out.append("Your team " + ("lost" if team_of[first_blood["victim"]] == my_team else "got") + f" the first kill, at {int(first_blood['t'] // 60)}:{int(first_blood['t'] % 60):02}.")
    return out


def review(match, me_name):
    """Everything the match page shows beyond the raw replay."""
    players, deaths, end = match["players"], match["deaths"], match["duration_s"] or 0
    tracks = Tracks(players)
    team_of = {p["name"]: p["team"] for p in players}
    me = next((p for p in players if p["name"] == me_name), None)
    my_team = me["team"] if me else None
    hit_list = hits(players, deaths, tracks)
    unplaced = damage.attribute(hit_list, players, tracks, match.get("telemetry"))
    damage.mark_rams(hit_list, tracks, match.get("telemetry"))
    damage.mark_missiles(hit_list, players, tracks, match.get("telemetry"))
    touches = contacts(players, deaths, tracks, end)
    fight_list = fights(touches, hit_list, deaths, team_of, my_team)
    mine = summary(me, players, hit_list, deaths, tracks, end)
    pools = {0: [], 1: []}
    for h in hit_list:
        if h["team"] in pools:
            pools[h["team"]].append((h["t"], h["amount"]))
    damage_over_time = {}
    for team, rows in pools.items():
        total, line = 0, []
        for t, amount in rows:
            total += amount
            line.append([t, total])
        damage_over_time[team] = line
    return {"hits": hit_list, "contacts": touches, "fights": fight_list, "me": mine, "unplaced_damage": unplaced,
            "lessons": lessons(mine, fight_list, deaths, team_of, my_team, end), "damage_over_time": damage_over_time}
