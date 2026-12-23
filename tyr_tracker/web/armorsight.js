// What can be seen of an armor model, and which of its plates face the open (no page needed, so it is tested in Node).
// M is a mesh from armor3d.js: P corners (right, forward, up in metres), tri corner numbers, N and C a normal and middle per plate, T plates.

const dot = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z;

// The view along `eye` (a unit vector toward the viewer), with `right` and `up` on the screen. seen(p) says whether nothing on the
// tank stands between the point and the viewer. `slack` metres let a point lie on the plate it belongs to.
export function sightFrom(M, { right, up, eye }, slack = 0.04) {
  const n = M.P.length / 3, X = new Float32Array(n), Y = new Float32Array(n), D = new Float32Array(n), box = new Float32Array(M.T * 5);
  for (let i = 0; i < n; i++) { const x = M.P[i * 3], y = M.P[i * 3 + 1], z = M.P[i * 3 + 2]; X[i] = dot(right, x, y, z); Y[i] = dot(up, x, y, z); D[i] = dot(eye, x, y, z); }
  for (let t = 0; t < M.T; t++) {
    const a = M.tri[t * 3], b = M.tri[t * 3 + 1], c = M.tri[t * 3 + 2], o = t * 5;
    box[o] = Math.min(X[a], X[b], X[c]); box[o + 1] = Math.max(X[a], X[b], X[c]); box[o + 2] = Math.min(Y[a], Y[b], Y[c]); box[o + 3] = Math.max(Y[a], Y[b], Y[c]); box[o + 4] = Math.max(D[a], D[b], D[c]);
  }
  return p => {
    const x = dot(right, ...p), y = dot(up, ...p), d = dot(eye, ...p) + slack;
    for (let t = 0, o = 0; t < M.T; t++, o += 5) {
      if (box[o + 4] <= d || x < box[o] || x > box[o + 1] || y < box[o + 2] || y > box[o + 3]) continue;
      const a = M.tri[t * 3], b = M.tri[t * 3 + 1], c = M.tri[t * 3 + 2], det = (Y[b] - Y[c]) * (X[a] - X[c]) + (X[c] - X[b]) * (Y[a] - Y[c]);
      if (Math.abs(det) < 1e-9) continue;   // seen edge-on, it hides nothing
      const u = ((Y[b] - Y[c]) * (x - X[c]) + (X[c] - X[b]) * (y - Y[c])) / det, v = ((Y[c] - Y[a]) * (x - X[c]) + (X[a] - X[c]) * (y - Y[c])) / det;
      if (u >= 0 && v >= 0 && u + v <= 1 && u * D[a] + v * D[b] + (1 - u - v) * D[c] > d) return false;
    }
    return true;
  };
}

// Whether a plate faces the open: nothing else of the tank stands in front of it. The inner face of a track cover on the right
// side points left, but no shell from the left ever meets it.
export function facesOpen(M, t) {
  const o = [0, 1, 2].map(k => M.C[t * 3 + k] + M.N[t * 3 + k] * 0.03), d = [0, 1, 2].map(k => M.N[t * 3 + k]), P = M.P;
  for (let q = 0; q < M.T; q++) {
    if (q === t) continue;
    const a = M.tri[q * 3] * 3, b = M.tri[q * 3 + 1] * 3, c = M.tri[q * 3 + 2] * 3;
    const ax = P[b] - P[a], ay = P[b + 1] - P[a + 1], az = P[b + 2] - P[a + 2], bx = P[c] - P[a], by = P[c + 1] - P[a + 1], bz = P[c + 2] - P[a + 2];
    const hx = d[1] * bz - d[2] * by, hy = d[2] * bx - d[0] * bz, hz = d[0] * by - d[1] * bx, det = ax * hx + ay * hy + az * hz; if (Math.abs(det) < 1e-9) continue;
    const sx = o[0] - P[a], sy = o[1] - P[a + 1], sz = o[2] - P[a + 2], u = (sx * hx + sy * hy + sz * hz) / det; if (u < 0 || u > 1) continue;
    const qx = sy * az - sz * ay, qy = sz * ax - sx * az, qz = sx * ay - sy * ax, v = (d[0] * qx + d[1] * qy + d[2] * qz) / det; if (v < 0 || u + v > 1) continue;
    if ((bx * qx + by * qy + bz * qz) / det > 0) return false;
  }
  return true;
}
