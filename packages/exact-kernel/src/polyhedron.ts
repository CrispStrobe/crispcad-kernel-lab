// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Prepares the faces of a polyhedron for stitching: faces with holes, vertices that lie slightly off
// their faces (a mesh that was stored in single precision), and several closed shells in one call.
import { ExactKernelError, type PolyhedronFace, type Vec3 } from './exact-kernel.ts';
import { meshCrossing } from './solid-check.ts';
import { newell } from './polytope.ts';

/** A face as its boundary loops: the outer one, then the holes. */
export type Loops = readonly (readonly number[])[];
type V3 = [number, number, number];

const refuse = (message: string): never => { throw new ExactKernelError('invalid-input', message); };
const sub = (a: Vec3, b: Vec3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Vertices off their faces by no more than this are planar enough for the kernel as they are. */
export const PLANAR = 1e-9;
/** How far, in tolerances, a vertex may move so that its faces become planar. */
const MOVE = 3;

/** The loops of a face, checked: at least three existing points each. */
export function loopsOf(face: PolyhedronFace, count: number): Loops {
  const list = Array.isArray(face) ? [face] : face && typeof face === 'object' && 'outer' in face ? [face.outer, ...(face.holes ?? [])] : [null];
  for (const f of list) {
    if (!Array.isArray(f) || f.length < 3 || f.some(i => !Number.isInteger(i) || i < 0 || i >= count)) refuse('Polyhedron faces must index at least three existing points.');
  }
  return list as number[][];
}

/** The faces with points at the very same place replaced by the first of them, so that they move together. */
export function sharePoints(points: readonly Vec3[], faces: readonly Loops[]): Loops[] {
  const first = new Map<string, number>(), id = points.map((p, i) => { const key = p.join(); return first.get(key) ?? (first.set(key, i), i); });
  return faces.map(f => f.map(l => l.map(i => id[i]!)));
}

/** Twice the area of a face as a vector along its normal; holes run the other way and take away. */
function areaVector(points: readonly Vec3[], loops: Loops): V3 {
  const s: V3 = [0, 0, 0];
  for (const f of loops) for (let i = 1; i + 1 < f.length; i++) {
    const c = cross(sub(points[f[i]!]!, points[f[0]!]!), sub(points[f[i + 1]!]!, points[f[0]!]!));
    s[0] += c[0]; s[1] += c[1]; s[2] += c[2];
  }
  return s;
}

interface Fit { ids: number[]; n: Vec3; basis: Float64Array[] }
/** The plane through a face: its normal and an orthonormal basis of the affine functions on it, so
 * that what a set of heights keeps after `flatten` is what lies off every plane. */
function fitOf(points: readonly Vec3[], loops: Loops): Fit | null {
  const n = newell(points, loops[0]!), ids = [...new Set(loops.flat())];
  if (!n) return null;
  const u0: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], c = cross(n, u0), l = Math.hypot(...c), u: V3 = [c[0] / l, c[1] / l, c[2] / l], v = cross(n, u);
  const o = points[ids[0]!]!, basis: Float64Array[] = [];
  for (const row of [ids.map(() => 1), ids.map(i => dot(sub(points[i]!, o), u)), ids.map(i => dot(sub(points[i]!, o), v))]) {
    const b = Float64Array.from(row), start = Math.hypot(...b);
    flatten(basis, b); flatten(basis, b);
    const len = Math.hypot(...b);
    if (len > 1e-9 * start) basis.push(b.map(x => x / len));
  }
  return { ids, n, basis };
}
function flatten(basis: readonly Float64Array[], h: Float64Array): void {
  for (const b of basis) {
    let s = 0;
    for (let i = 0; i < h.length; i++) s += b[i]! * h[i]!;
    for (let i = 0; i < h.length; i++) h[i]! -= s * b[i]!;
  }
}
function heights(points: readonly Vec3[], f: Fit): Float64Array {
  const o = points[f.ids[0]!]!, h = Float64Array.from(f.ids, i => dot(sub(points[i]!, o), f.n));
  flatten(f.basis, h);
  return h;
}
/** How far the vertices of a face lie off its plane at most. */
export function deviation(points: readonly Vec3[], loops: Loops): number {
  if (loops.length === 1 && loops[0]!.length === 3) return 0;
  const f = fitOf(points, loops);
  return f ? heights(points, f).reduce((m, x) => Math.max(m, Math.abs(x)), 0) : 0;
}

