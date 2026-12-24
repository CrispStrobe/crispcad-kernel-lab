// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Lofts that close into a ring (0.1.25): volumes against tori and prisms, no seam, holes, and what is refused.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type ExactKernel, type ExactProfile, type ExactSolid, type LoftSection, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const refusal = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? `${e.code}: ${e.message}` : String(e); } return 'no error'; };
/** n sections round Z at distance 10, their X pointing outwards and their Y up. */
const round = (n: number, profile: (i: number) => ExactProfile, z: (i: number) => number = () => 0): LoftSection[] => Array.from({ length: n }, (_, i) => {
  const a = 2 * Math.PI * i / n;
  return { profile: profile(i), at: [10 * Math.cos(a), 10 * Math.sin(a), z(i)], normal: [Math.sin(a), -Math.cos(a), 0], xAxis: [Math.cos(a), Math.sin(a), 0] };
});
const ring = (sections: LoftSection[], options = {}): ExactSolid => { const s = k.loft(sections, { closed: true, pairing: 'closest', ...options }); expect(k.isValid(s)).toBe(true); expect(k.solidCount(s)).toBe(1); return s; };
const L = (m = 1) => { const p = [[-2, -1.5], [2, -1.5], [2, -0.5], [-1, -0.5], [-1, 1.5], [-2, 1.5]].map(([x, y]): [number, number] => [x! * m, y!]); return k.profile.polygon([m < 0 ? p.reverse() : p]); };

