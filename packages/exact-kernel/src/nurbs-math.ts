// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// The curve arithmetic of guided lofts and checked sweeps: rational Bezier chains (split, degree
// raised, brought to a common form), arc length, and cubic interpolation. Textbook methods, no kernel.

export type P3 = [number, number, number];
/** A control point times its weight, and the weight. */
export type H4 = [number, number, number, number];
/** One rational Bezier segment. */
export type Bezier = H4[];

export const add = (a: P3, b: P3, s = 1): P3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: P3, s: number): P3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: P3, b: P3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: P3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: P3, b: P3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const unit = (a: P3): P3 => mul(a, 1 / norm(a));
export const lerp = (a: P3, b: P3, t: number): P3 => add(mul(a, 1 - t), b, t);
export const xyz = (v: { x: number; y: number; z: number }): P3 => [v.x, v.y, v.z];
/** `v` turned about the unit axis `k` by `angle` (radians). */
export function rotateAbout(v: P3, k: P3, angle: number): P3 {
  const c = Math.cos(angle);
  return add(add(mul(v, c), cross(k, v), Math.sin(angle)), k, dot(k, v) * (1 - c));
}

export const homogeneous = (p: P3, w = 1): H4 => [p[0] * w, p[1] * w, p[2] * w, w];
export const cartesian = (h: ArrayLike<number>): P3 => [h[0]! / h[3]!, h[1]! / h[3]!, h[2]! / h[3]!];
const mix = (a: H4, b: H4, t: number): H4 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];

function splitBezier(b: Bezier, t: number): [Bezier, Bezier] {
  const left: Bezier = [], right: Bezier = [];
  let row = b;
  while (row.length) {
    left.push(row[0]!); right.unshift(row.at(-1)!);
    row = row.slice(1).map((p, i) => mix(row[i]!, p, t));
  }
  return [left, right];
}
/** The same curve with one more control point. */
function elevate(b: Bezier): Bezier {
  const n = b.length;
  return Array.from({ length: n + 1 }, (_, i) => i === 0 ? b[0]! : i === n ? b[n - 1]! : mix(b[i]!, b[i - 1]!, i / n));
}
export function elevateTo(b: Bezier, degree: number): Bezier {
  let out = b;
  while (out.length <= degree) out = elevate(out);
  return out;
}
/** The same segment with both end weights 1 (reparametrised, the same points), so that neighbours and
 * sections blend through equal weights where they meet. */
export function standard(b: Bezier): Bezier {
  const p = b.length - 1, a = b[0]![3], z = b[p]![3];
  if (a === 1 && z === 1) return b;
  return b.map((h, i) => { const f = 1 / (a ** ((p - i) / p) * z ** (i / p)); return [h[0] * f, h[1] * f, h[2] * f, h[3] * f]; });
}

/** Point, first and second derivative of a rational Bezier segment at t. */
export function bezierAt(b: Bezier, t: number): [P3, P3, P3] {
  const p = b.length - 1;
  let row = b, second: H4 = [0, 0, 0, 0], first: H4 = [0, 0, 0, 0];
  for (let r = p; r > 0; r--) {
    if (r === 2) second = [0, 1, 2, 3].map(k => p * (p - 1) * (row[2]![k]! - 2 * row[1]![k]! + row[0]![k]!)) as H4;
    if (r === 1) first = [0, 1, 2, 3].map(k => p * (row[1]![k]! - row[0]![k]!)) as H4;
    row = row.slice(1).map((q, i) => mix(row[i]!, q, t));
  }
  const h = row[0]!, w = h[3], x = cartesian(h);
  const d1 = [0, 1, 2].map(k => (first[k]! - first[3] * x[k]!) / w) as P3;
  const d2 = [0, 1, 2].map(k => (second[k]! - 2 * first[3] * d1[k]! - second[3] * x[k]!) / w) as P3;
  return [x, d1, d2];
}

/** A curve over 0..1: Bezier segments between the parameters `breaks`. */
export interface Chain { breaks: number[]; segments: Bezier[] }

