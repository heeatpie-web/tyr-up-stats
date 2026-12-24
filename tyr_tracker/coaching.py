"""After one match: what to do next time, from this match compared with your own
replays. Each line says what it rests on, and a weak pattern says nothing."""
from . import analytics, cockpit, insights, tanks
from .analytics import square

ENOUGH_MIN = 3  # minutes of tank time in a square before it counts as known ground


def _neighbours(name):
    """Squares next to a minimap square like "F4" (letters are rows, numbers columns)."""
    row, col = name[0], int(name[1:])
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            if dr or dc:
                r, c = chr(ord(row) + dr), col + dc
                if "A" <= r <= "Z" and c >= 1:
                    yield f"{r}{c}"


def thirds(found):
    """Damage you dealt and took in each third of the match. Exact when the replay has
    your running totals; otherwise None (the hit-based guess stays an estimate)."""
    series = found["review"].get("my_stats_over_time") or []
    end = found["duration_s"]
    if len(series) < 2 or not end:
        return None

    def at(t, key):
        value = 0
        for point in series:
            if point["t"] > t:
                break
            value = point[key] or 0
        return value

    edges = [0, end / 3, 2 * end / 3, float("inf")]
    return [{"dealt": at(b, "damage") - at(a, "damage"), "taken": at(b, "damage_taken") - at(a, "damage_taken")}
            for a, b in zip(edges, edges[1:])]


def advice(db, me, found, fit):
    """Up to three short lines: [{text, tone}]."""
    mine = next((p for p in found["players"] if p["me"]), None)
    review = found.get("review") or {}
    s = review.get("me")
    if not mine or not s:
        return []
    out = []
    row = db.execute("SELECT tank FROM match_players WHERE match_id = ? AND steam_id = ?", (found["match_id"], me)).fetchone()
    codename = row["tank"] if row else None
    tank = mine.get("tank") or "your tank"

    # 1. Where you died, against how that square goes for this tank in your replays.
    death = next((d for d in found["deaths"] if d["victim"] == mine["name"] and d["x"] is not None), None)
    if death and fit and codename:
        where = square(death["x"], death["y"], fit)
        ground = {q["square"]: q for q in analytics.positions(db, me, found["map"], codename, fit)["squares"]}
        here = ground.get(where)
        better = [ground[n] for n in _neighbours(where or "A1") if n in ground and ground[n]["minutes"] >= ENOUGH_MIN]
        better = [q for q in better if not here or q["net_per_min"] > here["net_per_min"]]
        if where and better:
            best = max(better, key=lambda q: q["net_per_min"])
            out.append({"tone": "warn", "text": f"You died in {where}. Next door, {best['square']} has gone better for {tank} in your replays "
                                                 f"({best['net_per_min']:+,} damage a minute dealt minus taken, over {best['minutes']:g} min of tank time)."})
        elif where and here and here["deaths"] >= 2:
            out.append({"tone": "warn", "text": f"You died in {where}, where {tank} has died {here['deaths']} times in your replays."})

    # 2. Distance from the team, against your own record near and far from it.
    gap = s.get("ally_gap_at_death_m") if s.get("died") else s.get("ally_gap_m")
    if gap is not None and gap > cockpit.FAR:
        team = cockpit.team_play(db, me, analytics.all_games(db, me))
        close, far = (team or {}).get("close") or {}, (team or {}).get("far") or {}
        if close.get("games", 0) >= ENOUGH_MIN and close.get("mid") is not None and far.get("mid") is not None and close["mid"] > far["mid"]:
            out.append({"tone": "warn", "text": f"You were {round(gap)} m from the nearest teammate{' when you died' if s.get('died') else ' on average'}. "
                                                 f"You win about {round(close['mid'] * 100)}% within {cockpit.CLOSE} m ({close['games']} games) "
                                                 f"and {round(far['mid'] * 100)}% beyond {cockpit.FAR} m ({far['games']} games)."})
        else:
            out.append({"tone": "info", "text": f"You were {round(gap)} m from the nearest teammate{' when you died' if s.get('died') else ' on average'}; staying closer lets them trade for you."})

    # 3. When your damage came, from the exact running totals.
    split = thirds(found)
    if split:
        dealt = sum(t["dealt"] for t in split)
        early = [f for f in review.get("fights") or [] if f["start"] < found["duration_s"] / 3 - 20]
        if dealt and split[0]["dealt"] == 0 and early and s.get("alive", 0) > found["duration_s"] / 3:
            out.append({"tone": "info", "text": f"A fight started at {int(early[0]['start'] // 60)}:{int(early[0]['start'] % 60):02d} in {early[0]['square'] or 'the open'}, "
                                                 "but you dealt no damage in the opening third. Getting an angle on the first fight helps your team take it."})
        elif s.get("died") and s.get("lasted_after_first_hit") is not None and s["lasted_after_first_hit"] < 30:
            out.append({"tone": "warn", "text": f"You lasted {round(s['lasted_after_first_hit'])} s after the first hit on you. Backing off to cover when the first shell lands keeps you in the fight."})
    # 4. Holistic 3D shell trajectory, elevation, armor-angle and clip coaching.
    sa = found.get("shot_analysis") or {}
    for line in (sa.get("insights") or [])[:2]:
        if len(out) < 4:
            out.append({"tone": "info", "text": line})
    out += _fallback(db, me, found, fit, mine, s, codename, tank, len(out))
    return out[:4]


