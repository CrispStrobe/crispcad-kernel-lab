// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// The locations of an ASCII .brep file, written into its geometry before smlibwasm reads it.
//
// The format (its public description, "BRep Format", sections Locations and Shapes) lists each
// topological shape once and lets its parents use it several times, each use with its own
// orientation and location: a cylinder's top circle is its bottom circle used again 12 mm higher;
// an assembly places one part at several places. A use's place is the product of the locations on
// the way down from the file's root. Geometry carries locations as well: a vertex's, an edge's or
// a face's curves and surfaces each name one.
//
// smlibwasm 0.6.2's reader (0.1.16 notes) places a shape used at several places by its first use
// only, and it matches an edge's curve on a face to that face by the location numbers as written,
// without the locations of the uses between them: a seam used with location 131 whose curves lie
// on the face's surface at location 132 (the inverse) is not found on that face ("Face missing
// SeamEdge"). Files written by FreeCAD do both throughout.
//
// `bakeLocations` rewrites the shapes so that no use has a location: every shape is written once
// per place it is reached at (its place in the file's world), and each vertex point, and each
// location named by the geometry of a vertex, edge or face, is moved to that place: a location
// whose matrix equals one already listed takes its number (identity: 0), others are added to the
// Locations section. Shared shapes stay shared where they are at the same place, and an edge's
// curve on a face then names the same location as the face. Meshes stored with the geometry
// (polygons and triangulations) are dropped from shapes that move, since only the exact geometry
// is read. A file without located uses is returned unchanged. Original code, written from the
// format description; the composition order of a location made of others (location record 2) was
// established on files written by FreeCAD: `2 a p b q 0` places by L_b^q first, then L_a^p.

/** A 3 x 4 matrix, rows first: the rotation (and scale) with the translation in the 4th column. */
type M = number[];
const IDENTITY: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
function multiply(a: M, b: M): M {
  const out: M = new Array(12);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
    out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
  }
  return out;
}
function inverse(m: M): M {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) throw new BrepInstanceError('a location of the .brep file cannot be inverted');
  const r = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
  const t = [m[3], m[7], m[11]];
  return [r[0], r[1], r[2], -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]), r[3], r[4], r[5], -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]), r[6], r[7], r[8], -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2])];
}
function power(m: M, p: number): M {
  const base = p < 0 ? inverse(m) : m;
  let out = IDENTITY;
  for (let n = Math.abs(p); n > 0; n--) out = multiply(out, base);
  return out;
}
const isIdentity = (m: M, reach: number) => m.every((v, i) => Math.abs(v - IDENTITY[i]) <= (i % 4 === 3 ? reach : 1e-9));

export class BrepInstanceError extends Error {}

/** The most shapes written once their locations are written into them. */
export const MAX_SEPARATED_SHAPES = 2_000_000;
const MAX_POWER = 1000;
const SHAPE_KINDS = new Set(['Ve', 'Ed', 'Wi', 'Fa', 'Sh', 'So', 'CS', 'Co']);
const FLAGS = /^[01]{7}$/;
const USE = /^([+\-ie])(\d+)$/;

interface Use { orientation: string; shape: number; location: number }
interface Shape { kind: string; data: string[]; flags: string; uses: Use[] }

/** The locations section as matrices, numbered from 1 (index 0: no location), and where it ends. */
function readLocations(lines: string[], start: number): { matrices: M[]; end: number } {
  const count = Number(/^Locations\s+(\d+)\s*$/.exec(lines[start])![1]);
  const tokens: string[] = [];
  let line = start + 1;
  // The section ends where the 2D curves begin.
  while (line < lines.length && !/^Curve2ds\b/.test(lines[line])) tokens.push(...lines[line++].trim().split(/\s+/).filter(Boolean));
  const matrices: M[] = [IDENTITY];
  let at = 0;
  const next = () => { if (at >= tokens.length) throw new BrepInstanceError('the Locations section of the .brep file is cut short'); return Number(tokens[at++]); };
  for (let n = 0; n < count; n++) {
    const kind = next();
    if (kind === 1) {
      const m: M = [];
      for (let i = 0; i < 12; i++) m.push(next());
      if (m.some(v => !Number.isFinite(v))) throw new BrepInstanceError(`location ${n + 1} of the .brep file is not a matrix of numbers`);
      matrices.push(m);
    } else if (kind === 2) {
      let m = IDENTITY;
      for (let index = next(); index !== 0; index = next()) {
        const p = next();
        if (!Number.isInteger(index) || index < 1 || index > n || !Number.isInteger(p) || Math.abs(p) > MAX_POWER) throw new BrepInstanceError(`location ${n + 1} of the .brep file refers to a location that is not above it`);
        // Each further factor places before the ones already read (see the header).
        m = multiply(power(matrices[index], p), m);
      }
      matrices.push(m);
    } else throw new BrepInstanceError(`location ${n + 1} of the .brep file is of an unknown kind (${kind})`);
  }
  if (at !== tokens.length) throw new BrepInstanceError('the Locations section of the .brep file holds more than it lists');
  return { matrices, end: line };
}

