"""Long, plain-English match summary generated strictly from recorded match events.

Every number, name, timestamp, class mix, height delta, fight outcome and spotting figure
comes straight from the match dict — nothing is invented or guessed. Unknown fields are
skipped cleanly instead of filled in with assumptions.
"""
from collections import Counter

from . import gamedata, tanks


def _clock(seconds):
    if seconds is None:
        return "an unknown time"
    s = max(0, int(seconds))  # floor, like the page's clock
    return f"{s // 60}:{s % 60:02d}"


def _num(v):
    return f"{round(v):,}"


def _pct(part, whole):
    if not whole:
        return None
    return round(100 * part / whole)


def _who(name, me_name, pmap):
    if not name:
        return "an unknown player"
    p = pmap.get(name)
    tank = p["tank"] if p and p.get("tank") else "Unknown"
    if me_name and name == me_name:
        return f"you ({tank})"
    return f"{name} ({tank})"


def _class_of(tank_name, catalog_tanks):
    for info in catalog_tanks.values():
        if info.get("name") == tank_name:
            return info.get("class")
    return None


def _comp_counts(players, catalog_tanks):
    c = Counter(_class_of(p.get("tank"), catalog_tanks) for p in players)
    if None in c:
        return None
    return c["Light"], c["Medium"], c["Heavy"]


def _orient_at(ori_list, t, tol=1.5):
    """Height (m) of the sample nearest to `t`, or None when none lies within `tol` seconds
    (samples are 0.5 s apart; a gap means the tank was not recorded then)."""
    if not ori_list or t is None:
        return None
    best = None
    for row in ori_list:
        if len(row) < 4 or row[3] is None:
            continue
        gap = abs(row[0] - t)
        if best is None or gap < best[0]:
            best = (gap, row[3])
        elif row[0] > t:
            break
    return best[1] if best and best[0] <= tol else None


AIR_M = 3.5   # metres above the tank's own lowest point nearby that count as airborne (as the 3D view)


def _airborne(ori_list, t, z, tank):
    """True when the tank was off the ground at `t`: Ikarus always flies; a ground tank is
    airborne (a jump, or flying off a ledge) when it sits AIR_M above its lowest height both
    in the 3 s before and in the 3 s after: a peak. Driving down or up a slope drops on one
    side only, so it never counts."""
    if tank == _FLYER:
        return True
    rows = [row for row in ori_list or () if len(row) >= 4 and row[3] is not None]
    before = [row[3] for row in rows if t - 3.0 <= row[0] < t]
    after = [row[3] for row in rows if t < row[0] <= t + 3.0]
    return bool(before) and bool(after) and z - min(before) > AIR_M and z - min(after) > AIR_M


def _real_disconnects(match, pmap, dur):
    """Disconnects that really cost a team a tank. The replay logs a 'disconnected' state for
    players at the first second (before the match starts) and when the match ends, so those
    are ignored, as are players who were already dead."""
    phase = (match.get("review") or {}).get("phase_start") or 0
    lo = max(5.0, phase)
    hi = dur - 15.0 if dur else None
    out = []
    for d in (match.get("telemetry") or {}).get("disconnects") or ():
        t = d.get("t")
        if d.get("alive") is not True or t is None or d.get("player") not in pmap:
            continue
        if t < lo or (hi is not None and t > hi):
            continue
        out.append(d)
    return out


def _damage_totals(players):
    return (
        sum(p.get("damage") or 0 for p in players),
        sum(p.get("blocked") or 0 for p in players),
        sum(p.get("assist") or 0 for p in players),
        sum(p.get("kills") or 0 for p in players),
    )


def _outcome_word(match):
    res = match.get("result")
    if res == "win":
        return "win"
    if res == "loss":
        return "loss"
    if "result" in match:  # analytics.match() sets it from the match_winner view; None means unknown
        return "unknown"
    wt = match.get("winning_team")
    me = next((p for p in match.get("players") or () if p.get("me")), None)
    if wt in (0, 1) and me and me.get("team") in (0, 1):
        return "win" if wt == me["team"] else "loss"
    return "unknown"


_FLYER = "Ikarus"