describe('closed lofts', () => {
  /** A closed cubic through n points of the unit circle: its area over the circle's. Every point of the skin runs on this curve. */
  const share = (n: number) => {
    const q = 2 * Math.PI / n, m = 3 * Math.sin(q) / (2 + Math.cos(q)), N = 2000;
    let area = 0;
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) / N, h = [2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, 3 * t * t - 2 * t ** 3, t ** 3 - t * t], d = [6 * t * t - 6 * t, 3 * t * t - 4 * t + 1, 6 * t - 6 * t * t, 3 * t * t - 2 * t];
      const [x, y, dx, dy] = [h, d].flatMap(c => [c[0]! + c[2]! * Math.cos(q) - c[3]! * m * Math.sin(q), c[1]! * m + c[2]! * Math.sin(q) + c[3]! * m * Math.cos(q)]) as [number, number, number, number];
      area += (x * dy - y * dx) / 2 / N;
    }
    return area * n / Math.PI;
  };
  it('is the ring a closed cubic makes, and nears the torus as sections are added', () => k.scope(() => {
    const torus = 2 * Math.PI ** 2 * 10 * 4;
    for (const n of [3, 4, 6, 8, 12]) expect(rel(k.volume(ring(round(n, () => k.profile.circle(2)))), torus * share(n))).toBeLessThan(1e-5);
    expect(1 - share(8)).toBeLessThan(1.3e-3); expect(1 - share(12)).toBeLessThan(2.3e-4);
  }));
  it('has no ends and no seam: it does not matter where it starts', () => k.scope(() => {
    const sizes = [2, 1.2, 2.5, 1.5, 3], up = [0, 1, 0, -1, 0], all = round(5, i => k.profile.circle(sizes[i]!), i => up[i]!);
    const volumes = all.map((_, i) => { const s = ring([...all.slice(i), ...all.slice(0, i)]); expect(k.topology(s).faces.every(f => f.surface !== 'plane')).toBe(true); return k.volume(s); });
    for (const v of volumes) expect(rel(v, volumes[0]!)).toBeLessThan(1e-7);
  }));
  it('takes outlines with flat sides, whichever way their planes face', () => k.scope(() => {
    const area = 4 + 2, moment = (4 * 0) + 2 * -1.5, pappus = 2 * Math.PI * (10 * area + moment);
    expect(rel(k.volume(ring(round(8, () => L()))), pappus)).toBeLessThan(3e-3);
    // On two planes only, as sketched: opposite sections share a normal.
    const planes = ([[10, 0], [0, 10], [-10, 0], [0, -10]] as const).map(([x, y]): LoftSection => ({ profile: L(x + y > 0 ? 1 : -1), at: [x, y, 0], normal: y === 0 ? [0, -1, 0] : [1, 0, 0], xAxis: y === 0 ? [1, 0, 0] : [0, 1, 0] }));
    expect(rel(k.volume(ring(planes)), k.volume(ring(round(4, () => L()))))).toBeLessThan(1e-7);
    // The same outlines drawn off the middle of planes that all pass through one origin.
    const moved = planes.map(({ profile, at: [x, y], normal, xAxis }): LoftSection => ({ profile: k.profile.translate(profile, [x! + y!, 0]), at: [0, 0, 0], normal: normal!, xAxis: xAxis! }));
    expect(rel(k.volume(ring(moved)), k.volume(ring(planes)))).toBeLessThan(1e-7);
    const open = k.loft(moved, { pairing: 'closest' }); expect(k.isValid(open)).toBe(true); expect(rel(k.volume(open), k.volume(k.loft(planes, { pairing: 'closest' })))).toBeLessThan(1e-7);
  }));
  it('runs straight from section to section when ruled', () => k.scope(() => {
    const n = 4, s = ring(round(n, () => k.profile.polygon([[[-2, -1], [2, -1], [2, 1], [-2, 1]]])), { ruled: true });
    // A square frame: outside diagonal 24, inside 16, 2 high.
    expect(rel(k.volume(s), (24 ** 2 / 2 - 16 ** 2 / 2) * 2)).toBeLessThan(1e-9);
  }));
  it('keeps a hole all the way round', () => k.scope(() => {
    const tube = () => k.profile.subtract(k.profile.circle(2), k.profile.circle(1)), full = k.volume(ring(round(8, () => k.profile.circle(2)))), inside = k.volume(ring(round(8, () => k.profile.circle(1))));
    expect(rel(k.volume(ring(round(8, tube))), full - inside)).toBeLessThan(1e-7);
  }));
  it('is measured, cut and rounded like any solid', () => k.scope(() => {
    const s = ring(round(6, () => L())), half = k.intersect(s, k.translate(k.box([40, 40, 40]), [0, 20, 0]));
    expect(rel(k.volume(half), k.volume(s) / 2)).toBeLessThan(1e-5);
    const drilled = k.subtract(s, k.translate(k.cylinder(0.5, 20), [10, 0, 0] as Vec3)); expect(k.isValid(drilled)).toBe(true); expect(k.volume(drilled)).toBeLessThan(k.volume(s));
  }));
  it('has one face for each side, whose edges are rounded and bevelled all the way round', () => k.scope(() => {
    const smooth = ring(round(6, () => L())), straight = ring(round(4, () => L()), { ruled: true });
    expect(k.topology(smooth).faces.length).toBe(6); expect(k.topology(smooth).edges.length).toBe(6); expect(k.topology(straight).faces.length).toBe(24);
    for (const s of [smooth, straight]) for (const made of [k.fillet(s, 0.2, 'all'), k.chamfer(s, 0.2, 'all')]) { expect(k.isValid(made)).toBe(true); expect(k.volume(made) / k.volume(s)).toBeGreaterThan(0.97); expect(k.volume(made)).toBeLessThan(k.volume(s)); }
  }));
  it('says what it cannot do', () => k.scope(() => {
    const all = round(4, () => k.profile.circle(2));
    expect(refusal(() => k.loft(all.slice(0, 2), { closed: true }))).toMatch(/^invalid-input: A closed loft needs at least three sections/);
    expect(refusal(() => k.loft(all, { closed: true, startTangent: 'normal' }))).toMatch(/^unsupported: A closed loft has no ends/);
    expect(refusal(() => k.loft([...all, all[0]!], { closed: true }))).toMatch(/same centre/);
    expect(refusal(() => k.loft([all[0]!, all[2]!, all[1]!, all[3]!], { closed: true }))).toMatch(/kernel-failure/);
  }));
});
