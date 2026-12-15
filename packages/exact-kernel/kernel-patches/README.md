# Kernel patches on USD BRep 1.0.2

`@crispcad/exact-kernel` builds smlibwasm (smlibpy v0.6.2's bindings) on USD BRep **1.0.2** since 0.1.15.
smlibpy keeps fixed copies of some kernel files in `third_party/patches` (see `README.smlibpy.md`, its README as of
v0.6.2), made for USD BRep 1.0.0. Here are the same changes rebased onto 1.0.2: one diff per file against that file
of 1.0.2 (`SMLib_src_SmBrep.cpp.patch` is `source/SMLib/src/SmBrep.cpp`). `scripts/build-smlibwasm.sh` writes the
patched copies where smlibpy's `CMakeLists.txt` takes them from, so every other part of smlibpy's build is unchanged.

Rebased on 2026-12-15 by Claude (an AI model by Anthropic), working as an agent for the CrispCAD maintainer. Each file
was merged three ways (smlibpy's copy, 1.0.0, 1.0.2); 24 of 29 merged without conflict, 5 had 19 conflicts. Every
function that both smlibpy and 1.0.2 changed was compared by hand, not only the conflicts.

## Kept

Everything else smlibpy's README lists, unchanged in meaning: the time limits (`SMLIBPY_DEADLINE_ER` in
`SmMessages.h` and the checks in the intersectors, the drop-curve tracer, `ExtSurfaceRebuild` and the topology
intersector), the error reports of release builds, and the fixes of freed memory, leaks and random seeds that 1.0.2
does not contain.

## Dropped: 1.0.2 has them

| smlibpy change | Where it is in 1.0.2 |
|---|---|
| `SmVertex::GetVertexuseOfFace` and `GetLoopOfFace` test the face again (the whole `SmVertex.cpp` copy) | 1.0.1, the same fix |
| `SmFace::HasSeamProblem` hands the seam curve over instead of copying it (the classification it builds) | 1.0.1 (AssertValid leaked per periodic face); smlibpy's second place, with the face properties it makes itself, is kept |
| `SmPrimitiveCreation::CreateCone` deletes the curve of an end without a cap | 1.0.2 builds cones in `sm_CreateConicSolid`, which makes those curves only where a cap needs them |
| `SmEdgeDefinition::Imprint`, Brep 1: forget the curves Brep 1 took before deleting the rest | 1.0.2, the same test; smlibpy's part for Brep 2 is kept |
| `SmProtoEdge::CombineProtoEdge` deletes the curves of the edge definitions it leaves behind | 1.0.2 moves all of them (it skipped every second one) |
| `~SmProtoTopologyManager` cuts the links between ProtoVertices and ProtoEdges first | 1.0.2, the same |
| `GlueCoincidentBrepVertices`: no `Destruct()` of an imprinted edge definition | 1.0.2, the same |
| `ResolveOverlappingProtoEdges` takes deleted ProtoEdges out of every ProtoFace's list | 1.0.2, the same; smlibpy's test for an empty entry is kept |
| `SmOffsetExecutive::RemoveExcessFaces` forgets the faces and edgeuses it removes | 1.0.2, the same (with the same helper functions, whose copies are dropped) |

## Combined

`SmMerge::ManifoldBoolean`: 1.0.2's `CloseIntersectionLoop` now lists the vertices and edges it deletes, and the
Boolean takes them out of its lists; smlibpy's test of the common vertices before and after the call stays after it,
since 1.0.2 lists them only when the call succeeds, not when it fails after a squeeze.
