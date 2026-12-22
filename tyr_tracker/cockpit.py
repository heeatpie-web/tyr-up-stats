"""The overview cockpit and drill-downs: trends over time, focus cards, a tank by map
grid, badges, match-length buckets and how you do near or away from your team.

While some results are unknown a win rate is a range (see analytics.summarise). To
compare slices, `mid` takes the middle of that range; every figure keeps its counts."""
import json

from . import analytics, tanks

WINDOW = 10          # games in each rolling average
TREND = 120          # newest games drawn in the trend
MIN = 3              # fewest games for a focus card or a grid cell to count
PULL = 8             # games of your overall rate mixed into each slice when ranking
CLOSE, FAR = 60, 120  # metres to the nearest teammate: close below, far above


def mid(summary):
    """One comparable number for a summary: its rate, or the middle of its range."""
    if summary["rate"] is not None:
        return summary["rate"]
    if summary["low"] is None:
        return None
    return (summary["low"] + summary["high"]) / 2


def _lite(rows):
    s = analytics.summarise(rows)
    return {k: s[k] for k in ("games", "wins", "losses", "unknown", "rate", "low", "high", "damage", "kills", "blocked")} | {"mid": mid(s)}


def _per_min(g, key):
    return g[key] / (g["duration_s"] / 60) if g.get(key) is not None and g.get("duration_s") and g["duration_s"] > 60 else None


def trend(games):
    """Oldest first: each game with rolling averages over the WINDOW games up to it.
    The win figures are a low and high bound while results are unknown."""
    ordered = sorted(games, key=lambda g: g["started_at"] or "")[-TREND:]
    out = []
    for i, g in enumerate(ordered):
        window = ordered[max(0, i - WINDOW + 1): i + 1]
        n = len(window)
        wins, unknown = sum(x["won"] is True for x in window), sum(x["won"] is None for x in window)
        avg = lambda key: analytics._mean(x[key] for x in window)
        out.append({"match_id": g["match_id"], "at": g["started_at"], "won": g["won"], "map": g["map"], "tank": g["tank_name"],
                    "damage": g["damage"], "kills": g["kills"], "low": wins / n, "high": (wins + unknown) / n,
                    "avg_damage": avg("damage"), "avg_kills": avg("kills"), "avg_blocked": avg("blocked"),
                    "dpm": analytics._mean(_per_min(x, "damage") for x in window)})
    return out


def streak_line(games):
    """Signed run length after each game: +3 is three wins in a row. A game without a
    result breaks the run (run 0), since it may have gone either way."""
    run, out = 0, []
    for g in sorted(games, key=lambda g: g["started_at"] or ""):
        if g["won"] is None:
            run = 0
            out.append({"at": g["started_at"], "run": 0, "unknown": True})
            continue
        run = (run + 1 if run >= 0 else 1) if g["won"] else (run - 1 if run <= 0 else -1)
        out.append({"at": g["started_at"], "run": run})
    return out[-TREND:]


def kpis(games, every):
    """Headline numbers, each with a sparkline of its rolling value."""
    line = trend(games)
    s, recent = analytics.summarise(games) if games else None, analytics.summarise(sorted(games, key=lambda g: g["started_at"] or "")[-20:]) if games else None
    spark = lambda key: [p[key] for p in line[-40:]]
    if not s:
        return []
    form = (mid(recent) - mid(s)) if mid(recent) is not None and mid(s) is not None else None
    return [
        {"key": "win", "label": "Win rate", "summary": {k: s[k] for k in ("rate", "low", "high", "games", "unknown")}, "spark": [round((p["low"] + p["high"]) / 2, 3) for p in line[-40:]]},
        {"key": "form", "label": "Recent form", "value": form, "sub": "last 20 against all, in points", "spark": spark("low")},
        {"key": "damage", "label": "Damage", "value": s["damage"], "sub": "per match", "spark": spark("avg_damage")},
        {"key": "dpm", "label": "Damage a minute", "value": analytics._mean(_per_min(g, "damage") for g in games), "sub": "per match", "spark": spark("dpm")},
        {"key": "kills", "label": "Kills", "value": s["kills"], "sub": "per match", "spark": spark("avg_kills")},
        {"key": "blocked", "label": "Blocked", "value": s["blocked"], "sub": "per match", "spark": spark("avg_blocked")},
        {"key": "games", "label": "Matches", "value": len(games), "sub": f"of {len(every)} in all" if len(every) != len(games) else "in all", "spark": []},
    ]


