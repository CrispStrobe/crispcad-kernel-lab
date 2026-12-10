// SPDX-License-Identifier: MIT
// src/agent/catalog/pythonTwins.ts
//
// Python twins: catalog assets kept in both languages. Upstream kernelCAD rewrote
// 74 assets as build123d Python (catalog/kits/<kit>/<id>.py); the CrispCAD kernel
// lab builds and ships the `.kcad.ts` source (native kernel, no OpenCASCADE) and
// keeps upstream's `.py` next to it as a twin and geometry oracle
// (experiments/python-twin-oracle). `catalog/python-twins.json` lists every pair;
// only a listed `.py` may share an asset id with a `.kcad.ts` source.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PYTHON_TWINS_FILE = join('catalog', 'python-twins.json');

export interface PythonTwin {
  /** The `.kcad.ts` source the index points at (repo-relative). */
  source: string;
  /** Upstream's build123d version of the same asset (repo-relative). */
  twin: string;
  /** SHA-256 of the twin as merged from upstream. */
  twinSha256: string;
}

export interface PythonTwinsFile {
  schemaVersion: 1;
  /** Upstream commit the twins were taken from. */
  upstreamCommit: string;
  /** Keyed by `<kit>/<id>`. */
  twins: Record<string, PythonTwin>;
}

/** The twin mapping of a repository, or an empty one when the file is absent. */
export function readPythonTwins(repoRoot: string): PythonTwinsFile {
  const path = join(repoRoot, PYTHON_TWINS_FILE);
  if (!existsSync(path)) return { schemaVersion: 1, upstreamCommit: '', twins: {} };
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as PythonTwinsFile;
  if (parsed.schemaVersion !== 1 || typeof parsed.twins !== 'object') {
    throw new Error(`${PYTHON_TWINS_FILE}: expected schemaVersion 1 with a twins object`);
  }
  return parsed;
}

/** Repo-relative paths of every registered `.py` twin. */
export function pythonTwinPaths(repoRoot: string): Set<string> {
  return new Set(Object.values(readPythonTwins(repoRoot).twins).map((t) => t.twin));
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