def _clock(t):
    return f"{int(t // 60)}:{int(t % 60):02d}"


def _where_at(track, t):
    """Your position at time t, from the track's nearest earlier point."""
    point = None
    for p in track:
        if p[0] > t:
            break
        point = p
    return point


def _share_in(track, name, fit):
    """Share of your recorded time spent in one map square."""
    if not track:
        return 0.0
    inside = sum(1 for _, x, y in track if square(x, y, fit) == name)
    return inside / len(track)


def _role_in(fight, mine, review, fit):
    """Second sentences for a fight, from what you did in it: how far you were, what
    you dealt, and which enemy tanks did the damage."""
    start, end = fight["start"], fight["end"]
    here = _where_at(mine.get("track") or [], start)
    gap = round(((here[1] - fight["x"]) ** 2 + (here[2] - fight["y"]) ** 2) ** 0.5 / 100) if here else None
    window = [h for h in review.get("hits") or [] if start <= h["t"] <= end]
    dealt = sum(h["amount"] for h in window if h["source"] == mine["name"])
    against = {}
    for h in window:
        if h["team"] == mine["team"] and h.get("source_tank"):
            against[h["source_tank"]] = against.get(h["source_tank"], 0) + h["amount"]
    top = [t for t, _ in sorted(against.items(), key=lambda kv: -kv[1])[:2]]
    who = f" Your team took most of its damage there from {' and '.join(top)}." if top else ""
    if gap is not None and gap > 150:
        lost = f"You were about {gap} m away when it started; joining it sooner, or pulling back with your team, keeps fights even.{who}"
        won = f"You were about {gap} m away when it started, so your team won it without you; arriving earlier makes wins like that safer."
    elif dealt:
        lost = f"You were in it and dealt {dealt:,} damage there.{who}"
        won = f"You were in it and dealt {dealt:,} damage there."
    else:
        lost = f"You were close but dealt no damage there; an angle on that fight would have helped.{who}"
        won = "You were close but dealt no damage there; finding a shot in fights like that adds up."
    return {"lost": lost, "won": won}


