"""Read finished matches from Tyr's own log files, for matches with no replay.

The log names the map, your tank and the match ID, which is the same ID a replay
carries. A win logs `OnWin`. Any other ending logs `EarlyOut`; it was a loss when the
server then sent you back to the menu or your XP for that match was claimed, and
stays unknown when your connection dropped or you left (your team may still have
won). Checked against 39 known results with no mistakes. Custom games are skipped.
Logs also hold session tokens; none of that is stored.
"""
import re
from datetime import datetime, timezone

from .extract import map_name

LINE = re.compile(r"\[(\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d:\d{3})\]\[\s*\d+\]\w+: (.*)")
WANTED = ("Player login Completed", "UniqueId: STEAM:", "up for play", "OnRep_MatchDetailsId:", "Intro sequence starting with",
          "Match phase changed", "] OnWin", "NumAlive: ", "] EarlyOut", "ClientTravelInternal received", "Found last match details for",
          "Connection failed; returning to")
ID = r"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"
PAWNS = {"SlowZone": "Slow"}  # tanks whose object name isn't their tag name


def _time(text):
    """Log times are UTC; replays use this PC's local time, so use that."""
    moment = datetime.strptime(text, "%Y.%m.%d-%H.%M.%S:%f").replace(tzinfo=timezone.utc)
    return moment.astimezone().replace(tzinfo=None)


def read_log(lines, finished=False):
    """Yield each match that ended. Pass finished=True for a log the game has
    closed, so a match cut off by a crash is still counted."""
    match = ended = None  # ended: back at the menu, waiting for its XP claim
    match_id = level = tank = steam_id = player = custom = None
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
                if ended:
                    yield _finish(ended)
                match["menu"], ended, match = when, match, None
            found = re.search(r"Bringing World (\S*/Map_\w+)\.", text)
            level = found[1] if found else level
        elif "OnRep_MatchDetailsId:" in text:
            found = re.search(r"MatchDetailsId = ([0-9a-fA-F-]{36})", text)
            match_id = found[1].lower() if found else match_id
            made = re.search(r"bCreatedViaMatchmaking = (true|false)", text)
            custom = (made[1] == "false") if made else custom
        elif "Intro sequence starting with" in text:
            found = re.search(r"Pawn=BP_(\w+?)_C_", text)
            tank = PAWNS.get(found[1], found[1]) if found else None
        elif "to ETyrMatchPhase::IntroSequence" in text:
            tank = None
        elif "to ETyrMatchPhase::InProgress" in text:
            for done in (ended, match):
                if done:
                    yield _finish(done)
            ended = None
            match = {"match_id": match_id, "start": when, "map": level, "tank": tank, "won": False, "allies": None,
                     "steam_id": steam_id, "player": player, "custom": bool(custom), "end": None, "menu": None,
                     "early": False, "sent_back": False, "claimed": False, "dropped": False}
            match_id = custom = None
        elif match and text.endswith("] OnWin"):
            match["won"], match["end"] = True, when
        elif match and text.endswith("] EarlyOut"):
            match["early"], match["end"] = True, match["end"] or when
        elif match and "Connection failed; returning to" in text:
            match["dropped"] = True
        elif match and "ClientTravelInternal received" in text and "MainMenu" in text:
            match["sent_back"] = True
        elif ended and (found := re.search("Found last match details for '" + ID, text)):
            if found[1].lower() == ended["match_id"]:
                ended["claimed"] = True
        elif match and (found := re.search(r"NumAlive: (\d+)$", text)):
            match["allies"] = int(found[1])
    if ended:
        yield _finish(ended)
    if match and finished:
        yield _finish(match)


def result(match):
    """win, loss or None (unknown); see the module notes."""
    if match["won"]:
        return "win"
    if match["allies"] == 0:
        return "loss"
    if match["early"] and not match["dropped"] and (match["sent_back"] or match["claimed"]):
        return "loss"
    return None


def _finish(match):
    end = match["end"] or match["menu"]
    return {"match_id": match["match_id"], "started_at": match["start"].isoformat(),
            "duration_s": (end - match["start"]).total_seconds() if end else None,
            "map": re.sub(r"[ _]V\d+$", "", map_name(match["map"]) or "") or None, "tank": match["tank"],
            "steam_id": match["steam_id"], "player": match["player"], "custom": match["custom"],
            "left": bool(match["dropped"]) and not match["won"], "result": result(match)}


