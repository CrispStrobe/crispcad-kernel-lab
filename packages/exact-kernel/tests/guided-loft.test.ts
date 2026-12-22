// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Lofts along guide rails, with end tangents and through tilted sections (0.1.23): volumes against closed
// forms and integrals of the cross-section, the skin's distance from the rails, its direction at the ends,
// and what is refused.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type CurvePath, type ExactKernel, type ExactProfile, type ExactSolid, type LoftOptions, type LoftSection, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const refusal = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? `${e.code}: ${e.message}` : String(e); } return 'no error'; };
const at = (profile: ExactProfile, z: number, more: Partial<LoftSection> = {}): LoftSection => ({ profile, at: [0, 0, z], ...more });
const loft = (sections: LoftSection[], options: LoftOptions = {}) => { const s = k.loft(sections, options); expect(k.isValid(s)).toBe(true); expect(k.solidCount(s)).toBe(1); return s; };
const line = (start: Vec3, to: Vec3): CurvePath => ({ start, segments: [{ kind: 'line', to }] });
/** An arc from (x, 0, 0) to (x, 0, h) through (x + sag, 0, h / 2), and its distance from the Z axis at z. */
const bow = (x: number, sag: number, h: number): CurvePath => ({ start: [x, 0, 0], segments: [{ kind: 'arc', via: [x + sag, 0, h / 2], to: [x, 0, h] }] });
const bowAt = (x: number, sag: number, h: number, z: number) => { const r = (h * h / 4 + sag * sag) / (2 * sag); return x + sag - r + Math.sqrt(r * r - (z - h / 2) ** 2); };
const integral = (f: (t: number) => number, h: number) => { const n = 4000; let s = f(0) + f(h); for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(h * i / n); return s * h / (3 * n); };
/** The largest distance from points along the edges that run up the solid to a curve. */
const railGap = (s: ExactSolid, near: (p: Vec3) => number) => {
  const gaps = k.topology(s).edges.filter(e => Math.abs(e.points[0]![2] - e.points.at(-1)![2]) > 1 && near(e.points[1]!) < 0.01).map(e => Math.max(...e.points.map(near)));
  expect(gaps.length).toBeGreaterThan(0);
  return Math.max(...gaps);
};

describe('loft end tangents', () => {
  // Between circles with both ends square to them the radius runs r0 + (r1 - r0)(3 t^2 - 2 t^3) and z evenly.
  const flowing = (a: number, b: number, h: number) => integral(z => { const t = z / h; return Math.PI * (a + (b - a) * (3 * t * t - 2 * t ** 3)) ** 2; }, h);
  it("leaves and reaches the sections square to them ('normal')", () => k.scope(() => {
    const ends = [at(k.profile.circle(10), 0), at(k.profile.circle(5), 30)];
    const s = loft(ends, { startTangent: 'normal', endTangent: 'normal' });
    expect(rel(k.volume(s), flowing(10, 5, 30))).toBeLessThan(1e-9);
    expect(rel(k.volume(loft(ends, { startTangent: [0, 0, 5], endTangent: { direction: [0, 0, 1], magnitude: 1 } })), k.volume(s))).toBeLessThan(1e-12);
    expect(rel(k.volume(loft([ends[1]!, at(k.profile.circle(10), 0)], { startTangent: 'normal', endTangent: 'normal' })), k.volume(s))).toBeLessThan(1e-9); // downwards
    const wall = k.topology(s).faces.filter(f => f.surface !== 'plane');
    for (const f of wall) for (const [r, z] of [[10, 0], [5, 30]] as const) {
      const n = k.sheet.curvatureAt(s, f.index, [0, Math.sign(f.point[1]) * r, z]).normal;
      expect(Math.abs(Math.asin(n[2]))).toBeLessThan(1e-6); // radians off the direction asked for
    }
  }));
  it('follows a slanted direction, and a larger magnitude holds on to it longer', () => k.scope(() => {
    const ends = [at(k.profile.rectangle(10, 10, true), 0), at(k.profile.rectangle(10, 10, true), 20)], d: Vec3 = [0.6, 0, 0.8];
    const s = loft(ends, { startTangent: { direction: d, magnitude: 1.5 } });
    const side = k.topology(s).faces.find(f => f.surface !== 'plane' && f.point[0] > 2)!;
    const n = k.sheet.curvatureAt(s, side.index, [5, 0, 0]).normal;
    expect(Math.abs(Math.asin(n[0] * d[0] + n[2] * d[2]))).toBeLessThan(1e-6);
    // Every cross-section parallel to the ends is the 10 x 10 square, moved.
    expect(rel(k.volume(s), 2000)).toBeLessThan(1e-9);
    const reach = [0.5, 1, 2].map(magnitude => k.bbox(loft(ends, { startTangent: { direction: d, magnitude } })).max[0]);
    expect(reach[0]!).toBeLessThan(reach[1]!); expect(reach[1]!).toBeLessThan(reach[2]!);
  }));
  it('runs through sections between, of other shapes, and with holes', () => k.scope(() => {
    const s = loft([at(k.profile.circle(10), 0), at(k.profile.rectangle(12, 12, true), 20), at(k.profile.circle(8), 45)], { startTangent: 'normal', endTangent: 'normal' });
    const top = k.topology(s).faces.find(f => f.normal[2] > 0.999)!;
    expect(top.area).toBeCloseTo(64 * Math.PI, 6);
    expect(k.volume(s)).toBeGreaterThan(30 * 144); // a circle starts where the square does: no twist between them
    const [, below] = k.splitByPlane(s, [0, 0, 1], 20);
    expect(k.topology(below).faces.find(f => f.normal[2] > 0.999)!.area).toBeCloseTo(144, 4);
    const ring = (r: number) => k.profile.subtract(k.profile.circle(r), k.profile.circle(r / 2));
    const tube = loft([at(ring(10), 0), at(ring(5), 30)], { startTangent: 'normal', endTangent: 'normal' });
    expect(rel(k.volume(tube), flowing(10, 5, 30) * 0.75)).toBeLessThan(1e-8);
  }));
  it('refuses tangents that make no loft', () => k.scope(() => {
    const ends = [at(k.profile.circle(10), 0), at(k.profile.circle(9), 30)];
    expect(refusal(() => k.loft(ends, { startTangent: [0, 0, -1] }))).toMatch(/^invalid-input: .*points back/);
    expect(refusal(() => k.loft(ends, { endTangent: [1, 0, 0] }))).toMatch(/^invalid-input: .*along the plane/);
    for (const magnitude of [0, -1, NaN, 1000]) expect(refusal(() => k.loft(ends, { startTangent: { magnitude } }))).toMatch(/^invalid-input/);
    expect(refusal(() => k.loft(ends, { ruled: true, startTangent: 'normal' }))).toMatch(/^invalid-input: .*ruled/);
    expect(refusal(() => k.loft(ends, { startTangent: { magnitude: 9 }, endTangent: { magnitude: 9 } }))).toMatch(/^kernel-failure: .*runs through itself/);
    expect(refusal(() => k.loft([ends[0]!, at(k.profile.circle(4), 0)], { startTangent: 'normal' }))).toMatch(/^invalid-input: .*same centre/);
  }));
});

