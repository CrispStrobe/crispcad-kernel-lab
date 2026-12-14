// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Sheet metal operations of the SMLib ExactKernel: folds, flanges, bends and flat patterns.
import type { ExactBend, ExactSheetMetalOps, ExactSolid, FlatBend, FlatPattern, KFactor, Vec3 } from './exact-kernel.ts';
import { call, facesAt, partOf, profileOf, sketchOf, solidOf, vec, type Ctx, type Part, type Smlib } from './smlib-context.ts';
import { edgesAt } from './topology.ts';
import { finite, invalid, point, positive } from './validate.ts';

type RawBend = InstanceType<Smlib['Bend']>;
type RawKFactor = NonNullable<Parameters<Part['bends']>[0]>['kFactor'];
const p3 = (v: { x: number; y: number; z: number }): [number, number, number] => [v.x, v.y, v.z];

/** smlibwasm's default K-factor and its smallest inside radius (it does not export them). */
const K_FACTOR = 0.44;
const MIN_RADIUS = 0.11;
/** The K-factor of DIN 6935: half of 0.65 + 0.5 log10(r / t), from 0 to 0.5. */
const din6935 = (radius: number, thickness: number) => Math.min(0.5, Math.max(0, (0.65 + 0.5 * Math.log10(radius / thickness)) / 2));

function checkK(k: number): number {
  if (typeof k !== 'number' || !(k >= 0 && k <= 1)) invalid(`A K-factor lies between 0 and 1 (got ${String(k)}).`);
  return k;
}
function kFactorOf(k: KFactor | undefined): RawKFactor {
  if (k === undefined) return null;
  if (typeof k === 'number') return checkK(k);
  if (k === 'din6935') return k;
  if (Array.isArray(k)) {
    const pairs = k as readonly (readonly [number, number])[];
    if (!pairs.length || pairs.some(p => !Array.isArray(p) || p.length !== 2)) invalid('A K-factor table holds [radius / thickness, k] pairs.');
    for (const [ratio, value] of pairs) { positive('K-factor table ratios', ratio); checkK(value); }
    return pairs.map(([ratio, value]) => [ratio, value] as [number, number]);
  }
  const table = (k as { byRadius?: Readonly<Record<string, number>> } | null)?.byRadius;
  if (!table || typeof table !== 'object') return invalid("The K-factor must be a number, 'din6935', [radius / thickness, k] pairs or { byRadius }.");
  return new Map(Object.entries(table).map(([radius, value]) => { positive('K-factor radii', Number(radius)); return [Number(radius), checkK(value)]; }));
}

const singleK = (k: number | undefined) => (k === undefined ? {} : { kFactor: checkK(k) });
function checkRadius(radius: number): void {
  finite('Bend radius', radius);
  if (radius < MIN_RADIUS) invalid(`The inside bend radius must be at least ${MIN_RADIUS} mm.`);
}

/** An index error of edgesAt as an input error. */
function chosenEdges(part: Part, indices: readonly number[]) {
  try { return edgesAt(part, indices); } catch (error) { if (error instanceof RangeError) return invalid(error.message); throw error; }
}

const bendInfo = (b: RawBend): ExactBend => ({
  angle: b.angle, radius: b.radius, thickness: b.thickness, kFactor: b.kFactor, length: b.length, allowance: b.allowance,
  axis: b.axis ? { origin: p3(b.axis.origin), direction: p3(b.axis.direction) } : null,
});
function flatBend(b: RawBend): FlatBend {
  const line = b.line ?? invalid('The flat pattern gives a bend without a line.');
  return { ...bendInfo(b), line: [p3(line.start), p3(line.end)], direction: b.direction === 'down' ? 'down' : 'up' };
}

function unfoldOptions(part: Part, options: { kFactor?: KFactor; fixedFace?: number }) {
  return { kFactor: kFactorOf(options.kFactor), fixed: options.fixedFace === undefined ? null : facesAt(part, [options.fixedFace])[0]! };
}

function folding({ sm, solid }: Ctx): Pick<ExactSheetMetalOps, 'fold' | 'flange'> {
  const foldLine = (part: Part, line: readonly [Vec3, Vec3] | { edgeIndex: number }, partial: boolean) => {
    if (line && typeof line === 'object' && 'edgeIndex' in line) return chosenEdges(part, [line.edgeIndex])[0]!;
    if (!Array.isArray(line) || line.length !== 2) return invalid('A fold line is two points or { edgeIndex }.');
    const [a, b] = line.map(p => vec(point('Fold line points', p))) as [[number, number, number], [number, number, number]];
    const d: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    if (!(Math.hypot(...d) > 1e-9)) invalid('The two points of a fold line must differ.');
    return partial ? sm.Line(a, b) : new sm.Axis(a, d);
  };
  return {
    fold: (s, line, angle, options) => {
      finite('Fold angle', angle);
      if (angle === 0 || Math.abs(angle) > 180) invalid('The fold angle must lie between -180 and 180 degrees and not be 0.');
      checkRadius(options?.radius);
      const { radius, kFactor, partial = false } = options, fixed = options.fixed === undefined ? null : vec(point('Fixed point', options.fixed));
      return call('fold', () => {
        const part = partOf(s);
        return solid('fold', sm.fold(part, foldLine(part, line, partial), angle, { radius, ...singleK(kFactor), fixed, partial }));
      });
    },
    flange: (s, edgeIndices, length, options) => {
      positive('Flange length', length);
      checkRadius(options?.radius);
      const { radius, angle = 90, kFactor } = options;
      finite('Flange angle', angle);
      if (angle === 0 || Math.abs(angle) >= 180) invalid('The flange angle must lie between -180 and 180 degrees and not be 0.');
      return call('flange', () => {
        const part = partOf(s), edges = chosenEdges(part, edgeIndices);
        return solid('flange', sm.flange(part, edges.length === 1 ? edges[0]! : new sm.ShapeList(...edges), length, { radius, angle, ...singleK(kFactor) }));
      });
    },
  };
}

