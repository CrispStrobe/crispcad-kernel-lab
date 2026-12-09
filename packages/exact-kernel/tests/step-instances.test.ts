// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Repeated parts in STEP files (since 0.1.12): importStepBodies marks each placed copy of an
// earlier body (instanceOf, placement), confirmed on the geometry; exportStep writes bodies with
// placements as an assembly with one product per solid and one placed occurrence per body, which
// reads back with the same structure.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type ExactKernel, type StepPlacement, type Vec3 } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const asset = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const label = (o: { product: string | null; instance: string | null }) => o.instance ? `${o.instance}<${o.product}>` : String(o.product);
const close = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);
const identity: StepPlacement['rotation'] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const turnZ = (deg: number): StepPlacement['rotation'] => {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
};
const centre = (b: { min: number[]; max: number[] }): Vec3 => [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2) as unknown as Vec3;

describe('STEP repeated parts', () => {
  it('marks the further occurrences of a repeated part as placed copies of the first', () => k.scope(() => {
    // Three standoffs (one product) at x = 20, 80, 140 and four screws at 20, 80, 140, 200.
    const read = k.importStepBodies(asset('docs/demos/step-instance-roundtrip/panel-roundtrip.step'));
    expect(read.bodies.map(b => b.instanceOf)).toEqual([null, null, 1, 1, null, null, 5, 5, 5]);
    const shift = (i: number) => read.bodies[i].placement!.translation[0];
    for (const i of [2, 3, 6, 7, 8]) expect(close(read.bodies[i].placement!.rotation.flat(), identity.flat())).toBe(true);
    expect([2, 3, 6, 7, 8].map(shift)).toEqual([expect.closeTo(60, 6), expect.closeTo(120, 6), expect.closeTo(60, 6), expect.closeTo(120, 6), expect.closeTo(180, 6)]);
    expect([0, 1, 4, 5].map(i => read.bodies[i].placement)).toEqual([null, null, null, null]);
    expect(read.notes).toEqual([]);
  }));

  it('writes placed bodies as an assembly that reads back with the same parts, placements and names', () => k.scope(() => {
    const bolt = k.translate(k.cylinder(2, 10), [3, 4, 0]), plate = k.box([40, 30, 2]);
    const placements: StepPlacement[] = [
      { rotation: identity, translation: [0, 0, 0] },
      { rotation: turnZ(90), translation: [10, 0, 2] },
      { rotation: turnZ(-30), translation: [-12.5, 7, 2] },
    ];
    const text = k.exportStep([
      { solid: plate, name: 'plate' },
      ...placements.map((placement, i) => ({ solid: bolt, name: `bolt_${i}`, placement, color: [0.8, 0.2, 0.1] as const })),
    ], { product: 'kit' });
    // One product for the kit, one per distinct solid; one occurrence per body.
    expect([...text.matchAll(/=PRODUCT\('((?:[^']|'')*)'/g)].map(m => m[1])).toEqual(['kit', 'plate', 'bolt_0']);
    expect([...text.matchAll(/=NEXT_ASSEMBLY_USAGE_OCCURRENCE\('[^']*','((?:[^']|'')*)'/g)].map(m => m[1])).toEqual(['plate', 'bolt_0', 'bolt_1', 'bolt_2']);
    expect(text.match(/=MANIFOLD_SOLID_BREP\(/g)).toHaveLength(2);
    const read = k.importStepBodies(text);
    expect(read.structure).toBe('assembly');
    expect(read.bodies.map(b => b.occurrence!.map(label))).toEqual([['kit', 'plate<plate>'], ['kit', 'bolt_0<bolt_0>'], ['kit', 'bolt_1<bolt_0>'], ['kit', 'bolt_2<bolt_0>']]);
    expect(read.bodies.map(b => b.instanceOf)).toEqual([null, null, 1, 1]);
    // Each bolt sits where its placement puts the solid: the middle of the bolt (centred cylinder at x 3, y 4) turned and moved.
    placements.forEach((p, i) => {
      const at = centre(k.bbox(read.bodies[i + 1].solid)), r = p.rotation, axis: Vec3 = [3, 4, 0];
      const want = [0, 1, 2].map(row => r[row][0] * axis[0] + r[row][1] * axis[1] + r[row][2] * axis[2] + p.translation[row]);
      expect(close(at, want, 1e-6)).toBe(true);
    });
    // The relative placements read back: bolt_1 is bolt_0 turned by 90° about z...
    const r1 = read.bodies[2].placement!;
    expect(close(r1.rotation.flat(), turnZ(90).flat())).toBe(true);
    expect(close(r1.translation, [10, 0, 2])).toBe(true);
    expect(read.bodies[1].color).toEqual([expect.closeTo(0.8, 6), expect.closeTo(0.2, 6), expect.closeTo(0.1, 6)]);
    expect(read.notes).toEqual([]);
    // ...and the file round-trips again unchanged in structure.
    const again = k.importStepBodies(k.exportStep(read.bodies.map(b => ({ solid: b.instanceOf === null ? b.solid : read.bodies[b.instanceOf].solid, name: b.occurrence!.at(-1)!.instance!, ...(b.placement ? { placement: b.placement } : { placement: { rotation: identity, translation: [0, 0, 0] as Vec3 } }) })), { product: 'kit' }));
    expect(again.bodies.map(b => [b.instanceOf, b.occurrence!.map(label)])).toEqual(read.bodies.map(b => [b.instanceOf, b.occurrence!.map(label)]));
  }));

  it('never takes a mirrored or different body for a copy, and refuses improper placements', () => k.scope(() => {
    const part = k.translate(k.box([4, 2, 1]), [5, 1, 0]);
    // A mirrored solid of the same shape is written as its own part and stays its own body.
    const text = k.exportStep([{ solid: part, name: 'a', placement: { rotation: identity, translation: [0, 0, 0] } }, { solid: k.mirror(part, [1, 0, 0]), name: 'b', placement: { rotation: identity, translation: [0, 0, 0] } }]);
    expect(k.importStepBodies(text).bodies.map(b => b.instanceOf)).toEqual([null, null]);
    const bad = (placement: unknown) => {
      let error: unknown;
      try { k.exportStep([{ solid: part, placement: placement as StepPlacement }]); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(ExactKernelError);
      expect((error as Error).message).toMatch(/placement of STEP body 1/);
    };
    bad({ rotation: [[-1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] });
    bad({ rotation: [[2, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] });
    bad({ rotation: identity, translation: [0, Number.NaN, 0] });
    bad({ rotation: identity });
  }));
});
