// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Narrow exact-B-rep kernel interface. Moved from CrispCAD's experiments/exact-kernel
// (src/exact-kernel.ts, BSD-3-Clause there, by the same author) and relicensed MIT here, then
// extended with what the kernel lab's native SMLib backend uses (src/kernel/backends/smlib and
// src/modeling/backends/smlib in this repository): path profiles, loft, sweep, split, solid
// components, mass properties and STL.
//
// Solids and profiles are opaque handles, so another kernel (WASMLib, Solidcore) can implement
// the same interface. Conventions follow CAD Script, not the kernel: boxes, cylinders, cones and
// spheres are centred on the origin, extrusions start at z = 0, and revolutions turn sketch X
// (radius) / sketch Y (height) about world Z, counter-clockwise from +X.

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

declare const solidBrand: unique symbol;
declare const profileBrand: unique symbol;
/** An exact solid owned by one kernel. Free it with `dispose`, or build inside `scope`. */
export interface ExactSolid { readonly [solidBrand]: true; dispose(): void }
/** A closed planar region in the XY plane (outer boundary and holes). */
export interface ExactProfile { readonly [profileBrand]: true; dispose(): void }

/** The planar face whose outward normal is `faceNormal`. Exactly one face must match, unless
 * `outermost` is set: then the matching face furthest along the normal is taken (the lab's
 * canonical `top`/`bottom`/... selectors). */
export interface FaceSelector { faceNormal: Vec3; outermost?: boolean }
/** Faces by their positions in `topology(solid).faces` (since 0.1.14); like edge indices they hold
 * for that solid only. */
export interface FaceIndexSelector { faceIndices: readonly number[] }
/** Faces for `shell`, `draft` and `chamfer`: a normal, a selector, several of those, or indices. */
export type FacesSelector = Vec3 | FaceSelector | FaceIndexSelector | readonly (Vec3 | FaceSelector)[];
/** Edges by their positions in `topology(solid).edges` (since 0.1.9). The indices hold for that
 * solid only: a host that keeps a reference to an edge stores names, e.g. of the faces it bounds
 * (`nameFaces`), and resolves them to indices on the solid it is about to fillet. */
export interface EdgeIndexSelector { edgeIndices: readonly number[] }
/** Edges selected for fillet/chamfer: every edge, the edges of one planar face, or chosen edges. */
export type EdgeSelector = 'all' | FaceSelector | EdgeIndexSelector;

/** One face of a solid (see `ExactKernel.topology`). */
export interface ExactFaceInfo {
  /** Position in `topology(solid).faces` (and in the order `nameFaces` takes names). */
  index: number;
  /** The face's name (`nameFaces`), kept through later operations; null when it has none. */
  name: string | null;
  /** SMLib's surface kind: 'plane', 'cylinder', 'cone', 'sphere', 'torus', 'revolution',
   * 'extrusion', 'bspline', 'offset' or 'other'. */
  surface: string;
  area: number;
  /** A point on the face, and the outward unit normal there. */
  point: Vec3;
  normal: Vec3;
  /** Cylinder, cone (base), sphere and torus (minor) radius, and the surface's axis. */
  radius?: number;
  axis?: { origin: Vec3; direction: Vec3 };
}
/** One edge of a solid (see `ExactKernel.topology`). */
export interface ExactEdgeInfo {
  /** Position in `topology(solid).edges`: what `{ edgeIndices }` selects. */
  index: number;
  /** SMLib's curve kind: 'line', 'circle', 'ellipse', 'bspline' or 'other'. */
  curve: string;
  /** The faces the edge bounds (indices into `faces`): two for an ordinary edge. */
  faces: number[];
  length: number;
  closed: boolean;
  /** Points along the edge from its start to its end (both included): the two ends of a line,
   * up to 48 points on a curve. For display and picking, not for measuring. */
  points: Vec3[];
  /** Circular edges: radius, centre and axis. */
  radius?: number;
  center?: Vec3;
  axis?: Vec3;
}
export interface ExactTopology { faces: ExactFaceInfo[]; edges: ExactEdgeInfo[] }

