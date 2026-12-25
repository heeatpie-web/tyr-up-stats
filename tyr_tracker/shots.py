"""3D shell trajectory, armor-angle, elevation, and holistic combat-context analytics.

Works on both Extractor v13 replays (with true 3D z0/z1/z_mid, speed0, pitch0/pitch1,
vel_stop, and exact actor-matched `blocked`) and older v12 replays (falling back cleanly
to 2D positions and blocked RPC timestamps). Never invents missing values.
"""
import bisect
import json
import math
import re
import threading
from collections import Counter, OrderedDict, defaultdict
from datetime import datetime, timedelta

from . import armormodel, gamedata, tanks
from .store import REAL_MATCH, SIZE

GAP = 3.0            # seconds between track/orientation points before treating as a gap
HIT_3D_CM = 1800.0   # 18 m sphere for matching a shell end point to a damage hit
HIT_2D_CM = 1500.0   # legacy 2D distance threshold when z is unavailable
HP_DROP_3D_CM = 2000.0
BESIDE_M = 1.0   # a shell nothing says was blocked and that ended further than this outside the tank missed it
DEFLECT_3D_CM = 1500.0
BLOCKED_NEAR_CM = 3000.0
NEAR_ALLY_M = 120.0  # matches insights.NEAR_M / review.NEAR_ALLY

ELEV_BANDS = (("downhill", "Downhill (>+2 m)"), ("level", "Level (±2 m)"), ("uphill", "Uphill (<−2 m)"))
RANGE_BANDS = (("close", "Close (<80 m)"), ("mid", "Mid 80–200 m"), ("long", "Long (>200 m)"))
ANGLE_BANDS = (("straight", "Straight on (<18°)"), ("angled", "Angled (18–31°)"), ("steep", "Steep (32°+)"))
PART_ORDER = (("turret", "Turret"), ("hull", "Hull"), ("lower", "Tracks / lower"))

# Height thresholds above tank origin (metres), derived from real replay impact distributions
# (a2c08cc8520a: lower/tracks <0.85 m, hull ~1.1-2.1 m, turret ~2.2-3.3 m) scaled by class.
TURRET_CUT = {"Light": 1.8, "Medium": 2.1, "Heavy": 2.4}
LOWER_CUT = 0.85
TURRET_TOP = 5.0
MODULE_CUE_MAP = {
    "Module.Turret.Destruct": ("turret", "Turret"),
    "Module.Gun.Destruct": ("turret", "Turret (gun)"),
    "Module.Track.Destruct": ("lower", "Tracks"),
    "Module.Engine.Destruct": ("hull", "Hull (engine)"),
}


def _tank_class(tank_name):
    cat = gamedata.catalog().get("tanks") or {}
    if not tank_name:
        return "Medium"
    entry = cat.get(tank_name)
    if entry:
        return entry.get("class") or "Medium"
    for v in cat.values():
        if v.get("name") == tank_name:
            return v.get("class") or "Medium"
    return "Medium"


def turret_cut(tank):
    """How far above a tank's origin its turret starts (m): the top of its own hull, where the model says so.
    A little over it named the right part most often on recorded shells. Never above the turret itself."""
    s = armormodel.silhouettes().get(armormodel._resolve(tank)) or {}
    by_class = TURRET_CUT.get(_tank_class(tank), 2.1)
    return s["H"] + 0.15 if s.get("H") and s["H"] + 0.15 < (s.get("th") or 0) else by_class


def off_tank_m(tank, hull_deg, tx, ty, tz, x, y, z):
    """How far outside a tank's box a point is (m), all else in cm. None when its shape or a height isn't known."""
    s = armormodel.silhouettes().get(armormodel._resolve(tank))
    if not s or None in (hull_deg, tz, z):
        return None
    h, dx, dy = math.radians(hull_deg), (x - tx) / 100, (y - ty) / 100
    ahead, side, up = dx * math.cos(h) + dy * math.sin(h), abs(dy * math.cos(h) - dx * math.sin(h)), (z - tz) / 100
    top = max(s.get("th") or 0, s.get("H") or 0)
    return math.hypot(max(s["L0"] - ahead, 0, ahead - s["L1"]), max(side - s["W"], 0), max(-up, 0, up - top))


def classify_panel(rel_h_m, tank_class, hull_deg, turret_deg, tx, ty, fx, fy, module_cue=None, cut=None):
    """Estimate the armor panel struck: (part_key, panel_label, zone, plate_angle, angle_band, exact_panel, used_turret_yaw).
    Uses turret yaw for turret hits and hull yaw for hull/lower hits. Returns part=None when 3D height
    is unavailable (older v12 replays), never guessing turret vs. hull."""
    part = None
    exact_panel = False
    if module_cue in MODULE_CUE_MAP:
        part, exact_label = MODULE_CUE_MAP[module_cue]
        exact_panel = True
    elif rel_h_m is not None:
        cut = cut or TURRET_CUT.get(tank_class, 2.1)
        if rel_h_m < LOWER_CUT:
            part = "lower"
        elif rel_h_m < cut:
            part = "hull"
        elif rel_h_m <= TURRET_TOP:
            part = "turret"
    used_turret = part == "turret" and turret_deg is not None
    facing = turret_deg if used_turret else hull_deg
    zone, _, plate = impact_zone(facing, tx, ty, fx, fy)
    if exact_panel and module_cue in ("Module.Gun.Destruct", "Module.Track.Destruct", "Module.Engine.Destruct"):
        panel = exact_label
    elif part == "turret":
        panel = f"Turret {zone.lower()}"
    elif part == "hull":
        panel = f"Hull {zone.lower()}"
    elif part == "lower":
        panel = "Tracks / lower hull"
    else:
        panel = zone
    return part, panel, zone, plate, _angle_band(plate), exact_panel, used_turret


