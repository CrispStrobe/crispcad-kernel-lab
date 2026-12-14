// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// draft, asymmetric chamfer, outward and closed shells, and sweeps along curved rails (0.1.14),
// against closed-form volumes.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type CurvePath, type ExactKernel, type ExactSolid, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? e.code : String(e); } return 'no error'; };
const t = (degrees: number) => Math.tan(degrees * Math.PI / 180);
const sides = (s: ExactSolid) => ({ faceIndices: k.topology(s).faces.filter(f => Math.abs(f.normal[2]) < 1e-9).map(f => f.index) });
const base = { origin: [0, 0, -10] as Vec3, normal: [0, 0, 1] as Vec3 };

describe('draft', () => {
  const tapered = (a: number, b: number, h: number, g: number) => a * b * h - (a + b) * g * h * h + 4 * g * g * h ** 3 / 3;
  it('tapers the four sides of a block to the exact prismatoid', () => k.scope(() => {
    const block = k.box([40, 30, 20]), part = k.draft(block, sides(block), 3, base);
    expect(rel(k.volume(part), tapered(40, 30, 20, t(3)))).toBeLessThan(1e-12);
    expect(k.volume(part)).toBeCloseTo(22561.87898, 5);
    expect(k.isValid(part)).toBe(true);
    const top = k.topology(part).faces.find(f => f.normal[2] > 0.999)!;
    expect(top.area).toBeCloseTo((40 - 40 * t(3)) * (30 - 40 * t(3)), 9);
  }));
  it('widens along the pull with a negative angle, and turns about a plane in the middle', () => k.scope(() => {
    const block = k.box([40, 30, 20]);
    expect(rel(k.volume(k.draft(block, sides(block), -3, base)), tapered(40, 30, 20, -t(3)))).toBeLessThan(1e-12);
    const middle = k.draft(block, sides(block), 3, { origin: [0, 0, 0], normal: [0, 0, 1] });
    expect(rel(k.volume(middle), 24000 + 4 * t(3) ** 2 * 2 * 1000 / 3)).toBeLessThan(1e-12);
  }));
  it('takes one face by its normal, and keeps face names', () => k.scope(() => {
    const block = k.nameFaces(k.box([40, 30, 20]), ['a', 'b', 'c', 'd', 'e', 'f']);
    const part = k.draft(block, [1, 0, 0], 5, base);
    expect(rel(k.volume(part), 24000 - 30 * 20 * 20 * t(5) / 2)).toBeLessThan(1e-12);
    expect(k.topology(part).faces.map(f => f.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  }));
  it('turns a cylinder into a cone, and a hole wider along the pull', () => k.scope(() => {
    const pin = k.cylinder(10, 20), r = 10 - 20 * t(2);
    expect(rel(k.volume(k.draft(pin, sides(pin), 2, base)), Math.PI * 20 * (100 + 10 * r + r * r) / 3)).toBeLessThan(1e-12);
    const plate = k.subtract(k.box([40, 40, 20]), k.cylinder(5, 20));
    const wall = { faceIndices: k.topology(plate).faces.filter(f => f.surface === 'cylinder').map(f => f.index) }, w = 5 + 20 * t(2);
    expect(rel(k.volume(k.draft(plate, wall, 2, base)), 32000 - Math.PI * 20 * (25 + 5 * w + w * w) / 3)).toBeLessThan(1e-12);
  }));
  it('refuses bad input by name and stays usable', () => k.scope(() => {
    const block = k.box([40, 30, 20]), f = sides(block);
    for (const angle of [0, 90, -90, NaN]) expect(code(() => k.draft(block, f, angle, base))).toBe('invalid-input');
    expect(code(() => k.draft(block, { faceIndices: [] }, 3, base))).toBe('invalid-input');
    expect(code(() => k.draft(block, [], 3, base))).toBe('invalid-input');
    expect(code(() => k.draft(block, { faceIndices: [99] }, 3, base))).toBe('invalid-input');
    expect(code(() => k.draft(block, f, 3, { origin: [0, 0, 0], normal: [0, 0, 0] }))).toBe('invalid-input');
    expect(code(() => k.draft(block, [0, 0, 1], 3, base))).toBe('kernel-failure'); // the face lies across the pull
    expect(code(() => k.draft(block, f, 60, base))).toBe('kernel-failure'); // the sides would cross below the top
    expect(k.volume(block)).toBeCloseTo(24000, 6);
  }));
});

describe('asymmetric chamfer', () => {
  it('measures the distance on the reference face', () => k.scope(() => {
    const cube = k.box([20, 20, 20]), top = k.topology(cube);
    const z = top.faces.find(f => f.normal[2] > 0.9)!.index, x = top.faces.find(f => f.normal[0] > 0.9)!.index;
    const edge = { edgeIndices: [top.edges.find(e => e.faces.includes(z) && e.faces.includes(x))!.index] };
    const part = k.chamfer(cube, 2, edge, { distance2: 5, reference: { faceIndices: [z] } });
    expect(rel(k.volume(part), 8000 - 20 * 5)).toBeLessThan(1e-12);
    expect(k.topology(part).faces.find(f => f.normal[2] > 0.999)!.area).toBeCloseTo(18 * 20, 9); // 2 back on the top
    const tilted = k.chamfer(cube, 2, edge, { angle: 30, reference: [0, 0, 1] });
    expect(rel(k.volume(tilted), 8000 - 20 * 2 * 2 * t(30) / 2)).toBeLessThan(1e-9);
    expect(code(() => k.chamfer(cube, 2, edge, { distance2: 5, angle: 30, reference: [0, 0, 1] } as never))).toBe('invalid-input');
    expect(code(() => k.chamfer(cube, 2, edge, { distance2: -1, reference: [0, 0, 1] }))).toBe('invalid-input');
    expect(code(() => k.chamfer(cube, 2, edge, { distance2: 5, reference: [0, 0, -1] }))).not.toBe('no error'); // not on that face
  }));
});

describe('shell', () => {
  it('keeps the inward results, open and closed', () => k.scope(() => {
    const box = k.box([40, 30, 20]);
    expect(rel(k.volume(k.shell(box, 2, [0, 0, 1])), 24000 - 36 * 26 * 18)).toBeLessThan(1e-12);
    expect(rel(k.volume(k.shell(box, 2)), 24000 - 36 * 26 * 16)).toBeLessThan(1e-12);
    const tube = k.topology(box).faces.filter(f => Math.abs(f.normal[2]) > 0.9).map(f => f.index);
    expect(rel(k.volume(k.shell(box, 2, { faceIndices: tube })), 24000 - 36 * 26 * 20)).toBeLessThan(1e-12);
  }));
  it('grows walls around the solid', () => k.scope(() => {
    const box = k.box([40, 30, 20]);
    expect(rel(k.volume(k.shell(box, 2, [], { direction: 'outward', corners: 'sharp' })), 44 * 34 * 24 - 24000)).toBeLessThan(1e-12);
    expect(rel(k.volume(k.shell(box, 2, [], { direction: 'outward', corners: 'round' })), 5200 * 2 + Math.PI * 360 + 32 * Math.PI / 3)).toBeLessThan(1e-9);
    const open = k.shell(box, 2, [0, 0, 1], { direction: 'outward', corners: 'sharp' });
    expect(rel(k.volume(open), 44 * 34 * 22 - 24000)).toBeLessThan(1e-12);
    expect(code(() => k.shell(box, 2, [], { direction: 'sideways' as never }))).toBe('invalid-input');
    expect(code(() => k.shell(box, 2, [], { corners: 'soft' as never }))).toBe('invalid-input');
  }));
});

describe('sweep along curves', () => {
  const quarter: CurvePath = { start: [0, 0, 0], segments: [{ kind: 'arc', via: [20 - 20 * Math.SQRT1_2, 0, 20 * Math.SQRT1_2], to: [20, 0, 20] }] };
  it('follows an arc, and the same arc as a rational NURBS curve (Pappus)', () => k.scope(() => {
    const exact = Math.PI * 9 * 20 * Math.PI / 2;
    expect(rel(k.volume(k.sweep(k.profile.circle(3), quarter)), exact)).toBeLessThan(1e-9);
    const nurbs: CurvePath = { start: [0, 0, 0], segments: [{ kind: 'nurbs', curve: { degree: 2, knots: [0, 0, 0, 1, 1, 1], points: [[0, 0, 0], [0, 0, 20], [20, 0, 20]], weights: [1, Math.SQRT1_2, 1] } }] };
    expect(rel(k.volume(k.sweep(k.profile.circle(3), nurbs)), exact)).toBeLessThan(1e-6);
  }));
  it('joins lines and arcs of one rail', () => k.scope(() => {
    const rail: CurvePath = { start: [0, 0, -30], segments: [{ kind: 'line', to: [0, 0, 0] }, ...quarter.segments, { kind: 'line', to: [50, 0, 20] }] };
    const pipe = k.sweep(k.profile.circle(3), rail);
    expect(rel(k.volume(pipe), Math.PI * 9 * (60 + 10 * Math.PI))).toBeLessThan(1e-9);
    expect(k.isValid(pipe)).toBe(true);
  }));
  it('passes a spline rail through its points', () => k.scope(() => {
    const wave = k.sweep(k.profile.circle(2), { start: [0, 0, 0], segments: [{ kind: 'spline', through: [[10, 0, 20], [0, 0, 40]], startTangent: [0, 0, 1], endTangent: [0, 0, 1] }] });
    expect(k.isValid(wave)).toBe(true);
    const box = k.bbox(wave);
    expect(box.min[2]).toBeCloseTo(0, 6); expect(box.max[2]).toBeCloseTo(40, 6);
    expect(box.max[0]).toBeGreaterThan(11.9);
  }));
  it('scales and twists the profile along the rail', () => k.scope(() => {
    const up: Vec3[] = [[0, 0, 0], [0, 0, 30]], square = k.profile.rectangle(8, 8, true);
    expect(rel(k.volume(k.sweep(k.profile.circle(4), up, { scale: [1, 0.5] })), Math.PI * 30 * (16 + 8 + 4) / 3)).toBeLessThan(1e-7);
    expect(rel(k.volume(k.sweep(square, up, { scale: [1, 0.5] })), 30 * (64 + 32 + 16) / 3)).toBeLessThan(1e-7);
    expect(rel(k.volume(k.sweep(square, up, { twist: 90 })), 64 * 30)).toBeLessThan(1e-4);
    expect(code(() => k.sweep(square, up, { scale: [1, 0] }))).toBe('invalid-input');
    expect(code(() => k.sweep(square, up, { scale: [[0, 1], [0, 2]] }))).toBe('invalid-input');
  }));
  it('runs the chosen point of the profile on the rail', () => k.scope(() => {
    const p = k.profile.rectangle(4, 4, false), up: Vec3[] = [[0, 0, 0], [0, 0, 10]];
    expect(k.bbox(k.sweep(p, up)).min[0]).toBeCloseTo(-2, 9);
    expect(k.bbox(k.sweep(p, up, { anchor: 'origin' })).min[0]).toBeCloseTo(0, 9);
    expect(k.bbox(k.sweep(p, up, { anchor: [4, 4] })).min[0]).toBeCloseTo(-4, 9);
  }));
  it('refuses broken curves', () => k.scope(() => {
    const p = k.profile.circle(1), bad = (curve: CurvePath) => code(() => k.sweep(p, curve));
    expect(bad({ start: [0, 0, 0], segments: [] })).toBe('invalid-input');
    expect(bad({ start: [0, 0, 1], segments: [{ kind: 'nurbs', curve: { degree: 1, knots: [0, 0, 1, 1], points: [[0, 0, 0], [0, 0, 9]] } }] })).toBe('invalid-input');
    expect(bad({ start: [0, 0, 0], segments: [{ kind: 'nurbs', curve: { degree: 1, knots: [0, 1, 1], points: [[0, 0, 0], [0, 0, 9]] } }] })).toBe('invalid-input');
    expect(bad({ start: [0, 0, 0], segments: [{ kind: 'spiral' } as never] })).toBe('invalid-input');
  }));
});

describe('path profiles with NURBS and tangent splines', () => {
  it('bounds a region with a rational quarter circle', () => k.scope(() => {
    const p = k.profile.path([10, 0], [{ kind: 'nurbs', degree: 2, knots: [0, 0, 0, 1, 1, 1], points: [[10, 0], [10, 10], [0, 10]], weights: [1, Math.SQRT1_2, 1] }, { kind: 'line', to: [0, 0] }]);
    expect(rel(k.volume(k.extrude(p, 5)), 25 * Math.PI * 5)).toBeLessThan(1e-9);
    const flat = k.profile.path([0, 0], [{ kind: 'line', to: [10, 0] }, { kind: 'spline', through: [[5, 5], [0, 0]], startTangent: [0, 1], endTangent: [0, -1] }]);
    expect(k.profile.area(flat)).toBeGreaterThan(30);
  }));
});
