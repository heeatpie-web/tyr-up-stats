"""A tank's real armour mesh from Stoke Games' GameData (assets/models/vehicles/<code>.glb and <code>-armor.json),
flattened into a small JSON the Armor page draws in 3D. No dependencies: the GLB is read with struct.

Mesh axes (glTF): x is forward, y is up, z is the right-hand side. Units are metres. Each triangle carries the plate
value GameData exports for it (the first number of the armor file's `triangles` entry; the game's unit is not published,
so the page shows it as-is) and a part: turret (anything under the turret joint), lower (wheels, tracks) or hull."""
import json
import struct
from pathlib import Path

from . import gamedata

_cache = {}


def _resolve(tank):
    tanks = gamedata.catalog().get("tanks") or {}
    if tank in tanks:
        return tank
    for code, t in tanks.items():
        if t.get("name") == tank:
            return code
    return None


def model(tank):
    """{code, name, class, pos: [x,y,z in cm ints...], tri: [a,b,c...], thick: [...], part: [0 hull|1 turret|2 lower ...]} or None."""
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


def _build(code, blob, armor):
    if blob[:4] != b"glTF":
        return None   # a Git LFS pointer, not the model
    n = struct.unpack_from("<I", blob, 12)[0]
    j = json.loads(blob[20:20 + n])
    binstart = 20 + n + 8
    views, acc = j["bufferViews"], j["accessors"]

    def read(i, fmt, comps):
        a = acc[i]; v = views[a["bufferView"]]
        off = binstart + v.get("byteOffset", 0) + a.get("byteOffset", 0)
        size = struct.calcsize(fmt)
        stride = v.get("byteStride") or size * comps
        return [struct.unpack_from("<" + fmt * comps, blob, off + k * stride) for k in range(a["count"])]

    prim = j["meshes"][0]["primitives"][0]
    at = prim["attributes"]
    pos = read(at["POSITION"], "f", 3)
    idx = [x[0] for x in read(prim["indices"], "H" if acc[prim["indices"]]["componentType"] == 5123 else "I", 1)]
    jfmt = "B" if acc[at["JOINTS_0"]]["componentType"] == 5121 else "H"
    joints = read(at["JOINTS_0"], jfmt, 4)
    nodes = j["nodes"]
    skin_joints = (j.get("skins") or [{}])[0].get("joints") or []
    parent = {}
    for i, nd in enumerate(nodes):
        for c in nd.get("children") or ():
            parent[c] = i

    def under(i, word):
        while i is not None:
            if word in (nodes[i].get("name") or ""):
                return True
            i = parent.get(i)
        return False

    kind = []
    for jt in skin_joints:
        nm = nodes[jt].get("name") or ""
        kind.append(1 if under(jt, "turret") else 2 if ("wheel" in nm or "track" in nm) else 0)
    tri_n = len(idx) // 3
    th = armor.get("triangles") or []
    thick, part, tri = [], [], []
    for t in range(tri_n):
        a, b, c = idx[3 * t:3 * t + 3]
        k = [kind[joints[v][0]] if joints[v][0] < len(kind) else 0 for v in (a, b, c)]
        p = max(set(k), key=k.count)
        cy = (pos[a][1] + pos[b][1] + pos[c][1]) / 3
        if p == 0 and cy < 0.85:
            p = 2
        part.append(p)
        thick.append(th[t][0] if t < len(th) else 0)
        tri += [a, b, c]
    flat = [round(v * 100) for p in pos for v in p]
    return {"pos": flat, "tri": tri, "thick": thick, "part": part}
