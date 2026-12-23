"""Personal feedback: your own numbers as facts, and the notes somebody wrote from them.

`python -m tyr_tracker coach` prints the facts. Whoever writes the notes (an AI model, when you ask for
it) sees only those lines: tanks, maps and numbers, never a player's name, a Steam ID, a match id or a
date. `python -m tyr_tracker coach --save notes.json` keeps notes in data/coach/, which is not in git.
A note must say which facts it rests on, and a number that isn't in them is refused, so a note can be
wrong about what a number means but not about the number.
"""
import json
import re
import statistics
from datetime import datetime

from . import analytics, coaching, insights, shots, tanks

LEAST = 8           # games or shots before something is a fact worth telling
RECENT = 40         # matches in "lately", against the ones before
TONES = ("good", "work", "watch")
MOST_NOTES, MOST_TEXT = 12, 700
NUMBER = re.compile(r"\d+(?:[.,:]\d+)*")


def _pct(v):
    return f"{round(v * 100)}%"


def _wins(rows):
    """Your record, as a range while some results are unknown."""
    s = analytics.summarise(rows)
    known = s["unknown"] == 0
    text = _pct(s["wins"] / len(rows)) if known else f"{_pct(s['low'])} to {_pct(s['high'])} ({s['unknown']} results unknown)"
    return f"won {s['wins']} of {len(rows)} matches, {text}"


def _middle(rows, key):
    got = [r[key] for r in rows if r.get(key) is not None]
    return round(statistics.median(got)) if got else None


def _line(rows):
    parts = [_wins(rows)]
    for key, name in (("damage", "damage"), ("assist", "assist"), ("blocked", "blocked"), ("damage_taken", "damage taken")):
        value = _middle(rows, key)
        if value is not None:
            parts.append(f"middle {name} {value}")
    return ", ".join(parts)


def _show(unit, v):
    if v is None:
        return "unknown"
    if unit == "share":
        return _pct(v)
    if unit == "clock":
        return f"{int(v) // 60}:{int(v) % 60:02d}"
    if unit == "m":
        return f"{round(v)} m"
    return f"{round(v, 2)}" if unit == "rate" else f"{round(v)}" + ("%" if unit == "pct" else "")


def facts(db, me):
    """[{id, text}]: what your matches say, a line each. Built only from the fields named here."""
    out = []

    def add(key, text):
        out.append({"id": key, "text": text})
    games = [g for g in analytics.all_games(db, me) if g["started_at"]]
    if len(games) < LEAST:
        return out
    games.sort(key=lambda g: g["started_at"])
    add("all", f"All matches: {_line(games)}")
    if len(games) >= RECENT * 2:
        add("lately", f"Last {RECENT} matches: {_line(games[-RECENT:])}")
        add("before", f"The {RECENT} matches before those: {_line(games[-RECENT * 2:-RECENT])}")

    def split(kind, key, name):
        groups = {}
        for g in games:
            groups.setdefault(g[key], []).append(g)
        for value, rows in sorted(groups.items(), key=lambda kv: -len(kv[1])):
            if value and len(rows) >= LEAST:
                add(f"{kind}.{value}", f"{name(value)}: {_line(rows)}")
    split("tank", "tank", tanks.display_name)
    split("map", "map", lambda m: f"On {m}")
    main = max({g["tank"] for g in games if g["tank"]}, key=lambda t: sum(g["tank"] == t for g in games), default=None)
    for name in sorted({g["map"] for g in games if g["map"]}):
        rows = [g for g in games if g["tank"] == main and g["map"] == name]
        if len(rows) >= LEAST:
            add(f"main.{name}", f"{tanks.display_name(main)} on {name}: {_line(rows)}")

    o = insights.everything(db, me)
    for key, label in (("after_win", "Straight after a win"), ("after_loss", "Straight after a loss"), ("first_three", "First three matches of a session"), ("later", "Later in a session")):
        r = o["tilt"].get(key)
        if r and r["games"] >= LEAST:
            span = _pct(r["wins"] / r["games"]) if not r["unknown"] else f"{_pct(r['low'])} to {_pct(r['high'])}"
            add(f"session.{key}", f"{label}: won {r['wins']} of {r['games']}, {span}" + (f", average damage {round(r['damage'])}" if r["damage"] is not None else ""))
    h = o["habits"]
    if h and h.get("matches"):
        add("habits.life", f"Last {h['matches']} matches with a replay: destroyed in {h['died']}, in {h['died_alone']} of those with no teammate near")
        if h.get("fights"):
            add("habits.fights", f"In those, {h['fights']} team fights: {h['fights_ahead']} came out ahead for your team, {h['fights_behind']} behind")
        for side, label in (("ours", "your team"), ("theirs", "the enemy")):
            r = (h.get("first_kill") or {}).get(side)
            if r and r["games"] >= LEAST:
                add(f"habits.first.{side}", f"When {label} got the first kill: won {r['wins']} of {r['games']}" + (f" ({r['unknown']} results unknown)" if r["unknown"] else ""))
        if h.get("hit_range_won_m") and h.get("hit_range_lost_m"):
            add("habits.range", f"Middle distance of your hits: {h['hit_range_won_m']} m in wins, {h['hit_range_lost_m']} m in losses")

    d = coaching.death_summary(db, me)
    if d["deaths"] >= LEAST:
        add("deaths.when", f"{d['deaths']} times destroyed: " + ", ".join(f"{r['name'].lower()} of the match {r['deaths']}" for r in d["by_phase"]))
        add("deaths.gap", "Nearest teammate when destroyed: " + ", ".join(f"{r['name'].lower()} {r['deaths']}" for r in d["by_gap"]))
        add("deaths.by", "Destroyed most by: " + ", ".join(f"{r['name']} {r['deaths']}" for r in d["by_killer"][:6]))

    for t in insights.cross_match(db, me)["by_tank"]:
        if t["games"] < LEAST:
            continue
        for m in t["metrics"]:
            you, win, lose = m["you"], m["winners"], m["losers"]
            if m["key"] != "spots_pm" and m["shown"] and you["n"] >= LEAST:   # a middle of 0 or 1 says nothing
                add(f"compare.{t['tank']}.{m['key']}", f"{t['tank_name']}, {m['label'].lower()}: you {_show(m['unit'], you['mid'])} ({you['n']} matches), other players who won "
                    f"{_show(m['unit'], win['mid'])} ({win['n']}), who lost {_show(m['unit'], lose['mid'])} ({lose['n']})" + ("; few matches, so weak" if m["thin"] else ""))

    sides = shots.armor_summary(db, me)["perspectives"]
    for tank, s in sides["taken"].items():
        if s["n"] < 40:
            continue
        for c in s["cells"]:
            if c["hits"] + c["bounces"] >= 20:
                add(f"armor.{tank}.{c['part']}.{c['zone']}", f"Shells that hit your {tank} on the {c['part']} {c['zone'].lower()}: {c['hits']} went through, {c['bounces']} bounced")
        for r in [*s["by_angle"], *s["by_range"]]:
            if r["n"] >= 20:
                add(f"armor.{tank}.{r['key']}", f"Shells that hit your {tank}, {r['label'].lower()}: {r['hits']} went through, {r['bounces']} bounced")
    for tank, s in sorted(sides["fired"].items(), key=lambda kv: -kv[1]["n"]):
        if s["n"] >= 30:
            add(f"fired.{tank}", f"Your shells that hit {tank}: {s['hits']} went through, {s['bounces']} bounced")
    return out


