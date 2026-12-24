// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Lofts that SMLib's own skin does not make: along guide rails, with end tangents of a chosen strength,
// and through sections on planes that are not parallel. SMLib takes rails for open sections only and
// end directions without a length, so the skin is made here, as NURBS surfaces, and sewn by SMLib.
//
// Every section outline is cut at the rails and paired piece by piece with the others; a piece becomes
// the same number of rational Bezier control points in every section (lines, arcs and splines stay
// exact). Along the loft each control point runs on a cubic spline through its places in the
// sections (`Base`). With rails, the cross-section at every height is then moved by the affine map that
// brings its rail points onto the rails (`railMap`): an exact map of the control points, so straight
// edges stay straight and circles become ellipses. The moved control points are fitted along the loft
// to FIT.
import { ExactKernelError, type LoftEnd, type LoftSection, type Vec3 } from './exact-kernel.ts';
import type { Edge, Part, Shell, Smlib } from './smlib-context.ts';
import { outlineOf, sketchOf, vec } from './smlib-context.ts';
import { checkSolid } from './solid-check.ts';
import { finite, invalid, unitVector } from './validate.ts';
import {
  add, ArcCurve, bezierAt, cartesian, chainAt, chainOf, chainPart, cross, dist, dot, elevateTo, GAUSS5, hermite, homogeneous, lerp, closedSplineSlopes, monotoneSlopes, mul, norm, refine,
  reversedChain, rotateAbout, splineSlopes, standard, sub, turnBetween, unit, xyz, type Chain, type H4, type P3,
} from './nurbs-math.ts';

/** How far a rail may pass by a section's outline (mm). */
const RAIL_GAP = 1e-3;
/** How closely the skin follows the rails between the points it is fitted at (mm). */
const FIT = 1e-6;
/** A rail this close to a corner of an outline runs through the corner (mm). */
const SNAP = 1e-4;
const CORNER = 1e-4;
const unsupported = (message: string): never => { throw new ExactKernelError('unsupported', message); };
const failure = (message: string): never => { throw new ExactKernelError('kernel-failure', message); };

// ---- sections --------------------------------------------------------------------------------------

/** The plane of a section: its origin, X, Y and normal in space. */
export interface Frame { origin: P3; x: P3; y: P3; n: P3 }
export function frameOf(s: LoftSection): Frame {
  finite('Loft section position', ...s.at);
  const n: P3 = s.normal === undefined ? [0, 0, 1] : unitVector('Loft section normal', s.normal);
  // Without a direction for X: the world X axis seen in the plane (Y where the plane faces along X).
  const given: P3 = s.xAxis === undefined ? (Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]) : unitVector('Loft section X axis', s.xAxis);
  const flat = add(given, n, -dot(given, n));
  if (norm(flat) < 1e-6) invalid("A loft section's X axis must not run along its normal.");
  const x = unit(flat);
  return { origin: vec(s.at), x, y: cross(n, x), n };
}

/** A piece of an outline. Arcs keep their circle, so that they can be cut anywhere exactly. */
type Piece = { kind: 'line'; a: P3; b: P3 } | { kind: 'arc'; c: P3; x: P3; y: P3; r: number; a0: number; a1: number } | { kind: 'curve'; chain: Chain };
const pieceAt = (p: Piece, t: number): P3 => p.kind === 'line' ? lerp(p.a, p.b, t) : p.kind === 'curve' ? chainAt(p.chain, t) : arcAt(p, p.a0 + (p.a1 - p.a0) * t);
const arcAt = (p: Piece & { kind: 'arc' }, angle: number): P3 => add(add(p.c, p.x, p.r * Math.cos(angle)), p.y, p.r * Math.sin(angle));
function part(p: Piece, t0: number, t1: number): Piece {
  if (t0 === 0 && t1 === 1) return p;
  if (p.kind === 'line') return { kind: 'line', a: pieceAt(p, t0), b: pieceAt(p, t1) };
  if (p.kind === 'curve') return { kind: 'curve', chain: chainPart(p.chain, t0, t1) };
  return { ...p, a0: p.a0 + (p.a1 - p.a0) * t0, a1: p.a0 + (p.a1 - p.a0) * t1 };
}
const reversedPiece = (p: Piece): Piece => p.kind === 'line' ? { kind: 'line', a: p.b, b: p.a } : p.kind === 'arc' ? { ...p, a0: p.a1, a1: p.a0 } : { kind: 'curve', chain: reversedChain(p.chain) };
const SAMPLES = 64;
function pieceLength(p: Piece, upTo = 1): number {
  if (p.kind === 'line') return dist(p.a, p.b) * upTo;
  if (p.kind === 'arc') return p.r * Math.abs(p.a1 - p.a0) * upTo;
  let s = 0, last = pieceAt(p, 0);
  for (let i = 1; i <= SAMPLES * 4; i++) { const q = pieceAt(p, upTo * i / (SAMPLES * 4)); s += dist(last, q); last = q; }
  return s;
}
function pieceOf(e: Edge): Piece {
  if (e.geomType === 'line') return { kind: 'line', a: xyz(e.start), b: xyz(e.end) };
  if (e.geomType === 'circle') {
    const c = xyz(e.arcCenter), r = e.radius, x = unit(sub(xyz(e.pointAt(0)), c)), y0 = sub(xyz(e.pointAt(0.25)), c), y = unit(add(y0, x, -dot(y0, x)));
    // A quarter of the way round is less than half a turn, so Y points the way the arc runs.
    return { kind: 'arc', c, x, y, r, a0: 0, a1: e.length / r };
  }
  const n = e.nurbs();
  return { kind: 'curve', chain: chainOf(n.degree, [...n.knots], n.points.map(xyz), n.weights ? [...n.weights] : null) };
}

interface Loop { pieces: Piece[]; /** The outline is one closed edge (a circle): its start is no corner. */ seamless: boolean }
/** A closed chain of edges as pieces, counter-clockwise seen against the section's normal. */
function loopOf(edges: readonly Edge[], frame: Frame, index: number, ccw: boolean): Loop {
  const pieces = edges.map(pieceOf);
  pieces.forEach((p, i) => { if (dist(pieceAt(p, 1), pieceAt(pieces[(i + 1) % pieces.length]!, 0)) > 1e-6) unsupported(`Loft section ${index + 1} is not one closed chain of edges.`); });
  let area: P3 = [0, 0, 0], last = pieceAt(pieces[0]!, 0);
  for (const p of pieces) for (let i = 1; i <= SAMPLES; i++) { const q = pieceAt(p, i / SAMPLES); area = add(area, cross(sub(last, frame.origin), sub(q, frame.origin))); last = q; }
  // (turned round, the outline still starts at the same vertex)
  const turned = dot(area, frame.n) > 0 === ccw ? pieces : pieces.map(reversedPiece).reverse();
  return { pieces: turned, seamless: pieces.length === 1 && pieces[0]!.kind === 'arc' };
}

