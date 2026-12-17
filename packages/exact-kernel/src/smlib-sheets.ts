// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Sheet (open surface) operations of the SMLib ExactKernel.
import type { CurveSource, ExactSheet, ExactSheetOps, ExactSolid, FaceCurvature, FitReport, NurbsSurfaceData, StitchResult, TriangleMesh, Vec3 } from './exact-kernel.ts';
import { exactBoundingBox } from './bbox.ts';
import { checkKnots, curveEdges, curveOf } from './smlib-curves.ts';
import { mitreThicken } from './mitre-thicken.ts';
import { bodyOf, call, facesAt, partOf, sheetOf, shellOf, solidOf, vec, type Ctx, type Part } from './smlib-context.ts';
import { topologyOf } from './topology.ts';
import { finite, invalid, point, positive, unitVector, vertexNormals } from './validate.ts';

type P3 = [number, number, number];
const p3 = (v: { x: number; y: number; z: number }): P3 => [v.x, v.y, v.z];
/** At most this many points in one grid or cloud: a fit takes seconds at 20,000. */
const MAX_POINTS = 100_000;

/** Rows of equal length of 3D points, at least `least` each way. */
function grid(what: string, rows: readonly (readonly Vec3[])[], least: number): P3[][] {
  if (!Array.isArray(rows) || rows.length < least || rows.some(r => !Array.isArray(r) || r.length !== rows[0]!.length) || rows[0]!.length < least) {
    return invalid(`${what} needs at least ${least} x ${least} points, in rows of equal length.`);
  }
  if (rows.length * rows[0]!.length > MAX_POINTS) invalid(`${what} takes at most ${MAX_POINTS.toLocaleString('en')} points.`);
  return rows.map(row => row.map((p: Vec3) => vec(point(`${what} points`, p))));
}

function surfaces({ sm, sheet }: Ctx): Pick<ExactSheetOps, 'grid' | 'fitPoints' | 'nurbs' | 'ruled' | 'fill' | 'facesOf'> {
  return {
    grid: (points, options = {}) => {
      const rows = grid('A surface grid', points, 4);
      return call('surface', () => sheet('surface', sm.surface(rows, { interpolate: options.interpolate ?? true })));
    },
    fitPoints: (points, options = {}) => {
      if (!Array.isArray(points) || points.length < 4 || points.length > MAX_POINTS) invalid(`A point cloud needs from 4 to ${MAX_POINTS.toLocaleString('en')} points.`);
      const cloud = points.map(p => vec(point('Cloud points', p))), given = fitOptions(options);
      return call('surface', () => {
        const [shell, fit] = sm.surface(cloud, { ...given, report: true });
        const report: FitReport = { maxDistance: fit.maxDistance, rmsDistance: fit.rmsDistance, distances: [...fit.distances] };
        return { sheet: sheet('surface', shell), report };
      });
    },
    nurbs: data => {
      const given = surfaceData(data);
      return call('nurbsSurface', () => sheet('nurbsSurface', sm.Shell.fromNurbs(given)));
    },
    ruled: (a, b) => call('ruled', () => sm.scope(() => sheet('ruled', sm.ruled(curveOf(sm, a), curveOf(sm, b))))),
    fill: (boundary, options = {}) => {
      if (!Array.isArray(boundary) || !boundary.length) invalid('A fill needs the curves around it.');
      // Curves that are edges of sheets are met tangentially unless the caller says otherwise.
      const tangent = options.tangent ?? boundary.every((c: CurveSource) => 'edgeIndices' in c);
      return call('fill', () => sm.scope(() => sheet('fill', sm.fill(boundary.flatMap((c: CurveSource) => curveEdges(sm, c)), { tangent }))));
    },
    facesOf: (body, faceIndices) => call('stitch', () => {
      const faces = facesAt(bodyOf(body), faceIndices), sewn: unknown = sm.stitch(...faces);
      if (sewn instanceof sm.Part) invalid('These faces close around a volume: they are a solid, not a sheet.');
      return sheet('stitch', sewn);
    }),
  };
}

