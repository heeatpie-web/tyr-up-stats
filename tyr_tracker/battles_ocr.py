"""Results read off Tyr's Battles page (the in-game match history) by screen OCR.

The desktop app captures Tyr's drawing area while the log says the Battles page
(WBP_BattleHistory) is open and reads it with PaddleOCR (electron/paddleocr.cjs; Windows'
own OCR is the fallback). This module turns those
text lines into rows and ties each row to a match we already know from Tyr's log.

Why it matters: when you die and leave, the replay and log stop, so the result is
unknown. The Battles page still lists that match with VICTORY or DEFEAT.

A row has a result, a tank, and five numbers: damage, assist, blocked, kills, XP. A dash
means 0; a number OCR did not read is None. The small "MAP · date" line is used when
it reads, but the page is too small at windowed sizes for that to be reliable, so rows
are matched by order instead: the page lists your matches newest first, the same order
as the log. A screen of rows is only kept when every tank lines up with a run of your
logged matches, no known result disagrees, and at least one damage number equals a
replay's scoreboard exactly (or a date line agrees). Otherwise nothing is saved.
Nothing but your own results and numbers is stored.
"""
import json
import re
from datetime import datetime, timedelta

from . import tanks

# Column centres as a fraction of the window width, measured on a 16:9 window.
COLUMNS = (0.746, 0.791, 0.836, 0.881, 0.935)  # damage, assist, blocked, kills, xp
UNCLAIMED_SHIFT = -0.045  # rows whose XP isn't claimed yet draw the stats one column left
TOLERANCE = 0.02
FIELDS = ("damage", "assist", "blocked", "kills", "xp")
DATE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{2})[,.]?\s*([\dSIlOB]{1,2})[:.]([\dSIlOB]{2})\s*([AP])", re.I)
MAPS = ("Core", "Divide", "Expanse", "Fields", "Ravine", "Scorch", "Wind Valley")
DIGITS = str.maketrans("SIlOB", "51100")


def _result(text):
    t = re.sub(r"[^A-Z]", "", text.upper())
    if len(t) >= 5 and (t.startswith("VICTOR") or t[1:6] == "ICTOR"):
        return "win"
    if len(t) >= 5 and (t.startswith("DEFEA") or t[1:5] == "EFEA"):
        return "loss"
    return None


def _close(a, b, most=1):
    return len(a) == len(b) and sum(x != y for x, y in zip(a, b)) <= most


def _tank(text):
    """Codename for an OCR'd display name, allowing a letter of noise."""
    t = re.sub(r"[^A-Z]", "", text.upper())
    if len(t) < 3:
        return None
    best = None
    for code, name in tanks.DISPLAY.items():
        n = re.sub(r"[^A-Z]", "", name.upper())
        if t == n:
            return code
        if _close(t, n):
            best = code
    return best


def _map(text):
    """A map name at the start of an OCR'd line, allowing a letter of noise per word."""
    words = re.sub(r"[^A-Z ]", " ", text.upper()).split()
    for name in MAPS:
        want = name.upper().split()
        if len(words) >= len(want) and all(_close(w, n) for w, n in zip(words, want)):
            return name
    return None


def _number(text):
    t = text.strip().upper().replace("XP", "").replace(" ", "")
    if t in ("-", "–", "—", "_"):
        return 0
    t = t.replace("O", "0")
    if not re.fullmatch(r"\d{1,3}([.,]\d{3})*|\d+", t):
        return None
    return int(re.sub(r"[.,]", "", t))


def _date(text):
    """(when, map) from a 'FIELDS · 12/17/26, 5:30 PM' line; OCR often reads 1 as 3
    in the day and S/B for 5/0 in the time, so those are repaired."""
    found = DATE.search(text)
    if not found:
        return None, None
    month, day, year, hour, minute, half = found.groups()
    hour, minute = hour.translate(DIGITS), minute.translate(DIGITS)
    if int(day) > 31 and day.startswith("3"):
        day = "1" + day[1:]
    try:
        hour = int(hour) % 12 + (12 if half.upper() == "P" else 0)
        when = datetime(2000 + int(year), int(month), int(day), hour, int(minute))
    except ValueError:
        return None, None
    return when, _map(text[:found.start()])


