// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// ExactKernel on SMLib through @classcad/smlibwasm 0.6.2 (MIT wrapper by AWV Informatik AG;
// SMLib / USD BRep core Apache-2.0 by NVIDIA). The package's default font module is replaced by
// an empty module when this package is bundled, so `Text()` has no default font.
//
// Moved from CrispCAD's experiments/exact-kernel/src/smlib-kernel.ts (BSD-3-Clause there, same
// author) and relicensed MIT. Its API usage was learned from this repository's native SMLib
// backend (src/kernel/backends/smlib/smlibBackend.ts, src/modeling/backends/smlib/
// nativeLowerer.ts, experiments/kernel-qualification/smlibwasm.mjs; Copyright (c) 2026 CrispCAD
// contributors, Andrii Shylenko and kernelCAD contributors, MIT), from which mass properties,
// path profiles, loft, sweep and STL were added.
//
// smlibwasm instantiates its WebAssembly at import time (top-level await), so it is imported
// lazily in createSmlibKernel and never at module load.
import {
  ExactKernelError,
  type BoundingBox, type ChamferOptions, type EdgeSelector, type ExactKernel, type ExactSolid, type ExactTopology, type FaceSelector, type KernelMemory, type LoftSection, type MassProperties, type StepExportBody, type StepExportOptions, type StepPlacement, type StepImport, type StepImportBody, type BrepImport, type TriangleMesh, type Vec3,
} from './exact-kernel.ts';
import { readStepStructure } from './step-structure.ts';
import { BrepInstanceError, bakeLocations } from './brep-instances.ts';
import { placedCopy, type CopySignature } from './rigid-fit.ts';
import { call, createContext, outlineOf, partOf, polygonOf, sketchOf, solidOf, vec, type Ctx, type Part, type Smlib } from './smlib-context.ts';
import { compatibleSections, originOrders, type LoftPairing, type P3 } from './compatible-sections.ts';
import { exactBoundingBox } from './bbox.ts';
import { planarFaces } from './polytope.ts';
import { flatFaces, loopsOf, nestShells, PLANAR, refuseCrossing, sharePoints, shellsOf, type Loops, type PolyShell } from './polyhedron.ts';
import { createProfileOps } from './smlib-profile.ts';
import { curveEdges, railCurve, sweepAlong } from './smlib-curves.ts';
import { guidedLoft } from './guided-loft.ts';
import { createSheetOps } from './smlib-sheets.ts';
import { createSheetMetalOps } from './smlib-sheetmetal.ts';
import { edgesAt, namedFaces, topologyOf } from './topology.ts';
import { finite, invalid, point, positive, symmetricEigen, unitVector, vertexNormals } from './validate.ts';

/** Default display tessellation: 0.01 mm chord, 10 degrees. */
export const SMLIB_MESH_TOLERANCE = 0.01;
export const SMLIB_MESH_ANGLE = 10;
/** SPDX licence of everything this package runs: the bundle has no font file. */
export const EXACT_KERNEL_LICENCE = 'MIT AND Apache-2.0';

/** How the SMLib WebAssembly is loaded (see `@classcad/smlibwasm/init`), and its limits. Load
 * options only count on the first call in a process or worker; a later call with other options is
 * an error. */
export interface SmlibLoadOptions {
  /** A compiled module, e.g. compiled once and passed to a restarted worker. */
  wasmModule?: WebAssembly.Module;
  wasmBinary?: ArrayBuffer | Uint8Array;
  /** Where to fetch `smlibwasm.wasm` from (default: next to the bundle). */
  locateFile?: (path: string, scriptDirectory: string) => string;
  /**
   * Ceiling for the kernel's WebAssembly memory, in bytes (rounded down to 64 KiB pages; at least
   * the initial 64 MiB). The module itself may grow to 4 GiB; with a ceiling, growth past it fails
   * as an allocation failure does (SMLib reports it as an error, e.g. "ran out of memory", and the
   * kernel should then be discarded). It is enforced at instantiation, on the loaded instance's
   * memory and the loader's heap-resize import: the module's bytes are not changed, so
   * `dist/smlibwasm.wasm` stays the pinned build. Only on the first call; it does not cover the
   * probe worker that runs shell and defeaturing steps in Node and cross-origin-isolated workers
   * (a kernel of its own).
   */
  maxMemoryBytes?: number;
  /** Seconds a guarded step may take (smlibwasm's GUARD_SECONDS, default 20); see
   * `SmlibKernel.setGuardSeconds`. */
  guardSeconds?: number;
}

/** The SMLib kernel: the ExactKernel interface plus SMLib's own limits. */
export interface SmlibKernel extends ExactKernel {
  /**
   * Sets smlibwasm's guard (GUARD_SECONDS, 20 s by default; 0: no limit) and returns the old
   * value. It holds for the process or worker, not this kernel object. Guarded are the steps that
   * can crash or loop: shell, offset, thicken, removeFaces / removeFillets and fillets and
   * chamfers of imported parts (not fillet or chamfer of parts built here). Where a probe worker
   * can run (Node, Web Workers of a cross-origin-isolated page) the step runs there and is ended
   * after this many seconds of wall-clock time. Elsewhere (a browser's main thread, an ordinary
   * Web Worker) it runs in this kernel under SMLib's deadline, which only the long loops of its
   * surface and topology intersections check: a step that spends its time elsewhere is not
   * stopped, so a host needs its own budget too.
   */
  setGuardSeconds(seconds: number): number;
  /** The current guard (seconds; 0: none). */
  guardSeconds(): number;
  /** The memory ceiling the kernel was loaded with (bytes), if any. */
  readonly maxMemoryBytes?: number;
}

const WASM_PAGE = 65536;
let loadedCap: number | undefined;
let capping: { bytes: number; loaded: Promise<typeof import('@classcad/smlibwasm')> } | undefined;

/** Where the default `smlibwasm.wasm` is: next to this bundle (dist/). */
const defaultWasmUrl = () => new URL('./smlibwasm.wasm', import.meta.url);

