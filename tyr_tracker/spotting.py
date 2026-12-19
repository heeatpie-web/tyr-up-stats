"""Spotting and assists from one replay's running totals and tag timelines.

What the replay carries (checked on real replays, see AGENTS.md):
- Per player, `Gameplay.Vision.Spotted` windows: when the enemy could see that tank. Never
  sent for the recorder's own tank.
- Per player, running totals from the StatTags RPC: Damage, DamageTaken, Blocked, Destroyed
  and one assist number, AssistDamage. There is no per-hit log and no separate track,
  stun or block assist stat, so the assist number is the only assist the game keeps.
- AssistDamage rises in three shapes: a flat 50/100/200 (or multi-spot burst) a moment
  after an enemy became spotted (a spotting bonus), a flat 200 right after a supply zone
  (ammo/ability/heal) was captured (a zone capture assist), and an amount equal to (a
  share of) an ally's damage dealt to a target the player had spotted.
Everything linking a spotter to a target or to a hit is matched on time and amount and
is an estimate, never the game's own record.
"""
import math

from . import detail, gamedata

SPOT_REACH = 40000   # cm: default VisionRadius, 400 m
BONUS_BEFORE = 1.6   # s a spot bonus can arrive after the spot started
BONUS_AFTER = 0.3    # s it can arrive before the tag sequence says so
ZONE_BEFORE = 2.5    # s a zone-capture assist can arrive after the zone enters cooldown
ZONE_AFTER = 0.5     # s it can arrive before the zone event timestamp
HIT_LAG = 1.5        # s between a hit, the victim's damage taken and the spotter's credit
MAX_CHAINS = 400


def _vision_cm(tank_name):
    """Per-tank vision radius in cm from GameData, or SPOT_REACH."""
    if not tank_name:
        return SPOT_REACH
    for code, info in gamedata.catalog().get("tanks", {}).items():
        if code == tank_name or info.get("name") == tank_name:
            vr = (info.get("stats") or {}).get("VisionRadius")
            if isinstance(vr, (int, float)) and vr > 0:
                return vr * 100
    return SPOT_REACH


def _deltas(stats, column):
    """[(t, name, increase)] of a running total, in time order."""
    out = []
    for name, points in (stats or {}).items():
        last = 0
        for t, totals in points:
            value = totals.get(column, 0)
            if value > last:
                out.append((t, name, value - last))
            last = value
    return sorted(out)


def _is_bonus(amount):
    return 0 < amount <= 800 and amount % 50 == 0


def _is_zone_bonus(amount):
    return 0 < amount <= 600 and amount % 200 == 0


def _within(windows, t, slack=0.3):
    return any(a - slack <= t <= b + slack for a, b in windows)


def _count_line(windows_by_name, names, end=None):
    """[[t, count]] at every change of how many of `names` have an open window."""
    edges = []
    for name in names:
        for a, b in windows_by_name.get(name, ()):
            edges += [(a, 1), (b, -1)]
    out, now = [], 0
    for t, step in sorted(edges):
        now += step
        if out and out[-1][0] == round(t, 1):
            out[-1][1] = now
        else:
            out.append([round(t, 1), now])
    return out if out else []


