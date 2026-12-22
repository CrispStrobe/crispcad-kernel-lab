// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// `polyhedron` from closed meshes (since 0.1.24): faces with holes, vertices slightly off their
// planes, several shells and voids, and the modelling steps on such solids.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, type ExactSolid, type PolyhedronOptions, type SmlibKernel } from '../dist/index.js';
import { circle, dovetail, enclosed, inward, join, noisy, plate, prism, rect, type Poly } from './mesh-solids.ts';

let k: SmlibKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const build = (p: Poly, options?: PolyhedronOptions) => k.polyhedron(p.points, p.faces, options);
const using = <T>(s: ExactSolid, f: (s: ExactSolid) => T): T => { try { return f(s); } finally { s.dispose(); } };
const faces = (s: ExactSolid) => k.topology(s).faces.length;
const cube = (x: number, y: number, z: number, size: number) => prism(rect(x, y, x + size, y + size), [], z, z + size);
const NOISE = 1e-5, TOLERANCE = { tolerance: 2e-5 };

const cases: [string, Poly, PolyhedronOptions | undefined, number][] = [
  ['plate with two 96-sided holes', plate(), undefined, 1e-9],
  ['the plate in single precision', { ...plate(), points: plate().points.map(p => p.map(Math.fround) as unknown as typeof p) }, TOLERANCE, 1e-6],
  ['the plate off by 1e-5', noisy(plate(), NOISE), TOLERANCE, 1e-6],
  ['tapered dovetail', dovetail(), undefined, 1e-9],
  ['the dovetail off by 1e-5', noisy(dovetail(), NOISE), TOLERANCE, 1e-6],
];
describe.each(cases)('%s', (name, mesh, options, within) => {
  const flat = name.includes('plate'), volume = enclosed(mesh), exact = within === 1e-9;
  const solid = <T>(f: (s: ExactSolid) => T) => using(build(mesh, options), f);

  it('is one valid solid with one face per flat of the mesh', () => solid(s => {
    expect(k.isValid(s)).toBe(true);
    expect(k.solidCount(s)).toBe(1);
    expect(faces(s)).toBe(mesh.faces.length);
    expect(rel(k.volume(s), volume)).toBeLessThanOrEqual(within);
  }));
  it('fillets and chamfers an edge', () => solid(s => {
    // The longest edge that runs along z (dovetail) or x (plate).
    const long = k.topology(s).edges.reduce((m, e) => (e.length > m.length ? e : m));
    const round = using(k.fillet(s, 1, { edgeIndices: [long.index] }), r => { expect(k.isValid(r)).toBe(true); expect(faces(r)).toBe(mesh.faces.length + 1); return k.volume(r); });
    const flatCut = using(k.chamfer(s, 1, { edgeIndices: [long.index] }), r => { expect(k.isValid(r)).toBe(true); expect(faces(r)).toBe(mesh.faces.length + 1); return k.volume(r); });
    if (flat) {
      expect(Math.abs(volume - round - 60 * (1 - Math.PI / 4))).toBeLessThan(1e-2);
      expect(Math.abs(volume - flatCut - 30)).toBeLessThan(1e-2);
    } else { expect(round).toBeLessThan(volume); expect(flatCut).toBeLessThan(volume); }
  }));
  it('joins a box and is cut by a plane', () => solid(s => {
    // Standing on the plate between its holes; sunk into the end of the dovetail.
    using(k.translate(k.box([10, 10, 10]), flat ? [0, 0, 9] : [0, 3.2, 44]), b => using(k.union(s, b), u => {
      expect(k.isValid(u)).toBe(true);
      expect(k.solidCount(u)).toBe(1);
      if (flat) expect(Math.abs(k.volume(u) - volume - 900)).toBeLessThan(1e-2); else expect(k.volume(u)).toBeGreaterThan(volume + 900);
    }));
    const [a, b] = k.splitByPlane(s, [1, 0, 0], 1.3);
    using(a, () => using(b, () => {
      expect(k.isValid(a) && k.isValid(b)).toBe(true);
      expect(rel(k.volume(a) + k.volume(b), volume)).toBeLessThanOrEqual(within);
    }));
  }));
  it('joins a box flush with one of its faces', () => solid(s => using(k.translate(k.box([10, 10, 10]), flat ? [0, 0, 10] : [0, 3.2, 45]), b => using(k.union(s, b), u => {
    expect(k.isValid(u)).toBe(true);
    expect(k.solidCount(u)).toBe(1);
    expect(Math.abs(k.volume(u) - volume - 1000)).toBeLessThan(exact ? 1e-6 : 1e-2);
  }))));
  it('comes back from STEP', () => solid(s => using(k.importStep(k.exportStep(s)), r => {
    expect(k.isValid(r)).toBe(true);
    expect(faces(r)).toBe(mesh.faces.length);
    expect(rel(k.volume(r), volume)).toBeLessThanOrEqual(within);
  })));
});

