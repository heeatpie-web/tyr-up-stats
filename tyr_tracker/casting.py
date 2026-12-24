"""How well an ability's energy was used: when it was ready, how often it could have been cast,
and the fights it sat out.

Energy, its cost and the cooldown a build really has are in the replay for every player; casts
are the drops in energy. Checked against the game's own cooldown tags (sent for everyone but the
recorder) and Helio's bubbles: every cast matched on the tanks in CLEAR. The others are left out.
Phantom, Kestrel, Ikarus, Terrapin, Fuse and Deadeye cool down from when the ability ends, not
from the cast. Atlas counts only with a capstone known not to be Second Sense, which halves cost and
cooldown while it is spotted (measured: those casts cost half).
"""
import bisect
import json
import math
from collections import defaultdict

from . import review, tanks
from .store import REAL_MATCH

CLEAR = frozenset({"Slow", "Ram", "Blink", "Healer", "Brawler", "Burn", "Bush", "CanOpener", "Ranger", "Recall", "Seeker", "Sentinel", "Wall"})
ATLAS, SECOND_SENSE = "Sonar", "Talent026"
STEP = 0.5       # seconds between looks
SLACK = 0.05     # energy is stored rounded
BEFORE = 8       # a cast this long before a fight was for that fight
SAT = 5          # seconds an ability must sit ready in a fight you never used it in to call it missed
NEAR = 2         # a shot or hit this close to a fight's ends belongs to it
# Helio's bubble only pushes, so what counts is who it moves. Neither its reach nor its size is published:
# over 395 of one player's bubbles 90% landed within 194 m. Its size was measured in
# the game's sandbox: a fifth of it within a second, all of it at 15 s, 35% more with its capstone. The same numbers draw
# it (bubbleRadius in web/viewmath.js). It touches a tank about 2 m before the tank's middle, which is what a replay gives.
REACH, CLOSE = 19_000, 3_000
SIZE, FULL_S, HULL = 1330, 15, 200   # cm, seconds, cm
MAGNIFICATION, BIGGER = "Talent027", 1.35
HELD, HELD_S, HURT, READY_S = 600, 6, 150, 3   # an enemy within 6 m of one spot for 6 s doing 150 damage, with 3 s of a ready bubble


def clear(tank, capstone):
    """Whether this tank's ability can be followed. `capstone` is the main talent's tag, or None if unknown."""
    if tank == ATLAS:
        return bool(capstone) and not capstone.endswith(SECOND_SENSE)
    return tank in CLEAR


def _spans(flags, start):
    """[[from, to]] of the True stretches in `flags`, one per STEP from `start`."""
    out, since = [], None
    for i, flag in enumerate([*flags, False]):
        at = round(start + i * STEP, 1)
        if flag and since is None:
            since = at
        elif not flag and since is not None:
            out.append([since, at])
            since = None
    return out


def of_player(match, name, tank, capstone=None):
    """One player's use of their ability from their first shot or hit to their death, or None when
    the replay can't tell. `could` is the most casts their recorded energy and cooldown allowed;
    energy lost to a full bar isn't in it, so it is on the low side."""
    tel = match.get("telemetry") or {}
    energy, build = (tel.get("energy") or {}).get(name), (tel.get("build") or {}).get(name) or {}
    cooldown = (build.get("AbilityCooldown") or [None])[0]
    player = next((p for p in match["players"] if p["name"] == name), None)
    if not clear(tank, capstone) or not player or not energy or not energy.get("cost") or not energy["pts"] or cooldown is None:
        return None
    health = player.get("health") or []
    acts = sorted([s["t"] for s in tel.get("shots") or () if s.get("by") == name] + [t for (_, a), (t, b) in zip(health, health[1:]) if b < a])
    end = min([d["t"] for d in match["deaths"] if d["victim"] == name], default=match["duration_s"])
    if not acts or end is None or end - acts[0] < STEP:
        return None
    start, cost, pts, casts = acts[0], energy["cost"], energy["pts"], energy["casts"]
    times, top = [p[0] for p in pts], energy.get("max") or float("inf")
    held = lambda t: pts[max(0, bisect.bisect_right(times, t) - 1)][1]
    looks = [start + i * STEP for i in range(int((end - start) / STEP))]
    ready = [held(t) >= cost - SLACK and not any(c <= t < c + cooldown for c in casts) for t in looks]
    # Play the energy that was earned again, casting as soon as it can be: that gives the most casts there were.
    earned = [(b[0], max(0, b[1] - a[1] + cost * sum(a[0] < c <= b[0] for c in casts))) for a, b in zip(pts, pts[1:]) if b[0] > start]
    bar, last, could, i = held(start), max([c for c in casts if c <= start], default=-1e9), 0, 0
    for t in looks:
        while i < len(earned) and earned[i][0] <= t:
            bar, i = min(top, bar + earned[i][1]), i + 1
        if bar >= cost - SLACK and t - last >= cooldown:
            bar, last, could = bar - cost, t, could + 1
    done = [c for c in casts if start < c <= end]
    could = max(could, len(done))
    fights = []
    for f in (match.get("review") or {}).get("fights") or ():
        a, b = max(f["start"], start), min(f["end"], end)
        if b <= a or not any(f["start"] - NEAR <= t <= b + NEAR for t in acts):
            continue
        sat = STEP * sum(r for t, r in zip(looks, ready) if a <= t < b)
        used = any(a - BEFORE <= c <= b for c in casts)
        fights.append({"start": f["start"], "end": f["end"], "square": f.get("square"), "ready_s": sat, "used": used, "missed": not used and sat >= SAT})
    return {"start": round(start, 1), "end": round(end, 1), "live_s": STEP * len(looks), "ready_s": STEP * sum(ready),
            "ready": _spans(ready, start), "cast_at": casts, "casts": len(done), "early": sum(c <= start for c in casts), "could": could,
            "spare": could - len(done), "cost": cost, "cooldown": cooldown, "left": held(end), "fights": fights}