async function wasmSource(options: SmlibLoadOptions): Promise<WebAssembly.Module | Uint8Array | ArrayBuffer> {
  if (options.wasmModule) return options.wasmModule;
  if (options.wasmBinary) return options.wasmBinary;
  const base = defaultWasmUrl();
  const url = options.locateFile ? options.locateFile('smlibwasm.wasm', new URL('.', base).href) : base.href;
  const node = !!(globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
  if (url.startsWith('file:') || (node && !/^[a-z]+:/i.test(url))) {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    return readFile(url.startsWith('file:') ? fileURLToPath(url) : url);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fetching ${url}: ${response.status} ${response.statusText}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Where the pinned loader hands the module its heap-resize function (Emscripten's
 * `_emscripten_resize_heap`): the import `a`.`D`. Emscripten minifies import names when it links,
 * so the module and its loader agree on these keys, and both are pinned by sha256
 * (BUILD-PROVENANCE.json: `wasm/smlibwasm.wasm`, `wasm/smlibwasm.mjs`); scripts/build.mjs checks
 * the loader's import table for this pair before it bundles it. The import is found by these keys,
 * never by the function's `name`: a minifier that bundles this package renames functions, but it
 * keeps property keys (the WebAssembly module looks its imports up by them).
 */
const RESIZE_HEAP_IMPORT = { module: 'a', name: 'D' } as const;

/**
 * smlibwasm's `instantiateWasm` hook, with the instance's memory held to `maxBytes`. Emscripten
 * grows the heap only through its heap-resize import (RESIZE_HEAP_IMPORT), which calls
 * `memory.grow` (up to four times, asking for 20, 10, 6.7 and 5 % over the old size, never less
 * than the size needed): the import records the size asked for while it runs, and the instance's
 * `grow` refuses a size past the ceiling (a RangeError, which Emscripten takes as a failed
 * allocation) and otherwise grows at most to the ceiling. A `grow` outside that import is refused,
 * so a loader whose import table were not the pinned one fails as out of memory, never past the
 * ceiling.
 */
function cappedInstantiation(options: SmlibLoadOptions, maxBytes: number, fail: (e: Error) => void) {
  const capPages = Math.floor(maxBytes / WASM_PAGE);
  return (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => {
    let requested: number | undefined;
    const mod = imports[RESIZE_HEAP_IMPORT.module] as Record<string, unknown> | undefined;
    const resize = mod?.[RESIZE_HEAP_IMPORT.name];
    if (mod && typeof resize === 'function') {
      mod[RESIZE_HEAP_IMPORT.name] = (size: number) => {
        requested = size >>> 0;
        try { return (resize as (size: number) => number)(size); } finally { requested = undefined; }
      };
    }
    (async () => {
      if (!mod || typeof resize !== 'function') throw new Error(`the loader has no heap-resize import ${RESIZE_HEAP_IMPORT.module}.${RESIZE_HEAP_IMPORT.name} to hold the memory ceiling with`);
      const source = await wasmSource(options);
      const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source as BufferSource);
      if (!WebAssembly.Module.imports(module).some(i => i.module === RESIZE_HEAP_IMPORT.module && i.name === RESIZE_HEAP_IMPORT.name && i.kind === 'function')) {
        throw new Error(`the module imports no function ${RESIZE_HEAP_IMPORT.module}.${RESIZE_HEAP_IMPORT.name}: it is not the pinned smlibwasm build`);
      }
      const instance = await WebAssembly.instantiate(module, imports);
      const memory = Object.values(instance.exports).find((e): e is WebAssembly.Memory => e instanceof WebAssembly.Memory);
      if (!memory) throw new Error('the module exports no memory');
      if (memory.buffer.byteLength > capPages * WASM_PAGE) throw new Error(`the memory ceiling ${maxBytes} bytes is below the module's initial ${memory.buffer.byteLength} bytes`);
      const grow = memory.grow.bind(memory);
      Object.defineProperty(memory, 'grow', {
        configurable: true,
        value: (pages: number) => {
          const current = memory.buffer.byteLength / WASM_PAGE;
          if (requested === undefined || Math.ceil(requested / WASM_PAGE) > capPages || current >= capPages) throw new RangeError(`WebAssembly memory ceiling of ${capPages * WASM_PAGE} bytes reached`);
          return grow(Math.min(pages, capPages - current));
        },
      });
      receive(instance);
    })().catch(e => fail(e instanceof Error ? e : new Error(String(e))));
    return {};
  };
}

async function loadSmlib(options: SmlibLoadOptions) {
  const { init } = await import('@classcad/smlibwasm/init');
  const { maxMemoryBytes, ...rest } = options;
  const load: SmlibLoadOptions = { ...rest };
  delete load.guardSeconds; // (set after loading, in createSmlibKernel)
  try {
    if (maxMemoryBytes === undefined) return await init(load);
    if (!(maxMemoryBytes > 0) || !Number.isFinite(maxMemoryBytes)) invalid('maxMemoryBytes must be a positive number of bytes.');
    const pages = Math.floor(maxMemoryBytes / WASM_PAGE) * WASM_PAGE;
    if (capping) {
      // Loaded (or loading) with a ceiling already: the same one is the same kernel.
      if (pages !== capping.bytes) invalid(`The kernel was loaded with a memory ceiling of ${capping.bytes} bytes; it loads once per process or worker.`);
      return await capping.loaded;
    }
    let fail: (e: Error) => void = () => {};
    const failed = new Promise<never>((_, reject) => { fail = reject; });
    const loaded = Promise.race([init({ instantiateWasm: cappedInstantiation(load, maxMemoryBytes, fail) } as never), failed]);
    capping = { bytes: pages, loaded };
    try {
      const sm = await loaded;
      loadedCap = pages;
      return sm;
    } catch (e) {
      capping = undefined;
      throw e;
    }
  } catch (error) {
    if (error instanceof ExactKernelError) throw error;
    throw new ExactKernelError('invalid-input', `Could not load SMLib: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const tolerances = (options: { tolerance?: number; angleDeg?: number }) => {
  const tolerance = options.tolerance ?? SMLIB_MESH_TOLERANCE, angle = options.angleDeg ?? SMLIB_MESH_ANGLE;
  positive('Tessellation tolerance and angle', tolerance, angle);
  return { tolerance, angle };
};

/** Gap closed between the faces of a polyhedron whose vertices were put onto their planes. */
const SEAM = 1e-6;
/** The faces (outline, then holes) sewn into one closed body. */
function stitched(sm: Smlib, points: readonly Vec3[], faces: readonly Loops[], tolerance?: number): Part {
  // (all wires of a face in one kernel call: `makeFace` cuts its holes out one by one)
  const fromWires = (sm.Sketch as unknown as { _fromWires(wires: unknown[]): InstanceType<Smlib['Sketch']> })._fromWires;
  const sketches = faces.map(f => {
    const wires = f.map(l => { const loop = l.map(i => vec(points[i]!)); return sm.Polyline(...loop, loop[0]!); });
    if (wires.length === 1) return sm.makeFace(wires[0]!);
    const face = fromWires.call(sm.Sketch, wires);
    if (face.faces().length !== 1) invalid('The holes of a polyhedron face must lie inside its outline, apart from each other.');
    return face;
  });
  const body = tolerance === undefined ? sm.stitch(...sketches) : sm.stitch(...sketches, { tolerance });
  if (!(body instanceof sm.Part) || !body.isValid()) return invalid('The polyhedron faces do not close around a valid solid.');
  return body;
}

function primitives({ sm, solid }: Ctx): Pick<ExactKernel, 'box' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'polyhedron'> {
  return {
    box(size) { positive('Box size', ...size); return call('Box', () => solid('Box', sm.Box(size[0], size[1], size[2]))); },
    cylinder(radius, height) { positive('Cylinder radius and height', radius, height); return call('Cylinder', () => solid('Cylinder', sm.Cylinder(radius, height))); },
    cone(bottom, top, height) {
      finite('Cone radii', bottom, top); positive('Cone height', height);
      if (bottom < 0 || top < 0 || !(bottom > 0 || top > 0)) invalid('Cone radii must be non-negative and not both zero.');
      // Centred by its bounding box, like the CAD Script frustum.
      return call('Cone', () => solid('Cone', bottom === top ? sm.Cylinder(bottom, height) : sm.Cone(bottom, top, height)));
    },
    sphere(radius) { positive('Sphere radius', radius); return call('Sphere', () => solid('Sphere', sm.Sphere(radius))); },
    torus(major, minor) {
      positive('Torus radii', major, minor);
      if (minor >= major) invalid('The tube radius must be smaller than the major radius.');
      return call('Torus', () => solid('Torus', sm.Torus(major, minor)));
    },
    polyhedron(points, faces, options = {}) {
      if (!Array.isArray(points) || points.length < 4 || !Array.isArray(faces) || faces.length < 4) invalid('A polyhedron needs at least four points and four faces.');
      for (const p of points) finite('Polyhedron points', p[0], p[1], p[2]);
      const loops = faces.map(f => loopsOf(f, points.length)), { tolerance } = options;
      if (tolerance !== undefined) positive('Polyhedron tolerance', tolerance);
      // Plain outlines as they are: a face SMLib cannot make planar is split into triangles (same surface, same edges).
      const plain = tolerance === undefined && loops.every(f => f.length === 1);
      const shared = plain ? loops : sharePoints(points, loops);
      const flat = plain ? { points, faces: planarFaces(points, loops.map(f => f[0]!)).map(f => [f]) } : flatFaces(points, shared, tolerance ?? PLANAR);
      const shells = shellsOf(flat.points, flat.faces), closed = shells.every(s => s.closed);
      // Outlines that need nothing below keep the path of earlier versions (all shells inside out are turned).
      if (plain && (shells.length === 1 || !closed || shells.every(s => s.volume < 0))) return call('stitch (polyhedron)', () => sm.scope(() => solidOf(stitched(sm, flat.points, flat.faces))));
      if (!closed) invalid('The polyhedron faces do not close around a valid solid.');
      const nested = nestShells(flat.points, shells);
      refuseCrossing(flat.points, flat.faces);
      return call('stitch (polyhedron)', () => sm.scope(() => {
        // Voids are built facing outwards: cut out facing inwards, they confuse `components`.
        const turned = (v: PolyShell) => v.faces.map(f => f.map(l => [...l].reverse()));
        const whole = nested.filter(b => !b.voids.length).flatMap(b => b.body.faces), parts: Part[] = [];
        if (whole.length) parts.push(stitched(sm, flat.points, whole, SEAM));
        for (const { body, voids } of nested) if (voids.length) parts.push(stitched(sm, flat.points, body.faces, SEAM).cut(stitched(sm, flat.points, voids.flatMap(turned), SEAM)) as Part);
        // (Stitching turns every shell outwards again, so bodies with voids are joined as solids.)
        const body = parts.reduce((a, b) => a.fuse(b) as Part);
        const volume = shells.reduce((s, x) => s + x.volume, 0), size = shells.reduce((s, x) => s + Math.abs(x.volume), 0);
        if (!(body instanceof sm.Part) || !body.isValid() || body.solids().length !== nested.length) return invalid('The polyhedron faces do not close around a valid solid.');
        if (!(Math.abs(body.volume - volume) <= 1e-7 * size)) throw new ExactKernelError('kernel-failure', `The polyhedron came out with a volume of ${body.volume} where its faces enclose ${volume}, so it was refused.`);
        return solidOf(body as Part);
      }));
    },
  };
}

/** Sections of straight edges, matched by compatibleSections, as wires of lines. */
function lineWiresOf(sm: Smlib, sections: readonly (readonly P3[])[], pairing: LoftPairing) {
  const matched = compatibleSections(sections, pairing) ?? invalid('The loft sections cannot be matched vertex to vertex.');
  return matched.map(pts => new sm.Wire(pts.map((p, k) => sm.Line(vec(p), vec(pts[(k + 1) % pts.length]!)))));
}

/** Angle (radians) below which two edges meeting at a vertex count as tangent: the vertex is no corner. */
const SMOOTH_ANGLE = 1e-6;

type Edge = InstanceType<Smlib['Edge']>;
const xyz = (v: { x: number; y: number; z: number }): P3 => [v.x, v.y, v.z];

/**
 * pairing 'closest' for sections that are not all straight-edged polygon or path profiles: each
 * section must be a single outline (a path profile's outline as drawn, or the boundary of a
 * profile that is one region without holes: circle, rectangle, rounded rectangle, ...). Then:
 *
 * - all edges straight: as polygons (compatibleSections; different counts by the polar rule);
 * - some edge curved, every section without a corner (a vertex where the edges meet at an angle,
 *   more than SMOOTH_ANGLE): undefined, the loft takes the sections as drawn (OCCT re-starts
 *   only sections with a corner; a circle has no vertex to re-start at);
 * - some edge curved, equal edge counts: each section re-started as straight-edged sections are
 *   (computeOrigin: the vertex and direction where its vertices lie closest to those of the section
 *   before, centred on the centroid of its outline as a curve), keeping every edge's curve (an
 *   edge run backward is the same curve reversed);
 * - some edge curved, different edge counts: refused ('unsupported'). OCCT would split curved
 *   edges by its polar rule; this kernel does that only for straight edges.
 */
function closestCurvedSectionsOf(sm: Smlib, sections: readonly LoftSection[]) {
  const loops = sections.map((s, i) => edgeLoop(s, i));
  if (loops.every(l => l.every(e => e.geomType === 'line'))) {
    return lineWiresOf(sm, loops.map(l => l.map(e => xyz(e.start))), 'closest');
  }
  if (loops.some(l => l.length !== loops[0]!.length)) {
    throw new ExactKernelError('unsupported', `Loft pairing 'closest' matches sections with different edge counts (${loops.map(l => l.length).join(', ')}) only when every edge is straight; these have curved edges. Use pairing 'authored', or give the sections equal edge counts.`);
  }
  const corner = (l: readonly Edge[]) => l.some((e, k) => {
    const before = l[(k + l.length - 1) % l.length]!.tangentAt(1), after = e.tangentAt(0);
    return Math.acos(Math.max(-1, Math.min(1, before.x * after.x + before.y * after.y + before.z * after.z))) > SMOOTH_ANGLE;
  });
  if (!loops.some(corner)) return undefined;
  const frames = loops.map(l => ({ pos: curveCentroid(l), axis: [0, 0, 1] as P3 }));
  const orders = originOrders(loops.map(l => l.map(e => xyz(e.start))), frames);
  const native = sections.map(s => !!outlineOf(s.profile)); // edges as the path drew them
  return loops.map((l, i) => {
    const { start, forward } = orders[i]!, m = l.length;
    // Forward from vertex j: edges j, j + 1, ...; backward: edges j - 1, j - 2, ..., each run the
    // other way. SMLib's loft follows each edge's curve parameter, not its orientation in the wire
    // (an `Edge.reversed()` arc lofts as the arc forward), so lines and circular arcs are made anew
    // from their ends and midpoint in the direction they are run in.
    const edges = Array.from({ length: m }, (_, k) => forward ? l[(start + k) % m]! : l[(((start - 1 - k) % m) + m) % m]!);
    return new sm.Wire(edges.map(e => {
      const [a, b] = forward ? [e.start, e.end] : [e.end, e.start];
      if (e.geomType === 'line') return sm.Line(xyz(a), xyz(b));
      if (e.geomType === 'circle') return sm.ThreePointArc(xyz(a), xyz(e.pointAt(0.5)), xyz(b));
      if (forward && native[i]) return e;
      throw new ExactKernelError('unsupported', `Loft pairing 'closest' would run section ${i + 1} ${forward ? 'from another vertex' : 'the other way round'}, and it has a ${e.geomType} edge, which this kernel re-starts only as drawn in a path profile; it re-starts lines and circular arcs. Use pairing 'authored', or draw the section from the vertex and in the direction it pairs with.`);
    }));
  });
}

/** A section's outline as a closed chain of edges (edge k ends where edge k + 1 starts), placed at `at`. */
function edgeLoop(section: LoftSection, index: number): Edge[] {
  const unsupported = (why: string): never => { throw new ExactKernelError('unsupported', `Loft pairing 'closest' needs single-outline sections; section ${index + 1} ${why}. Use pairing 'authored' for it.`); };
  let wire = outlineOf(section.profile);
  if (!wire) {
    const faces = [...sketchOf(section.profile).faces()];
    if (faces.length !== 1) unsupported(`has ${faces.length} regions`);
    if ([...faces[0]!.innerWires()].length) unsupported('has holes');
    wire = faces[0]!.outerWire();
  }
  const edges = [...wire.translate(vec(section.at)).edges()];
  const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 1e-7;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k]!, next = edges[(k + 1) % edges.length]!;
    if (!near(e.end, next.start)) unsupported('is not one closed chain of edges');
    if (e.isClosed && edges.length > 1) unsupported('has a closed edge among others');
  }
  return edges;
}

/** Centroid of a closed chain of edges as a curve (Simpson's rule along each edge's length). */
function curveCentroid(edges: readonly Edge[]): P3 {
  const N = 64; // intervals per edge (even)
  let len = 0;
  const c: [number, number, number] = [0, 0, 0];
  for (const e of edges) {
    const l = e.length;
    for (let k = 0; k <= N; k++) {
      const w = (k === 0 || k === N ? 1 : k % 2 ? 4 : 2) * l / (3 * N), p = e.pointAt(k / N);
      c[0] += w * p.x; c[1] += w * p.y; c[2] += w * p.z;
    }
    len += l;
  }
  return [c[0] / len, c[1] / len, c[2] / len];
}

function sweeps(ctx: Ctx): Pick<ExactKernel, 'extrude' | 'revolve' | 'loft' | 'sweep'> {
  const { sm, solid } = ctx;
  return {
    extrude(p, height) { positive('Extrusion height', height); return call('extrude', () => solid('extrude', sm.extrude(sketchOf(p), height))); },
    revolve(p, degrees) {
      finite('Revolution angle', degrees);
      if (degrees === 0 || Math.abs(degrees) > 360) invalid('Revolution angle must be in (0, 360] degrees in magnitude.');
      return call('revolve', () => sm.scope(() => {
        // Sketch Y becomes world Z: rotate the XY sketch +90 degrees about X.
        const upright = sketchOf(p).rotate(sm.Axis.X, 90);
        const part = sm.revolve(upright, sm.Axis.Z, Math.abs(degrees));
        return solid('revolve', degrees < 0 ? part.mirror(new sm.Plane([0, 0, 0], undefined, [0, 1, 0])) : part);
      }));
    },
    loft(sections, options = {}) {
      if (!Array.isArray(sections) || sections.length < 2) invalid('A loft needs at least two sections.');
      for (const s of sections) finite('Loft section position', ...s.at);
      const pairing = options.pairing ?? 'authored';
      if (pairing !== 'authored' && pairing !== 'closest') invalid(`Unknown loft pairing '${String(pairing)}' (authored or closest).`);
      const { rails, startTangent, endTangent } = options, tangent = startTangent !== undefined || endTangent !== undefined;
      if (rails !== undefined && (!Array.isArray(rails) || !rails.length)) invalid('Loft rails are a list of at least one curve.');
      if (options.ruled && (rails || tangent)) invalid('A ruled loft runs straight from section to section: it takes no rails and no end tangents.');
      if (rails && tangent) throw new ExactKernelError('unsupported', 'A loft takes rails or end tangents, not both: along rails, the rails set the direction at the ends.');
      if (options.closed && (rails || tangent)) throw new ExactKernelError('unsupported', 'A closed loft has no ends: it takes no rails and no end tangents.');
      if (options.closed && sections.length < 3) invalid('A closed loft needs at least three sections.');
      return call('loft', () => sm.scope(() => {
        const ruled = !!options.ruled;
        if (rails || tangent || options.closed || sections.some(s => s.normal !== undefined || s.xAxis !== undefined)) {
          const curves = (rails ?? []).map((r, i) => railCurve(curveEdges(sm, r), `rail ${i + 1}`));
          return solid('loft', guidedLoft(sm, sections, { rails: curves, start: startTangent, end: endTangent, ruled, closest: pairing === 'closest', closed: !!options.closed }));
        }
        // Straight-edged single outlines with different vertex counts get vertices inserted as
        // OCCT's ThruSections inserts them; with equal counts they are re-started as OCCT does only
        // for pairing 'closest' (compatible-sections.ts). 'authored' equal counts take the path below,
        // as in 0.1.4: vertex i joins vertex i as drawn.
        const counts = sections.map(s => polygonOf(s.profile)?.length);
        const unequal = counts.some(c => c !== counts[0]);
        if (counts.every(c => c !== undefined) && (unequal || pairing === 'closest')) {
          return solid('loft', sm.loft(lineWiresOf(sm, sections.map(s => polygonOf(s.profile)!.map(p => [p[0] + s.at[0], p[1] + s.at[1], p[2] + s.at[2]] as const)), pairing), { ruled }));
        }
        if (pairing === 'closest') {
          const closest = closestCurvedSectionsOf(sm, sections);
          if (closest) return solid('loft', sm.loft(closest, { ruled }));
        }
        // Path profiles loft through their outlines as drawn, so vertex i joins vertex i (ProfileHandle).
        const outlines = sections.every(s => outlineOf(s.profile)) ? sections.map(s => outlineOf(s.profile)!.translate(vec(s.at))) : undefined;
        const profiles = outlines ?? sections.map(s => sketchOf(s.profile).translate(vec(s.at)));
        return solid('loft', sm.loft(profiles, { ruled }));
      }));
    },
    sweep: (p, rail, options = {}) => sweepAlong(ctx, p, rail, options),
  };
}

function booleansAndTransforms({ sm, solid }: Ctx): Pick<ExactKernel, 'union' | 'subtract' | 'intersect' | 'splitByPlane' | 'translate' | 'rotate' | 'mirror' | 'scale'> {
  return {
    union: (first, ...rest) => call('fuse', () => solid('fuse', rest.length ? sm.fuse(partOf(first), ...rest.map(partOf)) : partOf(first))),
    subtract: (base, ...cutters) => call('cut', () => solid('cut', cutters.length ? sm.cut(partOf(base), ...cutters.map(partOf)) : partOf(base))),
    intersect: (first, ...rest) => call('intersect', () => solid('intersect', rest.length ? sm.intersect(partOf(first), ...rest.map(partOf)) : partOf(first))),
    splitByPlane: (s, normal, offset) => {
      const n = unitVector('Split normal', normal); finite('Split offset', offset);
      return call('split', () => {
        const [above, below] = sm.split(partOf(s), new sm.Plane([n[0] * offset, n[1] * offset, n[2] * offset], undefined, n), 'both');
        return [solid('split', above), solid('split', below)];
      });
    },
    translate: (s, v) => { finite('Translation', ...v); return call('translate', () => solidOf(partOf(s).translate(vec(v)))); },
    rotate: (s, axis, degrees, pivot = [0, 0, 0]) => {
      const n = unitVector('Rotation axis', axis); finite('Rotation angle and pivot', degrees, ...pivot);
      return call('rotate', () => solidOf(partOf(s).rotate(new sm.Axis(vec(pivot), n), degrees)));
    },
    mirror: (s, normal, origin = [0, 0, 0]) => {
      const n = unitVector('Mirror normal', normal); finite('Mirror origin', ...origin);
      return call('mirror', () => solidOf(partOf(s).mirror(new sm.Plane(vec(origin), undefined, n))));
    },
    scale: (s, f) => {
      finite('Scale factors', ...f);
      if (f.some(v => v === 0)) invalid('A zero scale factor flattens the solid.');
      return call('scale', () => solidOf(partOf(s).scale(vec(f), [0, 0, 0])));
    },
  };
}

function features(ctx: Ctx): Pick<ExactKernel, 'fillet' | 'chamfer' | 'shell' | 'draft' | 'topology' | 'nameFaces' | 'removeFillets' | 'removeFaces' | 'offsetFaces'> {
  const { sm, solid, face, faces } = ctx;
  const edgesOf = (part: Part, selector: EdgeSelector) => {
    if (selector === 'all') return part.edges();
    if (selector && typeof selector === 'object' && 'edgeIndices' in selector) {
      if (!Array.isArray(selector.edgeIndices)) invalid('edgeIndices must be an array of edge indices.');
      try { return edgesAt(part, selector.edgeIndices); } catch (error) { if (error instanceof RangeError) invalid(error.message); throw error; }
    }
    return face(part, selector as FaceSelector).edges();
  };
  return {
    fillet: (s, radius, edges = 'all', options) => {
      if (typeof radius === 'number') {
        positive('Fillet radius', radius);
      } else if (radius && typeof radius === 'object' && 'start' in radius && 'end' in radius) {
        positive('Fillet start radius', radius.start);
        positive('Fillet end radius', radius.end);
      } else {
        invalid('Fillet radius must be a positive number or { start, end }.');
      }
      if (options?.setback !== undefined) positive('Fillet setback', options.setback);
      return call('fillet', () => solid('fillet', options ? sm.fillet(edgesOf(partOf(s), edges), radius, options) : sm.fillet(edgesOf(partOf(s), edges), radius)));
    },
    chamfer: (s, distance, edges = 'all', options) => {
      positive('Chamfer distance', distance);
      if (options) checkBevel(options);
      return call('chamfer', () => {
        const part = partOf(s), chosen = edgesOf(part, edges);
        if (!options) return solid('chamfer', sm.chamfer(chosen, distance));
        return solid('chamfer', sm.chamfer(chosen, distance, { length2: options.distance2 ?? null, angle: options.angle ?? null, reference: faces(part, options.reference) }));
      });
    },
    draft: (s, selected, angle, neutral) => {
      finite('Draft angle', angle);
      if (angle === 0 || Math.abs(angle) >= 90) invalid('The draft angle must lie between -90 and 90 degrees and not be 0.');
      const n = unitVector('Pull direction', neutral?.normal);
      const origin = point('Neutral plane origin', neutral.origin);
      return call('draft', () => {
        const part = partOf(s), chosen = faces(part, selected);
        if (!chosen.length) invalid('Select at least one face.');
        return solid('draft', sm.draft(part, chosen, angle, new sm.Plane(vec(origin), undefined, n)));
      });
    },
    topology: (s): ExactTopology => call('topology', () => sm.scope(() => topologyOf(partOf(s)))),
    nameFaces: (s, names) => {
      if (!Array.isArray(names) || names.some(n => n !== null && typeof n !== 'string')) invalid('Face names must be strings or null.');
      return call('named', () => {
        try { return solid('named', namedFaces(partOf(s), names)); } catch (error) { if (error instanceof RangeError) invalid(error.message); throw error; }
      });
    },
    shell: (s, thickness, openFaces = [], options = {}) => {
      positive('Shell thickness', thickness);
      const { direction = 'inward', corners } = options;
      if (direction !== 'inward' && direction !== 'outward') invalid("The shell direction must be 'inward' or 'outward'.");
      if (corners !== undefined && corners !== 'round' && corners !== 'sharp') invalid("Shell corners must be 'round' or 'sharp'.");
      return call('shell', () => {
        const part = partOf(s), open = faces(part, openFaces);
        return solid('shell', sm.shell(part, thickness, open.length ? open : null, { outward: direction === 'outward', corners: corners ?? null }));
      });
    },
    removeFillets: (s, selected, options = {}) => {
      const { partial = false } = options;
      if (typeof partial !== 'boolean') invalid('removeFillets partial option must be a boolean.');
      return call('removeFillets', () => {
        const part = partOf(s);
        const chosen = selected === undefined ? null : faces(part, selected);
        if (chosen && !chosen.length) invalid('Select at least one fillet face.');
        return solid('removeFillets', sm.removeFillets(part, chosen, { partial }));
      });
    },
    removeFaces: (s, selected, options = {}) => {
      const { partial = false } = options;
      if (typeof partial !== 'boolean') invalid('removeFaces partial option must be a boolean.');
      return call('removeFaces', () => {
        const part = partOf(s), chosen = faces(part, selected);
        if (!chosen.length) invalid('Select at least one face.');
        return solid('removeFaces', sm.removeFaces(part, chosen, { partial }));
      });
    },
    offsetFaces: (s, selected, distance) => {
      finite('Face offset distance', distance);
      if (distance === 0) invalid('Face offset distance must be non-zero.');
      return call('offsetFaces', () => {
        const part = partOf(s), chosen = faces(part, selected);
        if (!chosen.length) invalid('Select at least one face.');
        return solid('offsetFaces', sm.offsetFaces(part, chosen, distance));
      });
    },
  };
}

/** The options of an asymmetric chamfer: one of distance2 and angle, with a reference face. */
function checkBevel(options: ChamferOptions): void {
  if ((options.distance2 === undefined) === (options.angle === undefined)) invalid('An asymmetric chamfer takes either distance2 or angle.');
  if (options.distance2 !== undefined) positive('Chamfer distance2', options.distance2);
  if (options.angle !== undefined && !(options.angle > 0 && options.angle < 90)) invalid('The chamfer angle must lie between 0 and 90 degrees.');
  if (!options.reference) invalid('An asymmetric chamfer needs the reference face its distance is measured on.');
}

function measures({ sm }: Ctx): Pick<ExactKernel, 'volume' | 'area' | 'bbox' | 'massProperties' | 'isValid' | 'solidCount' | 'components'> {
  return {
    volume: s => call('volume', () => partOf(s).volume),
    area: s => call('area', () => partOf(s).area),
    // Not SMLib's bbox(): it misses interior extremes of some rotated spheres (see bbox.ts).
    bbox: (s): BoundingBox => call('bbox', () => exactBoundingBox(partOf(s))),
    massProperties: (s): MassProperties => call('massProperties', () => {
      const p = partOf(s).massProperties(1);
      const I = p.inertia, sym = (i: number, j: number) => (I[i][j] + I[j][i]) / 2;
      const inertia: MassProperties['inertia'] = [[I[0][0], sym(0, 1), sym(0, 2)], [sym(0, 1), I[1][1], sym(1, 2)], [sym(0, 2), sym(1, 2), I[2][2]]];
      const { values, vectors } = symmetricEigen(inertia);
      return { volume: p.volume, centroid: [p.center.x, p.center.y, p.center.z], inertia, principalMoments: values, principalAxes: vectors };
    }),
    isValid: s => call('isValid', () => partOf(s).isValid()),
    solidCount: s => call('solids', () => sm.scope(() => partOf(s).solids().length)),
    components: s => call('solids', () => [...partOf(s).solids()].map(solidOf)),
  };
}

/** Warnings are not failures (results are checked by measure); `importStepBodies` collects the
 * reader's own while it runs. */
const ignoreWarning = (): void => { /* see above */ };
export const DEFAULT_MAX_STEP_BODIES = 1000;
const STEP_MAGIC = 'ISO-10303-21';
const END_MARK = /END-ISO-10303-21;\s*$/;
/** The text without the NUL and SUB bytes some writers pad files with after the end marker. */
function unpadded(text: string): string {
  let end = text.length;
  while (end > 0 && (text.charCodeAt(end - 1) === 0 || text.charCodeAt(end - 1) === 26)) end--;
  return text.slice(0, end);
}

function stepText(data: string | Uint8Array): string {
  if (typeof data === 'string') return data;
  if (data instanceof Uint8Array) {
    let text = '';
    for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return text;
  }
  return invalid('STEP input must be text or bytes (a Uint8Array).');
}

function importStepBodies(sm: Smlib, data: string | Uint8Array, maxBodies: number): StepImport {
  const text = stepText(data);
  if (!text.length) invalid('STEP input must not be empty.');
  // A STEP file (ISO 10303-21) starts with its magic, after an optional byte-order mark.
  if (!text.replace(/^\uFEFF|^\xEF\xBB\xBF/, '').trimStart().startsWith(STEP_MAGIC)) invalid('This is not a STEP file: it does not start with ISO-10303-21.');
  // A file cut short (a partial download, a size limit) misses its end marker; refuse it as such
  // rather than reading the entities that happen to be complete.
  if (!END_MARK.test(unpadded(text))) invalid('The STEP file is incomplete: it does not end with END-ISO-10303-21; (was it cut short?).');
  const notes: string[] = [];
  let result: unknown;
  sm.setWarningHandler(message => { notes.push(String(message)); });
  try {
    result = sm.fromStep(text, { strict: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof sm.KernelError) throw new ExactKernelError('kernel-failure', `SMLib fromStep failed: ${message}`, { cause: error });
    if (error instanceof sm.ModelingError) {
      // Strict reading: a body the reader cannot build, or a file without bodies.
      throw new ExactKernelError('unsupported', /holds no B-rep/.test(message) ? 'The STEP file holds no solid (no B-rep body).' : `The STEP file cannot be read exactly: ${message.replace(/^import STEP: /, '')}`, { cause: error });
    }
    // The parser's own errors (bad syntax, truncated text, entities that do not resolve).
    throw new ExactKernelError('invalid-input', `The STEP file is malformed: ${message}`, { cause: error });
  } finally {
    sm.setWarningHandler(ignoreWarning);
  }
  const found: unknown[] = Array.isArray(result) ? [...result] : [result];
  const dispose = () => found.forEach(b => (b as { dispose?: () => void })?.dispose?.());
  try {
    if (!found.length) throw new ExactKernelError('unsupported', 'The STEP file holds no solid (no B-rep body).');
    if (found.length > maxBodies) throw new ExactKernelError('unsupported', `The STEP file holds ${found.length} bodies; at most ${maxBodies} can be imported.`);
    const label = (b: { name?: string | null }, i: number) => b.name ? `body ${i + 1} ('${b.name}')` : `body ${i + 1}`;
    found.forEach((b, i) => {
      if (!(b instanceof sm.Part)) {
        const kind = b instanceof sm.Shell ? 'an open surface (a sheet), not a closed solid' : `not a solid (${(b as object | null)?.constructor?.name ?? typeof b})`;
        throw new ExactKernelError('unsupported', `The STEP file's ${label(b as { name?: string }, i)} is ${kind}.`);
      }
      const valid = call('isValid', () => b.isValid());
      const volume = valid ? call('volume', () => b.volume) : 0;
      if (!valid || !(volume > 0)) throw new ExactKernelError('unsupported', `The STEP file's ${label(b, i)} is not a valid closed solid, even after repair.`);
    });
  } catch (error) {
    dispose();
    throw error;
  }
  const bodies: StepImportBody[] = (found as Part[]).map(part => {
    const color = part.color as readonly number[] | null;
    return { solid: solidOf(part), name: typeof part.name === 'string' && part.name ? part.name : null, color: color ? [Number(color[0]), Number(color[1]), Number(color[2])] : null, occurrence: null, instanceOf: null, placement: null };
  });
  // The product structure is read from the text separately (the reader does not return it) and
  // kept only when it matches the reader's bodies one for one, in count and names.
  let structure: StepImport['structure'] = 'unknown';
  try {
    const read = readStepStructure(text);
    if (read.bodies.length === bodies.length && read.names.every((name, i) => name === bodies[i].name)) {
      bodies.forEach((body, i) => { body.occurrence = read.bodies[i]; });
      structure = read.assembly ? 'assembly' : 'flat';
      linkCopies(sm, found as Part[], read.solids, bodies, notes);
    } else notes.push(`The product structure was not kept: it lists ${read.bodies.length} bodies where the reader built ${bodies.length}, or names them differently; the bodies are imported without it.`);
  } catch (error) {
    notes.push(`The product structure was not kept: ${error instanceof Error ? error.message : String(error)}.`);
  }
  return { bodies, notes, structure };
}

/** A .brep reader message without its function prefix. */
const brepMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^fromBrep: /, '');