def _interp_track(track, times, t):
    if not times or t < times[0] - GAP or t > times[-1] + GAP:
        return None
    idx = bisect.bisect_right(times, t) - 1
    if idx < 0:
        return (track[0][1], track[0][2]) if times[0] - t <= GAP else None
    if idx >= len(times) - 1:
        return (track[-1][1], track[-1][2]) if t - times[-1] <= GAP else None
    a, b = track[idx], track[idx + 1]
    dt = b[0] - a[0]
    if dt <= 0 or dt > GAP:
        return (a[1], a[2]) if t - a[0] <= GAP else None
    f = (t - a[0]) / dt
    return (a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f)


def _orient_at(oris, times, t):
    """Interpolated (hull_deg, z_m, turret_deg) from [[t, hull, turret, z_m, pitch], ...]."""
    if not times:
        return None
    idx = bisect.bisect_right(times, t) - 1

    def _pick(row):
        return (row[1], row[3] if len(row) > 3 else None, row[2] if len(row) > 2 else None)

    if idx < 0:
        return _pick(oris[0]) if times[0] - t <= GAP else None
    if idx >= len(times) - 1:
        return _pick(oris[-1]) if t - times[-1] <= GAP else None
    a, b = oris[idx], oris[idx + 1]
    dt = b[0] - a[0]
    if dt <= 0 or dt > GAP:
        return _pick(a)
    f = (t - a[0]) / dt
    dh = ((b[1] - a[1] + 540.0) % 360.0) - 180.0
    hull = (a[1] + dh * f) % 360.0
    za = a[3] if len(a) > 3 else None
    zb = b[3] if len(b) > 3 else None
    z = (za + (zb - za) * f) if (za is not None and zb is not None) else (za if za is not None else zb)
    ta = a[2] if len(a) > 2 else None
    tb = b[2] if len(b) > 2 else None
    if ta is not None and tb is not None:
        dtur = ((tb - ta + 540.0) % 360.0) - 180.0
        turret = (ta + dtur * f) % 360.0
    else:
        turret = ta if ta is not None else tb
    return (hull, z, turret)


def _hp_at(health, times, t):
    if not times or t < times[0]:
        return None
    idx = bisect.bisect_right(times, t) - 1
    return health[idx][1] if idx >= 0 else None


def _in_windows(windows, t):
    if not windows:
        return False
    return any(a <= t <= b for a, b in windows)


def impact_zone(hull_deg, tx, ty, fx, fy):
    """Mirror of web/viewmath.js impactZone: (zone, rel_deg, plate_angle_deg)."""
    in_bear = (math.degrees(math.atan2(fy - ty, fx - tx)) + 360.0) % 360.0
    rel = ((in_bear - hull_deg + 540.0) % 360.0) - 180.0
    abs_r = abs(rel)
    if abs_r <= 40:
        zone, plate = "Front", abs_r
    elif abs_r >= 140:
        zone, plate = "Rear", 180.0 - abs_r
    else:
        zone, plate = ("Right side" if rel > 0 else "Left side"), abs(abs_r - 90.0)
    return zone, round(rel), round(plate)


def _elev_band(dz_m):
    if dz_m is None:
        return None
    if dz_m > 2.0:
        return "downhill"
    if dz_m < -2.0:
        return "uphill"
    return "level"


def _range_band(dist_m):
    if dist_m is None:
        return None
    if dist_m < 80:
        return "close"
    if dist_m <= 200:
        return "mid"
    return "long"


def _angle_band(plate_deg):
    if plate_deg is None:
        return None
    if plate_deg < 18:
        return "straight"
    if plate_deg < 32:
        return "angled"
    return "steep"


def _dist_cm(sx, sy, sz, tx, ty, tz):
    dx, dy = sx - tx, sy - ty
    if sz is not None and tz is not None:
        dz = sz - tz
        return math.sqrt(dx * dx + dy * dy + dz * dz), True
    return math.hypot(dx, dy), False


KNOCKED = re.compile(r"Module\.(Track|Turret|Gun|Engine|Fire|Ability)\.Destruct")