def bubbles(match, name, use, capstone=None):
    """What a Helio's bubbles did: {cast, caught, chances}. `use` is its of_player. A chance is an enemy who
    held one spot and hurt your team while a bubble was ready and in reach. Whether it had cover isn't in a replay."""
    if not use:
        return None
    me = next(p for p in match["players"] if p["name"] == name)
    tracks, alive = review.Tracks([{**p, "track": p.get("track") or []} for p in match["players"]]), review._alive(match["deaths"])
    size = SIZE * (BIGGER if (capstone or "").endswith(MAGNIFICATION) else 1)
    # Who was where it would grow to when it was cast: later on the ones it pushed are outside it.
    grown = lambda b: size * (0.2 + 0.8 * (max(1, min(b["end"] - b["t"], FULL_S)) - 1) / (FULL_S - 1)) + HULL
    foes = [p for p in match["players"] if p["team"] != me["team"]]
    every = [b for b in (match.get("telemetry") or {}).get("abilities") or () if b["kind"] == "bubble" and b.get("x") is not None]
    mine = [b for b in every if b.get("player") == name]
    near = lambda foe, b, age: alive(foe, b["t"] + age) and (at := tracks.at(foe, b["t"] + age)) and math.dist(at, (b["x"], b["y"])) <= grown(b)
    caught = sum(any(near(p["name"], b, age) for p in foes for age in range(4)) for b in mine)
    chances = []
    for p in foes:
        track, i = p.get("track") or [], 0
        while i < len(track):
            j = i
            while j + 1 < len(track) and track[j + 1][0] - track[j][0] <= review.FRESH and math.dist(track[j + 1][1:3], track[i][1:3]) <= HELD:
                j += 1
            start, end, spot = track[i][0], track[j][0], track[i][1:3]
            i = j + 1
            if end - start < HELD_S:
                continue
            hurt = sum(h["amount"] for h in match["review"]["hits"] if h["source"] == p["name"] and h["team"] == me["team"] and start <= h["t"] <= end + 1)
            free = max(((max(start, a), min(end, b)) for a, b in use["ready"]), key=lambda s: s[1] - s[0], default=(0, 0))
            here = tracks.at(name, free[0])
            if hurt < HURT or free[1] - free[0] < READY_S or not here or math.dist(here, spot) > REACH:
                continue
            if any(b["t"] <= end and b["end"] >= start and math.dist((b["x"], b["y"]), spot) < CLOSE for b in every):
                continue
            chances.append({"start": start, "end": end, "at": round(free[0], 1), "player": p["name"], "tank": p.get("tank"), "damage": hurt,
                            "range_m": round(math.dist(here, spot) / 100), "x": spot[0], "y": spot[1]})
    return {"cast": len(mine), "caught": caught, "chances": sorted(chances, key=lambda c: c["start"])}


def total(rows):
    casts, could, live = (sum(r[k] for r in rows) for k in ("casts", "could", "live_s"))
    return {"games": len(rows), "casts": casts, "could": could, "share": round(casts / could, 3) if could else None,
            "ready_share": round(sum(r["ready_s"] for r in rows) / live, 3) if live else None}


def across(db, me, only=None):
    """{tanks: [{tank, name, you, others}], left_out: [names]}: each tank you drive, yours against everybody
    else in the same tank in your replays. `only` keeps some matches."""
    driven = {r[0] for r in db.execute(f"SELECT DISTINCT p.tank FROM match_players p JOIN matches m USING (match_id) WHERE p.steam_id = ? AND {REAL_MATCH}", (me,))}
    wanted, rows = driven & (CLEAR | {ATLAS}), defaultdict(list)
    if wanted:
        deaths, players = defaultdict(list), defaultdict(list)
        for d in db.execute("SELECT match_id, victim, t FROM deaths"):
            deaths[d["match_id"]].append({"victim": d["victim"], "t": d["t"]})
        marks = ",".join("?" * len(wanted))
        for p in db.execute(f"SELECT p.match_id, p.name, p.steam_id, p.tank, p.main_talent, t.health FROM match_players p JOIN timelines t USING (match_id, name) WHERE p.tank IN ({marks})", tuple(wanted)):
            players[p["match_id"]].append(p)
        for m in db.execute(f"SELECT m.match_id, m.duration_s, e.data FROM matches m JOIN match_extra e USING (match_id) WHERE {REAL_MATCH}"):
            here = players.get(m["match_id"])
            if not here or (only is not None and m["match_id"] not in only):
                continue
            found = {"duration_s": m["duration_s"], "deaths": deaths[m["match_id"]], "telemetry": json.loads(m["data"]).get("telemetry"),
                     "players": [{"name": p["name"], "health": json.loads(p["health"] or "[]")} for p in here]}
            for p in here:
                one = of_player(found, p["name"], p["tank"], p["main_talent"])
                if one:
                    rows[p["tank"], p["steam_id"] == me].append(one)
    listed = [{"tank": t, "name": tanks.display_name(t), "you": total(rows[t, True]), "others": total(rows[t, False]) if rows[t, False] else None}
              for t in wanted if rows.get((t, True))]
    return {"tanks": sorted(listed, key=lambda r: (-r["you"]["games"], r["name"])),
            "left_out": sorted(tanks.display_name(t) for t in driven - CLEAR - {ATLAS} if t) + (["Atlas with Second Sense"] if ATLAS in driven else [])}
