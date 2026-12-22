// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// The types of the sheet, sheet metal and curve operations of the ExactKernel (since 0.1.14).
//
// A sheet is a surface body: one or more faces that enclose no volume. It has a handle type of its
// own (ExactSheet), so an open surface is never taken for a solid: passing one where a solid is
// expected is an `invalid-input` error at run time and a type error before that.
import type { BoundingBox, ExactProfile, ExactSolid, ExactTopology, TriangleMesh, Vec2, Vec3 } from './exact-kernel.ts';

declare const sheetBrand: unique symbol;
/** An open surface body owned by one kernel (not a solid). Free it with `dispose`, or build inside
 * `scope`. */
export interface ExactSheet { readonly [sheetBrand]: true; dispose(): void }

/** A NURBS curve: every knot as often as its multiplicity (`points.length + degree + 1` knots, not
 * decreasing), and a positive weight per control point (left out or null: not rational). */
export interface NurbsCurveData {
  degree: number;
  knots: readonly number[];
  points: readonly Vec3[];
  weights?: readonly number[] | null;
}
/** A NURBS surface: `points[i][j]` is control point i along u and j along v. */
export interface NurbsSurfaceData {
  degrees: readonly [number, number];
  knots: readonly [readonly number[], readonly number[]];
  points: readonly (readonly Vec3[])[];
  weights?: readonly (readonly number[])[] | null;
}

/** One piece of a space curve, continuing from the end of the piece before. */
export type CurveSegment =
  | { kind: 'line'; to: Vec3 }
  /** Circular arc through `via`. */
  | { kind: 'arc'; via: Vec3; to: Vec3 }
  /** Cubic spline through the points (the last is the end), leaving and arriving along the tangents
   * where they are given. */
  | { kind: 'spline'; through: readonly Vec3[]; startTangent?: Vec3; endTangent?: Vec3 }
  /** A NURBS curve that starts where the piece before ends (within 1e-6). */
  | { kind: 'nurbs'; curve: NurbsCurveData };
/** A space curve given by its pieces. */
export interface CurvePath { start: Vec3; segments: readonly CurveSegment[] }
/** A helix as a sweep's rail (since 0.1.23): it starts `radius` out from `origin` (for the default axis at
 * origin + [radius, 0, 0]) and climbs `pitch` along the axis per turn. */
export interface HelixPath { helix: HelixShape }
export interface HelixShape {
  radius: number;
  /** Rise per turn, along the axis. */
  pitch: number;
  /** Need not be whole. */
  turns: number;
  /** The radius at the end (a conical helix); default `radius`. */
  endRadius?: number;
  /** Default right-handed: counter-clockwise seen from the end of the axis. */
  leftHanded?: boolean;
  /** Default [0, 0, 0], and the axis [0, 0, 1]. */
  origin?: Vec3;
  axis?: Vec3;
}
/** Edges of a body, by their positions in its topology: a chain, in any order. */
export interface BodyEdges { body: ExactSolid | ExactSheet; edgeIndices: readonly number[] }
export type CurveSource = CurvePath | BodyEdges;

/** How `sweep` carries the profile along its rail. */
export interface SweepOptions {
  /** A direction the profile keeps its attitude to (the rail must not run along it); `'frenet'`: the
   * rail's principal normal; `'fixed'`: the profile keeps its orientation in space. Default: the
   * smallest turn. */
  up?: Vec3 | 'frenet' | 'fixed';
  /** Degrees the profile turns about the rail, evenly along its length. */
  twist?: number;
  /** The profile's scale along the rail: `[start, end]`, changing evenly, or `[fraction, scale]`
   * pairs it passes through smoothly (fractions of the length, from 0 to 1). */
  scale?: readonly [number, number] | readonly (readonly [number, number])[];
  /** The point of the profile that runs on the rail: `'centre'` (the default) of its box,
   * `'origin'` (its [0, 0]), or a point of its plane. */
  anchor?: 'centre' | 'origin' | Vec2;
  /** Turn the profile perpendicular to the rail at its start (default true). */
  orient?: boolean;
  /** Corners of the rail: `'mitre'` (the default for planar rails), or `'pieces'`: each smooth run is
   * swept by itself and the pieces joined. */
  corners?: 'mitre' | 'pieces';
  /** Since 0.1.23: check the result, and refuse it as `kernel-failure` where the path bends more tightly
   * than the profile reaches, the solid is not valid and one body, its volume is not the one the profile
   * sweeps out (within 1e-4), or it runs through itself; and as `unsupported` where the path has a corner
   * that cannot be mitred. Default: true for rails with splines or NURBS curves and for helices, false
   * for lines and arcs, whose results are then as before. */
  check?: boolean;
}