PROGRESS = ("Found leaderboard score for user", "Processing ranking update", "HandleTrackableUpdate:",
            "Matchmaking Queued Event", "Matchmaking Match Found Event", "matchmaking search_fields (",
            "UDP Ping: region=", "UDP Ping complete:", "Starting match for lobby ")


def _num(pattern, text, kind=int):
    found = re.search(pattern, text)
    return kind(found[1]) if found else None


def read_progress(lines):
    """Rank, MMR, tank levels, queue times, region RTT and match regions from the log,
    as (time, kind, data). Only numbers, tags, region names and match IDs are kept;
    user, party, lobby and clan IDs never are."""
    queued = party = None
    for line in lines:
        if not any(word in line for word in PROGRESS):
            continue
        hit = LINE.match(line)
        if not hit:
            continue
        when, text = _time(hit[1]), hit[2]
        if "Found leaderboard score for user" in text:
            found = re.search(r" on Services-Leaderboard-Queue-(\w+): Rank (\d+), Score ([\d.]+), Tier Services\.Leaderboard\.Tier\.(\w+)", text)
            if found:
                yield when, "rank", {"queue": found[1], "rank": int(found[2]), "score": round(float(found[3])), "tier": found[4]}
        elif "Processing ranking update" in text:
            data = {key: _num(rf'"{field}"\s*:\s*(-?\d+)', text) for key, field in
                    (("old", "OldMmr"), ("new", "NewMmr"), ("change", "MmrChange"), ("old_rank", "OldRank"), ("new_rank", "NewRank"), ("best", "SeasonBestMMR"))}
            tier = re.search(r'"NewTier"\s*:\s*"(\w+)"', text)
            match = re.search(r'"matchId"\s*:\s*"' + ID, text)
            if data["new"] is not None:
                yield when, "mmr", {**data, "tier": tier[1] if tier else None, "match_id": match[1].lower() if match else None}
        elif "HandleTrackableUpdate:" in text:
            found = re.search(r"Gameplay\.Vehicle\.(\w+) \(\S*-Progression\) L(\d+)->L(\d+) XP (\d+)/(\d+)", text)
            if found:
                yield when, "tank_xp", {"tank": found[1], "level_from": int(found[2]), "level": int(found[3]), "xp": int(found[4]), "xp_next": int(found[5])}
        elif "matchmaking search_fields (" in text:
            party = "(party request)" in text
        elif "Matchmaking Queued Event" in text:
            queued = when
        elif "Matchmaking Match Found Event" in text and queued:
            found = re.search(ID, text)
            yield when, "queue", {"wait_s": round((when - queued).total_seconds()), "party": party,
                                  "match_id": found[1].lower() if found else None}
            queued = None
        elif "UDP Ping: region=" in text and "best_rtt=" in text:
            found = re.search(r"region=([a-z0-9-]+)\s+mm_region=([a-z0-9-]+).*?best_rtt=([\d.]+)ms.*?success=(true|false)", text)
            if found and found[4] == "true":
                yield when, "region_ping", {"region": found[1], "mm_region": found[2], "rtt_ms": round(float(found[3]), 1)}
        elif "UDP Ping complete:" in text:
            found = re.search(r"best=([a-z0-9-]+)", text)
            if found:
                yield when, "best_region", {"region": found[1]}
        elif "Starting match for lobby " in text:
            found = re.search(r"in region ([a-z0-9-]+) \(requested ([a-z0-9-]+)\)", text)
            if found:
                yield when, "match_region", {"region": found[1], "requested": found[2]}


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
            customs = [m["match_id"] for m in found if m["custom"]]
            found = [m for m in found if not m["custom"]]
        except OSError:  # being rotated by the game; try again next time
            continue
        added += store.save_log_matches(found)
        try:
            with path.open(encoding="utf-8", errors="replace") as lines:
                store.save_log_events(read_progress(lines))
        except OSError:
            pass
        if customs:
            store.forget_log_matches(customs)
        seen[path.name] = stamp
    return added
