// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Exact mitred thickening of multi-face creased open sheets when SMLib's
// native Shell.thicken cannot extend/intersect offsets across sharp edges.
//
// Strategy:
// 1. Thicken each face individually with SMLib's exact `thicken` (so every face
//    keeps its exact offset surface at exact distance |thickness|).
// 2. For every internal crease edge where the two face offsets diverge (convex
//    crease on the offset side), build an exact mitre wedge solid bounded by the
//    two faces' exact crease side walls, two ruled strips from the offset edges
//    to the mitre curve `P + (d / (1 + n_a . n_b)) (n_a + n_b)`, and two planar
//    kite end caps.
// 3. For every vertex where two or more convex creases meet, build a closed
//    corner mitre pyramid connecting the vertex, the cyclic ring of offset and
//    edge-mitre points, and the least-squares / exact 3-plane corner mitre apex.
// 4. Combine: when all creases are convex, stitch the outer shell directly (no
//    Booleans); when concave creases are also present, fuse the thickened pieces
//    with the convex mitre wedges and corner pyramids.
import type { Edge, Face, Part, Shell, Smlib } from './smlib-context.ts';

type V3 = [number, number, number];
const p3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];
const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const dist = (a: V3, b: V3): number => len(sub(a, b));
const unit = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};

const ptKey = (p: V3): string => `${Math.round(p[0] * 1e3)},${Math.round(p[1] * 1e3)},${Math.round(p[2] * 1e3)}`;
const edgeKey = (e: Edge): string => {
  const a = ptKey(p3(e.pointAt(0)));
  const b = ptKey(p3(e.pointAt(1)));
  const m = ptKey(p3(e.pointAt(0.5)));
  return a < b ? `${a}|${m}|${b}` : `${b}|${m}|${a}`;
};

/** Build a planar triangular sheet from 3 non-collinear points. */
function triSheet(sm: Smlib, a: V3, b: V3, c: V3): Shell | null {
  if (len(cross(sub(b, a), sub(c, a))) < 1e-9) return null;
  const wire = sm.Polyline(a, b, c, { close: true });
  return sm.fill([wire], { tangent: false });
}

/** Exact mitre point for two unit offset directions at distance `d` from `p`. */
function mitrePoint(p: V3, na: V3, nb: V3, d: number): V3 {
  const sum = add(na, nb);
  const sumLen = len(sum);
  if (sumLen < 1e-9) return add(p, na, d);
  const denom = 1 + dot(na, nb);
  // Clamp mitre extension on very acute reflex creases (> ~130 deg turn).
  const factor = denom >= 0.25 ? d / denom : Math.min(2.5 * d, d / Math.max(0.1, denom)) / (sumLen / 2);
  return denom >= 0.25 ? add(p, sum, factor) : add(p, unit(sum), Math.min(2.5 * d, d / Math.max(0.2, sumLen / 2)));
}

/** Solve 3x3 linear system A x = b; returns null if singular. */
function solve3x3(A: number[][], b: V3): V3 | null {
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(m[pivot]![col]!) < 1e-10) return null;
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const div = m[col]![col]!;
    for (let c = col; c < 4; c++) m[col]![c]! /= div;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = m[r]![col]!;
      for (let c = col; c < 4; c++) m[r]![c]! -= f * m[col]![c]!;
    }
  }
  return [m[0]![3]!, m[1]![3]!, m[2]![3]!];
}

/** Corner mitre apex for `m >= 3` unit normals at vertex `v` and offset `d`. */
function cornerMitrePoint(v: V3, normals: readonly V3[], d: number): V3 {
  // Normal equations (N^T N) delta = d * (N^T 1).
  const ata: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const atb: V3 = [0, 0, 0];
  for (const n of normals) {
    for (let r = 0; r < 3; r++) {
      atb[r]! += n[r]! * d;
      for (let c = 0; c < 3; c++) ata[r]![c]! += n[r]! * n[c]!;
    }
  }
  // Small Tikhonov regularization along the average normal when faces are coplanar/nearly coplanar.
  const avg = unit(normals.reduce((acc, n) => add(acc, n), [0, 0, 0] as V3));
  const delta = solve3x3(ata, atb);
  if (delta && len(delta) <= 2.5 * d && dot(delta, avg) > 0) {
    return add(v, delta);
  }
  // Fallback: mitre along the average normal.
  const minDot = Math.max(0.4, Math.min(...normals.map(n => dot(n, avg))));
  return add(v, avg, d / minDot);
}

