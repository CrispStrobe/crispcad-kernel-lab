// SPDX-License-Identifier: MIT
// Regenerate catalog/python-twins.json: every catalog/kits/<kit>/<id>.py that sits
// next to a <id>.kcad.ts is that asset's Python twin (catalog/AUTHORING.md).
//
//   npx tsx scripts/updatePythonTwins.ts --upstream <commit>   # write
//   npx tsx scripts/updatePythonTwins.ts --check               # exit 1 when stale
import { existsSync, readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PYTHON_TWINS_FILE, readPythonTwins, sha256File, type PythonTwin } from '../src/agent/catalog/pythonTwins';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const at = args.indexOf('--upstream');
const upstreamCommit = at >= 0 ? args[at + 1]! : readPythonTwins(root).upstreamCommit;

const twins: Record<string, PythonTwin> = {};
const kitsDir = join(root, 'catalog', 'kits');
for (const kit of readdirSync(kitsDir).sort()) {
  if (!statSync(join(kitsDir, kit)).isDirectory()) continue;
  for (const name of readdirSync(join(kitsDir, kit)).sort()) {
    if (!name.endsWith('.py')) continue;
    const id = name.slice(0, -3);
    const source = `catalog/kits/${kit}/${id}.kcad.ts`;
    if (!existsSync(join(root, source))) continue;
    const twin = `catalog/kits/${kit}/${name}`;
    twins[`${kit}/${id}`] = { source, twin, twinSha256: sha256File(join(root, twin)) };
  }
}
const text = JSON.stringify({ schemaVersion: 1, upstreamCommit, twins }, null, 2) + '\n';
const path = join(root, PYTHON_TWINS_FILE);
if (args.includes('--check')) {
  if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
    console.error(`${PYTHON_TWINS_FILE} is stale; run npx tsx scripts/updatePythonTwins.ts`);
    process.exit(1);
  }
  console.log(`${PYTHON_TWINS_FILE}: ${Object.keys(twins).length} twins, up to date`);
} else {
  writeFileSync(path, text);
  console.log(`wrote ${PYTHON_TWINS_FILE}: ${Object.keys(twins).length} twins`);
}
