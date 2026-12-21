// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Strict .brep import (importBrepBodies, since 0.1.16) on the built bundle: a file written by
// OpenCASCADE 7 through kernelCAD's backend (docs/demos/native-brep-export-20261129, measured there
// on read-back), hand-written ASCII files in the "CASCADE Topology V1" text form (written here from
// the format's public description: sections of locations, curves and surfaces, then the shapes,
// each sub-shape referenced by its number counted from the end of the list), and refusal of
// everything it cannot read whole.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type ExactKernel } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); });
const asset = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const rejects = (fn: () => unknown, code: ExactKernelError['code'], pattern: RegExp) => {
  let error: unknown;
  try { fn(); } catch (e) { error = e; }
  expect(error, 'expected an ExactKernelError').toBeInstanceOf(ExactKernelError);
  expect((error as ExactKernelError).code).toBe(code);
  expect((error as Error).message).toMatch(pattern);
};

type V3 = [number, number, number];
/**
 * A box from [0, 0, 0] to `size` as a V1 .brep. `root`: the solid; its shell alone (closed); the
 * shell without its top face (open); a compound of the solid and a copy of it moved by 50 mm in x
 * (a second placement through the Locations section).
 */
function boxBrep(size: V3, root: 'solid' | 'shell' | 'open-shell' | 'compound'): string {
  const V: V3[] = [];
  for (const z of [0, size[2]]) for (const y of [0, size[1]]) for (const x of [0, size[0]]) V.push([x, y, z]);
  const E: [number, number][] = [];
  for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) if ([0, 1, 2].filter(i => V[a][i] !== V[b][i]).length === 1) E.push([a, b]);
  const len = (a: V3, b: V3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const curves = E.map(([a, b]) => `1 ${V[a].join(' ')} ${[0, 1, 2].map(i => (V[b][i] - V[a][i]) / len(V[a], V[b])).join(' ')}`);
  const faces: { surface: string; loop: { edge: number; forward: boolean }[] }[] = [];
  for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
    const n: V3 = [0, 0, 0], o: V3 = [0, 0, 0], u: V3 = [0, 0, 0];
    n[axis] = side ? 1 : -1; o[axis] = side ? size[axis] : 0; u[(axis + 1) % 3] = 1;
    const v: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const corners = V.map((_, i) => i).filter(i => V[i][axis] === o[axis]);
    const c = [0, 1, 2].map(i => corners.reduce((t, j) => t + V[j][i], 0) / 4);
    const mid = (e: number) => [0, 1, 2].map(i => (V[E[e][0]][i] + V[E[e][1]][i]) / 2 - c[i]);
    const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    const edges = E.map((_, i) => i).filter(i => corners.includes(E[i][0]) && corners.includes(E[i][1]));
    edges.sort((a, b) => Math.atan2(dot(mid(a), v), dot(mid(a), u)) - Math.atan2(dot(mid(b), v), dot(mid(b), u)));
    // An edge runs from its first vertex to its second; it is used forward where that turns counter-clockwise about n.
    const loop = edges.map(edge => {
      const d = [0, 1, 2].map(i => V[E[edge][1]][i] - V[E[edge][0]][i]), m = mid(edge);
      return { edge, forward: dot([m[1] * d[2] - m[2] * d[1], m[2] * d[0] - m[0] * d[2], m[0] * d[1] - m[1] * d[0]], n) > 0 };
    });
    faces.push({ surface: `1 ${o.join(' ')} ${n.join(' ')} ${u.join(' ')} ${v.join(' ')}`, loop });
  }
  const kept = root === 'open-shell' ? faces.slice(0, 5) : faces;
  // Records in writing order; a reference is the record's position, turned into its number at the end.
  const records: { head: string; body: string; refs: { at: number; sign: string; location: number }[] }[] = [];
  const add = (head: string, body: string, refs: { at: number; sign: string; location?: number }[] = []) => {
    records.push({ head, body, refs: refs.map(r => ({ location: 0, ...r })) });
    return records.length - 1;
  };
  const vertices = V.map(p => add('Ve', `1e-07\n${p.join(' ')}\n0 0\n\n0101101`));
  const edgeIds = E.map(([a, b], i) => add('Ed', ` 1e-07 1 1 0\n1  ${i + 1} 0 0 ${len(V[a], V[b])}\n0\n\n0101000`, [{ at: vertices[a], sign: '+' }, { at: vertices[b], sign: '-' }]));
  const wires = kept.map(f => add('Wi', '\n0101100', f.loop.map(({ edge, forward }) => ({ at: edgeIds[edge], sign: forward ? '+' : '-' }))));
  const faceIds = kept.map((_, j) => add('Fa', `0  1e-07 ${j + 1} 0\n\n0111000`, [{ at: wires[j], sign: '+' }]));
  let top = add('Sh', `\n${root === 'open-shell' ? '0101000' : '0101100'}`, faceIds.map(at => ({ at, sign: '+' })));
  if (root === 'solid' || root === 'compound') top = add('So', '\n1100000', [{ at: top, sign: '+' }]);
  if (root === 'compound') top = add('Co', '\n1100000', [{ at: top, sign: '+' }, { at: top, sign: '+', location: 1 }]);
  const total = records.length, number = (at: number) => total - at;
  const locations = root === 'compound' ? 'Locations 1\n1\n 1 0 0 50 \n 0 1 0 0 \n 0 0 1 0 \n' : 'Locations 0\n';
  return 'DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\n' + locations
    + `Curve2ds 0\nCurves ${curves.length}\n${curves.join('\n')}\nPolygon3D 0\nPolygonOnTriangulations 0\n`
    + `Surfaces ${kept.length}\n${kept.map(f => f.surface).join('\n')}\nTriangulations 0\n\nTShapes ${total}\n`
    + records.map(r => `${r.head}\n${r.body}\n${r.refs.map(ref => `${ref.sign}${number(ref.at)} ${ref.location}`).join(' ')}${r.refs.length ? ' ' : ''}*\n`).join('')
    + `\n+${number(top)} 0 \n`;
}
/** Only an edge between two vertices: no faces. */
const EDGE_ONLY = 'DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nCurve2ds 0\nCurves 1\n1 0 0 0 1 0 0\nPolygon3D 0\nPolygonOnTriangulations 0\nSurfaces 0\nTriangulations 0\n\nTShapes 3\nVe\n1e-07\n0 0 0\n0 0\n\n0101101\n*\nVe\n1e-07\n10 0 0\n0 0\n\n0101101\n*\nEd\n 1e-07 1 1 0\n1  1 0 0 10\n0\n\n0101000\n+3 0 -2 0 *\n\n+1 0 \n';

