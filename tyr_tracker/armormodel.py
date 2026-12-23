"""A tank's real armour mesh and top-down silhouette from Stoke Games' GameData
(assets/models/vehicles/<code>.glb and <code>-armor.json), flattened into small JSON
for the 3D armor viewer, the 2D replay, and the 3D isometric view. No dependencies.

Mesh axes (glTF): x is forward, y is up, z is right. Units are metres.
Each triangle carries the plate thickness (mm) from armor.json `triangles[t][0]`,
plus `part` (0 hull, 1 turret, 2 lower/tracks/wheels) and optional `absorb`/`module` flags.
Triangle winding is verified against the GLB vertex NORMAL attribute so normals face outward."""
import bisect
import json
import math
import struct
from pathlib import Path

from . import gamedata

_cache = {}
_sil_cache = None


def _resolve(tank):
    if not tank:
        return None
    tanks = gamedata.catalog().get("tanks") or {}
    if tank in tanks:
        return tank
    low = str(tank).strip().lower()
    for code, t in tanks.items():
        if code.lower() == low or (t.get("name") or "").lower() == low:
            return code
    return None


# The parts of a tank that can be knocked out, as GameData names them. A triangle's `spot` is its place here plus one, 0 for none.
SPOTS = ["track", "turret", "gun", "engine", "fire", "ability", "bonus"]


def model(tank):
    """{code, name, cls, pos: [x,y,z cm ints...], tri: [a,b,c...], thick: [...], part: [0|1|2...], absorb: [0|1...]} or None."""
    code = _resolve(tank)
    if not code:
        return None
    if code in _cache:
        return _cache[code]
    base = gamedata.ROOT / "assets" / "models" / "vehicles"
    glb, armor = base / f"{code.lower()}.glb", base / f"{code.lower()}-armor.json"
    out = None
    try:
        out = _build(code, glb.read_bytes(), json.loads(armor.read_text(encoding="utf-8")))
    except (OSError, ValueError, KeyError, struct.error):
        out = None
    if out:
        t = gamedata.catalog()["tanks"][code]
        out.update(code=code, name=t.get("name"), cls=t.get("class"))
    _cache[code] = out
    return out


def _read_accessor(blob, binstart, views, acc, i):
    a = acc[i]
    v = views[a["bufferView"]]
    ctype = a["componentType"]
    fmt = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}[ctype]
    comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    off = binstart + v.get("byteOffset", 0) + a.get("byteOffset", 0)
    size = struct.calcsize(fmt)
    stride = v.get("byteStride") or size * comps
    return [struct.unpack_from("<" + fmt * comps, blob, off + k * stride) for k in range(a["count"])]


