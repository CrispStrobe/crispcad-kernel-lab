// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Space curves (lines, arcs, splines, NURBS and the edges of bodies) for rails and for the borders of
// surfaces, and the sweep along them.
import type { BodyEdges, CurvePath, CurveSegment, CurveSource, ExactProfile, ExactSolid, HelixPath, HelixShape, NurbsCurveData, SweepOptions, Vec3 } from './exact-kernel.ts';
import { bodyOf, call, sketchOf, vec, type Ctx, type Edge, type Smlib, type Wire } from './smlib-context.ts';
import { ArcCurve, chainAt, chainOf, dist, reversedChain, xyz, type Chain } from './nurbs-math.ts';
import { checkSweep } from './sweep-check.ts';
import { edgesAt } from './topology.ts';
import { finite, invalid, point, positive, unitVector } from './validate.ts';

type P3 = [number, number, number];
/** The largest distance at which a NURBS curve still starts at the end of the piece before. */
const JOIN = 1e-6;

/** An interpolating cubic through `from` and `through`, with end tangents where given. */
export function splineEdge(sm: Smlib, from: P3, through: readonly P3[], tangents: readonly (P3 | undefined)[]): Edge {
  const [start, end] = tangents;
  return start || end ? sm.Spline([from, ...through], { tangents: [start ?? null, end ?? null] }) : sm.Spline(from, ...through);
}

/** Knots: one per control point plus degree + 1, not decreasing, the ends repeated (clamped). */
export function checkKnots(what: string, knots: readonly number[], count: number, degree: number): void {
  if (!Number.isInteger(degree) || degree < 1 || degree > 32) invalid(`${what}: the degree must be a whole number from 1 to 32.`);
  if (!Array.isArray(knots) || knots.length !== count + degree + 1) invalid(`${what}: ${count} control points of degree ${degree} need ${count + degree + 1} knots.`);
  finite(`${what} knots`, ...knots);
  if (knots.some((k, i) => i > 0 && k < knots[i - 1]!)) invalid(`${what}: the knots must not decrease.`);
}

/** A NURBS curve as an edge; it must run from `from`, and end at its last control point. */
export function nurbsEdge(sm: Smlib, from: P3, data: NurbsCurveData): Edge {
  const points = data.points.map(p => point('NURBS point', p));
  checkKnots('A NURBS curve', data.knots, points.length, data.degree);
  if (data.weights) {
    if (data.weights.length !== points.length) invalid('A NURBS curve needs one weight per control point.');
    positive('NURBS weights', ...data.weights);
  }
  const edge = sm.Edge.fromNurbs({ degree: data.degree, knots: [...data.knots], points: points.map(vec), weights: data.weights ? [...data.weights] : null });
  const start = edge.pointAt(0), end = edge.pointAt(1), last = points.at(-1)!;
  if (Math.hypot(start.x - from[0], start.y - from[1], start.z - from[2]) > JOIN) invalid('A NURBS curve must start where the path before it ends.');
  if (Math.hypot(end.x - last[0], end.y - last[1], end.z - last[2]) > JOIN) invalid('A NURBS curve must end at its last control point (repeat the end knots degree + 1 times).');
  return edge;
}

function segmentEdge(sm: Smlib, from: P3, s: CurveSegment): { edge: Edge; to: P3 } {
  if (s.kind === 'line') { const to = vec(point('Curve point', s.to)); return { edge: sm.Line(from, to), to }; }
  if (s.kind === 'arc') { const to = vec(point('Curve point', s.to)); return { edge: sm.ThreePointArc(from, vec(point('Arc point', s.via)), to), to }; }
  if (s.kind === 'spline') {
    if (!Array.isArray(s.through) || !s.through.length) invalid('A spline needs at least one point.');
    const through = s.through.map(p => vec(point('Spline point', p)));
    const tangents = [s.startTangent, s.endTangent].map(t => t && unitVector('Spline tangent', t));
    return { edge: splineEdge(sm, from, through, tangents), to: through.at(-1)! };
  }
  if (s.kind === 'nurbs') {
    if (!s.curve?.points?.length) invalid('A NURBS curve needs control points.');
    return { edge: nurbsEdge(sm, from, s.curve), to: vec(s.curve.points.at(-1)!) };
  }
  return invalid(`Unknown curve segment kind '${(s as { kind: string }).kind}'.`);
}

