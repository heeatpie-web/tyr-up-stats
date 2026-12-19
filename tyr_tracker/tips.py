"""How to play each tank, reworded from public build posts in the Tyr Discord's
share-your-build forum (read December 2026). Ideas only: no names, no quotes.
Keys are the game's codenames, as in tanks.py."""

import sqlite3

from . import insights, tanks

SOURCE = "Reworded from build posts in the Tyr Discord, December 2026. Community advice, not checked against your matches."

TIPS = {
    "Slow": [  # Helio
        "Helio is at its best brawling: keep the front plate angled and wiggle so shells bounce, then fire back fast.",
        "Bubble size and duration trade off: a short, large bubble is a push tool, a long one holds an area.",
        "On energy builds, raise the bubble when you're about to gain energy from it (taking or bouncing shots, hitting enemies), and avoid using it under about 50 energy unless you need the cover right now.",
        "Bubbles stall flanks and pushes, so drop them where the enemy wants to drive. They do not heal you over time.",
        "Gun depression is poor. Pure damage builds suit flat maps such as Core and Wind Valley; on hilly maps fight from level ground.",
        "Safe components are Duplicator, Calibration Agitator and Adaptive Hardening. Quick Slot and Hot Chamber hit harder but punish missed shots.",
        "Players agree Helio depends on the map more than any other heavy: tight walls and corridors (Core) suit it, while wide-open ground like Divide leaves it outranged, especially against artillery.",
        "Helio cannot afford to be flanked. Stay with your team and keep enclosed ground at your back, because the bubble does little in the open.",
    ],
    "Blink": [  # Alecto
        "Blink is the tank: use it to reposition and dodge, and chain it with drifting for speed.",
        "Ability builds keep energy flowing by landing module hits; Shell Charger or Momentum Imparter with HE gives burst.",
        "Energy-scaling builds want you to stay above half energy.",
    ],
    "Vtol": [  # Ikarus
        "Hit and run: burst, break line of sight, and let your quick unspotting do the rest.",
        "Flight attacks get better as the match thins out. Kestrels are easy prey, and HE plus a ram finishes tanks on about 800 health.",
        "F turns jet into glide and F again ends the glide. Pull up with S before you hit the ground; missing a shot beats tracking yourself.",
        "Stall in the air above an enemy when it's safe for extra volleys.",
        "Alecto, Tempest and Ranger are the main threats. Stealth versions are weaker on Core and Scorch.",
        "Aim for modules: tracked enemies give your team easy damage and you easy assists.",
    ],
    "Drone": [  # Kestrel
        "Hunt isolated, slower tanks: go in, get out, and don't go too deep.",
        "Build speed before you peek and use several pieces of cover for short, fast exposures.",
        "Don't be afraid to cross the map to clean up a lone enemy on the other side.",
        "Scout builds keep drones up, stay unseen and let the heavy hitters deal damage, but still dive weakened enemies.",
        "Take the energy and ammo pickups early so the enemy doesn't get them, and keep snipers marked for your team.",
    ],
    "Stealth": [  # Phantom
        "Spot early and take potshots at tracks and modules, keeping the enemy lit for your team.",
        "Cloak to get into position and again to get out; energy builds can start with two charges.",
        "Play forward bushes early, poke, and leave as soon as someone closes in. Players over-chase Phantoms, so lead them into your team.",
        "Sitting at long range is weaker since the camouflage changes; move between angles instead.",
    ],
    "Vanguard": [  # Fuse
        "Use speed and stealth to take the best sightlines before anyone else: the hill on Ravine, the cliff bushes on Divide, the centre bush by the ship lake on Fields, the centre tree on Wind Valley.",
        "Gloms trap heal nodes or your own position, slow chasers so you can escape, and stack damage on heavies.",
        "An energy shell through a glom can pay back more energy than it costs.",
        "Your gun and stealth are still the main tools; fast reloads make peek-a-boo work.",
    ],
    "Seeker": [
        "Early on take a forward bush, peek and reverse into cover. Use slopes, since reverse speed is poor, and save health for later.",
        "Mid game, flank to sides and rear, pick off stragglers and tanks retreating on low health.",
        "Late game, keep moving so the enemy can't track you, and use the ping for information. Seeker is strong in a last 1v1.",
    ],
    "CanOpener": [  # Arbalest
        "A glass cannon: huge damage from range that even heavies respect, but slow, with a long reload, so it can't trade for long.",
        "Fire, then move. Light shells help against moving targets and to finish low-health tanks.",
        "Keep the siege shot to cripple something you need to escape from or get past.",
    ],
    "Bush": [  # Ark
        "Usually played from the back line or a quiet flank.",
        "Use the high-damage rounds while standing still and accuracy rounds while moving.",
        "Speed builds build up first, then pop up in unexpected places for a few shots and leave.",
    ],
    "Ranger": [
        "An aggressive skirmisher that can take a beating; win the light-tank fights for map control.",
        "Cheap-ability builds can build a ramp out of spawn to launch slow teammates such as Atlas and Terrapin forward.",
        "Track-repair healing builds reward you for getting tracked, so you can push harder.",
    ],
    "Wall": [  # Rook
        "Rook draws attention: take good positions, move when needed, and keep shooting.",
        "Walls lock down a position quickly; drop them mid-fight, and use high ground to spot enemy snipers.",
        "Energy builds can raise several walls in a row.",
    ],
    "Recall": [  # Tempest
        "Tempest dies fast once spotted, so play flanks and opportunistic angles.",
        "Pop out at short to medium range, start Recall, and empty the five-shot clip before it pulls you back.",
        "Aim for tracks from the flank, or one track hit and lower plates from the front.",
        "Accuracy is poor: accuracy shells or components help, and module damage bonuses stack well across the clip.",
    ],
    "Healer": [  # Valor
        "Track the target with an accurate shell, then follow up with HE; the damage you deal fills energy for heals.",
        "Valor's armour is forgiving: angle it and favour hull rotation.",
        "The heal cooldown, not energy, is usually the limit, so time heals for after the threat is dealt with.",
    ],
    "Deadeye": [  # Parallax
        "A clean-up tank for the middle and end of the match: hit distracted, isolated or reloading enemies, then rotate before you're in danger.",
        "Don't trade health early and don't be the first thing the enemy sees.",
        "Firing before reaching full height lets you shoot and drop back before return fire.",
        "Quick forward, slow in reverse: plan your exit before you commit.",
    ],
    "Sonar": [  # Atlas
        "Scan constantly and make sure your team can act on what you see.",
        "Agility, module repair speed and extra shells pay off more than energy income for most builds.",
        "Damage builds trade health for damage and roll over soft targets.",
    ],
    "Sentinel": [  # Tricera
        "Not a frontline brawler: play hull-down or at mid range, guard flanks and stop pushes.",
        "Don't aim far downwards for long; it exposes the weak top of the turret.",
        "Make each shot count on modules while taking space slowly.",
    ],
    "Terrapin": [
        "Slow, so speed builds help you actually join fights.",
        "Drifting helps you bounce shots and turn quickly to peek.",
        "Energy builds are close to unkillable in tight spaces. Without a shell source, ask a teammate to grab ammo.",
    ],
    "Ram": [  # Maul
        "Ram the corners of enemy tanks, not head on, so you keep your speed.",
        "Flank by driving past, swap to big shells, shoot, swap back and keep moving.",
        "On Scorch the ram keystones can be a trap: shoot more and don't overextend.",
    ],
    "Brawler": [  # Fortis
        "A strong sidescraper: show the side armour at an angle and make enemies waste shots.",
        "Mines are best laid at or near full energy; percentage damage components work well.",
        "Momentum shells suit long corridors such as those on Wind Valley and Core.",
    ],
    "Burn": [  # Pyre
        "Energy-focused builds can play from range with utility nodes. Pyre is new, so there's little shared advice yet.",
    ],
}