/** Find the side-wall face of thickened piece `part` that contains original edge `edge`,
 *  and return that wall face plus its opposite (offset) edge oriented from `p0` to `p1`. */
function findCreaseWall(
  part: Part,
  origFace: Face,
  edge: Edge,
  sign: number,
  d: number,
): { wall: Face; offsetEdge: Edge } | null {
  const eKey = edgeKey(edge);
  const p0 = p3(edge.pointAt(0));
  const p1 = p3(edge.pointAt(1));
  const pm = p3(edge.pointAt(0.5));
  const n0 = unit(p3(origFace.normalAt(p0)));
  const n1 = unit(p3(origFace.normalAt(p1)));
  const nm = unit(p3(origFace.normalAt(pm)));
  const o0 = add(p0, n0, sign * d);
  const o1 = add(p1, n1, sign * d);
  const om = add(pm, nm, sign * d);
  const origCenter = p3(origFace.center());

  for (const f of part.faces()) {
    // Skip the original face itself (its center matches origFace).
    if (dist(p3(f.center()), origCenter) < 1e-3) continue;
    const fEdges = [...f.edges()];
    const hasOrig = fEdges.some(fe => edgeKey(fe) === eKey);
    if (!hasOrig) continue;
    // The offset edge on this side wall is the edge whose midpoint is closest to `om`.
    let best: Edge | null = null;
    let bestErr = Infinity;
    for (const fe of fEdges) {
      if (edgeKey(fe) === eKey) continue;
      const fm = p3(fe.pointAt(0.5));
      const f0 = p3(fe.pointAt(0));
      const f1 = p3(fe.pointAt(1));
      const endErr = Math.min(dist(f0, o0) + dist(f1, o1), dist(f0, o1) + dist(f1, o0));
      const err = dist(fm, om) + endErr * 0.5;
      if (err < bestErr) {
        bestErr = err;
        best = fe;
      }
    }
    if (best && bestErr < Math.max(0.5, d * 0.5)) {
      return { wall: f, offsetEdge: best };
    }
  }
  return null;
}

/** Orient an edge so its start is closer to `targetStart` than its end. */
function orientCurvePoints(edge: Edge, targetStart: V3, samples: number): V3[] {
  const s0 = p3(edge.pointAt(0));
  const s1 = p3(edge.pointAt(1));
  const rev = dist(s1, targetStart) < dist(s0, targetStart);
  const pts: V3[] = [];
  for (let i = 0; i < samples; i++) {
    const u = rev ? 1 - i / (samples - 1) : i / (samples - 1);
    pts.push(p3(edge.pointAt(u)));
  }
  return pts;
}

interface ConvexCrease {
  edge: Edge;
  fa: number;
  fb: number;
  wallA: Face;
  wallB: Face;
  offsetEdgeA: Edge;
  offsetEdgeB: Edge;
  revA: boolean;
  revB: boolean;
  mitreEdge: Edge;
  mitreEdgeRev: Edge;
  p0: V3;
  p1: V3;
  pa0: V3;
  pa1: V3;
  pb0: V3;
  pb1: V3;
  m0: V3;
  m1: V3;
}