def classify_match(match):
    """Classify every shell in one match dict into hit / deflect / miss with 3D distance,
    exact actor-matched blocks (when present), armor angle, elevation, and combat context."""
    tel = match.get("telemetry") or {}
    raw_shots = [s for s in (tel.get("shots") or ()) if s.get("x1") is not None]
    if not raw_shots:
        return []
    players = match.get("players") or []
    pmap = {p["name"]: p for p in players}
    me = next((p for p in players if p.get("me")), None)
    oris = tel.get("orientations") or {}
    timelines = tel.get("timelines") or {}
    blocked_times = tel.get("blocked_events") or ()
    hits = (match.get("review") or {}).get("hits") or ()
    deaths = {}
    for d in match.get("deaths") or ():
        deaths.setdefault(d["victim"], d["t"])

    tracks = {p["name"]: (p.get("track") or [], [r[0] for r in (p.get("track") or ())]) for p in players}
    ori_idx = {n: (rows, [r[0] for r in rows]) for n, rows in oris.items() if rows}
    hp_idx = {p["name"]: (p.get("health") or [], [r[0] for r in (p.get("health") or ())]) for p in players}
    # Real module-destruct cues per target player for exact panel confirmation.
    cue_log = tel.get("cue_log") or {}
    cl_players, cl_tags = cue_log.get("players") or (), cue_log.get("tags") or ()
    module_cues = defaultdict(list)
    for ev in cue_log.get("ev") or ():
        if len(ev) >= 3 and 0 <= ev[1] < len(cl_players) and 0 <= ev[2] < len(cl_tags):
            tag = cl_tags[ev[2]]
            if tag in MODULE_CUE_MAP:
                module_cues[cl_players[ev[1]]].append((ev[0], tag))

    def tank_pos_z(name, t):
        tr = tracks.get(name)
        xy = _interp_track(tr[0], tr[1], t) if tr else None
        if not xy:
            return None, None, None
        oi = ori_idx.get(name)
        oz = _orient_at(oi[0], oi[1], t) if oi else None
        return xy[0], xy[1], oz

    def nearest_ally_m(name, t):
        p = pmap.get(name)
        if not p:
            return None
        tx, ty, _ = tank_pos_z(name, t)
        if tx is None:
            return None
        best = None
        for other in players:
            if other["name"] == name or other.get("team") != p.get("team"):
                continue
            if deaths.get(other["name"], math.inf) < t:
                continue
            ox, oy, _ = tank_pos_z(other["name"], t)
            if ox is None:
                continue
            d = math.hypot(ox - tx, oy - ty) / 100.0
            if best is None or d < best:
                best = d
        return best

    def hp_dropped(name, t):
        if any(g.get("popped") and g.get("on") == name and g.get("end") is not None and abs(g["end"] - t) <= 0.75 for g in tel.get("gloms") or ()):
            return False   # a missile stuck to it went off then: the loss proves nothing about a shell
        hi = hp_idx.get(name)
        if not hi:
            return False
        before = _hp_at(hi[0], hi[1], t - 0.15)
        after = _hp_at(hi[0], hi[1], t + 0.6)
        return before is not None and after is not None and after < before

    shots = []
    for s in raw_shots:
        has_3d = s.get("z0") is not None and s.get("z1") is not None
        dist_m = s.get("dist_m")
        if dist_m is None:
            dx, dy = s["x1"] - s["x0"], s["y1"] - s["y0"]
            dz = (s["z1"] - s["z0"]) if has_3d else 0
            dist_m = round(math.sqrt(dx * dx + dy * dy + dz * dz) / 100.0, 1)
        dz_m = round((s["z0"] - s["z1"]) / 100.0, 1) if has_3d else None
        shots.append({
            "t": s["t"], "end": s["end"], "ammo": s.get("ammo") or "Standard",
            "by": s.get("by"), "exact_shooter": bool(s.get("exact")),
            "x0": s["x0"], "y0": s["y0"], "z0": s.get("z0"),
            "x1": s["x1"], "y1": s["y1"], "z1": s.get("z1"),
            "z_max": s.get("z_max"), "z_mid": s.get("z_mid"),
            "dist_m": dist_m, "dz_m": dz_m, "has_3d": has_3d,
            "speed0": s.get("speed0"), "vz0": s.get("vz0"), "vz1": s.get("vz1"),
            "pitch0": s.get("pitch0"), "pitch1": s.get("pitch1"),
            "arc_m": s.get("arc_m"), "vel_stop": bool(s.get("vel_stop")),
            "blocked_exact": bool(s.get("blocked")),
            "outcome": "miss", "target": None, "nearest_m": None, "used_3d": False,
            "zone": None, "part": None, "panel": None, "exact_panel": False, "used_turret_yaw": False,
            "rel_h_m": None, "plate_angle": None, "angle_band": None,
            "elev_band": _elev_band(dz_m), "range_band": _range_band(dist_m),
            "spotted_firing": None, "ally_near": None,
            "me_fired": bool(me and s.get("by") == me["name"]),
            "me_target": False, "damage": 0, "miss_vert_m": None,
            "by_tank": (pmap.get(s.get("by")) or {}).get("tank"), "target_tank": None,
        })

    # Step 1: match confirmed damage hits 1:1 to closest opposing shell in 3D (or 2D fallback).
    used_shots = set()
    for h in hits:
        vic = h.get("victim")
        vp = pmap.get(vic)
        if not vp or h.get("how") == "missile":   # a stuck missile going off, not a shell
            continue
        tx, ty, oz = tank_pos_z(vic, h["t"])
        if tx is None:
            continue
        tz = oz[1] * 100.0 if (oz and oz[1] is not None) else None
        best = None
        for idx, sh in enumerate(shots):
            if idx in used_shots or not sh["by"] or sh["blocked_exact"]:   # a blocked shell did no damage
                continue
            sp = pmap.get(sh["by"])
            if not sp or sp.get("team") == vp.get("team"):
                continue
            if abs(sh["end"] - h["t"]) > 0.6:
                continue
            d, is_3d = _dist_cm(sh["x1"], sh["y1"], sh["z1"], tx, ty, tz)
            limit = HIT_3D_CM if is_3d else HIT_2D_CM
            if d <= limit:
                key = (abs(sh["end"] - h["t"]), d)
                if best is None or key < best[0]:
                    best = (key, idx, is_3d, d)
        if best is not None:
            _, idx, is_3d, _ = best
            used_shots.add(idx)
            sh = shots[idx]
            sh["outcome"] = "hit"
            sh["target"] = vic
            sh["used_3d"] = is_3d
            sh["damage"] = h.get("amount") or 0

    # Step 2: classify remaining shells as hit (HP drop), deflect (exact blocked RPC or near no-HP), or miss.
    for sh in shots:
        if sh["outcome"] == "hit":
            continue
        shooter_team = pmap.get(sh["by"], {}).get("team") if sh["by"] else None
        best_foe = best_d = best_3d = best_dz = off = None
        for p in players:
            if deaths.get(p["name"], math.inf) < sh["end"] - 0.2:
                continue
            if shooter_team is not None and p.get("team") == shooter_team:
                continue
            tx, ty, oz = tank_pos_z(p["name"], sh["end"])
            if tx is None:
                continue
            tz = oz[1] * 100.0 if (oz and oz[1] is not None) else None
            d, is_3d = _dist_cm(sh["x1"], sh["y1"], sh["z1"], tx, ty, tz)
            if best_d is None or d < best_d:
                best_d, best_foe, best_3d = d, p["name"], is_3d
                best_dz = round((sh["z1"] - tz) / 100.0, 1) if (sh["z1"] is not None and tz is not None) else None
                off = off_tank_m(p.get("tank"), oz[0] if oz else None, tx, ty, tz, sh["x1"], sh["y1"], sh["z1"])
        if best_d is not None:
            sh["nearest_m"] = round(best_d / 100.0, 1)
            sh["used_3d"] = bool(best_3d)
            sh["miss_vert_m"] = best_dz
            if best_d <= BLOCKED_NEAR_CM:
                sh["target"] = best_foe

        blocked_rpc = sh["blocked_exact"] or any(abs(bt - sh["end"]) <= 0.25 for bt in blocked_times)
        hit_lim = HP_DROP_3D_CM if best_3d else 1800.0
        def_lim = DEFLECT_3D_CM if best_3d else 1400.0
        # An exact BroadcastBlockedMessage fired on this shell's actor wins over a coincidental HP drop.
        if sh["blocked_exact"]:
            sh["outcome"] = "deflect"
            if best_foe and best_d <= BLOCKED_NEAR_CM:
                sh["target"] = best_foe
        elif best_foe and best_d <= hit_lim and hp_dropped(best_foe, sh["end"]):
            sh["outcome"] = "hit"
            sh["target"] = best_foe
        elif off is not None and off > BESIDE_M:
            sh["outcome"] = "miss"   # it stopped beside the tank, on the ground or a wall
        elif blocked_rpc:
            sh["outcome"] = "deflect"
            if best_foe and best_d <= BLOCKED_NEAR_CM:
                sh["target"] = best_foe
        elif best_foe and best_d <= def_lim:
            sh["outcome"] = "deflect"
            sh["target"] = best_foe
        else:
            sh["outcome"] = "miss"

    # Step 3: enrich with armor angle, elevation fallback (from shooter vs target z), spotted & ally context.
    for sh in shots:
        sh["me_target"] = bool(me and sh["target"] == me["name"])
        sh["target_tank"] = (pmap.get(sh["target"]) or {}).get("tank") if sh["target"] else None
        if sh["target"] and sh["outcome"] in ("hit", "deflect"):
            tx, ty, oz = tank_pos_z(sh["target"], sh["end"])
            if tx is not None and oz is not None:
                hull_deg, tz_m, turret_deg = oz
                rel_h = round(sh["z1"] / 100.0 - tz_m, 2) if (sh["z1"] is not None and tz_m is not None) else None
                sh["rel_h_m"] = rel_h
                mod = next((tag for ct, tag in module_cues.get(sh["target"], ()) if abs(ct - sh["end"]) <= 0.45), None)
                tclass = _tank_class((pmap.get(sh["target"]) or {}).get("tank"))
                part, panel, zone, plate, aband, exact_p, used_tur = classify_panel(
                    rel_h, tclass, hull_deg, turret_deg, tx, ty, sh["x0"], sh["y0"], module_cue=mod,
                    cut=turret_cut((pmap.get(sh["target"]) or {}).get("tank")),
                )
                sh["part"], sh["panel"], sh["zone"] = part, panel, zone
                sh["plate_angle"], sh["angle_band"] = plate, aband
                sh["exact_panel"], sh["used_turret_yaw"] = exact_p, used_tur
        if sh["dz_m"] is None and sh["by"] and sh["target"]:
            _, _, soz = tank_pos_z(sh["by"], sh["t"])
            _, _, toz = tank_pos_z(sh["target"], sh["end"])
            if soz and toz and soz[1] is not None and toz[1] is not None:
                sh["dz_m"] = round(soz[1] - toz[1], 1)
                sh["elev_band"] = _elev_band(sh["dz_m"])
        if sh["by"]:
            tl = timelines.get(sh["by"])
            if tl and tl.get("spotted") is not None:
                sh["spotted_firing"] = _in_windows(tl["spotted"], sh["t"])
            gap = nearest_ally_m(sh["by"], sh["t"])
            if gap is not None:
                sh["ally_near"] = gap <= NEAR_ALLY_M
    return shots


