// SPDX-License-Identifier: MIT
// Opt-in: upstream's build123d twins against our .kcad.ts on the native kernel and on
// OCCT (experiments/python-twin-oracle). Skipped unless KERNELCAD_CAD_PYTHON (or
// python3) has build123d installed. The three DIN-rail models by default;
// CRISPCAD_TWIN_ORACLE=all runs all 74 (minutes).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { build123dPython } from '../../../src/agent/catalog/build123dCatalogAsset';
import { compare, runOracle, type Parts } from '../../../experiments/python-twin-oracle/oracle';
import { KNOWN_DIFFERENCES } from '../../../experiments/python-twin-oracle/knownDifferences';

const all = process.env.CRISPCAD_TWIN_ORACLE === 'all';
// Own probe: is build123d installed? Importing it (OCP) took over 5 minutes at a load of 300,
// far past the 60 s of build123dAvailable(); a broken install fails the test instead.
const build123d = spawnSync(
  build123dPython(),
  ['-I', '-c', 'import importlib.util, sys; sys.exit(importlib.util.find_spec("build123d") is None)'],
  { stdio: 'ignore', timeout: 60_000 },
).status === 0;
// The three DIN-rail models: one Python process, a few seconds of build on an idle machine.
const SAMPLE = 'standard-components/din-rail';

describe('python twin oracle: comparison', () => {
  const box = (volume: number, area: number, max: number): Parts => ({ p: { volume, area, min: [0, 0, 0], max: [max, max, max] } });

  it('agrees within 1e-6 and flags a real difference', () => {
    expect(compare(box(1000, 600, 10), box(1000 * (1 + 5e-7), 600, 10)).agrees).toBe(true);
    expect(compare(box(1000, 600, 10), box(1001, 600, 10)).agrees).toBe(false);
    expect(compare(box(1000, 600, 10), box(1000, 600, 10.1)).agrees).toBe(false);
  });

  it('reports parts present on one side only', () => {
    const two = { ...box(1, 6, 1), q: box(1, 6, 1).p! };
    const r = compare(two, { ...box(1, 6, 1), r: box(1, 6, 1).p! });
    expect(r.agrees).toBe(false);
    expect(r.missing).toEqual(['-q', '+r']);
  });
});

describe.skipIf(!build123d)('python twin oracle: build123d vs native vs OCCT', () => {
  it('our .kcad.ts agrees with upstream\'s .py part by part', async () => {
    const results = all
      ? await runOracle({ jobs: 3 })
      : await runOracle({ jobs: 1, filter: SAMPLE });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      const at = `${r.key} [${r.tag}]`;
      expect(r.py.ok && r.native.ok && r.occt.ok, `${at}: ${r.py.error ?? r.native.error ?? r.occt.error}`).toBe(true);
      const known = KNOWN_DIFFERENCES[r.key];
      const pair = r.pairs['native-py'];
      if (!known) {
        expect(pair.agrees, `${at} native vs build123d ${JSON.stringify(pair.worst)} ${pair.missing.join(' ')}`).toBe(true);
        continue;
      }
      expect(pair.missing, at).toEqual([]);
      expect(Math.abs(pair.worst.volume), `${at} volume`).toBeLessThanOrEqual(known.bound.volume);
      expect(Math.abs(pair.worst.area), `${at} area`).toBeLessThanOrEqual(known.bound.area);
      expect(pair.worst.box, `${at} box`).toBeLessThanOrEqual(known.bound.box);
    }
  // Importing build123d alone took 5 minutes at a load of 300.
  }, all ? 3_600_000 : 1_800_000);
});