GENERAL = [
    "Track the enemy before the big hit: a tracked tank can't dodge the follow-up.",
    "Energy and ammo pickups matter early; taking them also denies them.",
]


def for_tank(codename):
    return TIPS.get(codename, [])


# --- Tips from your own replays -------------------------------------------------------
# Built from insights.cross_match: the other players in your replays, winners against
# losers of the same tank, and you against those winners. A tip needs CROSS_MIN player-games
# on each side, winners and losers that really differ, and you on the losers' side of the
# winners' middle half. Each says what it rests on.

DYNAMIC_SOURCE = ("From the other players in your own replays: the middle half of the winners on that tank, "
                  "against your own matches. Patterns, not proof of cause.")


def _fmt(value, unit):
    if value is None:
        return "?"
    if unit == "share":
        return f"{round(value * 100)}%"
    if unit == "clock":
        return f"{int(value // 60)}:{int(value % 60):02d}"
    if unit == "m":
        return f"{round(value)} m"
    if unit == "pct":
        return f"{round(value)}%"
    if unit == "rate":
        return f"{value:.2f}"
    return f"{round(value):,}"


def _range(s, unit):
    if s["low"] is None or s["high"] is None or _fmt(s["low"], unit) == _fmt(s["high"], unit):
        return _fmt(s["mid"], unit)
    return f"{_fmt(s['low'], unit)}–{_fmt(s['high'], unit)}"


def _apart(m):
    """Winners and losers differ enough to be worth a sentence."""
    w, l = m["winners"]["mid"], m["losers"]["mid"]
    if w is None or l is None:
        return False
    if m["unit"] == "share":
        return abs(w - l) >= 0.08
    return abs(w - l) >= 0.15 * max(abs(w), abs(l), 1)