def _build(code, blob, armor):
    if blob[:4] != b"glTF":
        return None   # a Git LFS pointer, not the model
    n = struct.unpack_from("<I", blob, 12)[0]
    j = json.loads(blob[20:20 + n])
    binstart = 20 + n + 8
    views, acc = j["bufferViews"], j["accessors"]

    nodes = j.get("nodes") or []
    skin_joints = (j.get("skins") or [{}])[0].get("joints") or []
    parent = {}
    for i, nd in enumerate(nodes):
        for c in nd.get("children") or ():
            parent[c] = i

    def under(i, word):
        while i is not None:
            if word in (nodes[i].get("name") or "").lower():
                return True
            i = parent.get(i)
        return False

    kind = []
    for jt in skin_joints:
        nm = (nodes[jt].get("name") or "").lower()
        kind.append(1 if under(jt, "turret") else 2 if ("wheel" in nm or "track" in nm) else 0)

    th = armor.get("triangles") or []
    is_absorb = armor.get("isAbsorb") or []
    is_module = armor.get("isModule") or []
    ids, named = armor.get("moduleIds") or [], armor.get("modules") or {}
    spot = []

    all_pos = []
    tri = []
    thick = []
    part = []
    absorb = []
    tri_offset = 0

    for mesh in j.get("meshes") or ():
        for prim in mesh.get("primitives") or ():
            at = prim.get("attributes") or {}
            if "POSITION" not in at or "indices" not in prim:
                continue
            pos = _read_accessor(blob, binstart, views, acc, at["POSITION"])
            norms = _read_accessor(blob, binstart, views, acc, at["NORMAL"]) if "NORMAL" in at else None
            idx = [x[0] for x in _read_accessor(blob, binstart, views, acc, prim["indices"])]
            joints = _read_accessor(blob, binstart, views, acc, at["JOINTS_0"]) if "JOINTS_0" in at else None
            vbase = len(all_pos)
            all_pos.extend(pos)
            tri_n = len(idx) // 3
            for t in range(tri_n):
                a, b, c = idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]
                gt = tri_offset + t
                if joints:
                    k = [kind[joints[v][0]] if joints[v][0] < len(kind) else 0 for v in (a, b, c)]
                    p = max(set(k), key=k.count)
                else:
                    p = 0
                cy = (pos[a][1] + pos[b][1] + pos[c][1]) / 3
                if p == 0 and cy < 0.85:
                    p = 2
                # Verify winding order against GLB vertex normals so face normals point outward.
                if norms:
                    pa, pb, pc = pos[a], pos[b], pos[c]
                    ux, uy, uz = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
                    vx, vy, vz = pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]
                    gx = uy * vz - uz * vy
                    gy = uz * vx - ux * vz
                    gz = ux * vy - uy * vx
                    nx = norms[a][0] + norms[b][0] + norms[c][0]
                    ny = norms[a][1] + norms[b][1] + norms[c][1]
                    nz = norms[a][2] + norms[b][2] + norms[c][2]
                    if gx * nx + gy * ny + gz * nz < 0:
                        b, c = c, b
                part.append(p)
                thick.append(th[gt][0] if gt < len(th) else 0)
                absorb.append(1 if (gt < len(is_absorb) and is_absorb[gt]) else (2 if (gt < len(is_module) and is_module[gt]) else 0))
                kind_of = (named.get(str(ids[gt])) or {}).get("moduleType") if gt < len(ids) and ids[gt] else None
                spot.append(SPOTS.index(kind_of) + 1 if kind_of in SPOTS else 0)
                tri += [vbase + a, vbase + b, vbase + c]
            tri_offset += tri_n

    if not all_pos or not tri:
        return None
    flat = [round(v * 100) for p in all_pos for v in p]
    return {"pos": flat, "tri": tri, "thick": thick, "part": part, "absorb": absorb, "spot": spot,
            "pivot": _joint(j, blob, binstart, "jnt_turret"), "gun": _gun(code, j)}


# The armor meshes leave the gun out. Where it starts and ends is in their joints; how thick it is
# isn't, so that was measured on Stoke Games' full models: the barrel's radius and the muzzle's, in cm.
BARRELS = {"Blink": (8, 12), "Brawler": (15, 18), "Burn": (23, 34), "Bush": (22, 24), "CanOpener": (20, 30), "Deadeye": (19, 32),
           "Drone": (9, 12), "Healer": (12, 19), "Ram": (19, 21), "Ranger": (11, 18), "Recall": (13, 15), "Seeker": (12, 18),
           "Sentinel": (17, 30), "Slow": (19, 28), "Sonar": (22, 22), "Stealth": (12, 17), "Terrapin": (20, 24),
           "Vanguard": (13, 21), "Vtol": (7, 8), "Wall": (15, 25)}


def _gun(code, j):
    """{at: [x, y, z] of the joint it tips about, length, r, muzzle} in cm, or None."""
    nodes = j.get("nodes") or []
    ids, parent = {nd.get("name"): i for i, nd in enumerate(nodes)}, {c: i for i, nd in enumerate(nodes) for c in nd.get("children") or ()}
    if "jnt_gun" not in ids or "jnt_muzzle" not in ids:
        return None

    def world(i):
        nd = nodes[i]
        own = nd.get("matrix") or _trs(nd.get("translation", (0, 0, 0)), nd.get("rotation", (0, 0, 0, 1)), nd.get("scale", (1, 1, 1)))
        return _mul(world(parent[i]), own) if i in parent else own
    at, tip = ([round(v * 100) for v in world(ids[n])[12:15]] for n in ("jnt_gun", "jnt_muzzle"))
    if tip[0] <= at[0]:
        return None
    r, muzzle = BARRELS.get(code, (15, 20))
    return {"at": at, "length": tip[0] - at[0], "r": r, "muzzle": muzzle}


