# Shapes written by FreeCAD

Six `.brep` files (ASCII, "CASCADE Topology V1") as FreeCAD saves the shapes of its objects inside
`.FCStd` documents, taken unchanged from CrispCAD's test data `tests/fixtures/freecad/` (made on
2026-12-15 by CrispCAD's `make-fixtures.py`, run in FreeCAD's release AppImages 0.21.2, 1.0.2 and
26.3 on Linux; original test data of the same contributors, BSD-3-Clause there, MIT here). The
expected volumes and areas in `tests/brep-import.test.ts` are FreeCAD's own measures, from the
JSON written beside each document.

| File | FreeCAD | Object (label) |
| --- | --- | --- |
| `v1.0.2-green-pin-cylinder.brp` | 1.0.2 | `Cylinder` (Green pin), a Part cylinder r 3, h 12 at x 30 |
| `v1.0.2-loose-washer-body.brp` | 1.0.2 | `Body002` (Loose washer), a padded ring, turned |
| `v1.0.2-plate-with-hole-cut.brp` | 1.0.2 | `Cut` (Plate with hole), a box minus a cylinder |
| `v26.3-turned-knob-revolution.brp` | 26.3 | `Revolution` (Turned knob) on a padded plate |
| `v26.3-m3-hole.brp` | 26.3 | `Hole` (M3 hole), the last feature of a PartDesign body |
| `v0.21.2-pocket-pattern.brp` | 0.21.2 | `PolarPattern` (Pocket pattern), saved as `PartShape13.brp` |

Each shares sub-shapes between places through locations (a cylinder's top circle is its bottom
circle used 12 mm higher), which `importBrepBodies` separates before reading (0.1.16).