def collect(stats, match):
    """The spotting section of match["telemetry"]: spots, estimated spotter-to-hit chains,
    disables, per-team spotted counts and per-player totals. {} when nothing is known."""
    players = match.get("players") or ()
    team = {p["name"]: p.get("team") for p in players}
    tracks = {p["name"]: p.get("track") or () for p in players}
    tel = match.get("telemetry") or {}
    lines = tel.get("timelines") or {}
    events = tel.get("player_events") or {}
    died = {}
    for d in match.get("deaths") or ():
        died.setdefault(d["victim"], d["t"])
    assists, damage, taken = (_deltas(stats, c) for c in ("assist", "damage", "damage_taken"))
    windows = {n: line.get("spotted") or [] for n, line in lines.items() if n in team}
    if not assists and not damage and not windows:
        return {}

    # Spots: every time the game marked an enemy tank spotted.
    spots = [{"t": a, "end": b, "target": n, "spotters": [], "likely": None, "dist_m": None}
             for n, ws in windows.items() for a, b in ws]
    spots.sort(key=lambda s: (s["t"], s["target"]))

    credit = {n: {"spot_bonus": 0, "damage_assist": 0, "zone_assist": 0, "other_assist": 0,
                  "spots": 0, "zones_captured": 0, "assisted_hits": 0, "assisted_damage": 0, "disables": 0}
              for n in team}
    zones = tel.get("zones") or ()
    unmatched = []
    for t, name, amount in assists:
        if _is_bonus(amount):
            near = [s for s in spots if team.get(s["target"]) not in (None, team.get(name))
                    and -BONUS_AFTER <= t - s["t"] <= BONUS_BEFORE and name not in s["spotters"]]
            need = max(1, amount // 100)
            if near and (len(near) >= need or not (_is_zone_bonus(amount) and any(-ZONE_AFTER <= t - z["t"] <= ZONE_BEFORE for z in zones))):
                for s in sorted(near, key=lambda s: abs(t - s["t"]))[:need]:
                    s["spotters"].append(name)
                    credit[name]["spots"] += 1
                credit[name]["spot_bonus"] += amount
                continue
        if _is_zone_bonus(amount):
            near_z = [z for z in zones if -ZONE_AFTER <= t - z["t"] <= ZONE_BEFORE]
            if near_z:
                credit[name]["zone_assist"] += amount
                credit[name]["zones_captured"] += amount // 200
                continue
        unmatched.append((t, name, amount))

    # Hits: each ally damage increase, with the victim whose damage taken rose by the same
    # amount, and the spotters whose assist rose by (a share of) that amount.
    victims = {}
    hits = {}
    used_taken = set()
    for t, who, amount in damage:
        my_t = team.get(who)
        pool = [(abs(t2 - t), idx, v) for idx, (t2, v, a2) in enumerate(taken)
                if idx not in used_taken and abs(a2 - amount) <= 1 and abs(t2 - t) <= HIT_LAG
                and my_t is not None and team.get(v) is not None and team.get(v) != my_t]
        if pool:
            _, idx, v = min(pool)
            used_taken.add(idx)
            victims[(t, who, amount)] = v
        else:
            victims.setdefault((t, who, amount), None)
    def _match_damage(t, name, amount):
        best = None
        for k in (1, 2, 3):
            for t2, who, a2 in damage:
                if who != name and team.get(who) == team.get(name) and abs(t2 - t) <= HIT_LAG and abs(a2 - amount * k) <= k + 1:
                    rank = (abs(t2 - t), k)
                    if best is None or rank < best[0]:
                        best = (rank, (t2, who, a2))
        return best

    for t, name, amount in unmatched:
        best = _match_damage(t, name, amount)
        if best:
            hits.setdefault(best[1], []).append((name, amount))
            credit[name]["damage_assist"] += amount
            continue
        # Batched tick: StatTags can sum a spot bonus (50/100/200) and a damage assist in one delta.
        split = None
        near_spots = [s for s in spots if team.get(s["target"]) not in (None, team.get(name))
                      and -BONUS_AFTER <= t - s["t"] <= BONUS_BEFORE and name not in s["spotters"]]
        if near_spots:
            for bonus in (50, 100, 150, 200):
                rem = amount - bonus
                if rem <= 0:
                    continue
                hit = _match_damage(t, name, rem)
                if hit:
                    split = (bonus, rem, hit[1])
                    break
        if split:
            bonus, rem, key = split
            for s in sorted(near_spots, key=lambda s: abs(t - s["t"]))[:max(1, bonus // 100)]:
                s["spotters"].append(name)
                credit[name]["spots"] += 1
            credit[name]["spot_bonus"] += bonus
            hits.setdefault(key, []).append((name, rem))
            credit[name]["damage_assist"] += rem
        else:
            credit[name]["other_assist"] += amount

    chains = []
    for (t, who, amount), spotters in sorted(hits.items()):
        victim = victims.get((t, who, amount))
        chains.append({"t": round(t, 1), "attacker": who, "victim": victim, "amount": amount,
                       "spotters": [{"name": n, "credit": a} for n, a in spotters]})
        for n, _ in spotters:
            credit[n]["assisted_hits"] += 1
            credit[n]["assisted_damage"] += amount

    # Likely spotter when no bonus pointed at one: the nearest enemy within vision range.
    for s in spots:
        s["t"], s["end"] = round(s["t"], 1), round(s["end"], 1)
        if s["spotters"]:
            continue
        at = detail._position(tracks.get(s["target"]) or (), s["t"])
        mine = team.get(s["target"])
        if at is None or mine is None:
            continue
        near = detail._nearest(players, s["t"], *at, keep=lambda p: p.get("team") not in (None, mine), died=died)
        if near:
            tank_of = {p["name"]: p.get("tank") for p in players}
            for dist, cand in near:
                if dist <= _vision_cm(tank_of.get(cand)):
                    s["likely"], s["dist_m"] = cand, round(dist / 100)
                    break

    # Disables: a module of an enemy broke or an ability was suppressed; the attacker is the
    # ally whose hit matches the victim's damage taken just before.
    disables = []
    for victim, line in sorted(lines.items()):
        for kind, ws in (line.get("disabled") or {}).items():
            for a, b in ws:
                pool = [(abs(t - a), (t, who, amount)) for (t, who, amount), v in victims.items()
                        if v == victim and -0.3 <= a - t <= HIT_LAG]
                hit = min(pool)[1] if pool else None
                disables.append({"t": round(a, 1), "end": round(b, 1), "kind": kind, "victim": victim,
                                 "by": hit[1] if hit else None,
                                 "spotted": _within(windows.get(victim, ()), a) if victim in windows else None,
                                 "spotters": [x for x, _ in hits.get(hit, ())] if hit else []})
    disables.sort(key=lambda d: (d["t"], d["victim"]))
    for d in disables:
        if d["by"] in credit:
            credit[d["by"]]["disables"] += 1

    first_spot = {}
    for s in spots:
        for n in s["spotters"]:
            first_spot.setdefault(n, s["t"])
    last = {n: (pts[-1][1].get("assist", 0) if pts else None) for n, pts in (stats or {}).items()}
    totals = {}
    for n in team:
        e = events.get(n) or {}
        got = credit[n]
        totals[n] = {**got, "first_spot_t": first_spot.get(n), "assist": last.get(n), "spotted_s": e.get("spotted_s"),
                     "spotted_count": e.get("spotted_count"), "first_spotted_s": e.get("first_spotted_s")}
    end = match.get("duration_s")
    by_team = {t: [n for n in team if team[n] == t] for t in {v for v in team.values() if v is not None}}
    # How many enemies each team had spotted over time.
    seen = {t: _count_line(windows, [n for other, names in by_team.items() if other != t for n in names], end)
            for t in by_team}
    return {"spots": spots, "chains": chains[:MAX_CHAINS], "disables": disables, "players": totals,
            "team_spotted": {str(t): line for t, line in seen.items()},
            "blind": sorted(n for n in team if n not in windows),
            "estimated": True}