def _fallback(db, me, found, fit, mine, s, codename, tank, have):
    """Lines that always have something to say, used to fill up to two lines: the
    fight that decided it, who hurt you most and from how far, and the best known
    ground for this tank on this map."""
    if have >= 2:
        return []
    review, extra, won = found.get("review") or {}, [], found.get("result") == "win"
    fights = review.get("fights") or []
    if fights:
        key = (lambda f: f["killed"] - f["lost"]) if won else (lambda f: f["lost"] - f["killed"])
        fight = max(fights, key=lambda f: (key(f), f["taken"] + f["dealt"]))
        where = fight["square"] or "the open"
        role = _role_in(fight, mine, review, fit)
        if won and fight["killed"] > fight["lost"] and not (have and fight["start"] < found["duration_s"] / 3):
            extra.append({"tone": "good", "text": f"Your team won the fight at {_clock(fight['start'])} in {where}, "
                                                  f"{fight['killed']} kills for {fight['lost']}. {role['won']}"})
        elif not won and fight["lost"] > fight["killed"]:
            extra.append({"tone": "warn", "text": f"The fight at {_clock(fight['start'])} in {where} cost your team {fight['lost']} tank{'s' if fight['lost'] != 1 else ''} for "
                                                  f"{fight['killed']}. {role['lost']}"})
    if not won and s.get("taken_by"):
        who, amount = s["taken_by"][0]
        share = amount / max(1, sum(a for _, a in s["taken_by"]))
        hits = sorted(h["range"] for h in review.get("hits") or [] if h["victim"] == mine["name"] and h.get("source_tank") == who and h.get("range"))
        far = f", usually from about {round(hits[len(hits) // 2] / 100)} m" if hits else ""
        if share >= 0.3:
            middle = hits[len(hits) // 2] / 100 if hits else None
            how = ("It hit you from long range, so breaking its line of sight beats trading shots with it."
                   if middle and middle > 120 else
                   "It got close, so keep your distance from it unless a teammate is with you."
                   if middle and middle < 50 else
                   "Keeping a rock or ridge between you and it would have saved most of that.")
            extra.append({"tone": "info", "text": f"{who} did {round(share * 100)}% of the damage you took{far}. {how}"})
    if fit and codename and len(extra) + have < 2:
        ground = [q for q in analytics.positions(db, me, found["map"], codename, fit)["squares"] if q["minutes"] >= ENOUGH_MIN]
        if ground:
            best = max(ground, key=lambda q: q["net_per_min"])
            spent = _share_in(mine.get("track") or [], best["square"], fit)
            # Only worth saying when you didn't already play there this match.
            if spent < 0.15:
                extra.append({"tone": "info", "text": f"On {found['map']}, {tank} has done best around {best['square']} in your replays "
                                                      f"({best['net_per_min']:+,} damage a minute over {best['minutes']:g} min); "
                                                      f"you spent {round(spent * 100)}% of this match there."})
    if not extra and won and not have:
        extra.append({"tone": "good", "text": "Nothing stood out against your usual pattern. Keep doing this."})
    return extra[:2 - have]


def _my_replays(db, me, tank=None, result=None):
    only = analytics.result_ids(db, me, result)
    rows = db.execute(
        f"SELECT m.match_id, m.map FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
        f" WHERE {analytics.REAL_MATCH} AND m.replay_sha256 IS NOT NULL AND (? IS NULL OR p.tank = ?) ORDER BY m.started_at DESC",
        (me, tank or None, tank or None)).fetchall()
    return [r for r in rows if only is None or r["match_id"] in only]


def heat_maps(db, me, tank=None, result=None):
    """Maps with replays for this filter: [{map, games, deaths}], most games first."""
    out = {}
    died = {r[0] for r in db.execute("SELECT d.match_id FROM deaths d JOIN match_players p ON p.match_id = d.match_id AND p.name = d.victim WHERE p.steam_id = ?", (me,))}
    for r in _my_replays(db, me, tank, result):
        row = out.setdefault(r["map"], {"map": r["map"], "games": 0, "deaths": 0})
        row["games"] += 1
        row["deaths"] += r["match_id"] in died
    return sorted(out.values(), key=lambda r: (-r["games"], r["map"]))


def death_summary(db, me, tank=None, result=None):
    """Your deaths across every map: when in the match, to which tank, how far from the team."""
    phases = {"Opening third": 0, "Middle third": 0, "Last third": 0}
    killers, gaps, gap_values, deaths = {}, {"Within 60 m": 0, "60-120 m": 0, "Over 120 m": 0}, [], 0
    for r in _my_replays(db, me, tank, result):
        found = analytics.match(db, me, r["match_id"], shared=True)
        s = (found or {}).get("review", {}).get("me") or {}
        if not s.get("died"):
            continue
        deaths += 1
        end = found["duration_s"] or 1
        phases[list(phases)[min(2, int(3 * s["alive"] / end))]] += 1
        if s.get("killer_tank"):
            killers[s["killer_tank"]] = killers.get(s["killer_tank"], 0) + 1
        gap = s.get("ally_gap_at_death_m")
        if gap is None:
            gaps["Unknown"] = gaps.get("Unknown", 0) + 1
        else:
            gap_values.append(gap)
            gaps["Within 60 m" if gap < cockpit.CLOSE else "Over 120 m" if gap > cockpit.FAR else "60-120 m"] += 1
    return {"deaths": deaths,
            "by_phase": [{"name": k, "deaths": v} for k, v in phases.items()],
            "by_killer": [{"tank": k, "name": k, "deaths": v} for k, v in sorted(killers.items(), key=lambda kv: -kv[1])],
            "by_gap": [{"name": k, "deaths": v} for k, v in gaps.items()] if gap_values else None,
            "avg_gap_m": round(sum(gap_values) / len(gap_values)) if gap_values else None}


def match_compare(db, me, match_id):
    """Your figures in one match against the winners of the same tank in your replays
    (insights.tank_compare picks the group: this tank on this map, this tank, or its
    class): {tank, rows}. Each row: {key, label, unit, better, scope, you, winners, losers,
    side, thin}; side says whether you were below, inside or above the winners' middle half."""
    rows = insights.cross_rows(db)
    mine = next((r for r in rows if r["match_id"] == match_id and me and r["steam_id"] == me), None)
    if not mine or not mine["tank"]:
        return None
    out = []
    for m in insights.tank_compare(db, me, mine["tank"], mine["map"]):
        value = mine["metrics"].get(m["key"])
        w = m["winners"]
        if value is None or w["low"] is None:  # shares pooled over games have no per-match range
            continue
        side = "below" if value < w["low"] else "above" if value > w["high"] else "inside"
        out.append({**{k: m[k] for k in ("key", "label", "unit", "better", "scope", "winners", "losers", "thin")},
                    "you": value, "side": side})
    return {"tank": tanks.display_name(mine["tank"]), "map": mine["map"], "rows": out}