/** Bytes of an ASCII .brep file: its banner within the first 512 bytes. */
function isAsciiBrep(data: Uint8Array): boolean {
  return String.fromCharCode(...data.subarray(0, 512)).includes('CASCADE Topology');
}

/** One reading of a .brep file: its parts (each valid or not) and how many shells and faces. */
interface BrepReading { parts: Part[]; valid: number; shells: number; notes: string[] }

/** Read with smlibwasm's reader (strictly: a solid, shell or face it cannot build is an error). */
function readBrep(sm: Smlib, input: string | Uint8Array, heal: boolean): BrepReading {
  const notes: string[] = [];
  let result: unknown;
  sm.setWarningHandler(message => { notes.push(String(message).replace(/^fromBrep: /, '')); });
  try {
    result = sm.fromBrep(input, { strict: true, check: true, heal });
  } finally {
    sm.setWarningHandler(ignoreWarning);
  }
  const found: unknown[] = Array.isArray(result) ? [...result] : [result];
  const parts = found.filter((b): b is Part => b instanceof sm.Part);
  found.filter(b => !(b instanceof sm.Part)).forEach(b => (b as { dispose?: () => void })?.dispose?.());
  const valid = parts.filter(b => call('isValid', () => b.isValid()) && call('volume', () => b.volume) > 0).length;
  return { parts, valid, shells: found.length - parts.length, notes };
}