function fitOptions({ controls, smoothing }: { controls?: number | readonly [number, number]; smoothing?: number }) {
  const counts = controls === undefined ? [] : typeof controls === 'number' ? [controls] : [...controls];
  if (counts.some(c => !Number.isInteger(c) || c < 4 || c > 64) || counts.length > 2) invalid('A fitted surface takes from 4 to 64 control points each way.');
  if (smoothing !== undefined && !(smoothing >= 0 && smoothing <= 1)) invalid('The smoothing must lie between 0 and 1.');
  return { ...(controls === undefined ? {} : { controls: typeof controls === 'number' ? controls : [controls[0], controls[1]] as [number, number] }), ...(smoothing === undefined ? {} : { smoothing }) };
}

function surfaceData(data: NurbsSurfaceData) {
  if (!data || !Array.isArray(data.degrees) || !Array.isArray(data.knots)) return invalid('NURBS surface data is { degrees, knots, points, weights }.');
  const points = grid('A NURBS surface', data.points, 2), [u, v] = data.degrees;
  checkKnots('A NURBS surface along u', data.knots[0], points.length, u);
  checkKnots('A NURBS surface along v', data.knots[1], points[0]!.length, v);
  const weights = data.weights ?? null;
  if (weights) {
    if (weights.length !== points.length || weights.some(row => row.length !== points[0]!.length)) invalid('A NURBS surface needs one weight per control point, in the same rows.');
    for (const row of weights) positive('NURBS weights', ...row);
  }
  return { degrees: [u, v] as [number, number], knots: [[...data.knots[0]], [...data.knots[1]]] as [number[], number[]], points, weights: weights?.map(row => [...row]) ?? null };
}

function bodies({ sm, sheet, solid }: Ctx): Pick<ExactSheetOps, 'stitch' | 'fillet' | 'thicken' | 'split' | 'trim'> {
  return {
    stitch: (pieces, options = {}): StitchResult => {
      if (!Array.isArray(pieces) || !pieces.length) invalid('Stitching needs at least one sheet.');
      if (options.tolerance !== undefined) positive('Stitch tolerance', options.tolerance);
      return call('stitch', () => {
        const [body, r] = sm.stitch(...pieces.map(shellOf), { tolerance: options.tolerance ?? null, report: true });
        const report = { sewnEdges: r.sewnEdges, openEdges: r.openEdges, maxGap: r.maxGap, turnedFaces: r.turnedFaces, tolerance: r.tolerance };
        return body instanceof sm.Part ? { kind: 'solid', solid: solidOf(body), report } : { kind: 'sheet', sheet: sheet('stitch', body), report };
      });
    },
    fillet: (a, b, radius, options = {}) => {
      positive('Surface fillet radius', radius);
      const { radius2, shape = 'round', sides = [1, 1], trim = false } = options;
      if (shape !== 'round' && shape !== 'chamfer') invalid("A surface fillet's shape must be 'round' or 'chamfer'.");
      if (radius2 !== undefined) { positive('Surface fillet radius2', radius2); if (shape !== 'chamfer') invalid('Only a chamfer takes a second distance.'); }
      if (!Array.isArray(sides) || sides.length !== 2 || sides.some(s => s !== 1 && s !== -1)) invalid('The sides of a surface fillet are 1 or -1, one per face.');
      return call('surfaceFillet', () => sheet('surfaceFillet', sm.surfaceFillet(shellOf(a), shellOf(b), radius, { radius2: radius2 ?? null, shape, sides: [sides[0], sides[1]], trim })));
    },
    thicken: (s, thickness, options = {}) => {
      finite('Sheet thickness', thickness);
      if (thickness === 0) invalid('The sheet thickness must not be 0.');
      const both = options.both ?? false;
      return call('thicken', () => {
        const sh = shellOf(s);
        try {
          return solid('thicken', sm.thicken(sh, thickness, { both }));
        } catch (nativeError) {
          // Multi-face creased sheets can fail SMLib's native extended offset across sharp edges;
          // fall back to exact per-face thickening with mitred crease wedges and corner pyramids.
          if ([...sh.faces()].length < 2) throw nativeError;
          try {
            return solid('thicken', mitreThicken(sm, sh, thickness, both));
          } catch {
            throw nativeError;
          }
        }
      });
    },
    split: (s, tool) => call('split', () => {
      const [above, below] = sm.split(partOf(s), shellOf(tool), 'both');
      return [solid('split', above), solid('split', below)];
    }),
    trim: (s, tool, keep) => {
      if (keep !== 'outside' && keep !== 'inside') invalid("Trim keeps the part 'outside' or 'inside' the solid.");
      return call('trim', () => {
        const shell = shellOf(s), part = partOf(tool);
        const kept = keep === 'outside' ? sm.cut(shell, part) : sm.intersect(shell, part);
        if (![...kept.faces()].length) invalid(`Nothing of the sheet lies ${keep} the solid.`);
        return sheet('trim', kept);
      });
    },
  };
}