def matrix(games):
    """Tank by map: a summary in each cell with at least one game."""
    cells, tank_names, maps = {}, {}, set()
    for g in games:
        if g["tank"] and g["map"]:
            cells.setdefault((g["tank"], g["map"]), []).append(g)
            tank_names[g["tank"]] = g["tank_name"]
            maps.add(g["map"])
    by_tank = {t: sum(len(v) for (tt, _), v in cells.items() if tt == t) for t in tank_names}
    by_map = {m: sum(len(v) for (_, mm), v in cells.items() if mm == m) for m in maps}
    return {"tanks": [{"key": t, "name": tank_names[t], "games": by_tank[t]} for t in sorted(tank_names, key=lambda t: -by_tank[t])],
            "maps": sorted(maps, key=lambda m: -by_map[m]),
            "cells": [{"tank": t, "map": m, **_lite(v)} for (t, m), v in cells.items()]}


def durations(games):
    """Win rate and damage by match length."""
    edges = [(0, 3, "Under 3 min"), (3, 4, "3 to 4 min"), (4, 5, "4 to 5 min"), (5, 7, "5 to 7 min"), (7, 999, "7 min or more")]
    out = []
    for low, high, name in edges:
        rows = [g for g in games if g.get("duration_s") and low * 60 <= g["duration_s"] < high * 60]
        out.append({"name": name, **_lite(rows)} if rows else {"name": name, "games": 0})
    return out


def focus(db, me, games, overview):
    """Cards for what stands out: each slice against all your games, in points."""
    base = mid(analytics.summarise(games)) if games else None
    cards = []

    def best(kind, title, rows, name_key="name"):
        good = [r for r in rows if r["games"] >= MIN and mid(r) is not None]
        if good and base is not None:
            # Pulled toward your overall rate, so three lucky games don't beat thirty good ones.
            top = max(good, key=lambda r: ((mid(r) * r["games"] + base * PULL) / (r["games"] + PULL), r["games"]))
            cards.append({"kind": kind, "title": title, "key": top.get("key", top.get(name_key)), "name": top[name_key],
                          "games": top["games"], "mid": mid(top), "impact": mid(top) - base,
                          "low": top.get("low"), "high": top.get("high"), "wins": top.get("wins")})
    best("tank", "Best tank", overview["tanks"])
    best("map", "Best map", overview["maps"])
    mates = [{**m, "low": m["low"], "high": m["high"]} for m in overview["teammates"]]
    best("teammate", "Best teammate", mates)
    # Unknown results make a range; its middle ranks them (never the known results alone).
    hard = [r for r in overview["against"] if r["games"] >= MIN and mid(r) is not None]
    if hard and base is not None:
        worst = min(hard, key=lambda r: (mid(r), -r["games"]))
        cards.append({"kind": "enemy", "title": "Toughest enemy tank", "key": worst["key"], "name": worst["name"],
                      "games": worst["games"], "mid": mid(worst), "impact": mid(worst) - base,
                      "low": worst.get("low"), "high": worst.get("high"), "wins": worst.get("wins")})
    killers = sorted(overview["against"], key=lambda r: -r["killed_you"])
    if killers and killers[0]["killed_you"] >= 2:
        k = killers[0]
        cards.append({"kind": "enemy", "title": "Kills you most", "key": k["key"], "name": k["name"], "games": k["games"],
                      "count": k["killed_you"], "mid": None, "impact": None})
    return cards


