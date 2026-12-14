// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Sheet metal (0.1.14): folds, flanges, bends and flat patterns against the bend allowance formula.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type ExactKernel, type ExactSolid, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? e.code : String(e); } return 'no error'; };
const allowance = (angle: number, r: number, t: number, kf = 0.44) => angle * Math.PI / 180 * (r + kf * t);
/** The index of the straight top edge whose middle is at x. */
const topEdgeAt = (s: ExactSolid, x: number) => {
  const { edges } = k.topology(s), top = k.bbox(s).max[2];
  return edges.find(e => e.points.every(p => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[2] - top) < 1e-6))!.index;
};
/** A 100 x 60 x 2 plate with two 25 mm flanges, inside radius 3. */
const channel = () => {
  const plate = k.box([100, 60, 2]), one = k.sheetMetal.flange(plate, [topEdgeAt(plate, 50)], 25, { radius: 3 });
  const second = k.topology(one).edges.find(e => e.points.length === 2 && e.points.every(p => Math.abs(p[0] + 50) < 1e-6 && Math.abs(p[2] - 1) < 1e-6))!;
  return k.sheetMetal.flange(one, [second.index], 25, { radius: 3 });
};

describe('sheet metal', () => {
  it('adds flanges and unfolds them to the developed length', () => k.scope(() => {
    const part = channel(), flat = k.sheetMetal.flatPattern(part), length = 100 + 2 * (allowance(90, 3, 2) + 25 - 5);
    expect(length).toBeCloseTo(152.1893794959284, 10);
    expect(flat.size[0]).toBeCloseTo(length, 9); expect(flat.size[1]).toBeCloseTo(60, 9); expect(flat.size[2]).toBeCloseTo(2, 9);
    expect(k.volume(part)).toBeCloseTo(18307.96447, 4);
    expect(rel(k.volume(flat.solid), length * 60 * 2)).toBeLessThan(1e-9);
    expect(k.volume(flat.solid)).toBeCloseTo(18262.72554, 4);
    expect(rel(k.profile.area(flat.outline), length * 60)).toBeLessThan(1e-9);
    expect(flat.bends).toHaveLength(2);
    expect(flat.thickness).toBeCloseTo(2, 9); expect(flat.kFactor).toBeCloseTo(0.44, 12);
    for (const b of flat.bends) {
      expect(b.angle).toBeCloseTo(90, 9); expect(b.radius).toBeCloseTo(3, 9); expect(b.length).toBeCloseTo(60, 9);
      expect(b.allowance).toBeCloseTo(allowance(90, 3, 2), 9);
      expect(Math.abs(b.line[0][1] - b.line[1][1])).toBeCloseTo(60, 6); expect(b.line[0][2]).toBeCloseTo(0, 9);
    }
    expect(new Set(flat.bends.map(b => b.direction)).size).toBe(1);
    expect(flat.bends.map(b => b.line[0][0]).sort((a, b) => a - b)[0]).toBeCloseTo(20 + allowance(90, 3, 2) / 2, 6);
  }));
  it('folds along a line and unfolds back to the plate', () => k.scope(() => {
    const plate = k.box([100, 40, 2]), line: [Vec3, Vec3] = [[10, -20, 1], [10, 20, 1]];
    const part = k.sheetMetal.fold(plate, line, 60, { radius: 4, kFactor: 0.4, fixed: [-40, 0, 1] });
    const [bend] = k.sheetMetal.bends(part);
    expect(bend.angle).toBeCloseTo(60, 9); expect(bend.radius).toBeCloseTo(4, 9); expect(bend.kFactor).toBeCloseTo(0.4, 12);
    expect(k.isValid(part)).toBe(true);
    expect(k.bbox(part).max[2]).toBeGreaterThan(20); // towards the top, the side of the line's face
    const flat = k.sheetMetal.unfold(part);
    expect(rel(k.volume(flat), 8000)).toBeLessThan(1e-9);
    const b = k.bbox(flat);
    expect(b.max[0] - b.min[0]).toBeCloseTo(100, 6);
    expect(k.bbox(k.sheetMetal.fold(plate, line, -60, { radius: 4, fixed: [-40, 0, 1] })).min[2]).toBeLessThan(-20);
  }));
  it('unfolds a part read from STEP with the K-factor the caller gives', () => k.scope(() => {
    const read = k.importStep(k.exportStep(channel())), length = (kf: number) => 140 + 2 * allowance(90, 3, 2, kf);
    expect(k.sheetMetal.bends(read)).toHaveLength(2);
    const size = (kFactor?: Parameters<typeof k.sheetMetal.flatPattern>[1]) => k.sheetMetal.flatPattern(read, kFactor).size[0];
    expect(size()).toBeCloseTo(length(0.44), 6);
    expect(size({ kFactor: 0.3 })).toBeCloseTo(length(0.3), 6);
    const din = (0.65 + 0.5 * Math.log10(1.5)) / 2;
    expect(size({ kFactor: 'din6935' })).toBeCloseTo(length(din), 6);
    expect(size({ kFactor: [[1, 0.3], [2, 0.4]] })).toBeCloseTo(length(0.35), 6);
    expect(size({ kFactor: { byRadius: { 3: 0.38 } } })).toBeCloseTo(length(0.38), 6);
  }));
  it('gives allowance and deduction', () => {
    expect(k.sheetMetal.bendAllowance(90, { radius: 3, thickness: 2 })).toBeCloseTo(allowance(90, 3, 2), 12);
    expect(k.sheetMetal.bendDeduction(90, { radius: 3, thickness: 2 })).toBeCloseTo(10 - allowance(90, 3, 2), 12);
    expect(k.sheetMetal.bendAllowance(90, { radius: 12, thickness: 2, kFactor: 'din6935' })).toBeCloseTo(allowance(90, 12, 2, 0.5), 12); // capped at the middle
  });
  it('writes the outline and the bend lines to DXF on their layers', () => k.scope(() => {
    const flat = k.sheetMetal.flatPattern(channel()), text = k.sheetMetal.flatPatternDxf(flat), lines = text.split(/\r?\n/).map(l => l.trim());
    const pairs = Array.from({ length: Math.floor(lines.length / 2) }, (_, i) => [lines[2 * i], lines[2 * i + 1]]);
    const layer = flat.bends[0].direction === 'up' ? 'BEND_UP' : 'BEND_DOWN';
    const entities = pairs.slice(pairs.findIndex(p => p[1] === 'ENTITIES'));
    expect(entities.filter(p => p[0] === '8' && p[1] === 'OUTLINE').length).toBeGreaterThanOrEqual(4);
    expect(entities.filter(p => p[0] === '8' && p[1] === layer)).toHaveLength(2);
    expect(pairs.filter(p => p[0] === '2' && p[1] === layer)).toHaveLength(1); // in the LAYER table
    expect(pairs.at(-1)).toEqual(['0', 'EOF']);
    const handles = pairs.filter(p => p[0] === '5').map(p => p[1]);
    expect(new Set(handles).size).toBe(handles.length);
    const max = pairs.findIndex(p => p[1] === '$EXTMAX');
    expect(Number(pairs[max + 1][1])).toBeCloseTo(flat.size[0], 6);
    expect(k.sheetMetal.flatPatternDxf(flat, { bendLines: false })).not.toContain(layer);
    expect(k.sheetMetal.flatPatternDxf(flat, { unit: 'inch' })).toContain(String(60 / 25.4).slice(0, 8));
  }));
  it('refuses what is no sheet and what cannot be bent', () => k.scope(() => {
    const plate = k.box([100, 60, 2]), edge = topEdgeAt(plate, 50);
    expect(code(() => k.sheetMetal.flange(plate, [edge], 25, { radius: 0.05 }))).toBe('invalid-input');
    expect(code(() => k.sheetMetal.flange(plate, [edge], 0, { radius: 3 }))).toBe('invalid-input');
    expect(code(() => k.sheetMetal.flange(plate, [edge], 3, { radius: 3 }))).toBe('kernel-failure'); // shorter than its bend
    expect(code(() => k.sheetMetal.flange(plate, [99], 25, { radius: 3 }))).toBe('invalid-input');
    expect(code(() => k.sheetMetal.fold(plate, [[0, 0, 1], [0, 0, 1]], 30, { radius: 3 }))).toBe('invalid-input');
    expect(code(() => k.sheetMetal.fold(plate, [[0, 0, 9], [0, 5, 9]], 30, { radius: 3 }))).toBe('kernel-failure'); // off the sheet
    expect(code(() => k.sheetMetal.unfold(k.sphere(10)))).toBe('kernel-failure');
    expect(code(() => k.sheetMetal.flatPattern(channel(), { kFactor: 2 }))).toBe('invalid-input');
    expect(k.sheetMetal.bends(plate)).toEqual([]);
  }));
});