/** The reader's refusal as an ExactKernelError. */
function brepError(sm: Smlib, error: unknown): ExactKernelError {
  const message = brepMessage(error);
  if (error instanceof sm.KernelError) return new ExactKernelError('kernel-failure', `SMLib fromBrep failed: ${message}`, { cause: error });
  if (error instanceof sm.ModelingError) return new ExactKernelError('unsupported', `The .brep file cannot be read exactly: ${message}`, { cause: error });
  if (/holds no solid, shell or face/.test(message)) return new ExactKernelError('unsupported', 'The .brep file holds no faces (only wires, edges or points).', { cause: error });
  if (/has no "CASCADE Topology" banner/.test(message)) return new ExactKernelError('invalid-input', 'This is not a .brep file: it has no "CASCADE Topology" banner.', { cause: error });
  if (/the shape is broken/.test(message)) return new ExactKernelError('unsupported', `The .brep file cannot be read exactly: ${message}`, { cause: error });
  // Parse errors (cut short, malformed) and anything else the reader refuses.
  return new ExactKernelError('invalid-input', `The .brep file is malformed: ${message}`, { cause: error });
}

function importBrepBodies(sm: Smlib, data: string | Uint8Array, maxBodies: number): BrepImport {
  if (typeof data !== 'string' && !(data instanceof Uint8Array)) invalid('.brep input must be text or bytes (a Uint8Array).');
  if (!data.length) invalid('The .brep file is empty.');
  // The file's locations are written into its geometry first (src/brep-instances.ts): the reader
  // places a shape used at several places by its first use only. Binary files are read as they are.
  let input: string | Uint8Array = data;
  try {
    if (typeof data === 'string') input = bakeLocations(data);
    else if (isAsciiBrep(data)) input = bakeLocations(stepText(data));
  } catch (error) {
    if (error instanceof BrepInstanceError) throw new ExactKernelError('invalid-input', `The .brep file is malformed: ${error.message}.`, { cause: error });
    throw error;
  }
  const dispose = (list: readonly Part[]) => list.forEach(b => b.dispose());
  let reading: BrepReading | undefined, refusal: ExactKernelError | undefined;
  try { reading = readBrep(sm, input, false); } catch (error) { refusal = brepError(sm, error); }
  // The reader alone leaves some shapes of files written by FreeCAD as shells where they are
  // solids, or as solids it does not find valid (faces of revolution with seams), or broken. The
  // kernel's healer then reads them as FreeCAD measures them; its reading is taken only when it
  // gives more valid solids than the first reading, none invalid, and loses no shape (it can join
  // touching solids into one: a pin header's eight shells became one solid).
  const lacking = refusal ? /cannot be read exactly: the shape is broken/.test(refusal.message) : reading!.shells > 0 || reading!.valid < reading!.parts.length;
  if (lacking) {
    let healed: BrepReading | undefined;
    try { healed = readBrep(sm, input, true); } catch { /* the first reading stands */ }
    const before = reading ? { parts: reading.parts.length, valid: reading.valid, shells: reading.shells } : { parts: 0, valid: 0, shells: 0 };
    if (healed && healed.valid === healed.parts.length && healed.parts.length >= before.parts && healed.valid > before.valid && healed.parts.length + healed.shells >= before.parts + before.shells) {
      if (reading) dispose(reading.parts);
      const was = refusal ? `refused it (${refusal.message.replace(/^The \.brep file cannot be read exactly: /, '')})` : `gave ${before.valid} valid solids, ${before.parts - before.valid} invalid and ${before.shells} shells`;
      healed.notes.unshift(`Read with the kernel's healer: the reader alone ${was}; healed, ${healed.valid} valid solids and ${healed.shells} shells.`);
      reading = healed;
      refusal = undefined;
    } else if (healed) dispose(healed.parts);
  }
  if (refusal) throw refusal;
  const { parts: solids, shells: sheets, notes } = reading!;
  try {
    if (solids.length > maxBodies) throw new ExactKernelError('unsupported', `The .brep file holds ${solids.length} solids; at most ${maxBodies} can be imported.`);
    solids.forEach((b, i) => {
      const valid = call('isValid', () => b.isValid());
      const volume = valid ? call('volume', () => b.volume) : 0;
      if (!valid || !(volume > 0)) throw new ExactKernelError('unsupported', `The .brep file's solid ${i + 1} is not a valid closed solid.`);
    });
  } catch (error) {
    dispose(solids);
    throw error;
  }
  return { bodies: solids.map(part => ({ solid: solidOf(part) })), sheets, notes };
}

