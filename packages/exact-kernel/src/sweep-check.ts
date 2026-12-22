// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// What a sweep should give, worked out from the path and the profile alone: whether the path bends too
// tightly for the profile, and the volume the profile sweeps out. With the profile square to the path,
// s along it, sigma the scale and m the profile's first moment about the point on the path,
//   V = integral of (sigma^2 A - sigma^3 m . k) ds        (k: the path's curvature vector),
// Pappus's theorem carried along the path. The attitude follows the same rules as smlibwasm's sweep.
import { ExactKernelError, type SweepOptions } from './exact-kernel.ts';
import { add, cross, dot, hermite, monotoneSlopes, mul, norm, rotateAbout, sub, turnBetween, unit, xyz, type ArcCurve, type P3 } from './nurbs-math.ts';
import type { Part, Sketch, Smlib } from './smlib-context.ts';
import { checkSolid } from './solid-check.ts';

/** Edges that meet at less than this angle (radians) run on smoothly. */
const CORNER = 1e-4;
const STEPS = 16;
const near = (p: P3) => `(${p.map(x => +x.toPrecision(4)).join(', ')})`;
/** The smallest rotation from one unit vector to another, applied to v. */
function carry(v: P3, from: P3, to: P3): P3 {
  const k = cross(from, to), s = norm(k);
  return s < 1e-15 ? v : rotateAbout(v, mul(k, 1 / s), Math.atan2(s, dot(from, to)));
}

/** Refuses a path the profile cannot follow; returns the check of the swept solid. */
export function checkSweep(sm: Smlib, sketch: Sketch, path: ArcCurve, options: SweepOptions): (part: Part) => void {
  const { up, twist = 0, scale, orient = true, corners } = options, fixed = up === 'fixed';
  const slab = sm.extrude(sketch, 1).massProperties(1), area = slab.volume, box = sketch.bbox();
  const anchor: P3 = options.anchor === 'origin' ? [0, 0, 0] : Array.isArray(options.anchor) ? [options.anchor[0], options.anchor[1], 0] : [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, 0];
  const flat = (p: P3): P3 => [p[0] - anchor[0], p[1] - anchor[1], 0];
  const outline = [...sketch.faces()].flatMap(f => [...f.outerWire().edges()]).flatMap(e => Array.from({ length: e.geomType === 'line' ? 1 : 24 }, (_, i) => flat(xyz(e.pointAt(i / 24)))));
  const factor = scaleAt(scale), moment = mul(flat(xyz(slab.center)), area);

  const start = path.at(0).tangent, plain = twist === 0 && scale === undefined && up === undefined;
  let normal: P3 = [0, 0, start[2] < 0 ? -1 : 1], t = start;
  // Started from -Z the profile is seen from behind: its Y is the other way round.
  const hand = normal[2];
  const settle = (v: P3): P3 => orient ? carry(v, normal, start) : v;
  // The profile's axes as they are carried along (without the twist).
  let x = settle([1, 0, 0]), y = settle([0, 1, 0]);
  normal = settle(normal);
  let attitude: [number, number] | undefined, volume = 0, checkable = orient || fixed;
  const planar = isPlanar(path);
  for (const q of path.walk(STEPS)) {
    if (q.turn > CORNER) {
      if (corners === 'pieces') checkable = false;
      else if (!planar || !plain) throw new ExactKernelError('unsupported', `The sweep path has a corner near ${near(q.point)}, which can be mitred only on a path in one plane, without twist, scale or an up direction. Let its pieces meet in one direction (a spline takes startTangent and endTangent), round the corner, or sweep in 'pieces'.`);
      else {
        // The mitre shortens what lies inside the corner and lengthens what lies outside.
        const inside = unit(sub(q.tangent, mul(t, dot(q.tangent, t))));
        volume -= 2 * Math.tan(q.turn / 2) * dot(add(mul(x, moment[0]), y, moment[1]), inside);
      }
    }
    if (typeof up === 'object' || up === 'frenet') {
      const lead = up === 'frenet' ? q.curvature : up as P3, side = sub(lead, mul(q.tangent, dot(lead, q.tangent)));
      if (norm(side) > 1e-9 * norm(lead)) {
        const e = unit(side), f = cross(q.tangent, e);
        attitude ??= [dot(x, e), dot(x, f)];
        x = add(mul(e, attitude[0]), f, attitude[1]);
        y = mul(cross(q.tangent, x), hand);
      } else checkable = false;
    } else if (!fixed) { x = carry(x, t, q.tangent); y = carry(y, t, q.tangent); }
    t = q.tangent;
    const sigma = factor(q.s / path.length), angle = twist * Math.PI / 180 * q.s / path.length;
    if (fixed) { volume += q.ds * area * sigma ** 2 * Math.abs(dot(normal, t)); continue; }
    const kx = dot(angle ? rotateAbout(x, t, angle) : x, q.curvature), ky = dot(angle ? rotateAbout(y, t, angle) : y, q.curvature);
    const reach = sigma * Math.max(...outline.map(p => p[0] * kx + p[1] * ky));
    if (checkable && reach >= 1 - 1e-6) {
      const radius = 1 / norm(q.curvature);
      throw new ExactKernelError('kernel-failure', `The sweep path bends too tightly near ${near(q.point)}: its radius there is ${+radius.toPrecision(3)} mm, and the profile reaches ${+(reach * radius).toPrecision(3)} mm towards the inside. Use a gentler curve or a smaller profile.`);
    }
    volume += q.ds * (area * sigma ** 2 - sigma ** 3 * (moment[0] * kx + moment[1] * ky));
  }
  return part => checkSolid(sm, part, 'sweep', { volume: checkable ? volume : part.volume, tolerance: 1e-4 }, 'Use a gentler path or a smaller profile, and keep the path clear of itself.');
}
function scaleAt(scale: SweepOptions['scale']): (f: number) => number {
  if (scale === undefined) return () => 1;
  if (!Array.isArray(scale[0])) { const [a, b] = scale as readonly [number, number]; return f => a + (b - a) * f; }
  const pairs = scale as readonly (readonly [number, number])[], x = pairs.map(p => p[0]), y = pairs.map(p => p[1]), d = monotoneSlopes(x, y, true);
  return f => { let i = 0; while (i < x.length - 2 && f > x[i + 1]!) i++; return hermite(x[i]!, x[i + 1]!, [y[i]!], [y[i + 1]!], [d[i]!], [d[i + 1]!], f)[0]!; };
}

/** Whether the path lies in one plane (within 1e-6 of its length). */
function isPlanar(path: ArcCurve): boolean {
  const points = [...path.walk(8)].map(q => q.point), a = points[0]!;
  const b = points.reduce((f, p) => norm(sub(p, a)) > norm(sub(f, a)) ? p : f, a), u = sub(b, a);
  if (norm(u) === 0) return true;
  const off = points.reduce((n, p) => { const c = cross(u, sub(p, a)); return norm(c) > norm(n) ? c : n; }, [0, 0, 0] as P3);
  if (norm(off) <= 1e-9 * norm(u) ** 2) return true;
  const n = unit(off);
  return turnBetween(u, n) > 0 && points.every(p => Math.abs(dot(sub(p, a), n)) <= 1e-6 * path.length);
}