function transforms({ sm }: Ctx): Pick<ExactSheetOps, 'translate' | 'rotate' | 'mirror' | 'scale'> {
  return {
    translate: (s, v) => { finite('Translation', ...v); return call('translate', () => sheetOf(shellOf(s).translate(vec(v)))); },
    rotate: (s, axis, degrees, pivot = [0, 0, 0]) => {
      const n = unitVector('Rotation axis', axis); finite('Rotation angle and pivot', degrees, ...pivot);
      return call('rotate', () => sheetOf(shellOf(s).rotate(new sm.Axis(vec(pivot), n), degrees)));
    },
    mirror: (s, normal, origin = [0, 0, 0]) => {
      const n = unitVector('Mirror normal', normal); finite('Mirror origin', ...origin);
      return call('mirror', () => sheetOf(shellOf(s).mirror(new sm.Plane(vec(origin), undefined, n))));
    },
    scale: (s, f) => {
      finite('Scale factors', ...f);
      if (f.some(v => v === 0)) invalid('A zero scale factor flattens the sheet.');
      return call('scale', () => sheetOf(shellOf(s).scale(vec(f), [0, 0, 0])));
    },
  };
}

function measures({ sm }: Ctx, tolerances: Tolerances): Pick<ExactSheetOps, 'area' | 'bbox' | 'problems' | 'topology' | 'tessellate' | 'exportStep' | 'nurbsOf' | 'curvatureAt'> {
  const faceAt = (body: ExactSolid | ExactSheet, index: number) => facesAt(bodyOf(body), [index])[0]!;
  return {
    area: s => call('area', () => shellOf(s).area),
    // The box takes its points from faces, edges and vertices, which a sheet has as a solid does.
    bbox: s => call('bbox', () => exactBoundingBox(shellOf(s) as unknown as Part)),
    problems: s => call('check', () => shellOf(s).check().map(p => p.message)),
    topology: s => call('topology', () => sm.scope(() => topologyOf(shellOf(s)))),
    tessellate: (s, options = {}): TriangleMesh => {
      const { tolerance, angle } = tolerances(options);
      return call('mesh', () => sm.scope(() => {
        const mesh = shellOf(s).mesh(tolerance, angle);
        const positions = Float64Array.from(mesh.vertices), indices = Uint32Array.from(mesh.triangles);
        return { positions, normals: vertexNormals(positions, indices), indices };
      }));
    },
    exportStep: (s, options = {}) => {
      const name = options.name ?? 'sheet';
      if (typeof name !== 'string' || !name || name.length > 1000) invalid('The sheet name must have 1 to 1,000 characters.');
      return call('toStep', () => sm.toStep(shellOf(s), { name }));
    },
    nurbsOf: (body, faceIndex) => call('nurbs', () => {
      const n = faceAt(body, faceIndex).nurbs();
      return { degrees: [n.degrees[0], n.degrees[1]], knots: [[...n.knots[0]], [...n.knots[1]]], points: n.points.map(row => row.map(p3)), weights: n.weights?.map(row => [...row]) ?? null };
    }),
    curvatureAt: (body, faceIndex, at): FaceCurvature => {
      const near = at === undefined ? null : vec(point('Curvature point', at));
      return call('curvatureAt', () => {
        const c = faceAt(body, faceIndex).curvatureAt(near);
        return { k1: c.k1, k2: c.k2, direction1: p3(c.dir1), direction2: p3(c.dir2), normal: p3(c.normal), point: p3(c.point), mean: c.mean, gaussian: c.gaussian };
      });
    },
  };
}

type Tolerances = (options: { tolerance?: number; angleDeg?: number }) => { tolerance: number; angle: number };
export function createSheetOps(ctx: Ctx, tolerances: Tolerances): ExactSheetOps {
  return { ...surfaces(ctx), ...bodies(ctx), ...transforms(ctx), ...measures(ctx, tolerances) };
}