function thickenOneSide(sm: Smlib, shell: Shell, thickness: number, tryNative = false): Part {
  if (tryNative) {
    try {
      return sm.thicken(shell, thickness, { both: false });
    } catch {
      // Fall through to exact mitred per-face thickening.
    }
  }
  const faces = [...shell.faces()];
  if (faces.length < 2) {
    return sm.thicken(shell, thickness, { both: false });
  }
  const sign = Math.sign(thickness);
  const d = Math.abs(thickness);

  // 1. Thicken each face individually (exact offset surface per face).
  const pieces: Part[] = faces.map(f => sm.thicken(f.toShell(), thickness, { both: false }));

  // 2. Map every edge of `shell` to the face indices sharing it.
  const edgeMap = new Map<string, { edge: Edge; faceIndices: number[] }>();
  for (let fi = 0; fi < faces.length; fi++) {
    for (const e of faces[fi]!.edges()) {
      const key = edgeKey(e);
      let entry = edgeMap.get(key);
      if (!entry) {
        entry = { edge: e, faceIndices: [] };
        edgeMap.set(key, entry);
      }
      if (!entry.faceIndices.includes(fi)) entry.faceIndices.push(fi);
    }
  }

  const faceCenters = faces.map(f => p3(f.center()));
  const convexCreases: ConvexCrease[] = [];
  let hasConcave = false;

  // 3. Classify every internal edge (shared by 2 faces) as convex, concave, or smooth.
  for (const { edge, faceIndices } of edgeMap.values()) {
    if (faceIndices.length !== 2) continue;
    const [fa, fb] = faceIndices as [number, number];
    const pm = p3(edge.pointAt(0.5));
    const na = unit(p3(faces[fa]!.normalAt(pm))).map(v => v * sign) as V3;
    const nb = unit(p3(faces[fb]!.normalAt(pm))).map(v => v * sign) as V3;
    if (dot(na, nb) > 1 - 1e-6) continue; // Smooth (G1) edge.

    // Tangent along edge at midpoint and in-face vector pointing into face b.
    const tVec = unit(sub(p3(edge.pointAt(0.55)), p3(edge.pointAt(0.45))));
    let eb = unit(cross(nb, tVec));
    if (dot(eb, sub(faceCenters[fb]!, pm)) < 0) eb = [-eb[0], -eb[1], -eb[2]];

    if (dot(na, eb) >= -1e-4) {
      hasConcave = true;
      continue;
    }

    // Convex crease: offsets diverge; build exact mitre curve and record wall faces.
    const wA = findCreaseWall(pieces[fa]!, faces[fa]!, edge, sign, d);
    const wB = findCreaseWall(pieces[fb]!, faces[fb]!, edge, sign, d);
    if (!wA || !wB) {
      throw new Error('Could not locate crease side wall on thickened face.');
    }

    const p0 = p3(edge.pointAt(0));
    const p1 = p3(edge.pointAt(1));
    const chordMid = add(p0, sub(p1, p0), 0.5);
    const isStraight = dist(pm, chordMid) < 1e-5 * Math.max(1, dist(p0, p1));
    const samples = isStraight ? 2 : 9;

    const targetA0 = add(p0, unit(p3(faces[fa]!.normalAt(p0))), sign * d);
    const targetB0 = add(p0, unit(p3(faces[fb]!.normalAt(p0))), sign * d);
    const revA = dist(p3(wA.offsetEdge.pointAt(1)), targetA0) < dist(p3(wA.offsetEdge.pointAt(0)), targetA0);
    const revB = dist(p3(wB.offsetEdge.pointAt(1)), targetB0) < dist(p3(wB.offsetEdge.pointAt(0)), targetB0);
    const oaPts = orientCurvePoints(wA.offsetEdge, targetA0, samples);
    const obPts = orientCurvePoints(wB.offsetEdge, targetB0, samples);

    const mitrePts: V3[] = [];
    for (let j = 0; j < samples; j++) {
      const u = j / (samples - 1);
      const pj = p3(edge.pointAt(u));
      const naj = unit(sub(oaPts[j]!, pj));
      const nbj = unit(sub(obPts[j]!, pj));
      mitrePts.push(mitrePoint(pj, naj, nbj, d));
    }

    const mitrePtsRev = [...mitrePts].reverse();
    const mitreEdge = isStraight
      ? sm.Line(mitrePts[0]!, mitrePts[1]!)
      : sm.Spline(...mitrePts);
    const mitreEdgeRev = isStraight
      ? sm.Line(mitrePtsRev[0]!, mitrePtsRev[1]!)
      : sm.Spline(...mitrePtsRev);

    convexCreases.push({
      edge,
      fa,
      fb,
      wallA: wA.wall,
      wallB: wB.wall,
      offsetEdgeA: wA.offsetEdge,
      offsetEdgeB: wB.offsetEdge,
      revA,
      revB,
      mitreEdge,
      mitreEdgeRev,
      p0,
      p1,
      pa0: oaPts[0]!,
      pa1: oaPts[samples - 1]!,
      pb0: obPts[0]!,
      pb1: obPts[samples - 1]!,
      m0: mitrePts[0]!,
      m1: mitrePts[samples - 1]!,
    });
  }

  // 4. Identify vertices where 2+ convex creases meet (corner pyramids).
  const vertexCreases = new Map<string, { pos: V3; creases: { crease: ConvexCrease; end: 0 | 1 }[] }>();
  for (const c of convexCreases) {
    for (const [pos, end] of [[c.p0, 0], [c.p1, 1]] as const) {
      const vk = ptKey(pos);
      let entry = vertexCreases.get(vk);
      if (!entry) {
        entry = { pos, creases: [] };
        vertexCreases.set(vk, entry);
      }
      entry.creases.push({ crease: c, end });
    }
  }

  // Helper: build a closed corner pyramid solid (or its outer top faces for direct stitch) at vertex `v`.
  const buildCorner = (entry: { pos: V3; creases: { crease: ConvexCrease; end: 0 | 1 }[] }, solid: boolean): Part | Shell[] | null => {
    if (entry.creases.length < 2) return null;
    const v = entry.pos;
    // Collect unique incident faces and their offset points + edge mitre endpoints.
    const faceSet = new Set<number>();
    const ringPts: { pt: V3; isMitre: boolean }[] = [];
    const seenPt = new Set<string>();
    const pushPt = (pt: V3, isMitre: boolean) => {
      const k = ptKey(pt);
      if (seenPt.has(k)) return;
      seenPt.add(k);
      ringPts.push({ pt, isMitre });
    };
    for (const { crease, end } of entry.creases) {
      faceSet.add(crease.fa);
      faceSet.add(crease.fb);
      pushPt(end === 0 ? crease.pa0 : crease.pa1, false);
      pushPt(end === 0 ? crease.pb0 : crease.pb1, false);
      pushPt(end === 0 ? crease.m0 : crease.m1, true);
    }
    if (ringPts.length < 3) return null;

    const normals = [...faceSet].map(fi => unit(p3(faces[fi]!.normalAt(v))).map(c => c * sign) as V3);
    const avgN = unit(normals.reduce((acc, n) => add(acc, n), [0, 0, 0] as V3));
    const apex = cornerMitrePoint(v, normals, d);

    // Order ring points cyclically around `avgN`.
    const ref = Math.abs(avgN[0]) < 0.9 ? [1, 0, 0] as V3 : [0, 1, 0] as V3;
    const uAxis = unit(cross(avgN, ref));
    const vAxis = cross(avgN, uAxis);
    ringPts.sort((a, b) => {
      const da = sub(a.pt, v);
      const db = sub(b.pt, v);
      return Math.atan2(dot(da, vAxis), dot(da, uAxis)) - Math.atan2(dot(db, vAxis), dot(db, uAxis));
    });

    const topTris: Shell[] = [];
    const sideTris: Shell[] = [];
    for (let i = 0; i < ringPts.length; i++) {
      const q0 = ringPts[i]!.pt;
      const q1 = ringPts[(i + 1) % ringPts.length]!.pt;
      const top = triSheet(sm, apex, q0, q1);
      if (top) topTris.push(top);
      if (solid) {
        const side = triSheet(sm, v, q0, q1);
        if (side) sideTris.push(side);
      }
    }
    if (!solid) return topTris;
    const [stitched] = sm.stitch(...topTris, ...sideTris, { report: true });
    return stitched instanceof sm.Part ? stitched : null;
  };

  // 5. Fast, Boolean-free path when ALL internal creases are convex (no overlaps):
  //    stitch every piece's outer faces (omitting internal crease walls) + mitre strips + border end caps + corner tops.
  if (!hasConcave && convexCreases.length > 0) {
    const omitWalls: Face[] = [];
    for (const c of convexCreases) {
      omitWalls.push(c.wallA, c.wallB);
    }
    const isOmitted = (f: Face) => omitWalls.some(w => w.equals(f));
    const outerSheets: Shell[] = [];
    for (const p of pieces) {
      for (const f of p.faces()) {
        if (!isOmitted(f)) outerSheets.push(f.toShell());
      }
    }
    for (const c of convexCreases) {
      outerSheets.push(sm.ruled(c.offsetEdgeA, c.revA ? c.mitreEdgeRev : c.mitreEdge));
      outerSheets.push(sm.ruled(c.revB ? c.mitreEdgeRev : c.mitreEdge, c.offsetEdgeB));
      // Add end kite caps only at border endpoints (vertices with only 1 convex crease).
      for (const [pos, pa, pb, m] of [
        [c.p0, c.pa0, c.pb0, c.m0],
        [c.p1, c.pa1, c.pb1, c.m1],
      ] as const) {
        const vEntry = vertexCreases.get(ptKey(pos));
        if (!vEntry || vEntry.creases.length < 2) {
          const t1 = triSheet(sm, pos, pa, m);
          const t2 = triSheet(sm, pos, m, pb);
          if (t1) outerSheets.push(t1);
          if (t2) outerSheets.push(t2);
        }
      }
    }
    for (const vEntry of vertexCreases.values()) {
      const tops = buildCorner(vEntry, false) as Shell[] | null;
      if (tops) outerSheets.push(...tops);
    }
    const [stitched] = sm.stitch(...outerSheets, { tolerance: 1e-3, report: true });
    if (stitched instanceof sm.Part) return stitched;
  }

  // 6. General path (mixed convex + concave creases): build solid mitre wedges and corner pyramids,
  //    then fuse all solids into one closed manifold part.
  const solids: Part[] = [...pieces];
  for (const c of convexCreases) {
    const wedgeSheets: Shell[] = [
      c.wallA.toShell(),
      c.wallB.toShell(),
      sm.ruled(c.offsetEdgeA, c.revA ? c.mitreEdgeRev : c.mitreEdge),
      sm.ruled(c.revB ? c.mitreEdgeRev : c.mitreEdge, c.offsetEdgeB),
    ];
    for (const [pos, pa, pb, m] of [
      [c.p0, c.pa0, c.pb0, c.m0],
      [c.p1, c.pa1, c.pb1, c.m1],
    ] as const) {
      const t1 = triSheet(sm, pos, pa, m);
      const t2 = triSheet(sm, pos, m, pb);
      if (t1) wedgeSheets.push(t1);
      if (t2) wedgeSheets.push(t2);
    }
    const [w] = sm.stitch(...wedgeSheets, { tolerance: 1e-3, report: true });
    if (w instanceof sm.Part) solids.push(w);
  }
  for (const vEntry of vertexCreases.values()) {
    const corner = buildCorner(vEntry, true) as Part | null;
    if (corner) solids.push(corner);
  }

  // Fuse incrementally, preferring overlapping/adjacent solids so intermediate unions stay single-solid.
  let acc = solids[0]!;
  const remaining = solids.slice(1);
  while (remaining.length) {
    let merged = false;
    for (let i = 0; i < remaining.length; i++) {
      try {
        acc = sm.fuse(acc, remaining[i]!);
        remaining.splice(i, 1);
        merged = true;
        break;
      } catch {
        // Try another neighbour first (e.g. fuse wedge before the far piece).
      }
    }
    if (!merged) {
      // One last attempt fusing all remaining at once.
      acc = sm.fuse(acc, ...remaining);
      break;
    }
  }
  return acc;
}

