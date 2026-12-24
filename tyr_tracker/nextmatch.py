"""Right after a match: the one thing to do differently in the next one.

Plain rules over what the replay shows, each with the number it rests on. The same rules run over the
matches before, and a rule that keeps coming back counts for more than a one-off."""
import sys
from datetime import datetime, timedelta

from . import analytics, casting, cockpit, shots

LAST = 5                       # matches looked at, the new one included
FRESH = timedelta(minutes=45)  # after this a match is no longer "just now"
SHELLS = 6                     # fewer shells than this say nothing about aim


def _clock(t):
    return f"{int(t // 60)}:{int(t % 60):02d}"


def rules(found, classified, use):
    """[{key, do, why, weight, at}] for one match, heaviest first; `at` is a moment worth watching."""
    s, out = (found.get("review") or {}).get("me") or {}, []

    def add(key, weight, do, why, at=None):
        out.append({"key": key, "do": do, "why": why, "weight": weight, "at": at})

    if s.get("died"):
        before = max(0, s["alive"] - 15)
        gap, lasted = s.get("ally_gap_at_death_m"), s.get("lasted_after_first_hit")
        if gap is not None and gap > cockpit.FAR:
            add("alone", 3, "Stay closer to a teammate", f"You died {gap} m from the nearest one.", before)
        if lasted is not None and lasted < 25:
            add("cover", 2.9, "Back into cover after the first hit", f"You lasted {round(lasted)} s after it.", before)
        elif s["alive"] < (found["duration_s"] or 0) * 0.4:
            add("early", 2.5, "Hold back at the start", f"You were out at {_clock(s['alive'])}, before 40% of the match had passed.", before)
    chances = ((use or {}).get("bubbles") or {}).get("chances") or []
    missed = [f for f in (use or {}).get("fights") or () if f["missed"]]
    if chances:
        c = max(chances, key=lambda c: c["damage"])
        add("bubble", 2 + min(1, c["damage"] / 800), f"Bubble the {c['tank']} that stays put" if len(chances) == 1 else "Bubble enemies that stay put",
            f"{c['tank']} held one spot at {_clock(c['start'])} and did {c['damage']:,} damage to your team, {c['range_m']} m away, with your bubble ready.", c["start"])
    elif missed and (len(missed) > 1 or missed[0]["ready_s"] >= 20):
        f = max(missed, key=lambda f: f["ready_s"])
        add("ability", 1.8, "Use your ability earlier in a fight", f"It sat ready for {round(f['ready_s'])} s in the fight at {_clock(f['start'])}.", f["start"])
    mine = [x for x in classified if x["me_fired"]]
    if len(mine) >= SHELLS:
        count = lambda how: sum(x["outcome"] == how for x in mine)
        if count("miss") / len(mine) >= 0.5:
            add("miss", 1.7, "Take surer shots", f"{count('miss')} of your {len(mine)} shells missed.")
        elif count("deflect") / len(mine) >= 0.4:
            add("bounce", 1.7, "Aim for softer armor", f"{count('deflect')} of your {len(mine)} shells bounced.")
    hurt = [x for x in classified if x["me_target"] and x["outcome"] == "hit" and x.get("zone")]
    exposed = [x for x in hurt if x["zone"] in ("Left side", "Right side", "Rear")]
    if len(hurt) >= 4 and len(exposed) / len(hurt) >= 0.6:
        add("side", 1.9, "Keep your front toward them", f"About {len(exposed)} of the {len(hurt)} shells that hurt you hit your side or rear.")
    return sorted(out, key=lambda r: -r["weight"])


def _of(db, me, game):
    """The rules for one of your matches, or [] when it can't be read."""
    try:
        found = analytics.match(db, me, game["match_id"], shared=True)
        name = next((p["name"] for p in found["players"] if p["me"]), None) if found else None
        if not name:
            return []
        main = db.execute("SELECT main_talent FROM match_players WHERE match_id = ? AND steam_id = ?", (game["match_id"], me)).fetchone()
        use = casting.of_player(found, name, game["tank"], main and main["main_talent"])
        if use and game["tank"] == "Slow":
            use = {**use, "bubbles": casting.bubbles(found, name, use, main and main["main_talent"])}
        return rules(found, shots.classify_match(found), use)
    except Exception as error:  # one odd replay must not cost you the notice
        print(f"next tip({game['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        return []


def tip(db, me, now=None):
    """{match_id, key, do, why, at, times, of} for the match you just finished, with key None when nothing
    stood out, or None when there is no fresh match with a replay."""
    games = analytics.all_games(db, me)
    if not games or not games[0]["detail"] or games[0].get("left"):
        return None
    ended = datetime.fromisoformat(games[0]["started_at"]).replace(tzinfo=None) + timedelta(seconds=games[0]["duration_s"] or 0)
    if (now or datetime.now()) - ended > FRESH:
        return None
    looked = [g for g in games if g["detail"] and not g.get("left")][:LAST]
    first, *before = [_of(db, me, g) for g in looked]
    times = lambda key: 1 + sum(any(r["key"] == key for r in rs) for rs in before)
    if not first:
        return {"match_id": games[0]["match_id"], "key": None, "do": "Nothing stood out to fix", "why": "Same again.", "at": None, "times": 0, "of": len(looked)}
    best = max(first, key=lambda r: r["weight"] + 0.6 * (times(r["key"]) - 1))
    return {"match_id": games[0]["match_id"], **{k: best[k] for k in ("key", "do", "why", "at")}, "times": times(best["key"]), "of": len(looked)}