def _bucket(rows):
    n = len(rows)
    if not n:
        return None
    hits = sum(r["outcome"] == "hit" for r in rows)
    deflects = sum(r["outcome"] == "deflect" for r in rows)
    misses = n - hits - deflects
    exact_b = sum(r["blocked_exact"] for r in rows)
    dists = [r["dist_m"] for r in rows if r["dist_m"] is not None]
    speeds = [r["speed0"] for r in rows if r["speed0"] is not None]
    pitches = [r["pitch0"] for r in rows if r["pitch0"] is not None]
    angles = [r["plate_angle"] for r in rows if r["plate_angle"] is not None]
    return {
        "fired": n, "hits": hits, "bounces": deflects, "misses": misses,
        "exact_bounces": exact_b,
        "hit_rate": round(hits / n, 3),
        "bounce_rate": round(deflects / n, 3),
        "bounce_on_target": round(deflects / (hits + deflects), 3) if (hits + deflects) else None,
        "avg_dist_m": round(sum(dists) / len(dists), 1) if dists else None,
        "avg_speed": round(sum(speeds) / len(speeds), 1) if speeds else None,
        "avg_pitch": round(sum(pitches) / len(pitches), 1) if pitches else None,
        "avg_angle": round(sum(angles) / len(angles), 1) if angles else None,
    }