/** How far the points given to `fitPoints` lie from the fitted surface (true distances). */
export interface FitReport { maxDistance: number; rmsDistance: number; /** One per point, in order. */ distances: number[] }
/** What `stitch` sewed. */
export interface StitchReport {
  /** Pairs of free edges sewn into one. */
  sewnEdges: number;
  /** Free edges left: the border, and edges whose partner lies further away than the tolerance. */
  openEdges: number;
  /** The widest gap closed (at most `tolerance`). */
  maxGap: number;
  /** Faces turned over to agree with their neighbours. */
  turnedFaces: number;
  tolerance: number;
}
/** A stitched body: a solid when the pieces close around a volume, otherwise a sheet. */
export type StitchResult =
  | { kind: 'solid'; solid: ExactSolid; report: StitchReport }
  | { kind: 'sheet'; sheet: ExactSheet; report: StitchReport };
/** The curvature of a face at a point: positive where it bends away from its outward normal. */
export interface FaceCurvature { k1: number; k2: number; direction1: Vec3; direction2: Vec3; normal: Vec3; point: Vec3; mean: number; gaussian: number }

export interface ExactSheetOps {
  /** A bicubic surface through a grid of points (rows of equal length, at least 4 x 4);
   * `interpolate: false` takes them as control points instead. */
  grid(points: readonly (readonly Vec3[])[], options?: { interpolate?: boolean }): ExactSheet;
  /** A surface fitted to a cloud of points in any order (a height field over its best-fit plane), with
   * how far the points lie from it. `controls`: control points per direction (4 to 64); `smoothing`
   * 0 to 1. A cloud that is no height field fits badly without an error: check `report`. */
  fitPoints(points: readonly Vec3[], options?: { controls?: number | readonly [number, number]; smoothing?: number }): { sheet: ExactSheet; report: FitReport };
  /** The surface of NURBS data (the inverse of `nurbsOf`). */
  nurbs(data: NurbsSurfaceData): ExactSheet;
  /** The ruled surface between two curves. */
  ruled(a: CurveSource, b: CurveSource): ExactSheet;
  /** Chosen faces of a solid or sheet as a sheet of their own. */
  facesOf(body: ExactSolid | ExactSheet, faceIndices: readonly number[]): ExactSheet;
  /** Sew sheets along their common edges. `tolerance`: the widest gap to close (default 1e-4 of the
   * size of all pieces); wider gaps stay open and are counted. */
  stitch(pieces: readonly ExactSheet[], options?: { tolerance?: number }): StitchResult;
  /** Fill a closed loop of curves. `tangent` (default: true when the curves are edges of sheets)
   * meets those sheets smoothly. */
  fill(boundary: readonly CurveSource[], options?: { tangent?: boolean }): ExactSheet;
  /** The round (or flat) blend between two faces' surfaces; `sides`: 1 the side a face's normal points
   * to, -1 the other. `trim` cuts both back to the blend and sews the three. */
  fillet(a: ExactSheet, b: ExactSheet, radius: number, options?: { radius2?: number; shape?: 'round' | 'chamfer'; sides?: readonly [1 | -1, 1 | -1]; trim?: boolean }): ExactSheet;
  /** A solid `thickness` thick, along the normals (negative: against them; `both`: half to each side). */
  thicken(sheet: ExactSheet, thickness: number, options?: { both?: boolean }): ExactSolid;
  /** Cut a solid along a sheet that runs through it: the side the sheet's normals point to, then the
   * other. Their volumes together are the solid's. */
  split(solid: ExactSolid, sheet: ExactSheet): [above: ExactSolid, below: ExactSolid];
  /** The part of a sheet outside a solid, or inside it. */
  trim(sheet: ExactSheet, solid: ExactSolid, keep: 'outside' | 'inside'): ExactSheet;

  translate(sheet: ExactSheet, offset: Vec3): ExactSheet;
  rotate(sheet: ExactSheet, axis: Vec3, degrees: number, pivot?: Vec3): ExactSheet;
  mirror(sheet: ExactSheet, normal: Vec3, origin?: Vec3): ExactSheet;
  scale(sheet: ExactSheet, factors: Vec3): ExactSheet;

  area(sheet: ExactSheet): number;
  bbox(sheet: ExactSheet): BoundingBox;
  /** What the kernel's checks find wrong with the sheet's faces, edges and their joints (empty: nothing). */
  problems(sheet: ExactSheet): string[];
  /** Faces and edges as `ExactKernel.topology` gives them for a solid; a border edge bounds one face. */
  topology(sheet: ExactSheet): ExactTopology;
  tessellate(sheet: ExactSheet, options?: { tolerance?: number; angleDeg?: number }): TriangleMesh;
  /** AP214 STEP text of the sheet (an open shell, not a solid). */
  exportStep(sheet: ExactSheet, options?: { name?: string }): string;

