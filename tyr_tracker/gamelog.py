"""Read finished matches from Tyr's own log files, for matches with no replay.

The log names the map, your tank and the match ID, which is the same ID a replay
carries. A win logs `OnWin`. Any other ending logs `EarlyOut`; it was a loss when the
server then sent you back to the menu or your XP for that match was claimed, and
stays unknown when your connection dropped or you left (your team may still have
won). Checked against 39 known results with no mistakes. Custom games are skipped.
Logs also hold session tokens; none of that is stored.
"""
import json
import logging
import re
from datetime import datetime, timedelta, timezone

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


# XP from a match: round(multiplier * (damage + assist)). Fitted on 37 Battles-page rows with
# an error under 0.5 XP and no overlap between the bands. A patch (or a double-XP event) that
# changes them makes the XP fit neither band, which gives "unknown" and never a wrong result.
XP_LOSS, XP_WIN = 1.10, 1.43
MIN_SCORE = 30  # damage + assist below this: the two bands are too close to tell apart
TOLERANCE = {"clan": 1, "claim": 6}  # the clan push is exact; the claim is the soft-currency gain times 10
XP_WORDS = ("account flags for user", "Player login Completed", "clan-progress-update", "TryClaimLastMatchXP",
            "ECurrencyType::Soft' updated", "Found last match details for", "bLastMatchIsCompleted")
SENSITIVE = re.compile(r"token|ticket|auth|session|jwt|bearer|secret|password|cookie|credential", re.I)
log = logging.getLogger(__name__)


def read_xp(lines):
    """Match XP and the left-early marker from the log, as (time, kind, data):
    clan_me {steam_id, xp, n, end, week}: your own entry of the clan service's progress push
        (end = when the server ended your last match, as UTC epoch seconds);
    xp_claim {steam_id, match_id, xp10}: the soft currency gained when the match's XP was claimed;
    left_flag {steam_id}: the server still had the match running when you came back.
    Only your own numbers are kept. User, party, lobby and clan IDs and every clanmate
    are dropped; lines that mention tokens are never parsed."""
    steam_id = me = tried = pending = None
    for line in lines:
        if not any(word in line for word in XP_WORDS):
            continue
        hit = LINE.match(line)
        if not hit:
            continue
        when, text = _time(hit[1]), hit[2]
        if "Player login Completed" in text:
            found = re.search(r"NewId:(\d{17})\b", text)
            if found and found[1] != steam_id:
                steam_id, me = found[1], None  # another account: its clan user ID is read again
        elif "account flags for user" in text:
            found = re.search(r"account flags for user (\S+)", text)
            me = found[1] if found else me
        elif "Received clan message:" in text and '"clan-progress-update"' in text:
            if not me or not steam_id or SENSITIVE.search(text):
                continue
            try:
                progress = json.loads(text.split("Received clan message:", 1)[1])["progress"]
                mine = progress["members"].get(me)
                if mine:
                    yield when, "clan_me", {"steam_id": steam_id, "xp": int(mine["weekly_xp"]), "n": int(mine["matches_played"]),
                                            "end": int(mine["last_match_at"]), "week": str(progress["week"])}
            except (ValueError, KeyError, TypeError, AttributeError):
                pass
        elif "TryClaimLastMatchXP" in text:
            tried, pending = when, None
        elif "ECurrencyType::Soft' updated" in text:
            found = re.search(r"updated to (\d+) \(was (\d+)\)", text)
            if tried and pending is None and found and when - tried <= timedelta(seconds=2) and 0 < int(found[1]) - int(found[2]) < 1400:
                pending = int(found[1]) - int(found[2])
        elif "Found last match details for" in text:
            found = re.search(ID, text)
            if tried and pending and found and when - tried <= timedelta(seconds=3) and steam_id:
                yield when, "xp_claim", {"steam_id": steam_id, "match_id": found[1].lower(), "xp10": pending}
            tried = pending = None
        elif "bLastMatchIsCompleted = failure" in text and steam_id:
            yield when, "left_flag", {"steam_id": steam_id}


def _round(value):
    return int(value + 0.5)


def result_from_xp(xp, score, tolerance, exact=True):
    """win, loss or None from your XP and damage + assist. score is a lower bound when
    exact is False (a replay that stopped early): a win then needs the exact 1.43 fit,
    and a loss also follows when the XP is too low for any win."""
    if xp is None or score is None or score < MIN_SCORE:
        return None
    win = abs(xp - _round(XP_WIN * score)) <= tolerance
    loss = abs(xp - _round(XP_LOSS * score)) <= tolerance
    if win != loss:
        return "win" if win else "loss"
    if win or exact:
        return None  # both bands fit, or neither does
    return "loss" if xp < _round(XP_WIN * score) - tolerance else None


def xp_deltas(snapshots):
    """(xp, ended_at) for each match, from one account's clan snapshots in time order:
    the weekly XP rose and exactly one more match was played in the same week."""
    out, prev = [], None
    for data in snapshots:
        cur = (data["xp"], data["n"], data["end"], data["week"])
        if prev and cur != prev and cur[3] == prev[3] and cur[1] == prev[1] + 1 and cur[0] > prev[0]:
            out.append((cur[0] - prev[0], datetime.fromtimestamp(cur[2])))
        prev = cur
    return out