/** The points moved by as little as possible (least squares) until every face is planar, or null if
 * they cannot be. Gauss-Newton; each step is solved with conjugate gradients (CGLS), which from zero
 * reaches the smallest movement. */
function planarized(points: readonly Vec3[], faces: readonly Loops[]): V3[] | null {
  const out = points.map(p => [p[0], p[1], p[2]] as V3), work = faces.filter(f => f.length > 1 || f[0]!.length > 3), n = 3 * points.length;
  for (let round = 0; round < 12; round++) {
    const fits = work.map(f => fitOf(out, f)).filter(f => f !== null);
    const r = fits.map(f => heights(out, f).map(x => -x));
    if (r.every(h => h.every(x => Math.abs(x) <= PLANAR / 20))) return out;
    const back = (rows: readonly Float64Array[]) => {
      const g = new Float64Array(n);
      fits.forEach((f, k) => f.ids.forEach((i, j) => { for (let a = 0; a < 3; a++) g[3 * i + a]! += f.n[a]! * rows[k]![j]!; }));
      return g;
    };
    const sq = (h: Float64Array) => h.reduce((s, x) => s + x * x, 0);
    const x = new Float64Array(n);
    let s = back(r), p = s.slice(), gamma = sq(s);
    const stop = 1e-24 * gamma;
    for (let it = 0; it < 4000 && gamma > stop; it++) {
      const q = fits.map(f => { const h = Float64Array.from(f.ids, i => p[3 * i]! * f.n[0] + p[3 * i + 1]! * f.n[1] + p[3 * i + 2]! * f.n[2]); flatten(f.basis, h); return h; });
      const qq = q.reduce((t, h) => t + sq(h), 0);
      if (!(qq > 0)) break;
      const alpha = gamma / qq;
      for (let i = 0; i < n; i++) x[i]! += alpha * p[i]!;
      r.forEach((h, k) => { for (let j = 0; j < h.length; j++) h[j]! -= alpha * q[k]![j]!; });
      s = back(r);
      const next = sq(s), beta = next / gamma;
      gamma = next;
      p = p.map((v, i) => s[i]! + beta * v);
    }
    out.forEach((v, i) => { for (let a = 0; a < 3; a++) v[a]! += x[3 * i + a]!; });
  }
  return null;
}

/** Planar faces on (nearly) the given points. A face whose vertices lie within `tolerance` of its
 * plane stays one face, the vertices moving onto it; others are split into triangles. */
export function flatFaces(points: readonly Vec3[], faces: readonly Loops[], tolerance: number): { points: readonly Vec3[]; faces: Loops[] } {
  const off = faces.map(f => deviation(points, f));
  let list: Loops[] = faces.flatMap((f, i) => (off[i]! <= Math.max(tolerance, PLANAR) ? [f] : triangulate(points, f)));
  if (tolerance <= PLANAR || off.every(d => d <= PLANAR)) return { points, faces: list };
  // Where the vertices would have to move too far, the smallest faces there give way.
  for (let round = 0; round < 12; round++) {
    const moved = planarized(points, list);
    const far = new Set<number>();
    if (moved) moved.forEach((p, i) => { if (Math.hypot(...sub(p, points[i]!)) > MOVE * tolerance) far.add(i); });
    if (moved && !far.size) return { points: moved, faces: list };
    const size = (f: Loops) => f.reduce((s, l) => s + l.length, 0);
    const touching = list.filter(f => size(f) > 3 && (!moved || f.some(l => l.some(i => far.has(i)))));
    if (!touching.length) break;
    const smallest = Math.min(...touching.map(size)), split = new Set(touching.filter(f => size(f) === smallest));
    list = list.flatMap(f => (split.has(f) ? triangulate(points, f) : [f]));
  }
  return refuse(`The vertices cannot be moved onto their faces within ${MOVE} times the tolerance of ${tolerance}.`);
}