export interface BoundingBox { min: [number, number, number]; max: [number, number, number] }
/** Triangle mesh; `normals` are per vertex (area-weighted). */
export interface TriangleMesh { positions: Float64Array; normals: Float64Array; indices: Uint32Array }
export interface KernelMemory { /** Bytes held by live kernel objects. */ used: number; /** WASM linear memory size (only grows). */ heap: number; /** Live kernel object handles. */ handles: number }

/** Mass properties at unit density (mm units): volume mm^3, inertia mm^5 about the centroid. */
export interface MassProperties {
  volume: number;
  centroid: [number, number, number];
  /** Inertia tensor about the centroid, world-parallel axes, symmetric. */
  inertia: [[number, number, number], [number, number, number], [number, number, number]];
  principalMoments: [number, number, number];
  /** Unit principal axes, one per moment. */
  principalAxes: [Vec3, Vec3, Vec3];
}

/** One segment of a closed path profile, continuing from the previous end point. */
export type PathSegment =
  | { kind: 'line'; to: Vec2 }
  /** Circular arc through `via`. */
  | { kind: 'arc'; via: Vec2; to: Vec2 }
  /** Circular arc of this radius; positive bulges to the left of the direction of travel. */
  | { kind: 'radiusArc'; to: Vec2; radius: number }
  /** Circular arc bulging by `sagitta` from the chord; positive bulges to the left of travel. */
  | { kind: 'sagittaArc'; to: Vec2; sagitta: number }
  /** Interpolating spline through `through` (the last point is the end). */
  | { kind: 'spline'; through: readonly Vec2[]; /** Directions at its ends (since 0.1.14). */ startTangent?: Vec2; endTangent?: Vec2 }
  /** A NURBS curve in the XY plane that starts where the path is, within 1e-6 (since 0.1.14). */
  | { kind: 'nurbs'; degree: number; knots: readonly number[]; points: readonly Vec2[]; weights?: readonly number[] | null };

/** How `loft` pairs the vertices of neighbouring sections (see ExactKernel.loft). */
export type LoftPairing = 'authored' | 'closest';
/** How a loft leaves its first section or reaches its last (since 0.1.23): `'normal'`, square to the
 * section's plane; a direction of travel (from the first section towards the last, at both ends); or
 * either with a `magnitude`, how strongly it holds on to that direction: 1 (the default) is the
 * speed at which the loft would run straight from section to section, 2 twice that. */
export type LoftEnd = 'normal' | Vec3 | { direction?: 'normal' | Vec3; magnitude?: number };
export interface LoftOptions {
  ruled?: boolean;
  pairing?: LoftPairing;
  /** Curves the skin follows (since 0.1.23): each runs through the outline of every section, in their
   * order (within 0.001 mm; it may run on past the ends). See `ExactKernel.loft`. */
  rails?: readonly CurveSource[];
  /** Directions at the two ends (since 0.1.23). Not with `ruled` or `rails`. */
  startTangent?: LoftEnd;
  endTangent?: LoftEnd;
  /** Round to the first section again, as a ring without ends (since 0.1.25): three sections or more, in order
   * round the ring, the first given once. Smooth all the way round, or `ruled`. Not with `rails` or end tangents. */
  closed?: boolean;
}
export interface LoftSection {
  profile: ExactProfile;
  /** Where the profile's [0, 0] is placed. */
  at: Vec3;
  /** Since 0.1.23: the normal of the section's plane (default [0, 0, 1]), and the direction in space of
   * the profile's X axis, seen in that plane (default the world X axis, or Y where the normal lies within
   * 26 degrees of X). The profile's Y is normal x X. */
  normal?: Vec3;
  xAxis?: Vec3;
}