def _joint(j, blob, binstart, name):
    """[x, y, z] in cm of a joint, or None. A joint's inverse bind matrix moves it to the
    origin, so with no rotation its place is minus the translation."""
    skin = (j.get("skins") or [{}])[0]
    if "inverseBindMatrices" not in skin:
        return None
    views, acc = j["bufferViews"], j["accessors"]
    names = [(j["nodes"][n].get("name") or "") for n in skin.get("joints") or ()]
    if name not in names:
        return None
    m = _read_accessor_mat4(blob, binstart, views, acc, skin["inverseBindMatrices"], names.index(name))
    if any(abs(m[k] - (k % 5 == 0)) > 0.01 for k in (0, 1, 2, 4, 5, 6, 8, 9, 10)):
        return None
    return [round(-m[k] * 100) for k in (12, 13, 14)]


def _read_accessor_mat4(blob, binstart, views, acc, i, index):
    a = acc[i]
    v = views[a["bufferView"]]
    return struct.unpack_from("<16f", blob, binstart + v.get("byteOffset", 0) + a.get("byteOffset", 0) + index * (v.get("byteStride") or 64))


# Tanks whose ability changes their shape, and how many moments of the game's animation of it are kept.
DEPLOYED = {"Vtol": 12, "CanOpener": 18}


def _glb(path):
    """(json, blob, where the binary part starts) of a GLB, or None for a Git LFS pointer."""
    blob = path.read_bytes()
    if blob[:4] != b"glTF":
        return None
    n = struct.unpack_from("<I", blob, 12)[0]
    return json.loads(blob[20:20 + n]), blob, 20 + n + 8


def _mul(a, b):
    """Two 4 x 4 matrices, columns first as glTF stores them."""
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def _trs(t, q, s):
    x, y, z, w = q
    return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
            2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
            2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
            t[0], t[1], t[2], 1]


def _poses(j, blob, start, count):
    """(seconds, [{joint name: matrix}]): `count` moments spread over a file's animation."""
    views, acc, nodes = j["bufferViews"], j["accessors"], j["nodes"]
    anim = j["animations"][0]
    parent = {c: i for i, nd in enumerate(nodes) for c in nd.get("children") or ()}
    tracks, seconds = {}, 0.0
    for ch in anim["channels"]:
        sampler = anim["samplers"][ch["sampler"]]
        times = [v[0] for v in _read_accessor(blob, start, views, acc, sampler["input"])]
        tracks[ch["target"]["node"], ch["target"]["path"]] = (times, _read_accessor(blob, start, views, acc, sampler["output"]))
        seconds = max(seconds, times[-1])

    def value(i, path, rest, t):
        times, values = tracks.get((i, path), ((), ()))
        if not times:
            return nodes[i].get(path, rest)
        return values[min(range(len(times)), key=lambda k: abs(times[k] - t))]

    out = []
    for f in range(count):
        t, world = seconds * f / (count - 1), {}

        def place(i):
            if i not in world:
                nd = nodes[i]
                own = nd.get("matrix") or _trs(value(i, "translation", (0, 0, 0), t), value(i, "rotation", (0, 0, 0, 1), t), value(i, "scale", (1, 1, 1), t))
                world[i] = _mul(place(parent[i]), own) if i in parent else own
            return world[i]
        out.append({nodes[i].get("name"): place(i) for i in j["skins"][0]["joints"]})
    return seconds, out


def deployed(tank):
    """A tank changing shape, Ikarus into its jet or Arbalest into siege mode: {seconds, frames:
    [[x, y, z cm ints...], ...], pivots: [[x, y, z]], guns: [[x, y, z, length]]}, or None. The corners
    are those of model(tank), moved by the game's own animation; changing back is the same run backwards."""
    code = _resolve(tank)
    if code not in DEPLOYED:
        return None
    key = f"{code} deployed"
    if key in _cache:
        return _cache[key]
    base, out = gamedata.ROOT / "assets" / "models" / "vehicles", None
    try:
        mesh, moves = _glb(base / f"{code.lower()}.glb"), _glb(base / f"{code.lower()}-deployed-enter.glb")
        if mesh and moves:
            seconds, poses = _poses(*moves, DEPLOYED[code])
            place = lambda pose, name: [round(v * 100) for v in pose[name][12:15]]
            out = {"seconds": round(seconds, 2), "frames": _skinned(*mesh, poses), "pivots": [place(p, "jnt_turret") for p in poses],
                   "guns": [[*place(p, "jnt_gun"), place(p, "jnt_muzzle")[0] - place(p, "jnt_gun")[0]] for p in poses]}
    except (OSError, ValueError, KeyError, IndexError, struct.error):
        out = None
    _cache[key] = out
    return out