def _vertical_summary(match, me_name, pmap):
    tel = match.get("telemetry") or {}
    oris = tel.get("orientations") or {}
    hits = (match.get("review") or {}).get("hits") or ()
    high = level = low = air = air_on = 0
    dz_vals = []
    biggest = None
    for h in hits:
        src, vic = h.get("source"), h.get("victim")
        if not isinstance(src, str) or not isinstance(vic, str) or h.get("t") is None:
            continue
        sz = _orient_at(oris.get(src), h["t"])
        vz = _orient_at(oris.get(vic), h["t"])
        if sz is None or vz is None:
            continue
        # Airborne movement is real (jumps, ledges, Ikarus), but height in the air is not
        # high ground: count those hits on their own instead of mixing them in.
        if _airborne(oris.get(src), h["t"], sz, pmap.get(src, {}).get("tank")):
            if me_name and src == me_name:
                air += 1
            continue
        if _airborne(oris.get(vic), h["t"], vz, pmap.get(vic, {}).get("tank")):
            if me_name and src == me_name:
                air_on += 1
            continue
        dz = round(sz - vz, 1)
        if biggest is None or abs(dz) > abs(biggest[0]):
            biggest = (dz, src, vic, h["t"])
        if me_name and src == me_name:
            dz_vals.append(dz)
            if dz > 2:
                high += 1
            elif dz < -2:
                low += 1
            else:
                level += 1
    avg = round(sum(dz_vals) / len(dz_vals), 1) if dz_vals else None
    return {"high": high, "level": level, "low": low, "n": len(dz_vals), "avg": avg, "biggest": biggest,
            "air": air, "air_on": air_on}


def _neutral(match, players):
    """Report for a replay where no player is marked as you: no sides, no win or loss."""
    dur = match.get("duration_s") or 0
    map_name = match.get("map") or "this map"
    t0 = [p for p in players if p.get("team") == 0]
    t1 = [p for p in players if p.get("team") == 1]
    headline = f"Match on {map_name} in {_clock(dur)} \u2014 no player in this replay is marked as you, so no win or loss is given."
    paras = [f"{len(players)} player{'s' if len(players) != 1 else ''} were recorded ({len(t0)} on team 1, {len(t1)} on team 2)."]
    wt = match.get("winning_team")
    if wt in (0, 1):
        paras.append(f"The replay's scoreboard says team {wt + 1} won.")
    sections = [
        {"title": "Why the match ended this way", "paragraphs": paras},
        {"title": "Your match in focus", "paragraphs": ["No active player matched a tank in this replay, so there is nothing personal to report."]},
        {"title": "Standout good plays", "items": []},
        {"title": "Costly mistakes & bad plays", "items": []},
        {"title": "Turning points & key fights", "items": []},
        {"title": "How to improve next match", "tips": ["Review the zoomed replay with Aim lines and Depth map on to spot the earliest moment you took unreturned damage, and tighten that peek."]},
    ]
    words = len(headline.split()) + sum(len(p.split()) for s in sections for p in (s.get("paragraphs") or ()))
    return {"headline": headline, "sections": sections, "word_count": words}


