"""Two closer looks at your matches: where your damage came from, and what match length says
about winning. Averages only use games where the number is known; win rates keep their range
while results are unknown (analytics.summarise)."""
from . import analytics, builds, cockpit, tanks

RANGES = ((0, 50, "Under 50 m"), (50, 100, "50 to 100 m"), (100, 200, "100 to 200 m"), (200, 10 ** 6, "Over 200 m"))
REVIEWED = 150   # newest replays whose hits are read; the page says so when there are more
MINUTES = ((0, 2), (2, 3), (3, 4), (4, 5), (5, 6), (6, 7), (7, 999))


def _median(values):
    values = sorted(values)
    n = len(values)
    return None if not n else (values[n // 2] if n % 2 else (values[n // 2 - 1] + values[n // 2]) / 2)


def _build_of(store, me, games):
    """{match_id: {key, label, parts}} for the replay matches whose build is known."""
    saved_of = {mid: row for row in builds.saved(store, me, games, analytics.summarise) for mid in row["match_ids"]}
    loadouts, out = builds.replay_loadouts(store.db), {}
    for g in games:
        if g.get("detail") and g.get("tank"):
            found = builds._best_build(g, saved_of.get(g["match_id"]), loadouts)
            if found:
                key, info = found
                out[g["match_id"]] = {"key": key, "saved": info.get("source") == "saved", "label": info.get("label"),
                                      "keystone": info.get("keystone"), "components": info.get("components") or [], "shells": info.get("shells") or []}
    return out


def _hits(db, me, games):
    """Your damage by enemy tank, range, minute of the match and way it was dealt, and the same per match."""
    by_tank, by_range, by_minute, per_match, rams, unplaced, exact, total, read = {}, {}, {}, {}, [0, 0], 0, 0, 0, 0
    replays = [g for g in games if g["detail"]]
    for g in replays[:REVIEWED]:
        found = analytics.match(db, me, g["match_id"], shared=True)
        you = next((p for p in found["players"] if p["me"]), None) if found else None
        if not you or not ((found.get("telemetry") or {}).get("damage_log") or {}).get("dealt"):
            continue   # without the totals a hit's source is only a guess
        read += 1
        tank_of, mine = {p["name"]: p["tank"] for p in found["players"]}, {}
        for h in found["review"]["hits"]:
            if h["source"] != you["name"] or h.get("proof") == "near":
                continue
            amount, name = h["amount"], tank_of.get(h["victim"]) or "Unknown"
            total += amount
            exact += amount if h.get("proof") in ("kill", "total") else 0
            mine[name] = mine.get(name, 0) + amount
            row = by_tank.setdefault(name, [0, 0, set()])
            row[0] += amount; row[1] += 1; row[2].add(g["match_id"])
            band = next((label for lo, hi, label in RANGES if h.get("range") is not None and lo <= h["range"] / 100 < hi), None)
            if band:
                by_range[band] = by_range.get(band, 0) + amount
            minute = int(max(0, h["t"] - (found["review"].get("phase_start") or 0)) // 60)
            by_minute[minute] = by_minute.get(minute, 0) + amount
            if h.get("how") == "ram":
                rams[0] += 1; rams[1] += amount
        unplaced += sum(u["amount"] for u in found["review"].get("unplaced_damage") or () if u["source"] == you["name"])
        per_match[g["match_id"]] = [{"tank": t, "amount": a} for t, a in sorted(mine.items(), key=lambda kv: -kv[1])]
    return {"matches": read, "replays": len(replays), "total": total, "exact": exact, "unplaced": unplaced, "rams": {"hits": rams[0], "damage": rams[1]},
            "by_tank": sorted(({"tank": t, "damage": d, "hits": n, "games": len(ids)} for t, (d, n, ids) in by_tank.items()), key=lambda r: -r["damage"]),
            "by_range": [{"label": label, "damage": by_range.get(label, 0)} for _, _, label in RANGES],
            "by_minute": [{"minute": m, "damage": by_minute.get(m, 0)} for m in range(max(by_minute) + 1)] if by_minute else [],
            }, per_match


def damage(store, me, days=None, tank=None, map_name=None):
    """Every match with its damage and what was behind it, and that damage split by map, tank,
    build, enemy, range and minute."""
    games = [g for g in analytics.keep(analytics.all_games(store.db, me), days, tank, map_name) if g["damage"] is not None]
    build_of = _build_of(store, me, games)
    split, per_match = _hits(store.db, me, games)
    rows = []
    for g in games:
        rows.append({k: g.get(k) for k in ("match_id", "started_at", "duration_s", "map", "tank", "tank_name", "won", "left", "damage", "kills", "blocked", "assist", "damage_taken", "died_at", "detail")}
                    | {"per_minute": cockpit._per_min(g, "damage"), "build": build_of.get(g["match_id"]), "targets": per_match.get(g["match_id"], [])[:6]})

    def groups(key, name):
        out = {}
        for r in rows:
            k = key(r)
            if k is not None:
                out.setdefault(k, []).append(r)
        return sorted(({"key": k, "name": name(v[0]), "games": len(v), "damage": analytics._mean(r["damage"] for r in v),
                        "per_minute": analytics._mean(r["per_minute"] for r in v), "best": max(r["damage"] for r in v), "tank": v[0]["tank_name"]}
                       for k, v in out.items()), key=lambda r: (-(r["damage"] or 0), str(r["name"])))
    known = [r["damage"] for r in rows]
    return {"games": rows, "average": analytics._mean(known), "median": _median(known), "best": max(known, default=None),
            "won_average": analytics._mean(r["damage"] for r in rows if r["won"] is True), "won": sum(r["won"] is True for r in rows),
            "lost_average": analytics._mean(r["damage"] for r in rows if r["won"] is False), "lost": sum(r["won"] is False for r in rows),
            "unknown": sum(r["won"] is None for r in rows),
            "maps": groups(lambda r: r["map"], lambda r: r["map"]), "tanks": groups(lambda r: r["tank"], lambda r: r["tank_name"]),
            "builds": groups(lambda r: (r["build"] or {}).get("key"), lambda r: r["build"]["label"] if r["build"]["saved"] and r["build"]["label"] else
                             " · ".join(filter(None, [r["build"]["keystone"], " + ".join(r["build"]["components"])])) or "Parts not shown"),
            "split": split}


def length(games):
    """Match length against winning: your record per minute band, and how long wins and losses run.
    `verdict` is "short", "long" or None: only named when the two halves' ranges do not overlap."""
    timed = [g for g in games if g.get("duration_s") and not g.get("left")]
    left = sum(bool(g.get("left")) for g in games)
    bands = []
    for lo, hi in MINUTES:
        rows = [g for g in timed if lo * 60 <= g["duration_s"] < hi * 60]
        if rows:
            bands.append({"name": f"Under {hi} min" if lo == 0 else f"{lo} min or more" if hi == 999 else f"{lo} to {hi} min", **cockpit._lite(rows)})
    middle = _median([g["duration_s"] for g in timed])
    short, long = [g for g in timed if g["duration_s"] < middle] if timed else [], [g for g in timed if g["duration_s"] >= middle] if timed else []
    a, b = (cockpit._lite(short) if short else None), (cockpit._lite(long) if long else None)
    verdict = None
    if a and b:
        # Room for both chance (the 95% range) and the unknown results, each counted the worst way.
        least = lambda r: analytics.rate(r["wins"], r["games"])["low"]
        most = lambda r: analytics.rate(r["wins"] + r["unknown"], r["games"])["high"]
        verdict = "short" if least(a) > most(b) else "long" if least(b) > most(a) else None
    pace = lambda rows: analytics._mean(cockpit._per_min(g, "damage") for g in rows)
    return {"bands": bands, "middle_s": middle, "short": a, "long": b, "verdict": verdict, "left": left, "games": len(timed),
            "won_s": _median([g["duration_s"] for g in timed if g["won"] is True]), "lost_s": _median([g["duration_s"] for g in timed if g["won"] is False]),
            "won_pace": pace([g for g in timed if g["won"] is True]), "lost_pace": pace([g for g in timed if g["won"] is False])}