def _group_rows(rows, key_fn, order):
    grouped = defaultdict(list)
    for r in rows:
        k = key_fn(r)
        if k is not None:
            grouped[k].append(r)
    out = []
    for k, label in order:
        b = _bucket(grouped.get(k, ()))
        if b:
            out.append({"key": k, "label": label, **b})
    return out


def _group_dynamic(rows, key_fn):
    grouped = defaultdict(list)
    for r in rows:
        k = key_fn(r)
        if k:
            grouped[k].append(r)
    out = [{"key": k, "label": k, **_bucket(v)} for k, v in grouped.items()]
    return sorted(out, key=lambda x: (-x["fired"], x["label"]))


def _holistic_insights(summary):
    """Plain-language holistic coaching lines combining elevation, angle, range, ammo, and context."""
    tips = []
    by_elev = {r["key"]: r for r in summary["by_elevation"]}
    if "downhill" in by_elev and "uphill" in by_elev:
        dn, up = by_elev["downhill"], by_elev["uphill"]
        dist_note = (f" (avg range {round(dn['avg_dist_m'])} m vs. {round(up['avg_dist_m'])} m)"
                     if dn["avg_dist_m"] is not None and up["avg_dist_m"] is not None else "")
        if dn["fired"] >= 4 and up["fired"] >= 4 and dn["hit_rate"] - up["hit_rate"] >= 0.15:
            tips.append(f"Downhill shots connected {round(dn['hit_rate']*100)}% vs. {round(up['hit_rate']*100)}% uphill ({dn['fired']} and {up['fired']} shells){dist_note}.")
        elif up["fired"] >= 4 and up["hit_rate"] - dn["hit_rate"] >= 0.15:
            tips.append(f"Uphill shots connected {round(up['hit_rate']*100)}% vs. {round(dn['hit_rate']*100)}% downhill ({up['fired']} and {dn['fired']} shells){dist_note}.")
    by_ang = {r["key"]: r for r in summary["by_angle"]}
    if "steep" in by_ang and "straight" in by_ang:
        st, flat = by_ang["steep"], by_ang["straight"]
        st_br, fl_br = st["bounce_on_target"], flat["bounce_on_target"]
        if st["hits"] + st["bounces"] >= 3 and flat["hits"] + flat["bounces"] >= 3 and st_br is not None and fl_br is not None and st_br >= fl_br + 0.15:
            tips.append(f"Steeply angled impacts bounced {round(st_br*100)}% of the time vs. {round(fl_br*100)}% straight-on — armor angling was a major factor in this match.")
    by_spot = {r["key"]: r for r in summary["by_spotted"]}
    if "unspotted" in by_spot and "spotted" in by_spot:
        un, sp = by_spot["unspotted"], by_spot["spotted"]
        if un["fired"] >= 4 and sp["fired"] >= 4 and abs(un["hit_rate"] - sp["hit_rate"]) >= 0.15:
            better = "unspotted" if un["hit_rate"] > sp["hit_rate"] else "spotted"
            tips.append(f"Shots fired while {better} landed more often ({round(un['hit_rate']*100)}% unspotted vs. {round(sp['hit_rate']*100)}% spotted).")
    by_ally = {r["key"]: r for r in summary["by_ally"]}
    if "near" in by_ally and "isolated" in by_ally:
        nr, iso = by_ally["near"], by_ally["isolated"]
        if nr["fired"] >= 4 and iso["fired"] >= 4 and nr["hit_rate"] - iso["hit_rate"] >= 0.15:
            tips.append(f"Firing with a teammate within 120 m landed {round(nr['hit_rate']*100)}% vs. {round(iso['hit_rate']*100)}% isolated.")
    by_part = {r["key"]: r for r in (summary.get("by_part") or [])}
    if "turret" in by_part and "hull" in by_part:
        tr, hl = by_part["turret"], by_part["hull"]
        tr_br, hl_br = tr["bounce_on_target"], hl["bounce_on_target"]
        if tr["hits"] + tr["bounces"] >= 3 and hl["hits"] + hl["bounces"] >= 3 and tr_br is not None and hl_br is not None and abs(tr_br - hl_br) >= 0.15:
            tougher = "Turret" if tr_br > hl_br else "Hull"
            tips.append(f"{tougher} armor bounced {round(max(tr_br, hl_br)*100)}% of hits vs. {round(min(tr_br, hl_br)*100)}% on {'hull' if tougher == 'Turret' else 'turret'} ({tr['hits']+tr['bounces']}/{hl['hits']+hl['bounces']} impacts).")
    if summary.get("over_miss_count", 0) >= 3:
        tips.append(f"{summary['over_miss_count']} misses flew 3 m+ over or under a nearby tank in 3D — flat 2D replay views would have misread them as close.")
    cs = summary.get("clip_stats") or {}
    if cs.get("empty_reloads", 0) >= 5 and cs.get("clip_size", 1) and cs["clip_size"] > 1:
        tips.append(f"You emptied the {cs['clip_size']}-shell clip {cs['empty_reloads']} times vs. {cs['early_reloads']} early reloads.")
    return tips