def _numbers(text):
    return {n.replace(",", "") for n in NUMBER.findall(text)}


def check(notes, known, names=()):
    """What is wrong with these notes, a line each: nothing when they can be shown."""
    wrong, by_id = [], {f["id"]: f["text"] for f in known}
    if not isinstance(notes, list) or not 0 < len(notes) <= MOST_NOTES:
        return [f"There must be 1 to {MOST_NOTES} notes."]
    private = [n for n in names if n and len(n) > 2]
    for i, note in enumerate(notes, 1):
        if not isinstance(note, dict) or not all(isinstance(note.get(k), str) and note[k].strip() for k in ("title", "text", "try")):
            wrong.append(f"Note {i} needs a title, a text and something to try.")
            continue
        said, cites = " ".join(note[k] for k in ("title", "text", "try")), note.get("cites")
        if note.get("tone") not in TONES:
            wrong.append(f"Note {i}: tone must be one of {', '.join(TONES)}.")
        if len(said) > MOST_TEXT:
            wrong.append(f"Note {i} is too long.")
        if not isinstance(cites, list) or not cites or any(c not in by_id for c in cites):
            wrong.append(f"Note {i} must cite facts that exist.")
            continue
        extra = _numbers(said) - _numbers(" ".join(by_id[c] for c in cites))
        if extra:
            wrong.append(f"Note {i} has numbers that aren't in the facts it cites: {', '.join(sorted(extra))}.")
        rest = " ".join(by_id[c] for c in cites)
        if re.search(r"\d{15,}|[0-9a-f]{8}-[0-9a-f]{4}|https?://|@", said) or any(re.search(rf"(?<!\w){re.escape(n)}(?!\w)", said) and n not in rest for n in private):
            wrong.append(f"Note {i} has a player's name or an id in it.")
    return wrong


def _file(data_dir):
    return data_dir / "coach" / "latest.json"


def save(db, me, data_dir, notes):
    """Keep these notes with the facts they cite. Raises ValueError, saying why, if any can't be shown."""
    known = facts(db, me)
    names = {r["name"] for r in db.execute("SELECT DISTINCT name FROM match_players WHERE name IS NOT NULL")}
    wrong = check(notes, known, names)
    if wrong:
        raise ValueError("\n".join(wrong))
    by_id = {f["id"]: f["text"] for f in known}
    kept = {"made": datetime.now().isoformat(timespec="minutes"), "matches": len([g for g in analytics.all_games(db, me) if g["started_at"]]), "me": me,
            "notes": [{**{k: n[k].strip() for k in ("title", "text", "try", "tone")}, "facts": [by_id[c] for c in n["cites"]]} for n in notes]}
    file = _file(data_dir)
    file.parent.mkdir(parents=True, exist_ok=True)
    if file.exists():   # the ones before stay, by the day they were made
        file.replace(file.with_name(f"until-{datetime.now():%Y%m%d-%H%M%S}.json"))
    file.write_text(json.dumps(kept, ensure_ascii=False, indent=1), encoding="utf-8")
    return kept


def latest(db, me, data_dir):
    """The notes to show, and how many matches you've played since; None without any for this player."""
    try:
        kept = json.loads(_file(data_dir).read_text(encoding="utf-8")) if data_dir else None
        if not kept or kept.pop("me") != me:
            return None
        now = len([g for g in analytics.all_games(db, me) if g["started_at"]])
        return {**kept, "since": max(0, now - kept["matches"])}
    except (OSError, ValueError, KeyError, TypeError):
        return None