/** One body of a STEP file written by `exportStep` (since 0.1.10). */
export interface StepExportBody {
  solid: ExactSolid;
  /** Written as the name of the body's solid (MANIFOLD_SOLID_BREP), which `importStepBodies` and
   * other readers report as the body's name. Default: the product's name. */
  name?: string;
  /** The body's colour, [r, g, b] from 0 to 1 (STYLED_ITEM on the solid). Default: none. */
  color?: readonly [number, number, number];
  /** Since 0.1.12: write the file as an assembly, and place this body's solid there. Bodies that
   * pass the same `solid` object become one part (one PRODUCT, written once) with one occurrence
   * (NEXT_ASSEMBLY_USAGE_OCCURRENCE named after the body) per body; `placement` moves the solid
   * from where it is to where this occurrence sits. When any body has a placement the whole file
   * is an assembly, and bodies without one sit where their solid is. */
  placement?: StepPlacement;
}
/** A rigid placement (since 0.1.12): a point p goes to rotation · p + translation, the rotation a
 * proper orthonormal matrix, row-major. */
export interface StepPlacement {
  rotation: readonly [Vec3, Vec3, Vec3];
  translation: Vec3;
}
export interface StepExportOptions {
  /** The file's product name (PRODUCT): default `part`, or the body's name for one named body. */
  product?: string;
}

import type { StepOccurrence } from './step-structure.ts';
export type { StepOccurrence } from './step-structure.ts';
import type { CurvePath, CurveSource, ExactSheetMetalOps, ExactSheetOps, HelixPath, SweepOptions } from './sheets.ts';
export type * from './sheets.ts';

/** An asymmetric chamfer (since 0.1.14): `distance` is measured on the `reference` face of each edge
 * (every edge lies on one of them), and the other side is `distance2`, or follows from `angle`, the
 * angle in degrees between the bevel and the reference face. */
export type ChamferOptions = { reference: FacesSelector } & ({ distance2: number; angle?: undefined } | { angle: number; distance2?: undefined });
export interface ShellOptions {
  /** Since 0.1.14: `'outward'` keeps the solid as the cavity and grows the walls around it (default
   * 'inward'). */
  direction?: 'inward' | 'outward';
  /** How the new side turns where the faces grow apart: `'round'` (even thickness), `'sharp'`
   * (extended until they meet). Default: round where the kernel builds it, else sharp. */
  corners?: 'round' | 'sharp';
}
export interface DefeatureOptions {
  /** Keep faces that cannot be removed and remove the rest (default false). */
  readonly partial?: boolean;
}
/** The plane drafted faces turn about: they keep their size in it. `normal` is the pull direction. */
export interface NeutralPlane { origin: Vec3; normal: Vec3 }
export interface StepImportOptions {
  /** Refuse files with more bodies than this (default 1,000). Counted after reading. */
  maxBodies?: number;
}
/** One body of a STEP file, read by `importStepBodies`. */
export interface StepImportBody {
  solid: ExactSolid;
  /** The body's (or its product's) name in the file, or null. */
  name: string | null;
  /** The body's colour in the file, [r, g, b] from 0 to 1, or null. */
  color: [number, number, number] | null;
  /** Since 0.1.11: where the body sits in the file's product structure, from the top product down
   * to the product that holds the solid (each with its occurrence name), or null when the
   * structure could not be read (see `StepImport.structure`). A file without assemblies gives
   * every body one level, its product. */
  occurrence: StepOccurrence[] | null;
  /** Since 0.1.12: the index of the earlier body of which this one is a placed copy (the same
   * solid of the file in another occurrence), or null. `placement` carries that body onto this
   * one. Set only when the copy is confirmed on the geometry: the same numbers of faces, edges and
   * vertices, every vertex within 1e-6 (relative to the part's size) of the placed original's,
   * the same volume, and the centroid and inertia tensor carried along by the placement. A mirror
   * image is never a copy, nor a body whose vertices and centroid do not fix a placement (a sphere,
   * or all on one line). Always refers to the first body of its part. */
  instanceOf: number | null;
  placement: StepPlacement | null;
}
export interface StepImport {
  bodies: StepImportBody[];
  /** The reader's notes on bodies it repaired while reading (healed or stitched faces), and since
   * 0.1.11 a note when the product structure could not be matched to the bodies. */
  notes: string[];
  /** Since 0.1.11: `assembly` when bodies sit in assemblies (at least one occurrence below the
   * top product), `flat` when the file has products but no assembly, `unknown` when the structure
   * could not be read or did not match the bodies the reader built (every `occurrence` is null). */
  structure: 'assembly' | 'flat' | 'unknown';
}