interface Section { frame: Frame; outer: Loop; holes: Loop[]; centre: P3 }
function sectionOf(sm: Smlib, s: LoftSection, index: number, up: boolean): Section {
  const frame = frameOf(s), place = new sm.Location(new sm.Plane(frame.origin, frame.x, frame.n)), drawn = outlineOf(s.profile);
  const faces = [...sketchOf(s.profile).faces()];
  if (faces.length !== 1) unsupported(`Loft section ${index + 1} has ${faces.length} regions; rails, end tangents and tilted sections need one.`);
  const inner = [...faces[0]!.innerWires()], wire = drawn ?? faces[0]!.outerWire();
  const outer = loopOf([...wire.moved(place).edges()], frame, index, up);
  const holes = inner.map(w => loopOf([...w.moved(place).edges()], frame, index, up));
  return { frame, outer, holes, centre: centroid(outer) };
}
function centroid(loop: Loop): P3 {
  let c: P3 = [0, 0, 0], total = 0;
  for (const p of loop.pieces) {
    const l = pieceLength(p);
    for (let i = 0; i < SAMPLES; i++) c = add(c, pieceAt(p, (i + 0.5) / SAMPLES), l / SAMPLES);
    total += l;
  }
  return mul(c, 1 / total);
}

// ---- where rails meet the sections --------------------------------------------------------------

interface Station { piece: number; t: number }
function nearestOn(loop: Loop, p: P3): Station & { gap: number } {
  let best = { piece: 0, t: 0, gap: Infinity };
  loop.pieces.forEach((q, piece) => {
    const f = (t: number) => dist(pieceAt(q, t), p);
    let k = 0;
    for (let i = 1; i <= SAMPLES; i++) if (f(i / SAMPLES) < f(k / SAMPLES)) k = i;
    const t = minimise(f, Math.max(0, k - 1) / SAMPLES, Math.min(SAMPLES, k + 1) / SAMPLES);
    for (const x of [t, 0, 1]) if (f(x) < best.gap + (x === t ? 0 : SNAP)) best = { piece, t: x, gap: f(x) };
  });
  if (best.t > 1 - 1e-9) best = { ...best, piece: (best.piece + 1) % loop.pieces.length, t: 0 };
  return best;
}
function minimise(f: (t: number) => number, a: number, b: number): number {
  const G = (Math.sqrt(5) - 1) / 2;
  let lo = a, hi = b, x = hi - G * (hi - lo), y = lo + G * (hi - lo), fx = f(x), fy = f(y);
  for (let i = 0; i < 80 && hi - lo > 1e-14; i++) {
    if (fx <= fy) { hi = y; y = x; fy = fx; x = hi - G * (hi - lo); fx = f(x); } else { lo = x; x = y; fx = fy; y = lo + G * (hi - lo); fy = f(y); }
  }
  return (lo + hi) / 2;
}

interface Rail { curve: ArcCurve; /** Length along the rail, place on the outline and point there, per section. */ at: number[]; stations: Station[]; points: P3[] }
/** Where a rail passes through the outline of every section, in their order. */
function railOf(given: ArcCurve, sections: readonly Section[], index: number): Rail {
  const N = Math.max(256, 128 * (given.joins.length + 1));
  const grid = Array.from({ length: N + 1 }, (_, i) => given.length * i / N), path = grid.map(s => given.at(s).point);
  const hits = sections.map((section, i) => {
    const off = (p: P3) => dot(sub(p, section.frame.origin), section.frame.n), height = path.map(off), found: (Station & { s: number; gap: number })[] = [];
    let closest = Infinity;
    const consider = (s: number) => {
      const at = { s, ...nearestOn(section.outer, given.at(s).point) };
      closest = Math.min(closest, at.gap);
      if (at.gap <= RAIL_GAP && !found.some(f => Math.abs(f.s - s) < 1e-6 * given.length)) found.push(at);
    };
    consider(0); consider(given.length);
    for (let j = 0; j < N; j++) {
      if (height[j]! * height[j + 1]! <= 0) {
        let lo = grid[j]!, hi = grid[j + 1]!;
        const side = Math.sign(height[j]!) || -Math.sign(height[j + 1]!);
        for (let r = 0; r < 60; r++) { const m = (lo + hi) / 2; if (Math.sign(off(given.at(m).point)) === side) lo = m; else hi = m; }
        consider((lo + hi) / 2);
      } else if (j && Math.abs(height[j]!) <= Math.abs(height[j - 1]!) && Math.abs(height[j]!) <= Math.abs(height[j + 1]!)) {
        consider(minimise(s => Math.abs(off(given.at(s).point)), grid[j - 1]!, grid[j + 1]!));
      }
    }
    if (!found.length) invalid(`Rail ${index + 1} does not touch the outline of section ${i + 1}: it passes ${+closest.toPrecision(3)} mm from it. A rail must run through every section's outline (within ${RAIL_GAP} mm).`);
    return found.sort((a, b) => a.s - b.s);
  });
  for (const back of [false, true]) {
    const at: number[] = [], stations: Station[] = [];
    let s = back ? Infinity : -Infinity;
    for (const list of hits) {
      const next = back ? list.filter(h => h.s < s - 1e-9).at(-1) : list.find(h => h.s > s + 1e-9);
      if (!next) break;
      s = next.s; at.push(back ? given.length - s : s); stations.push(next);
    }
    if (at.length === sections.length) return { curve: back ? given.reversed() : given, at, stations, points: stations.map((q, i) => pieceAt(sections[i]!.outer.pieces[q.piece]!, q.t)) };
  }
  return invalid(`Rail ${index + 1} does not pass the sections in their order.`);
}

// ---- pairing the outlines -------------------------------------------------------------------------