def summarize_match(match):
    """Holistic 3D trajectory, armor-angle, ammo, and context breakdown for one match."""
    tel = match.get("telemetry") or {}
    shots = classify_match(match)
    if not shots:
        return None
    has_3d = sum(s["has_3d"] for s in shots)
    exact_b = sum(s["blocked_exact"] for s in shots)
    mine_shots = [s for s in shots if s["me_fired"]]
    on_me = [s for s in shots if s["me_target"]]
    over_misses = [s for s in shots if s["outcome"] == "miss" and s["nearest_m"] is not None and s["nearest_m"] <= 30
                   and s["miss_vert_m"] is not None and abs(s["miss_vert_m"]) >= 3.0]

    # Combined Elevation × Range matrix (holistic view).
    matrix = []
    for ek, elabel in ELEV_BANDS:
        for rk, rlabel in RANGE_BANDS:
            sub = [s for s in shots if s["elev_band"] == ek and s["range_band"] == rk]
            b = _bucket(sub)
            if b:
                matrix.append({"elev": elabel, "range": rlabel, **b})

    mines = tel.get("mines") or []
    missiles = tel.get("missiles") or []
    out = {
        "total": len(shots),
        "has_3d": has_3d,
        "exact_blocked": exact_b,
        "overall": _bucket(shots),
        "you": _bucket(mine_shots),
        "incoming_you": _bucket(on_me),
        "by_elevation": _group_rows(shots, lambda s: s["elev_band"], ELEV_BANDS),
        "by_range": _group_rows(shots, lambda s: s["range_band"], RANGE_BANDS),
        "by_angle": _group_rows(shots, lambda s: s["angle_band"], ANGLE_BANDS),
        "by_part": _group_rows(shots, lambda s: s["part"], PART_ORDER),
        "by_panel": _group_dynamic(shots, lambda s: s["panel"]),
        "by_zone": _group_dynamic(shots, lambda s: s["zone"]),
        "panel_elev": [
            {"part": pl, "elev": el, **b}
            for pk, pl in PART_ORDER for ek, el in ELEV_BANDS
            if (b := _bucket([s for s in shots if s["part"] == pk and s["elev_band"] == ek]))
        ],
        "by_ammo": _group_dynamic(shots, lambda s: s["ammo"]),
        "by_spotted": _group_rows(shots, lambda s: None if s["spotted_firing"] is None else ("spotted" if s["spotted_firing"] else "unspotted"),
                                  (("unspotted", "Unspotted"), ("spotted", "Spotted"))),
        "by_ally": _group_rows(shots, lambda s: None if s["ally_near"] is None else ("near" if s["ally_near"] else "isolated"),
                               (("near", "Ally ≤120 m"), ("isolated", "Isolated >120 m"))),
        "elev_range": matrix,
        "over_miss_count": len(over_misses),
        "mines": {"count": len(mines), "owners": len({m.get("owner") for m in mines if m.get("owner")})},
        "missiles": {"count": len(missiles), "ks27": sum(bool(m.get("ks27")) for m in missiles)},
        "clip_stats": tel.get("clip_stats") or {},
    }
    out["insights"] = _holistic_insights(out)
    return out


def _knockouts(match, classified, game):
    """Every part knocked out in one match, as the game reported it: {"game", "lives": {tank: players in it}, "out": [...]}.

    What broke, on whom and when is recorded. Which shell did it isn't, so `by` is the shell that struck
    that tank within 0.45 s (a bounce can break a track too), and None when there wasn't one (mines, fire, ramming, missiles)."""
    log = match["telemetry"].get("cue_log")
    if not log:
        return None
    people = {p["name"]: p for p in match["players"]}
    out = []
    for t, who, tag in log.get("ev") or ():
        kind = KNOCKED.fullmatch(log["tags"][tag])
        p = people.get(log["players"][who]) if who is not None else None
        if not kind or not p:
            continue
        near = min((s for s in classified if s["outcome"] in ("hit", "deflect") and s["target"] == p["name"] and abs(s["end"] - t) <= 0.45), key=lambda s: abs(s["end"] - t), default=None)
        out.append({"kind": kind[1].lower(), "t": t, "tank": p["tank"], "me": p["me"], "by": near["by_tank"] if near else None, "me_fired": bool(near and near["me_fired"]), "shell": id(near) if near else None})
    return {"game": game, "lives": Counter(p["tank"] for p in match["players"]), "mine": next((p["tank"] for p in match["players"] if p["me"]), None), "out": out}


def _crit_entry(tank, perspective, rows, shells):
    """How often this tank's parts are knocked out, seen from one side; None when no replay can tell."""
    taken, fired = perspective == "taken", perspective == "fired"
    games = [r for r in rows if (r["mine"] == tank if taken else r["lives"][tank])]
    if not games:
        return None
    ids = {r["game"]["match_id"] for r in games}
    out = [o for r in games for o in r["out"] if o["tank"] == tank and (o["me"] if taken else o["me_fired"] if fired else True)]
    landed = [s for s in shells if s["outcome"] in ("hit", "deflect") and s["game"]["match_id"] in ids]
    lives = len(games) if taken else sum(r["lives"][tank] for r in games)
    others = [o for r in rows for o in r["out"] if o["tank"] == tank and not o["me"]]
    other_lives = sum(r["lives"][tank] - (r["mine"] == tank) for r in rows)
    kinds, rest = Counter(o["kind"] for o in out), Counter(o["kind"] for o in others)
    return {"n": len(out), "lives": None if fired else lives, "landed": len(landed), "broke": len({o["shell"] for o in out if o["shell"]}),
            "kinds": [{"kind": k, "n": n, "others": rest[k] / other_lives if taken and other_lives else None} for k, n in kinds.most_common()],
            "others_lives": other_lives if taken else None,
            "by": [{"tank": k, "n": n} for k, n in Counter(o["by"] for o in out if o["by"]).most_common(5)] if not fired else []}


