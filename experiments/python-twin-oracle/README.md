# Python-twin oracle: upstream's build123d models against our `.kcad.ts`

Upstream kernelCAD rewrote 74 catalog models (50 standard-components, 12 electronics,
12 tools-equipment) in build123d Python on 2026-12-06/07 (`2ab7fc948`, `e831535cc`,
`4292936d0`, `1ce66aac3`, `891a94837`, `f8fafce67`; merged here at `7c53fcde2`). The lab builds and ships
the `.kcad.ts` versions (native SMLib kernel, OpenCASCADE blocked) and keeps upstream's `.py`
next to each one, unchanged, as its **Python twin** (`catalog/python-twins.json`,
`catalog/AUTHORING.md`). This experiment uses the pair as an oracle: two independently
written programs for the same model, built by two different kernels, must agree.

Every one of our 74 `.kcad.ts` files was byte-identical to the `.kcad.ts` upstream deleted
when it wrote the `.py`, so a difference is either a change upstream made while rewriting,
or one kernel computing the same solid differently.

## What is built and compared

| Column | Source | Kernel |
| --- | --- | --- |
| `py` | `catalog/kits/<kit>/<id>.py` | build123d 0.12.0 (OCP / OpenCASCADE), through the catalog evaluator's own prelude (`scripts/evalBuild123dCatalogAsset.py`, upstream's runner, reused unchanged) |
| `native` | `catalog/kits/<kit>/<id>.kcad.ts` | `smlib-native` |
| `occt` | the same `.kcad.ts` | `occt` |

