"""Personal feedback: your own numbers as facts, and the notes somebody wrote from them.

`python -m tyr_tracker coach` prints the facts. Whoever writes the notes (an AI model, when you ask for
it) sees only those lines: tanks, maps and numbers, never a player's name, a Steam ID, a match id or a
date. `python -m tyr_tracker coach --save notes.json` keeps notes in data/coach/, which is not in git.
One match at a time: `coach --next 3` prints the facts of your newest matches without notes, each under a
label like match-1a2b3c, and `coach --save notes.json --match match-1a2b3c` keeps the notes for that one.
A note must say which facts it rests on, and a number that isn't in them is refused, so a note can be
wrong about what a number means but not about the number.
"""
import hashlib
import json
import re
import statistics
from datetime import datetime

from . import analytics, coaching, insights, shots, tanks

LEAST = 8           # games or shots before something is a fact worth telling
RECENT = 40         # matches in "lately", against the ones before
TONES = ("good", "work", "watch")
MOST_NOTES, MOST_TEXT = 12, 700
MOST_FOR_MATCH = 4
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


def label_of(match_id):
    """A match's name for the notes: always the same, and it says nothing about who played or when."""
    return f"match-{hashlib.sha256(match_id.encode()).hexdigest()[:6]}"


def played(db, me):
    """Your matches with a replay, newest first: [{match_id, label, tank, map, won}]."""
    have = {r[0] for r in db.execute("SELECT match_id FROM match_extra")}
    games = sorted((g for g in analytics.all_games(db, me) if g["started_at"] and g["match_id"] in have), key=lambda g: g["started_at"], reverse=True)
    return [{"match_id": g["match_id"], "label": label_of(g["match_id"]), "tank": tanks.display_name(g["tank"]), "map": g["map"], "won": g["won"]} for g in games]


def waiting(db, me, data_dir):
    """The ones of those that have no notes yet."""
    done = {f.stem for f in (data_dir / "coach" / "matches").glob("match-*.json")}
    return [g for g in played(db, me) if g["label"] not in done]


def _clock(t):
    return f"{int(t) // 60}:{int(t) % 60:02d}"


def _count(n, one, many=None):
    return f"{n} {one if n == 1 else many or one + 's'}"