def badges(games, line, team):
    """Named records and patterns, each only with enough games behind it."""
    out = []
    played = [g for g in games if g["damage"] is not None]
    wins = [g for g in played if g["won"] is True]
    if wins:
        top = max(wins, key=lambda g: g["damage"])
        out.append({"id": "best-win", "title": "Heaviest hitter", "tone": "good", "match_id": top["match_id"],
                    "text": f"{top['damage']:,} damage with {top['tank_name']} on {top['map']}, a win."})
        quick = [g for g in wins if g.get("duration_s")]
        if quick:
            fast = min(quick, key=lambda g: g["duration_s"])
            out.append({"id": "blitz", "title": "Blitz", "tone": "good", "match_id": fast["match_id"],
                        "text": f"Fastest win: {int(fast['duration_s'] // 60)}:{int(fast['duration_s'] % 60):02d} on {fast['map']}."})
        many = max(wins, key=lambda g: (g["kills"] or 0, g["damage"]))
        if (many["kills"] or 0) >= 3:
            out.append({"id": "warlord", "title": "Warlord", "tone": "good", "match_id": many["match_id"],
                        "text": f"{many['kills']} kills in one win, with {many['tank_name']} on {many['map']}."})
    if played:
        wall = max(played, key=lambda g: g["blocked"] or 0)
        if wall["blocked"]:
            out.append({"id": "wall", "title": "Iron wall", "tone": "info", "match_id": wall["match_id"],
                        "text": f"{wall['blocked']:,} damage blocked with {wall['tank_name']} on {wall['map']}."})
    known = [g for g in played if g["won"] is not None]
    if len(known) >= 10:
        win_dmg = analytics._mean(g["damage"] for g in known if g["won"])
        loss_dmg = analytics._mean(g["damage"] for g in known if not g["won"])
        if win_dmg and loss_dmg:
            out.append({"id": "carry", "title": "Damage decides it" if win_dmg > loss_dmg * 1.2 else "Damage isn't the difference",
                        "tone": "info", "text": f"{win_dmg:,.0f} damage in wins against {loss_dmg:,.0f} in losses ({len(known)} games)."})
    if team and team.get("close") and team.get("far"):
        c, f = team["close"], team["far"]
        if c["games"] >= 3 and f["games"] >= 3 and mid(c) is not None and mid(f) is not None and abs(mid(c) - mid(f)) >= 0.15:
            pack = mid(c) > mid(f)
            out.append({"id": "pack" if pack else "lone", "title": "Wolfpack" if pack else "Lone wolf", "tone": "good" if pack else "warn",
                        "text": f"Within {CLOSE} m of a teammate on average you win about {mid(c):.0%} ({c['games']} games); "
                                f"over {FAR} m away about {mid(f):.0%} ({f['games']} games)."})
    if line:
        peak = max(line, key=lambda p: p["avg_damage"] or 0)
        if peak["avg_damage"]:
            out.append({"id": "peak", "title": "Peak form", "tone": "info",
                        "text": f"Your best {WINDOW}-game stretch averaged {peak['avg_damage']:,.0f} damage, ending {peak['at'][:10]}."})
    return out


def team_play(db, me, games, limit=80):
    """How you do by your average distance to the nearest teammate (replays only)."""
    rows = []
    for g in [g for g in games if g["detail"]][:limit]:
        found = analytics.match(db, me, g["match_id"], shared=True)
        s = found and found.get("review") and found["review"]["me"]
        if s and s.get("ally_gap_m") is not None:
            rows.append({**g, "gap": s["ally_gap_m"]})
    if not rows:
        return None
    groups = {"close": [r for r in rows if r["gap"] < CLOSE], "mid": [r for r in rows if CLOSE <= r["gap"] <= FAR],
              "far": [r for r in rows if r["gap"] > FAR]}
    maps = {}
    for r in rows:
        maps.setdefault(r["map"], []).append(r)
    return {**{k: _lite(v) if v else {"games": 0} for k, v in groups.items()},
            "matches": len(rows), "close_m": CLOSE, "far_m": FAR,
            "points": [{"match_id": r["match_id"], "gap": round(r["gap"]), "damage": r["damage"], "won": r["won"], "map": r["map"]} for r in rows],
            "maps": [{"map": m, "games": len(v), "gap": round(sum(r["gap"] for r in v) / len(v)),
                      "won_gap": analytics._mean(r["gap"] for r in v if r["won"] is True),
                      "lost_gap": analytics._mean(r["gap"] for r in v if r["won"] is False)} for m, v in sorted(maps.items())]}