def build(match, tips_list=()):
    """Return a rich, structured plain-English report for one match dict."""
    players = match.get("players") or []
    pmap = {p["name"]: p for p in players}
    me = next((p for p in players if p.get("me")), None)
    if not me:
        return _neutral(match, players)
    me_name = me["name"]
    my_team = me.get("team")
    if my_team not in (0, 1):
        return _neutral(match, players)
    allies = [p for p in players if p.get("team") == my_team]
    enemies = [p for p in players if p.get("team") not in (None, my_team)]
    deaths = sorted(match.get("deaths") or (), key=lambda d: d.get("t") or 0)
    rev = match.get("review") or {}
    you = rev.get("me") or {}
    fights = sorted(rev.get("fights") or (), key=lambda f: f.get("start") or 0)
    tel = match.get("telemetry") or {}
    spotting = tel.get("spotting") or {}
    sp_players = spotting.get("players") or {}
    cues = tel.get("cues") or {}
    blocked_evs = tel.get("blocked_events") or ()
    zones = tel.get("zones") or ()
    captures = [z for z in (tel.get("capture") or ()) if (z.get("max_points") or 0) > 0]
    dur = match.get("duration_s") or 0
    map_name = match.get("map") or "this map"
    outcome = _outcome_word(match)
    stopped = match.get("status") == "no_scoreboard"
    cat_tanks = gamedata.catalog().get("tanks") or {}

    a_dmg, a_blk, a_ast, a_k = _damage_totals(allies)
    e_dmg, e_blk, e_ast, e_k = _damage_totals(enemies)
    a_comp = _comp_counts(allies, cat_tanks)
    e_comp = _comp_counts(enemies, cat_tanks)
    dcs = _real_disconnects(match, pmap, dur)
    a_deaths = sum(1 for d in deaths if pmap.get(d.get("victim"), {}).get("team") == my_team)
    e_deaths = sum(1 for d in deaths if pmap.get(d.get("victim"), {}).get("team") not in (None, my_team))

    # ---------- Headline ----------
    dmg_gap = a_dmg - e_dmg
    res_word = "Victory" if outcome == "win" else "Defeat" if outcome == "loss" else "Unfinished match" if stopped else "Match"
    have_dmg = any(p.get("damage") is not None for p in players)
    facts = []
    if have_dmg:
        facts.append(f"damage {_num(a_dmg)} for your team vs. {_num(e_dmg)} for the enemy")
    if deaths:
        facts.append(f"tanks lost {a_deaths} vs. {e_deaths}")
    fact_txt = (" (" + ", ".join(facts) + ")") if facts else ""
    if stopped:
        if outcome in ("win", "loss"):
            reason = f"you {'won' if outcome == 'win' else 'lost'}, but the replay ended early at {_clock(dur)}{fact_txt}"
        else:
            reason = f"the replay ended at {_clock(dur)} before the final scoreboard, so the result is not known{fact_txt}"
    elif outcome in ("win", "loss"):
        reason = f"you {'won' if outcome == 'win' else 'lost'}{fact_txt}"
    else:
        reason = f"the result is not recorded{fact_txt}"
    headline = f"{res_word} on {map_name} in {_clock(dur)} — {reason}."

    # ---------- Section 1: Why the match ended this way ----------
    why_paras = []
    p1 = (f"This match on {map_name} ran {_clock(dur)}"
          + (f" ({match['mode']})" if match.get("mode") else "")
          + (f" and ended in a {outcome}." if outcome in ("win", "loss")
             else f" and stopped at {_clock(dur)} without a final replay scoreboard." if stopped
             else " and the winner was not recorded."))
    if a_dmg or e_dmg:
        p1 += (f" Across the scoreboard, your team dealt {_num(a_dmg)} damage, blocked {_num(a_blk)}, and earned {_num(a_ast)} assist points "
               f"with {e_deaths} {'enemy' if e_deaths == 1 else 'enemies'} destroyed. The enemy team answered with {_num(e_dmg)} damage, {_num(e_blk)} blocked, and {_num(e_ast)} assist points, "
               f"taking down {a_deaths} of your tanks.")
        if abs(dmg_gap) >= 1200:
            leader = "Your team" if dmg_gap > 0 else "The enemy team"
            p1 += f" {leader} out-damaged the other side by {_num(abs(dmg_gap))}."
    why_paras.append(p1)

    if a_comp and e_comp:
        al, am, ah = a_comp
        el_, em, eh = e_comp
        comp_line = f"Lineups: your side brought {al} Light, {am} Medium, and {ah} Heavy tanks against {el_} Light, {em} Medium, and {eh} Heavy tanks."
        if ah > eh:
            comp_line += f" You had {ah - eh} more Heavy tank{'s' if ah - eh > 1 else ''}."
        elif eh > ah:
            comp_line += f" The enemy carried {eh - ah} more Heavy tank{'s' if eh - ah > 1 else ''}."
        else:
            comp_line += " Both sides brought the same number of Heavy tanks."
        why_paras.append(comp_line)

    # First blood + tempo by thirds
    tempo_bits = []
    if deaths:
        fb = deaths[0]
        fb_side = "your team" if pmap.get(fb["victim"], {}).get("team") == my_team else "the enemy team"
        who_fb = (f"{_who(fb['killer'], me_name, pmap)} knocked out {_who(fb['victim'], me_name, pmap)}"
                  if fb.get("killer") else f"{_who(fb['victim'], me_name, pmap)} was destroyed")
        tempo_bits.append(
            f"First blood came at {_clock(fb['t'])}, when {who_fb}. "
            + ("That put your team a tank down first." if fb_side == "your team" else "That put the enemy a tank down first.")
        )
    bd = match.get("breakdown") or {}
    thirds = bd.get("thirds") or []
    if len(thirds) == 3 and any((x.get("taken") or 0) or (x.get("dealt") or 0) for x in thirds):
        names = ("opening", "middle", "closing")
        t_parts = []
        gone = you.get("alive") if you.get("died") and you.get("alive") is not None else None
        for i, (nm_t, x) in enumerate(zip(names, thirds)):
            if gone is not None and dur and gone <= dur * i / 3:
                t_parts.append(f"{nm_t} (already destroyed)")
            elif x.get("dealt") is not None and x.get("taken") is not None:
                t_parts.append(f"{nm_t} ({_num(x['dealt'])} dealt / {_num(x['taken'])} taken)")
        if t_parts:
            tempo_bits.append("Your personal damage pace across the match thirds was " + ", ".join(t_parts) + ".")
    if zones:
        z_label = {"heal": "heal", "ammo": "ammo", "ability": "energy"}
        z_cnt = Counter(z.get("kind") for z in zones)
        z_txt = ", ".join(f"{v} {z_label.get(k, k)}" for k, v in z_cnt.most_common())
        tempo_bits.append(f"Teams triggered {len(zones)} supply zone{'s' if len(zones) != 1 else ''} ({z_txt}).")
    if blocked_evs:
        tempo_bits.append(f"{len(blocked_evs)} bounced or blocked shot{'s' if len(blocked_evs) != 1 else ''} {'was' if len(blocked_evs) == 1 else 'were'} recorded across the lobby.")
    if captures:
        # A zone's points are the other team's progress on that base; one without a team is team 0's.
        ours = max((z["max_points"] for z in captures if (z.get("team") or 0) != my_team), default=0)
        theirs = max((z["max_points"] for z in captures if (z.get("team") or 0) == my_team), default=0)
        got = [f"your team got the enemy base to {min(ours, 100)}%"] if ours else []
        got += [f"the enemy team got yours to {min(theirs, 100)}%"] if theirs else []
        text = " and ".join(got)
        tempo_bits.append(f"{text[0].upper()}{text[1:]}" + (", which ended the match." if max(ours, theirs) >= 100 else " (100% ends the match)."))
    if dcs:
        dc_names = ", ".join(_who(d.get("player"), me_name, pmap) for d in dcs[:4])
        tempo_bits.append(f"The replay logged {len(dcs)} player{'s' if len(dcs) != 1 else ''} dropping off while still alive mid-match ({dc_names}).")
    if tempo_bits:
        why_paras.append(" ".join(tempo_bits))
    if match.get("result_note"):
        why_paras.append(match["result_note"])

    # ---------- Section 2: Your match in focus ----------
    you_paras = []
    vert = _vertical_summary(match, me_name, pmap)
    if me:
        dmg_share = _pct(me.get("damage") or 0, a_dmg)
        all_known = all(p.get("damage") is not None for p in allies)
        ranked = sorted(allies, key=lambda p: p.get("damage") or 0, reverse=True)
        rank = next((i + 1 for i, p in enumerate(ranked) if p.get("me")), None) if all_known else None
        stat_bits = []
        if me.get("damage") is not None:
            stat_bits.append(f"{_num(me['damage'])} damage dealt"
                             + (f" (#{rank} on your team, {dmg_share}% of your side's total)" if rank and a_dmg else ""))
        if me.get("kills") is not None:
            stat_bits.append(f"{_num(me['kills'])} kill{'s' if me['kills'] != 1 else ''}")
        if me.get("blocked") is not None:
            stat_bits.append(f"{_num(me['blocked'])} blocked")
        if me.get("assist") is not None:
            stat_bits.append(f"{_num(me['assist'])} spotting assist")
        yp1 = f"Driving your {me['tank']}, " + (("you finished with " + ", ".join(stat_bits) + ".") if stat_bits else "your final stats were not recorded.")
        if you.get("died"):
            yp1 += f" You stayed alive until {_clock(you.get('alive'))}"
            yp1 += f" before being destroyed by {_who(you.get('killer'), me_name, pmap)}." if you.get("killer") else " before being destroyed."
            if you.get("lasted_after_first_hit") is not None:
                yp1 += f" Once you took your first hit at {_clock(you.get('first_hit'))}, you held on for {round(you['lasted_after_first_hit'], 1)} s."
        else:
            yp1 += (f" You were still alive when the replay ended at {_clock(dur)}." if stopped
                    else f" You survived the full {_clock(dur)} match.")
        if you.get("travelled_m") is not None:
            yp1 += f" You covered about {_num(you['travelled_m'])} m across the map"
            if you.get("ally_gap_m") is not None:
                yp1 += f" and averaged {round(you['ally_gap_m'])} m from your nearest teammate"
                if you.get("died") and you.get("ally_gap_at_death_m") is not None:
                    yp1 += f" ({round(you['ally_gap_at_death_m'])} m away when you went down)."
                else:
                    yp1 += "."
            else:
                yp1 += "."
        if you.get("taken_by"):
            seen = [(tank, val) for tank, val in you["taken_by"] if tank and tank != "Unseen"][:3]
            if seen:
                tb = ", ".join(f"{tank} ({_num(val)})" for tank, val in seen)
                yp1 += f" Most of the damage you took likely came from {tb} (matched by who was in range)."
        you_paras.append(yp1)

        sp_me = sp_players.get(me_name) or {}
        comp_me = (cues.get("component_triggers") or {}).get(me_name) or {}
        my_fires = sum(1 for _, n in (cues.get("fires") or ()) if n == me_name)
        yp2_bits = []
        if my_fires:
            yp2_bits.append(f"The replay captured {my_fires} direct firing cue{'s' if my_fires != 1 else ''} from your gun.")
        if sp_me.get("spots") or sp_me.get("damage_assist") or sp_me.get("zone_assist"):
            n_sp = sp_me.get("spots") or 0
            yp2_bits.append(
                f"On the vision side, you are estimated to have spotted {n_sp} {'enemy' if n_sp == 1 else 'enemies'}, "
                f"set up {_num(sp_me.get('assisted_damage') or 0)} ally damage"
                + (f", and earned {_num(sp_me['zone_assist'])} assist from supply zone captures." if sp_me.get("zone_assist") else ".")
            )
        if comp_me:
            ct = ", ".join(f"{gamedata.part_name(None, 'component', k) or k} ({v}×)" for k, v in comp_me.items())
            yp2_bits.append(f"Your active component cues fired for {ct}.")
        if vert["n"] >= 2:
            yp2_bits.append(
                f"Elevation also shaped your shots: across {vert['n']} hits attributed to you (the attacker is inferred from who was in range), you fired from high ground {vert['high']} time{'s' if vert['high'] != 1 else ''}, "
                f"level ground {vert['level']}, and uphill {vert['low']} (average height difference {'+' if vert['avg'] >= 0 else ''}{vert['avg']} m)."
            )
        if vert["air"] or vert["air_on"]:
            bits = []
            if vert["air"]:
                bits.append(f"{vert['air']} while you were airborne")
            if vert["air_on"]:
                bits.append(f"{vert['air_on']} on a target in the air")
            yp2_bits.append(f"Hits from or into the air are counted apart from ground height: {' and '.join(bits)}.")
        sa = match.get("shot_analysis") or {}
        if sa.get("total"):
            ov = sa.get("overall") or {}
            b_kind = f"{sa['exact_blocked']} matched directly to the shell" if sa.get("exact_blocked") else "estimated"
            yp2_bits.append(
                f"Across {sa['total']} tracked shells ({sa.get('has_3d', 0)} with 3D trajectory): "
                f"{ov.get('hits', 0)} connected, {ov.get('bounces', 0)} bounced/blocked ({b_kind}), and {ov.get('misses', 0)} missed."
            )
            if sa.get("over_miss_count"):
                yp2_bits.append(f"{sa['over_miss_count']} misses flew 3 m+ over or under a nearby tank in 3D.")
            if (sa.get("mines") or {}).get("count"):
                yp2_bits.append(f"{sa['mines']['count']} Sentinel mines were tracked on the map.")
            if (sa.get("missiles") or {}).get("count"):
                yp2_bits.append(f"{sa['missiles']['count']} homing missiles were tracked.")
        ab = match.get("ability_impact") or {}
        if ab.get("siege"):
            s_shots = sum(e.get("shots") or 0 for e in ab["siege"])
            s_hits = sum(e.get("hits") or 0 for e in ab["siege"])
            s_dmg = sum(e.get("total_damage") or 0 for e in ab["siege"])
            if s_shots:
                yp2_bits.append(f"Arbalest Siege shots went {s_hits}/{s_shots} for {_num(s_dmg)} total damage.")
        if ab.get("mines"):
            m_dep = sum(e.get("deployed") or 0 for e in ab["mines"])
            m_hits = sum(e.get("est_hits") or 0 for e in ab["mines"])
            m_dmg = sum(e.get("est_damage") or 0 for e in ab["mines"])
            if m_dep:
                yp2_bits.append(f"Fortis deployed {m_dep} mines (estimated {m_hits} hit{'s' if m_hits != 1 else ''}, {_num(m_dmg)} damage).")
        if ab.get("terrapin"):
            t_casts = sum(e.get("casts") or 0 for e in ab["terrapin"])
            t_sec = round(sum(e.get("total_active_s") or 0 for e in ab["terrapin"]), 1)
            t_early = sum(e.get("broken_early") or 0 for e in ab["terrapin"])
            t_dmg = sum(e.get("damage_taken_active") or 0 for e in ab["terrapin"])
            if t_casts:
                early_txt = f", {t_early} broken early" if t_early else ""
                yp2_bits.append(f"Terrapin Armored Shell ran {t_casts} time{'s' if t_casts != 1 else ''} for {t_sec} s total{early_txt} ({_num(t_dmg)} HP lost while active).")
        if yp2_bits:
            you_paras.append(" ".join(yp2_bits))
    else:
        you_paras.append("No active player matched a tank in this replay, so individual highlights cover both teams evenly.")

    # ---------- Section 3: Standout good plays ----------
    good = []
    if me:
        dmg_share = _pct(me.get("damage") or 0, a_dmg) or 0
        if (me.get("damage") or 0) > 0 and dmg_share >= 20:
            good.append({"who": "You", "text": f"Carried heavy offensive weight on your {me['tank']} with {_num(me['damage'])} damage ({dmg_share}% of your team's total output)."})
        if (me.get("kills") or 0) >= 2:
            good.append({"who": "You", "text": f"Converted opportunities into {me['kills']} eliminations, helping thin out the enemy gun count."})
        if (me.get("blocked") or 0) >= 500:
            good.append({"who": "You", "text": f"Absorbed {_num(me['blocked'])} damage with your armor, buying valuable time and HP for your teammates."})
        if not you.get("died") and not stopped and (me.get("damage") or 0) >= 800:
            good.append({"who": "You", "text": "Stayed alive through the entire match while keeping steady damage flowing — consistent survival pays off in late fights."})
        if vert["n"] >= 4 and vert["high"] >= 2 and vert["high"] > vert["low"] * 1.4:
            good.append({"who": "You", "text": f"Controlled high ground effectively, landing {vert['high']} hits from above versus only {vert['low']} uphill."})
        if (sp_players.get(me_name) or {}).get("spots", 0) >= 3:
            good.append({"who": "You", "text": f"Opened up the map with an estimated {sp_players[me_name]['spots']} enemy spots for your team."})

    # Top performers across both teams
    for side_label, group, total_dmg in (("Your team", allies, a_dmg), ("Enemy team", enemies, e_dmg)):
        if not group:
            continue
        top_dmg = max(group, key=lambda p: p.get("damage") or 0)
        if (top_dmg.get("damage") or 0) > 0 and not top_dmg.get("me"):
            sh = _pct(top_dmg["damage"], total_dmg)
            good.append({"who": f"{top_dmg['name']} ({top_dmg['tank']})", "text": f"{side_label}'s damage leader with {_num(top_dmg['damage'])} dealt" + (f" ({sh}% of team damage)" if sh else "") + f" and {top_dmg.get('kills') or 0} kill{'s' if (top_dmg.get('kills') or 0) != 1 else ''}."})
        top_blk = max(group, key=lambda p: p.get("blocked") or 0)
        if (top_blk.get("blocked") or 0) >= 700 and not top_blk.get("me"):
            good.append({"who": f"{top_blk['name']} ({top_blk['tank']})", "text": f"Anchored the armor line for {side_label.lower()}, blocking {_num(top_blk['blocked'])} incoming damage."})
        top_ast = max(group, key=lambda p: p.get("assist") or 0)
        if (top_ast.get("assist") or 0) >= 600 and not top_ast.get("me"):
            sp_est = (sp_players.get(top_ast["name"]) or {}).get("spots")
            who_sp = ("enemy" if sp_est == 1 else "enemies") if side_label == "Your team" else "of your tanks"
            extra_s = f" (about {sp_est} {who_sp} spotted)" if sp_est else ""
            good.append({"who": f"{top_ast['name']} ({top_ast['tank']})", "text": f"Top enabler for {side_label.lower()} with {_num(top_ast['assist'])} spotting assist{extra_s}."})

    for f in fights:
        if f.get("killed", 0) >= 2 and f["killed"] > f.get("lost", 0):
            where = f" in {f['square']}" if f.get("square") else ""
            good.append({"who": "Your team", "text": f"Won the fight at {_clock(f['start'])}–{_clock(f['end'])}{where}, trading {f['killed']} knockouts for {f['lost']} ({_num(f.get('dealt') or 0)} dealt vs. {_num(f.get('taken') or 0)} taken)."})

    # ---------- Section 4: Costly mistakes & bad plays ----------
    bad = []
    if me:
        avg_ally = (a_dmg / len(allies)) if allies else 0
        if you.get("died") and dur > 60 and you.get("alive") is not None and you["alive"] < dur * 0.42:
            bad.append({"who": "You", "text": f"Destroyed early at {_clock(you['alive'])} (under halfway through the match), so your {me['tank']} was out for the rest of the match."})
        if you.get("died") and max(you.get("ally_gap_m") or 0, you.get("ally_gap_at_death_m") or 0) > 120:
            death_gap = you.get("ally_gap_at_death_m")
            if death_gap is not None and death_gap > 120:
                bad.append({"who": "You", "text": f"Caught separated when you died ({round(death_gap)} m from your nearest teammate, vs. {round(you.get('ally_gap_m') or 0)} m match average), where allies are slow to help."})
            else:
                bad.append({"who": "You", "text": f"Played isolated at times (averaging {round(you['ally_gap_m'])} m from your nearest teammate), which leaves allies slow to help."})
        if not stopped and me.get("damage") is not None and (me.get("damage") or 0) < avg_ally * 0.55 and avg_ally >= 600:
            bad.append({"who": "You", "text": f"Output lagged behind your team's pace ({_num(me['damage'])} vs. {_num(avg_ally)} team average), so you contributed less than a typical teammate."})
        if you.get("died") and you.get("lasted_after_first_hit") is not None and you["lasted_after_first_hit"] < 8 and dur >= 90:
            bad.append({"who": "You", "text": f"Went down quickly: only {round(you['lasted_after_first_hit'], 1)} s between your first hit and being destroyed."})
        if not stopped and me.get("damage") is not None and (me.get("damage_taken") or 0) > max(600, me["damage"] * 2.1):
            bad.append({"who": "You", "text": f"Took {_num(me['damage_taken'])} damage for only {_num(me['damage'])} dealt (over twice what you dealt back)."})
        if vert["n"] >= 4 and vert["low"] >= 2 and vert["low"] > vert["high"] * 1.4:
            bad.append({"who": "You", "text": f"Spent too many exchanges shooting uphill ({vert['low']} hits from low ground vs. {vert['high']} from above), exposing more armor to downward fire."})
        if not stopped and me.get("assist") == 0 and dur >= 120:
            bad.append({"who": "You", "text": "Finished with 0 spotting assist."})

    # Teammates who went down early with little damage (skip unrecorded damage; an enemy
    # dying early is not a mistake of yours)
    for p in sorted(allies, key=lambda x: (x.get("damage") or 0)):
        if p.get("me") or p.get("damage") is None:
            continue
        side_group = [x for x in allies if x.get("damage") is not None]
        avg_s = (sum(x["damage"] for x in side_group) / len(side_group)) if side_group else 0
        if avg_s >= 700 and p["damage"] < avg_s * 0.35 and any(d.get("victim") == p["name"] for d in deaths):
            d_t = next(d.get("t") or 0 for d in deaths if d.get("victim") == p["name"])
            if d_t < dur * 0.65:
                bad.append({"who": f"{p['name']} ({p['tank']})", "text": f"Ally went down at {_clock(d_t)} with only {_num(p['damage'])} damage dealt (well under team average {_num(avg_s)})."})
                if len([b for b in bad if b["who"] != "You"]) >= 4:
                    break

    for f in fights:
        if f.get("lost", 0) >= 2 and f["lost"] > f.get("killed", 0):
            where = f" in {f['square']}" if f.get("square") else ""
            bad.append({"who": "Your team", "text": f"Lost the skirmish at {_clock(f['start'])}–{_clock(f['end'])}{where}, giving up {f['lost']} tanks for {f['killed']} ({_num(f.get('taken') or 0)} taken vs. {_num(f.get('dealt') or 0)} dealt)."})

    for d in dcs[:3]:
        bad.append({"who": _who(d.get("player"), me_name, pmap), "text": f"Logged as disconnected while still alive at {_clock(d.get('t'))}."})

    # ---------- Section 5: Turning points & key fights ----------
    turns = []
    for f in sorted(fights, key=lambda x: (x.get("taken") or 0) + (x.get("dealt") or 0), reverse=True)[:5]:
        where = f" in {f['square']}" if f.get("square") else ""
        verdict = "your team won" if f.get("killed", 0) > f.get("lost", 0) else "the enemy won" if f.get("lost", 0) > f.get("killed", 0) else "even trade"
        turns.append({"t": _clock(f["start"]), "text": f"{_clock(f['start'])}–{_clock(f['end'])}{where}: {verdict} ({f.get('killed', 0)} killed vs. {f.get('lost', 0)} lost, {_num(f.get('dealt') or 0)} dealt / {_num(f.get('taken') or 0)} taken)."})
    if vert["biggest"]:
        dz, src, vic, bt = vert["biggest"]
        direction = "downhill" if dz > 0 else "uphill"
        turns.append({"t": _clock(bt), "text": f"Biggest height difference on a hit: {_who(src, me_name, pmap)} likely hit {_who(vic, me_name, pmap)} firing {direction} (height difference {'+' if dz > 0 else ''}{dz} m)."})
    if not turns and deaths:
        for d in deaths[:4]:
            txt = (f"{_who(d['killer'], me_name, pmap)} eliminated {_who(d['victim'], me_name, pmap)}."
                   if d.get("killer") else f"{_who(d['victim'], me_name, pmap)} was destroyed.")
            turns.append({"t": _clock(d["t"]), "text": txt})

    # ---------- Section 6: How to improve next match ----------
    advice = []
    if me:
        if you.get("died") and dur > 60 and you.get("alive") is not None and you["alive"] < dur * 0.45:
            advice.append("Slow down your opening route: keep cover between you and the main firing lanes until at least one enemy commits or reloads before peeking.")
        if max(you.get("ally_gap_m") or 0, you.get("ally_gap_at_death_m") or 0) > 110:
            advice.append("Tighten your teammate spacing (aim to stay within 60–100 m of an ally) so if you get focused, a teammate can immediately punish whoever peeks you.")
        if you.get("died") and you.get("lasted_after_first_hit") is not None and you["lasted_after_first_hit"] < 8 and dur >= 90:
            advice.append("When you take the first hit in a lane, pull back to cover immediately instead of re-peeking into multiple guns — staying alive resets the fight on your terms.")
        if me.get("damage") is not None and (me.get("damage_taken") or 0) > max(600, me["damage"] * 1.6):
            advice.append("Check your hull facing in the zoomed viewer after each hit: angle your thicker front armor toward the biggest threat instead of giving flat side shots.")
        if vert["n"] >= 3 and vert["low"] > vert["high"]:
            advice.append("Look for flatter or higher lanes on this map (toggle Depth map to see the warm high-ground ridges) rather than pushing straight uphill into defenders.")
        if a_comp and e_comp and a_comp[2] < e_comp[2]:
            advice.append("When your team has fewer Heavy tanks, avoid trading blows nose-to-nose — use spotting, flank angles, and focus-fire to isolate enemies instead.")
        if (me.get("assist") or 0) < 150 and dur >= 120:
            advice.append("Prioritize quick safe spotting peeks and ammo-zone captures early; both add team pressure without risking much HP.")
        if outcome == "loss" and fights and any(f.get("lost", 0) >= 2 and f["lost"] > f.get("killed", 0) for f in fights):
            advice.append("When a fight turns two tanks down, disengage and regroup on teammates rather than staying to trade one more shot.")
    for t in (tips_list or ())[:3]:
        txt = t["text"] if isinstance(t, dict) else str(t)
        if txt and txt not in advice:
            advice.append(txt)
    for line in ((match.get("shot_analysis") or {}).get("insights") or [])[:2]:
        if line not in advice:
            advice.append(line)
    if not advice:
        advice.append("Review the zoomed replay with Aim lines and Depth map on to spot the earliest moment you took unreturned damage, and tighten that peek.")

    sections = [
        {"title": "Why the match ended this way", "paragraphs": why_paras},
        {"title": "Your match in focus", "paragraphs": you_paras},
        {"title": "Standout good plays", "items": good[:8]},
        {"title": "Costly mistakes & bad plays", "items": bad[:8]},
        {"title": "Turning points & key fights", "items": turns[:6]},
        {"title": "How to improve next match", "tips": advice[:6]},
    ]
    words = len(headline.split())
    for sec in sections:
        for p in sec.get("paragraphs") or ():
            words += len(p.split())
        for it in sec.get("items") or ():
            words += len(it.get("who", "").split()) + len(it.get("t", "").split()) + len(it.get("text", "").split())
        for tp in sec.get("tips") or ():
            words += len(tp.split())
    return {"headline": headline, "sections": sections, "word_count": words}
