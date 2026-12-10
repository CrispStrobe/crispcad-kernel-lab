// SPDX-License-Identifier: MIT
// Python-twin oracle: build each catalog asset that has a build123d twin three ways
// and compare them part by part (README.md next to this file).
//
//   KERNELCAD_CAD_PYTHON=~/.cache/build123d-venv/bin/python \
//   node --import tsx experiments/python-twin-oracle/oracle.ts [--jobs 3] [--filter s]
//     [--defaults-only] [--log run.jsonl] [--json results.json]
//
//   py      upstream's .py on build123d (OpenCASCADE through OCP)
//   native  our .kcad.ts on smlib-native (no OpenCASCADE)
//   occt    our .kcad.ts on occt
//
// Variants: the default parameters, then every other value of every choice param (one
// override at a time; colour params do not change geometry). Overrides go to the .py
// through the evaluator's Prelude and to the .kcad.ts by rewriting the param() default
// (sourceWithParamValues, as the catalog's preset downloads do).
//
// Per part (matched by emit_part / assembly part name, world frame, mm): volume, area and
// box. A part agrees when |dV|/V and |dA|/A are within REL and every box coordinate is
// within BOX_REL * diagonal + BOX_ABS mm. --log appends one line per model and resumes.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPythonTwins } from '../../src/agent/catalog/pythonTwins';
import { KNOWN_DIFFERENCES } from './knownDifferences';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const SELF = fileURLToPath(import.meta.url);
const MEASURE_PY = join(ROOT, 'experiments/python-twin-oracle/measureBuild123d.py');

export const REL = 1e-6;
export const BOX_REL = 1e-6;
export const BOX_ABS = 1e-6;
/** OpenCASCADE's box of a B-spline face can be loose (kernels.md); allowed on occt only. */
export const OCCT_BOX_REL = 1e-3;

export interface Measures { volume: number; area: number; min: number[]; max: number[] }
export type Parts = Record<string, Measures>;
export interface Build { ok: boolean; parts?: Parts; error?: string; ms: number }
export interface Delta { volume: number; area: number; box: number; agrees: boolean }
export interface Variant { key: string; tag: string; params: Record<string, string> }
export interface ModelResult {
  key: string;
  /** `default` or `<param>=<value>`. */
  tag: string;
  py: Build; native: Build; occt: Build;
  /** native and occt against py, and native against occt, per part. */
  pairs: Record<'native-py' | 'occt-py' | 'native-occt', { agrees: boolean; missing: string[]; worst: Delta; parts: Record<string, Delta> }>;
}

type Solid = {
  volume(): number; surfaceArea(): number; boundingBox(): { min: readonly number[]; max: readonly number[] };
  rotate(a: readonly number[], d: number): Solid; translate(x: number, y: number, z: number): Solid;
};
type ScenePart = { name: string; shape: unknown; worldTransform: { decomposeToTranslateAndRotate(): { translate: number[]; rotateAxis: number[]; rotateDeg: number } } };

function measures(s: Solid): Measures {
  const b = s.boundingBox();
  return { volume: s.volume(), area: s.surfaceArea(), min: [...b.min], max: [...b.max] };
}

/** Our .kcad.ts on one kernel, each part placed at its world transform. */
async function buildKcad(file: string, params: Record<string, string>, kernel: 'occt' | 'smlib-native'): Promise<Build> {
  const t0 = performance.now();
  try {
    const { buildModel } = await import('../../src/modeling/buildModel');
    const { isSceneBackend } = await import('../../src/kernel/backends/sceneBackend');
    const { sourceWithParamValues } = await import('../../scripts/buildCatalogDownloads');
    const fileName = join(ROOT, file);
    const code = sourceWithParamValues(readFileSync(fileName, 'utf8'), params, fileName);
    const m = await buildModel({ code, fileName, scriptDir: dirname(fileName), kernel });
    const errs = m.diagnostics.filter(d => d.severity === 'error');
    if (errs.length) return { ok: false, error: String(errs[0]!.message).slice(0, 300), ms: performance.now() - t0 };
    const parts: Parts = {};
    const root = m.rootShape as unknown;
    if (isSceneBackend(root as never)) {
      for (const p of (root as { parts: ScenePart[] }).parts) {
        let shape = p.shape as Solid;
        const { translate, rotateAxis, rotateDeg } = p.worldTransform.decomposeToTranslateAndRotate();
        if (rotateDeg !== 0) shape = shape.rotate(rotateAxis, rotateDeg);
        if (translate.some(v => v !== 0)) shape = shape.translate(translate[0]!, translate[1]!, translate[2]!);
        parts[p.name] = measures(shape);
      }
    } else parts['(model)'] = measures(root as Solid);
    return { ok: true, parts, ms: performance.now() - t0 };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 300), ms: performance.now() - t0 };
  }
}