/** A placement given to exportStep: finite, with a proper orthonormal rotation. */
function checkPlacement(placement: StepPlacement, i: number): StepPlacement {
  const bad = () => invalid(`The placement of STEP body ${i + 1} must be { rotation: 3 rows of 3 numbers, proper and orthonormal, translation: [x, y, z] }.`);
  if (!placement || typeof placement !== 'object' || !Array.isArray(placement.rotation) || placement.rotation.length !== 3 || !Array.isArray(placement.translation) || placement.translation.length !== 3) bad();
  const r = placement.rotation;
  if (r.some(row => !Array.isArray(row) || row.length !== 3 || row.some(v => typeof v !== 'number' || !Number.isFinite(v))) || placement.translation.some(v => typeof v !== 'number' || !Number.isFinite(v))) bad();
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
    const d = r[0][a] * r[0][b] + r[1][a] * r[1][b] + r[2][a] * r[2][b];
    if (Math.abs(d - (a === b ? 1 : 0)) > 1e-9) bad();
  }
  const det = r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1]) - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0]) + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0]);
  if (det < 0) bad();
  return placement;
}

/** A STEP real: always with a decimal point, exponent in capitals. */
const stepReal = (v: number) => (Object.is(v, -0) ? 0 : v).toPrecision(17).replace('e', 'E');
const stepString = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * exportStep with placements: smlibwasm's assembly writer (one PRODUCT per distinct solid, one
 * occurrence per body), whose occurrences it places at the origin; each occurrence's placement
 * (AXIS2_PLACEMENT_3D, one per occurrence) and name are then set here. The writer emits, per body
 * in order, one ITEM_DEFINED_TRANSFORMATION and one NEXT_ASSEMBLY_USAGE_OCCURRENCE.
 */
