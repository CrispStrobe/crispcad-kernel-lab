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
