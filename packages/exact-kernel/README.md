# @crispcad/exact-kernel

An exact B-rep kernel for JavaScript and TypeScript, behind a narrow `ExactKernel`
interface, on SMLib through [`@classcad/smlibwasm`](https://github.com/awv-informatik/smlibpy)
0.6.2, built on USD BRep 1.0.2 since 0.1.15. Part of the [CrispCAD kernel lab](https://github.com/CrispStrobe/crispcad-kernel-lab);
consumed by [CrispCAD](https://github.com/CrispStrobe/CrispCAD).

- **Licence closure: MIT and Apache-2.0 only.** smlibwasm is built from source (byte-identical to
  the npm package; `BUILD-PROVENANCE.json`) and prebundled into `dist/`, so the package has no
  dependencies. Its default text font module is replaced by an empty
  one at build time (the font is not MIT or Apache-2.0); modeling and STEP do not use it.
- **No OpenCASCADE.** Nothing here loads OpenCASCADE or its JavaScript bindings.
- Distributed as a tarball attached to a GitHub release (`exact-kernel-v*` tags), not on npm.

## Use

```ts
import { createSmlibKernel } from '@crispcad/exact-kernel';

const k = await createSmlibKernel(); // loads the 9.4 MB WebAssembly once
const part = k.scope(() => k.shell(k.fillet(k.box([60, 40, 30]), 4), 2, [0, 0, 1]));
k.volume(part);        // 14950.678… mm³
k.exportStep(part);    // AP214 STEP text
k.exportStep([{ solid: part, name: 'Bracket', color: [1, 0, 0] }], { product: 'Assembly' }); // named bodies (0.1.10)
part.dispose();
```

Importing the module loads nothing; `createSmlibKernel()` loads `dist/smlibwasm.wasm` from
next to the bundle. In a worker, compile the module once and pass it:
`createSmlibKernel({ wasmModule })` (also `wasmBinary`, `locateFile`). Options count only on
the first call in a process or worker.

Limits (since 0.1.6):

```ts
const k = await createSmlibKernel({ maxMemoryBytes: 512 * 2 ** 20, guardSeconds: 10 });
k.maxMemoryBytes;          // 536870912 (whole 64 KiB pages)
k.setGuardSeconds(30);     // returns the old value (10); k.guardSeconds() reads it
```

- `maxMemoryBytes`: a ceiling for the kernel's WebAssembly memory (64 MiB initially, 4 GiB
  allowed by the module). An operation that needs more fails with `kernel-failure` ("…ran out of
  memory", SMLib's `SM_ERR_OUT_OF_MEMORY`; the message still names the module's own 4096 MB
  maximum) instead of growing; replace the kernel (its worker) after that. It is held at
  instantiation, on the instance: smlibwasm's `instantiateWasm` hook wraps the loader's
  heap-resize import and the instance memory's `grow`. Since 0.1.7 that import is found by its
  keys in the module's import table (`a`.`D`, fixed by the pinned build and checked by
  `scripts/build.mjs`), not by the function's name, so the ceiling also works when an app's
  bundler minifies this package (`tests/limits-minified.test.ts`); no `keepNames` is needed. **The module's bytes are not changed**
  (`dist/smlibwasm.wasm` is the pinned build, `BUILD-PROVENANCE.json`), so a host need not
  rewrite the memory section any more. It works with `wasmModule`, `wasmBinary`, `locateFile` or
  the default file; it covers this kernel, not smlibwasm's probe worker (below). One ceiling per
  process or worker: the same value again is the same kernel, another one is an error.
- `guardSeconds` / `setGuardSeconds(s)` / `guardSeconds()`: smlibwasm's `GUARD_SECONDS` (20 s by
  default, 0 = none), for the process or worker. It holds the steps that can crash or loop:
  `shell` and SMLib's offset, thicken, face and fillet removal, and fillets and chamfers of
  imported parts (not `fillet`/`chamfer` of solids built here). Where a probe worker can run (Node,
  Web Workers of a cross-origin-isolated page) such a step runs there and is ended after that
  many seconds of wall-clock time. Elsewhere (a page's main thread, an ordinary Web Worker) it
  runs in this kernel under SMLib's deadline, which only the long loops of its surface and
  topology intersections check: a step that spends its time elsewhere is not stopped. A host
  that must bound every job still needs its own budget (e.g. terminating the worker).

## API

`ExactKernel` (see [`src/exact-kernel.ts`](src/exact-kernel.ts)); solids and profiles are opaque
handles, freed with `dispose()` or by building inside `scope()`. Conventions follow CAD Script:
primitives are centred on the origin, extrusions start at z = 0, revolutions turn sketch X/Y
about world Z.

| Group | Operations |
| --- | --- |
| Primitives | `box`, `cylinder`, `cone` (frustum, one radius may be 0), `sphere`, `torus`, `polyhedron` (a face that is not planar within 1e-9 is split into triangles; since 0.1.24 faces with holes, a `tolerance` and several shells) |
| Profiles (`k.profile`) | `polygon` (even-odd, holes; a contour that crosses itself is refused), `circle`, `rectangle`, `roundedRectangle`, `path` (lines, three-point / radius / sagitta arcs, splines; refused if it crosses itself), `text` (always `unsupported`: no font), 2D `union`/`subtract`/`intersect`/`hull`/`offset`, `translate`/`rotate`/`scale`, `bounds`, `area` |
| Solids from profiles | `extrude`, `revolve`, `loft` (smooth or ruled; `pairing`, and since 0.1.23 guide `rails`, end tangents and sections on any plane, since 0.1.25 `closed`, below), `sweep` (polyline rail, or since 0.1.14 a path of lines, arcs, splines and NURBS curves, with attitude, twist, scale and anchor; since 0.1.23 a helix, and a check of the result, below) |
| Booleans, transforms | `union`, `subtract`, `intersect`, `splitByPlane`, `translate`, `rotate` (axis, pivot), `mirror` (normal, origin), `scale` (per axis, signed) |
| Topology (0.1.9) | `topology(solid)`: faces (name, surface kind, area, a point and its outward normal, radius and axis of round faces) and edges (curve kind, the faces each bounds, length, sample points from start to end, circle radius/centre/axis); `nameFaces(solid, names)`: names faces, and SMLib keeps a name on the face and its pieces through Booleans, transforms, fillets, chamfers and shells (new faces such as a fillet's round have none). A host that keeps references to edges stores face names and resolves them to `edgeIndices` on the solid it fillets. |
| Features | `fillet`, `chamfer` (all edges, one planar face's edges, or chosen edges by index: `{ edgeIndices }`, since 0.1.8), `shell` (one or more open faces, or none: a closed cavity); since 0.1.14 asymmetric `chamfer` (`distance2` or `angle` from a reference face), outward `shell`, and `draft` (faces tilted about a neutral plane); faces by outward normal, `outermost` to pick among parallel faces, or `{ faceIndices }` (0.1.14) |
| Sheets (`k.sheet`, 0.1.14) | Open surfaces with a handle type of their own, `ExactSheet`: `grid`, `fitPoints` (point cloud, with a `FitReport`), `nurbs`, `ruled`, `facesOf`, `stitch` (a solid when it closes, with a `StitchReport`), `fill`, `fillet` (round or flat blend between two surfaces), `thicken` (to a solid), `split` (a solid by a sheet), `trim` (a sheet by a solid), `translate`/`rotate`/`mirror`/`scale`, `area`, `bbox`, `topology`, `problems`, `tessellate`, `exportStep` (an open shell), and for faces of solids and sheets `nurbsOf` and `curvatureAt` |
| Sheet metal (`k.sheetMetal`, 0.1.14) | `fold`, `flange`, `bends` (also of imported parts), `unfold`, `flatPattern` (flat solid, outline, bend lines with angle, radius, allowance and direction), `flatPatternDxf`, `bendAllowance`, `bendDeduction`; K-factor as a number, `'din6935'`, a table over radius / thickness or by radius |
| Measures | `volume`, `area`, `bbox` (exact, see below), `massProperties` (centroid, inertia, principal moments/axes), `isValid`, `solidCount`, `components` |
| Exchange | `tessellate` (positions, vertex normals, indices), `exportStl` (binary), `exportStep` (one solid, or since 0.1.10 a list of `{ solid, name, color }` bodies, each written under its own name and colour in one product named by `{ product }`), `importStep` (exact, lenient, bodies joined), `importStepBodies` (exact, strict, one solid per body, since 0.1.11 with each body's place in the product structure, since 0.1.12 with placed copies of repeated parts; below); since 0.1.12 `exportStep` bodies with a `placement` are written as an assembly; since 0.1.16 `importBrepBodies` (below) |
| Runtime | `memory`, `scope`, `name`, `version`, `licence` (`MIT AND Apache-2.0`); on the SMLib kernel (`SmlibKernel`) also `setGuardSeconds`, `guardSeconds`, `maxMemoryBytes` |

Also exported: `convexHull` (exact hull as planar faces, up to `MAX_HULL_POINTS` = 1024 distinct
points), `isConvexPolyhedron`, `planarFaces` (the triangulation `polyhedron` applies) and
`symmetricEigen`. `polyhedron` itself has no face budget (2,044 faces stitch in about 3 s on a
loaded M1).

**`loft`** pairs the vertices of neighbouring sections by `options.pairing`:

- `'authored'` (the default): sections with equal vertex counts join vertex i to vertex i, as
  drawn, as up to 0.1.4 (path profiles through their outline wires, other profiles through their
  faces). Use it wherever the model defines the sides by its own correspondence (CrispCAD's CAD
  Script).
- `'closest'`: straight-edged single-outline sections (`profile.path` of lines, one-contour
  `profile.polygon`) with equal counts are re-started as OpenCASCADE's
  `BRepOffsetAPI_ThruSections` does: each section starts at the vertex, and runs in the
  direction, where it lies closest to the section before. For models written against OCCT.
- Straight-edged sections with **different** vertex counts have no vertex i to keep: with either
  pairing they get vertices inserted by OCCT's polar rule (each vertex carried to the other
  sections along a ray from their outline centres; an edge is split at the hit, or the hit snaps to
  an edge end within 10 % of the edge unless that end is taken), and the first section keeps its
  start and direction. Other sections with different counts are left to SMLib.

Smooth lofts through outline wires and through faces are different surfaces in SMLib (the same
vertices, another section parametrisation): CrispCAD's 8-gon vase is 72,931.33 mm³ through
polygon faces and 72,922.22 mm³ through path outlines, in 0.1.4 and now.

**`polyhedron(points, faces, { tolerance })` from meshes** (since 0.1.24; millimetres). A face is `number[]` or
`{ outer, holes }`: the outline counter-clockwise seen from outside, the holes clockwise, as the boundary loops of
merged mesh triangles run. `tolerance` (default 1e-9) is for rounded coordinates, such as 2e-5 for a mesh once stored
in single precision: a face whose vertices lie within it stays one planar face. The vertices are moved, together and
as little as possible, until every such face is planar, by at most three times the tolerance; so the edges stay
exact. Where that is not enough, and for faces further off, faces are split into triangles, holes included. Faces
meant to be flush with other bodies are not snapped to round coordinates. Points shared by
faces need the same index or the very same coordinates. Several closed shells give one solid handle: separate bodies
are its `components` (`solidCount`), and a shell inside another that faces inwards, as in a closed mesh, is a void.
Refused as `invalid-input`: open shells, holes outside their outline or crossing each other, shells nested the wrong
way round, and (with holes, a tolerance or several shells) faces that run through each other. The volume is compared
with the one the faces enclose before the solid is returned. A `shell` of a solid with many facets is slow in
SMLib (a plate with two 96-sided holes takes about 25 s of computing), so raise `guardSeconds` for it.

**`loft` along rails and with end tangents** (since 0.1.23; millimetres, all points in world space):

```ts
const p = k.profile.circle(10);
const bow = (x: number, out: number) => ({ start: [x, 0, 0], segments: [{ kind: 'arc', via: [x + out, 0, 15], to: [x, 0, 30] }] } as const);
k.loft([{ profile: p, at: [0, 0, 0] }, { profile: p, at: [0, 0, 30] }], { rails: [bow(10, 5), bow(-10, -5)] });
k.loft([{ profile: p, at: [0, 0, 0] }, { profile: k.profile.circle(5), at: [20, 0, 20], normal: [1, 0, 0] }],
  { startTangent: 'normal', endTangent: { direction: 'normal', magnitude: 1.2 } });
```

- `closed` (since 0.1.25): the loft runs on from the last section to the first and closes into a ring, three sections
  or more, in order round it, the first given once. Smooth all the way round (a closed cubic: through 8 sections of a
  torus its volume is 0.12 % short, through 12 it is 0.02 %), or `ruled`. Not with rails or end tangents.
- A section lies on the plane through `at` with `normal` (default +Z); `xAxis` turns the profile's X in it
  (default the world X seen in the plane), and its Y is normal x X. `at` is where the profile's [0, 0] goes.
- `rails`: curves (`{ start, segments }` or edges of a body), each through the outline of **every** section,
  in the order of the sections, within 0.001 mm. They may run on past the ends and either way round.
  The loft without rails is taken first, and each of its cross-sections is moved by the affine map that
  brings its rail points onto the rails: circles become ellipses and straight edges stay straight. One
  rail alone leaves the opposite side where it was; two opposite rails stretch the section between them; a
  rail that winds round the loft needs others beside it. From four rails on (or three in a line) what
  no affine map can follow is spread along the outline between the rails. A corner in a rail is a crease of the skin.
- `startTangent`, `endTangent`: `'normal'`, a direction of travel (from the first section to the last, at
  both ends), or `{ direction, magnitude }`. Magnitude 1 is the speed of the straight loft; 2 holds on to
  the direction about twice as long. Towards a section on a tilted plane the outside of the bend runs
  ahead of its inside, so a pipe bend stays round.
- Outlines are paired from the rails, else from their first vertices as drawn (`pairing: 'closest'`: the
  nearest); a circle starts where its neighbour does. Different numbers of edges are cut at equal
  fractions of the length. The skin is one NURBS face per pair of edges between rails.
- Refused: a rail that misses a section (`invalid-input`, with the distance), rails that meet or change order,
  tangents that point back or run along the section (`invalid-input`); rails together with tangents, a section of
  several regions, holes with more than three rails (`unsupported`); a result that is not one valid closed
  solid, whose volume is not that of its own surfaces (1e-5), or whose skin runs through itself (`kernel-failure`).

**`sweep` along splines and helices.** `{ kind: 'spline', through, startTangent?, endTangent? }` pieces run through
their points and mix with lines, arcs and NURBS curves; `{ helix: { radius, pitch, turns, endRadius?, leftHanded?,
origin?, axis? } }` (0.1.23) is a rail of its own. The profile's plane is turned from +Z to the rail's start by the
smallest rotation and then only as the rail turns (no twist of its own); `anchor: 'origin'` puts the profile's
[0, 0] on the rail. Along a helix about +Z the profile's X points away from the axis and its Y down. Since
0.1.23 these sweeps are checked (`check: false` leaves it out, `check: true` asks for it on lines and arcs too): a
bend tighter than the profile reaches, a volume off the one the profile sweeps out by more than 1e-4 and a
skin that runs through itself are `kernel-failure`, a corner that cannot be mitred is `unsupported`. The check
reads crossings off a mesh: one shallower than about 0.2 % of the solid's size can pass. It takes about as long as the
sweep or loft, up to twice as long on long helices.

**`bbox`** is not SMLib's `bbox()`, which misses interior extremes of some rotated spheres
(`sphere(62)` turned 11° about X: min z −60.861 instead of −62). It is built from points on the
body: vertices, line ends, analytic circle extremes, a sphere's centre ± r·eᵢ and a torus'
centre ± R·w ± r·eᵢ where those lie on the face, and sampled-and-refined extremes of other curves
and faces (skipped where the NURBS control net lies inside the box so far). It is never larger
than the body; for analytic faces it matches the closed form to 1e-9 of the size.

**`convexHull`** (0.1.1) builds the hull incrementally and merges triangles into one face only
when all their points lie within 1e-9 of one plane. 0.1.0 took every point within a size-relative
tolerance of a plane as one face: for six-decimal coordinates over a metre, that merged slightly
twisted quads into non-planar faces SMLib could not stitch ("The polyhedron faces do not close",
437 long multi-section lofts in CrispCAD's catalog cross-check), and kept near-identical planes
as overlapping faces (a hexagonal frustum's area 81,727 mm² instead of 47,342).

**Sheets are not solids** (0.1.14). An `ExactSheet` passed where a solid is expected is an
`invalid-input` error ("This is an open sheet, not a solid"), as is a solid where a sheet is
expected; `stitch` says which of the two it returns (`kind`), and the strict STEP import still
refuses files that hold a sheet. `fitPoints` fits any cloud, also one that is no height field:
read its `report.maxDistance`. `stitch` closes no gap wider than its tolerance and counts the edges
it left open.

**Sheet metal** works on solids of constant thickness. Inside radii start at 0.11 mm. A fold or
flange keeps its K-factor with the bend (not through STEP), and unfolding takes it by default,
otherwise 0.44. The flat pattern lies on the XY plane, its longer side along X, starting at the origin;
the DXF has the cut contour on the layer OUTLINE and the bend lines on BEND_UP and BEND_DOWN.

Errors are `ExactKernelError` with `code`:

- `invalid-input`: malformed requests, rejected before the kernel runs;
- `unsupported`: no exact construction here (for example `text`);
- `kernel-failure`: the kernel rejected the operation; it stays usable afterwards.

Nothing falls back to a mesh.

## Qualification

`npm test` here builds the bundle and tests **the built `dist/`**:

| Test | Gate |
| --- | --- |
| `tests/reference-parts.test.ts` | The lab's 27 reference parts (`assets/reference-parts/scorecard.json`) at 1e-6 relative volume and area (1e-8 where the scorecard asks), bbox within 1e-6 mm, valid, expected component count; every part round-trips STEP exactly (1e-9); no kernel handles leak. |
| `tests/topology.test.ts` | Box and cylinder topology (adjacency, lengths, circle data, samples); face names through cut, move and fillet; fillet and chamfer of chosen edges against closed forms (1e-9); bad indices refused as `invalid-input`. |
| `tests/kernel.test.ts` | Fillet, chamfer, shell, cylinder-rim fillet against closed forms (1e-8); mass properties, path profiles, loft, sweep, split, components, mirror, STL; malformed input and kernel failures; recovery afterwards. |
| `tests/bbox.test.ts` | `bbox` of spheres, tori, cylinders, cones and ellipsoids turned about six axes against closed forms (1e-9 of the size; ellipsoids 1e-7), and of a turned hemisphere. |
| `tests/draft-shell-sweep.test.ts` | Drafted blocks, pins and holes against the exact prismatoid and cone volumes (1e-12); asymmetric chamfers; outward shells (sharp and round, open and closed); sweeps along arcs, lines with arcs, splines and rational curves (Pappus), scaled, twisted and anchored; NURBS path profiles; refusals by code |
| `tests/sheet-metal.test.ts` | A 100 x 60 x 2 plate with two 25 mm flanges (radius 3, K 0.44): 152.18937949592838 mm flat, two bends, both volumes; folds and back; a part read from STEP with every K-factor form; DXF layers, units and handles; refusals |
| `tests/sheets.test.ts` | Sheets against closed forms: grids, clouds with an outlier, NURBS round trip of a sphere, curvature, ruled, filled, thickened, stitched open and closed, blended, split and trimmed; sheets and solids never pass for each other; results leave `scope` alive |
| `tests/mesh-solids.test.ts` | Closed meshes as merged faces: a plate with two 96-sided holes and a tapered dovetail, exact, in single precision and off by 1e-5: one face per flat, volume (1e-9, 1e-6 with rounded coordinates), fillet, chamfer, shell, union (sunk and flush), split, STEP; several shells, voids and bodies in voids; refusals. |
| `tests/polyhedra.test.ts` | Loft polyhedra as CrispCAD lowers them (six-decimal points, hull for convex ones): the chandelier canopy frustum and 4-section 10/12/16-gon rollers 30 mm to 10 m long against closed-form volume and area (1e-6); non-planar polyhedron faces; hull closure, planarity, Euler characteristic and budget. |
| `tests/no-font.test.ts` | The bundle's font module is empty; `text` is `unsupported`; fillet + shell + STEP round trip still work. |
| `tests/limits.test.ts` | `maxMemoryBytes` (80 MiB) ends a 261,124-triangle tessellation with an out-of-memory error without growing past it, and the kernel builds afterwards; `guardSeconds`; one ceiling per process; the shipped module is the pinned build. |
| `tests/limits-minified.test.ts` | The same ceiling on every `dist/*.js` minified by esbuild (the loader's function names gone), as an app's production build bundles it. |
| `tests/loft-pairing.test.ts` | `'authored'` keeps vertex i → i (the beacon lamp's ruled volume, the 0.1.4 smooth surfaces); `'closest'` re-starts straight and curved sections (an arch with an arc, drawn from another vertex or clockwise, equals the arch drawn from the closest vertex; circles and rounded rectangles stay as drawn; a rectangle pairs as a polygon) and refuses curved sections with different edge counts, holes and splines run backward. |
| `tests/guided-loft.test.ts` | Lofts with end tangents against closed forms (1e-9) and their direction at the ends (1e-6 rad); along one, two, four and six rails against the integral of the cross-section (1e-7), the rails on the skin (5e-6 mm), a dome along meridians against the sphere; creases, holes, rails from body edges, tilted sections; STEP, a Boolean and a fillet afterwards; refusals. |
| `tests/spline-sweep.test.ts` | Sweeps along space splines and mixed paths: volume = area x length (1e-5), attitude at both ends, twist, scale and offset profiles; helices (1e-4), conical and left-handed; refusal of tight bends, self-crossing paths and corners in space. |
| `tests/step-export.test.ts` | `exportStep` with named bodies: names (non-ASCII and quotes included) and colours on each solid, read back by `importStepBodies` in order with their volumes; the single-solid form writes `part` as before; nothing left behind; bad names, colours and lists are `invalid-input`. |
| `tests/step-instances.test.ts` | Repeated parts: the OpenCASCADE panel's standoffs and screws as placed copies of their first occurrence; an exported assembly (three placements of one bolt, turned and moved) read back with the same products, occurrence names, placements and colour; a mirror image never taken for a copy; improper placements refused. |
| `tests/step-structure.test.ts` | The product structure of `importStepBodies`: an OpenCASCADE assembly with repeated parts, each instance under its own occurrence name at the placement the reader used; one product per body in files without assemblies and in the kernel's own STEP; nested occurrences and STEP string escapes from text (`readStepStructure`), and text that is not STEP refused. |
| `tests/step-import.test.ts` | `importStepBodies`: round trips of filleted, shelled, drilled, revolved and rotated solids (volume, area at 1e-9, box at 1e-6 mm, twice through the kernel's own STEP); several bodies kept apart in file order; bytes; an inch file in millimetres; OpenCASCADE 7.6 seed parts and an AP242 file with names and colours; refusal of non-STEP, malformed and truncated text, a file without a solid, an unknown surface entity in one of two bodies, a sheet, a solid with a missing face and `maxBodies`, with no kernel objects left behind. |
| `tests/brep-import.test.ts` | `importBrepBodies` (0.1.16, 0.1.17): five shapes from the FreeCAD parts library (CC-BY-3.0, `tests/fixtures/freecad-library/`, attributed there: composed locations, shared edges, a shell healed into its solid, a pin header kept as sheets); six shapes saved by FreeCAD 0.21.2, 1.0.2 and 26.3 with shared sub-shapes (volume and area within 1e-9 of FreeCAD's, as text and bytes); a plate with two holes written by OpenCASCADE 7 (V3, located faces; volume and area within 1e-8 of OpenCASCADE's own measures, box, 8 faces); hand-written "CASCADE Topology V1" files: a box as text and bytes, a compound of two placements in file order, a closed shell (read as a solid) and an open one (counted in `sheets`); refusal of empty, non-.brep, cut-short and face-less files and of `maxBodies`, with no kernel objects left behind. |
| `tests/licence.test.ts` | `npm pack`s the package, unpacks the tarball and fails on any file without a known MIT or Apache-2.0 licence, on copyleft or font licence texts, on any of the upstream font's data, on runtime dependencies, and on any reference to OpenCASCADE or its JavaScript bindings outside smlibwasm's `.brep` file-format strings. |

Results with `@classcad/smlibwasm` 0.6.2 (Apple M1, Node 26.4): 27/27 parts, worst relative
volume error 2.5e-15, area 1.2e-11, bbox 1.8e-14 mm.

## Changes

- **0.1.25**: `loft` takes `closed`: round to the first section again, as a ring without ends or seam. Sections that are
  placed at one origin with their outlines beside it now run the right way round (such lofts were refused before).
  In TypeScript on the same smlibwasm build.
- **0.1.24**: `polyhedron` takes faces with holes (`{ outer, holes }`), `{ tolerance }` for vertices slightly off
  their planes (each such face stays one planar face) and several shells with voids, so that closed triangle meshes
  become solids. In TypeScript on the same smlibwasm build. Calls with one shell of plain outlines and no tolerance
  are unchanged; a void given as plain outlines was filled before and is now a void, and bodies that run through each
  other are refused.
- **0.1.23**: `loft` along guide `rails`, with `startTangent` / `endTangent` (direction and magnitude) and through
  sections on any plane (`normal`, `xAxis`); `sweep` along a `helix`, and `check`: sweeps along splines, NURBS
  curves and helices are verified and refused where they give no true solid (they returned wrong solids before; `check: false`
  returns them still). In TypeScript on the same smlibwasm build; lofts and sweeps that use none of this are unchanged.
- **0.1.22**: `offsetFaces(solid, faces, distance)` exposed on `ExactKernel`, forwarding to SMLib's
  `sm.offsetFaces(part, faces, distance)` so callers can push or pull planar and cylindrical faces
  along their outward normals while rebuilding adjacent faces to stay watertight (tested in
  `tests/defeature.test.ts`).
- **0.1.21**: Fixed the C++ `.brep` reader (`CrispStrobe/smlibpy@f50fda97`: isolated per-solid OCCT vertex/edge
  deduplication maps in `OcctStagingDriver::DriveSolid` and guarded vertex/edge lookups in `make_brep_dump`) so
  OpenCASCADE `.brep` compounds/compsolids whose solids share faces or edges no longer tangle across components or
  throw `unordered_map::at: key not found` (P26b; 223/223 tests pass).
- **0.1.20**: `fillet(solid, radius, select?, options?)` now supports variable-radius fillets
  (`{ start, end }`, tapering linearly along each selected edge) and optional blend settings
  (`continuity: 'G1' | 'G2' | 'G3'`, `corners: 'patch' | 'mitre'`, `setback`), forwarding directly to
  `smlibwasm 0.6.2`. `scripts/build-smlibwasm.sh` now defaults `SMLIBPY_REPO` to the owned fork
  `https://github.com/CrispStrobe/smlibpy.git` (byte-identical from-source WASM build verified against
  `BUILD-PROVENANCE.json`; 222/222 tests pass).
- **0.1.19**: `sheet.thicken(sheet, thickness, { both? })` now falls back to exact mitred thickening
  (`src/mitre-thicken.ts`) when SMLib's native extended offset fails across sharp creases on a multi-face open
  sheet: each face keeps its exact offset surface, convex creases are bridged with exact ruled mitre strips and
  corner pyramids, and `both: true` stitches the positive and negative halves without coincident curved-face
  Booleans. Tested in `tests/sheets.test.ts` on 9-piece 10 mm creased domed sheets (`+t`, `-t`, `both: true`,
  volume within 0.01% of area × thickness and STEP round-trip; 221/221 tests pass).
- **0.1.18**: `removeFillets(solid, faces?, { partial? })` and `removeFaces(solid, faces, { partial? })` exposed on
  `ExactKernel`, delegating to SMLib's defeaturing so callers (e.g. STEP feature recognition) can remove curved-edge
  fillets, 3-corner blend patches and selected pockets/bosses back to sharp edges. Tested in `tests/defeature.test.ts`
  (220/220 tests pass).
- **0.1.17**: `importBrepBodies` reads more of the files FreeCAD and its users write, and never fewer than smlibwasm's
  reader alone. Of the shapes in 25 documents of the FreeCAD parts library and FreeCAD's PartDesign and assembly
  examples that FreeCAD itself reads as solids (252 files), 241 now give FreeCAD's volumes within 1e-5 (0.1.16 refused
  76 of the files the reader alone read correctly). Three changes:
  - A location made of others (`2 a p b q 0`) places by its last factor first; 0.1.16 had the order the wrong way
    round, which broke every file with such locations in shapes used at several places.
  - Instead of separating shared shapes, every location is now written into the geometry (`bakeLocations`,
    `src/brep-instances.ts`): each shape once per place in the world, each use without a location, each point moved
    and each location named by a curve or surface replaced by the composed one (an existing location number where the
    matrix is the same, identity 0). Places that differ only by rounding (long chains of locations and their inverses)
    are one place. Meshes stored with shapes that move are dropped.
  - Where the reader gives shells for solids, solids it does not find valid (faces of revolution with seams, as in
    FreeCAD's PartDesign example), or a broken shape, the file is read again with the kernel's healer, whose reading is
    taken only if it has more valid solids, none invalid, and loses no shape; a note says so. 52 of the 241 shapes
    read this way, all within 1e-5 of FreeCAD.
  Not read: two shapes (a surface of revolution in a pulley, three files; a window frame) on which smlibwasm's reader
  itself fails ("fromBrep failed", "unordered_map::at"). A pin header's eight solids stay eight shells (the healer
  would join them). A capacitor reads 1 % smaller than FreeCAD says; its ring is a disc of radius 6.624 mm and
  0.2 mm thick, 27.570 mm³, as read here (FreeCAD: 27.860, and it calls two of the bodies invalid).
- **0.1.16**: `importBrepBodies(data, { maxBodies })` reads an OpenCASCADE .brep file (ASCII text, "CASCADE Topology"
  V1 to V3, or the bytes of an ASCII or binary file, as OpenCASCADE-based tools such as FreeCAD write their shapes) with
  smlibwasm's own .brep reader, strictly: each solid of the file's shape becomes its own closed solid, in file order,
  placed as the file places it; a closed shell that is no solid's is read as a solid; open shells and faces are not
  imported and are counted in `sheets`; the reader's warnings are in `notes`. Refused as a whole: input that is not a
  .brep file or does not parse (`invalid-input`), a file without faces, a solid the reader cannot build or that is not
  valid and closed, more solids than `maxBodies` (default 1,000) (`unsupported`). The format has no names, colours or
  units. Before reading, shapes that the file uses at several places (a cylinder's top circle is its bottom circle used
  again higher up, as FreeCAD writes every padded circle, arc and revolved face) are written once per place
  (`src/brep-instances.ts`, from the format's public description): smlibwasm 0.6.2's reader places a shared shape by its
  first use only and refused such files with "Gap between edge endPoints exceeds tolerance". Checked on 81 solids
  saved by FreeCAD 0.21.2, 1.0.2 and 26.3 (Part primitives and Booleans, PartDesign pads, pockets, revolutions,
  patterns, holes, fillets and chamfers): every volume within 1e-9 of FreeCAD's own. Binary files are read as they
  are, without that step. The module is unchanged (the same source build as 0.1.15); only the JavaScript bundle and
  the types grow.
  Tests: `tests/brep-import.test.ts` (a plate written by OpenCASCADE 7, six shapes saved by FreeCAD in
  `tests/fixtures/freecad-brep/`, hand-written V1 files, refusals).
- **0.1.15**: the kernel is USD BRep **1.0.2** (was 1.0.0), with smlibpy's kernel patches rebased onto it
  (`kernel-patches/`, what was kept, dropped and combined in its README). Repaired against 0.1.14: Booleans of three equal
  cylinders whose axes meet in one point (0 of 30 seam positions right before), a fillet of radius 0.0001 (58 s, now
  under a second), and the other fixes of USD BRep's changelogs for 1.0.1 and 1.0.2. Not repaired (also wrong in USD BRep
  1.0.2): a pipe elbow with a ball of its radius in the corner, joined to a body. The module is built from source and is
  no longer the npm package's; `BUILD-PROVENANCE.json` records the sources, the rebased patches and two identical builds.
  The interface is unchanged; face order may differ where two operands have coincident faces.
- **0.1.14**: draft, sheet metal and surfaces, and the options that go with them; existing calls give
  the same results.
  - `draft(solid, faces, angle, { origin, normal })`; `chamfer(..., { reference, distance2 | angle })`;
    `shell(..., { direction: 'outward', corners })`; `{ faceIndices }` wherever faces are chosen.
  - `sweep` along a `CurvePath` (lines, arcs, splines, NURBS) with `up`, `twist`, `scale`, `anchor`,
    `orient` and `corners`; path profiles take NURBS segments and spline end tangents.
  - `k.sheetMetal` and `k.sheet` (see the table above), types in `dist/sheets.d.ts`.
  - The WebAssembly module, the licences and `BUILD-PROVENANCE.json` are those of 0.1.13: the bundle
    holds more of the same smlibwasm 0.6.2 sources, all listed in `dist/bundle-inputs.json`.
- **0.1.13**: `nameFaces` copies the solid once instead of once per named face, so its time no
  longer grows with the square of the face count (a 276-face part: 32.6 s before, 0.16 s now; 645
  faces: 0.45 s). Same names, same interface: null keeps a face's name, `''` takes it off, and the
  solid passed in is unchanged. For CrispCAD's exact drawings, which name every face.
  `tests/topology.test.ts`.

- **0.1.12**: repeated parts. `importStepBodies` gives each body `instanceOf` and `placement`: a
  body that is a placed copy of an earlier one (the same STEP solid in another occurrence) names
  that body's index, and `placement` (`{ rotation, translation }`, rotation row-major and proper)
  carries it onto this one. The reader builds a repeated solid once and moves copies of it, so the
  copies share the original's vertex order; the placement is fitted to the vertices and centroid
  (Horn's quaternion method, `src/rigid-fit.ts`) and kept only when every vertex and the centroid
  land within 1e-6 of the part's size, the volumes agree and the inertia tensor turns with it.
  Otherwise the body stays its own and a note says how many did. `exportStep` bodies take an
  optional `placement`; with one, the file is written as an assembly (smlibwasm's assembly
  writer, one product per distinct `solid` object, then each occurrence's placement and name set
  on it), which `importStepBodies` reads back with the same parts and placements. Ships the
  missing `step-structure.d.ts`. Fusion files: Feather RP2040 58 bodies in 24 parts, Metro Mini
  55 in 42, MPM3610 23 in 20, SO-100 arm 19 in 15; no refusals, no measurable time added.
  `tests/step-instances.test.ts`.

- **0.1.11**: `importStepBodies` reports the file's product structure. Each body has `occurrence`,
  the chain from the top product down to the product that holds the solid, each level with its
  product name and its occurrence name in the parent (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`, or a
  `MAPPED_ITEM`'s name), and the import has `structure`: `assembly`, `flat` (products, no
  assembly) or `unknown`. smlibwasm's reader places bodies through the assembly but returns only
  their own names, so the package reads the product entities from the text again
  (`src/step-structure.ts`, also exported as `readStepStructure`) and walks the representation
  graph in the reader's order; the result is kept only when it lists the reader's bodies one for
  one with the same names, otherwise every `occurrence` is null, `structure` is `unknown` and a
  note says so. Bodies and their order are unchanged. Matched on OpenCASCADE 7.6 (9 bodies, three
  instances of one product), Fusion (Adafruit MPM3610, 23 bodies; Feather RP2040, 58; Metro Mini,
  55; SO-100 arm, 19) files. For CrispCAD's STEP import, which keeps the assembly as named groups.
  `tests/step-structure.test.ts`.

- **0.1.10**: `exportStep` takes a list of bodies, `{ solid, name?, color? }`, and `{ product }`: one
  product holding one solid per body, each solid named after its body (unnamed: the product's name
  numbered by position) and coloured, so a host's body names survive a STEP round trip; the
  product is named `product`, or after the body when there is one. `exportStep(solid)` is
  unchanged (product and solid `part`). Names are at most 1,000 characters without control
  characters (`invalid-input`); non-ASCII is written with STEP's `\X2\` encoding. For CrispCAD's STEP
  export, which wrote every body as `part`. `tests/step-export.test.ts`.

- **0.1.9**: `topology(solid)` and `nameFaces(solid, names)`, and `fillet`/`chamfer` of chosen edges
  (`{ edgeIndices }` into `topology(solid).edges`). What CrispCAD needs for stable edge references
  (fillets of individual edges that survive upstream parameter edits). `tests/topology.test.ts`.

- **0.1.8**: `importStepBodies(data, { maxBodies })`, a strict STEP import for hosts that must not
  import a file in part. It returns every body of the file as its own solid (file order,
  millimetres, assembly placements applied, nothing joined) with its name and colour, and the
  reader's repair notes; `importStep` is unchanged (lenient: a body it cannot build is left out,
  and the rest are joined into one solid). Refused as a whole: text that is not STEP, malformed or
  cut short (`invalid-input`); a file with no solid, a body the reader cannot build, an open surface
  (sheet), a body that is still invalid after the reader's repair, more than `maxBodies` bodies
  (default 1,000) (`unsupported`). Input may be the text or the file's bytes (Latin-1).

- **0.1.7**: the memory ceiling works in minified bundles. 0.1.6 found the loader's
  `_emscripten_resize_heap` import by the function's name, which a minifier renames: in
  CrispCAD's production build the kernel refused to load with a ceiling until the app kept the
  package's names. The import is now taken by its keys in the module's import table (`a`.`D`,
  which the pinned loader and module agree on; the build refuses a loader that differs), the
  module's imports are checked for it, and memory growth outside that import is refused (an
  allocation failure, never growth past the ceiling). `tests/limits-minified.test.ts` minifies
  every `dist/*.js` with esbuild, checks the name is gone and runs the ceiling on it.
  `loft(…, { pairing: 'closest' })` now handles curved section edges, which 0.1.6 left as drawn
  without saying so: sections must each be a single outline (a path profile, a one-contour
  polygon, or a profile that is one region without holes: rectangle, circle, rounded rectangle,
  …). All-straight sections are paired as polygons (now also rectangles and other straight-edged
  profiles that are not polygons); sections with a curved edge and equal edge counts are
  re-started at the vertex and in the direction where their vertices lie closest to the section
  before (centred on the outline's curve centroid), lines and circular arcs re-made in the
  direction they are run in; sections without a corner (circles, rounded rectangles) stay as drawn.
  Refused with `unsupported`: curved sections with different edge counts (OpenCASCADE splits
  curved edges by its polar rule; this kernel does so only for straight ones), a section with
  holes or several regions, and a spline or ellipse edge that would have to run from another
  vertex than a path drew it from, or backward. The default `'authored'` is unchanged.
- **0.1.6**: `loft` takes `pairing: 'authored' | 'closest'`, default `'authored'`, which restores
  0.1.4's vertex i → i for sections with equal vertex counts. 0.1.5 re-started such sections as
  OpenCASCADE does whenever they were straight-edged, and built polygon sections as wires of lines
  instead of faces, which broke CrispCAD's CAD Script lofts: a twisted ruled loft no longer had its
  faceted volume, and smooth lofts were another surface (72,922.22 mm³ instead of 72,931.33 for
  CrispCAD's vase). OpenCASCADE's re-start is now `pairing: 'closest'` (the option's name describes
  the rule, so the shipped code and types name no OpenCASCADE, as the licence test requires); different vertex counts keep
  0.1.5's OCCT insertion either way. `createSmlibKernel` takes `maxMemoryBytes` (a memory ceiling
  held at instantiation, the module's bytes unchanged) and `guardSeconds`, and the kernel
  (`SmlibKernel`) has `setGuardSeconds`, `guardSeconds()` and `maxMemoryBytes`.
- **0.1.5**: the release is built on smlibwasm compiled from source (smlibpy v0.6.2, USD BRep
  `c9c5979f`, Emscripten 6.0.12, TypeScript 5.9.3), checked file by file against the pins in the
  shipped `BUILD-PROVENANCE.json` and against the npm package, which it equals byte for byte;
  `@classcad/smlibwasm` is no longer a dependency. `loft` pairs sections of straight-edged
  outlines (`profile.path` of lines, one-contour `profile.polygon`) as OpenCASCADE's
  `BRepOffsetAPI_ThruSections` does (since 0.1.6 for equal counts only with
  `pairing: 'closest'`): where the vertex counts differ, vertices are inserted by
  OCCT's polar rule (each vertex carried to the other sections along a ray from their centres,
  snapping to an edge end within 10 % of the edge), and sections with equal counts start at the
  vertex where they lie closest to the section before. An octagon ruled to a 16-point star, a
  hexagon to a diamond and a pentagon drawn from another vertex now give OCCT's volumes to
  1e-12; catalog models with such lofts were off by 2e-3 to 3.6e-1 (`docs/kernels.md`, "Ruled lofts").
- **0.1.4**: a `loft` of `profile.path` sections joins vertex i of each section to vertex i of
  the next as drawn. A path profile's face came from SMLib's `makeFace`, which may start its
  boundary at another vertex (a square drawn as 8 points, corners and edge midpoints): ruled to
  an octagon 100 mm higher it came out at 113.4e6 mm³ instead of 224.1e6 (the catalog's
  `nature/ground-tile` and `nature/hill-tile`). Path profiles now keep their outline and lofts
  use it. `profile.polygon` sections were not affected.
- **0.1.3**: `profile.polygon` and `profile.path` refuse an outline that crosses itself with
  `invalid-input` and the crossing point. Such an outline (a bow tie, a pentagram) bounds no
  region, but SMLib built a face from it whose extrusion measured the winding-weighted area: the
  catalog's `alpine-expedition/alpine-helmet` chin strap, a bow tie with lobes of 493 and
  89 mm², extruded 14 mm, came out at volume -5656 mm³ (5656 mirrored) and area 4,376.8 mm²,
  and `isValid` was false. Outlines that only touch themselves (a vertex on another edge,
  contours that overlap each other) are still built.
- **0.1.2**: `bbox` is fast again on trimmed curved bodies. 0.1.1 sampled B-spline edges with
  SMLib's `Edge.pointAt`, which takes a fraction of the arc length and integrates the length on
  every call (up to 0.4 s a point on the long intersection curve of an ellipsoid cut by a box), so
  such parts took 1 to 9 minutes; the edges are now evaluated from their own NURBS. The catalog's
  ore heap (`mining/apron-feeder` `ore-heap`) takes 24 ms instead of 134 s, with the same box.
- **0.1.1**: exact `bbox` (rotated spheres); incremental `convexHull` with exact-planarity
  merging (long multi-section lofts build, frustum areas right), hull budget 64 → 1024 points;
  `polyhedron` splits non-planar faces into triangles; even-odd polygon profiles pass the largest
  region to SMLib's `xor` first (hole-first gave inverted faces). Upstream report draft:
  [`docs/smlibwasm-upstream-report.md`](../../docs/smlibwasm-upstream-report.md).
- **0.1.0**: first release.

## Contents of the tarball

| Path | Licence |
| --- | --- |
| `dist/index.js`, `dist/chunk-*.js` | This package (MIT) and smlibwasm's JavaScript (MIT, AWV Informatik AG), including the Emscripten loader (MIT) and the Brotli dictionary (MIT) |
| `dist/_defeature_supervisor.js`, `dist/_defeature_worker.js` | smlibwasm's probe workers (MIT), which it starts from files next to its module |
| `dist/smlibwasm.wasm` | SMLib / USD BRep (NVIDIA, Apache-2.0) with AWV's bindings (MIT), built from source |
| `dist/*.d.ts` | This package's types (MIT) |
| `dist/bundle-inputs.json` | Every source file in the bundle with its licence, and where the smlibwasm build came from |
| `BUILD-PROVENANCE.json` | The smlibwasm build: sources, Emscripten SDK, build steps and the sha256 of each file (MIT) |
| `LICENSE`, `NOTICE`, `licenses/` | MIT (this package, smlibwasm, Emscripten) and Apache-2.0 (USD BRep) texts |

The WebAssembly contains "Open CASCADE Topology" banners: they belong to smlibwasm's `.brep`
file-format reader and writer, not to OpenCASCADE code.

## Build and release

```sh
cd packages/exact-kernel
npm install --no-package-lock --ignore-scripts   # tooling, without the lab's root install
npm run fetch:smlibwasm   # the pinned smlibwasm tree, without compiling it
npm run build        # dist/ (esbuild; smlibwasm is checked against its pins)
npm test             # builds, then the test files above
npm run typecheck
npm pack             # crispcad-exact-kernel-<version>.tgz (prepack rebuilds)
npm run release      # the release tarball, on smlibwasm built from source (below)
```

Release: `npm run release` (`scripts/release.sh`) builds smlibwasm from source
(`scripts/build-smlibwasm.sh`, or an earlier build's tree in `SMLIBWASM_BUILD`), checks every
file of it against the sha256 pinned in `BUILD-PROVENANCE.json` and against the npm package
`@classcad/smlibwasm@0.6.2` (integrity and files), builds, tests and packs this package on it,
and prints the tarball's SHA-256 and integrity; it stops on any difference. Tag
`exact-kernel-v<version>` and attach the tarball to a GitHub release with those. Do not publish
to npm. The package depends on nothing: `BUILD-PROVENANCE.json` (shipped) records the sources,
the Emscripten SDK and the hashes of the smlibwasm build it bundles ([BUILD-WASM.md](BUILD-WASM.md)).

While the module stays the same, a release needs no compiler: `scripts/fetch-smlibwasm.sh` puts the pinned
tree together from npm and an earlier release, and `npm test` and `npm pack` do the rest (0.1.22, 0.1.23). The
workflow `.github/workflows/exact-kernel.yml` does this on GitHub when a tag `exact-kernel-v*` is pushed, and
attaches the tarball to the release unless one is there; started by hand it builds and tests, and with
`from_source` compiles smlibwasm. Nothing else starts it.

## Provenance

The interface and SMLib adapter come from CrispCAD's `experiments/exact-kernel` (same author,
relicensed MIT here); mass properties, path profiles, loft, sweep and STL follow the lab's
native SMLib backend (`src/kernel/backends/smlib/smlibBackend.ts`,
`src/modeling/backends/smlib/nativeLowerer.ts`). The lab's `smlib-native` backend does not use
this package yet; it could build its feature lowering on `ExactKernel` later.