def cockpit(db, me, days=None, tank=None, map_name=None):
    every = analytics.all_games(db, me)
    games = analytics.keep(every, days, tank, map_name)
    from . import deepdive  # it uses this module's helpers
    overview = analytics.overview(db, me, days, tank, map_name, every=every)
    line = trend(games)
    team = team_play(db, me, games)
    return {"kpis": kpis(games, every), "trend": line, "streak": streak_line(games), "focus": focus(db, me, games, overview),
            "matrix": matrix(games), "durations": durations(games), "length": deepdive.length(games), "team": team, "badges": badges(games, line, team)}


def drill(db, me, kind, key):
    """Everything for one tank, map, teammate or enemy tank."""
    every = analytics.all_games(db, me)
    if kind == "tank":
        games, title = [g for g in every if g["tank"] == key], tanks.display_name(key)
    elif kind == "map":
        games, title = [g for g in every if g["map"] == key], key
    elif kind == "teammate":
        ids = {r[0] for r in db.execute(
            "SELECT p.match_id FROM match_players p JOIN match_players o ON o.match_id = p.match_id AND o.team = p.team"
            " WHERE p.steam_id = ? AND o.name = ?", (me, key))}
        games, title = [g for g in every if g["match_id"] in ids], key
    elif kind == "enemy":
        ids = {r[0] for r in db.execute(
            "SELECT p.match_id FROM match_players p JOIN match_players e ON e.match_id = p.match_id AND e.team != p.team"
            " WHERE p.steam_id = ? AND e.tank = ?", (me, key))}
        games, title = [g for g in every if g["match_id"] in ids], f"Against {tanks.display_name(key)}"
    else:
        raise ValueError("Unknown kind.")
    if not games:
        return {"kind": kind, "key": key, "title": title, "games": 0}
    split = lambda field, name: sorted(({"key": k, "name": name(v[0]) if callable(name) else k, **_lite(v)}
                                        for k, v in analytics._group(games, field).items() if k), key=lambda r: -r["games"])
    base = mid(analytics.summarise(every))
    s = analytics.summarise(games)
    return {"kind": kind, "key": key, "title": title, "games": len(games), "summary": s, "impact": mid(s) - base if mid(s) is not None and base is not None else None,
            "trend": trend(games), "tanks": split("tank", lambda g: g["tank_name"]), "maps": split("map", None),
            "durations": durations(games), "matches": [{k: g[k] for k in ("match_id", "started_at", "map", "tank_name", "won", "left", "damage", "kills", "blocked", "duration_s", "detail")} for g in games[:40]]}


def progress(db):
    """Rank and MMR over time, tank levels and queue times, from Tyr's log."""
    rows = [(r["at"], r["kind"], json.loads(r["data"])) for r in db.execute("SELECT * FROM log_events ORDER BY at")]
    rank = [{"at": at, **d} for at, kind, d in rows if kind == "rank"]
    mmr = [{"at": at, **d} for at, kind, d in rows if kind == "mmr"]
    levels = {}
    for at, kind, d in rows:
        if kind == "tank_xp":
            levels[d["tank"]] = {"tank": d["tank"], "name": tanks.display_name(d["tank"]), "level": d["level"],
                                 "xp": d["xp"], "xp_next": d["xp_next"], "at": at}
    waits = [{"at": at, **d} for at, kind, d in rows if kind == "queue"]
    mean = lambda xs: round(sum(xs) / len(xs)) if xs else None
    current = rank[-1] if rank else None
    # A big drop in score with no rating update in between is a new season, not a loss.
    reset_at, last_season = None, None
    for before, after in zip(rank, rank[1:]):
        changed = any(before["at"] < m["at"] <= after["at"] for m in mmr)
        if after["queue"] == before["queue"] and after["score"] < before["score"] - 200 and not changed:
            reset_at, last_season = after["at"], before
    return {"current": current, "reset": reset_at is not None, "reset_at": reset_at, "last_season": last_season,
            "rank": rank[-200:], "mmr": mmr[-200:],
            "tanks": sorted(levels.values(), key=lambda t: (-t["level"], t["name"])),
            "queue": {"solo": mean([w["wait_s"] for w in waits if w["party"] is False]),
                      "party": mean([w["wait_s"] for w in waits if w["party"] is True]),
                      "all": mean([w["wait_s"] for w in waits]), "count": len(waits), "recent": waits[-30:]}}