// SMLib's offset takes much longer the more facets there are (2 x 96 sides: about 25 s of computing, as
// for the same plate made with Booleans; 2 x 24: 3 s), so the kernel's 20 s limit is lifted here.
describe('shell', () => {
  it.each([
    ['plate, 2 x 96 sides', plate(), undefined, 96],
    ['plate, 2 x 24 sides, off by 1e-5', noisy(plate(24), NOISE), TOLERANCE, 24],
    ['dovetail', dovetail(), undefined, 0],
    ['dovetail off by 1e-5', noisy(dovetail(), NOISE), TOLERANCE, 0],
  ] as [string, Poly, PolyhedronOptions | undefined, number][])('%s, open at the top', (_, mesh, options, n) => using(build(mesh, options), s => {
    const top = k.topology(s).faces.filter(f => f.normal && f.normal[2] > 0.999999).map(f => f.index), guard = k.guardSeconds();
    expect(top).toHaveLength(1);
    k.setGuardSeconds(0);
    try {
      using(k.shell(s, 1, { faceIndices: top }), r => {
        expect(k.isValid(r)).toBe(true);
        expect(k.solidCount(r)).toBe(1);
        expect(k.volume(r)).toBeLessThan(enclosed(mesh));
        // Floor and walls 1 mm; around the holes the wall's corners are rounded.
        if (n) {
          const area = (n / 2) * 25 * Math.sin((2 * Math.PI) / n) + n * 10 * Math.sin(Math.PI / n) + Math.PI;
          expect(rel(k.volume(r), enclosed(mesh) - 4 * (58 * 28 - 2 * area))).toBeLessThan(options ? 1e-5 : 1e-9);
        }
      });
    } finally { k.setGuardSeconds(guard); }
  }), 600_000);
});

describe('several shells', () => {
  const holed = (x: number) => prism(rect(x, 0, x + 10, 10), [rect(x + 3, 3, x + 7, 7)], 0, 5);
  const count = (p: Poly, solids: number, options?: PolyhedronOptions) => using(build(p, options), s => {
    expect(k.isValid(s)).toBe(true);
    expect(k.solidCount(s)).toBe(solids);
    expect(rel(k.volume(s), enclosed(p))).toBeLessThanOrEqual(options ? 1e-6 : 1e-9);
    const parts = k.components(s);
    try { return parts.map(c => k.volume(c)).sort((a, b) => a - b); } finally { parts.forEach(c => c.dispose()); }
  });
  it('separate ones are the components of one body', () => {
    const v = count(join(holed(0), holed(20), cube(40, 0, 0, 5)), 3);
    [125, 420, 420].forEach((x, i) => expect(v[i]).toBeCloseTo(x, 9));
  });
  it('one that faces into another is a void', () => {
    expect(count(join(cube(0, 0, 0, 10), inward(cube(3, 3, 3, 3))), 1)[0]).toBeCloseTo(973, 9);
    expect(count(join(cube(0, 0, 0, 10), inward(cube(1, 1, 1, 3)), inward(cube(6, 6, 6, 3)), cube(20, 0, 0, 4)), 2)[1]).toBeCloseTo(946, 9);
  });
  it('a body inside a void stays apart from the one around it', () => {
    const v = count(join(cube(0, 0, 0, 20), inward(cube(4, 4, 4, 12)), cube(7, 7, 7, 6), inward(cube(9, 9, 9, 2))), 2);
    [208, 6272].forEach((x, i) => expect(v[i]).toBeCloseTo(x, 8));
  });
  it('with vertices off their planes', () => {
    count(noisy(join(holed(0), cube(20, 0, 0, 10), inward(cube(23, 3, 3, 3))), NOISE), 2, TOLERANCE);
  });
  it('comes back from STEP with its void', () => {
    using(build(join(cube(0, 0, 0, 10), inward(cube(3, 3, 3, 3)))), s => using(k.importStep(k.exportStep(s)), r => expect(k.volume(r)).toBeCloseTo(973, 6)));
  });
});

describe('faces off their plane', () => {
  // A plate whose top has one corner 0.01 too high.
  const bent = (): Poly => { const p = plate(12); return { faces: p.faces, points: p.points.map((q, i) => (i === 6 ? [q[0], q[1], q[2] + 0.01] : q)) as Poly['points'] }; };
  it('by more than the tolerance are split into triangles, holes included', () => {
    const p = bent();
    for (const options of [undefined, TOLERANCE]) using(build(p, options), s => {
      expect(k.isValid(s)).toBe(true);
      expect(faces(s)).toBeGreaterThan(p.faces.length);
      expect(rel(k.volume(s), enclosed(p))).toBeLessThan(1e-3);
    });
  });
  it('without a tolerance the vertices stay where they are', () => {
    const p = noisy(plate(12), NOISE);
    using(build(p), s => { expect(k.isValid(s)).toBe(true); expect(faces(s)).toBeGreaterThan(p.faces.length); });
  });
});

describe('refusals', () => {
  const refuses = (p: Poly, message: RegExp, options?: PolyhedronOptions) => expect(() => build(p, options)).toThrow(message);
  it('names what is wrong', () => {
    const p = plate(12), [bottom] = p.faces as { outer: number[]; holes: number[][] }[];
    refuses({ ...p, faces: p.faces.slice(0, -1) }, /do not close/);
    refuses({ ...p, faces: [{ outer: bottom!.outer, holes: bottom!.holes.map(h => [...h].reverse()) }, ...p.faces.slice(1)] }, /do not close|clockwise/);
    refuses({ ...p, faces: [{ outer: bottom!.outer, holes: [[0, 1]] }, ...p.faces.slice(1)] }, /at least three existing points/);
    refuses(join(cube(0, 0, 0, 10), cube(3, 3, 3, 3)), /points outwards too/);
    refuses(join(cube(0, 0, 0, 10), inward(cube(20, 3, 3, 3))), /does not lie inside a body/);
    refuses(join(cube(0, 0, 0, 10), cube(5, 5, 5, 10)), /run through each other/);
    refuses(p, /tolerance/i, { tolerance: 0 });
    refuses(prism(rect(0, 0, 20, 20), [circle(8, 10, 4, 24), circle(12, 10, 4, 24)], 0, 5), /holes|each other|loops cross/i);
  });
});