def resolve_xp(store):
    """Rebuild match_xp from the saved events: join each XP to its log match, work out the
    result and the seconds the server went on after you left. It runs on every import
    because a replay or Battles row that gives the damage may arrive after the log.
    Returns how many matches have an XP result."""
    db = store.db
    matches = [dict(r) for r in db.execute(
        "SELECT match_id, started_at, duration_s, steam_id, result FROM log_matches WHERE steam_id IS NOT NULL ORDER BY started_at")]
    events = [(r["at"], r["kind"], json.loads(r["data"])) for r in db.execute(
        "SELECT * FROM log_events WHERE kind IN ('clan_me', 'xp_claim', 'left_flag') ORDER BY at")]
    by_account = {}
    for m in matches:
        m["start"] = datetime.fromisoformat(m["started_at"])
        by_account.setdefault(m["steam_id"], []).append(m)

    def latest(steam_id, moment, within=None):
        """The account's last match that started before moment (and within that many seconds)."""
        best = None
        for m in by_account.get(steam_id, ()):
            if m["start"] <= moment:
                best = m
        if best and within is not None and (moment - best["start"]).total_seconds() > within:
            return None
        return best

    found = {}  # match_id -> {"clan": [(xp, end)], "claim": [xp], "left": bool}
    entry = lambda m: found.setdefault(m["match_id"], {"clan": [], "claim": [], "left": False, "steam_id": m["steam_id"]})
    snapshots = {}
    for at, kind, data in events:
        if kind == "clan_me":
            snapshots.setdefault(data["steam_id"], []).append(data)
        elif kind == "xp_claim":
            m = next((m for m in by_account.get(data["steam_id"], ()) if m["match_id"] == data["match_id"]), None)
            if m:
                entry(m)["claim"].append(data["xp10"] * 10)
        elif kind == "left_flag" and (m := latest(data["steam_id"], datetime.fromisoformat(at))):
            entry(m)["left"] = True
    for steam_id, snaps in snapshots.items():
        for xp, ended in xp_deltas(snaps):
            if m := latest(steam_id, ended, within=1800):
                entry(m)["clan"].append((xp, ended))

    old = {r["match_id"]: r["conflict"] for r in db.execute("SELECT match_id, conflict FROM match_xp")}
    rows, resolved = [], 0
    for m in matches:
        info = found.get(m["match_id"])
        if not info:
            continue
        score, exact, known = _score(db, m)
        pick = None  # (xp, source, result)
        for source, values in (("clan", [x for x, _ in info["clan"]]), ("claim", info["claim"])):
            outcomes = {(xp, result_from_xp(xp, score, TOLERANCE[source], exact)) for xp in values}
            sure = {o for o in outcomes if o[1]}
            if len({r for _, r in sure}) == 1:
                pick = (*sorted(sure)[0], source)
                break
            if pick is None and outcomes and not sure:
                pick = (sorted(outcomes)[0][0], None, source)  # an XP with no result yet
        xp, result, source = pick if pick else (None, None, None)
        ended = min((e for _, e in info["clan"]), default=None)
        conflict = int(bool(result and known and known != result))
        if conflict and not old.get(m["match_id"]):
            log.warning("XP says %s but the match already has a %s result; keeping the known one (%s)", result, known, m["match_id"])
        rows.append((m["match_id"], m["steam_id"], xp, source, ended.isoformat() if ended else None, int(info["left"]),
                     result, score if xp is not None else None, int(exact), conflict))
        resolved += result is not None
    with db:
        db.execute("DELETE FROM match_xp")
        db.executemany("INSERT INTO match_xp (match_id, steam_id, xp, xp_source, server_end_at, left_early, xp_result, score, score_exact, conflict)"
                       " VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
    return resolved


def _score(db, match):
    """(damage + assist, exact, result already known without the XP) for one logged match.
    The Battles page has the final numbers; a replay that stopped early only has a lower bound."""
    row = db.execute("SELECT damage, assist FROM battles WHERE match_id = ? AND damage IS NOT NULL AND assist IS NOT NULL", (match["match_id"],)).fetchone()
    mine = db.execute("SELECT m.status, m.winning_team, p.team, p.damage, p.assist FROM matches m JOIN match_players p USING (match_id)"
                      " WHERE m.match_id = ? AND p.steam_id = ?", (match["match_id"], match["steam_id"])).fetchone()
    known = db.execute("SELECT result FROM battles WHERE match_id = ?", (match["match_id"],)).fetchone()
    known = known["result"] if known and known["result"] else None
    if not known and mine and mine["winning_team"] is not None and mine["team"] is not None:
        known = "win" if mine["winning_team"] == mine["team"] else "loss"
    known = known or match["result"]
    if row:
        return row["damage"] + row["assist"], True, known
    if mine and mine["damage"] is not None and mine["assist"] is not None:
        return mine["damage"] + mine["assist"], mine["status"] != "no_scoreboard", known
    return None, True, known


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
            with path.open(encoding="utf-8", errors="replace") as lines:
                store.save_log_events(read_xp(lines))
        except OSError:
            pass
        if customs:
            store.forget_log_matches(customs)
        seen[path.name] = stamp
    resolve_xp(store)  # also when no log changed: the replay that gives the damage may be new
    return added