def _collect_all(db, me=None):
    """Classify every shell in every replay: (all_shots, matches_total, matches_3d, exact_blocked, mines, missiles, knockouts)."""
    rows = db.execute(
        f"SELECT m.match_id, m.started_at, m.map, m.duration_s, m.status, w.winner, e.data"
        f" FROM matches m JOIN match_extra e USING (match_id) LEFT JOIN match_winner w USING (match_id)"
        f" WHERE {REAL_MATCH} AND json_extract(e.data, '$.telemetry.shots') IS NOT NULL"
    ).fetchall()
    if not rows:
        return [], 0, 0, 0, 0, 0, []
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

    all_shots, knocked = [], []
    matches_3d = matches_total = exact_blocked = total_mines = total_missiles = 0
    for r in rows:
        extra = json.loads(r["data"])
        tel = extra.get("telemetry") or {}
        if not tel.get("shots"):
            continue
        matches_total += 1
        fake_match = {
            "match_id": r["match_id"], "map": r["map"], "duration_s": r["duration_s"],
            "players": players_by_match.get(r["match_id"], []),
            "deaths": deaths_by_match.get(r["match_id"], []),
            "telemetry": tel, "review": {},
        }
        classified = classify_match(fake_match)
        if any(s["has_3d"] for s in classified):
            matches_3d += 1
        mine = next((p for p in fake_match["players"] if p["me"]), None)
        won = None if not mine or mine["team"] is None or r["winner"] is None else r["winner"] == mine["team"]
        game = {"match_id": r["match_id"], "started_at": r["started_at"], "map": r["map"], "won": won, "tank": mine["tank"] if mine else None}
        for s in classified:
            s["game"] = game
        if (k := _knockouts(fake_match, classified, game)):
            knocked.append(k)
        exact_blocked += sum(s["blocked_exact"] for s in classified)
        total_mines += len(tel.get("mines") or ())
        total_missiles += len(tel.get("missiles") or ())
        all_shots.extend(classified)

    return all_shots, matches_total, matches_3d, exact_blocked, total_mines, total_missiles, knocked


def cross_summary(db, me=None):
    """Aggregate 3D shot, trajectory, armor-angle, and context stats across all matches."""
    all_shots, matches_total, matches_3d, exact_blocked, total_mines, total_missiles, _ = _collected(db, me)   # the Armor page asks for both at once
    if not all_shots:
        return None
    mine = [s for s in all_shots if s["me_fired"]]
    on_me = [s for s in all_shots if s["me_target"]]
    out = {
        "matches": matches_total,
        "matches_3d": matches_3d,
        "total": len(all_shots),
        "exact_blocked": exact_blocked,
        "overall": _bucket(all_shots),
        "you": _bucket(mine),
        "incoming_you": _bucket(on_me),
        "by_elevation": _group_rows(all_shots, lambda s: s["elev_band"], ELEV_BANDS),
        "by_range": _group_rows(all_shots, lambda s: s["range_band"], RANGE_BANDS),
        "by_angle": _group_rows(all_shots, lambda s: s["angle_band"], ANGLE_BANDS),
        "by_part": _group_rows(all_shots, lambda s: s["part"], PART_ORDER),
        "by_panel": _group_dynamic(all_shots, lambda s: s["panel"]),
        "by_zone": _group_dynamic(all_shots, lambda s: s["zone"]),
        "panel_elev": [
            {"part": pl, "elev": el, **b}
            for pk, pl in PART_ORDER for ek, el in ELEV_BANDS
            if (b := _bucket([s for s in all_shots if s["part"] == pk and s["elev_band"] == ek]))
        ],
        "by_ammo": _group_dynamic(all_shots, lambda s: s["ammo"]),
        "by_spotted": _group_rows(all_shots, lambda s: None if s["spotted_firing"] is None else ("spotted" if s["spotted_firing"] else "unspotted"),
                                  (("unspotted", "Unspotted"), ("spotted", "Spotted"))),
        "by_ally": _group_rows(all_shots, lambda s: None if s["ally_near"] is None else ("near" if s["ally_near"] else "isolated"),
                               (("near", "Ally ≤120 m"), ("isolated", "Isolated >120 m"))),
        "over_miss_count": sum(1 for s in all_shots if s["outcome"] == "miss" and s["nearest_m"] is not None
                               and s["nearest_m"] <= 30 and s["miss_vert_m"] is not None and abs(s["miss_vert_m"]) >= 3.0),
        "elev_range": [
            {"elev": el, "range": rl, **b}
            for ek, el in ELEV_BANDS for rk, rl in RANGE_BANDS
            if (b := _bucket([s for s in all_shots if s["elev_band"] == ek and s["range_band"] == rk]))
        ],
        "mines": total_mines,
        "missiles": total_missiles,
    }
    out["insights"] = _holistic_insights(out)
    return out


# ---- Armor page: where shells land on each tank ------------------------------------------------
ZONE_KEYS = ("Front", "Left side", "Right side", "Rear")
PART_KEYS = ("turret", "hull", "lower")
PERSPECTIVES = ("taken", "fired", "all")