/** Options of `importBrepBodies` (since 0.1.16). */
export interface BrepImportOptions {
  /** Refuse files with more solids than this (default 1,000). Counted after reading. */
  maxBodies?: number;
}
/** One solid of an OpenCASCADE .brep file, read by `importBrepBodies` (since 0.1.16). */
export interface BrepImportBody { solid: ExactSolid }
/** What `importBrepBodies` read (since 0.1.16). The format has no names, colours or units. */
export interface BrepImport {
  /** Each solid of the file's shape, in the file's order (a compound's solids one by one). A closed
   * shell that is no solid's is read as a solid. */
  bodies: BrepImportBody[];
  /** Open shells and faces of the file that are no solid's: not imported, counted here. */
  sheets: number;
  /** The reader's warnings (curves and points left out, repairs), collected while it ran. */
  notes: string[];
}

export type ExactKernelErrorCode =
  /** The request is well formed but this backend has no exact construction for it. */
  | 'unsupported'
  /** The request itself is invalid (non-finite, non-positive or degenerate dimensions). */
  | 'invalid-input'
  /** The kernel rejected or failed the operation (e.g. a fillet radius it cannot realise). */
  | 'kernel-failure';

export class ExactKernelError extends Error {
  readonly code: ExactKernelErrorCode;
  constructor(code: ExactKernelErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ExactKernelError';
    this.code = code;
  }
}

export interface ExactProfileOps {
  /** Even-odd region of one or more closed polylines (holes and islands by nesting). */
  polygon(contours: readonly (readonly Vec2[])[]): ExactProfile;
  circle(radius: number): ExactProfile;
  rectangle(width: number, height: number, centred: boolean): ExactProfile;
  /** Centred rectangle with round corners (0 < radius < half the short side). */
  roundedRectangle(width: number, height: number, radius: number): ExactProfile;
  /** Closed region bounded by lines, arcs and splines from `start`; closed by a line if needed. */
  path(start: Vec2, segments: readonly PathSegment[]): ExactProfile;
  /** Text outline in the kernel's default font. The bundle ships no font (the upstream
   * font file is left out), so this is an `unsupported` error. */
  text(content: string, size: number): ExactProfile;
  union(first: ExactProfile, ...rest: ExactProfile[]): ExactProfile;
  subtract(base: ExactProfile, ...cutters: ExactProfile[]): ExactProfile;
  intersect(first: ExactProfile, ...rest: ExactProfile[]): ExactProfile;
  /** Convex hull; arcs stay exact (tangent lines between circles). */
  hull(...profiles: ExactProfile[]): ExactProfile;
  translate(profile: ExactProfile, offset: Vec2): ExactProfile;
  /** Counter-clockwise, degrees, about the origin. */
  rotate(profile: ExactProfile, degrees: number): ExactProfile;
  /** Per-axis factors; negative factors mirror. */
  scale(profile: ExactProfile, factors: Vec2): ExactProfile;
  /** Offset outward (positive) or inward; round or sharp corners. */
  offset(profile: ExactProfile, distance: number, round: boolean): ExactProfile;
  bounds(profile: ExactProfile): { min: [number, number]; max: [number, number] };
  area(profile: ExactProfile): number;
}

/** A face of a polyhedron as indices of its points (holes since 0.1.24): one outline, counter-clockwise seen from
 * outside, or an outline with holes, which run clockwise (as the boundary loops of a mesh do). */
