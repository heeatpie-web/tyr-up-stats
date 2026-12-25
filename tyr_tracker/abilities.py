"""Per-tank signature ability impact & duration analytics from existing v13 telemetry.

Covers three signature tank abilities with verified replay signals (no guessing):
- Arbalest (CanOpener) Siege Shot: `SiegeMode.*` cues + `BP_Ammunition_Siege_C` shots matched
  to victim damage (`review.hits` / HP drop).
- Fortis (Brawler) Mines: `Minefield.Cast` cues + `BP_SentinelMine_C` 3D positions matched to
  unexplained enemy damage ticks, counted only when that enemy's track passes over an armed mine
  (within MINE_TRIGGER_CM) at the moment of the damage. Mines trigger only when driven over, so
  nearby damage alone never counts. Marked estimated.
- Terrapin Armored Shell: `TurtleShell.Active` -> next `Ability.CommanderAbility.Cooldown`
  (exact end time; full timer is ~16.6-17.2 s, shorter means all charges broke early) +
  damage taken while active.
"""
import json
import math
from collections import defaultdict

from . import shots, tanks
from .store import REAL_MATCH

MINE_ARM_S = 0.5        # seconds after drop before a mine can trigger
# Trigger radius is an assumption: the published GameData has no mine radius. 2.5 m is roughly
# half a tank's width plus tracking error, so the path must really cross the mine.
MINE_TRIGGER_CM = 250.0
MINE_PASS_BEFORE_S = 1.0  # the pass-over may be up to this long before the damage tick (1 s track samples)
MINE_PASS_AFTER_S = 0.4
MINE_LIFE_S = 90.0      # how long a deployed mine stays armed without a detonation signal
TERRAPIN_FULL_S = 15.0  # casts shorter than this ended early (charges absorbed by fire)


def _cue_events(tel):
    """Return list of (t, player, tag) from cue_log, sorted by time."""
    cl = tel.get("cue_log") or {}
    players, tags = cl.get("players") or (), cl.get("tags") or ()
    out = []
    for ev in cl.get("ev") or ():
        if len(ev) >= 3 and 0 <= ev[1] < len(players) and 0 <= ev[2] < len(tags):
            out.append((ev[0], players[ev[1]], tags[ev[2]]))
    return sorted(out, key=lambda r: r[0])