def _skinned(j, blob, start, poses):
    views, acc, skin = j["bufferViews"], j["accessors"], j["skins"][0]
    names = [j["nodes"][n].get("name") for n in skin["joints"]]
    binds = [_read_accessor_mat4(blob, start, views, acc, skin["inverseBindMatrices"], k) for k in range(len(names))]
    corners = []
    for mesh in j["meshes"]:
        for prim in mesh["primitives"]:
            at = prim["attributes"]
            if "POSITION" in at and "indices" in prim:
                corners += zip(*(_read_accessor(blob, start, views, acc, at[k]) for k in ("POSITION", "JOINTS_0", "WEIGHTS_0")))
    frames = []
    for pose in poses:
        moved = [_mul(pose[name], bind) for name, bind in zip(names, binds)]
        flat = []
        for p, joints, weights in corners:
            total = sum(weights) or 1
            for r in range(3):
                flat.append(round(100 * sum(w * (moved[k][r] * p[0] + moved[k][4 + r] * p[1] + moved[k][8 + r] * p[2] + moved[k][12 + r])
                                            for k, w in zip(joints, weights) if w) / total))
        frames.append(flat)
    return frames


def _simplify(line, slack):
    """A line of points without those that lie within `slack` of a straight run between two others."""
    if len(line) < 3:
        return line
    (xa, za), (xb, zb) = line[0], line[-1]
    length = math.hypot(xb - xa, zb - za)
    off = [abs((x - xa) * (zb - za) - (z - za) * (xb - xa)) / length if length else math.hypot(x - xa, z - za) for x, z in line]
    k = max(range(len(line)), key=off.__getitem__)
    return [line[0], line[-1]] if off[k] <= slack else _simplify(line[:k + 1], slack)[:-1] + _simplify(line[k:], slack)


def _outline(tris, slices=40):
    """The shape of some triangles seen from above, as one polygon of (x forward, z right) points: how far they reach
    to each side at `slices` places along their length."""
    xs = [p[0] for t in tris for p in t]
    if not xs or max(xs) - min(xs) < 0.05:
        return []
    x0, step = min(xs), (max(xs) - min(xs)) / slices
    # Two cuts to a slice, so a sudden step in the side isn't cut off at an angle; just inside both ends.
    at = [x0 + step / 2 * min(slices * 2 - 0.04, max(0.04, i)) for i in range(slices * 2 + 1)]
    cuts = [[math.inf, -math.inf] for _ in at]
    for a, b, c in tris:   # each edge goes only to the cuts it crosses
        for (xa, za), (xb, zb) in ((a, b), (b, c), (c, a)):
            if xa == xb:
                continue
            first, last = (xa, xb) if xa < xb else (xb, xa)
            for i in range(bisect.bisect_left(at, first), bisect.bisect_right(at, last)):
                z, cut = za + (zb - za) * (at[i] - xa) / (xb - xa), cuts[i]
                if z < cut[0]:
                    cut[0] = z
                if z > cut[1]:
                    cut[1] = z
    rows = []
    for i in range(slices + 1):
        near = [c for c in cuts[max(0, i * 2 - 1):i * 2 + 2] if c[1] >= c[0]]
        if near:
            rows.append((x0 + step * i, min(c[0] for c in near), max(c[1] for c in near)))
    right, left = _simplify([(x, hi) for x, _, hi in rows], 0.04), _simplify([(x, lo) for x, lo, _ in rows], 0.04)
    return [[round(x, 2), round(z, 2)] for x, z in right + left[::-1]]