export type PolyhedronFace = readonly number[] | { readonly outer: readonly number[]; readonly holes: readonly (readonly number[])[] };
export interface PolyhedronOptions {
  /** How far (model units) vertices may lie off the plane of their face, for coordinates that were
   * rounded, such as 2e-5 for a mesh stored in single precision. Such a face stays one planar face:
   * the vertices move onto it, by at most three times the tolerance. Default 1e-9: nothing moves. */
  readonly tolerance?: number;
}

export interface ExactKernel {
  readonly name: string;
  readonly version: string;
  /** SPDX expression of the code that runs (the shipped bundle). */
  readonly licence: string;

  // Primitives (centred on the origin, axes along Z).
  box(size: Vec3): ExactSolid;
  cylinder(radius: number, height: number): ExactSolid;
  /** Frustum; one radius may be zero. */
  cone(bottomRadius: number, topRadius: number, height: number): ExactSolid;
  sphere(radius: number): ExactSolid;
  torus(majorRadius: number, minorRadius: number): ExactSolid;
  /** Closed solid bounded by planar polygon faces (counter-clockwise seen from outside), with or
   * without holes. Faces off their plane by more than the tolerance are split into triangles.
   * Several closed shells give one body: separate ones are its `components`, and a shell inside
   * another whose faces point into it (as the skin of a cavity does in a mesh) is a void there. */
  polyhedron(points: readonly Vec3[], faces: readonly PolyhedronFace[], options?: PolyhedronOptions): ExactSolid;

  readonly profile: ExactProfileOps;
  /** Prism from z = 0 to z = height. */
  extrude(profile: ExactProfile, height: number): ExactSolid;
  /** Revolve the XY profile (X radius, Y height) about world Z by `degrees` (0 < |degrees| <= 360). */
  revolve(profile: ExactProfile, degrees: number): ExactSolid;
  /**
   * Solid through two or more parallel XY sections; smooth unless `ruled`.
   *
   * `pairing` says which vertices of neighbouring sections are joined, for sections with equal
   * vertex counts: `'authored'` (the default, as before 0.1.5) joins vertex i of each section to
   * vertex i of the next, as drawn; `'closest'` re-starts each straight-edged section at the
   * vertex, and in the direction, where it lies closest to the section before, as
   * `BRepOffsetAPI_ThruSections` does (for models written against that loft). Straight-edged sections
   * with different vertex counts have no vertex i to keep: either way they get vertices inserted
   * by ThruSections' polar rule (the first section keeps its start and direction). Since 0.1.7
   * `'closest'` also takes sections with curved edges, each a single outline: equal edge counts are
   * re-started at the vertex and direction closest to the section before (lines and circular arcs
   * either way, other curves only forward from a path's own edges); sections without a corner stay
   * as drawn; different edge counts with a curved edge, and sections with holes, are `unsupported`.
   *
   * Since 0.1.23, `rails`, `startTangent` / `endTangent` and sections with a `normal` or `xAxis` build the
   * skin another way (smooth: cubic along the loft, spaced by the distance between the outlines' centres).
   * Outlines are paired counter-clockwise from the rails, else from their first vertices; runs with
   * different numbers of edges are cut at equal fractions of their length. With rails, each
   * cross-section of the loft without them is moved by the affine map that brings its rail points onto
   * the rails: straight edges stay straight, circles become ellipses, and one rail alone leaves the
   * opposite side where it was. From four rails on, what no affine map can follow is spread along the
   * outline between them. The result is checked (valid, one body, the volume of its surfaces within
   * 1e-5, no skin running through itself) and refused as `kernel-failure` otherwise.
   */
  loft(sections: readonly LoftSection[], options?: LoftOptions): ExactSolid;
  /** Sweep the XY profile along a rail: a polyline, or since 0.1.14 a path of lines, arcs, splines and
   * NURBS curves, with a chosen attitude, twist and scale (`SweepOptions`). By default the profile
   * is turned perpendicular to the rail's start, the centre of its box on the rail.
   *
   * The start: the profile's plane is turned from +Z (from -Z where the rail starts downwards) to the
   * rail's direction by the smallest rotation, so along +Z it lies as drawn. From there it turns no more
   * than the rail does (no twist of its own). Along a helix (since 0.1.23) it keeps its attitude to the
   * axis instead; about +Z its X points away from the axis, and its Y down for a low pitch. */
  sweep(profile: ExactProfile, rail: readonly Vec3[] | CurvePath | HelixPath, options?: SweepOptions): ExactSolid;