Each model is built at its default parameters and once for every other value of every
choice parameter (one override at a time; colour parameters do not change geometry): 74
models, 256 variants. Parts are matched by name (`emit_part` against `a.part`); each part is
measured in the world frame in millimetres: volume, surface area, and box (build123d
`bounding_box(optimal=True)`, the lab's exact `boundingBox()`).

A pair agrees when, for every part, |ΔV|/V ≤ 1e-6, |ΔA|/A ≤ 1e-6 and every box coordinate
is within 1e-6 · diagonal + 1e-6 mm (1e-3 · diagonal for comparisons with the `occt` column,
whose box of a B-spline face can be loose; see `docs/kernels.md`), and both sides have the
same part names. These are the exact-kernel tolerances of the catalog cross-check
(`experiments/catalog-crosscheck` in CrispCAD) without its segment term: both sides here are
exact B-reps.

## Run

```sh
uv venv --python 3.11 ~/.cache/build123d-venv
VIRTUAL_ENV=~/.cache/build123d-venv uv pip install build123d==0.12.0
export KERNELCAD_CAD_PYTHON=~/.cache/build123d-venv/bin/python

node --import tsx experiments/python-twin-oracle/oracle.ts --jobs 4 \
  [--filter electronics/] [--defaults-only] [--log run.jsonl] [--json results.json]
# opt-in test: the three DIN-rail models by default, all 74 with CRISPCAD_TWIN_ORACLE=all
npx vitest run tests/unit/catalog/pythonTwinOracle.test.ts
```

`measureBuild123d.py` runs in the venv; `oracle.ts` builds the `.kcad.ts` side in `--jobs`
worker processes and prints only the variants that disagree, then a summary line. The test
is skipped when `KERNELCAD_CAD_PYTHON` (else `python3`) has no build123d installed (its own
probe looks the package up without importing it: importing OCP took over 5 minutes at a load
of 300, past the 60 s of upstream's `build123dAvailable`).

## Licence: build123d is a development tool only

build123d is Apache-2.0, but it runs on OCP, a binding of OpenCASCADE (LGPL-2.1 with the
OCCT exception), which the lab is removing from its runtime. Like `occt-import-js`
(`ATTRIBUTION.md`), it stays outside the runtime closure: it is installed only in a
developer's own Python environment (the venv above), it is not an npm package and not in
`package-lock.json`, so `npm run licence:audit` does not see it and must stay clean, and no
lab code that ships imports or spawns it (the build123d catalog path inherited from upstream
is unused: the lab's index builds only `.kcad.ts`). Never add it to a runtime path or a
shipped requirements file.

## Results (2026-12-10, build123d 0.12.0, lab `develop` after `c61e505eb`)

First run, at the merge (default parameters only): 59 of 74 models agreed native against
build123d to 1e-6, 61 OCCT against build123d, 71 native against OCCT. Fifteen models
differed (eleven in modelling, four in the kernels), and the run over every choice value
found four more modelling differences. Every one was traced to its source:

| Kind | Models | Which version was wrong | Fix |
| --- | --- | --- | --- |
| **A bug in ours.** The cathedral arch of `retro-radio` dropped a vertex: `pts.splice(2 + n + 1, 1)` "drops the duplicated apex", but the left quarter starts at k = n − 1, so there is no duplicate and the left side lost its point at 3π/8 (asymmetric arch; cabinet −0.75 %, grille −1.2 % volume). The `.py` has no splice. | 1 | ours | splice removed |
| **Upstream redesigned the model while rewriting it**: proud details became recessed ones. Speaker slots cut into the control panel and cabinet (`crt-television`), intake slots recessed into the front panel (`desktop-tower`), top vents recessed and three rear network sockets added (`wifi-router`), the bass port bored through the baffle into the cabinet with its floor inside (`bookshelf-speaker`), rotary-dial finger holes cut through the dial with dark backings instead of square bumps on it (`desk-phone`, style `rotary`, found by the variant run). | 5 | ours was upstream's older design | ported to `.kcad.ts` |
| **`cylinder(h, r, n)` with a small n.** The `.kcad.ts` API ignores the segment count and builds a true cylinder (the GLB then shows ~12 facets); the comments say "hexagonal" / "octagonal", and the `.py` builds the regular n-gon prism: hang holes and worm screw (`adjustable-wrench`), neck and face (`claw-hammer`), rivet (`pliers`), handle screws (`hand-saw`), compression cap (`cable-gland`), bolt heads (`flat-joining-plate`, and with `fasteners=installed` `base-mounting-plate`, `blind-flange`, `pipe-flange`). 1e-3 to 0.23 in volume. | 9 | ours did not build what it described | `prism(r, n, h)` (n-gon, first vertex on +X as build123d's `RegularPolygon`) |
| **Kernel accuracy** (below) | 4 | OpenCASCADE, three of four | none needed in ours |

After the fixes, over all 256 variants (74 models × default and every choice value):

| Pair | Variants within 1e-6 | Models |
| --- | --- | --- |
| native vs build123d | **245 / 256** | 70 / 74 |
| OCCT vs build123d | 250 / 256 | 72 / 74 |
| native vs OCCT | 249 / 256 | 71 / 74 |

Every part name matches (build123d's f-strings write a float position as `knob-155.0`;
the oracle reads that as `knob-155`).

### Remaining differences: kernel accuracy (`knownDifferences.ts`)

The other eleven variants are four models where the two programs describe the same solid
and the kernels compute it differently. Three have an analytic answer (a cylinder pierced
by a perpendicular cylinder, integrated numerically to 1e-13):

| Model | Variant | build123d | OCCT (our `.kcad.ts`) | native |
| --- | --- | --- | --- | --- |
| `shaft-collar` ring | default / compact / large | +4.6e-5 / +2.6e-6 / +6.9e-5 | +4.6e-5 / +2.6e-6 / +7.4e-5 | −5.9e-10 / −4.9e-12 / −5.6e-11 |
| `shaft-coupling` hub | default / compact / large | +3.1e-5 / −1.2e-6 / +9.9e-6 | +3.1e-5 / −1.2e-6 / +9.9e-6 | −3.9e-10 / +1.4e-10 / +5.3e-11 |
| `clevis-pin` shank | default / compact / large | −1.8e-6 / −6.1e-7 / −1.5e-6 | +9.0e-8 / +1.1e-7 / −1.6e-7 | +2.7e-9 / +4.1e-9 / +1.9e-9 |

(relative error of the volume against the analytic value.) **The native SMLib kernel is
right to 6e-10; OpenCASCADE, under build123d and under our `occt` backend alike, is off by
up to 7.4e-5**, by an amount that depends on how the same solid was constructed. Where
native and build123d disagree on these models, build123d is the wrong one.

`beam-coupling` cuts a helical slot: build123d sweeps a Frenet helix, the native kernel
lofts 48 sections per turn, OCCT sweeps along a fitted spine (`docs/kernels.md`); the three
agree to 3.6e-5 in volume and area, with no analytic value to choose between them.

The opt-in test holds these four to their recorded bound (`knownDifferences.ts`) and every
other twin to 1e-6.

## Future upstream merges

- A changed `.py` twin: `git diff` it against the previous twin, port the change to the
  `.kcad.ts`, run `npx tsx scripts/updatePythonTwins.ts --upstream <sha>` and this oracle
  with `--filter <kit>/<id>`.
- A new Python-only upstream model: see the assessment below.

### New Python-only upstream models: assessment

The 74 twins are 3,782 lines of algebra-mode build123d (no `BuildPart` builder contexts):
`Pos`/`Rot` placement (315 uses), `Box`, `Cylinder`, `RegularPolygon`, `Polygon`,
`Rectangle`, `extrude`, ruled `loft`, `revolve`, Boolean `+ - &`, plus plain Python
(`def` helpers, loops, dicts of choices, f-strings, tuple unpacking). The rare features are
one Frenet `Helix` sweep, one `split`, `chamfer`, `section`, `Hole`. The `.kcad.ts` API
covers all of them.

| Option | Effort | Pros | Cons |
| --- | --- | --- | --- |
| **Hand-port each model to `.kcad.ts`** (agent-assisted) with this oracle as the acceptance gate | 20–40 min per new model; the 15 fixes here took minutes each | no new tooling; reviewable source; params and presets kept; oracle catches every slip (it found all 15 here) | linear in upstream volume |
| **build123d-subset → `.kcad.ts` translator** (Python `ast` → TypeScript: the ~20 Python constructs above, ~25 build123d calls with their alignment and rotation conventions: `Box`/`Cylinder` centred by default where `box`/`cylinder` sit on z = 0, `Rot(X, Y, Z)` order, `Plane.XZ * ...`, `RegularPolygon` bbox alignment), every output verified by this oracle | 4–6 days to reach the 74 here, ~1 day per year of upkeep as upstream's style drifts; still needs hand finishing where a model leaves the subset | scales with upstream volume; mechanical; params survive as `param()` | Python semantics (float vs int, f-string names, dict order) leak into geometry and names; generated code reads worse than hand-ported |
| **Ship meshes** (GLB built by build123d) | ~1 day of pipeline | no porting | needs build123d/OCCT (LGPL) in the build pipeline; no native B-rep, STEP, knobs or presets; breaks "builds natively without OpenCASCADE"; not recommended except as a stopgap |

Recommendation: hand-port with the oracle as the gate while upstream adds models at its
current rate (630 upstream commits in the last merge added **no** new catalog model; the 74
were rewrites). Build the translator only if a merge brings more than roughly 30 new
Python-only models, the point where 4–6 days of tooling beats 20–40 minutes per model.