/** Remove faces matching the original sheet's faces from `part` and return the remaining faces as shells. */
function outerFacesWithoutSheet(part: Part, origFaces: readonly Face[], half: number): Shell[] {
  const origCenters = origFaces.map(f => ({ c: p3(f.center()), area: f.area }));
  const tol = Math.min(0.25 * Math.abs(half), 0.1);
  const out: Shell[] = [];
  for (const f of part.faces()) {
    const fc = p3(f.center());
    const fa = f.area;
    const isOrig = origCenters.some(o => dist(fc, o.c) < tol && Math.abs(fa - o.area) < 0.01 * Math.max(1, o.area));
    if (!isOrig) out.push(f.toShell());
  }
  return out;
}

/** Exact mitred thickening of a multi-face creased sheet. */
export function mitreThicken(sm: Smlib, shell: Shell, thickness: number, both: boolean): Part {
  return sm.scope(() => {
    if (!both) return thickenOneSide(sm, shell, thickness);
    const half = thickness / 2;
    const pos = thickenOneSide(sm, shell, half, true);
    const neg = thickenOneSide(sm, shell, -half, true);
    // Stitch the two halves by omitting their shared original sheet faces (avoids coincident curved-face Booleans).
    const origFaces = [...shell.faces()];
    const outer = [...outerFacesWithoutSheet(pos, origFaces, half), ...outerFacesWithoutSheet(neg, origFaces, half)];
    const [stitched] = sm.stitch(...outer, { tolerance: 1e-3, report: true });
    if (stitched instanceof sm.Part) return stitched;
    return sm.fuse(pos, neg);
  });
}