/** The loop's pieces starting at a station and cut at others: one run of pieces per station. */
function runs(loop: Loop, stations: readonly Station[]): Piece[][] {
  const n = loop.pieces.length;
  if (loop.seamless) {
    // A circle has no corner to keep: each run is one arc.
    const arc = loop.pieces[0] as Piece & { kind: 'arc' };
    return stations.map((s, i) => { const e = stations[(i + 1) % stations.length]!, t1 = e.t > s.t + 1e-12 ? e.t : e.t + 1; return [part(arc, s.t, t1)]; });
  }
  return stations.map((s, i) => {
    const e = stations[(i + 1) % stations.length]!, out: Piece[] = [], ahead = e.piece === s.piece && e.t > s.t;
    if (ahead) return [part(loop.pieces[s.piece]!, s.t, e.t)];
    out.push(part(loop.pieces[s.piece]!, s.t, 1));
    for (let k = (s.piece + 1) % n; k !== e.piece; k = (k + 1) % n) out.push(loop.pieces[k]!);
    if (e.t > 1e-12) out.push(part(loop.pieces[e.piece]!, 0, e.t));
    return out;
  });
}
const place = (s: Station) => s.piece + s.t;
/** Refuse rails whose order round the outlines changes, or that meet. */
function checkOrder(sections: readonly Section[], rails: readonly Rail[]): Rail[] {
  if (rails.length < 2) return [...rails];
  const sorted = [...rails].sort((a, b) => place(a.stations[0]!) - place(b.stations[0]!));
  sections.forEach((section, i) => {
    const n = section.outer.pieces.length, first = place(sorted[0]!.stations[i]!);
    const round = sorted.map(r => (place(r.stations[i]!) - first + n) % n);
    if (round.some((p, j) => j > 0 && p <= round[j - 1]! + 1e-6)) invalid(`The rails meet or change their order round section ${i + 1}. Each rail needs its own place on every section, in the same order.`);
  });
  return sorted;
}

/** Runs of the sections with equal numbers of pieces: as they are where the numbers agree, else each cut
 * at the same fractions of its length. */
function matched(all: readonly (readonly Piece[])[]): Piece[][] {
  if (all.every(r => r.length === all[0]!.length)) return all.map(r => [...r]);
  const marks = all.map(r => {
    const l = r.map(p => pieceLength(p)), total = l.reduce((a, b) => a + b, 0);
    let s = 0;
    return [0, ...l.map(x => (s += x) / total)].map((x, i, a) => i === a.length - 1 ? 1 : x);
  });
  const cuts: number[] = [];
  for (const m of marks.flat().sort((a, b) => a - b)) if (!cuts.length || m > cuts.at(-1)! + 1e-6) cuts.push(m);
  cuts[cuts.length - 1] = 1;
  return all.map((r, i) => cuts.slice(1).map((to, c) => {
    const from = cuts[c]!, m = marks[i]!;
    let k = 0;
    while (k < r.length - 1 && m[k + 1]! <= from + 1e-6) k++;
    const at = (f: number) => {
      const w = Math.max(0, Math.min(1, (f - m[k]!) / (m[k + 1]! - m[k]!))), p = r[k]!;
      if (w < 1e-5) return 0;
      if (w > 1 - 1e-5) return 1;
      if (p.kind !== 'curve') return w;
      const whole = pieceLength(p);
      let lo = 0, hi = 1;
      for (let b = 0; b < 40; b++) { const t = (lo + hi) / 2; if (pieceLength(p, t) < w * whole) lo = t; else hi = t; }
      return (lo + hi) / 2;
    };
    return part(r[k]!, at(from), at(to));
  }));
}

/** One strip of the skin: per section, the same Bezier segments (`degree`, `breaks`) with end weights 1. */
interface Column { degree: number; breaks: number[]; /** Per section: segments * degree + 1 control points. */ controls: H4[][] }
function columnOf(pieces: readonly Piece[], least: number): Column {
  const turns = Math.max(1, ...pieces.map(p => p.kind === 'arc' ? Math.ceil(Math.abs(p.a1 - p.a0) / (Math.PI / 2) - 1e-9) : 1));
  const even = Array.from({ length: turns + 1 }, (_, i) => i / turns);
  const chains = pieces.map((p): Chain => p.kind === 'curve' ? p.chain : { breaks: even, segments: even.slice(1).map((b, i) => p.kind === 'line' ? [homogeneous(pieceAt(p, even[i]!)), homogeneous(pieceAt(p, b))] : quarter(p, even[i]!, b)) });
  const breaks: number[] = [];
  for (const b of chains.flatMap(c => c.breaks).sort((x, y) => x - y)) if (!breaks.length || b > breaks.at(-1)! + 1e-7) breaks.push(b);
  breaks[breaks.length - 1] = 1;
  const cut = chains.map(c => refine(c, breaks, 1e-7).segments.map(standard));
  const degree = Math.max(least, ...cut.flat().map(b => b.length - 1));
  return { degree, breaks, controls: cut.map(segments => segments.flatMap((b, i) => { const e = elevateTo(b, degree); return i ? e.slice(1) : e; })) };
}
/** An arc of at most 90 degrees as a rational quadratic. */
function quarter(p: Piece & { kind: 'arc' }, t0: number, t1: number): H4[] {
  const a = p.a0 + (p.a1 - p.a0) * t0, b = p.a0 + (p.a1 - p.a0) * t1, w = Math.cos((b - a) / 2);
  return [homogeneous(arcAt(p, a)), homogeneous(arcAt({ ...p, r: p.r / w }, (a + b) / 2), w), homogeneous(arcAt(p, b))];
}

// ---- along the loft -------------------------------------------------------------------------------

/** All control points of the skin as one row of numbers, on cubic splines through the sections. */
interface Base { v: number[]; rows: Float64Array[]; slopes: Float64Array[]; ruled: boolean }
function baseAt(b: Base, v: number): Float64Array {
  let i = 0;
  while (i < b.v.length - 2 && v > b.v[i + 1]!) i++;
  if (!b.ruled) return hermite(b.v[i]!, b.v[i + 1]!, b.rows[i]!, b.rows[i + 1]!, b.slopes[i]!, b.slopes[i + 1]!, v);
  const t = (v - b.v[i]!) / (b.v[i + 1]! - b.v[i]!);
  return b.rows[i]!.map((x, k) => x + (b.rows[i + 1]![k]! - x) * t);
}

/** The turn from one plane's normal to another's; planes that face opposite ways turn towards `travel`. */
function turnOf(from: P3, to: P3, travel: P3): { axis: P3; angle: number } {
  const angle = turnBetween(from, to), axis = angle > Math.PI - 1e-9 ? cross(from, travel) : cross(from, to);
  return norm(axis) < 1e-12 ? { axis: [0, 0, 0], angle: 0 } : { axis: unit(axis), angle };
}

/** How the skin leaves an end, per unit of the loft parameter: along `along` everywhere, at the section's
 * centre as strongly as asked, and by `lead` (per mm from the centre) more where the loft turns to a
 * neighbour in another plane, as a bend's outside runs ahead of its inside: a circular bend stays round. */