def _armor_entry(rows, perspective):
    """One tank's armor picture from shells that landed on it (hit = damaged it, bounce = deflected)."""
    on = [r for r in rows if r["outcome"] in ("hit", "deflect")]
    cells = defaultdict(lambda: [0, 0, 0])
    unplaced = 0
    for r in on:
        if r["part"] is None or r["zone"] is None:
            unplaced += 1
            continue
        c = cells[(r["part"], r["zone"])]
        c[0 if r["outcome"] == "hit" else 1] += 1
        c[2] += bool(r["exact_panel"])
    hits = sum(r["outcome"] == "hit" for r in on)

    def band(key_fn, order):
        return [
            {"key": k, "label": label, "hits": b["hits"], "bounces": b["bounces"], "n": b["hits"] + b["bounces"],
             "bounce_on_target": b["bounce_on_target"]}
            for k, label in order
            if (b := _bucket([r for r in on if key_fn(r) == k])) and (b["hits"] + b["bounces"])
        ]

    pens = defaultdict(lambda: [0, 0])
    for r in on:
        if r["panel"] is None:
            continue
        other = r["by_tank"] if perspective != "fired" else None
        pens[(r["panel"], other, r["ammo"])][0 if r["outcome"] == "hit" else 1] += 1
    pen_top = sorted(
        ({"panel": k[0], "tank": k[1], "ammo": k[2], "hits": v[0], "bounces": v[1]} for k, v in pens.items() if v[0]),
        key=lambda x: (-x["hits"], -x["bounces"], x["panel"]))[:10]
    return {
        "n": len(on), "hits": hits, "bounces": len(on) - hits,
        "exact_bounces": sum(r["blocked_exact"] for r in on if r["outcome"] == "deflect"),
        "exact_panels": sum(bool(r["exact_panel"]) for r in on),
        "unplaced": unplaced,
        "cells": [{"part": p, "zone": z, "hits": v[0], "bounces": v[1], "exact": v[2]} for (p, z), v in sorted(cells.items())],
        "by_angle": band(lambda r: r["angle_band"], ANGLE_BANDS),
        "by_range": band(lambda r: r["range_band"], RANGE_BANDS),
        "by_ammo": [{"label": x["label"], "hits": x["hits"], "bounces": x["bounces"], "n": x["hits"] + x["bounces"]}
                    for x in _group_dynamic(on, lambda r: r["ammo"])[:8]],
        "pen_top": pen_top,
    }


_armor_shots = OrderedDict()   # data fingerprint -> _collect_all: every filter change reads the same shells
_armor_lock = threading.Lock()


def _collected(db, me):
    key = (db.execute("PRAGMA database_list").fetchone()["file"] or id(db), me, *db.execute(
        f"SELECT COUNT(*), COALESCE(SUM({SIZE}(data)), 0) FROM match_extra").fetchone(),
        *db.execute("SELECT COUNT(winner), COALESCE(SUM(winner), 0) FROM match_winner").fetchone())
    with _armor_lock:
        if key not in _armor_shots:
            _armor_shots.clear()
            _armor_shots[key] = _collect_all(db, me)
        return _armor_shots[key]


def armor_summary(db, me=None, days=None, match_id=None, result=None, map_name=None, now=None):
    """Armor impact data for the Armor page, per tank and per point of view.

    taken: shells that hit YOU, grouped by the tank you drove. fired: shells YOU fired that reached a
    tank, grouped by the tank you hit. all: every shell at every player, grouped by the tank hit.
    Zones and parts are estimated from the impact point against the target's hull and turret facing.

    `days`, `match_id` and `map_name` narrow every number. `result` ("win", "loss", "none") narrows
    them too, except `versus`: your wins beside your losses under the other filters."""
    all_shots, matches_total, matches_3d, *_, knocked = _collected(db, me)
    if not all_shots:
        return None
    since = ((now or datetime.now()) - timedelta(days=days)).isoformat() if days else ""
    games = {s["game"]["match_id"]: s["game"] for s in all_shots}
    counts = Counter(s["game"]["match_id"] for s in all_shots if s["me_target"] and s["outcome"] in ("hit", "deflect"))
    listed = sorted(({**g, "taken": counts.get(g["match_id"], 0)} for g in games.values()), key=lambda g: g["started_at"] or "", reverse=True)
    keep = {g["match_id"] for g in games.values() if (g["started_at"] or "") >= since and (not map_name or g["map"] == map_name)}
    if match_id:
        keep &= {match_id}
    wanted = {"win": True, "loss": False, "none": None}
    chosen = {i for i in keep if result not in wanted or games[i]["won"] is wanted[result]}

    def views(ids):
        groups = {p: defaultdict(list) for p in PERSPECTIVES}
        for s in all_shots:
            if s["game"]["match_id"] not in ids or not s["target_tank"] or s["outcome"] not in ("hit", "deflect"):
                continue
            groups["all"][s["target_tank"]].append(s)
            if s["me_target"]:
                groups["taken"][s["target_tank"]].append(s)
            if s["me_fired"]:
                groups["fired"][s["target_tank"]].append(s)
        told = [k for k in knocked if k["game"]["match_id"] in ids]
        return {p: {tank: {**_armor_entry(rows, p), "crits": _crit_entry(tank, p, told, rows), "games": len({s["game"]["match_id"] for s in rows})}
                    for tank, rows in sorted(groups[p].items(), key=lambda kv: -len(kv[1]))} for p in PERSPECTIVES}
    tally = Counter("win" if games[i]["won"] else "none" if games[i]["won"] is None else "loss" for i in keep)
    return {"matches": len(chosen), "matches_all": matches_total, "matches_3d": matches_3d,
            "total": sum(s["game"]["match_id"] in chosen for s in all_shots), "total_all": len(all_shots),
            "results": {k: tally.get(k, 0) for k in ("win", "loss", "none")}, "games": listed,
            "maps": sorted({g["map"] for g in games.values() if g["map"]}),
            "perspectives": views(chosen),
            "versus": {k: views({i for i in keep if games[i]["won"] is wanted[k]}) for k in ("win", "loss")}}