const real = (v: number) => (Object.is(v, -0) ? 0 : v).toPrecision(17);

/**
 * The text of an ASCII .brep file with its locations written into its geometry (see above), or
 * the text unchanged when no use has a location or the file is not in the expected form (the
 * reader then says what is wrong). Throws BrepInstanceError where the file cannot be followed.
 */
export function bakeLocations(text: string): string {
  const lines = text.split(/\r?\n/);
  const locationsAt = lines.findIndex(l => /^Locations\s+\d+\s*$/.test(l));
  const shapesAt = lines.findIndex(l => /^TShapes\s+\d+\s*$/.test(l));
  if (locationsAt < 0 || shapesAt < 0 || shapesAt < locationsAt) return text;
  const version = Number(/CASCADE Topology V(\d+)/.exec(text)?.[1] ?? 1);
  const { matrices, end: locationsEnd } = readLocations(lines, locationsAt);
  if (matrices.length === 1) return text; // no locations at all
  const total = Number(/^TShapes\s+(\d+)/.exec(lines[shapesAt])![1]);
  // The shapes, in the order written; shape number n is the (total - n)-th written (0-based).
  const shapes: Shape[] = [];
  let line = shapesAt + 1;
  const fail = (what: string): never => { throw new BrepInstanceError(`the shapes section of the .brep file ${what}`); };
  while (shapes.length < total) {
    while (line < lines.length && !lines[line].trim()) line++;
    const kind = lines[line]?.trim();
    if (!kind || !SHAPE_KINDS.has(kind)) fail(`has "${kind ?? 'end of file'}" where shape ${shapes.length + 1} of ${total} should begin`);
    line++;
    const data: string[] = [];
    while (line < lines.length && !FLAGS.test(lines[line].trim())) data.push(lines[line++]);
    if (line >= lines.length) fail(`is cut short in shape ${shapes.length + 1}`);
    const flags = lines[line++].trim();
    const uses: Use[] = [];
    for (;;) {
      if (line >= lines.length) fail(`is cut short in shape ${shapes.length + 1}`);
      const tokens = lines[line++].trim().split(/\s+/).filter(Boolean);
      let done = false;
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === '*') { done = true; if (i !== tokens.length - 1) fail(`has text after the end of shape ${shapes.length + 1}`); break; }
        const use = USE.exec(tokens[i]), location = Number(tokens[i + 1]);
        if (!use || !Number.isInteger(location) || location < 0 || location >= matrices.length) fail(`has a malformed sub-shape in shape ${shapes.length + 1}`);
        const shape = Number(use![2]);
        if (shape < 1 || shape > total) fail(`refers to shape ${shape} of ${total}`);
        uses.push({ orientation: use![1], shape, location });
        i++;
      }
      if (done) break;
    }
    shapes.push({ kind, data, flags, uses });
  }
  // The root: the last non-empty line, "<orientation><number> <location>".
  let rootLine = lines.length - 1;
  while (rootLine >= line && !lines[rootLine].trim()) rootLine--;
  const rootTokens = (lines[rootLine] ?? '').trim().split(/\s+/);
  const rootUse = USE.exec(rootTokens[0] ?? ''), rootLocation = Number(rootTokens[1]);
  if (rootLine < line || rootTokens.length !== 2 || !rootUse || !Number.isInteger(rootLocation) || rootLocation < 0 || rootLocation >= matrices.length) return text;
  const root = Number(rootUse[2]);
  if (root < 1 || root > total) return text;
  if (!rootLocation && shapes.every(s => s.uses.every(u => !u.location))) return text;
  const at = (n: number) => total - n; // shape number -> position written

  // How far apart two translations may be and still be one place: 1e-9 of the largest translation.
  // Long chains of locations and their inverses leave rounding noise, which must not make one place two.
  const reach = 1e-9 * Math.max(1, ...matrices.map(m => Math.max(Math.abs(m[3]), Math.abs(m[7]), Math.abs(m[11]))));
  const same = (a: M, b: M) => a.every((v, i) => Math.abs(v - b[i]) <= (i % 4 === 3 ? reach : 1e-9));
  // Locations named by moved geometry: an existing one with the same matrix, else a new one.
  const added: M[] = [];
  const locationOf = (m: M): number => {
    if (isIdentity(m, reach)) return 0;
    for (let i = 1; i < matrices.length; i++) if (same(matrices[i], m)) return i;
    const found = added.findIndex(a => same(a, m));
    if (found >= 0) return matrices.length + found;
    added.push(m);
    return matrices.length + added.length - 1;
  };
  const moved = (place: M, location: string): string => {
    const index = Number(location);
    if (!Number.isInteger(index) || index < 0 || index >= matrices.length) fail(`names location ${location}, which is not listed`);
    return String(locationOf(multiply(place, matrices[index])));
  };

  /** A shape's data lines at `place` (not the identity). */
  function placedData(shape: Shape, place: M): string[] {
    const out: string[] = [];
    const data = shape.data;
    if (shape.kind === 'Ve') {
      // tolerance, point, then representations "u kind … location" up to "0 0"
      let i = 0;
      while (i < data.length && !data[i].trim()) out.push(data[i++]);
      out.push(data[i++]); // tolerance
      const p = data[i++].trim().split(/\s+/).map(Number);
      if (p.length !== 3 || p.some(v => !Number.isFinite(v))) fail('has a vertex without a point');
      out.push([0, 1, 2].map(r => real(place[r * 4] * p[0] + place[r * 4 + 1] * p[1] + place[r * 4 + 2] * p[2] + place[r * 4 + 3])).join(' '));
      for (; i < data.length; i++) {
        const tokens = data[i].trim().split(/\s+/).filter(Boolean);
        if (tokens.length >= 4 && !(tokens.length === 2 && tokens[0] === '0')) { tokens[tokens.length - 1] = moved(place, tokens[tokens.length - 1]); out.push(tokens.join(' ')); } else out.push(data[i]);
      }
      return out;
    }
    if (shape.kind === 'Ed') {
      let i = 0;
      while (i < data.length && !data[i].trim()) out.push(data[i++]);
      out.push(data[i++]); // tolerance and flags
      for (; i < data.length; i++) {
        const tokens = data[i].trim().split(/\s+/).filter(Boolean);
        const kind = tokens[0];
        if (tokens.length === 1 && kind === '0') { out.push(data[i]); continue; } // end of representations
        if (!tokens.length) { out.push(data[i]); continue; }
        // Meshes: dropped (5: 3D polygon, 6 and 7: polygons on a face's triangulation).
        if (kind === '5' || kind === '6' || kind === '7') continue;
        if (kind === '1' || kind === '2' || kind === '3') {
          // The location is the third token from the end (before the parameter range).
          tokens[tokens.length - 3] = moved(place, tokens[tokens.length - 3]);
          out.push(tokens.join(' '));
          // Versions 2 and later follow a curve on a surface with its end points in parameters.
          if ((kind === '2' || kind === '3') && version >= 2 && i + 1 < data.length && data[i + 1].trim().split(/\s+/).length === 4) out.push(data[++i]);
          continue;
        }
        if (kind === '4') {
          tokens[tokens.length - 1] = moved(place, tokens[tokens.length - 1]);
          tokens[tokens.length - 3] = moved(place, tokens[tokens.length - 3]);
          out.push(tokens.join(' '));
          continue;
        }
        fail(`has an edge representation of an unknown kind (${kind})`);
      }
      return out;
    }
    if (shape.kind === 'Fa') {
      let i = 0;
      while (i < data.length && !data[i].trim()) out.push(data[i++]);
      const tokens = data[i++].trim().split(/\s+/);
      if (tokens.length !== 4) fail('has a face without its surface');
      tokens[3] = moved(place, tokens[3]);
      out.push(tokens.join(' '));
      // The face's triangulation ("2 n") is in its old frame: dropped.
      for (; i < data.length; i++) if (!/^\s*2\s+\d+\s*$/.test(data[i])) out.push(data[i]);
      return out;
    }
    return data;
  }

  // Every shape once per place (in the world), children first, every use without a location.
  const written: { shape: Shape; data: string[]; uses: Use[] }[] = [];
  const placesOf: { place: M; index: number }[][] = shapes.map(() => []);
  let count = 0;
  const visit = (p: number, place: M): number => {
    const known = placesOf[p].find(o => same(o.place, place));
    if (known) return known.index;
    if (++count > MAX_SEPARATED_SHAPES) fail(`uses its shapes at more than ${MAX_SEPARATED_SHAPES} places`);
    const shape = shapes[p];
    const uses = shape.uses.map(use => {
      if (at(use.shape) >= p) fail(`lists shape ${use.shape} after its parent`);
      return { orientation: use.orientation, shape: visit(at(use.shape), multiply(place, matrices[use.location])), location: 0 };
    });
    const data = isIdentity(place, reach) ? shape.data : placedData(shape, place);
    written.push({ shape, data, uses });
    placesOf[p].push({ place, index: written.length - 1 });
    return written.length - 1;
  };
  const top = visit(at(root), matrices[rootLocation]);
  const n = written.length, number = (position: number) => n - position;
  const out = lines.slice(0, locationsAt);
  out.push(`Locations ${matrices.length - 1 + added.length}`, ...lines.slice(locationsAt + 1, locationsEnd));
  for (const m of added) out.push('1', ...[0, 1, 2].map(r => [0, 1, 2, 3].map(c => real(m[r * 4 + c])).join(' ')));
  out.push(...lines.slice(locationsEnd, shapesAt), `TShapes ${n}`);
  for (const { shape, data, uses } of written) {
    out.push(shape.kind, ...data, shape.flags, `${uses.map(u => `${u.orientation}${number(u.shape)} 0`).join(' ')}${uses.length ? ' ' : ''}*`);
  }
  out.push('', `${rootUse[1]}${number(top)} 0`, '');
  return out.join('\n');
}
