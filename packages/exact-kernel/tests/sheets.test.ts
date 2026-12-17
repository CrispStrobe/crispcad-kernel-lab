// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Sheets (open surfaces) as bodies of their own kind (0.1.14).
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type CurvePath, type ExactKernel, type ExactSheet, type ExactSolid, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ExactKernelError ? e.code : String(e); } return 'no error'; };
const line = (a: Vec3, b: Vec3): CurvePath => ({ start: a, segments: [{ kind: 'line', to: b }] });
/** A flat rectangle from a to b at height z, its normal up. */
const plate = (x0: number, y0: number, x1: number, y1: number, z = 0) => k.sheet.nurbs({ degrees: [1, 1], knots: [[0, 0, 1, 1], [0, 0, 1, 1]], points: [[[x0, y0, z], [x0, y1, z]], [[x1, y0, z], [x1, y1, z]]] });
const rows = (f: (x: number, y: number) => number, n = 7, step = 5) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j): Vec3 => [i * step, j * step, f(i * step, j * step)]));

describe('sheets', () => {
  it('are not solids, and solids are not sheets', () => k.scope(() => {
    const sheet = plate(0, 0, 10, 10), solid = k.box([1, 1, 1]);
    expect(code(() => k.volume(sheet as unknown as ExactSolid))).toBe('invalid-input');
    expect(() => k.volume(sheet as unknown as ExactSolid)).toThrow(/open sheet/);
    expect(code(() => k.exportStep(sheet as unknown as ExactSolid))).toBe('invalid-input');
    expect(code(() => k.union(solid, sheet as unknown as ExactSolid))).toBe('invalid-input');
    expect(() => k.sheet.area(solid as unknown as ExactSheet)).toThrow(/solid, not a sheet/);
  }));
  it('runs through a grid of points, and stays with the scope that made it', () => {
    const sheet = k.scope(() => k.sheet.grid(rows((x, y) => Math.sin(x / 8) * Math.cos(y / 8) * 4)));
    const box = k.sheet.bbox(sheet);
    expect(box.max[0]).toBeCloseTo(30, 6); expect(box.min[1]).toBeCloseTo(0, 6);
    expect(k.sheet.problems(sheet)).toEqual([]);
    const t = k.sheet.topology(sheet);
    expect(t.faces).toHaveLength(1);
    expect(t.edges.filter(e => e.faces.length === 1)).toHaveLength(4);
    expect(k.sheet.tessellate(sheet).indices.length).toBeGreaterThan(30);
    sheet.dispose();
  });
  it('fits a point cloud and reports how far the points lie from it', () => k.scope(() => {
    const cloud = rows((x, y) => 0.1 * x + 0.2 * y, 9).flat(), { sheet, report } = k.sheet.fitPoints(cloud);
    expect(report.distances).toHaveLength(81);
    expect(report.maxDistance).toBeLessThan(1e-3);
    expect(report.rmsDistance).toBeLessThanOrEqual(report.maxDistance);
    expect(rel(k.sheet.area(sheet), 40 * 40 * Math.hypot(1, 0.1, 0.2))).toBeLessThan(0.02); // the smallest rectangle around the tilted grid
    const bent = k.sheet.fitPoints(cloud.map((p, i): Vec3 => i === 40 ? [p[0], p[1], p[2] + 5] : p), { controls: 4, smoothing: 0.5 });
    expect(bent.report.maxDistance).toBeGreaterThan(1); // the outlier is reported, not hidden
    expect(code(() => k.sheet.fitPoints(cloud, { controls: 3 }))).toBe('invalid-input');
    expect(code(() => k.sheet.fitPoints(cloud, { smoothing: 2 }))).toBe('invalid-input');
  }));
  it('round-trips the NURBS data of a sphere face, and measures curvature', () => k.scope(() => {
    const ball = k.sphere(12), n = k.sheet.nurbsOf(ball, 0);
    expect(n.weights).not.toBeNull();
    expect(rel(k.sheet.area(k.sheet.nurbs(n)), 4 * Math.PI * 144)).toBeLessThan(1e-6);
    const c = k.sheet.curvatureAt(ball, 0, [12, 0, 0]);
    expect(c.k1).toBeCloseTo(1 / 12, 9); expect(c.k2).toBeCloseTo(1 / 12, 9); expect(c.gaussian).toBeCloseTo(1 / 144, 9);
    const pipe = k.subtract(k.box([40, 40, 10]), k.cylinder(5, 10)), bore = k.topology(pipe).faces.find(f => f.surface === 'cylinder')!.index;
    const b = k.sheet.curvatureAt(pipe, bore);
    expect(b.k1).toBeCloseTo(0, 9); expect(b.k2).toBeCloseTo(-0.2, 9);
  }));
  it('builds ruled surfaces, fills and thickened solids', () => k.scope(() => {
    const ruled = k.sheet.ruled(line([0, 0, 0], [10, 0, 0]), line([0, 20, 5], [10, 20, 5]));
    expect(rel(k.sheet.area(ruled), 10 * Math.hypot(20, 5))).toBeLessThan(1e-9);
    const frame: CurvePath[] = [line([0, 0, 0], [30, 0, 0]), line([30, 0, 0], [30, 20, 0]), line([30, 20, 0], [0, 20, 0]), line([0, 20, 0], [0, 0, 0])];
    const patch = k.sheet.fill(frame);
    expect(rel(k.sheet.area(patch), 600)).toBeLessThan(1e-9);
    expect(code(() => k.sheet.fill(frame.slice(0, 3)))).toBe('kernel-failure'); // the loop is open
    const slab = k.sheet.thicken(patch, 2);
    expect(rel(k.volume(slab), 1200)).toBeLessThan(1e-9); expect(k.isValid(slab)).toBe(true);
    expect(k.bbox(k.sheet.thicken(patch, 2, { both: true })).max[2]).toBeCloseTo(1, 9);
    expect(code(() => k.sheet.thicken(patch, 0))).toBe('invalid-input');
  }));
  it('fills a hole in a sheet tangentially by the edges around it', () => k.scope(() => {
    const ball = k.sphere(20), open = k.sheet.trim(k.sheet.facesOf(k.intersect(ball, k.translate(k.box([60, 60, 20]), [0, 0, 10])), [k.topology(k.intersect(ball, k.translate(k.box([60, 60, 20]), [0, 0, 10]))).faces.find(f => f.surface === 'sphere')!.index]), k.cylinder(6, 60), 'outside');
    const t = k.sheet.topology(open), rim = t.edges.filter(e => e.faces.length === 1 && e.points.every(p => p[2] > 15)).map(e => e.index);
    const patch = k.sheet.fill([{ body: open, edgeIndices: rim }]);
    expect(k.sheet.bbox(patch).max[2]).toBeGreaterThan(19.5); // the cap bulges as the sphere did
    const whole = k.sheet.stitch([open, patch]);
    expect(whole.kind).toBe('sheet');
    expect(rel(k.sheet.area((whole as { sheet: ExactSheet }).sheet), 2 * Math.PI * 400)).toBeLessThan(1e-2);
  }));
  it('stitches sheets to a solid when they close, and reports open edges otherwise', () => k.scope(() => {
    const box = k.box([10, 20, 30]), faces = k.topology(box).faces.map(f => k.sheet.facesOf(box, [f.index]));
    const closed = k.sheet.stitch(faces);
    expect(closed.kind).toBe('solid');
    if (closed.kind === 'solid') expect(rel(k.volume(closed.solid), 6000)).toBeLessThan(1e-9);
    expect(closed.report.openEdges).toBe(0); expect(closed.report.sewnEdges).toBe(12);
    const open = k.sheet.stitch(faces.slice(1));
    expect(open.kind).toBe('sheet'); expect(open.report.openEdges).toBe(4);
    const apart = k.sheet.stitch([plate(0, 0, 10, 10), plate(10.01, 0, 20, 10)]);
    expect(apart.report.sewnEdges).toBe(0); // a gap is not closed silently
    const joined = k.sheet.stitch([plate(0, 0, 10, 10), plate(10.01, 0, 20, 10)], { tolerance: 0.05 });
    expect(joined.report.sewnEdges).toBe(1); expect(joined.report.maxGap).toBeCloseTo(0.01, 6);
    expect(code(() => k.sheet.facesOf(box, [0, 1, 2, 3, 4, 5]))).toBe('invalid-input');
  }));
  it('hands results with reports and lists out of a scope alive', () => {
    const before = k.memory().handles;
    const sewn = k.scope(() => { const b = k.box([2, 3, 4]); return k.sheet.stitch(k.topology(b).faces.map(f => k.sheet.facesOf(b, [f.index]))); });
    expect(sewn.kind === 'solid' && rel(k.volume(sewn.solid), 24) < 1e-9).toBe(true);
    const fitted = k.scope(() => k.sheet.fitPoints(rows(() => 0, 5).flat()));
    expect(k.sheet.area(fitted.sheet)).toBeCloseTo(400, 3);
    const flat = k.scope(() => k.sheetMetal.flatPattern(k.sheetMetal.fold(k.box([50, 20, 2]), [[0, -10, 1], [0, 10, 1]], 90, { radius: 2 })));
    expect(rel(k.volume(flat.solid), 2000)).toBeLessThan(1e-9); expect(rel(k.profile.area(flat.outline), 1000)).toBeLessThan(1e-9);
    if (sewn.kind === 'solid') sewn.solid.dispose();
    fitted.sheet.dispose(); flat.dispose();
    expect(k.memory().handles).toBeLessThanOrEqual(before);
  });
  it('blends two crossing sheets', () => k.scope(() => {
    const floor = plate(0, 0, 30, 20), wall = k.sheet.rotate(floor, [0, 1, 0], -90);
    const round = k.sheet.fillet(floor, wall, 4, { sides: [1, -1] }), area = k.sheet.area(round);
    expect(rel(area, 4 * Math.PI / 2 * 20)).toBeLessThan(1e-6);
    const flat = k.sheet.fillet(floor, wall, 4, { sides: [1, -1], shape: 'chamfer' });
    expect(rel(k.sheet.area(flat), 4 * Math.SQRT2 * 20)).toBeLessThan(1e-6);
    const trimmed = k.sheet.fillet(floor, wall, 4, { sides: [1, -1], trim: true });
    expect(rel(k.sheet.area(trimmed), 2 * 26 * 20 + area)).toBeLessThan(1e-6);
    expect(code(() => k.sheet.fillet(floor, wall, 4, { radius2: 3 }))).toBe('invalid-input');
  }));
  it('cuts a solid along a sheet and a sheet by a solid', () => k.scope(() => {
    const wave = k.sheet.translate(k.sheet.grid(rows((x) => 3 * Math.sin(x / 5), 9)), [-20, -20, 0]), box = k.box([30, 30, 20]);
    const [above, below] = k.sheet.split(box, wave);
    expect(rel(k.volume(above) + k.volume(below), 18000)).toBeLessThan(1e-6);
    expect(k.bbox(above).max[2]).toBeCloseTo(10, 6); expect(k.bbox(below).min[2]).toBeCloseTo(-10, 6);
    const [upper] = k.sheet.split(box, plate(-20, -20, 20, 20, 4));
    expect(rel(k.volume(upper), 30 * 30 * 6)).toBeLessThan(1e-9);
    const floor = plate(-20, -20, 20, 20), hole = k.cylinder(5, 4);
    expect(rel(k.sheet.area(k.sheet.trim(floor, hole, 'outside')), 1600 - 25 * Math.PI)).toBeLessThan(1e-6);
    expect(rel(k.sheet.area(k.sheet.trim(floor, hole, 'inside')), 25 * Math.PI)).toBeLessThan(1e-6);
    expect(code(() => k.sheet.trim(floor, k.translate(hole, [0, 0, 50]), 'inside'))).not.toBe('no error');
    expect(code(() => k.sheet.split(box, plate(-20, -20, 20, 20, 40)))).toBe('kernel-failure'); // beside the solid
  }));
  it('moves, mirrors and scales, and writes STEP as an open shell', () => k.scope(() => {
    const s = plate(0, 0, 10, 10);
    expect(k.sheet.bbox(k.sheet.translate(s, [5, 0, 1])).min).toEqual([5, 0, 1]);
    expect(k.sheet.bbox(k.sheet.mirror(s, [1, 0, 0])).min[0]).toBeCloseTo(-10, 12);
    expect(k.sheet.area(k.sheet.scale(s, [2, 3, 1]))).toBeCloseTo(600, 9);
    const text = k.sheet.exportStep(s, { name: 'skin' });
    expect(text).toContain('OPEN_SHELL'); expect(text).not.toContain('MANIFOLD_SOLID_BREP');
    expect(code(() => k.importStepBodies(text))).toBe('unsupported'); // a sheet is never read as a solid
  }));
  it('thickens multi-face creased domed sheets with exact mitred offsets (+t, -t, and both)', () => k.scope(() => {
    // 9-piece creased 10 mm domed sheet (4x4 grid with all interior lines creased; middle 4 points raised 10 mm).
    const xs = [-30, -10, 10, 30], ys = [-20, -20 / 3, 20 / 3, 20];
    const grid = ys.map((y, r) => xs.map((x, c) => [x, y, (r === 1 || r === 2) && (c === 1 || c === 2) ? 10 : 0] as [number, number, number]));
    const pieces = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        pieces.push(k.sheet.nurbs({
          degrees: [1, 1],
          knots: [[0, 0, 1, 1], [0, 0, 1, 1]],
          points: [[grid[r]![c]!, grid[r + 1]![c]!], [grid[r]![c + 1]!, grid[r + 1]![c + 1]!]],
        }));
      }
    }
    const sewn = k.sheet.stitch(pieces, { tolerance: 1e-3 });
    expect(sewn.kind).toBe('sheet');
    if (sewn.kind !== 'sheet') return;
    const border = k.sheet.topology(sewn.sheet).edges.reduce((sum, e) => sum + (e.faces.length === 1 ? e.length : 0), 0);
    for (const [thickness, both] of [[2, false], [-2, false], [2, true]] as const) {
      const solid = k.sheet.thicken(sewn.sheet, thickness, { both });
      expect(k.isValid(solid)).toBe(true);
      expect(k.solidCount(solid)).toBe(1);
      const mean = (k.area(solid) - border * Math.abs(thickness)) / 2;
      const expected = mean * Math.abs(thickness);
      expect(rel(k.volume(solid), expected)).toBeLessThan(0.005);
      // STEP round-trip preserves exact volume.
      const back = k.importStepBodies(k.exportStep(solid)).bodies[0]!;
      expect(rel(k.volume(back.solid), k.volume(solid))).toBeLessThan(1e-5);
    }
  }));
  it('refuses malformed grids and NURBS data', () => k.scope(() => {
    expect(code(() => k.sheet.grid(rows(() => 0, 3)))).toBe('invalid-input');
    expect(code(() => k.sheet.grid([...rows(() => 0), [[0, 0, 0]]]))).toBe('invalid-input');
    expect(code(() => k.sheet.nurbs({ degrees: [1, 1], knots: [[0, 1, 1], [0, 0, 1, 1]], points: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]] }))).toBe('invalid-input');
    expect(code(() => k.sheet.nurbs({ degrees: [1, 1], knots: [[0, 0, 1, 1], [0, 0, 1, 1]], points: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]], weights: [[1, 1], [1, 0]] }))).toBe('invalid-input');
  }));
});