def match_facts(found, compare, games):
    """[{id, text}] about one match, as /api/match gives it (`found`): tanks, squares, times and numbers, never a name.

    Ids starting with "usual." are about your other matches: a note may lean on them but must also cite this match."""
    out, me = [], next((p for p in found["players"] if p.get("me")), None)
    if not me:
        return out
    review, tel = found.get("review") or {}, found.get("telemetry") or {}
    mine, tank = review.get("me") or {}, me["tank"]
    tank_of = {p["name"]: p["tank"] for p in found["players"]}

    def add(key, text):
        out.append({"id": key, "text": text})
    winner = found.get("winning_team")
    known = winner is not None and me.get("team") is not None
    mates = [p for p in found["players"] if p["team"] == me["team"]]
    add("match", f"{tank} on {found['map']}, {'result unknown' if not known else 'won' if winner == me['team'] else 'lost'}, {_clock(found['duration_s'])} long" if found.get("duration_s") else f"{tank} on {found['map']}")
    add("teams", f"Your team: {', '.join(sorted(p['tank'] for p in mates if p['tank']))}. Enemy team: {', '.join(sorted(p['tank'] for p in found['players'] if p['team'] != me['team'] and p['tank']))}")
    names = (("damage", "damage"), ("assist", "assist"), ("blocked", "blocked"), ("damage_taken", "damage taken"), ("kills", "kills"))
    got = [f"{label} {me[key]}" for key, label in names if me.get(key) is not None]
    if got:
        add("you", "You: " + ", ".join(got))
    if me.get("damage") is not None and all(p.get("damage") is not None for p in mates) and len(mates) > 1:
        add("place", f"Your damage was number {1 + sum(p['damage'] > me['damage'] for p in mates)} of {len(mates)} on your team")
    same = [g for g in games if g["tank"] == me.get("code", tank) or tanks.display_name(g["tank"]) == tank]
    if len(same) >= LEAST:
        add("usual.tank", f"All your {tank} matches: {_line(same)}")
    if mine.get("died"):
        gap = mine.get("ally_gap_at_death_m")
        add("death", f"You were destroyed at {_clock(mine['alive'])}" + (f" by {mine['killer_tank']}" if mine.get("killer_tank") else "") + (f", nearest teammate {round(gap)} m away" if gap is not None else ""))
    elif mine:
        add("death", "You were not destroyed")
    if mine.get("first_hit") is not None:
        add("first", f"First hit on you at {_clock(mine['first_hit'])}" + (f"; you lasted {round(mine['lasted_after_first_hit'])} seconds after it" if mine.get("died") and mine.get("lasted_after_first_hit") is not None else ""))
    if mine.get("taken_by"):
        add("taken_by", "Damage on you, likely source: " + ", ".join(f"{t} {round(n)}" for t, n in mine["taken_by"][:6]))
    if mine.get("travelled_m") is not None:
        add("moved", f"You drove {round(mine['travelled_m'])} m")
    if mine.get("died"):   # what the last half minute looked like
        last = [h for h in review.get("hits") or () if h["victim"] == me["name"] and 0 <= mine["alive"] - h["t"] <= 30]
        if last:
            by = {}
            for h in last:
                by[h.get("source_tank") or "an unseen tank"] = by.get(h.get("source_tank") or "an unseen tank", 0) + (h["amount"] or 0)
            add("end", f"Last 30 seconds before that: {_count(len(last), 'hit')} for {round(sum(by.values()))} damage from {', '.join(f'{t} {round(n)}' for t, n in sorted(by.items(), key=lambda kv: -kv[1]))}")
    where = found.get("breakdown") or {}
    for q in (where.get("squares") or ())[:4]:
        add(f"square.{q['square']}", f"In square {q['square']}: {q['seconds']} seconds, {round(q['dealt'])} damage dealt, {round(q['taken'])} taken")
    for i, (third, name) in enumerate(zip(where.get("thirds") or (), ("Opening", "Middle", "Last"))):
        add(f"third.{i + 1}", f"{name} third of the match: {round(third['dealt'])} damage dealt, {round(third['taken'])} taken")
    if (where.get("ranges") or {}).get("dealt") and where["ranges"].get("taken"):
        add("ranges", f"Middle distance of your hits {where['ranges']['dealt']} m, of hits on you {where['ranges']['taken']} m")
    for i, f in enumerate(review.get("fights") or (), 1):
        gone = bool(mine.get("died") and mine["alive"] < f["start"])
        add(f"fight.{i}", f"Fight {i}, {_clock(f['start'])} to {_clock(f['end'])}" + (f" around {f['square']}" if f.get("square") else "") + f": your team lost {f['lost']} and destroyed {f['killed']}, dealt {round(f['dealt'])} and took {round(f['taken'])}" + ("; you were already out" if gone else ""))
    shot = found.get("shot_analysis") or {}
    for key, name, words in (("you", "Your shells", ("hit", "bounced", "missed")), ("incoming_you", "Shells at you", ("hit", "bounced", "missed"))):
        s = shot.get(key)
        if s and s["fired"]:
            add(f"shells.{'out' if key == 'you' else 'in'}", f"{name}: {s['fired']} fired, {s['hits']} {words[0]}, {s['bounces']} {words[1]}, {s['misses']} {words[2]}, average distance {round(s['avg_dist_m'])} m")
    log = tel.get("cue_log") or {}
    if me["name"] in (log.get("players") or ()):
        i = log["players"].index(me["name"])
        broke = [(t, k[1].lower()) for t, who, tag in log["ev"] if who == i and (k := shots.KNOCKED.fullmatch(log["tags"][tag]))]
        if broke:
            add("knocked", "Your parts knocked out: " + ", ".join(f"{k} at {_clock(t)}" for t, k in broke[:10]))
    for d in found.get("deaths") or ():
        if tank_of.get(d["victim"]) and d["victim"] != me["name"] and any(p["name"] == d["victim"] for p in mates):
            add(f"mate.{_clock(d['t'])}", f"Teammate {tank_of[d['victim']]} destroyed at {_clock(d['t'])}")
    for m in (compare or {}).get("rows") or ():
        # Only where you were outside what winners do; the distance to your team always, since so much hangs on it.
        if m.get("you") is not None and m["winners"]["n"] >= LEAST and m["key"] != "spots_pm" and (m.get("side") in ("above", "below") or m["key"] == "ally_m"):
            more = " (more means you fired more)" if m["key"] == "reload_share" else ""
            add(f"compare.{m['key']}", f"{m['label']}{more}: you {_show(m['unit'], m['you'])}; winners in this tank usually {_show(m['unit'], m['winners']['low'])} to {_show(m['unit'], m['winners']['high'])}, middle {_show(m['unit'], m['winners']['mid'])}; losers' middle {_show(m['unit'], m['losers']['mid'])}" + ("; few matches, so weak" if m.get("thin") else ""))
    seen, unique = set(), []
    for f in out:   # two teammates can go in the same second
        while f["id"] in seen:
            f = {**f, "id": f["id"] + "b"}
        seen.add(f["id"])
        unique.append(f)
    return unique


def check_match(notes, known, names=()):
    """check(), and for one match: at most four notes, each resting on something that happened in it."""
    wrong = check(notes, known, names)
    if isinstance(notes, list):
        if len(notes) > MOST_FOR_MATCH:
            wrong.append(f"One match gets at most {MOST_FOR_MATCH} notes.")
        for i, note in enumerate(notes, 1):
            cites = note.get("cites") if isinstance(note, dict) else None
            if isinstance(cites, list) and cites and all(str(c).startswith("usual.") or c in ("match", "teams") for c in cites):
                wrong.append(f"Note {i} must cite something that happened in this match.")
    return wrong


def _names(db):
    return {r["name"] for r in db.execute("SELECT DISTINCT name FROM match_players WHERE name IS NOT NULL")}


def save_match(db, me, data_dir, label, known, notes):
    """Keep one match's notes. Raises ValueError, saying why, if any can't be shown."""
    wrong = check_match(notes, known, _names(db))
    if wrong:
        raise ValueError("\n".join(wrong))
    by_id = {f["id"]: f["text"] for f in known}
    kept = {"made": datetime.now().isoformat(timespec="minutes"), "me": me,
            "notes": [{**{k: n[k].strip() for k in ("title", "text", "try", "tone")}, "facts": [by_id[c] for c in n["cites"]]} for n in notes]}
    file = data_dir / "coach" / "matches" / f"{label}.json"
    file.parent.mkdir(parents=True, exist_ok=True)
    part = file.with_suffix(".part")
    part.write_text(json.dumps(kept, ensure_ascii=False, indent=1), encoding="utf-8")
    part.replace(file)
    return kept


def for_match(me, data_dir, match_id):
    """The notes kept for one match, or None."""
    try:
        kept = json.loads((data_dir / "coach" / "matches" / f"{label_of(match_id)}.json").read_text(encoding="utf-8")) if data_dir else None
        return kept if kept and kept.pop("me") == me else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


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
    wrong = check(notes, known, _names(db))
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