def comparison_tip(m, tank_name):
    """One sentence for one comparison from insights.tank_compare, or None when it doesn't
    support advice: too few games, winners and losers alike, the data running against the
    usual advice, or you already inside the winners' middle half."""
    w, you, unit = m["winners"], m["you"], m["unit"]
    if not m["shown"] or m["better"] is None or not _apart(m) or you["n"] < 3 or you["mid"] is None:
        return None
    leans_up = w["mid"] > m["losers"]["mid"]
    if leans_up != (m["better"] == "higher"):
        return None
    edge = w["mid"] if w["low"] is None else w["low"] if leans_up else w["high"]
    if you["mid"] >= edge if leans_up else you["mid"] <= edge:
        return None
    winners = f"{_range(w, unit)} (middle half of {w['n']})" if w["low"] is not None else f"{_fmt(w['mid'], unit)} (n={w['n']})"
    return {"kind": ("state_" if m.get("group") == "states" else "") + m["key"], "tone": "info" if m["thin"] else "warn", "n": min(w["n"], m["losers"]["n"]), "thin": m["thin"],
            "text": f"{m['label']}: winners on {m['scope']} in your replays {winners}, losers {_fmt(m['losers']['mid'], unit)} "
                    f"(n={m['losers']['n']}). You on {tank_name}: {_fmt(you['mid'], unit)} over {you['n']} games."}


def leave_tip(leaves):
    stopped, total = leaves.get("stopped", 0), leaves.get("replays", 0)
    if not total or stopped < 2 or stopped / total < 0.1:
        return None
    lost = leaves.get("no_result", 0)
    return {"kind": "leave", "tone": "warn", "n": total, "thin": False,
            "text": f"{stopped} of your {total} replays stopped before the scoreboard"
                    f"{f', and {lost} of those have no result at all' if lost else ''}. "
                    "After you're destroyed, stay (or spectate) until the scoreboard: the replay then records the result, "
                    "the full stats and the rest of the match for every tank."}


def isolation_tip(iso, mine):
    close, far = iso.get("close") or {}, iso.get("isolated") or {}
    if not close.get("per_10_min") or far.get("per_10_min") is None or close["deaths"] + far["deaths"] < 10:
        return None
    if far["minutes"] < 10 or close["minutes"] < 10 or far["per_10_min"] < 1.3 * close["per_10_min"]:
        return None
    you = mine.get("isolated") or {}
    total = sum((mine.get(k) or {}).get("minutes", 0) for k in ("close", "between", "isolated"))
    yours = f" You spent {round(100 * you['minutes'] / total)}% of your recorded time over {NEAR_TEXT}." if total >= 5 else ""
    return {"kind": "isolation", "tone": "info", "n": close["deaths"] + far["deaths"], "thin": False,
            "text": f"In your replays, tanks over {NEAR_TEXT} from a teammate were destroyed {far['per_10_min']:g} times per 10 minutes there, "
                    f"against {close['per_10_min']:g} within 60 m ({far['minutes']:g} and {close['minutes']:g} tank-minutes).{yours}"}


NEAR_TEXT = "120 m"


def spotting_tip(cross, tank=None):
    """Spotting assist a minute against winners, when you trail the middle half of winners.
    Uses your tank's comparison when given a tank, else every tank."""
    pool = next((e["metrics"] for e in cross["by_tank"] if e["tank"] == tank), None) if tank else None
    pool = pool if pool is not None else cross["overall"]
    for key in ("assist_pm", "spots_pm"):
        m = next((x for x in pool if x["key"] == key and x["shown"]), None)
        if not m or not m["you"] or m["you"]["n"] < 5 or m["you"]["mid"] is None:
            continue
        w = m["winners"]
        if w["mid"] is None or w["low"] is None or m["you"]["mid"] >= w["low"] or w["mid"] <= 0:
            continue
        what = "spotting assist" if key == "assist_pm" else "enemies spotted (estimated)"
        scope = m.get("scope") or "every tank"
        return {"kind": f"spot_{key}", "tone": "info" if m["thin"] else "warn", "n": min(w["n"], m["losers"]["n"]), "thin": m["thin"],
                "text": f"Spotting: your {what} a minute is {_fmt(m['you']['mid'], 'num')} over {m['you']['n']} games, under the "
                        f"winners' middle half ({_fmt(w['low'], 'num')}-{_fmt(w['high'], 'num')}, median {_fmt(w['mid'], 'num')}, n={w['n']}, {scope}). "
                        "Winners keep enemies lit for the team: scout ahead of your allies and keep line of sight on targets they are shooting."}
    return None


def dynamic(db, me, tank=None, map_name=None, limit=6):
    """Tips from your replays: [{kind, tone, text, n, thin}]. With a tank, only that tank's
    comparisons (on map_name when it has enough data there)."""
    try:
        cross = insights.cross_match(db, me)
    except sqlite3.OperationalError:  # the database is busy being rebuilt
        return []
    out = []
    leave = leave_tip(cross["early_leaves"])
    if leave:
        out.append(leave)
    if tank:
        out += [t for t in (comparison_tip(m, tanks.display_name(tank) or tank) for m in insights.tank_compare(db, me, tank, map_name)) if t]
    else:
        for entry in cross["by_tank"]:
            out += [t for t in (comparison_tip(m, entry["tank_name"]) for m in entry["metrics"]) if t]
    spot = spotting_tip(cross, tank)
    if spot:
        out.insert(0, spot)
    iso = isolation_tip(cross["isolation"], cross["your_isolation"])
    if iso:
        out.append(iso)
    return out[:limit]
