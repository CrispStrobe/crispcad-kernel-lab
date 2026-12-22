// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Sweeps along splines and helices, and their check (0.1.23): volumes against area x length and
// Pappus's theorem, no twist of their own, and the refusal of paths that give no true solid.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type CurvePath, type ExactKernel, type SweepOptions, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const refusal = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? `${e.code}: ${e.message}` : String(e); } return 'no error'; };
const spline = (start: Vec3, through: Vec3[], ends: { startTangent?: Vec3; endTangent?: Vec3 } = {}): CurvePath => ({ start, segments: [{ kind: 'spline', through, ...ends }] });
const wave = spline([0, 0, 0], [[20, 10, 5], [40, 0, 25], [60, -20, 30]]);
const origin: SweepOptions = { anchor: 'origin' };
/** The length of a path: of the long borders of the ruled strip between it and a copy just beside it. */
const lengthOf = (path: CurvePath) => {
  const beside = (p: Vec3): Vec3 => [p[0] + 0.004, p[1] - 0.007, p[2] + 0.006];
  const copy = { start: beside(path.start), segments: path.segments.map(s => s.kind === 'spline' ? { ...s, through: s.through.map(beside) } : s.kind === 'arc' ? { ...s, via: beside(s.via), to: beside(s.to) } : s.kind === 'line' ? { ...s, to: beside(s.to) } : s) };
  return path.segments.reduce((sum, _, i) => {
    const from = (p: CurvePath): CurvePath => { const before = p.segments[i - 1]; return { start: !before ? p.start : before.kind === 'spline' ? before.through.at(-1)! : (before as { to: Vec3 }).to, segments: [p.segments[i]!] }; };
    const strip = k.sheet.ruled(from(path), from(copy));
    return sum + k.sheet.topology(strip).edges.map(e => e.length).filter(l => l > 1).reduce((a, b) => a + b, 0) / 2;
  }, 0);
};

describe('sweep along splines', () => {
  it('has the volume area x length along a space curve', () => k.scope(() => {
    const l = lengthOf(wave);
    expect(rel(k.volume(k.sweep(k.profile.circle(2), wave, origin)), 4 * Math.PI * l)).toBeLessThan(1e-5);
    const bar = k.sweep(k.profile.rectangle(4, 2, true), wave, origin);
    expect(rel(k.volume(bar), 8 * l)).toBeLessThan(1e-5);
    expect(k.isValid(bar)).toBe(true); expect(k.topology(bar).faces.length).toBe(6);
  }));
  it('starts as drawn along +Z, keeps its end tangents, and does not twist', () => k.scope(() => {
    // Up, over and level again: the turn the profile makes is only the path's own.
    const path = spline([0, 0, 0], [[20, 0, 25], [40, 0, 50]], { startTangent: [0, 0, 1], endTangent: [0, 0, 1] });
    const s = k.sweep(k.profile.rectangle(4, 2, false), path, origin), faces = k.topology(s).faces;
    const bottom = faces.find(f => f.normal[2] < -0.999999)!, top = faces.find(f => f.normal[2] > 0.999999)!;
    expect(bottom.area).toBeCloseTo(8, 6); expect(top.area).toBeCloseTo(8, 6);
    const box = (index: number) => { const p = k.topology(s).edges.filter(e => e.faces.includes(index)).flatMap(e => e.points); return [0, 1].flatMap(a => [Math.min(...p.map(q => q[a]!)), Math.max(...p.map(q => q[a]!))]); };
    box(bottom.index).forEach((x, i) => expect(x).toBeCloseTo([0, 4, 0, 2][i]!, 6));
    box(top.index).forEach((x, i) => expect(x).toBeCloseTo([40, 44, 0, 2][i]!, 5));
  }));
  it('mixes lines, arcs and splines that meet smoothly', () => k.scope(() => {
    const path: CurvePath = { start: [0, 0, -20], segments: [{ kind: 'line', to: [0, 0, 0] }, { kind: 'spline', through: [[20, 10, 25], [40, 0, 45]], startTangent: [0, 0, 1], endTangent: [1, 0, 0] }, { kind: 'arc', via: [40 + 10 * Math.SQRT1_2, 0, 35 + 10 * Math.SQRT1_2], to: [50, 0, 35] }] };
    const s = k.sweep(k.profile.circle(1.5), path, origin);
    expect(rel(k.volume(s), 2.25 * Math.PI * lengthOf(path))).toBeLessThan(1e-5);
    expect(k.solidCount(s)).toBe(1);
  }));
  it('agrees with the volume worked out for profiles beside the path, twisted, scaled and held upright', () => k.scope(() => {
    // (the check compares them within 1e-4, and refuses otherwise)
    const p = k.profile.rectangle(4, 2, false);
    for (const o of [{}, { up: [0, 0, 1] as Vec3 }, { twist: 180 }, { scale: [1, 2] as const }, { scale: [[0, 1], [0.5, 2], [1, 1]] as const }]) expect(k.isValid(k.sweep(p, wave, { ...origin, ...o }))).toBe(true);
    const cone = k.sweep(k.profile.circle(2), wave, { ...origin, scale: [1, 0.5] });
    expect(rel(k.volume(cone), 4 * Math.PI * lengthOf(wave) * (1 + 0.5 + 0.25) / 3)).toBeLessThan(1e-4);
  }));
  it('refuses bends tighter than the profile, paths across themselves and corners in space', () => k.scope(() => {
    const p = k.profile.circle(2), across = spline([0, 0, 0], [[40, 0, 0], [40, 40, 0], [20, 20, 0], [20, -30, 0]]);
    expect(refusal(() => k.sweep(p, spline([0, 0, 0], [[5, 3, 0], [10, 0, 0], [5, -3, 0]]), origin))).toMatch(/^kernel-failure: The sweep path bends too tightly near .* its radius there is 1\.6\d? mm/);
    expect(refusal(() => k.sweep(p, across, origin))).toMatch(/^kernel-failure: The sweep runs through itself near/);
    expect(refusal(() => k.sweep(p, across, { ...origin, check: false }))).toBe('no error'); // what 0.1.22 returned
    const corner: CurvePath = { start: [0, 0, -20], segments: [{ kind: 'line', to: [0, 0, 0] }, { kind: 'spline', through: [[20, 10, 25], [40, 0, 45]] }] };
    expect(refusal(() => k.sweep(p, corner, origin))).toMatch(/^unsupported: The sweep path has a corner near \(0, 0, 0\)/);
    expect(refusal(() => k.sweep(p, wave, { check: 1 as never }))).toMatch(/^invalid-input/);
  }));
  it('checks lines and arcs when asked', () => k.scope(() => {
    const p = k.profile.rectangle(4, 2, false), bent: CurvePath = { start: [0, 0, 0], segments: [{ kind: 'line', to: [0, 0, 30] }, { kind: 'line', to: [30, 0, 40] }] };
    expect(k.isValid(k.sweep(p, bent, { ...origin, check: true }))).toBe(true);
    const loop: CurvePath = { start: [0, 0, 0], segments: [{ kind: 'line', to: [40, 0, 0] }, { kind: 'arc', via: [50, 10, 0], to: [40, 20, 0] }, { kind: 'arc', via: [30, 10, 0], to: [40, 0, 0] }, { kind: 'line', to: [60, 0, 0] }] };
    expect(refusal(() => k.sweep(k.profile.circle(2), loop, { ...origin, check: true }))).toMatch(/^kernel-failure/);
  }));
});

