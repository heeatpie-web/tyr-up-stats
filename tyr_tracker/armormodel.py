"""A tank's real armour mesh and top-down silhouette from Stoke Games' GameData
(assets/models/vehicles/<code>.glb and <code>-armor.json), flattened into small JSON
for the 3D armor viewer, the 2D replay, and the 3D isometric view. No dependencies.

Mesh axes (glTF): x is forward, y is up, z is right. Units are metres.
Each triangle carries the plate thickness (mm) from armor.json `triangles[t][0]`,
plus `part` (0 hull, 1 turret, 2 lower/tracks/wheels) and optional `absorb`/`module` flags.
Triangle winding is verified against the GLB vertex NORMAL attribute so normals face outward."""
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
                tri += [vbase + a, vbase + b, vbase + c]
            tri_offset += tri_n

    if not all_pos or not tri:
        return None
    flat = [round(v * 100) for p in all_pos for v in p]
    return {"pos": flat, "tri": tri, "thick": thick, "part": part, "absorb": absorb,
            "pivot": _turret_pivot(j, blob, binstart, views, acc)}


def _turret_pivot(j, blob, binstart, views, acc):
    """[x, y, z] in cm of the joint the turret turns about, or None. A joint's inverse bind
    matrix moves it to the origin, so with no rotation its place is minus the translation."""
    skin = (j.get("skins") or [{}])[0]
    if "inverseBindMatrices" not in skin:
        return None
    names = [(j["nodes"][n].get("name") or "") for n in skin.get("joints") or ()]
    if "jnt_turret" not in names:
        return None
    m = _read_accessor_mat4(blob, binstart, views, acc, skin["inverseBindMatrices"], names.index("jnt_turret"))
    if any(abs(m[k] - (k % 5 == 0)) > 0.01 for k in (0, 1, 2, 4, 5, 6, 8, 9, 10)):
        return None
    return [round(-m[k] * 100) for k in (12, 13, 14)]


def _read_accessor_mat4(blob, binstart, views, acc, i, index):
    a = acc[i]
    v = views[a["bufferView"]]
    return struct.unpack_from("<16f", blob, binstart + v.get("byteOffset", 0) + a.get("byteOffset", 0) + index * (v.get("byteStride") or 64))


def _radial_outline(pts, cx=0.0, cz=0.0, bins=24):
    """Build a compact top-down (x fwd, z right) polygon by taking the farthest point in each angular bin."""
    if not pts:
        return []
    best = [None] * bins
    for x, z in pts:
        dx, dz = x - cx, z - cz
        r2 = dx * dx + dz * dz
        if r2 < 1e-6:
            continue
        ang = math.atan2(dz, dx)
        b = int(((ang + math.pi) / (2 * math.pi)) * bins) % bins
        if best[b] is None or r2 > best[b][0]:
            best[b] = (r2, [round(x, 2), round(z, 2)])
    return [p[1] for p in best if p is not None]


def _silhouette_for(code):
    m = model(code)
    if not m:
        return None
    pos, tri, part = m["pos"], m["tri"], m["part"]
    # Convert cm back to metres (x fwd, y up, z right).
    def v_xz_y(vi):
        return pos[vi * 3] / 100.0, pos[vi * 3 + 2] / 100.0, pos[vi * 3 + 1] / 100.0

    hull_pts, turret_pts, turret_3d, lower_l, lower_r = [], [], [], [], []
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
            elif p == 2:
                if z < -0.15:
                    lower_l.append((x, z))
                elif z > 0.15:
                    lower_r.append((x, z))
            else:
                hull_pts.append((x, z))

    if not hull_pts:
        hull_pts = [(pos[i * 3] / 100.0, pos[i * 3 + 2] / 100.0) for i in range(len(pos) // 3)]

    def box_of(pts):
        if not pts:
            return None
        xs = [p[0] for p in pts]; zs = [p[1] for p in pts]
        return [round(min(xs), 2), round(min(zs), 2), round(max(xs), 2), round(max(zs), 2)]

    # Hull dimensions and silhouette.
    hxs = [p[0] for p in hull_pts]; hzs = [p[1] for p in hull_pts]
    hcx = (min(hxs) + max(hxs)) * 0.5
    hull_poly = _radial_outline(hull_pts, hcx, 0.0, 24)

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
        turret_poly = _radial_outline([(x - tx, z) for x, z in body_pts], 0.0, 0.0, 18)
        # Barrel tip: furthest forward point near centerline.
        barrel_pts = [(x, y) for x, z, y in turret_3d if abs(z) < 0.55 and x > tx]
        if barrel_pts:
            tip = max(barrel_pts, key=lambda p: p[0])
            gl = max(tl + 0.8, tip[0] - tx)
            gy = tip[1]
        else:
            gl = max(tl + 1.5, max(p[0] for p in turret_3d) - tx)
            gy = sum(ys) / len(ys)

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
        "trackL": box_of(lower_l),
        "trackR": box_of(lower_r),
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
