// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
import { beforeAll, describe, expect, it } from 'vitest';
import { createSmlibKernel, ExactKernelError, type ExactKernel } from '../dist/index.js';

let k: ExactKernel;
beforeAll(async () => { k = await createSmlibKernel(); }, 60_000);

describe('removeFillets and removeFaces (0.1.18)', () => {
  it('removes 3-corner fillets on a box back to the sharp box', () => {
    k.scope(() => {
      const box = k.box([40, 30, 20]);
      const filleted = k.fillet(box, 3, 'all');
      expect(k.volume(filleted)).toBeLessThan(k.volume(box) - 100);
      const sharp = k.removeFillets(filleted);
      expect(k.isValid(sharp)).toBe(true);
      expect(Math.abs(k.volume(sharp) - k.volume(box))).toBeLessThan(1e-4);
    });
  });

  it('removes a curved-edge (torus) fillet on a cylinder rim', () => {
    k.scope(() => {
      const cyl = k.cylinder(15, 20);
      const filleted = k.fillet(cyl, 2, 'all');
      expect(k.volume(filleted)).toBeLessThan(k.volume(cyl) - 50);
      const sharp = k.removeFillets(filleted);
      expect(k.isValid(sharp)).toBe(true);
      expect(Math.abs(k.volume(sharp) - k.volume(cyl))).toBeLessThan(1e-3);
    });
  });

  it('removes selected pocket faces back to the solid box', () => {
    k.scope(() => {
      const box = k.box([40, 30, 10]);
      const pocket = k.translate(k.box([12, 8, 4]), [0, 0, 5]);
      const cut = k.subtract(box, pocket);
      const tp = k.topology(cut);
      // Pocket faces lie strictly inside the outer box [-20..20, -15..15, -5..5].
      const pocketFaces = tp.faces
        .filter(f => Math.abs(f.point[0]) < 19.9 && Math.abs(f.point[1]) < 14.9 && f.point[2] > -4.9 && f.point[2] < 4.9)
        .map(f => f.index);
      expect(pocketFaces.length).toBe(5);
      const healed = k.removeFaces(cut, { faceIndices: pocketFaces });
      expect(k.isValid(healed)).toBe(true);
      expect(Math.abs(k.volume(healed) - k.volume(box))).toBeLessThan(1e-4);
    });
  });

  it('refuses invalid options and empty face selections', () => {
    k.scope(() => {
      const box = k.box([10, 10, 10]);
      expect(() => k.removeFaces(box, { faceIndices: [] })).toThrow(ExactKernelError);
      expect(() => k.removeFillets(box, { faceIndices: [] })).toThrow(ExactKernelError);
      expect(() => k.removeFillets(box, undefined, { partial: 'yes' as unknown as boolean })).toThrow(ExactKernelError);
    });
  });
});

describe('offsetFaces / push-pull (0.1.22)', () => {
  it('pushes and pulls a planar face along its normal', () => {
    k.scope(() => {
      const box = k.box([40, 30, 20]);
      const pushed = k.offsetFaces(box, { faceNormal: [0, 0, 1] }, 5);
      expect(k.isValid(pushed)).toBe(true);
      expect(Math.abs(k.volume(pushed) - 40 * 30 * 25)).toBeLessThan(1e-4);

      const pulled = k.offsetFaces(box, { faceNormal: [0, 0, 1] }, -4);
      expect(k.isValid(pulled)).toBe(true);
      expect(Math.abs(k.volume(pulled) - 40 * 30 * 16)).toBeLessThan(1e-4);
    });
  });

  it('offsets a cylindrical hole face to resize a hole directly', () => {
    k.scope(() => {
      const box = k.box([40, 30, 10]);
      const hole = k.cylinder(4, 20);
      const cut = k.subtract(box, hole);
      const tp = k.topology(cut);
      const cylFace = tp.faces.find(f => f.surface === 'cylinder');
      expect(cylFace).toBeDefined();
      // For a cylindrical hole, the face normal points into the hole (inward), so negative offset enlarges the hole from r=4 to r=6.
      const resized = k.offsetFaces(cut, { faceIndices: [cylFace!.index] }, -2);
      expect(k.isValid(resized)).toBe(true);
      const expectedVol = 40 * 30 * 10 - Math.PI * 6 * 6 * 10;
      expect(Math.abs(k.volume(resized) - expectedVol)).toBeLessThan(1e-2);
    });
  });

  it('refuses zero offset distance and empty face selections', () => {
    k.scope(() => {
      const box = k.box([10, 10, 10]);
      expect(() => k.offsetFaces(box, { faceNormal: [0, 0, 1] }, 0)).toThrow(ExactKernelError);
      expect(() => k.offsetFaces(box, { faceNormal: [0, 0, 1] }, Number.NaN)).toThrow(ExactKernelError);
      expect(() => k.offsetFaces(box, { faceIndices: [] }, 2)).toThrow(ExactKernelError);
    });
  });
});