const close = (a: readonly number[], b: readonly number[], tolerance = 1e-6) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(tolerance));

describe('importBrepBodies: files', () => {
  it('reads a plate with two holes written by OpenCASCADE 7 (V3, located faces), as measured there', () => k.scope(() => {
    const read = k.importBrepBodies(asset('docs/demos/native-brep-export-20261129/motor-mount-plate.brep'));
    expect(read.bodies).toHaveLength(1);
    expect(read.sheets).toBe(0);
    const solid = read.bodies[0].solid;
    // docs/demos/native-brep-export-20261129/evidence.json, measured by OpenCASCADE on read-back.
    expect(Math.abs(k.volume(solid) - 15854.732756) / 15854.732756).toBeLessThan(1e-8);
    expect(Math.abs(k.area(solid) - 5574.585829) / 5574.585829).toBeLessThan(1e-8);
    const box = k.bbox(solid);
    close(box.min, [0, 0, 0]); close(box.max, [50, 40, 8]);
    expect(k.isValid(solid)).toBe(true);
    expect(k.topology(solid).faces).toHaveLength(8);
  }));

  it('reads a hand-written V1 box, as text and as bytes', () => k.scope(() => {
    const text = boxBrep([10, 20, 30], 'solid');
    for (const data of [text, new TextEncoder().encode(text)]) {
      const read = k.importBrepBodies(data);
      expect(read.bodies).toHaveLength(1);
      expect(read.sheets).toBe(0);
      const solid = read.bodies[0].solid;
      expect(k.volume(solid)).toBeCloseTo(6000, 9);
      expect(k.area(solid)).toBeCloseTo(2 * (200 + 300 + 600), 9);
      const box = k.bbox(solid);
      close(box.min, [0, 0, 0]); close(box.max, [10, 20, 30]);
    }
  }));

  it('reads each solid of a compound in file order, placed by the Locations section', () => k.scope(() => {
    const read = k.importBrepBodies(boxBrep([10, 20, 30], 'compound'));
    expect(read.bodies).toHaveLength(2);
    const [a, b] = read.bodies.map(body => k.bbox(body.solid));
    close(a.min, [0, 0, 0]); close(a.max, [10, 20, 30]);
    close(b.min, [50, 0, 0]); close(b.max, [60, 20, 30]);
    for (const body of read.bodies) expect(k.volume(body.solid)).toBeCloseTo(6000, 9);
  }));

  it('reads a closed shell as a solid and counts an open one as a sheet', () => k.scope(() => {
    const closed = k.importBrepBodies(boxBrep([10, 20, 30], 'shell'));
    expect(closed.bodies).toHaveLength(1);
    expect(k.volume(closed.bodies[0].solid)).toBeCloseTo(6000, 9);
    const open = k.importBrepBodies(boxBrep([10, 20, 30], 'open-shell'));
    expect(open.bodies).toEqual([]);
    expect(open.sheets).toBe(1);
  }));
});