/** Triangles of a face with holes: each hole is joined to the outline by a cut, then ears are taken off. */
export function triangulate(points: readonly Vec3[], loops: Loops): Loops[] {
  const n = newell(points, loops[0]!);
  if (!n) return refuse('A polyhedron face has no area.');
  if (loops.length === 1 && loops[0]!.length === 3) return [loops];
  const u0: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], c = cross(n, u0), l = Math.hypot(...c), u: V3 = [c[0] / l, c[1] / l, c[2] / l], v = cross(n, u);
  const at = new Map(loops.flat().map(i => [i, [dot(points[i]!, u), dot(points[i]!, v)] as const]));
  const turn = (a: number, b: number, d: number) => { const [ax, ay] = at.get(a)!, [bx, by] = at.get(b)!, [dx, dy] = at.get(d)!; return (bx - ax) * (dy - ay) - (by - ay) * (dx - ax); };
  const bad = () => refuse('A polyhedron face whose vertices do not lie in one plane could not be split into triangles: its loops cross or touch.');
  let ring = [...loops[0]!];
  const right = (h: readonly number[]) => h.reduce((m, i) => (at.get(i)![0] > at.get(m)![0] ? i : m), h[0]!);
  const holes = loops.slice(1).map(h => ({ h, m: right(h) })).sort((a, b) => at.get(b.m)![0] - at.get(a.m)![0]);
  const crosses = (a: number, b: number, p: number, q: number) => p !== a && p !== b && q !== a && q !== b && turn(a, b, p) * turn(a, b, q) <= 0 && turn(p, q, a) * turn(p, q, b) <= 0;
  holes.forEach(({ h, m }, k) => {
    // The nearest vertex of the outline that sees the hole's rightmost one.
    const near = ring.map((i, pos) => ({ i, pos, d: Math.hypot(at.get(i)![0] - at.get(m)![0], at.get(i)![1] - at.get(m)![1]) })).sort((a, b) => a.d - b.d);
    const walls = [ring, ...holes.slice(k).map(x => x.h)];
    const free = near.find(({ i, pos }) => {
      if (walls.some(w => w.some((p, j) => crosses(m, i, p, w[(j + 1) % w.length]!)))) return false;
      // Inside the corner of the outline there (a vertex with two cuts has several corners).
      const a = ring[(pos + ring.length - 1) % ring.length]!, b = ring[(pos + 1) % ring.length]!;
      return turn(a, i, b) > 0 ? turn(a, i, m) > 0 && turn(i, b, m) > 0 : turn(a, i, m) > 0 || turn(i, b, m) > 0;
    });
    if (!free) return bad();
    const s = h.indexOf(m);
    ring = [...ring.slice(0, free.pos + 1), ...h.slice(s), ...h.slice(0, s + 1), ...ring.slice(free.pos)];
  });
  // Ears, the best shaped first. A corner is looked at again only when a neighbour goes or the vertex
  // that was in its way does.
  interface Corner { i: number; x: number; y: number; prev: Corner; next: Corner; quality: number; block: Corner | null; gone: boolean; fresh: boolean }
  const corners = ring.map(i => ({ i, x: at.get(i)![0], y: at.get(i)![1], quality: 0, block: null, gone: false, fresh: false }) as unknown as Corner);
  corners.forEach((q, j) => { q.prev = corners[(j + corners.length - 1) % corners.length]!; q.next = corners[(j + 1) % corners.length]!; });
  const side = (p: Corner, q: Corner) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
  const bend = (a: Corner, b: Corner, d: Corner) => (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const look = (b: Corner) => {
    const a = b.prev, d = b.next, t = bend(a, b, d);
    b.fresh = true; b.block = null; b.quality = t > 0 ? t / (side(a, b) + side(b, d) + side(a, d)) : 0;
    if (b.quality > 0) for (let p = d.next; p !== a; p = p.next) {
      if (p.i !== a.i && p.i !== b.i && p.i !== d.i && bend(a, b, p) >= 0 && bend(b, d, p) >= 0 && bend(d, a, p) >= 0) { b.block = p; break; }
    }
  };
  const out: Loops[] = [];
  let head = corners[0]!;
  for (let left = corners.length; left > 3; left--) {
    let best: Corner | null = null, q = head;
    do {
      if (!q.fresh || q.block?.gone) look(q);
      if (!q.block && q.quality > (best?.quality ?? 0)) best = q;
      q = q.next;
    } while (q !== head);
    if (!best) return bad();
    out.push([[best.prev.i, best.i, best.next.i]]);
    best.gone = true; best.prev.next = best.next; best.next.prev = best.prev;
    best.prev.fresh = best.next.fresh = false; head = best.next;
  }
  out.push([[head.prev.i, head.i, head.next.i]]);
  const area = (list: readonly Loops[]) => list.reduce((s, f) => s + dot(areaVector(points, f), n), 0);
  return Math.abs(area(out) - area([loops])) <= 1e-9 * Math.abs(area([[loops[0]!]])) ? out : bad();
}

