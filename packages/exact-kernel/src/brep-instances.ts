// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CrispCAD contributors
//
// Shared sub-shapes of an ASCII .brep file, made separate before smlibwasm reads it.
//
// The format (its public description, "BRep Format", sections Locations and Shapes) lists each
// topological shape once and lets its parents use it several times, each use with its own
// orientation and location: a cylinder's top circle is its bottom circle used again 12 mm higher,
// a box's opposite faces can be one face used twice. A use's place is the product of the
// locations on the way down from the file's root (the root's own, then each parent's use of the
// child). smlibwasm 0.6.2's reader builds each listed shape once and places it by the first use
// it meets, so a shape used at two places comes out at one, and the body has gaps ("Gap between
// edge endPoints exceeds tolerance"). Files written by FreeCAD do this for every padded circle or
// arc and every revolved face.
//
// `separateInstances` rewrites the shapes section so that every shape is reached at one place
// only: a shape used at k different places (k > 1) is written k times, each copy used by the
// parents at that place. Uses keep their locations and orientations, and geometry is not touched,
// so the file means the same; only the sharing between places goes. A file in which no shape is
// used at two places is returned unchanged. Original code, written from the format description.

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
  let base = p < 0 ? inverse(m) : m, out = IDENTITY;
  for (let n = Math.abs(p); n > 0; n--) out = multiply(out, base);
  return out;
}

export class BrepInstanceError extends Error {}

/** The most copies written for shapes used at several places, all shapes together. */
export const MAX_SEPARATED_SHAPES = 2_000_000;
const MAX_POWER = 1000;
const SHAPE_KINDS = new Set(['Ve', 'Ed', 'Wi', 'Fa', 'Sh', 'So', 'CS', 'Co']);
const FLAGS = /^[01]{7}$/;
const USE = /^([+\-ie])(\d+)$/;

interface Use { orientation: string; shape: number; location: number }
interface Shape { kind: string; data: string[]; flags: string; uses: Use[] }

/** The locations section as matrices, numbered from 1 (index 0: no location). */
function readLocations(lines: string[], start: number): { matrices: M[]; end: number } {
  const header = /^Locations\s+(\d+)\s*$/.exec(lines[start] ?? '');
  if (!header) throw new BrepInstanceError('the .brep file has no Locations section where expected');
  const count = Number(header[1]);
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
        m = multiply(m, power(matrices[index], p));
      }
      matrices.push(m);
    } else throw new BrepInstanceError(`location ${n + 1} of the .brep file is of an unknown kind (${kind})`);
  }
  return { matrices, end: line };
}

/** The key of a place: the matrix to about 1e-9 (relative to its size). */
const placeKey = (m: M) => m.map(v => (Math.abs(v) < 1e-12 ? 0 : Number(v.toPrecision(10)))).join(',');

/**
 * The text of an ASCII .brep file with every shape reached at one place only (see above), or the
 * text unchanged when that holds already or the file is not in the expected form (the reader then
 * says what is wrong). Throws BrepInstanceError where the shapes section cannot be followed.
 */
export function separateInstances(text: string): string {
  const lines = text.split(/\r?\n/);
  const locationsAt = lines.findIndex(l => /^Locations\s+\d+\s*$/.test(l));
  const shapesAt = lines.findIndex(l => /^TShapes\s+\d+\s*$/.test(l));
  if (locationsAt < 0 || shapesAt < 0 || shapesAt < locationsAt) return text;
  const { matrices } = readLocations(lines, locationsAt);
  if (matrices.length === 1) return text; // no locations: nothing can be used at two places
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
  const at = (n: number) => total - n; // shape number -> position written

  // The places each shape is reached at, from the root down (parents before children: a parent is
  // written after its children, so going down the positions from the last one visits parents first).
  const places: Map<string, M>[] = shapes.map(() => new Map());
  const root = Number(rootUse[2]);
  if (root < 1 || root > total) return text;
  const rootPlace = matrices[rootLocation];
  places[at(root)].set(placeKey(rootPlace), rootPlace);
  let copies = 0;
  for (let p = shapes.length - 1; p >= 0; p--) {
    for (const place of places[p].values()) for (const use of shapes[p].uses) {
      if (at(use.shape) >= p) fail(`lists shape ${use.shape} after its parent`);
      const child = multiply(place, matrices[use.location]), key = placeKey(child), seen = places[at(use.shape)];
      if (!seen.has(key)) { seen.set(key, child); if (++copies > MAX_SEPARATED_SHAPES) fail(`uses its shapes at more than ${MAX_SEPARATED_SHAPES} places`); }
    }
  }
  if (places.every(p => p.size <= 1)) return text;

  // Write each (shape, place) once, children first, and number them anew.
  const written: { shape: Shape; uses: Use[] }[] = [];
  const index = new Map<string, number>(); // `${position}|${place}` -> position in `written`
  const visit = (p: number, key: string, place: M): number => {
    const id = `${p}|${key}`, done = index.get(id);
    if (done !== undefined) return done;
    const uses = shapes[p].uses.map(use => {
      const child = multiply(place, matrices[use.location]);
      return { ...use, shape: visit(at(use.shape), placeKey(child), child) };
    });
    written.push({ shape: shapes[p], uses });
    index.set(id, written.length - 1);
    return written.length - 1;
  };
  const top = visit(at(root), placeKey(rootPlace), rootPlace);
  const count = written.length, number = (position: number) => count - position;
  const out = lines.slice(0, shapesAt);
  out.push(`TShapes ${count}`);
  for (const { shape, uses } of written) {
    out.push(shape.kind, ...shape.data, shape.flags, `${uses.map(u => `${u.orientation}${number(u.shape)} ${u.location}`).join(' ')}${uses.length ? ' ' : ''}*`);
  }
  out.push('', `${rootUse[1]}${number(top)} ${rootLocation}`, '');
  return out.join('\n');
}
