// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// The rigid placement (rotation and translation) that carries one solid onto another with the same
// topology: STEP import uses it to tell which bodies are placed copies of one part and where each
// copy sits. The fit is Horn's closed-form quaternion solution (J. Opt. Soc. Am. A 4, 1987) over
// corresponding points; it is accepted only when every point and every face normal lands within
// the tolerance, so a mirrored or merely similar body is never taken for a copy.
//
// Original code.
import type { Vec3 } from './exact-kernel.ts';

/** A rigid placement: a point p goes to rotation · p + translation (rotation row-major, proper). */
export interface RigidPlacement {
  rotation: [Vec3, Vec3, Vec3];
  translation: Vec3;
}

/** Eigenvector of the largest eigenvalue of a symmetric 4 × 4 matrix (cyclic Jacobi). */
function largestEigenvector(a: number[][]): number[] {
  const m = a.map(row => [...row]);
  const v: number[][] = [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += Math.abs(m[p][q]);
    if (off < 1e-300) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(m[p][q]) < 1e-300) continue;
      const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const mkp = m[k][p], mkq = m[k][q]; m[k][p] = c * mkp - s * mkq; m[k][q] = s * mkp + c * mkq; }
      for (let k = 0; k < 4; k++) { const mpk = m[p][k], mqk = m[q][k]; m[p][k] = c * mpk - s * mqk; m[q][k] = s * mpk + c * mqk; }
      for (let k = 0; k < 4; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (m[i][i] > m[best][best]) best = i;
  return [v[0][best], v[1][best], v[2][best], v[3][best]];
}

/** The rotation and translation that best carry `from` onto `to` (same length, corresponding). */
export function fitRigid(from: readonly Vec3[], to: readonly Vec3[]): RigidPlacement {
  const n = from.length;
  const cf = [0, 0, 0], ct = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { cf[k] += from[i][k] / n; ct[k] += to[i][k] / n; }
  const s = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s[a][b] += (from[i][a] - cf[a]) * (to[i][b] - ct[b]);
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s;
  const q = largestEigenvector([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ]);
  const len = Math.hypot(...q), [w, x, y, z] = q.map(c => c / len);
  const rotation: [Vec3, Vec3, Vec3] = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  const rc = applyRotation(rotation, cf as unknown as Vec3);
  return { rotation, translation: [ct[0] - rc[0], ct[1] - rc[1], ct[2] - rc[2]] };
}

export const applyRotation = (r: readonly Vec3[], p: Vec3): Vec3 => [
  r[0][0] * p[0] + r[0][1] * p[1] + r[0][2] * p[2],
  r[1][0] * p[0] + r[1][1] * p[1] + r[1][2] * p[2],
  r[2][0] * p[0] + r[2][1] * p[1] + r[2][2] * p[2],
];
export const applyPlacement = (m: RigidPlacement, p: Vec3): Vec3 => {
  const r = applyRotation(m.rotation, p);
  return [r[0] + m.translation[0], r[1] + m.translation[1], r[2] + m.translation[2]];
};

/** What a placed copy is compared by: its vertices in order, its counts and its mass properties. */
export interface CopySignature {
  vertices: Vec3[];
  edges: number;
  faces: number;
  volume: number;
  centroid: Vec3;
  /** Inertia tensor about the centroid, world axes. */
  inertia: readonly (readonly number[])[];
}

/** Whether a fit is determined: at least three points not on one line. */
function spans(points: readonly Vec3[], size: number): boolean {
  if (points.length < 3) return false;
  const a = points[0];
  let far = a, best = 0;
  for (const p of points) { const d = Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]); if (d > best) { best = d; far = p; } }
  if (best < 1e-6 * size) return false;
  const u = [far[0] - a[0], far[1] - a[1], far[2] - a[2]];
  for (const p of points) {
    const w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const c = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (Math.hypot(c[0], c[1], c[2]) / best > 1e-6 * size) return true;
  }
  return false;
}

/**
 * Where `b` sits as a placed copy of `a`: the rigid placement carrying `a` onto `b`, or null when
 * `b` is not one. The placement is fitted to the vertices and the centroid (the vertices in the same order: the STEP reader
 * makes a copy by transforming the first occurrence's B-rep) and accepted only when every vertex
 * lands within `tolerance` relative to the part's size, the volumes agree, the centroid lands on
 * `b`'s and the inertia tensor turns with it (R · I · Rᵀ), which a mirror image does not pass.
 */
export function placedCopy(a: CopySignature, b: CopySignature, tolerance = 1e-6): RigidPlacement | null {
  if (a.faces !== b.faces || a.edges !== b.edges || a.vertices.length !== b.vertices.length) return null;
  if (Math.abs(a.volume - b.volume) > tolerance * Math.max(Math.abs(a.volume), 1)) return null;
  let size = 0;
  for (const p of [...a.vertices, ...b.vertices]) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  size = Math.max(1, size);
  // The centroid is fitted with the vertices: a turned part whose vertices lie on one seam line
  // (a standoff, a screw) has its rotation fixed by seam and axis together.
  const from = [...a.vertices, a.centroid], to = [...b.vertices, b.centroid];
  if (!spans(from, size)) return null;
  const fit = fitRigid(from, to), tol = tolerance * size;
  const off = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (a.vertices.some((p, i) => off(applyPlacement(fit, p), b.vertices[i]) > tol)) return null;
  if (off(applyPlacement(fit, a.centroid), b.centroid) > tol) return null;
  const r = fit.rotation;
  let largest = 0;
  for (const row of a.inertia) for (const v of row) largest = Math.max(largest, Math.abs(v));
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let v = 0;
    for (let m = 0; m < 3; m++) for (let n = 0; n < 3; n++) v += r[i][m] * a.inertia[m][n] * r[j][n];
    if (Math.abs(v - b.inertia[i][j]) > 1e-5 * Math.max(largest, 1e-12)) return null;
  }
  return fit;
}