def _seg_dist(a, b, px, py):
    """Distance from point (px, py) to the segment a-b (all in cm)."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = dx * dx + dy * dy
    f = 0.0 if L <= 0 else max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / L))
    return math.hypot(px - (a[0] + f * dx), py - (a[1] + f * dy))


def _hp_drop_amount(health, t, window_before=0.15, window_after=0.6):
    if not health:
        return None
    before = after = None
    for s, hp in health:
        if s <= t - window_before:
            before = hp
        if s <= t + window_after:
            after = hp
    if before is not None and after is not None and after < before:
        return before - after
    return None


def _siege_summary(match, cues, classified):
    players = match.get("players") or []
    pmap = {p["name"]: p for p in players}
    me_name = next((p["name"] for p in players if p.get("me")), None)
    by_player = {}

    def ensure(name):
        return by_player.setdefault(name, {
            "player": name, "me": name == me_name, "tank": (pmap.get(name) or {}).get("tank") or "Arbalest",
            "windups": 0, "boosts": 0, "cancels": 0, "shots": 0, "hits": 0, "bounces": 0, "misses": 0,
            "total_damage": 0, "max_hit": 0, "dists": [], "events": [],
        })

    for _, who, tag in cues:
        if tag == "CommanderAbilities.SiegeMode.Windup":
            ensure(who)["windups"] += 1
        elif tag == "CommanderAbilities.SiegeMode.ShellBoost":
            ensure(who)["boosts"] += 1
        elif tag == "CommanderAbilities.SiegeMode.Cancel":
            ensure(who)["cancels"] += 1

    for sh in sorted(classified, key=lambda s: s["end"] or 0):
        if sh["ammo"] != "Siege" or not sh["by"]:
            continue
        e = ensure(sh["by"])
        # Siege Amplification adds 5 points for every siege shot that went through before this one (seen in the damage too).
        grows = (pmap.get(sh["by"]) or {}).get("keystone") == "Siege Amplification"
        bonus = 30 + (5 * e["hits"] if grows else 0)
        e["shots"] += 1
        if sh["dist_m"] is not None:
            e["dists"].append(sh["dist_m"])
        dmg = sh["damage"] or 0
        if sh["outcome"] == "hit":
            e["hits"] += 1
            if not dmg and sh["target"]:
                hp = (pmap.get(sh["target"]) or {}).get("health") or []
                dmg = _hp_drop_amount(hp, sh["end"]) or 0
            e["total_damage"] += dmg
            e["max_hit"] = max(e["max_hit"], dmg)
        elif sh["outcome"] == "deflect":
            e["bounces"] += 1
        else:
            e["misses"] += 1
        e["events"].append({
            "t": sh["end"], "target": sh["target"], "outcome": sh["outcome"],
            "damage": dmg, "dist_m": sh["dist_m"], "panel": sh.get("panel"), "bonus": bonus,
        })

    out = []
    for e in by_player.values():
        dists = e.pop("dists")
        e["avg_dist_m"] = round(sum(dists) / len(dists), 1) if dists else None
        e["avg_damage"] = round(e["total_damage"] / e["hits"]) if e["hits"] else None
        e["events"].sort(key=lambda x: x["t"])
        out.append(e)
    return sorted(out, key=lambda x: (-x["total_damage"], -x["shots"], x["player"]))


def _mines_summary(match, cues, classified):
    tel = match.get("telemetry") or {}
    players = match.get("players") or []
    pmap = {p["name"]: p for p in players}
    me_name = next((p["name"] for p in players if p.get("me")), None)
    mines = tel.get("mines") or []
    if not mines and not any(tag == "CommanderAbilities.Minefield.Cast" for _, _, tag in cues):
        return []

    by_player = {}

    def ensure(name):
        return by_player.setdefault(name, {
            "player": name, "me": name == me_name, "tank": (pmap.get(name) or {}).get("tank") or "Fortis",
            "casts": 0, "deployed": 0, "est_hits": 0, "track_breaks": 0, "est_damage": 0, "events": [],
        })

    for _, who, tag in cues:
        if tag == "CommanderAbilities.Minefield.Cast":
            ensure(who)["casts"] += 1

    armed = []
    for m in mines:
        owner = m.get("owner")
        if owner:
            ensure(owner)["deployed"] += 1
            armed.append(m)

    # Index track breaks by player so we can credit mine track breaks within 0.6 s.
    track_breaks = defaultdict(list)
    for t, who, tag in cues:
        if tag == "Module.Track.Destruct":
            track_breaks[who].append(t)

    # Match unmatched damage hits (no shell matched within 0.6 s) to an opposing armed mine.
    shell_hit_times = defaultdict(list)
    for sh in classified:
        if sh["outcome"] == "hit" and sh["target"]:
            shell_hit_times[sh["target"]].append(sh["end"])

    tracks = {p["name"]: (p.get("track") or [], [r[0] for r in (p.get("track") or ())]) for p in players}
    used_mines = set()

    def path_near(tr, t0, t1):
        """Track points from t0 to t1 (interpolated ends plus every sample between)."""
        pts = []
        a = shots._interp_track(tr[0], tr[1], t0)
        if a:
            pts.append(a)
        pts.extend((x, y) for ts, x, y in tr[0] if t0 < ts < t1)
        b = shots._interp_track(tr[0], tr[1], t1)
        if b:
            pts.append(b)
        return pts

    def try_match_mine(victim, t, dmg):
        vp = pmap.get(victim)
        if not vp or not dmg:
            return
        # Skip damage already explained by a shell hit on this victim.
        if any(abs(st - t) <= 0.6 for st in shell_hit_times.get(victim, ())):
            return
        tr = tracks.get(victim)
        pts = path_near(tr, t - MINE_PASS_BEFORE_S, t + MINE_PASS_AFTER_S) if tr else []
        if not pts:
            return
        best = None
        for idx, m in enumerate(armed):
            if idx in used_mines or m.get("team") == vp.get("team"):
                continue
            # The replay's mine actor closes ~1 s after it opens whether or not it was triggered, so its
            # `end` says nothing about when the mine went off: assume it stays armed for MINE_LIFE_S.
            if not (m["t"] + MINE_ARM_S <= t <= m["t"] + MINE_LIFE_S):
                continue
            if m.get("owner") == victim:
                continue
            if len(pts) == 1:
                d = math.hypot(pts[0][0] - m["x"], pts[0][1] - m["y"])
            else:
                d = min(_seg_dist(a, b, m["x"], m["y"]) for a, b in zip(pts, pts[1:]))
            if d <= MINE_TRIGGER_CM and (best is None or d < best[0]):
                best = (d, idx, m)
        if best is None:
            return
        d, idx, m = best
        used_mines.add(idx)
        e = ensure(m["owner"])
        tb = any(abs(bt - t) <= 0.6 for bt in track_breaks.get(victim, ()))
        e["est_hits"] += 1
        e["est_damage"] += dmg
        if tb:
            e["track_breaks"] += 1
        e["events"].append({
            "t": round(t, 1), "target": victim, "damage": round(dmg),
            "track_break": tb, "dist_m": round(d / 100.0, 1),
        })

    hits = (match.get("review") or {}).get("hits") or ()
    if hits:
        for h in hits:
            if h.get("victim") and (h.get("amount") or 0) > 0:
                try_match_mine(h["victim"], h["t"], h["amount"])
    else:
        # Cross-match fallback when review.hits isn't passed: scan health drops directly.
        for p in players:
            hp = p.get("health") or []
            for (t0, h0), (t1, h1) in zip(hp, hp[1:]):
                if h1 < h0 and h0 - h1 <= 450:
                    try_match_mine(p["name"], t1, h0 - h1)

    return sorted(by_player.values(), key=lambda x: (-x["est_damage"], -x["deployed"], x["player"]))


def _terrapin_summary(match, cues):
    tel = match.get("telemetry") or {}
    players = match.get("players") or []
    pmap = {p["name"]: p for p in players}
    me_name = next((p["name"] for p in players if p.get("me")), None)
    timelines = tel.get("timelines") or {}
    end_s = match.get("duration_s")
    deaths = {}
    for d in match.get("deaths") or ():
        deaths.setdefault(d["victim"], d["t"])

    by_player = {}
    for t, who, tag in cues:
        if tag != "CommanderAbilities.TurtleShell.Active":
            continue
        p = pmap.get(who) or {}
        e = by_player.setdefault(who, {
            "player": who, "me": who == me_name, "tank": p.get("tank") or "Terrapin",
            "casts": 0, "total_active_s": 0.0, "broken_early": 0, "full_timer": 0,
            "damage_taken_active": 0, "hits_taken_active": 0, "casts_detail": [],
        })
        ab_times = (timelines.get(who) or {}).get("abilities") or []
        nxt_cd = next((ct for ct in ab_times if ct >= t - 0.5), None)
        # The replay counts the blocks left in the shell, so its end is exact: when none are left.
        steps = [s for s in (tel.get("shell_blocks") or {}).get(who) or () if s[0] >= t - 0.6]
        gone = next((k for k, s in enumerate(steps) if s[1] == 0), None)
        left = steps[:gone + 1] if gone is not None else steps
        if gone is not None:
            nxt_cd = steps[gone][0]
        died_t = deaths.get(who)
        end = nxt_cd if nxt_cd is not None else (died_t if died_t is not None and died_t >= t else end_s)
        dur = round(max(0.0, end - t), 1) if end is not None else None
        early = None
        if nxt_cd is not None and dur is not None:
            early = dur < TERRAPIN_FULL_S
        # Damage taken while Armored Shell was active (from health drops between [t, end]).
        dmg_taken = hits_taken = 0
        hp = p.get("health") or []
        if end is not None:
            for (t0, h0), (t1, h1) in zip(hp, hp[1:]):
                if t <= t1 <= end + 0.1 and h1 < h0:
                    dmg_taken += (h0 - h1)
                    hits_taken += 1
        e["casts"] += 1
        if dur is not None:
            e["total_active_s"] = round(e["total_active_s"] + dur, 1)
        if early is True:
            e["broken_early"] += 1
        elif early is False:
            e["full_timer"] += 1
        e["damage_taken_active"] += round(dmg_taken)
        e["hits_taken_active"] += hits_taken
        e["casts_detail"].append({
            "t": round(t, 1), "end": round(end, 1) if end is not None else None,
            "duration_s": dur, "broken_early": early,
            "damage_taken": round(dmg_taken), "hits_taken": hits_taken, "blocks": left,
        })

    out = []
    for e in by_player.values():
        known = [c["duration_s"] for c in e["casts_detail"] if c["duration_s"] is not None]
        e["avg_duration_s"] = round(sum(known) / len(known), 1) if known else None
        out.append(e)
    return sorted(out, key=lambda x: (-x["casts"], x["player"]))


def summarize_match(match, classified=None):
    """Return {siege, mines, terrapin} for one match, or None when none occurred."""
    tel = match.get("telemetry") or {}
    cues = _cue_events(tel)
    if classified is None:
        classified = shots.classify_match(match) if tel.get("shots") else []
    siege = _siege_summary(match, cues, classified)
    mines = _mines_summary(match, cues, classified)
    terrapin = _terrapin_summary(match, cues)
    if not (siege or mines or terrapin):
        return None
    return {"siege": siege, "mines": mines, "terrapin": terrapin}


def cross_summary(db, me=None):
    """Aggregate Arbalest Siege, Fortis Mines, and Terrapin Armored Shell across all matches."""
    rows = db.execute(
        f"SELECT m.match_id, m.map, m.duration_s, e.data"
        f" FROM matches m JOIN match_extra e USING (match_id)"
        f" WHERE {REAL_MATCH} AND ("
        f"   json_extract(e.data, '$.telemetry.cue_log.tags') LIKE '%SiegeMode%'"
        f"   OR json_extract(e.data, '$.telemetry.cue_log.tags') LIKE '%Minefield%'"
        f"   OR json_extract(e.data, '$.telemetry.cue_log.tags') LIKE '%TurtleShell%'"
        f"   OR json_extract(e.data, '$.telemetry.mines') IS NOT NULL"
        f" )"
    ).fetchall()
    if not rows:
        return None

    players_by_match = defaultdict(list)
    for r in db.execute(
        "SELECT p.match_id, p.name, p.steam_id, p.team, p.tank, t.health, t.track"
        " FROM match_players p LEFT JOIN timelines t USING (match_id, name)"
    ):
        players_by_match[r["match_id"]].append({
            "name": r["name"], "team": r["team"], "me": bool(me and r["steam_id"] == me),
            "tank": tanks.display_name(r["tank"]) or r["tank"] or "Unknown",
            "health": json.loads(r["health"]) if r["health"] else [],
            "track": json.loads(r["track"]) if r["track"] else [],
        })
    deaths_by_match = defaultdict(list)
    for r in db.execute("SELECT match_id, victim, killer, t, x, y FROM deaths"):
        deaths_by_match[r["match_id"]].append(dict(r))

    siege_tot = {"matches": 0, "player_games": 0, "shots": 0, "hits": 0, "bounces": 0, "misses": 0, "damage": 0, "max_hit": 0, "windups": 0, "boosts": 0, "cancels": 0}
    mines_tot = {"matches": 0, "player_games": 0, "casts": 0, "deployed": 0, "est_hits": 0, "track_breaks": 0, "est_damage": 0}
    ter_tot = {"matches": 0, "player_games": 0, "casts": 0, "total_active_s": 0.0, "broken_early": 0, "full_timer": 0, "damage_taken_active": 0, "hits_taken_active": 0, "durs": []}

    # The Armor page traces every shell too, and keeps them: tracing them here again was half the work.
    traced = defaultdict(list)
    for shot in shots._collected(db, me)[0]:
        traced[shot["game"]["match_id"]].append(shot)

    for r in rows:
        tel = (json.loads(r["data"]).get("telemetry") or {})
        m = {
            "match_id": r["match_id"], "map": r["map"], "duration_s": r["duration_s"],
            "players": players_by_match.get(r["match_id"], []),
            "deaths": deaths_by_match.get(r["match_id"], []),
            "telemetry": tel, "review": {},
        }
        sm = summarize_match(m, traced.get(r["match_id"], []))
        if not sm:
            continue
        if sm["siege"]:
            siege_tot["matches"] += 1
            for e in sm["siege"]:
                siege_tot["player_games"] += 1
                for k in ("shots", "hits", "bounces", "misses", "windups", "boosts", "cancels"):
                    siege_tot[k] += e[k]
                siege_tot["damage"] += e["total_damage"]
                siege_tot["max_hit"] = max(siege_tot["max_hit"], e["max_hit"])
        if sm["mines"]:
            mines_tot["matches"] += 1
            for e in sm["mines"]:
                mines_tot["player_games"] += 1
                for k in ("casts", "deployed", "est_hits", "track_breaks", "est_damage"):
                    mines_tot[k] += e[k]
        if sm["terrapin"]:
            ter_tot["matches"] += 1
            for e in sm["terrapin"]:
                ter_tot["player_games"] += 1
                for k in ("casts", "broken_early", "full_timer", "damage_taken_active", "hits_taken_active"):
                    ter_tot[k] += e[k]
                ter_tot["total_active_s"] = round(ter_tot["total_active_s"] + e["total_active_s"], 1)
                ter_tot["durs"].extend(c["duration_s"] for c in e["casts_detail"] if c["duration_s"] is not None)

    durs = sorted(ter_tot.pop("durs"))
    siege_tot["avg_damage"] = round(siege_tot["damage"] / siege_tot["hits"]) if siege_tot["hits"] else None
    mines_tot["avg_damage_per_cast"] = round(mines_tot["est_damage"] / mines_tot["casts"]) if mines_tot["casts"] else None
    ter_tot["avg_duration_s"] = round(sum(durs) / len(durs), 1) if durs else None
    ter_tot["median_duration_s"] = round(durs[len(durs) // 2], 1) if durs else None
    ter_tot["min_duration_s"] = round(min(durs), 1) if durs else None
    ter_tot["max_duration_s"] = round(max(durs), 1) if durs else None
    return {"siege": siege_tot, "mines": mines_tot, "terrapin": ter_tot}