function pathEdges(sm: Smlib, path: CurvePath): Edge[] {
  if (!Array.isArray(path.segments) || !path.segments.length) invalid('A curve needs at least one segment.');
  let at: P3 = vec(point('Curve start', path.start));
  return path.segments.map(s => { const { edge, to } = segmentEdge(sm, at, s); at = to; return edge; });
}

const isBodyEdges = (c: CurveSource): c is BodyEdges => !!c && typeof c === 'object' && 'edgeIndices' in c;
/** The edges of a curve source, in order. */
export function curveEdges(sm: Smlib, source: CurveSource): Edge[] {
  if (!source || typeof source !== 'object') invalid('A curve is { start, segments } or { body, edgeIndices }.');
  if (!isBodyEdges(source)) return pathEdges(sm, source);
  try { return edgesAt(bodyOf(source.body), source.edgeIndices); } catch (error) { if (error instanceof RangeError) return invalid(error.message); throw error; }
}
/** A curve source as one edge, or as a wire where it has several. */
export function curveOf(sm: Smlib, source: CurveSource): Edge | Wire {
  const edges = curveEdges(sm, source);
  return edges.length === 1 ? edges[0]! : new sm.Wire(edges);
}

/** A curve source's edges as one rail, end to end. */
export function railCurve(edges: readonly Edge[], name: string): ArcCurve {
  const chains = edges.map(e => { const n = e.nurbs(); return chainOf(n.degree, [...n.knots], n.points.map(xyz), n.weights ? [...n.weights] : null); });
  const ends = (c: Chain): [P3, P3] => [chainAt(c, 0), chainAt(c, 1)];
  // Edges of a body come in the order they are chosen and may run either way: chain them.
  const left = [...chains], out: Chain[] = [left.shift()!];
  while (left.length) {
    const tail = ends(out.at(-1)!)[1], head = ends(out[0]!)[0];
    let k = -1, how = 0;
    left.forEach((c, i) => { const [a, b] = ends(c); [dist(a, tail), dist(b, tail), dist(b, head), dist(a, head)].forEach((d, m) => { if (k < 0 && d < 1e-6) { k = i; how = m; } }); });
    if (k < 0) invalid(`The pieces of ${name} do not join end to end.`);
    const next = left.splice(k, 1)[0]!;
    if (how < 2) out.push(how ? reversedChain(next) : next); else out.unshift(how === 3 ? reversedChain(next) : next);
  }
  return new ArcCurve(out.flatMap(c => c.segments));
}

function scaleLaw(scale: SweepOptions['scale']): [number, number] | [number, number][] | null {
  if (scale === undefined) return null;
  if (!Array.isArray(scale) || scale.length < 2) return invalid('The sweep scale must be [start, end] or [fraction, scale] pairs.');
  if (!Array.isArray(scale[0])) {
    if (scale.length !== 2) invalid('The sweep scale must be [start, end] or [fraction, scale] pairs.');
    positive('Sweep scale', ...scale as [number, number]);
    return [...scale] as [number, number];
  }
  const pairs = scale as readonly (readonly [number, number])[];
  for (const [t, s] of pairs) { finite('Sweep scale fraction', t); if (t < 0 || t > 1) invalid('Sweep scale fractions run from 0 to 1.'); positive('Sweep scale', s); }
  if (pairs.some(([t], i) => i > 0 && t <= pairs[i - 1]![0])) invalid('Sweep scale fractions must increase.');
  return pairs.map(([t, s]): [number, number] => [t, s]);
}