  union(first: ExactSolid, ...rest: ExactSolid[]): ExactSolid;
  subtract(base: ExactSolid, ...cutters: ExactSolid[]): ExactSolid;
  intersect(first: ExactSolid, ...rest: ExactSolid[]): ExactSolid;
  /** The parts on the positive and negative side of the plane `normal . x = offset`. */
  splitByPlane(solid: ExactSolid, normal: Vec3, offset: number): [ExactSolid, ExactSolid];

  translate(solid: ExactSolid, offset: Vec3): ExactSolid;
  /** Right-handed rotation about an axis through `pivot` (default origin). */
  rotate(solid: ExactSolid, axis: Vec3, degrees: number, pivot?: Vec3): ExactSolid;
  /** Reflection in the plane through `origin` (default the origin) with this normal. */
  mirror(solid: ExactSolid, normal: Vec3, origin?: Vec3): ExactSolid;
  /** Per-axis scale about the origin; negative factors mirror. */
  scale(solid: ExactSolid, factors: Vec3): ExactSolid;

  /** Faces and edges with their names, kinds, sample points and adjacency (since 0.1.9). Edge
   * indices are what `fillet` and `chamfer` take as `{ edgeIndices }`. */
  topology(solid: ExactSolid): ExactTopology;
  /** The same solid with face i (of `topology(solid).faces`) named `names[i]`: null keeps a
   * face's name, '' takes it off. A name stays with the face and with its pieces through
   * Booleans, transforms, fillets, chamfers and shells (faces an operation makes anew, such as a
   * fillet's round, have none) and is written to STEP on the face (since 0.1.9). */
  nameFaces(solid: ExactSolid, names: readonly (string | null)[]): ExactSolid;

  /** Round edges with a constant radius, or a linearly varying `{ start, end }` radius (since 0.1.20). */
  fillet(solid: ExactSolid, radius: number | { readonly start: number; readonly end: number }, edges?: EdgeSelector, options?: { readonly continuity?: 'G1' | 'G2' | 'G3'; readonly corners?: 'patch' | 'mitre'; readonly setback?: number }): ExactSolid;
  /** Bevel edges `distance` back on both faces; asymmetric with `options` (since 0.1.14). */
  chamfer(solid: ExactSolid, distance: number, edges?: EdgeSelector, options?: ChamferOptions): ExactSolid;
  /** Hollow to wall `thickness`, removing the selected faces; without any, or with an empty list, the
   * solid keeps a closed cavity. Inward unless `options` says otherwise (since 0.1.14). */
  shell(solid: ExactSolid, thickness: number, openFaces?: FacesSelector, options?: ShellOptions): ExactSolid;
  /** Tilt faces by a draft angle (degrees, between -90 and 90, not 0) so that the part leaves its
   * mould: each turns about the line where it meets the neutral plane; a positive angle turns it to
   * look more along the plane's normal, the pull direction. Planes, and cylinders and cones whose
   * axis runs along the pull; a face tangent to a drafted one must be drafted with it (since
   * 0.1.14). */
  draft(solid: ExactSolid, faces: FacesSelector, angle: number, neutral: NeutralPlane): ExactSolid;
  /** Remove fillet faces and extend the adjacent faces back to sharp edges and corners (since 0.1.18).
   * Without `faces`, SMLib finds and removes every fillet face on the solid. */
  removeFillets(solid: ExactSolid, faces?: FacesSelector, options?: DefeatureOptions): ExactSolid;
  /** Remove the selected faces (e.g. a pocket, boss or blend) and extend the remaining faces to close
   * the solid (since 0.1.18). */
  removeFaces(solid: ExactSolid, faces: FacesSelector, options?: DefeatureOptions): ExactSolid;
  /** Push or pull the selected faces along their outward normals by `distance` mm (positive outward,
   * negative inward), rebuilding adjacent faces to stay closed (since 0.1.22). */
  offsetFaces(solid: ExactSolid, faces: FacesSelector, distance: number): ExactSolid;

