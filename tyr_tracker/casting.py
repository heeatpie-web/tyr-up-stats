"""How well an ability's energy was used: when it was ready, how often it could have been cast,
and the fights it sat out.

Energy, its cost and the cooldown a build really has are in the replay for every player; casts
are the drops in energy. Checked against the game's own cooldown tags (sent for everyone but the
recorder) and Helio's bubbles: every cast matched on the tanks in CLEAR. The others are left out.
Phantom, Kestrel, Ikarus, Terrapin, Fuse and Deadeye cool down from when the ability ends, not
from the cast, and Atlas sometimes casts again before its cooldown is over.
"""
import bisect
import json
from collections import defaultdict

from . import tanks
from .store import REAL_MATCH

CLEAR = frozenset({"Slow", "Ram", "Blink", "Healer", "Brawler", "Burn", "Bush", "CanOpener", "Ranger", "Recall", "Seeker", "Sentinel", "Wall"})
STEP = 0.5       # seconds between looks
SLACK = 0.05     # energy is stored rounded
BEFORE = 8       # a cast this long before a fight was for that fight
SAT = 5          # seconds an ability must sit ready in a fight you never used it in to call it missed
NEAR = 2         # a shot or hit this close to a fight's ends belongs to it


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


def of_player(match, name, tank):
    """One player's use of their ability from their first shot or hit to their death, or None when
    the replay can't tell. `could` is the most casts their recorded energy and cooldown allowed;
    energy lost to a full bar isn't in it, so it is on the low side."""
    tel = match.get("telemetry") or {}
    energy, build = (tel.get("energy") or {}).get(name), (tel.get("build") or {}).get(name) or {}
    cooldown = (build.get("AbilityCooldown") or [None])[0]
    player = next((p for p in match["players"] if p["name"] == name), None)
    if tank not in CLEAR or not player or not energy or not energy.get("cost") or not energy["pts"] or cooldown is None:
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


def total(rows):
    casts, could, live = (sum(r[k] for r in rows) for k in ("casts", "could", "live_s"))
    return {"games": len(rows), "casts": casts, "could": could, "share": round(casts / could, 3) if could else None,
            "ready_share": round(sum(r["ready_s"] for r in rows) / live, 3) if live else None}


def across(db, me, only=None):
    """{tanks: [{tank, name, you, others}], left_out: [names]}: each tank you drive, yours against everybody
    else in the same tank in your replays. `only` keeps some matches."""
    driven = {r[0] for r in db.execute(f"SELECT DISTINCT p.tank FROM match_players p JOIN matches m USING (match_id) WHERE p.steam_id = ? AND {REAL_MATCH}", (me,))}
    wanted, rows = driven & CLEAR, defaultdict(list)
    if wanted:
        deaths, players = defaultdict(list), defaultdict(list)
        for d in db.execute("SELECT match_id, victim, t FROM deaths"):
            deaths[d["match_id"]].append({"victim": d["victim"], "t": d["t"]})
        marks = ",".join("?" * len(wanted))
        for p in db.execute(f"SELECT p.match_id, p.name, p.steam_id, p.tank, t.health FROM match_players p JOIN timelines t USING (match_id, name) WHERE p.tank IN ({marks})", tuple(wanted)):
            players[p["match_id"]].append(p)
        for m in db.execute(f"SELECT m.match_id, m.duration_s, e.data FROM matches m JOIN match_extra e USING (match_id) WHERE {REAL_MATCH}"):
            here = players.get(m["match_id"])
            if not here or (only is not None and m["match_id"] not in only):
                continue
            found = {"duration_s": m["duration_s"], "deaths": deaths[m["match_id"]], "telemetry": json.loads(m["data"]).get("telemetry"),
                     "players": [{"name": p["name"], "health": json.loads(p["health"] or "[]")} for p in here]}
            for p in here:
                one = of_player(found, p["name"], p["tank"])
                if one:
                    rows[p["tank"], p["steam_id"] == me].append(one)
    listed = [{"tank": t, "name": tanks.display_name(t), "you": total(rows[t, True]), "others": total(rows[t, False]) if rows[t, False] else None}
              for t in wanted if rows.get((t, True))]
    return {"tanks": sorted(listed, key=lambda r: (-r["you"]["games"], r["name"])),
            "left_out": sorted(tanks.display_name(t) for t in driven - CLEAR if t)}