def parse(lines, width):
    """OCR lines [{text, x, y, w, h}] of one capture -> rows, top to bottom.
    Each row owns the band halfway to its neighbours: its date line sits just above
    the VICTORY/DEFEAT text, its numbers just below."""
    lines = [dict(l) for l in lines if l.get("text")]
    starts = sorted((l for l in lines if _result(l["text"]) and l["x"] < width * 0.45), key=lambda l: l["y"])
    mids = [l["y"] + l["h"] / 2 for l in starts]
    gaps = sorted(b - a for a, b in zip(mids, mids[1:]))
    spacing = gaps[len(gaps) // 2] if gaps else max((l["h"] for l in starts), default=30) * 2.6
    rows = []
    for i, head in enumerate(starts):
        top = (mids[i - 1] + mids[i]) / 2 if i else mids[i] - spacing / 2
        bottom = (mids[i] + mids[i + 1]) / 2 if i + 1 < len(starts) else mids[i] + spacing / 2
        band = [l for l in lines if top <= l["y"] + l["h"] / 2 < bottom and l is not head]
        below = [l for l in band if l["y"] > head["y"] and abs(l["x"] - head["x"]) < width * 0.03]
        tank = next((t for l in sorted(below, key=lambda l: l["y"]) if (t := _tank(l["text"]))), None)
        right = [l for l in band if l["x"] > width * 0.6]
        unclaimed = any("UNCLA" in l["text"].upper() or re.fullmatch(r"[\d.,]+\s*XP", l["text"].upper().strip()) for l in right)
        shift = UNCLAIMED_SHIFT if unclaimed else 0.0
        row = {"result": _result(head["text"]), "tank": tank, "ended_at": None, "map": None,
               **{f: None for f in FIELDS}}
        for l in sorted(right, key=lambda l: l["x"]):
            text = l["text"].upper()
            if unclaimed and text.replace(" ", "").endswith("XP") and _number(text) is not None:
                row["xp"] = _number(text)
                continue
            when, where = _date(l["text"])
            if when:
                row["ended_at"], row["map"] = when.isoformat(), where or row["map"]
                continue
            if l["y"] + l["h"] / 2 < head["y"] + head["h"] / 2 and (where := _map(l["text"])):
                row["map"] = where  # the map name OCR split off from its date
                continue
            value = _number(l["text"])
            if value is None or l["y"] + l["h"] / 2 < head["y"]:
                continue
            centre = (l["x"] + l["w"] / 2) / width
            for field, column in zip(FIELDS, COLUMNS):
                if field == "xp" and unclaimed:
                    continue
                if abs(centre - (column + (shift if field != "xp" else 0))) <= TOLERANCE and row[field] is None:
                    row[field] = value
                    break
        rows.append(row)
    return rows


def _known(db, me):
    """Your logged matches, newest first, with what the replay or log already says."""
    return [dict(r) for r in db.execute(
        "SELECT l.match_id, l.started_at, l.duration_s, l.map, l.tank, l.result AS log_result,"
        " (SELECT CASE WHEN w.winner IS NULL THEN NULL WHEN w.winner = p.team THEN 'win' ELSE 'loss' END"
        "    FROM match_winner w JOIN match_players p ON p.match_id = w.match_id AND p.steam_id = l.steam_id"
        "   WHERE w.match_id = l.match_id) AS replay_result,"
        " (SELECT p.damage FROM match_players p JOIN matches m ON m.match_id = p.match_id"
        "   WHERE p.match_id = l.match_id AND p.steam_id = l.steam_id AND m.status = 'complete') AS replay_damage"
        " FROM log_matches l WHERE l.steam_id = ? AND l.duration_s IS NOT NULL ORDER BY l.started_at DESC", (me,))]


def align(rows, known, at=None):
    """Which logged match each row is: [(row, match)] or [] when it isn't certain.
    at: when the screen was captured (local time), so later matches are ignored."""
    if not rows or not known:
        return []
    if at:
        known = [k for k in known if k["started_at"] <= at.isoformat()]
    checked = [r for r in rows if r["tank"]]
    if len(checked) < min(3, len(rows)):
        return []
    found = []
    for offset in range(len(known) - len(rows) + 1):
        window = known[offset:offset + len(rows)]
        ok, anchors = True, 0
        for row, match in zip(rows, window):
            if (row["tank"] and match["tank"] and row["tank"] != match["tank"]) or (
                    row["map"] and match["map"] and row["map"] != match["map"]):
                ok = False
                break
            said = match["replay_result"] or match["log_result"]
            if said and row["result"] and said != row["result"]:
                ok = False
                break
            if row["ended_at"] and match["duration_s"] is not None:
                ended = datetime.fromisoformat(match["started_at"]) + timedelta(seconds=match["duration_s"])
                gap = abs((datetime.fromisoformat(row["ended_at"]) - ended).total_seconds())
                if gap > 6 * 3600:  # a left-early match ends later than its log says, but not hours later
                    ok = False
                    break
                if gap <= 150 and (not row["map"] or row["map"] == match["map"]):
                    anchors += 1
            if row["damage"] is not None and match["replay_damage"] is not None:
                if row["damage"] == match["replay_damage"]:
                    anchors += 1
                elif row["damage"] < match["replay_damage"]:
                    ok = False  # the final total can't be below what the full replay counted
                    break
        if ok and anchors:
            found.append(list(zip(rows, window)))
    return found[0] if len(found) == 1 else []


def save(store, me, rows, at=None):
    """Tie rows to matches and store their results. Returns how many rows were saved."""
    pairs = align(rows, _known(store.db, me), at)
    saved = 0
    with store.db:
        for row, match in pairs:
            if not row["result"]:
                continue
            store.db.execute(
                "INSERT INTO battles VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(match_id) DO UPDATE SET"
                " result=excluded.result, damage=COALESCE(excluded.damage, damage), assist=COALESCE(excluded.assist, assist),"
                " blocked=COALESCE(excluded.blocked, blocked), kills=COALESCE(excluded.kills, kills), xp=COALESCE(excluded.xp, xp)",
                (match["match_id"], me, row["result"], row["damage"], row["assist"], row["blocked"], row["kills"], row["xp"]))
            saved += 1
    return saved


# A past match's scoreboard. Clicking a row on the Battles page opens it, and Tyr's log
# names that match's id just before ("LogTemp: MatchId: <id>"), so the desktop app knows
# exactly which match the picture shows: no lining rows up by order. Only the result is
# taken for now; the text is also kept (in the data folder, never shared) so the rest of
# the scoreboard can be read once its layout is known.
MATCH_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def scoreboard_result(lines):
    """'win' or 'loss' when every result word on the screen agrees, else None."""
    found = {r for r in (_result(l["text"]) for l in lines) if r}
    return found.pop() if len(found) == 1 else None


def save_scoreboard(store, me, match_id, lines, keep_dir=None):
    """Store the result of the match whose scoreboard is shown. Returns the result saved."""
    if not MATCH_ID.match(match_id or ""):
        return None
    known = store.db.execute("SELECT 1 FROM log_matches WHERE match_id=? UNION SELECT 1 FROM matches WHERE match_id=?",
                             (match_id, match_id)).fetchone()
    if keep_dir is not None:
        keep_dir.mkdir(parents=True, exist_ok=True)
        (keep_dir / f"{match_id}.json").write_text(json.dumps(lines), encoding="utf-8")
    result = scoreboard_result(lines)
    if not known or not result:
        return None
    with store.db:
        store.db.execute(
            "INSERT INTO battles (match_id, steam_id, result) VALUES (?,?,?)"
            " ON CONFLICT(match_id) DO UPDATE SET result=excluded.result", (match_id, me, result))
    return result