  /** Surfaces as bodies of their own kind (since 0.1.14). */
  readonly sheet: ExactSheetOps;
  /** Folding and unfolding sheets of constant thickness (since 0.1.14). */
  readonly sheetMetal: ExactSheetMetalOps;

  volume(solid: ExactSolid): number;
  area(solid: ExactSolid): number;
  bbox(solid: ExactSolid): BoundingBox;
  massProperties(solid: ExactSolid): MassProperties;
  /** Closed, manifold, positive volume. */
  isValid(solid: ExactSolid): boolean;
  /** Number of separate solids (disconnected components) in the body. */
  solidCount(solid: ExactSolid): number;
  /** The disconnected components as separate solids (the caller disposes them). */
  components(solid: ExactSolid): ExactSolid[];

  /** Triangles within `tolerance` mm chordal deviation (and `angleDeg` normal deviation). */
  tessellate(solid: ExactSolid, options?: { tolerance?: number; angleDeg?: number }): TriangleMesh;
  /** Binary STL at the same tolerances as `tessellate`. */
  exportStl(solid: ExactSolid, options?: { tolerance?: number; angleDeg?: number }): Uint8Array;
  /**
   * AP214 STEP text, millimetres: one product holding one solid per body. A single solid is written
   * as before (product and solid `part`); a list writes each body under its own name and colour
   * (since 0.1.10), in list order, so a reader gets the host's body names back. Names are at most
   * 1,000 characters without control characters (`invalid-input` otherwise); non-ASCII is written
   * with STEP's \X2\ encoding.
   */
  exportStep(solid: ExactSolid | readonly StepExportBody[], options?: StepExportOptions): string;
  /** Exact STEP import (the kernel's own reader); several bodies are joined into one solid.
   * Lenient: a body the reader cannot build is left out. Use `importStepBodies` to refuse that. */
  importStep(text: string): ExactSolid;
  /**
   * Strict exact STEP import (since 0.1.8): every body of the file as its own closed solid, in
   * file order, in millimetres, with assembly placements applied and nothing joined. The file is
   * refused as a whole, never read in part: `invalid-input` for input that is not STEP text,
   * `unsupported` for a file with no solid, a body the reader cannot build, a body that is an open
   * surface (sheet) instead of a closed solid, a body that stays invalid after healing, or more
   * bodies than `maxBodies`; `kernel-failure` for anything else the kernel reports. Bodies the
   * reader had to repair (heal or stitch) are read, and each repair is listed in `notes`.
   */
  importStepBodies(data: string | Uint8Array, options?: StepImportOptions): StepImport;
  /**
   * Strict exact import of an OpenCASCADE .brep file (since 0.1.16): the text of an ASCII file
   * ("CASCADE Topology" V1 to V3), or the bytes of an ASCII or binary one. Every solid of the file's
   * shape as its own closed solid, in file order, placed as the file places it (its numbers taken
   * as millimetres; the format has no units, names or colours). Open shells and faces are not
   * imported and are counted in `sheets`; curves and points outside faces are left out with a
   * note. The file is refused as a whole, never read in part: `invalid-input` for input that is
   * not a .brep file or cannot be parsed (cut short, malformed), `unsupported` for a file without
   * faces, a solid the reader cannot build, a solid that is not valid and closed, or more solids
   * than `maxBodies`; `kernel-failure` for anything else the kernel reports.
   */
  importBrepBodies(data: string | Uint8Array, options?: BrepImportOptions): BrepImport;

  memory(): KernelMemory;
  /** Run `fn`, freeing every kernel object it made that its result does not hold. */
  scope<T>(fn: () => T): T;
}