def _silhouette_for(code):
    m = model(code)
    if not m:
        return None
    pos, tri, part = m["pos"], m["tri"], m["part"]
    # Convert cm back to metres (x fwd, y up, z right).
    def v_xz_y(vi):
        return pos[vi * 3] / 100.0, pos[vi * 3 + 2] / 100.0, pos[vi * 3 + 1] / 100.0

    flat = [[v_xz_y(vi)[:2] for vi in tri[t * 3:t * 3 + 3]] for t in range(len(part))]   # each plate from above
    hull_pts, turret_pts, turret_3d = [], [], []
    all_x, all_z = [], []   # the hull and tracks only: a turret that hangs over the tail doesn't make the tank longer
    for t in range(len(part)):
        p = part[t]
        for k in range(3):
            x, z, y = v_xz_y(tri[t * 3 + k])
            if p != 1:
                all_x.append(x); all_z.append(z)
            if p == 1:
                turret_pts.append((x, z))
                turret_3d.append((x, z, y))
            elif p == 0:
                hull_pts.append((x, z))

    if not hull_pts:
        hull_pts = [(pos[i * 3] / 100.0, pos[i * 3 + 2] / 100.0) for i in range(len(pos) // 3)]

    # Tracks and wheels on each side. What lies in the middle, under the hull, isn't seen from above.
    side = lambda s: _outline([t for t, p in zip(flat, part) if p == 2 and all(s * z > 0.15 for _, z in t)], 12)
    hull_poly = _outline([t for t, p in zip(flat, part) if p == 0] or flat)

    # Separate turret body from the long gun barrel (barrel points forward along +x and is narrow in z).
    turret_poly = []
    tx = tl = tw = th = gl = gy = 0.0
    if turret_3d:
        ys = [p[2] for p in turret_3d]
        th = max(ys)
        # Turret body points: exclude narrow forward barrel tip (|z| < 0.42 and x > median).
        xs_sorted = sorted(p[0] for p in turret_3d)
        body_x_max = max(xs_sorted[int(len(xs_sorted) * 0.85)], 0.5)
        body_pts = [(x, z) for x, z, _ in turret_3d if abs(z) > 0.40 or x <= body_x_max]
        if not body_pts:
            body_pts = turret_pts
        bxs = [p[0] for p in body_pts]; bzs = [p[1] for p in body_pts]
        # The turret turns about its joint, not the middle of its plates.
        tx = m["pivot"][0] / 100.0 if m.get("pivot") else (min(bxs) + max(bxs)) * 0.5
        tl = max(0.4, (max(bxs) - min(bxs)) * 0.5)
        tw = max(0.4, (max(bzs) - min(bzs)) * 0.5)
        # Express turret polygon relative to that pivot so it rotates cleanly with turret yaw!
        body = [t for t, p in zip(flat, part) if p == 1 and any(abs(z) > 0.40 or x <= body_x_max for x, z in t)]
        turret_poly = _outline([[(x - tx, z) for x, z in t] for t in body])
        gun = m.get("gun")
        gl = (gun["at"][0] + gun["length"]) / 100.0 - tx if gun else max(tl + 1.5, max(p[0] for p in turret_3d) - tx)
        gy = gun["at"][1] / 100.0 if gun else sum(ys) / len(ys)

    elif m.get("pivot") and m.get("gun"):   # no plates of its own, but the gun still turns
        tx, gun = m["pivot"][0] / 100.0, m["gun"]
        gl, gy = (gun["at"][0] + gun["length"]) / 100.0 - tx, gun["at"][1] / 100.0

    if not all_x:
        all_x, all_z = [p[0] for p in hull_pts], [p[1] for p in hull_pts]
    L0, L1 = min(all_x), max(all_x)
    W = max(abs(min(all_z)), abs(max(all_z)))
    # Estimate hull top height excluding turret.
    hull_y = [pos[tri[t * 3 + k] * 3 + 1] / 100.0 for t in range(len(part)) if part[t] == 0 for k in range(3)]
    hull_top = max(hull_y) if hull_y else max(pos[1::3]) / 100.0 * 0.65

    return {
        "code": code,
        "name": m.get("name"),
        "cls": m.get("cls"),
        "L0": round(L0, 2),
        "L1": round(L1, 2),
        "W": round(W, 2),
        "H": round(hull_top, 2),
        "tx": round(tx, 2),
        "tl": round(tl, 2),
        "tw": round(tw, 2),
        "th": round(th or hull_top, 2),
        "gl": round(gl, 2),
        "gy": round(gy or hull_top, 2),
        "hull": hull_poly,
        "turret": turret_poly,
        "tracks": [poly for poly in (side(-1), side(1)) if len(poly) >= 3],
    }


def silhouettes():
    """Precomputed real top-down silhouettes and 3D dimensions for all available tanks."""
    global _sil_cache
    if _sil_cache is not None:
        return _sil_cache
    out = {}
    for code in (gamedata.catalog().get("tanks") or {}):
        s = _silhouette_for(code)
        if s:
            out[code] = s
    _sil_cache = out
    return out
