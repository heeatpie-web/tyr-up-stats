"""Your best moments of a sitting, for the session summary and the highlight reel."""
import sys
from datetime import datetime, timedelta

from . import analytics, briefing, importer, shots

SPAN = 16          # seconds of shooting one moment may hold
LEAD, TAIL = 3, 3  # seconds shown before the first hit and after the last
KILL = 350         # what a kill is worth next to damage: about one good shell more
ENOUGH = 300       # less than this isn't worth showing
PER_MATCH, MOST = 3, 6
FRESH = timedelta(days=3)  # a sitting older than this is no longer news


def moments(match, classified):
    """The stretches of one match where you did the most, best first. They never overlap.
    Kills are exact; damage is what the shells matched to you took off."""
    me = next((p for p in match["players"] if p.get("me")), None)
    if not me:
        return []
    foes = {p["name"] for p in match["players"] if p["team"] != me["team"]}
    events = [(s["end"], s["damage"], 0) for s in classified if s["me_fired"] and s["outcome"] == "hit" and s["damage"]]
    events += [(d["t"], 0, 1) for d in match["deaths"] if d["killer"] == me["name"] and d["victim"] in foes]
    events.sort()
    found = []
    for i, (first, _, _) in enumerate(events):
        group = [e for e in events[i:] if e[0] - first <= SPAN]
        damage, kills = sum(e[1] for e in group), sum(e[2] for e in group)
        found.append({"start": round(max(0, first - LEAD), 1), "end": round(min(match["duration_s"] or 1e9, group[-1][0] + TAIL), 1),
                      "damage": damage, "kills": kills, "hits": sum(e[1] > 0 for e in group), "score": damage + KILL * kills})
    out = []
    for m in sorted(found, key=lambda m: (-m["score"], m["end"] - m["start"])):
        if m["score"] >= ENOUGH and m["end"] > m["start"] and all(m["end"] <= o["start"] or m["start"] >= o["end"] for o in out):
            out.append(m)
    return out


def of_matches(db, me, games, most=MOST):
    """The best moments of several matches, in the order they were played."""
    out = []
    for game in games:
        if not game["detail"]:
            continue
        try:
            found = analytics.match(db, me, game["match_id"], shared=True)
            best = moments(found, shots.classify_match(found)) if found else []
        except Exception as error:  # one odd replay must not hide the others
            print(f"highlights({game['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            continue
        out += [{**m, "match_id": game["match_id"], "map": game["map"], "tank_name": game["tank_name"], "started_at": game["started_at"], "won": game["won"]} for m in best[:PER_MATCH]]
    best = sorted(out, key=lambda m: -m["score"])[:most]
    for m in best[:1]:
        m["best"] = True
    return sorted(best, key=lambda m: (m["started_at"], m["start"]))


def of_day(db, me, day, number):
    """The best moments of one sitting of a day (0: the whole day)."""
    sittings = [s for s in briefing.split_sessions(analytics.all_games(db, me)) if s["start"].date().isoformat() == day]
    chosen = sittings[number - 1:number] if number else sittings
    return {"moments": of_matches(db, me, [g for s in chosen for g in s["games"]]),
            "estimated": "Kills are exact. Damage is from the shells the app matched to you, so it can be a little off."}


def finished(store, me, now=None, running=importer.game_running):
    """The sitting that has just ended, or None: nothing new, still playing, or already shown."""
    now, sittings = now or datetime.now(), briefing.split_sessions(analytics.all_games(store.db, me))
    if not sittings:
        return None
    last = sittings[-1]
    start, end = last["start"].replace(tzinfo=None), last["end"].replace(tzinfo=None)
    key, idle = start.isoformat(timespec="minutes"), now - end
    if len(last["games"]) < 2 or idle > FRESH or store.setting("seen_session") == key:
        return None
    if idle.total_seconds() < briefing.SESSION_GAP and running():
        return None
    day = last["start"].date()
    return {"key": key, "day": day.isoformat(), "session": sum(s["start"].date() == day for s in sittings), "games": len(last["games"]),
            "wins": sum(g["won"] is True for g in last["games"]), "losses": sum(g["won"] is False for g in last["games"]),
            "unknown": sum(g["won"] is None for g in last["games"])}