/**
 * The drawing with its entities of layer 0, in their order, on these layers instead. smlibwasm names
 * a layer after a body and puts single edges on layer 0; here each gets its own, with an entry
 * in the LAYER table (a copy of layer 0's with a handle of its own).
 */
function onLayers(text: string, layers: readonly string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n', lines = text.split(eol);
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i]!, lines[i + 1]!]);
  const is = (i: number, code: string, value?: string) => pairs[i]?.[0].trim() === code && (value === undefined || pairs[i]![1] === value);
  const find = (from: number, code: string, value: string) => { for (let i = from; i < pairs.length; i++) if (is(i, code, value)) return i; throw new Error(`the DXF writer wrote no ${value}`); };
  let next = 0;
  for (let i = find(0, '2', 'ENTITIES'); !is(i, '0', 'ENDSEC'); i++) if (is(i, '8', '0')) pairs[i]![1] = layers[next++] ?? '0';
  if (next !== layers.length) throw new Error(`the DXF writer wrote ${next} bend lines of ${layers.length}`);
  const table = find(0, '2', 'LAYER'), name = find(table, '2', '0'), seed = find(0, '9', '$HANDSEED') + 1;
  let start = name, end = name + 1;
  while (!is(start, '0')) start--;
  while (!is(end, '0')) end++;
  let handle = parseInt(pairs[seed]![1], 16);
  const added = [...new Set(layers)].flatMap(layer => pairs.slice(start, end).map(([code, value]): [string, string] =>
    [code, code.trim() === '5' ? (handle++).toString(16).toUpperCase() : code.trim() === '2' ? layer : value]));
  const count = pairs.findIndex((_, i) => i > table && is(i, '70'));
  pairs[count]![1] = String(Number(pairs[count]![1]) + new Set(layers).size);
  pairs[seed]![1] = handle.toString(16).toUpperCase();
  pairs.splice(end, 0, ...added);
  return pairs.flat().join(eol) + eol;
}

function flattening({ sm, solid }: Ctx): Pick<ExactSheetMetalOps, 'bends' | 'unfold' | 'flatPattern' | 'flatPatternDxf'> {
  return {
    bends: (s, options = {}) => call('bends', () => partOf(s).bends({ kFactor: kFactorOf(options.kFactor) }).map(bendInfo)),
    unfold: (s, options = {}) => call('unfold', () => { const part = partOf(s); return solid('unfold', sm.unfold(part, unfoldOptions(part, options))); }),
    flatPattern: (s, options = {}): FlatPattern => call('flatPattern', () => {
      const part = partOf(s), flat = sm.flatPattern(part, unfoldOptions(part, options));
      const body: ExactSolid = solidOf(flat.part), outline = profileOf(flat.outline);
      return {
        solid: body, outline, bends: flat.bends.map(flatBend), thickness: flat.thickness, kFactor: flat.kFactor, size: p3(flat.size),
        dispose: () => { body.dispose(); outline.dispose(); },
      };
    }),
    flatPatternDxf: (flat, options = {}) => {
      const { unit = 'mm', curves = 'exact', bendLines = true } = options;
      if (!['mm', 'cm', 'm', 'inch', 'ft'].includes(unit)) invalid('The DXF unit must be mm, cm, m, inch or ft.');
      if (curves !== 'exact' && curves !== 'arcs') invalid("DXF curves must be 'exact' or 'arcs'.");
      return call('toDxf', () => sm.scope(() => {
        const bent = bendLines ? flat.bends : [];
        const text = sm.toDxf([sketchOf(flat.outline).named('OUTLINE'), ...bent.map(b => sm.Line(vec(b.line[0]), vec(b.line[1])))], { unit, curves });
        return bent.length ? onLayers(text, bent.map(b => (b.direction === 'up' ? 'BEND_UP' : 'BEND_DOWN'))) : text;
      }));
    },
  };
}

function allowances({ sm }: Ctx): Pick<ExactSheetMetalOps, 'bendAllowance' | 'bendDeduction'> {
  const bend = (angle: number, o: { radius: number; thickness: number; kFactor?: number | 'din6935' }) => {
    positive('Bend angle, radius and thickness', angle, o?.radius, o?.thickness);
    const { radius, thickness } = o;
    return { radius, thickness, kFactor: o.kFactor === 'din6935' ? din6935(radius, thickness) : checkK(o.kFactor ?? K_FACTOR) };
  };
  return {
    bendAllowance: (angle, options) => { const o = bend(angle, options); return call('bendAllowance', () => sm.bendAllowance(angle, o)); },
    bendDeduction: (angle, options) => {
      const o = bend(angle, options);
      if (angle >= 180) invalid('A bend deduction exists below 180 degrees only.');
      return call('bendDeduction', () => sm.bendDeduction(angle, o));
    },
  };
}

export const createSheetMetalOps = (ctx: Ctx): ExactSheetMetalOps => ({ ...folding(ctx), ...flattening(ctx), ...allowances(ctx) });