interface EndSlope { along: P3; strength: number; lead: P3; centre: P3 }
function endSlope(end: LoftEnd, which: 'start' | 'end', section: Section, neighbour: Section, span: number, total: number): EndSlope {
  const travel = which === 'start' ? sub(neighbour.centre, section.centre) : sub(section.centre, neighbour.centre);
  const given = typeof end === 'object' && !Array.isArray(end) ? end as { direction?: 'normal' | Vec3; magnitude?: number } : { direction: end as 'normal' | Vec3 };
  const { direction: dir = 'normal', magnitude = 1 } = given ?? {};
  if (typeof magnitude !== 'number' || !Number.isFinite(magnitude) || !(magnitude > 0) || magnitude > 100) invalid(`The ${which} tangent's magnitude must be a positive number, at most 100.`);
  const n = section.frame.n, ahead = dot(travel, n);
  let d: P3;
  if (dir === 'normal') {
    if (Math.abs(ahead) < 1e-6 * norm(travel)) invalid(`The neighbour of the ${which} section lies in its plane, so 'normal' has no side to point to: give a direction.`);
    d = mul(n, Math.sign(ahead));
  } else {
    d = unitVector(`The ${which} tangent`, dir);
    if (Math.abs(dot(d, n)) < 0.02) invalid(`The ${which} tangent runs along the plane of its section; it must cross it.`);
    if (Math.abs(ahead) >= 1e-6 * norm(travel) && dot(d, n) * ahead < 0) invalid(`The ${which} tangent points back: it gives the direction of travel from the first section to the last.`);
  }
  // The planes' normals along the way (up to a quarter turn from each other, or as they are given).
  const facing = (s: Section) => mul(s.frame.n, dot(s.frame.n, travel) < -1e-9 * norm(travel) ? -1 : 1), here = facing(section), there = facing(neighbour);
  const { axis, angle } = which === 'start' ? turnOf(here, there, travel) : turnOf(there, here, travel);
  // A cubic follows a circular bend with 4 tan(angle / 4) times its radius as its end slope.
  const rate = 4 * Math.tan(angle / 4) / span;
  return { along: d, strength: magnitude * total, lead: mul(cross(here, axis), rate / dot(d, here)), centre: section.centre };
}

/** The affine change of the cross-section at v that brings the rail points of the plain loft (`from`) onto
 * the rails (`to`): x -> x + k0 + e1 . (x - c) k1 + e2 . (x - c) k2. `exact` (up to three rails, not in a
 * line): of all that do, the one that moves the points opposite the rails least. Otherwise the nearest
 * one, and the rest is spread along the outline (`Spread`). */
function railMap(from: readonly P3[], to: readonly P3[], c: P3, e1: P3, e2: P3, exact: boolean): (p: P3) => P3 {
  const size = Math.max(1e-9, ...from.map(p => dist(p, c))), local = (p: P3): number[] => { const q = sub(p, c); return [1, dot(q, e1) / size, dot(q, e2) / size]; };
  const A = from.map(local), least = exact ? 1e-7 : 1e-12;
  const G = [0, 1, 2].map(i => [0, 1, 2].map(j => A.reduce((s, [, a, b]) => { const x = exact ? [1, -a!, -b!] : [1, a!, b!]; return s + x[i]! * x[j]!; }, i === j ? least : 0)));
  const k: P3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], at = (x: number[]) => x.reduce((s, w, i) => add(s, k[i]!, w), [0, 0, 0] as P3);
  // Smallest x G x with A x = d, by its multipliers; done twice, so that rounding does not show.
  const inverse = solve(G, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]), GA = A.map(row => inverse.map(r => r.reduce((s, x, i) => s + x * row[i]!, 0)));
  for (let pass = 0; pass < 2; pass++) {
    const rest = from.map((p, i) => sub(sub(to[i]!, p), at(A[i]!)));
    const f = exact ? solve(A.map(row => GA.map(g => g.reduce((s, x, i) => s + x * row[i]!, 0))), rest) : rest;
    f.forEach((m, i) => [0, 1, 2].forEach(r => { k[r] = add(k[r]!, m as P3, GA[i]![r]!); }));
  }
  return p => add(p, at(local(p)));
}
/** Solves m x = rhs (one row of values per unknown), by elimination with pivoting. */
function solve(m: readonly (readonly number[])[], rhs: readonly (readonly number[])[]): number[][] {
  const n = m.length, a = m.map((r, i) => [...r, ...rhs[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r]![i]!) > Math.abs(a[p]![i]!)) p = r;
    [a[i], a[p]] = [a[p]!, a[i]!];
    for (let r = 0; r < n; r++) if (r !== i) { const f = a[r]![i]! / a[i]![i]!; a[r] = a[r]!.map((x, c) => x - f * a[i]![c]!); }
  }
  return a.map((r, i) => r.slice(n).map(x => x / r[i]!));
}

/** What the affine map leaves of the rails' moves, spread along the outline between them: linear from rail
 * to rail where the outline has corners there, smooth across a rail on a smooth stretch. */
interface Spread { /** Length along the outline of every control point (mean of the sections). */ s: number[]; /** Of the rails, and the whole length. */ rail: number[]; total: number; smooth: boolean[] }
function spreadAt(spread: Spread, rest: readonly P3[], run: number): (s: number) => [value: P3, slope: P3] {
  const n = rest.length, a = spread.rail[run]!, b = run + 1 < n ? spread.rail[run + 1]! : spread.total;
  const chord = (i: number): P3 => { const j = ((i % n) + n) % n, x = spread.rail[j]!, y = j + 1 < n ? spread.rail[j + 1]! : spread.total; return mul(sub(rest[(j + 1) % n]!, rest[j]!), 1 / (y - x)); };
  const slope = (i: number, own: P3): P3 => spread.smooth[((i % n) + n) % n] ? mul(add(chord(i - 1), chord(i)), 0.5) : own;
  const own = chord(run), d0 = slope(run, own), d1 = slope(run + 1, own), r0 = rest[run]!, r1 = rest[(run + 1) % n]!, h = b - a;
  return s => {
    const t = (s - a) / h, value = [...hermite(a, b, r0, r1, d0, d1, s)] as P3;
    const rate = [0, 1, 2].map(k => 6 * t * (1 - t) * (r1[k]! - r0[k]!) / h + (1 - t) * (1 - 3 * t) * d0[k]! + t * (3 * t - 2) * d1[k]!) as P3;
    return [value, rate];
  };
}

// ---- the loft ---------------------------------------------------------------------------------------

export interface GuidedOptions { rails: readonly ArcCurve[]; start?: LoftEnd; end?: LoftEnd; ruled: boolean; closest: boolean; closed?: boolean }
interface Skin { columns: { column: Column; run: number; offset: number }[]; base: Base; width: number; closed: boolean }

