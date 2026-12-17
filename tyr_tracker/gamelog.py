"""Read finished matches from Tyr's own log files, for matches with no replay.

The log names the map, your tank and the match ID, which is the same ID a replay
carries. It records wins, but not losses: a loss is only certain when every ally
died. Leaving before the end looks the same as losing on points, so anything
else stays unknown. Logs also hold session tokens; none of that is stored.
"""
import re
from datetime import datetime, timezone

from .extract import map_name

LINE = re.compile(r"\[(\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d:\d{3})\]\[\s*\d+\]\w+: (.*)")
WANTED = ("Player login Completed", "UniqueId: STEAM:", "up for play", "OnRep_MatchDetailsId:", "Intro sequence starting with",
          "Match phase changed", "] OnWin", "NumAlive: ")
PAWNS = {"SlowZone": "Slow"}  # tanks whose object name isn't their tag name


def _time(text):
    """Log times are UTC; replays use this PC's local time, so use that."""
    moment = datetime.strptime(text, "%Y.%m.%d-%H.%M.%S:%f").replace(tzinfo=timezone.utc)
    return moment.astimezone().replace(tzinfo=None)


def read_log(lines, finished=False):
    """Yield each match that ended. Pass finished=True for a log the game has
    closed, so a match cut off by a crash is still counted."""
    match = None
    match_id = level = tank = steam_id = player = None
    for line in lines:
        if not any(word in line for word in WANTED):
            continue
        hit = LINE.match(line)
        if not hit:
            continue
        when, text = _time(hit[1]), hit[2].strip()
        if "Player login Completed" in text:
            found = re.search(r"NewId:(\d{17})\b", text)
            if found and found[1] != steam_id:
                steam_id, player = found[1], None
        elif "UniqueId: STEAM:" in text:
            found = re.search(r"UniqueId: STEAM:(.+?) \[0x", text)
            player = found[1] if found else player
            if match:
                match["player"] = player
        elif "up for play" in text:
            if match and "MainMenu" in text:
                yield _finish(match, when)
                match = None
            found = re.search(r"Bringing World (\S*/Map_\w+)\.", text)
            level = found[1] if found else level
        elif "OnRep_MatchDetailsId:" in text:
            found = re.search(r"MatchDetailsId = ([0-9a-fA-F-]{36})", text)
            match_id = found[1].lower() if found else match_id
        elif "Intro sequence starting with" in text:
            found = re.search(r"Pawn=BP_(\w+?)_C_", text)
            tank = PAWNS.get(found[1], found[1]) if found else None
        elif "to ETyrMatchPhase::IntroSequence" in text:
            tank = None
        elif "to ETyrMatchPhase::InProgress" in text:
            if match:
                yield _finish(match, None)
            match = {"match_id": match_id, "start": when, "map": level, "tank": tank, "won": False, "allies": None,
                     "steam_id": steam_id, "player": player}
            match_id = None
        elif match and text.endswith("] OnWin"):
            match["won"] = True
        elif match and (found := re.search(r"NumAlive: (\d+)$", text)):
            match["allies"] = int(found[1])
    if match and finished:
        yield _finish(match, None)


def _finish(match, end):
    return {"match_id": match["match_id"], "started_at": match["start"].isoformat(),
            "duration_s": (end - match["start"]).total_seconds() if end else None,
            "map": re.sub(r"[ _]V\d+$", "", map_name(match["map"]) or "") or None, "tank": match["tank"],
            "steam_id": match["steam_id"], "player": match["player"],
            "result": "win" if match["won"] else "loss" if match["allies"] == 0 else None}


def import_logs(store, folder, seen=None):
    """Save matches from new or changed logs. Returns how many were new."""
    seen = {} if seen is None else seen
    added = 0
    for path in sorted(folder.glob("Tyr*.log")):
        try:
            stat = path.stat()
            stamp = stat.st_size, stat.st_mtime_ns
            if seen.get(path.name) == stamp:
                continue
            with path.open(encoding="utf-8", errors="replace") as lines:
                found = [m for m in read_log(lines, finished=path.name != "Tyr.log") if m["match_id"]]
        except OSError:  # being rotated by the game; try again next time
            continue
        added += store.save_log_matches(found)
        seen[path.name] = stamp
    return added