describe('tilted sections', () => {
  it('bends a pipe from one plane to another', () => k.scope(() => {
    const p = k.profile.circle(5);
    const elbow = loft([at(p, 0), { profile: p, at: [20, 0, 20], normal: [1, 0, 0] }], { startTangent: { magnitude: 1.17 }, endTangent: { magnitude: 1.17 } });
    const end = k.topology(elbow).faces.find(f => f.normal[0] > 0.999)!;
    expect(end.area).toBeCloseTo(25 * Math.PI, 6);
    expect(end.point[0]).toBeCloseTo(20, 6);
    // Nearly the quarter torus of radius 20 (a cubic is that close to a quarter circle).
    expect(rel(k.volume(elbow), 25 * Math.PI * 10 * Math.PI)).toBeLessThan(1e-3);
    // Two ends side by side in one plane, facing opposite ways: a return bend.
    const back = loft([at(p, 0), { profile: p, at: [30, 0, 0], normal: [0, 0, -1] }], { startTangent: { direction: [0, 0, 1], magnitude: 2 }, endTangent: { direction: [0, 0, -1], magnitude: 2 } });
    expect(rel(k.volume(back), 25 * Math.PI * 15 * Math.PI)).toBeLessThan(0.03);
  }));
  it('takes a ruled loft to a slanted end, and a plane given the other way round', () => k.scope(() => {
    const p = k.profile.rectangle(10, 6, true), slant = loft([at(p, 0), at(p, 30, { normal: [0, 0, -1] })], { ruled: true, pairing: 'closest' });
    expect(rel(k.volume(slant), 1800)).toBeLessThan(1e-12);
    expect(refusal(() => k.loft([at(p, 0), at(p, 30, { normal: [0, 0, 1], xAxis: [0, 0, 2] })]))).toMatch(/^invalid-input: .*X axis/);
    expect(refusal(() => k.loft([at(p, 0), at(p, 30, { normal: [0, 0, 0] })]))).toMatch(/^invalid-input/);
  }));
});