describe('importBrepBodies: refusals', () => {
  it('refuses what is not a .brep file', () => {
    rejects(() => k.importBrepBodies(''), 'invalid-input', /empty/);
    rejects(() => k.importBrepBodies(new Uint8Array()), 'invalid-input', /empty/);
    rejects(() => k.importBrepBodies('ISO-10303-21;\nHEADER;\nENDSEC;'), 'invalid-input', /not a \.brep file/);
    rejects(() => k.importBrepBodies(new Uint8Array([1, 2, 3, 4])), 'invalid-input', /not a \.brep file/);
    rejects(() => k.importBrepBodies(42 as unknown as string), 'invalid-input', /text or bytes/);
  });

  it('refuses a file cut short', () => {
    const text = boxBrep([10, 20, 30], 'solid');
    rejects(() => k.importBrepBodies(text.slice(0, Math.floor(text.length / 2))), 'invalid-input', /malformed/);
  });

  it('refuses a file without faces', () => {
    rejects(() => k.importBrepBodies(EDGE_ONLY), 'unsupported', /holds no faces \(only wires, edges or points\)/);
  });

  it('refuses more solids than maxBodies, and a bad maxBodies', () => {
    rejects(() => k.importBrepBodies(boxBrep([10, 20, 30], 'compound'), { maxBodies: 1 }), 'unsupported', /holds 2 solids; at most 1/);
    rejects(() => k.importBrepBodies(boxBrep([10, 20, 30], 'solid'), { maxBodies: 0 }), 'invalid-input', /maxBodies/);
  });

  it('leaves no kernel objects behind after a refusal and keeps working', () => {
    const before = k.memory().handles;
    rejects(() => k.importBrepBodies(boxBrep([10, 20, 30], 'compound'), { maxBodies: 1 }), 'unsupported', /at most 1/);
    rejects(() => k.importBrepBodies(EDGE_ONLY), 'unsupported', /no faces/);
    k.scope(() => { k.importBrepBodies(boxBrep([10, 20, 30], 'open-shell')); });
    expect(k.memory().handles).toBe(before);
    k.scope(() => expect(k.volume(k.importBrepBodies(boxBrep([1, 2, 3], 'solid')).bodies[0].solid)).toBeCloseTo(6, 9));
  });
});

/** Shapes saved by FreeCAD 0.21.2, 1.0.2 and 26.3 (tests/fixtures/freecad-brep/README.md), with
 * FreeCAD's own volume and area and the box FreeCAD reports (which FreeCAD takes from a mesh of
 * curved faces, so it is up to about 0.01 mm short there). */
const FREECAD: [file: string, volume: number, area: number, min: V3, max: V3][] = [
  ['v1.0.2-green-pin-cylinder.brp', 339.29200658769764, 282.7433388230814, [27, -3, 0], [33, 3, 12]],
  ['v1.0.2-loose-washer-body.brp', 127.23450247038667, 254.46900494077335, [-44.24264068711929, -5.989848949627611, -4.242640687119286], [-34.69669914110089, 5.989848949627609, 5.303300858899104]],
  ['v1.0.2-plate-with-hole-cut.brp', 3497.345175425632, 1750.79644737231, [0, 30, 0], [20, 50, 10]],
  ['v26.3-turned-knob-revolution.brp', 16150.796447372308, 5026.194671058464, [-20, -20, -5], [20, 20, 9]],
  ['v26.3-m3-hole.brp', 15766.969323241254, 5310.1158719587465, [-20, -20, -5], [20, 20, 9]],
  ['v0.21.2-pocket-pattern.brp', 15811.504440784609, 5252.38934211693, [-20, -20, -5], [20, 20, 9]],
];
const fixture = (name: string) => readFileSync(new URL(`fixtures/freecad-brep/${name}`, import.meta.url));

