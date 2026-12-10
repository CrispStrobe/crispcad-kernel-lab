// SPDX-License-Identifier: MIT
// catalog/python-twins.json: the 74 assets upstream rewrote as build123d Python are
// kept in both languages; the index builds and ships the .kcad.ts (catalog/AUTHORING.md).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPythonTwins, sha256File } from '../../../src/agent/catalog/pythonTwins';

const repoRoot = resolve(import.meta.dirname, '../../..');

describe('catalog Python twins', () => {
  const { twins, upstreamCommit } = readPythonTwins(repoRoot);
  const index = JSON.parse(readFileSync(join(repoRoot, 'catalog/index.json'), 'utf8')) as {
    assets: Array<{ id: string; kit: string; source: string }>;
  };

  it('records the upstream commit and every pair', () => {
    expect(upstreamCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(twins).length).toBe(74);
  });

  it('pairs an existing .kcad.ts with an existing .py of the same id and hash', () => {
    for (const [key, twin] of Object.entries(twins)) {
      expect(twin.source).toBe(`catalog/kits/${key}.kcad.ts`);
      expect(twin.twin).toBe(`catalog/kits/${key}.py`);
      expect(existsSync(join(repoRoot, twin.source)), twin.source).toBe(true);
      expect(sha256File(join(repoRoot, twin.twin)), twin.twin).toBe(twin.twinSha256);
    }
  });

  it('keeps the index on the .kcad.ts source of every twin', () => {
    for (const [key, twin] of Object.entries(twins)) {
      const asset = index.assets.find((a) => `${a.kit}/${a.id}` === key);
      expect(asset?.source, key).toBe(twin.source);
    }
    expect(index.assets.some((a) => a.source.endsWith('.py'))).toBe(false);
  });

  it('declares CC0-1.0 in both versions', () => {
    for (const twin of Object.values(twins)) {
      expect(readFileSync(join(repoRoot, twin.twin), 'utf8'), twin.twin).toMatch(/license\s*=\s*["']CC0-1\.0["']/);
      expect(readFileSync(join(repoRoot, twin.source), 'utf8'), twin.source).toMatch(/license:\s*['"]CC0-1\.0['"]/);
    }
  });
});