export interface PolyShell { faces: Loops[]; volume: number; closed: boolean; box: [V3, V3] }

/** The separate shells (faces that share vertices, by position), with the volume each encloses:
 * negative for one whose faces point inwards. */
export function shellsOf(points: readonly Vec3[], faces: readonly Loops[]): PolyShell[] {
  const parent = points.map((_, i) => i), seen = new Map<string, number>();
  const root = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!; return i; };
  points.forEach((p, i) => { const key = p.map(x => Math.round(x * 1e6)).join(), j = seen.get(key); if (j === undefined) seen.set(key, i); else parent[root(i)] = root(j); });
  for (const f of faces) for (const l of f) for (const i of l) parent[root(i)] = root(f[0]![0]!);
  const groups = new Map<number, Loops[]>();
  for (const f of faces) { const r = root(f[0]![0]!); (groups.get(r) ?? groups.set(r, []).get(r)!).push(f); }
  return [...groups.values()].map(list => {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const f of list) for (const l of f) for (const i of l) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a]!, points[i]![a]!); hi[a] = Math.max(hi[a]!, points[i]![a]!); }
    const mid: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], sum: V3 = [0, 0, 0];
    let volume = 0, area = 0;
    for (const f of list) {
      const a = areaVector(points, f);
      volume += dot(sub(points[f[0]![0]!]!, mid), a) / 6; area += Math.hypot(...a);
      for (let k = 0; k < 3; k++) sum[k]! += a[k]!;
    }
    return { faces: list, volume, closed: Math.hypot(...sum) <= 1e-6 * area, box: [lo, hi] };
  });
}

/** Whether a point lies inside a shell (its winding number, from the solid angles of the faces). */
function encloses(points: readonly Vec3[], shell: PolyShell, p: Vec3): boolean {
  if (p.some((x, a) => x < shell.box[0][a]! || x > shell.box[1][a]!)) return false;
  let angle = 0;
  // Fans of each loop: outside the plane of the face the parts beyond the outline cancel.
  for (const f of shell.faces) for (const l of f) for (let i = 1; i + 1 < l.length; i++) {
    const a = sub(points[l[0]!]!, p), b = sub(points[l[i]!]!, p), c = sub(points[l[i + 1]!]!, p), la = Math.hypot(...a), lb = Math.hypot(...b), lc = Math.hypot(...c);
    angle += 2 * Math.atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
  }
  return Math.abs(angle) > 2 * Math.PI;
}

/** Bodies with the voids inside each. Refuses shells that nest any other way. */
export function nestShells(points: readonly Vec3[], shells: readonly PolyShell[]): { body: PolyShell; voids: PolyShell[] }[] {
  const inside = (a: PolyShell, b: PolyShell) => a !== b && Math.abs(a.volume) < Math.abs(b.volume) && encloses(points, b, points[a.faces[0]![0]![0]!]!);
  const bodies = shells.filter(s => s.volume > 0).map(body => ({ body, voids: [] as PolyShell[] }));
  const parentOf = (s: PolyShell) => shells.filter(o => inside(s, o)).sort((a, b) => Math.abs(a.volume) - Math.abs(b.volume))[0];
  for (const s of shells) {
    const outer = parentOf(s);
    if (s.volume > 0) { if (outer && outer.volume > 0) refuse('One shell of the polyhedron lies inside another and points outwards too; the faces of a void must point into the void.'); continue; }
    const owner = bodies.find(b => b.body === outer);
    if (!owner) return refuse('A shell of the polyhedron points inwards (its faces run clockwise seen from outside) and does not lie inside a body.');
    owner.voids.push(s);
  }
  return bodies;
}

/** Refuse faces that pass through each other. */
export function refuseCrossing(points: readonly Vec3[], faces: readonly Loops[]): void {
  const hit = meshCrossing(points.flat(), faces.flatMap(f => triangulate(points, f)).flat(2), -1e-9);
  if (hit) refuse(`The polyhedron faces run through each other near (${hit.map(x => +x.toPrecision(4)).join(', ')}).`);
}