/** SweepOptions as smlibwasm takes them. */
function sweepOptions(options: SweepOptions): Record<string, unknown> {
  const { up, twist, anchor, orient, corners } = options, out: Record<string, unknown> = {};
  if (up === 'fixed') out.translational = true;
  else if (up === 'frenet') out.up = 'frenet';
  else if (up !== undefined) out.up = unitVector('Sweep up direction', up);
  if (twist !== undefined) { finite('Sweep twist', twist); out.twist = twist; }
  const scale = scaleLaw(options.scale);
  if (scale) out.scale = scale;
  // Profiles lie in XY; smlibwasm's own 'origin' is the middle of a centred or aligned shape.
  if (anchor === 'origin') out.anchor = [0, 0, 0];
  else if (anchor === 'centre') out.anchor = 'center';
  else if (anchor !== undefined) {
    if (!Array.isArray(anchor) || anchor.length !== 2) invalid("The sweep anchor must be 'centre', 'origin' or a 2D point.");
    finite('Sweep anchor', ...anchor); out.anchor = [anchor[0], anchor[1], 0];
  }
  if (orient !== undefined) out.orient = orient;
  if (corners !== undefined && corners !== 'mitre' && corners !== 'pieces') invalid("Sweep corners must be 'mitre' or 'pieces'.");
  if (corners !== undefined) out.sharpCorners = corners === 'mitre';
  return out;
}

function helixEdge(sm: Smlib, h: HelixShape): Edge {
  if (!h || typeof h !== 'object') return invalid('A helix is { radius, pitch, turns }.');
  positive('Helix radius, pitch and turns', h.radius, h.pitch, h.turns);
  if (h.endRadius !== undefined) positive('Helix end radius', h.endRadius);
  if (h.turns > 1000) invalid('A helix takes at most 1,000 turns.');
  const center = vec(h.origin === undefined ? [0, 0, 0] : point('Helix origin', h.origin)), direction = h.axis === undefined ? [0, 0, 1] as P3 : unitVector('Helix axis', h.axis);
  return sm.Helix(h.pitch, h.pitch * h.turns, h.radius, { center, direction, endRadius: h.endRadius ?? null, leftHanded: !!h.leftHanded });
}

type Rail = readonly Vec3[] | CurvePath | HelixPath;
const isPolyline = (rail: Rail): rail is readonly Vec3[] => Array.isArray(rail);
const isHelix = (rail: Rail): rail is HelixPath => 'helix' in rail;
/** Rails with free curves are checked unless told not to; lines and arcs only when asked (as before 0.1.23). */
const checkedByDefault = (rail: Rail): boolean => !isPolyline(rail) && (isHelix(rail) || rail.segments.some(s => s.kind === 'spline' || s.kind === 'nurbs'));
export function sweepAlong({ sm, solid }: Ctx, profile: ExactProfile, rail: Rail, options: SweepOptions): ExactSolid {
  if (isPolyline(rail)) {
    if (rail.length < 2) invalid('A sweep rail needs at least two points.');
    for (const q of rail) finite('Sweep rail points', ...q);
  } else if (!rail || typeof rail !== 'object') invalid('A sweep rail is a list of points, { start, segments } or { helix }.');
  const given = sweepOptions(options), { check = checkedByDefault(rail) } = options;
  if (typeof check !== 'boolean') invalid('The sweep check option must be true or false.');
  return call('sweep', () => sm.scope(() => {
    const path = !isPolyline(rail) ? isHelix(rail) ? helixEdge(sm, rail.helix) : curveOf(sm, rail) : rail.length === 2 ? sm.Line(vec(rail[0]!), vec(rail[1]!)) : sm.Polyline(rail.map(vec));
    const sketch = sketchOf(profile);
    if (!check) return solid('sweep', sm.sweep(sketch, path, given));
    // (a helix carries the profile at a fixed attitude to its axis unless told otherwise)
    const up = options.up ?? (!isPolyline(rail) && isHelix(rail) ? rail.helix.axis ?? [0, 0, 1] : undefined);
    const verify = checkSweep(sm, sketch, railCurve(path instanceof sm.Edge ? [path] : [...path.edges()], 'the path'), { ...options, up });
    const swept = sm.sweep(sketch, path, given);
    if (swept instanceof sm.Part) verify(swept);
    return solid('sweep', swept);
  }));
}