/** A NURBS curve as Bezier segments (knot insertion by blossoming each span's control points). */
export function chainOf(degree: number, knots: readonly number[], points: readonly P3[], weights: readonly number[] | null): Chain {
  const h = points.map((q, i) => homogeneous(q, weights?.[i] ?? 1));
  const lo = knots[degree]!, hi = knots[points.length]!;
  const breaks = [0], segments: Bezier[] = [];
  for (let s = degree; s < points.length; s++) {
    const a = knots[s]!, b = knots[s + 1]!;
    if (!(b - a > 1e-12 * (hi - lo))) continue;
    // The blossom at (a, ..., a, b, ..., b) is a control point of the span's Bezier form.
    segments.push(Array.from({ length: degree + 1 }, (_, j) => {
      const d = Array.from({ length: degree + 1 }, (_, i) => h[s - degree + i]!);
      for (let r = 1; r <= degree; r++) {
        const at = r <= degree - j ? a : b;
        for (let i = degree; i >= r; i--) {
          const k0 = knots[s - degree + i]!, k1 = knots[s + 1 + i - r]!;
          d[i] = mix(d[i - 1]!, d[i]!, (at - k0) / (k1 - k0));
        }
      }
      return d[degree]!;
    }));
    breaks.push((b - lo) / (hi - lo));
  }
  breaks[breaks.length - 1] = 1;
  return { breaks, segments };
}
/** Where parameter t lies: the segment and the parameter in it. */
function locate(c: Chain, t: number): [number, number] {
  let i = 0;
  while (i < c.segments.length - 1 && t >= c.breaks[i + 1]!) i++;
  return [i, Math.max(0, Math.min(1, (t - c.breaks[i]!) / (c.breaks[i + 1]! - c.breaks[i]!)))];
}
export function chainAt(c: Chain, t: number): P3 { const [i, u] = locate(c, t); return bezierAt(c.segments[i]!, u)[0]; }
/** The chain with a break at every one of `at` (0..1, ascending). */
export function refine(c: Chain, at: readonly number[], tol = 1e-9): Chain {
  const breaks = [...c.breaks], segments = [...c.segments];
  for (const t of at) {
    if (breaks.some(b => Math.abs(b - t) <= tol)) continue;
    const i = breaks.findIndex(b => b > t) - 1;
    segments.splice(i, 1, ...splitBezier(segments[i]!, (t - breaks[i]!) / (breaks[i + 1]! - breaks[i]!)));
    breaks.splice(i + 1, 0, t);
  }
  return { breaks, segments };
}
/** The part of a chain between two parameters, over 0..1 again. */
export function chainPart(c: Chain, a: number, b: number): Chain {
  const cut = refine(c, [a, b].filter(t => t > 1e-9 && t < 1 - 1e-9)), near = (t: number) => cut.breaks.findIndex(x => Math.abs(x - t) <= 2e-9);
  const i = near(a), j = near(b), from = cut.breaks[i]!, to = cut.breaks[j]!;
  return { breaks: cut.breaks.slice(i, j + 1).map(x => (x - from) / (to - from)), segments: cut.segments.slice(i, j) };
}
export const reversedChain = (c: Chain): Chain => ({ breaks: c.breaks.map(b => 1 - b).reverse(), segments: c.segments.map(s => [...s].reverse()).reverse() });

/** Gauss-Legendre nodes and weights on 0..1. */
export const GAUSS5: readonly (readonly [number, number])[] = (() => {
  const a = Math.sqrt(5 - 2 * Math.sqrt(10 / 7)) / 3, b = Math.sqrt(5 + 2 * Math.sqrt(10 / 7)) / 3;
  const wa = (322 + 13 * Math.sqrt(70)) / 900, wb = (322 - 13 * Math.sqrt(70)) / 900;
  return ([[-b, wb], [-a, wa], [0, 128 / 225], [a, wa], [b, wb]] as const).map(([x, w]) => [(1 + x) / 2, w / 2] as const);
})();