function exportAssembly(sm: Smlib, bodies: { part: Part; name?: string; color?: readonly [number, number, number]; placement?: StepPlacement; solid: ExactSolid }[], product: string | undefined): string {
  const text = call('toStep', () => sm.scope(() => {
    const items = new Map<ExactSolid, unknown>();
    const list = bodies.map(({ part, name, color, solid }) => {
      let item = items.get(solid);
      if (!item) {
        let shape = name === undefined ? part : part.named(name);
        if (color !== undefined) shape = shape.colored([color[0], color[1], color[2]]);
        items.set(solid, item = shape);
      }
      return item;
    });
    return sm.toStep(list as Part[], { name: product ?? 'assembly', assembly: true });
  }));
  const lines = text.split('\n');
  const entity = /^#(\d+)=(.*);$/;
  const byId = new Map<number, number>();
  let maxId = 0;
  lines.forEach((line, n) => {
    const m = entity.exec(line);
    if (m) { byId.set(Number(m[1]), n); maxId = Math.max(maxId, Number(m[1])); }
  });
  // The last ENDSEC closes the DATA section (the first closes the header).
  const endData = lines.lastIndexOf('ENDSEC;');
  const transforms: number[] = [], usages: number[] = [];
  lines.forEach((line, n) => {
    if (/^#\d+=ITEM_DEFINED_TRANSFORMATION\(/.test(line)) transforms.push(n);
    else if (/^#\d+=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/.test(line)) usages.push(n);
  });
  if (transforms.length !== bodies.length || usages.length !== bodies.length || endData < 0) {
    throw new ExactKernelError('kernel-failure', `exportStep: the assembly writer wrote ${transforms.length} placements for ${bodies.length} bodies.`);
  }
  const added: string[] = [];
  const add = (body: string) => { added.push(`#${++maxId}=${body};`); return maxId; };
  bodies.forEach((body, i) => {
    const placement = body.placement;
    if (placement) {
      const place = /,#(\d+)\);$/.exec(lines[transforms[i]]);
      const at = place ? byId.get(Number(place[1])) : undefined;
      if (at === undefined || !/^#\d+=AXIS2_PLACEMENT_3D\(/.test(lines[at])) throw new ExactKernelError('kernel-failure', 'exportStep: unexpected assembly placement.');
      const r = placement.rotation, t = placement.translation;
      const point = add(`CARTESIAN_POINT('',(${t.map(stepReal).join(',')}))`);
      const z = add(`DIRECTION('',(${[r[0][2], r[1][2], r[2][2]].map(stepReal).join(',')}))`);
      const x = add(`DIRECTION('',(${[r[0][0], r[1][0], r[2][0]].map(stepReal).join(',')}))`);
      lines[at] = lines[at].replace(/=AXIS2_PLACEMENT_3D\(.*\);$/, `=AXIS2_PLACEMENT_3D('',#${point},#${z},#${x});`);
    }
    if (body.name !== undefined) {
      lines[usages[i]] = lines[usages[i]].replace(/^(#\d+=NEXT_ASSEMBLY_USAGE_OCCURRENCE\('[^']*',)'(?:[^']|'')*'/, (_, head: string) => head + stepString(body.name!));
    }
  });
  lines.splice(endData, 0, ...added);
  return lines.join('\n');
}

/** Marks the bodies that are placed copies of an earlier body of the same STEP solid. */
function linkCopies(sm: Smlib, parts: Part[], solids: number[], bodies: StepImportBody[], notes: string[]) {
  const first = new Map<number, number>(), signatures = new Map<number, CopySignature>();
  const repeated = new Set(solids.filter((id, i) => solids.indexOf(id) !== i));
  const signature = (i: number) => {
    let found = signatures.get(i);
    if (!found) {
      found = call('massProperties', () => sm.scope(() => {
        const part = parts[i], p = part.massProperties(1), I = p.inertia;
        return {
          vertices: [...part.vertices()].map(v => { const q = v.point; return [q.x, q.y, q.z] as Vec3; }),
          edges: part.edges().length, faces: part.faces().length, volume: p.volume, centroid: [p.center.x, p.center.y, p.center.z] as Vec3,
          inertia: [0, 1, 2].map(r => [0, 1, 2].map(c => (I[r][c] + I[c][r]) / 2)),
        };
      }));
      signatures.set(i, found);
    }
    return found;
  };
  let refused = 0;
  solids.forEach((solid, i) => {
    if (!repeated.has(solid)) return;
    const original = first.get(solid);
    if (original === undefined) { first.set(solid, i); return; }
    const placement = placedCopy(signature(original), signature(i));
    if (placement) { bodies[i].instanceOf = original; bodies[i].placement = placement; } else refused++;
  });
  if (refused) notes.push(`${refused} occurrences of repeated parts are not placed copies of their first occurrence on the geometry (mirrored, or read differently); they are imported as bodies of their own.`);
}

const MAX_STEP_NAME = 1000;
function stepName(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.length || value.length > MAX_STEP_NAME || [...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    invalid(`${what} must be a non-empty string of at most ${MAX_STEP_NAME} characters without control characters.`);
  return value as string;
}
function exportStep(sm: Smlib, input: ExactSolid | readonly StepExportBody[], options: StepExportOptions): string {
  if (!options || typeof options !== 'object') invalid('exportStep options must be an object.');
  const product = stepName(options.product, 'The STEP product name');
  if (!Array.isArray(input)) {
    const part = partOf(input as ExactSolid);
    return call('toStep', () => sm.toStep(part, product === undefined ? {} : { name: product }));
  }
  const bodies = input as readonly StepExportBody[];
  if (!bodies.length) invalid('exportStep needs at least one body.');
  const prepared = bodies.map((body, i) => {
    if (!body || typeof body !== 'object') invalid(`exportStep body ${i + 1} must be { solid, name?, color? }.`);
    const part = partOf(body.solid), name = stepName(body.name, `The name of STEP body ${i + 1}`), color = body.color;
    if (color !== undefined && (!Array.isArray(color) || color.length !== 3 || color.some(c => typeof c !== 'number' || !(c >= 0 && c <= 1))))
      invalid(`The colour of STEP body ${i + 1} must be [r, g, b] with each from 0 to 1.`);
    const placement = body.placement === undefined ? undefined : checkPlacement(body.placement, i);
    return { part, name, color: color as readonly [number, number, number] | undefined, placement, solid: body.solid };
  });
  if (prepared.some(body => body.placement !== undefined)) return exportAssembly(sm, prepared, product);
  return call('toStep', () => sm.scope(() => {
    // `named` and `colored` return new shapes that share the B-rep; the scope frees them.
    const items = prepared.map(({ part, name, color }) => {
      let item = name === undefined ? part : part.named(name);
      if (color !== undefined) item = item.colored([color[0], color[1], color[2]]);
      return item;
    });
    const name = product ?? (prepared.length === 1 ? prepared[0].name : undefined);
    return sm.toStep(items, name === undefined ? {} : { name });
  }));
}

function exchange({ sm, solid }: Ctx): Pick<ExactKernel, 'tessellate' | 'exportStl' | 'exportStep' | 'importStep' | 'importStepBodies' | 'importBrepBodies'> {
  return {
    tessellate: (s, options = {}): TriangleMesh => {
      const { tolerance, angle } = tolerances(options);
      return call('mesh', () => sm.scope(() => {
        const mesh = partOf(s).mesh(tolerance, angle);
        const positions = Float64Array.from(mesh.vertices), indices = Uint32Array.from(mesh.triangles);
        return { positions, normals: vertexNormals(positions, indices), indices };
      }));
    },
    exportStl: (s, options = {}) => {
      const { tolerance, angle } = tolerances(options);
      return call('toStl', () => sm.toStl(partOf(s), { tolerance, angle }));
    },
    exportStep: (s, options = {}) => exportStep(sm, s, options),
    importStep: text => {
      if (typeof text !== 'string' || !text.length) invalid('STEP input must be non-empty text.');
      return call('fromStep', () => {
        const result: unknown = sm.fromStep(text);
        // A file of several bodies comes back as a list; join them into one (disjoint) part.
        if (Array.isArray(result) && result.length && result.every(r => r instanceof sm.Part)) {
          const parts = result as Part[];
          return solid('fromStep', parts.length === 1 ? parts[0] : sm.fuse(parts[0], ...parts.slice(1)));
        }
        return solid('fromStep', result);
      });
    },
    importStepBodies: (data, options = {}) => {
      const maxBodies = options.maxBodies ?? DEFAULT_MAX_STEP_BODIES;
      if (!Number.isInteger(maxBodies) || maxBodies < 1) invalid('maxBodies must be a positive whole number.');
      return importStepBodies(sm, data, maxBodies);
    },
    importBrepBodies: (data, options = {}) => {
      const maxBodies = options.maxBodies ?? DEFAULT_MAX_STEP_BODIES;
      if (!Number.isInteger(maxBodies) || maxBodies < 1) invalid('maxBodies must be a positive whole number.');
      return importBrepBodies(sm, data, maxBodies);
    },
  };
}

/** Load SMLib (once per process or worker) and return an ExactKernel on it. */
export async function createSmlibKernel(options: SmlibLoadOptions = {}): Promise<SmlibKernel> {
  const sm = await loadSmlib(options);
  if (options.guardSeconds !== undefined) {
    if (!(options.guardSeconds >= 0)) invalid('guardSeconds must be 0 or more.');
    sm.setGuardSeconds(options.guardSeconds);
  }
  sm.setWarningHandler(ignoreWarning);
  const ctx = createContext(sm);
  return {
    name: '@classcad/smlibwasm',
    version: sm.version,
    licence: EXACT_KERNEL_LICENCE,
    profile: createProfileOps(sm),
    ...primitives(ctx),
    ...sweeps(ctx),
    ...booleansAndTransforms(ctx),
    ...features(ctx),
    sheet: createSheetOps(ctx, tolerances),
    sheetMetal: createSheetMetalOps(ctx),
    ...measures(ctx),
    ...exchange(ctx),
    memory: (): KernelMemory => { const m = sm.memoryUsage(); return { used: m.used, heap: m.heap, handles: m.handles }; },
    scope: fn => sm.scope(fn),
    setGuardSeconds: (seconds: number) => {
      if (!(Number(seconds) >= 0)) invalid('The guard must be 0 or more seconds.');
      return sm.setGuardSeconds(seconds);
    },
    guardSeconds: () => sm.GUARD_SECONDS,
    ...(loadedCap !== undefined ? { maxMemoryBytes: loadedCap } : {}),
  };
}
