// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Closed meshes as merged planar faces, the way a mesh import hands them to `polyhedron`.
import type { PolyhedronFace, Vec3 } from '../dist/index.js';

export interface Poly { points: Vec3[]; faces: PolyhedronFace[] }
export type Loop = [number, number][];
export const circle = (cx: number, cy: number, r: number, n: number): Loop => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
export const rect = (x0: number, y0: number, x1: number, y1: number): Loop => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Prism of a counter-clockwise outline with counter-clockwise holes; `top` maps the upper outline. */
export function prism(outline: Loop, holes: Loop[], z0: number, z1: number, top: (p: [number, number]) => [number, number] = p => p): Poly {
  const points: Vec3[] = [], faces: PolyhedronFace[] = [];
  const rings = [outline, ...holes].map(l => [l.map(([x, y]) => points.push([x, y, z0]) - 1), l.map(p => points.push([...top(p), z1]) - 1)] as const);
  const face = (outer: number[], inner: number[][]): PolyhedronFace => (inner.length ? { outer, holes: inner } : outer);
  faces.push(face([...rings[0]![0]].reverse(), rings.slice(1).map(r => [...r[0]])), face([...rings[0]![1]], rings.slice(1).map(r => [...r[1]].reverse())));
  rings.forEach(([lo, hi], k) => lo.forEach((a, i) => {
    const j = (i + 1) % lo.length, f = [a, lo[j]!, hi[j]!, hi[i]!];
    faces.push(k ? f.reverse() : f);
  }));
  return { points, faces };
}
export const join = (...parts: Poly[]): Poly => parts.reduce((s, p) => {
  const n = s.points.length, move = (l: readonly number[]) => l.map(i => i + n);
  return { points: [...s.points, ...p.points], faces: [...s.faces, ...p.faces.map(f => ('outer' in f ? { outer: move(f.outer), holes: f.holes.map(move) } : move(f)))] };
}, { points: [], faces: [] } as Poly);
/** The same surface facing the other way: the skin of a void. */
export const inward = (p: Poly): Poly => ({ points: p.points, faces: p.faces.map(f => ('outer' in f ? { outer: [...f.outer].reverse(), holes: f.holes.map(h => [...h].reverse()) } : [...f].reverse())) });

/** Volume by the divergence theorem, from the loops of the faces. */
export function enclosed({ points, faces }: Poly): number {
  let v = 0;
  for (const f of faces) {
    const loops = 'outer' in f ? [f.outer, ...f.holes] : [f], o = points[loops[0]![0]!]!;
    for (const l of loops) for (let i = 0; i < l.length; i++) {
      const a = points[l[i]!]!, b = points[l[(i + 1) % l.length]!]!, p = a.map((x, k) => x - o[k]!), q = b.map((x, k) => x - o[k]!);
      v += (o[0] * (p[1]! * q[2]! - p[2]! * q[1]!) + o[1] * (p[2]! * q[0]! - p[0]! * q[2]!) + o[2] * (p[0]! * q[1]! - p[1]! * q[0]!)) / 6;
    }
  }
  return v;
}
/** Every coordinate off by up to `by`, the same way each time. */
export function noisy(p: Poly, by: number, seed = 7): Poly {
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return { faces: p.faces, points: p.points.map(q => q.map(x => x + by * (2 * rnd() - 1)) as unknown as Vec3) };
}
/** 60 x 30 x 5 with two round holes of `n` sides. */
export const plate = (n = 96): Poly => prism(rect(-30, -15, 30, 15), [circle(-15, 0, 5, n), circle(15, 0, 5, n)], 0, 5);
/** A dovetail 40 long whose section narrows towards its end. */
export const dovetail = (): Poly => prism([[-6, 0], [6, 0], [10, 8], [-10, 8]], [], 0, 40, ([x, y]) => [0.8 * x, 0.8 * y]);