/** A space curve of Bezier segments measured by its length. */
export class ArcCurve {
  readonly length: number;
  /** Lengths at which pieces join, with the angle (radians) the direction turns there. */
  readonly joins: { at: number; turn: number }[] = [];
  private readonly cells: { segment: Bezier; t0: number; t1: number; s0: number; s1: number }[] = [];
  private readonly segments: readonly Bezier[];
  constructor(segments: readonly Bezier[]) {
    this.segments = segments;
    const CELLS = 24;
    let s = 0;
    segments.forEach((segment, i) => {
      if (i) this.joins.push({ at: s, turn: turnBetween(bezierAt(segments[i - 1]!, 1)[1], bezierAt(segment, 0)[1]) });
      for (let c = 0; c < CELLS; c++) {
        const t0 = c / CELLS, t1 = (c + 1) / CELLS, l = partLength(segment, t0, t1);
        this.cells.push({ segment, t0, t1, s0: s, s1: s + l });
        s += l;
      }
    });
    this.length = s;
  }
  reversed(): ArcCurve { return new ArcCurve(this.segments.map(b => [...b].reverse()).reverse()); }
  /** Points along the curve, `n` (even) steps per segment, each with its share `ds` of the length (Simpson's
   * rule); the first point of a segment carries the turn (radians) from the segment before. */
  *walk(n: number): Generator<{ s: number; ds: number; turn: number; first: boolean; point: P3; tangent: P3; curvature: P3 }> {
    let s = 0;
    for (let j = 0; j < this.segments.length; j++) {
      const b = this.segments[j]!;
      for (let i = 0; i <= n; i++) {
        if (i) s += partLength(b, (i - 1) / n, i / n);
        const { speed, ...rest } = geometryAt(b, i / n);
        yield { s, ds: speed * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) / (3 * n), turn: i || !j ? 0 : this.joins[j - 1]!.turn, first: i === 0, ...rest };
      }
    }
  }
  /** Point, unit tangent and curvature vector at length s; `before`: as a join is reached. */
  at(s: number, before = false): { point: P3; tangent: P3; curvature: P3 } {
    let lo = 0, hi = this.cells.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (before ? this.cells[m]!.s1 >= s : this.cells[m]!.s1 > s) hi = m; else lo = m + 1; }
    const { segment, t0, t1, s0, s1 } = this.cells[lo]!, want = Math.max(0, Math.min(s1 - s0, s - s0));
    let t = t0 + (t1 - t0) * want / (s1 - s0);
    for (let i = 0; i < 8; i++) {
      const step = (partLength(segment, t0, t) - want) / (norm(bezierAt(segment, t)[1]) || 1);
      t = Math.max(t0, Math.min(t1, t - step));
      if (Math.abs(step) < 1e-15) break;
    }
    const { point, tangent, curvature } = geometryAt(segment, t);
    return { point, tangent, curvature };
  }
}
function geometryAt(b: Bezier, t: number): { point: P3; tangent: P3; curvature: P3; speed: number } {
  const [point, d1, d2] = bezierAt(b, t), speed = norm(d1), tangent = mul(d1, 1 / speed);
  return { point, tangent, curvature: mul(add(d2, tangent, -dot(d2, tangent)), 1 / (speed * speed)), speed };
}
function partLength(b: Bezier, t0: number, t1: number): number {
  let s = 0;
  for (const [x, w] of GAUSS5) s += w * norm(bezierAt(b, t0 + (t1 - t0) * x)[1]);
  return s * (t1 - t0);
}
export const turnBetween = (a: P3, b: P3): number => Math.atan2(norm(cross(a, b)), dot(a, b));

/** Slopes of the cubic spline that closes: its last place is its first, and it runs on there with the same
 * slope and curvature. Both depend on that slope linearly, so two splines settle it. */
export function closedSplineSlopes(x: readonly number[], y: readonly Float64Array[]): Float64Array[] {
  const last = x.length - 1, m = y[0]!.length, h0 = x[1]! - x[0]!, h1 = x[last]! - x[last - 1]!;
  const jump = (start: Float64Array) => {
    const d = splineSlopes(x, y, start, start);
    return start.map((_, k) => (6 * (y[1]![k]! - y[0]![k]!) / h0 - 4 * d[0]![k]! - 2 * d[1]![k]!) / h0 - (2 * d[last - 1]![k]! + 4 * d[last]![k]! - 6 * (y[last]![k]! - y[last - 1]![k]!) / h1) / h1);
  };
  const none = jump(new Float64Array(m)), one = jump(new Float64Array(m).fill(1)), start = none.map((f, k) => f / (f - one[k]!));
  return splineSlopes(x, y, start, start);
}
/** Derivatives at the nodes `x` of the cubic spline through `y` (one row of values per node): with the
 * derivative `start` / `end` at its ends where given, else without curvature there. */