/** Upstream's .py twins through build123d, one Python process for the lot. Keyed by `key#tag`. */
function buildPython(jobs: Array<{ id: string; source: string; params: Record<string, string> }>): Map<string, Build> {
  const python = process.env.KERNELCAD_CAD_PYTHON ?? 'python3';
  const input = JSON.stringify(jobs.map(j => ({ source: j.source, params: j.params, tag: j.id })));
  const r = spawnSync(python, ['-I', MEASURE_PY, '-'], { cwd: ROOT, input, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${python} ${MEASURE_PY} failed: ${r.stderr.slice(-500)}`);
  const out = new Map<string, Build>();
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { tag: string; ok: boolean; parts?: Parts; error?: string; ms: number };
    out.set(row.tag, { ok: row.ok, parts: row.parts && pythonPartNames(row.parts), error: row.error, ms: row.ms });
  }
  return out;
}

/** A Python f-string writes a float position as `knob-155.0` where TypeScript writes `knob-155`. */
export function pythonPartNames(parts: Parts): Parts {
  return Object.fromEntries(Object.entries(parts).map(([name, m]) => [name.replace(/(\d)\.0(?=$|-)/g, '$1'), m]));
}

/** Default parameters plus one override per non-default value of each choice param (from catalog/index.json). */
export function twinVariants(key: string, defaultsOnly = false): Variant[] {
  const index = JSON.parse(readFileSync(join(ROOT, 'catalog/index.json'), 'utf8')) as {
    assets: Array<{ id: string; kit: string; params: Array<{ name: string; type: string; default: unknown; choices?: string[] }> }>;
  };
  const asset = index.assets.find(a => `${a.kit}/${a.id}` === key);
  const out: Variant[] = [{ key, tag: 'default', params: {} }];
  if (defaultsOnly || !asset) return out;
  for (const p of asset.params) {
    if (p.type !== 'choice') continue;
    for (const c of p.choices ?? []) if (c !== p.default) out.push({ key, tag: `${p.name}=${c}`, params: { [p.name]: c } });
  }
  return out;
}

export function delta(a: Measures, b: Measures, boxRel = BOX_REL): Delta {
  const volume = (a.volume - b.volume) / Math.abs(b.volume || 1);
  const area = (a.area - b.area) / Math.abs(b.area || 1);
  let box = 0, diag = 0;
  for (let i = 0; i < 3; i++) {
    box = Math.max(box, Math.abs(a.min[i]! - b.min[i]!), Math.abs(a.max[i]! - b.max[i]!));
    diag += (b.max[i]! - b.min[i]!) ** 2;
  }
  const agrees = Math.abs(volume) <= REL && Math.abs(area) <= REL && box <= boxRel * Math.sqrt(diag) + BOX_ABS;
  return { volume, area, box, agrees };
}

/** Part-by-part comparison; a one-part model matches the other side's one part whatever the names. */
export function compare(a: Parts, b: Parts, boxRel = BOX_REL): ModelResult['pairs']['native-py'] {
  const an = Object.keys(a), bn = Object.keys(b);
  const pairs: Array<[string, Measures, Measures]> = an.length === 1 && bn.length === 1
    ? [[an[0]!, a[an[0]!]!, b[bn[0]!]!]]
    : an.filter(n => n in b).map(n => [n, a[n]!, b[n]!]);
  const missing = [...an.filter(n => !(n in b)).map(n => `-${n}`), ...bn.filter(n => !(n in a)).map(n => `+${n}`)];
  if (an.length === 1 && bn.length === 1) missing.length = 0;
  const parts: Record<string, Delta> = {};
  let worst: Delta = { volume: 0, area: 0, box: 0, agrees: true };
  for (const [name, x, y] of pairs) {
    const d = delta(x, y, boxRel);
    parts[name] = d;
    worst = {
      volume: Math.abs(d.volume) > Math.abs(worst.volume) ? d.volume : worst.volume,
      area: Math.abs(d.area) > Math.abs(worst.area) ? d.area : worst.area,
      box: Math.max(worst.box, d.box),
      agrees: worst.agrees && d.agrees,
    };
  }
  return { agrees: worst.agrees && missing.length === 0, missing, worst, parts };
}

const NO_PARTS = { agrees: false, missing: [], worst: { volume: NaN, area: NaN, box: NaN, agrees: false }, parts: {} };

export function judge(v: Variant, py: Build, native: Build, occt: Build): ModelResult {
  const pair = (a: Build, b: Build, boxRel?: number) => (a.parts && b.parts ? compare(a.parts, b.parts, boxRel) : NO_PARTS);
  return {
    key: v.key, tag: v.tag, py, native, occt,
    pairs: { 'native-py': pair(native, py), 'occt-py': pair(occt, py, OCCT_BOX_REL), 'native-occt': pair(native, occt, OCCT_BOX_REL) },
  };
}

async function child(): Promise<void> {
  const jobs = JSON.parse(readFileSync(0, 'utf8')) as Array<{ id: string; source: string; params: Record<string, string> }>;
  for (const job of jobs) {
    const native = await buildKcad(job.source, job.params, 'smlib-native');
    const occt = await buildKcad(job.source, job.params, 'occt');
    process.stdout.write(`RESULT ${JSON.stringify({ file: job.id, native, occt })}\n`);
  }
}

function runShard(files: Array<{ id: string; source: string; params: Record<string, string> }>): Promise<Map<string, { native: Build; occt: Build }>> {
  return new Promise((done, fail) => {
    const out = new Map<string, { native: Build; occt: Build }>();
    if (!files.length) return done(out);
    const p = spawn(process.execPath, ['--import', 'tsx', SELF, '--child'], {
      cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096' },
    });
    p.stdin.end(JSON.stringify(files));
    let buf = '';
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.startsWith('RESULT ')) { const r = JSON.parse(line.slice(7)); out.set(r.file, r); }
      }
    });
    p.on('exit', code => (code === 0 ? done(out) : fail(new Error(`oracle worker exited ${code}`))));
  });
}

/** Run the oracle over the registered twins (all, or those whose key contains `filter`). */
export async function runOracle(opts: { jobs?: number; filter?: string; log?: string; defaultsOnly?: boolean } = {}): Promise<ModelResult[]> {
  const twins = readPythonTwins(ROOT).twins;
  const variants = Object.keys(twins).filter(k => !opts.filter || k.includes(opts.filter)).flatMap(k => twinVariants(k, opts.defaultsOnly));
  const id = (v: { key: string; tag: string }) => `${v.key}#${v.tag}`;
  const done = new Map<string, ModelResult>();
  if (opts.log && existsSync(opts.log)) {
    for (const line of readFileSync(opts.log, 'utf8').split('\n')) if (line.trim()) { const r = JSON.parse(line) as ModelResult; done.set(id(r), r); }
  }
  const todo = variants.filter(v => !done.has(id(v)));
  if (todo.length) {
    const py = buildPython(todo.map(v => ({ id: id(v), source: twins[v.key]!.twin, params: v.params })));
    const jobs = Math.max(1, opts.jobs ?? 3);
    const work = todo.map(v => ({ id: id(v), source: twins[v.key]!.source, params: v.params }));
    const shards = Array.from({ length: jobs }, (_, j) => work.filter((_, i) => i % jobs === j));
    const kcad = new Map([...(await Promise.all(shards.map(runShard))).flatMap(m => [...m])]);
    for (const v of todo) {
      const k = kcad.get(id(v)) ?? { native: { ok: false, error: 'not built', ms: 0 }, occt: { ok: false, error: 'not built', ms: 0 } };
      const r = judge(v, py.get(id(v)) ?? { ok: false, error: 'not measured', ms: 0 }, k.native, k.occt);
      done.set(id(v), r);
      if (opts.log) appendFileSync(opts.log, JSON.stringify(r) + '\n');
    }
  }
  return variants.map(v => done.get(id(v))!);
}

function fmt(d: Delta): string {
  return `dV ${d.volume.toExponential(1)} dA ${d.area.toExponential(1)} box ${d.box.toExponential(1)} mm`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const results = await runOracle({ jobs: Number(opt('--jobs') ?? 3), filter: opt('--filter'), log: opt('--log'), defaultsOnly: args.includes('--defaults-only') });
  const count = (p: keyof ModelResult['pairs']) => results.filter(r => r.pairs[p].agrees).length;
  for (const r of results) {
    const bad = (['native-py', 'occt-py', 'native-occt'] as const).filter(p => !r.pairs[p].agrees);
    if (!bad.length) continue;
    console.log(`${r.key} [${r.tag}]${KNOWN_DIFFERENCES[r.key] ? '  (known: see knownDifferences.ts)' : ''}`);
    for (const side of ['py', 'native', 'occt'] as const) if (!r[side].ok) console.log(`  ${side} failed: ${r[side].error}`);
    for (const p of bad) {
      const c = r.pairs[p];
      console.log(`  ${p}: worst ${fmt(c.worst)}${c.missing.length ? `  parts only on one side: ${c.missing.join(' ')}` : ''}`);
      for (const [name, d] of Object.entries(c.parts)) if (!d.agrees) console.log(`    ${name.padEnd(30)} ${fmt(d)}`);
    }
  }
  const summary = { models: new Set(results.map(r => r.key)).size, variants: results.length, 'native-py': count('native-py'), 'occt-py': count('occt-py'), 'native-occt': count('native-occt') };
  console.log(JSON.stringify(summary));
  const json = opt('--json');
  if (json) {
    const slim = results.map(r => ({ key: r.key, tag: r.tag, ok: { py: r.py.ok, native: r.native.ok, occt: r.occt.ok },
      ms: { py: Math.round(r.py.ms), native: Math.round(r.native.ms), occt: Math.round(r.occt.ms) },
      pairs: Object.fromEntries(Object.entries(r.pairs).map(([k, c]) => [k, { agrees: c.agrees, missing: c.missing, worst: c.worst }])) }));
    writeFileSync(json, JSON.stringify({ tolerances: { REL, BOX_REL, BOX_ABS, OCCT_BOX_REL }, summary, models: slim }, null, 1) + '\n');
  }
}

if (process.argv.includes('--child')) await child();
else if (process.argv[1] === SELF) await main();