/** The solid through the sections along the rails, with the end tangents given, or round to the first section again (`closed`). */
export function guidedLoft(sm: Smlib, given: readonly LoftSection[], options: GuidedOptions): Part {
  // Outlines run counter-clockwise seen from where the loft goes, whichever way the planes' normals point. The way is taken
  // from the middles of the outlines: sections sketched on planes through one origin may all be placed at that origin.
  const n = given.length, closed = !!options.closed, drawn = given.map((s, i) => sectionOf(sm, s, i, true));
  const ups = drawn.map(({ frame }, i) => { const a = drawn[closed ? (i + n - 1) % n : Math.max(0, i - 1)]!, b = drawn[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!, d = dot(sub(b.centre, a.centre), frame.n); return Math.abs(d) > 1e-9 ? d > 0 : true; });
  const sections = drawn.map((s, i) => ups[i] ? s : sectionOf(sm, given[i]!, i, false));
  if (closed) { sections.push(sections[0]!); ups.push(ups[0]!); }
  const rails = checkOrder(sections, options.rails.map((r, i) => railOf(r, sections, i)));
  const holes = sections[0]!.holes.length;
  if (sections.some(s => s.holes.length !== holes)) unsupported('A loft needs the same number of holes in every section.');
  if (holes && needsSpread(rails)) unsupported('A loft of sections with holes takes at most three rails, not in one line.');

  const gaps = sections.slice(1).map((s, i) => dist(s.centre, sections[i]!.centre)), total = gaps.reduce((a, b) => a + b, 0);
  if (gaps.some(g => !(g > 1e-6))) invalid('Two neighbouring loft sections have the same centre: give them different places.');
  let done = 0;
  const v = [0, ...gaps.map(g => (done += g) / total)];
  v[v.length - 1] = 1;
  const start = options.start === undefined ? undefined : endSlope(options.start, 'start', sections[0]!, sections[1]!, v[1]!, total);
  const end = options.end === undefined ? undefined : endSlope(options.end, 'end', sections.at(-1)!, sections.at(-2)!, 1 - v.at(-2)!, total);

  const normals = sections.map((s, i) => mul(s.frame.n, ups[i] ? 1 : -1));
  const along: Along = { v, start, end, ruled: options.ruled, closed };
  const outer = skinOf(sections.map(s => s.outer), rails.length ? rails.map(r => r.stations) : [startsOf(sections.map(s => s.outer), normals, options.closest, closed)], along, needsSpread(rails));
  const guide = rails.length ? guideOf(sections, rails, outer, v) : undefined;
  let { part: solid, volume } = build(sm, outer, sections, guide);
  for (const chain of holeChains(sections, closed)) {
    const skin = skinOf(chain, [startsOf(chain, normals, options.closest, closed)], along, false), hole = build(sm, skin, sections, guide, true);
    solid = sm.cut(solid, hole.part); volume -= hole.volume;
  }
  checkSolid(sm, solid, 'loft', { volume, tolerance: 1e-5 }, rails.length ? 'Move the rails or add a section between.' : closed ? 'Put the sections in order round the ring, or add a section between.' : 'Use a smaller tangent magnitude, or move the sections apart.');
  return solid;
}

/** More rails than an affine map of the cross-section can follow: over three, or three in a line. */
function needsSpread(rails: readonly Rail[]): boolean {
  if (rails.length < 3) return false;
  return rails.length > 3 || rails[0]!.points.some((a, i) => { const u = sub(rails[1]!.points[i]!, a), w = sub(rails[2]!.points[i]!, a); return norm(cross(u, w)) < 0.02 * Math.max(norm(u), norm(w), dist(u, w)) ** 2; });
}

/** Holes paired from section to section by their nearest centres. */
function holeChains(sections: readonly Section[], closed: boolean): Loop[][] {
  const between = closed ? sections.slice(1, -1) : sections.slice(1), used = sections.map(() => new Set<Loop>());
  return sections[0]!.holes.map(first => {
    const chain = [first];
    let c = sub(centroid(first), sections[0]!.centre);
    between.forEach((s, i) => {
      const far = (h: Loop) => dist(sub(centroid(h), s.centre), c), next = s.holes.filter(h => !used[i]!.has(h)).sort((a, b) => far(a) - far(b))[0]!;
      used[i]!.add(next); chain.push(next); c = sub(centroid(next), s.centre);
    });
    if (closed) chain.push(first);
    return chain;
  });
}

/** Where each outline starts without rails: as drawn, or (`closest`) at its vertex nearest to the outline
 * before it. A circle has no vertex of its own: it starts where its neighbour does. */
function startsOf(loops: readonly Loop[], normals: readonly P3[], closest: boolean, closed: boolean): Station[] {
  const K = 32, centres = loops.map(centroid), out: Station[] = loops.map(() => ({ piece: 0, t: 0 }));
  const points = (i: number, from: Station): P3[] => {
    const run = runs(loops[i]!, [from])[0]!, l = run.map(p => pieceLength(p)), whole = l.reduce((a, b) => a + b, 0);
    return Array.from({ length: K }, (_, n) => { let left = whole * n / K, k = 0; while (k < run.length - 1 && left > l[k]!) left -= l[k++]!; return sub(pieceAt(run[k]!, Math.min(1, left / l[k]!)), centres[i]!); });
  };
  const first = Math.max(0, loops.findIndex(l => !l.seamless));
  const settle = (i: number, before: number) => {
    const loop = loops[i]!, from = points(before, out[before]!), { axis, angle: turn } = turnOf(normals[before]!, normals[i]!, sub(centres[i]!, centres[before]!));
    const seen = turn ? from.map(p => rotateAbout(p, axis, turn)) : from;
    if (loop.seamless) {
      const arc = loop.pieces[0] as Piece & { kind: 'arc' }, angle = Math.atan2(dot(seen[0]!, arc.y), dot(seen[0]!, arc.x)), t = (angle - arc.a0) / (arc.a1 - arc.a0);
      out[i] = { piece: 0, t: ((t % 1) + 1) % 1 };
      if (out[i]!.t > 1 - 1e-9 || out[i]!.t < 1e-9) out[i]!.t = 0;
    } else if (closest) {
      const tries = loop.pieces.map((_, piece) => ({ piece, far: points(i, { piece, t: 0 }).reduce((a, q, n) => a + dist(q, seen[n]!) ** 2, 0) }));
      out[i] = { piece: tries.reduce((a, b) => b.far < a.far * (1 - 1e-9) ? b : a).piece, t: 0 };
    }
  };
  for (let i = first + 1; i < loops.length; i++) settle(i, i - 1);
  for (let i = first - 1; i >= 0; i--) settle(i, i + 1);
  // The ring comes back to the outline it started from, so also to the point.
  if (closed) out[out.length - 1] = out[0]!;
  return out;
}

interface Along { v: number[]; start?: EndSlope; end?: EndSlope; ruled: boolean; closed: boolean }
/** Columns of control points through the loops, cut at `stations[rail][section]`. */
function skinOf(loops: readonly Loop[], stations: readonly (readonly Station[])[], along: Along, spread: boolean): Skin {
  const cut = loops.map((l, i) => runs(l, stations.map(r => r[i]!)));
  const columns: Skin['columns'] = [];
  let width = 0;
  stations.forEach((_, run) => {
    let pieces = matched(cut.map(c => c[run]!));
    // No strip may close on itself across the loft: the kernel wants its two borders apart. (Along a closed loft it may: a
    // seam there would be a joint between smooth faces, at which the kernel rounds no edge.)
    if (stations.length === 1 && pieces[0]!.length === 1) pieces = pieces.map(([p]) => [part(p!, 0, 0.5), part(p!, 0.5, 1)]);
    pieces[0]!.forEach((_p, k) => {
      const column = columnOf(pieces.map(p => p[k]!), spread ? 3 : 1);
      columns.push({ column, run, offset: width });
      width += column.controls[0]!.length;
    });
  });
  const rows = loops.map((_, i) => Float64Array.from(columns.flatMap(c => c.column.controls[i]!.flat())));
  // (w x)' = w x' with the weights at rest.
  const slope = (row: Float64Array, e: EndSlope | undefined) => e && Float64Array.from(row, (_, k) => {
    const h = row.subarray(k - k % 4, k - k % 4 + 4);
    return k % 4 < 3 ? h[3]! * e.along[k % 4 as 0 | 1 | 2] * (e.strength + dot(sub(cartesian(h), e.centre), e.lead)) : 0;
  });
  return { columns, width, closed: along.closed, base: { v: along.v, rows, slopes: along.ruled ? [] : along.closed ? closedSplineSlopes(along.v, rows) : splineSlopes(along.v, rows, slope(rows[0]!, along.start), slope(rows.at(-1)!, along.end)), ruled: along.ruled } };
}

/** How the rails move the cross-section at v (`before`: as a join of a rail is reached). */
interface Guide { move(v: number, row: Float64Array, before: boolean, skin: Skin, hole: boolean): Float64Array; zones: number[]; creases: number[]; check(at: (v: number) => Float64Array): void }
function guideOf(sections: readonly Section[], rails: readonly Rail[], outer: Skin, v: number[]): Guide {
  const first = rails.map((_, run) => outer.columns.find(c => c.run === run)!.offset);
  const slopes = rails.map(r => monotoneSlopes(v, r.at));
  const reach = (j: number, x: number) => { let i = 0; while (i < v.length - 2 && x > v[i + 1]!) i++; const r = rails[j]!; return hermite(v[i]!, v[i + 1]!, [r.at[i]!], [r.at[i + 1]!], [slopes[j]![i]!], [slopes[j]![i + 1]!], x)[0]!; };
  // A rail may pass an outline within RAIL_GAP: the sections keep their places, and the rail is led there.
  const off = rails.map(r => r.at.map((s, i) => sub(r.points[i]!, r.curve.at(s).point)));
  const target = (j: number, x: number, before: boolean): P3 => {
    let i = 0;
    while (i < v.length - 2 && x > v[i + 1]!) i++;
    return add(rails[j]!.curve.at(reach(j, x), before).point, lerp(off[j]![i]!, off[j]![i + 1]!, (x - v[i]!) / (v[i + 1]! - v[i]!)));
  };
  // Joins of the rails, as loft parameters: the fit breaks there, and a corner is a crease of the skin.
  const joins = rails.flatMap((r, j) => r.curve.joins.filter(q => q.at > r.at[0]! + 1e-9 && q.at < r.at.at(-1)! - 1e-9).map(q => {
    let lo = 0, hi = 1;
    for (let b = 0; b < 60; b++) { const m = (lo + hi) / 2; if (reach(j, m) < q.at) lo = m; else hi = m; }
    const at = (lo + hi) / 2;
    return { v: v.find(x => Math.abs(x - at) < 1e-9) ?? at, crease: q.turn > CORNER };
  }));
  const distinct = (list: number[]) => list.sort((a, b) => a - b).filter((x, i, a) => i === 0 || x > a[i - 1]! + 1e-9);
  const centres: Base = { v, rows: sections.map(s => Float64Array.from(s.centre)), slopes: [], ruled: true };
  const normals: Base = { v, rows: sections.map((s, i) => { const d = sub(sections[Math.min(i + 1, sections.length - 1)]!.centre, sections[Math.max(0, i - 1)]!.centre); return Float64Array.from(mul(s.frame.n, Math.sign(dot(s.frame.n, d)) || 1)); }), slopes: [], ruled: true };
  for (const b of [centres, normals]) { b.slopes = splineSlopes(v, b.rows); b.ruled = false; }
  const spread = needsSpread(rails) ? spreadOf(outer, first) : undefined;
  const move: Guide['move'] = (x, row, before, skin, hole) => {
    const base = skin === outer ? row : baseAt(outer.base, x), from = first.map(f => cartesian(base.subarray(4 * f, 4 * f + 4))), to = rails.map((_, j) => target(j, x, before));
    const c = [...baseAt(centres, x)] as P3, n = unit([...baseAt(normals, x)] as P3), e1 = unit(add(sections[0]!.frame.x, n, -dot(sections[0]!.frame.x, n))), map = railMap(from, to, c, e1, cross(n, e1), !spread);
    const out = new Float64Array(row.length), points = Array.from({ length: row.length / 4 }, (_, k) => cartesian(row.subarray(4 * k, 4 * k + 4))), moved = points.map(map);
    if (spread && !hole) addSpread(outer, spread, from.map((p, j) => sub(to[j]!, map(p))), points, moved);
    moved.forEach((p, k) => out.set(homogeneous(p, row[4 * k + 3]!), 4 * k));
    return out;
  };
  const check: Guide['check'] = at => {
    for (let i = 0; i <= 200; i++) rails.forEach((_, j) => {
      const row = at(i / 200), p = cartesian(row.subarray(4 * first[j]!, 4 * first[j]! + 4)), miss = dist(p, target(j, i / 200, false));
      if (miss > 1e-4) failure(`The loft leaves rail ${j + 1} by ${+miss.toPrecision(3)} mm. Use a smoother rail, or add a section.`);
    });
  };
  return { move, check, zones: distinct([...v, ...joins.map(j => j.v)]), creases: distinct(joins.filter(j => j.crease).map(j => j.v)) };
}

function spreadOf(skin: Skin, first: readonly number[]): Spread {
  const s = new Array<number>(skin.width).fill(0), rows = skin.base.rows;
  for (const row of rows) {
    let l = 0, last: P3 | undefined;
    for (let k = 0; k < skin.width; k++) { const p = cartesian(row.subarray(4 * k, 4 * k + 4)); if (last) l += dist(last, p); last = p; s[k]! += l / rows.length; }
  }
  const row = rows[0]!, p = (k: number) => cartesian(row.subarray(4 * k, 4 * k + 4)), n = skin.width;
  const smooth = first.map(f => { const before = f ? f : n; return turnBetween(sub(p(before - 1), p(before - 2)), sub(p(f + 1), p(f))) < 1e-3; });
  return { s, rail: first.map(f => s[f]!), total: s[n - 1]!, smooth };
}
function addSpread(skin: Skin, spread: Spread, rest: readonly P3[], points: readonly P3[], moved: P3[]): void {
  for (const { column, run, offset } of skin.columns) {
    const at = spreadAt(spread, rest, run), p = column.degree, count = column.controls[0]!.length;
    for (let k = 0; k < count; k++) {
      const i = offset + k, r = k % p;
      // Beside a joint a control point follows the joint's slope, so that a smooth outline stays smooth.
      const joint = r === 1 ? i - 1 : r === p - 1 ? i + 1 : i, [value, slope] = at(spread.s[joint]!);
      moved[i] = add(add(moved[i]!, value), slope, joint === i ? 0 : Math.sign(i - joint) * dist(points[i]!, points[joint]!));
    }
  }
}

/** Nodes along the loft with every control point's place and slope there: a cubic between neighbours. */
interface Strip { nodes: number[]; rows: Float64Array[]; left: Float64Array[]; right: Float64Array[] }
const stripAt = (s: Strip, v: number): Float64Array => { let i = 0; while (i < s.nodes.length - 2 && v > s.nodes[i + 1]!) i++; return hermite(s.nodes[i]!, s.nodes[i + 1]!, s.rows[i]!, s.rows[i + 1]!, s.right[i]!, s.left[i + 1]!, v); };

function stripsOf(skin: Skin, guide: Guide | undefined, hole: boolean): Strip[] {
  const { base } = skin;
  if (!guide) {
    if (!base.ruled) return [{ nodes: base.v, rows: base.rows, left: base.slopes, right: base.slopes }];
    return base.v.slice(1).map((b, i) => { const rows = [base.rows[i]!, base.rows[i + 1]!], d = rows[0]!.map((x, k) => (rows[1]![k]! - x) / (b - base.v[i]!)); return { nodes: [base.v[i]!, b], rows, left: [d, d], right: [d, d] }; });
  }
  const strips: Strip[] = [];
  let open: Strip | undefined;
  guide.zones.slice(1).forEach((b, z) => {
    const a = guide.zones[z]!, zone = fitZone(v => guide.move(v, baseAt(base, v), v === b, skin, hole), a, b);
    if (!open || guide.creases.includes(a)) { open = zone; strips.push(open); return; }
    // The slope runs on over a join that is no corner: one value for both sides.
    const meet = open.left.at(-1)!.map((x, k) => (x + zone.right[0]![k]!) / 2);
    open.left[open.left.length - 1] = meet; zone.right = [meet, ...zone.right.slice(1)];
    open.nodes.push(...zone.nodes.slice(1)); open.rows.push(...zone.rows.slice(1)); open.left.push(...zone.left.slice(1));
    open.right[open.right.length - 1] = zone.right[0]!; open.right.push(...zone.right.slice(1));
  });
  return strips;
}
/** Cubic spline through f on [a, b], with nodes added until it is within FIT halfway between them. */
function fitZone(f: (v: number) => Float64Array, a: number, b: number): Strip {
  // One-sided differences of fourth order at the ends: a rail may bend abruptly beyond them.
  const h = (b - a) * 1e-3, edge = (at: number, s: number) => { const r = [0, 1, 2, 3, 4].map(i => f(at + s * i * h)); return r[0]!.map((x, k) => s * (-25 * x + 48 * r[1]![k]! - 36 * r[2]![k]! + 16 * r[3]![k]! - 3 * r[4]![k]!) / (12 * h)); };
  const d0 = edge(a, 1), d1 = edge(b, -1);
  let n = 4, rows = Array.from({ length: n + 1 }, (_, i) => f(i === n ? b : a + (b - a) * i / n));
  for (;;) {
    const nodes = rows.map((_, i) => i === n ? b : a + (b - a) * i / n), slopes = splineSlopes(nodes, rows, d0, d1), strip: Strip = { nodes, rows, left: [...slopes], right: [...slopes] };
    const middle = nodes.slice(1).map((x, i) => f((x + nodes[i]!) / 2));
    const off = Math.max(...middle.map((m, i) => { const g = stripAt(strip, (nodes[i]! + nodes[i + 1]!) / 2); let far = 0; for (let k = 0; k < m.length; k += 4) far = Math.max(far, dist(cartesian(m.subarray(k, k + 4)), cartesian(g.subarray(k, k + 4)))); return far; }));
    if (off <= FIT) return strip;
    if (n >= 256) return failure(`The loft cannot follow its rails closely enough (${+off.toPrecision(2)} mm off). Use smoother rails, or add a section where they turn sharply.`);
    rows = rows.flatMap((r, i) => i < n ? [r, middle[i]!] : [r]); n *= 2;
  }
}

/** Sew the skin and its two ends into a solid; its volume from the surfaces themselves. */
function build(sm: Smlib, skin: Skin, sections: readonly Section[], guide: Guide | undefined, hole = false): { part: Part; volume: number } {
  const strips = stripsOf(skin, guide, hole), origin = sections[0]!.centre, sheets: Shell[] = [];
  if (guide && !hole) guide.check(v => stripAt(strips.find(s => v <= s.nodes.at(-1)!) ?? strips.at(-1)!, v));
  let volume = 0;
  const ends: Edge[][] = [[], []];
  for (const strip of strips) for (const { column, offset } of skin.columns) {
    // The cubic pieces along the loft as a NURBS with double knots (its slope runs on).
    const across = Array.from({ length: column.controls[0]!.length }, (_, k): H4[] => {
      const h = (i: number) => strip.nodes[i + 1]! - strip.nodes[i]!, get = (rows: Float64Array[], i: number, c: number) => rows[i]![4 * (offset + k) + c]!, at = (i: number, d: Float64Array[], s: number): H4 => [0, 1, 2, 3].map(c => get(strip.rows, i, c) + s * get(d, i, c)) as H4;
      const out: H4[] = [at(0, strip.right, 0)];
      for (let i = 0; i < strip.nodes.length - 1; i++) out.push(at(i, strip.right, h(i) / 3), at(i + 1, strip.left, -h(i) / 3));
      out.push(at(strip.nodes.length - 1, strip.left, 0));
      return out;
    });
    if (across.some(row => row.some(p => !(p[3] > 1e-6)))) failure('The loft sections are too different to run smoothly into each other. Add a section between them.');
    const knotsV = [strip.nodes[0]!, strip.nodes[0]!, ...strip.nodes.flatMap(x => [x, x]), strip.nodes.at(-1)!, strip.nodes.at(-1)!], p = column.degree;
    for (const [from, to] of smoothParts(column, across)) {
      const rows = across.slice(from * p, to * p + 1), breaks = column.breaks.slice(from, to + 1), knotsU = [breaks[0]!, ...breaks.flatMap(x => Array<number>(p).fill(x)), breaks.at(-1)!];
      const rational = rows.some(r => r.some(q => Math.abs(q[3] - 1) > 1e-12));
      sheets.push(sm.Shell.fromNurbs({ degrees: [p, 3], knots: [knotsU, knotsV], points: rows.map(r => r.map(cartesian)), weights: rational ? rows.map(r => r.map(q => q[3])) : null }));
      volume += fluxOf(rows, p, to - from, strip.nodes, origin);
      const border = (at: 0 | -1) => sm.Edge.fromNurbs({ degree: p, knots: knotsU, points: rows.map(r => cartesian(r.at(at)!)), weights: rational ? rows.map(r => r.at(at)![3]) : null });
      if (skin.closed) continue;
      if (strip === strips[0]) ends[0]!.push(border(0));
      if (strip === strips.at(-1)) ends[1]!.push(border(-1));
    }
  }
  volume = Math.abs(skin.closed ? volume : volume + endFlux(skin, strips[0]!.rows[0]!, origin, -1) + endFlux(skin, strips.at(-1)!.rows.at(-1)!, origin, 1));
  const body = sm.stitch(...sheets, ...(skin.closed ? [] : ends.map(e => sm.makeFace(new sm.Wire(e))))) as unknown;
  if (!(body instanceof sm.Part)) return failure('The loft does not close around a volume. Check that its sections and rails do not cross.');
  return { part: body, volume };
}

/** Where a column must be cut into faces of their own: at joints where the skin has a crease. */
function smoothParts(column: Column, across: readonly H4[][]): [number, number][] {
  const p = column.degree, count = column.breaks.length - 1, cuts = [0];
  for (let j = 1; j < count; j++) {
    const crease = across[0]!.some((_, i) => { const [a, b, c] = [across[j * p - 1]![i]!, across[j * p]![i]!, across[j * p + 1]![i]!].map(cartesian) as [P3, P3, P3]; return turnBetween(sub(b, a), sub(c, b)) > 1e-6; });
    if (crease) cuts.push(j);
  }
  return [...cuts.map((c, i): [number, number] => [c, cuts[i + 1] ?? count])];
}

/** A third of the flux of (x - origin) through a strip (its share of the volume), by Gauss's rule. */
function fluxOf(rows: readonly H4[][], p: number, spansU: number, along: readonly number[], origin: P3): number {
  let sum = 0;
  const spansV = along.length - 1;
  // Bezier control points along the loft: the double knots leave out the nodes, which lie between their
  // neighbours as the lengths of the two pieces are.
  const nodes = rows.map(r => {
    const out: H4[][] = [];
    let start = r[0]!;
    for (let i = 0; i < spansV; i++) {
      const a = r[1 + 2 * i]!, b = r[2 + 2 * i]!, next = r[3 + 2 * i]!, h0 = along[i + 1]! - along[i]!, h1 = (along[i + 2] ?? 0) - along[i + 1]!;
      const end = i === spansV - 1 ? next : b.map((x, c) => (x * h1 + next[c]! * h0) / (h0 + h1)) as H4;
      out.push([start, a, b, end]); start = end;
    }
    return out;
  });
  for (let j = 0; j < spansV; j++) for (let i = 0; i < spansU; i++) {
    const patch = nodes.slice(i * p, i * p + p + 1).map(r => r[j]!);
    for (const half of [0, 0.5]) for (const [y0, wy] of GAUSS5) {
      const y = half + y0 / 2, row = patch.map(r => bezierHomogeneous(r, y)), curve = row.map(r => r[0]), rate = row.map(r => r[1]);
      for (const halfX of [0, 0.5]) for (const [x0, wx] of GAUSS5) {
        const x = halfX + x0 / 2, [q, du] = bezierAt(curve, x), dh = bezierHomogeneous(rate, x)[0], w = bezierHomogeneous(curve, x)[0][3];
        const dv = [0, 1, 2].map(c => (dh[c]! - dh[3] * q[c]!) / w) as P3;
        sum += wx * wy / 4 * dot(sub(q, origin), cross(du, dv)) / 3;
      }
    }
  }
  return sum;
}
/** A homogeneous Bezier curve and its derivative. */
function bezierHomogeneous(b: readonly H4[], t: number): [H4, H4] {
  let row = [...b], d: H4 = [0, 0, 0, 0];
  const n = b.length - 1;
  for (let r = n; r > 0; r--) {
    if (r === 1) d = [0, 1, 2, 3].map(k => n * (row[1]![k]! - row[0]![k]!)) as H4;
    row = row.slice(1).map((q, i) => [0, 1, 2, 3].map(k => row[i]![k]! + (q[k]! - row[i]![k]!) * t) as H4);
  }
  return [row[0]!, d];
}
/** The same for a planar end, from its border: the area vector dotted with a point of the plane. */
function endFlux(skin: Skin, row: Float64Array, origin: P3, side: 1 | -1): number {
  let area: P3 = [0, 0, 0];
  const point = cartesian(row.subarray(0, 4));
  for (const { column, offset } of skin.columns) for (let s = 0; s < column.breaks.length - 1; s++) {
    const b = Array.from({ length: column.degree + 1 }, (_, k) => [...row.subarray(4 * (offset + s * column.degree + k), 4 * (offset + s * column.degree + k) + 4)] as unknown as H4);
    for (const half of [0, 0.5]) for (const [x, w] of GAUSS5) { const [q, d] = bezierAt(b, half + x / 2); area = add(area, cross(sub(q, point), d), w / 4); }
  }
  return side * dot(area, sub(point, origin)) / 3;
}
