# Shapes from the FreeCAD parts library

Five `.brep` files (ASCII, "CASCADE Topology V1"), each one shape entry taken unchanged out of a
`.FCStd` document of the [FreeCAD-library](https://github.com/FreeCAD/FreeCAD-library) at commit
`abe9eaf5243196137c68b25dda740b30dae6a423`. The library is licensed under the
[Creative Commons Attribution 3.0 Unported](https://creativecommons.org/licenses/by/3.0/) licence
(its `LICENSE-Assets`); these files are under that licence, not under the package's. Changes: the
shape entry was extracted from the ZIP; nothing in it was changed. The expected volumes in
`tests/brep-import.test.ts` are FreeCAD 1.0.2's own (`Part.Shape.read`, `Volume`).

| File | Document in the library | Author (git history) |
| --- | --- | --- |
| `feeder_pulley_9mm-PartShape4.brp` | `Mechanical Parts/Pulleys/feeder_pulley_9mm.FCStd` | Daniel Stauffer (2016), WladIMirG |
| `DIN471_CLASS_A_M32RetainingRings-PartShape1.brp` | `Mechanical Parts/Fasteners/RetainingRings/Metric/DIN471_CLASS_A_M32RetainingRings.fcstd` | nachotineo (2015), WladIMirG |
| `door-cam-PartShape2.brp` | `Logistics/Shipping Containers/20_Feet_ISO_Container/door-cam.FCStd` | ps202 (2020) |
| `1x7-female-pin-header-PartShape24.brp` | `Electronics Parts/Headers/2.54mm-pitch/female/1x7-female-pin-header.fcstd` | hasecilu (2022) |
| `ISO4762_Hex_Socket_Head_Cap_Screw_M4x6-PartShape1.brp` | `Mechanical Parts/Fasteners/Bolts & Screws/Metric/ISO4762_Hex_Socket_Head_Cap_Screw_M4x6.fcstd` | obijuan (2014), WladIMirG |

What each one tests: the pulley's cylinder and the retaining ring use locations made of other
locations (`2 a p b q 0`), whose order 0.1.16 had the wrong way round; the door cam's shaft
reuses its edges at several places, which smlibwasm's reader alone reads with gaps; the screw's
solid comes from smlibwasm's reader as a shell, and its healer reads it as the solid it is. The pin header (eight solids in FreeCAD) comes from the reader as eight shells, and
the healer would join them into one solid; it is read as eight sheets, so that no solid goes missing unnoticed.