describe('importBrepBodies: shapes saved by FreeCAD', () => {
  for (const [file, volume, area, min, max] of FREECAD) {
    it(`reads ${file} as FreeCAD measured it`, () => k.scope(() => {
      for (const data of [fixture(file).toString('latin1'), new Uint8Array(fixture(file))]) {
        const read = k.importBrepBodies(data);
        expect(read.bodies).toHaveLength(1);
        expect(read.sheets).toBe(0);
        const solid = read.bodies[0].solid;
        expect(k.isValid(solid)).toBe(true);
        expect(Math.abs(k.volume(solid) - volume) / volume).toBeLessThan(1e-9);
        expect(Math.abs(k.area(solid) - area) / area).toBeLessThan(1e-9);
        const box = k.bbox(solid);
        close(box.min, min, 0.02); close(box.max, max, 0.02);
      }
    }));
  }

  it('places a cylinder whose top circle is its bottom circle used 12 mm higher', () => k.scope(() => {
    const solid = k.importBrepBodies(fixture('v1.0.2-green-pin-cylinder.brp').toString('latin1')).bodies[0].solid;
    const box = k.bbox(solid);
    close(box.min, [27, -3, 0], 1e-9); close(box.max, [33, 3, 12], 1e-9);
    expect(k.volume(solid)).toBeCloseTo(Math.PI * 9 * 12, 9);
    expect(k.topology(solid).faces).toHaveLength(3);
  }));
});

/** Shapes from the FreeCAD parts library (CC-BY-3.0; tests/fixtures/freecad-library/README.md), with FreeCAD 1.0.2's
 * own volume and area (curved faces: FreeCAD integrates them to about 1e-6) and box. */
const LIBRARY: [file: string, volume: number, area: number, min: V3, max: V3, healed: boolean][] = [
  ['feeder_pulley_9mm-PartShape4.brp', 28.274333882308138, 51.83627878423158, [-1.5, -1.5, -4], [1.5, 1.5, 0], false],
  ['DIN471_CLASS_A_M32RetainingRings-PartShape1.brp', 259.337649300618, 526.8066758208886, [-18.407914, 0, 0], [19.934038227188637, 17.7831, 1.5], false],
  ['door-cam-PartShape2.brp', 54392.74980609028, 9203.2956786913, [-13.5, -13.5, 0], [13.5, 13.5, 95], false],
  ['ISO4762_Hex_Socket_Head_Cap_Screw_M4x6-PartShape1.brp', 223.91416583312702, 244.22647621044806, [-3.5, -6, -3.5], [3.5, 4, 3.5], true],
];
const library = (name: string) => readFileSync(new URL(`fixtures/freecad-library/${name}`, import.meta.url));

describe('importBrepBodies: shapes from the FreeCAD parts library', () => {
  for (const [file, volume, area, min, max, healed] of LIBRARY) {
    it(`reads ${file} as FreeCAD measures it${healed ? ', with the healer' : ''}`, () => k.scope(() => {
      const read = k.importBrepBodies(library(file).toString('latin1'));
      expect(read.bodies).toHaveLength(1);
      expect(read.sheets).toBe(0);
      const solid = read.bodies[0].solid;
      expect(k.isValid(solid)).toBe(true);
      expect(Math.abs(k.volume(solid) - volume) / volume).toBeLessThan(1e-5);
      expect(Math.abs(k.area(solid) - area) / area).toBeLessThan(1e-5);
      const box = k.bbox(solid);
      close(box.min, min, 0.02); close(box.max, max, 0.02);
      expect(read.notes.some(note => /^Read with the kernel's healer/.test(note))).toBe(healed);
    }));
  }

  it('keeps eight shells as sheets where the healer would join them into one solid', () => k.scope(() => {
    // FreeCAD: eight solids (a body of 342.171 mm³ and seven pins of 1.359 mm³). smlibwasm's reader gives eight shells;
    // its healer gives one solid of 342.171 and nothing else, which would lose the pins.
    const read = k.importBrepBodies(library('1x7-female-pin-header-PartShape24.brp').toString('latin1'));
    expect(read.bodies).toEqual([]);
    expect(read.sheets).toBe(8);
  }));

  it('reads a compound of solids sharing a face without cross-component radial errors or unordered_map::at', () => k.scope(() => {
    const data = readFileSync(new URL('fixtures/shared-face-cells.brep', import.meta.url), 'latin1');
    const read = k.importBrepBodies(data);
    expect(read.bodies).toHaveLength(2);
    for (const { solid } of read.bodies) {
      expect(k.isValid(solid)).toBe(true);
      expect(k.volume(solid)).toBeCloseTo(1000, 6);
    }
  }));

});
