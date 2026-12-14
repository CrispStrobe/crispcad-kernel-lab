// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Handles and error mapping shared by the SMLib adapter modules.
import { ExactKernelError, type ExactProfile, type ExactSheet, type ExactSolid, type FacesSelector, type FaceSelector, type Vec3 } from './exact-kernel.ts';
import { unitVector, invalid } from './validate.ts';

export type Smlib = typeof import('@classcad/smlibwasm');
export type Part = InstanceType<Smlib['Part']>;
export type Sketch = InstanceType<Smlib['Sketch']>;
export type Face = InstanceType<Smlib['Face']>;
export type Wire = InstanceType<Smlib['Wire']>;
export type Edge = InstanceType<Smlib['Edge']>;
export type Shell = InstanceType<Smlib['Shell']>;

// Plain objects (not class instances) so smlibwasm's `scope` sees the kernel object inside a
// returned handle and keeps it.
interface SolidHandle { part: Part; dispose(): void }
// A sheet's body has another key than a solid's: neither handle passes for the other.
interface SheetHandle { shell: Shell; dispose(): void }
// `outline`: a path profile's boundary as drawn (from its start point, in its direction). makeFace may
// start the face's boundary at another vertex (an 8-point square, whose edges run on collinearly),
// and a ruled loft joins vertex i of one section to vertex i of the next, so lofts take the outline.
// `polygon`: the vertices of a single straight-edged outline as drawn (path or one-contour polygon
// profiles); lofts between such sections with different vertex counts pair them as OCCT's
// ThruSections does (compatible-sections.ts).
interface ProfileHandle { sketch: Sketch; outline?: Wire; polygon?: readonly Vec3[]; dispose(): void }
export const solidOf = (part: Part): ExactSolid => ({ part, dispose: () => part.dispose() }) as SolidHandle as unknown as ExactSolid;
export const profileOf = (sketch: Sketch, outline?: Wire, polygon?: readonly Vec3[]): ExactProfile =>
  ({ sketch, outline, polygon, dispose: () => { sketch.dispose(); outline?.dispose(); } }) as ProfileHandle as unknown as ExactProfile;
export const sheetOf = (shell: Shell): ExactSheet => ({ shell, dispose: () => shell.dispose() }) as SheetHandle as unknown as ExactSheet;
type AnyHandle = Partial<SolidHandle & SheetHandle> | undefined;
export const partOf = (s: ExactSolid): Part => {
  const handle = s as unknown as AnyHandle;
  return handle?.part ?? invalid(handle?.shell ? 'This is an open sheet, not a solid.' : 'Not a solid of this kernel.');
};
export const shellOf = (s: ExactSheet): Shell => {
  const handle = s as unknown as AnyHandle;
  return handle?.shell ?? invalid(handle?.part ? 'This is a solid, not a sheet.' : 'Not a sheet of this kernel.');
};
export const bodyOf = (b: ExactSolid | ExactSheet): Part | Shell => {
  const handle = b as unknown as AnyHandle;
  return handle?.part ?? handle?.shell ?? invalid('Not a solid or sheet of this kernel.');
};
export const sketchOf = (p: ExactProfile): Sketch => (p as unknown as Partial<ProfileHandle> | undefined)?.sketch ?? invalid('Not a profile of this kernel.');
/** A path profile's outline as drawn, or undefined for other profiles. */
export const outlineOf = (p: ExactProfile): Wire | undefined => (p as unknown as Partial<ProfileHandle> | undefined)?.outline;
/** A straight-edged single-outline profile's vertices as drawn (z = 0), or undefined. */
export const polygonOf = (p: ExactProfile): readonly Vec3[] | undefined => (p as unknown as Partial<ProfileHandle> | undefined)?.polygon;
export const vec = (v: Vec3): [number, number, number] => [v[0], v[1], v[2]];

/** Run a kernel operation; kernel exceptions become ExactKernelError('kernel-failure'). */
export function call<T>(operation: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ExactKernelError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new ExactKernelError('kernel-failure', `SMLib ${operation} failed: ${message}`, { cause: error });
  }
}

const isFaceSelector = (v: unknown): v is Vec3 | FaceSelector => (Array.isArray(v) && typeof v[0] === 'number') || (!!v && typeof v === 'object' && 'faceNormal' in v);
/** The faces of a body at these positions of its topology (distinct, in range). */
export function facesAt(body: Part | Shell, indices: readonly number[]): Face[] {
  const all = [...body.faces()];
  if (!Array.isArray(indices) || !indices.length) invalid('Select at least one face.');
  if (new Set(indices).size !== indices.length) invalid('Each face may be selected once.');
  return indices.map(i => (Number.isInteger(i) && all[i]) || invalid(`Face index ${i} is not a face of this body (it has ${all.length}).`));
}

export interface Ctx {
  sm: Smlib;
  /** A result that is not a solid is a failure, never a silent pass. */
  solid(operation: string, part: unknown): ExactSolid;
  face(part: Part, selector: Vec3 | FaceSelector): Face;
  faces(part: Part, selector: FacesSelector): Face[];
  sheet(operation: string, shell: unknown): ExactSheet;
}

export function createContext(sm: Smlib): Ctx {
  const solid = (operation: string, part: unknown): ExactSolid => {
    if (!(part instanceof sm.Part)) throw new ExactKernelError('kernel-failure', `SMLib ${operation} did not produce a solid (got ${(part as object | null)?.constructor?.name ?? typeof part}).`);
    return solidOf(part);
  };
  const face = (part: Part, selector: Vec3 | FaceSelector): Face => {
    const { faceNormal, outermost } = Array.isArray(selector) ? { faceNormal: selector as Vec3, outermost: false } : selector as FaceSelector;
    const n = unitVector('Face normal', faceNormal);
    const along = (f: Face) => { const c = f.center(); return c.x * n[0] + c.y * n[1] + c.z * n[2]; };
    const matches = [...part.faces()].filter(f => {
      if (!f.isPlanar) return false;
      const m = f.normalAt();
      return m.x * n[0] + m.y * n[1] + m.z * n[2] > 1 - 1e-9;
    });
    if (outermost && matches.length) return matches.sort((a, b) => along(b) - along(a))[0];
    if (matches.length !== 1) invalid(`Expected exactly one planar face with outward normal [${n.join(', ')}], found ${matches.length}.`);
    return matches[0];
  };
  const faces = (part: Part, selector: FacesSelector): Face[] => {
    if (selector && typeof selector === 'object' && 'faceIndices' in selector) return facesAt(part, selector.faceIndices);
    const list = isFaceSelector(selector) ? [selector] : selector;
    if (!Array.isArray(list)) invalid('Select faces by a normal, a { faceNormal } selector, a list of those, or { faceIndices }.');
    return list.map((sel: Vec3 | FaceSelector) => face(part, sel));
  };
  const sheet = (operation: string, shell: unknown): ExactSheet => {
    if (!(shell instanceof sm.Shell)) throw new ExactKernelError('kernel-failure', `SMLib ${operation} did not produce a sheet (got ${(shell as object | null)?.constructor?.name ?? typeof shell}).`);
    return sheetOf(shell);
  };
  return { sm, solid, face, faces, sheet };
}