describe('loft rails', () => {
  it('leaves a straight loft alone along straight rails', () => k.scope(() => {
    const p = k.profile.circle(10);
    expect(rel(k.volume(loft([at(p, 0), at(p, 30)], { rails: [line([10, 0, 0], [10, 0, 30])] })), 3000 * Math.PI)).toBeLessThan(1e-9);
    const s = loft([at(p, 0), at(k.profile.circle(5), 30)], { rails: [line([0, 10, 0], [0, 5, 30]), line([0, -10, 0], [0, -5, 30])] });
    expect(rel(k.volume(s), Math.PI * 30 * (100 + 50 + 25) / 3)).toBeLessThan(1e-9);
  }));
  it('makes circles ellipses along one rail and along two', () => k.scope(() => {
    const p = k.profile.circle(10), x = (z: number) => bowAt(10, 5, 30, z), arc = (q: Vec3) => { const r = (225 + 25) / 10; return Math.hypot(q[1], Math.hypot(Math.abs(q[0]) - (15 - r), q[2] - 15) - r); };
    const one = loft([at(p, 0), at(p, 30)], { rails: [bow(10, 5, 30)] });
    // The far side stays at x = -10: half axes (x + 10) / 2 and 10.
    expect(rel(k.volume(one), integral(z => Math.PI * 10 * (x(z) + 10) / 2, 30))).toBeLessThan(1e-7);
    expect(k.bbox(one).min[0]).toBeCloseTo(-10, 5); expect(k.bbox(one).max[0]).toBeCloseTo(15, 6);
    expect(railGap(one, arc)).toBeLessThan(5e-6);
    const two = loft([at(p, 0), at(p, 30)], { rails: [bow(10, 5, 30), bow(-10, -5, 30)] });
    expect(rel(k.volume(two), integral(z => Math.PI * 10 * x(z), 30))).toBeLessThan(1e-7);
    expect(railGap(two, arc)).toBeLessThan(5e-6);
    // Usable afterwards: STEP, a Boolean, a fillet.
    expect(rel(k.volume(k.importStep(k.exportStep(two))), k.volume(two))).toBeLessThan(1e-7);
    expect(k.isValid(k.union(two, k.translate(k.cylinder(3, 60), [0, 0, 30])))).toBe(true);
    expect(k.volume(k.fillet(two, 1, { faceNormal: [0, 0, 1] }))).toBeLessThan(k.volume(two));
  }));
  it('is the sphere along four meridians', () => k.scope(() => {
    const top = Math.sqrt(96), on = (r: number, a: number): Vec3 => [r * Math.cos(a), r * Math.sin(a), Math.sqrt(100 - r * r)];
    const rails = [0, 1, 2, 3].map(i => i * Math.PI / 2).map((a): CurvePath => ({ start: on(10, a), segments: [{ kind: 'arc', via: on(8, a), to: on(2, a) }] }));
    const dome = loft([at(k.profile.circle(10), 0), at(k.profile.circle(2), top)], { rails });
    expect(rel(k.volume(dome), Math.PI * (100 * top - top ** 3 / 3))).toBeLessThan(1e-7);
    expect(railGap(dome, p => Math.abs(Math.hypot(...p) - 10))).toBeLessThan(5e-6);
  }));
  it('keeps the straight edges of a square between rails at its corners', () => k.scope(() => {
    const p = k.profile.rectangle(20, 20, true), corner = (x: number, y: number): CurvePath => ({ start: [x, y, 0], segments: [{ kind: 'arc', via: [1.3 * x, 1.3 * y, 15], to: [x, y, 30] }] });
    const s = loft([at(p, 0), at(p, 30)], { rails: [corner(10, 10), corner(-10, 10), corner(-10, -10), corner(10, -10)] });
    const d = 10 * Math.SQRT2, half = (z: number) => bowAt(d, 0.3 * d, 30, z) / Math.SQRT2;
    expect(rel(k.volume(s), integral(z => 4 * half(z) ** 2, 30))).toBeLessThan(1e-7);
    expect(k.topology(s).faces.length).toBe(6);
  }));
  it('follows splines through three sections, and more rails than an affine map can', () => k.scope(() => {
    const knots: Vec3[] = [[6, 0, 20], [8, 0, 45]], rail: CurvePath = { start: [10, 0, 0], segments: [{ kind: 'spline', through: knots }] };
    const s = loft([at(k.profile.circle(10), 0), at(k.profile.circle(6), 20), at(k.profile.circle(8), 45)], { rails: [rail] });
    const [, below] = k.splitByPlane(s, [0, 0, 1], 20);
    expect(k.topology(below).faces.find(f => f.normal[2] > 0.999)!.area).toBeCloseTo(36 * Math.PI, 3);
    // The rail as a thin pipe is half in, half out: its middle runs on the skin.
    const wire = k.sweep(k.profile.circle(0.05), rail, { anchor: 'origin' }), inside = k.volume(k.intersect(s, wire)) / k.volume(wire);
    expect(inside).toBeGreaterThan(0.47); expect(inside).toBeLessThan(0.53);
    const p = k.profile.circle(10), star = [0, 1, 2, 3, 4, 5].map((i): CurvePath => { const a = i * Math.PI / 3, r = i % 2 ? 13 : 10, q = (l: number, z: number): Vec3 => [l * Math.cos(a), l * Math.sin(a), z]; return { start: q(10, 0), segments: [{ kind: 'arc', via: q(r + 0.001, 15), to: q(10, 30) }] }; });
    const six = loft([at(p, 0), at(p, 30)], { rails: star });
    const [, half] = k.splitByPlane(six, [0, 0, 1], 15), cut = k.topology(half), cap = cut.faces.find(f => f.normal[2] > 0.999)!.index;
    const radii = cut.edges.filter(e => e.faces.includes(cap)).flatMap(e => [e.points[0]!, e.points.at(-1)!]).map(q => Math.hypot(q[0], q[1]));
    expect(Math.max(...radii)).toBeCloseTo(13.001, 4); expect(Math.min(...radii)).toBeCloseTo(10.001, 4);
  }));
  it('creases at a corner of a rail, takes holes and edges of bodies, and unequal sections', () => k.scope(() => {
    const p = k.profile.circle(10), kink: CurvePath = { start: [10, 0, 0], segments: [{ kind: 'line', to: [14, 0, 12] }, { kind: 'line', to: [10, 0, 30] }] };
    // Half axis (x + 10) / 2 rises from 10 to 12 and back: the mean is 11.
    expect(rel(k.volume(loft([at(p, 0), at(p, 30)], { rails: [kink] })), Math.PI * 10 * 11 * 30)).toBeLessThan(1e-8);
    const ring = k.profile.subtract(p, k.profile.circle(6)), pair = [bow(10, 5, 30), bow(-10, -5, 30)];
    expect(rel(k.volume(loft([at(ring, 0), at(ring, 30)], { rails: pair })), integral(z => Math.PI * 10 * bowAt(10, 5, 30, z) * 0.64, 30))).toBeLessThan(1e-7);
    const model = loft([at(p, 0), at(p, 30)], { rails: pair }), edges = k.topology(model).edges.filter(e => Math.abs(e.points[0]![2] - e.points.at(-1)![2]) > 1);
    expect(rel(k.volume(loft([at(p, 0), at(p, 30)], { rails: edges.map(e => ({ body: model, edgeIndices: [e.index] })) })), k.volume(model))).toBeLessThan(1e-6);
    const mixed = loft([at(p, 0), at(k.profile.roundedRectangle(16, 12, 3), 25)], { rails: [line([10, 0, 0], [8, 0, 25]), line([-10, 0, 0], [-8, 0, 25])] });
    expect(k.topology(mixed).faces.find(f => f.normal[2] > 0.999)!.area).toBeCloseTo(16 * 12 - (4 - Math.PI) * 9, 6);
  }));
  it('refuses rails it cannot follow', () => k.scope(() => {
    const p = k.profile.circle(10), ends = [at(p, 0), at(p, 30)], straight = line([10, 0, 0], [10, 0, 30]);
    expect(refusal(() => k.loft([at(p, 0), at(k.profile.circle(9), 30)], { rails: [straight] }))).toMatch(/^invalid-input: Rail 1 does not touch the outline of section 2: it passes 1 mm/);
    expect(refusal(() => k.loft(ends, { rails: [straight, line([10, 0, 0], [0, 10, 30])] }))).toMatch(/^invalid-input: The rails meet/);
    expect(refusal(() => k.loft(ends, { rails: [line([10, 0, 0], [-10, 0, 30]), line([0, 10, 0], [0, 10, 30]), line([-10, 0, 0], [10, 0, 30])] }))).toMatch(/^invalid-input: The rails meet or change their order/);
    expect(refusal(() => k.loft(ends, { rails: [] }))).toMatch(/^invalid-input/);
    expect(refusal(() => k.loft(ends, { ruled: true, rails: [straight] }))).toMatch(/^invalid-input: .*ruled/);
    expect(refusal(() => k.loft(ends, { startTangent: 'normal', rails: [straight] }))).toMatch(/^unsupported/);
    // Rails that cross between the sections turn the skin inside out.
    expect(refusal(() => k.loft(ends, { rails: [bow(10, -15, 30), bow(-10, 15, 30)] }))).toMatch(/^kernel-failure/);
    expect(refusal(() => k.loft([at(k.profile.union(p, k.profile.translate(p, [40, 0])), 0), at(p, 30)], { rails: [straight] }))).toMatch(/^unsupported: .*2 regions/);
    expect(k.volume(k.loft(ends))).toBeCloseTo(3000 * Math.PI, 5);
  }));
});