export function splineSlopes(x: readonly number[], y: readonly Float64Array[], start?: Float64Array, end?: Float64Array): Float64Array[] {
  const n = x.length, m = y[0]!.length, h = (i: number) => x[i + 1]! - x[i]!;
  const secant = (i: number, k: number) => (y[i + 1]![k]! - y[i]![k]!) / h(i);
  // Tridiagonal system a d[i-1] + b d[i] + c d[i+1] = r, eliminated forward.
  const c: number[] = [], d: Float64Array[] = [];
  for (let i = 0; i < n; i++) {
    const given = i === 0 ? start : i === n - 1 ? end : undefined;
    let a = 0, b = 1, next = 0;
    const r = new Float64Array(m);
    if (given) r.set(given);
    else if (i === 0) { b = 2; next = 1; for (let k = 0; k < m; k++) r[k] = 3 * secant(0, k); }
    else if (i === n - 1) { a = 1; b = 2; for (let k = 0; k < m; k++) r[k] = 3 * secant(n - 2, k); }
    else {
      a = 1 / h(i - 1); next = 1 / h(i); b = 2 * (a + next);
      for (let k = 0; k < m; k++) r[k] = 3 * (secant(i - 1, k) * a + secant(i, k) * next);
    }
    const pivot = b - a * (c[i - 1] ?? 0);
    c.push(next / pivot);
    for (let k = 0; k < m; k++) r[k] = (r[k]! - a * (d[i - 1]?.[k] ?? 0)) / pivot;
    d.push(r);
  }
  for (let i = n - 2; i >= 0; i--) for (let k = 0; k < m; k++) d[i]![k]! -= c[i]! * d[i + 1]![k]!;
  return d;
}
/** The cubic with these values and slopes at the ends of [x0, x1], at x. */
export function hermite(x0: number, x1: number, y0: ArrayLike<number>, y1: ArrayLike<number>, d0: ArrayLike<number>, d1: ArrayLike<number>, x: number): Float64Array {
  const h = x1 - x0, t = (x - x0) / h, u = 1 - t, a = u * u * (1 + 2 * t), b = t * t * (1 + 2 * u), c = h * t * u * u, d = -h * t * t * u;
  return Float64Array.from({ length: y0.length }, (_, k) => a * y0[k]! + b * y1[k]! + c * d0[k]! + d * d1[k]!);
}
/** Slopes of the cubic through the data that stays between neighbouring values (Fritsch and Carlson,
 * weighted harmonic means); at the ends the secants, or with `bent` a three-point estimate held in bounds
 * (as smlibwasm's sweep scale takes them). */
export function monotoneSlopes(x: readonly number[], y: readonly number[], bent = false): number[] {
  const n = x.length, h = (i: number) => x[i + 1]! - x[i]!, s = (i: number) => (y[i + 1]! - y[i]!) / h(i);
  const end = (i: number, j: number) => {
    if (!bent || n < 3) return s(i);
    const v = ((2 * h(i) + h(j)) * s(i) - h(i) * s(j)) / (h(i) + h(j));
    return v * s(i) <= 0 ? 0 : s(i) * s(j) <= 0 && Math.abs(v) > 3 * Math.abs(s(i)) ? 3 * s(i) : v;
  };
  return x.map((_, i) => {
    if (i === 0) return end(0, 1);
    if (i === n - 1) return end(n - 2, n - 3);
    if (s(i - 1) * s(i) <= 0) return 0;
    const w1 = 2 * h(i) + h(i - 1), w2 = h(i) + 2 * h(i - 1);
    return (w1 + w2) / (w1 / s(i - 1) + w2 / s(i));
  });
}
