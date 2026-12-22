// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Checks a swept or lofted solid before it is returned. SMLib closes and measures a solid whose skin
// runs through itself (a pipe that crosses its own path, a bend tighter than the profile) and calls it
// valid, so its volume and its triangles are checked here.
import { ExactKernelError } from './exact-kernel.ts';
import type { Part, Smlib } from './smlib-context.ts';
import type { P3 } from './nurbs-math.ts';

const fail = (message: string): never => { throw new ExactKernelError('kernel-failure', message); };
const at = (v: P3): string => `(${v.map(x => +x.toPrecision(4)).join(', ')})`;

/** The first place where triangles that share no corner pass through each other, or null. `rim`: how
 * far inside a triangle (barycentric) an edge must pass; a little below 0 counts its border too. */
export function meshCrossing(vertices: ArrayLike<number>, triangles: ArrayLike<number>, rim = 1e-6): P3 | null {
  const count = triangles.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, vertices[i]!); hi[i % 3] = Math.max(hi[i % 3]!, vertices[i]!); }
  const size = Math.max(...hi.map((h, k) => h - lo[k]!)), eps = 1e-7 * size;
  // Corners at one place count as one (each face may bring its own copy).
  const ids = new Map<string, number>(), id = new Int32Array(vertices.length / 3);
  for (let i = 0; i < id.length; i++) {
    const key = [0, 1, 2].map(k => Math.round(vertices[3 * i + k]! / (10 * eps))).join();
    if (!ids.has(key)) ids.set(key, ids.size);
    id[i] = ids.get(key)!;
  }
  const corner = (t: number, k: number): P3 => { const v = 3 * triangles[3 * t + k]!; return [vertices[v]!, vertices[v + 1]!, vertices[v + 2]!]; };
  const box = new Float64Array(6 * count);
  let extent = 0;
  for (let t = 0; t < count; t++) for (let a = 0; a < 3; a++) {
    const c = [corner(t, 0)[a]!, corner(t, 1)[a]!, corner(t, 2)[a]!];
    box[6 * t + a] = Math.min(...c); box[6 * t + 3 + a] = Math.max(...c);
    extent += (box[6 * t + 3 + a]! - box[6 * t + a]!) / (3 * count);
  }
  const cell = Math.max(2 * extent, size / 96), grid = new Map<number, number[]>(), n = Math.ceil(size / cell) + 2;
  for (let t = 0; t < count; t++) {
    const r = (a: number, end: number) => Math.floor((box[6 * t + end + a]! - lo[a]!) / cell);
    const mine: number[] = [];
    for (let x = r(0, 0); x <= r(0, 3); x++) for (let y = r(1, 0); y <= r(1, 3); y++) for (let z = r(2, 0); z <= r(2, 3); z++) mine.push((x * n + y) * n + z);
    const seen = new Set<number>();
    for (const c of mine) for (const o of grid.get(c) ?? []) {
      if (seen.has(o)) continue;
      seen.add(o);
      let apart = false;
      for (let a = 0; a < 3 && !apart; a++) apart = box[6 * t + a]! > box[6 * o + 3 + a]! || box[6 * o + a]! > box[6 * t + 3 + a]!;
      if (apart) continue;
      const mineIds = [0, 1, 2].map(k => id[triangles[3 * t + k]!]!), other = [0, 1, 2].map(k => id[triangles[3 * o + k]!]!);
      if (mineIds.some(i => other.includes(i))) continue;
      const A = [0, 1, 2].map(k => corner(t, k)), B = [0, 1, 2].map(k => corner(o, k));
      for (let k = 0; k < 3; k++) {
        const hit = pierces(A[k]!, A[(k + 1) % 3]!, B, eps, rim) ?? pierces(B[k]!, B[(k + 1) % 3]!, A, eps, rim);
        if (hit) return hit;
      }
    }
    for (const c of mine) { const list = grid.get(c); if (list) list.push(t); else grid.set(c, [t]); }
  }
  return null;
}

/** Where the segment p-q passes through the inside of a triangle (by more than eps), or null. */
function pierces(p: P3, q: P3, [a, b, c]: P3[], eps: number, inside: number): P3 | null {
  const ux = b![0] - a![0], uy = b![1] - a![1], uz = b![2] - a![2], vx = c![0] - a![0], vy = c![1] - a![1], vz = c![2] - a![2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nn = nx * nx + ny * ny + nz * nz, len = Math.sqrt(nn);
  if (!(len > eps * eps)) return null;
  const dp = ((p[0] - a![0]) * nx + (p[1] - a![1]) * ny + (p[2] - a![2]) * nz) / len, dq = ((q[0] - a![0]) * nx + (q[1] - a![1]) * ny + (q[2] - a![2]) * nz) / len;
  if (Math.abs(dp) <= eps || Math.abs(dq) <= eps || dp > 0 === dq > 0) return null;
  const s = dp / (dp - dq), x = p[0] + (q[0] - p[0]) * s, y = p[1] + (q[1] - p[1]) * s, z = p[2] + (q[2] - p[2]) * s;
  const wx = x - a![0], wy = y - a![1], wz = z - a![2];
  const beta = ((wy * vz - wz * vy) * nx + (wz * vx - wx * vz) * ny + (wx * vy - wy * vx) * nz) / nn;
  const gamma = ((uy * wz - uz * wy) * nx + (uz * wx - ux * wz) * ny + (ux * wy - uy * wx) * nz) / nn;
  return beta > inside && gamma > inside && beta + gamma < 1 - inside ? [x, y, z] : null;
}

/** Refuse a solid that is not one valid closed body, whose volume is not the expected one (within
 * `tolerance`, a fraction of it; `slack` mm^3 more), or whose skin runs through itself. */
export function checkSolid(sm: Smlib, part: Part, operation: string, expected: { volume: number; tolerance: number; slack?: number }, advice: string): void {
  if (!part.isValid()) fail(`The ${operation} did not give a valid closed solid. ${advice}`);
  const solids = sm.scope(() => part.solids().length);
  if (solids !== 1) fail(`The ${operation} fell into ${solids} pieces. ${advice}`);
  const volume = part.volume;
  if (!(volume > 0) || !(Math.abs(volume - expected.volume) <= expected.tolerance * Math.abs(expected.volume) + (expected.slack ?? 0))) {
    fail(`The ${operation} has a volume of ${+volume.toPrecision(7)} mm^3 where its shape should have ${+expected.volume.toPrecision(7)} mm^3, so it was refused. ${advice}`);
  }
  const box = part.bbox(), diagonal = Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
  // Facets of a coarse mesh can cross where the skin only comes close to itself: only a crossing that a
  // finer mesh shows too counts.
  let hit: P3 | null = null;
  for (const chord of [2e-3, 2e-4]) {
    hit = sm.scope(() => { const mesh = part.mesh(chord * diagonal, 15); return meshCrossing(mesh.vertices, mesh.triangles); });
    if (!hit) return;
  }
  fail(`The ${operation} runs through itself near ${at(hit!)}. ${advice}`);
}