describe('sweep along a helix', () => {
  const coil = (r: number, pitch: number, turns: number) => Math.hypot(2 * Math.PI * r, pitch) * turns;
  it('winds a spring and a thread', () => k.scope(() => {
    const spring = k.sweep(k.profile.circle(1), { helix: { radius: 10, pitch: 5, turns: 3.5 } }, origin);
    expect(rel(k.volume(spring), Math.PI * coil(10, 5, 3.5))).toBeLessThan(1e-4);
    // The profile's X points away from the axis: it reaches from 10 to 12 at every turn.
    const ridge = k.sweep(k.profile.rectangle(2, 1, false), { helix: { radius: 10, pitch: 5, turns: 2 } }, origin), box = k.bbox(ridge);
    expect(box.max[0]).toBeCloseTo(12, 2); expect(box.min[0]).toBeCloseTo(-12, 2);
    expect(box.min[2]).toBeLessThan(-0.9);
  }));
  it('is conical, left-handed and about any axis', () => k.scope(() => {
    const s = k.sweep(k.profile.circle(1), { helix: { radius: 10, pitch: 5, turns: 3, endRadius: 20, leftHanded: true, axis: [1, 0, 0], origin: [5, 5, 5] } }, origin);
    const exact = Math.PI * Array.from({ length: 2000 }, (_, i) => { const r = 10 + 10 * (i + 0.5) / 2000; return Math.hypot(6 * Math.PI * r, 15, 10) / 2000; }).reduce((a, b) => a + b, 0);
    expect(rel(k.volume(s), exact)).toBeLessThan(2e-4);
    expect(k.bbox(s).max[0]).toBeGreaterThan(20);
  }));
  it('refuses turns that run into each other and bad numbers', () => k.scope(() => {
    const p = k.profile.circle(2);
    expect(refusal(() => k.sweep(p, { helix: { radius: 10, pitch: 3.5, turns: 2 } }, origin))).toMatch(/^kernel-failure: The sweep runs through itself/);
    for (const helix of [{ radius: 0, pitch: 5, turns: 1 }, { radius: 5, pitch: -5, turns: 1 }, { radius: 5, pitch: 5, turns: NaN }, { radius: 5, pitch: 5, turns: 1, endRadius: 0 }]) expect(refusal(() => k.sweep(p, { helix }, origin))).toMatch(/^invalid-input/);
  }));
});