  /** The whole surface of a face as a NURBS, untrimmed (exact for every kind of face). */
  nurbsOf(body: ExactSolid | ExactSheet, faceIndex: number): NurbsSurfaceData;
  /** The curvature of a face at its point nearest to `point` (default: a point inside it). */
  curvatureAt(body: ExactSolid | ExactSheet, faceIndex: number, point?: Vec3): FaceCurvature;
}

/** The position of the neutral fibre, 0 (inside) to 1 (outside): one number for every bend,
 * `'din6935'`, `[radius / thickness, k]` pairs to interpolate, or k by inside radius. Left out: what
 * each bend was folded with, otherwise 0.44. */
export type KFactor = number | 'din6935' | readonly (readonly [number, number])[] | { byRadius: Readonly<Record<string, number>> };
/** One bend of a sheet metal part (degrees and millimetres). */
export interface ExactBend {
  angle: number;
  /** Inside radius. */
  radius: number;
  thickness: number;
  kFactor: number;
  /** The bend's extent along its axis. */
  length: number;
  /** The width of the bend's strip in the flat: angle in radians times (radius + kFactor * thickness). */
  allowance: number;
  /** The axis of the bend's cylinders (from `bends`). */
  axis: { origin: Vec3; direction: Vec3 } | null;
}
/** A bend in a flat pattern: its line (the middle of its strip, at z = 0) and where the sheet beyond
 * it folds to, seen from +Z. */
export interface FlatBend extends ExactBend { line: [Vec3, Vec3]; direction: 'up' | 'down' }
/** The unfolded part on the XY plane: its bottom at z = 0, its longer side along X, its box starting
 * at the origin. */
export interface FlatPattern {
  solid: ExactSolid;
  /** The cut contour: outer boundary and holes. */
  outline: ExactProfile;
  bends: FlatBend[];
  thickness: number;
  /** The K-factor of every bend, or null where they differ. */
  kFactor: number | null;
  /** Length along X, width along Y, thickness. */
  size: Vec3;
  dispose(): void;
}
export interface FlatDxfOptions {
  /** Unit of the file (default mm). */
  unit?: 'mm' | 'cm' | 'm' | 'inch' | 'ft';
  /** `'arcs'`: splines and ellipses as lines and arcs, for laser and CNC software (default 'exact'). */
  curves?: 'exact' | 'arcs';
  /** Write the bend lines too, on the layers BEND_UP and BEND_DOWN (default true). */
  bendLines?: boolean;
}

export interface ExactSheetMetalOps {
  /** Fold a sheet (a solid of constant thickness) along a line on its top or bottom face: an edge of
   * the solid, or the line through two points. A positive angle (at most 180) folds towards the
   * side that face looks to. `fixed`: a point on the side that stays; `partial`: bend along the
   * segment only (its strip must be cut free). The inside radius is at least 0.11. */
  fold(solid: ExactSolid, line: readonly [Vec3, Vec3] | { edgeIndex: number }, angle: number, options: { radius: number; kFactor?: number; fixed?: Vec3; partial?: boolean }): ExactSolid;
  /** Add a flange along a straight edge (or a run of them), bent by `angle` (default 90, below
   * 180). `length`: outside, from the virtual sharp to the flange's end. */
  flange(solid: ExactSolid, edgeIndices: readonly number[], length: number, options: { radius: number; angle?: number; kFactor?: number }): ExactSolid;
  /** The bends of a part, folded here or imported: pairs of coaxial cylinders a thickness apart. */
  bends(solid: ExactSolid, options?: { kFactor?: KFactor }): ExactBend[];
  /** The part with every bend flat. `fixedFace`: the planar face that stays (default the largest). */
  unfold(solid: ExactSolid, options?: { kFactor?: KFactor; fixedFace?: number }): ExactSolid;
  flatPattern(solid: ExactSolid, options?: { kFactor?: KFactor; fixedFace?: number }): FlatPattern;
  /** The flat pattern as a DXF drawing (AutoCAD 2000): the cut contour on the layer OUTLINE. */
  flatPatternDxf(flat: FlatPattern, options?: FlatDxfOptions): string;
  /** The flat length of a bend, and what it takes off the sum of the outside leg lengths. */
  bendAllowance(angle: number, options: { radius: number; thickness: number; kFactor?: number | 'din6935' }): number;
  bendDeduction(angle: number, options: { radius: number; thickness: number; kFactor?: number | 'din6935' }): number;
}
