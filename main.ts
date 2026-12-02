// Nonogram solver — exact line solving + probing + deterministic work-budgeted
// backtracking over line placements.
//
// Reads every /input/<id>/puzzle.txt (width, height, then one clue line per row
// top to bottom, then one per column left to right; an empty clue is "0") and
// writes /output/<id>/solution.txt: one '#' / '.' line per row.
//
// Deterministic by construction: fixed iteration orders, no clock, no network,
// no randomness; all search limits are counts of work, never time.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Status = 'solved' | 'stuck' | 'contradiction';

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const head = (lines[0] ?? '').trim().split(/\s+/).map(Number);
  const width = head[0] ?? 0;
  const height = head[1] ?? 0;
  const clue = (s: string | undefined): number[] => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  const cols: number[][] = [];
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver.
//
// For one line (cells 0 unknown / 1 filled / 2 empty) against its clue, work
// out which cells every consistent placement agrees on. A forward table says
// whether the first j blocks fit in the first i cells; a backward table says
// whether blocks j..k-1 fit from cell i on. A cell can be empty when some
// split of the blocks leaves it out; it can be filled when some block covers
// it. Writes the forced cells into `out` (unknown where placements disagree)
// and answers false when no placement fits at all.
// ---------------------------------------------------------------------------
function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  const preEmpty = new Int32Array(L + 1);
  const preFilled = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    preEmpty[i + 1] = preEmpty[i] + (line[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => preEmpty[b] - preEmpty[a] === 0;
  const noFilled = (a: number, b: number): boolean => preFilled[b] - preFilled[a] === 0;

  const W = L + 1;
  const fwd = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1] as number;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[j * W + i - 1] === 1) {
        ok = 1; // cell i-1 stays empty
      } else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) {
            if (fwd[s] === 1) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W + s - 1] === 1) {
            ok = 1; // block j-1 ends at i, separator at s-1
          }
        }
      }
      fwd[j * W + i] = ok;
    }
  }
  if (fwd[k * W + L] !== 1) return false;

  const bwd = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= L; i++) bwd[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j] as number;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[j * W + i + 1] === 1) {
        ok = 1; // cell i stays empty
      } else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) {
            if (bwd[k * W + e] === 1) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1) {
            ok = 1; // block j starts at i, separator at e
          }
        }
      }
      bwd[j * W + i] = ok;
    }
  }

  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  const fillMark = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j] as number;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0
        ? fwd[s] === 1
        : s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? bwd[k * W + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count the placements of `clue` consistent with `line`, capped at `cap`
// (a count of cap means "cap or more"). Same recurrence as solveLine, but
// counting instead of testing feasibility.
function countPlacements(line: Int8Array, clue: number[], cap: number): number {
  const L = line.length;
  const k = clue.length;
  const preEmpty = new Int32Array(L + 1);
  const preFilled = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    preEmpty[i + 1] = preEmpty[i] + (line[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => preEmpty[b] - preEmpty[a] === 0;
  const noFilled = (a: number, b: number): boolean => preFilled[b] - preFilled[a] === 0;
  const W = L + 1;
  const ways = new Float64Array((k + 1) * W);
  for (let i = 0; i <= L; i++) ways[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1] as number;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (line[i - 1] !== FILLED) v += ways[j * W + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v += ways[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += ways[(j - 1) * W + s - 1];
      }
      ways[j * W + i] = v > cap ? cap : v;
    }
  }
  return ways[k * W + L];
}

// Every placement of `clue` consistent with `line`, as full line states
// (unknown cells outside the placed blocks stay EMPTY). At most `limit`
// placements are returned; the caller only asks for lines whose count is
// already known to be small.
function enumeratePlacements(line: Int8Array, clue: number[], limit: number): Int8Array[] {
  const L = line.length;
  const k = clue.length;
  const preEmpty = new Int32Array(L + 1);
  const preFilled = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    preEmpty[i + 1] = preEmpty[i] + (line[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => preEmpty[b] - preEmpty[a] === 0;
  const noFilled = (a: number, b: number): boolean => preFilled[b] - preFilled[a] === 0;
  const out: Int8Array[] = [];
  const cur = new Int8Array(L);
  for (let i = 0; i < L; i++) cur[i] = line[i] === UNKNOWN ? EMPTY : line[i];
  const rec = (j: number, pos: number): void => {
    if (out.length >= limit) return;
    if (j === k) {
      // The tail past the last block is [pos, L); pos can pass L when the
      // last block ends exactly at the line's end.
      if (pos >= L || noFilled(pos, L)) out.push(cur.slice());
      return;
    }
    const len = clue[j] as number;
    for (let s = pos; s + len <= L; s++) {
      if (!noFilled(pos, s)) break; // a filled cell in the gap blocks this and later starts
      if (!noEmpty(s, s + len)) continue;
      const e = s + len;
      if (j === k - 1) {
        if (!noFilled(e, L)) continue;
      } else if (e >= L || line[e] === FILLED) {
        continue; // no room (or no empty cell) for the separator after this block
      }
      for (let c = s; c < e; c++) cur[c] = FILLED;
      rec(j + 1, e + 1);
      // Restore exactly what the line held: a covered cell the line already
      // knows filled stays filled, an unknown one goes back to empty.
      for (let c = s; c < e; c++) cur[c] = line[c] === FILLED ? FILLED : EMPTY;
      if (out.length >= limit) return;
    }
  };
  rec(0, 0);
  return out;
}

// Whether a fully known grid satisfies every clue.
function verifyGrid(p: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H } = p;
  const lineClue = (cells: ArrayLike<number>): number[] => {
    const out: number[] = [];
    let run = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  const row = new Int8Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) row[x] = grid[y * W + x] as number;
    if (!same(lineClue(row), p.rows[y] as number[])) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x] as number;
    if (!same(lineClue(col), p.cols[x] as number[])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Propagation, probing, search. Work is counted in line solves (plus search
// nodes) and capped by the caller, never by the clock.
// ---------------------------------------------------------------------------
interface Work {
  lines: number; // line solves spent
  nodes: number; // search nodes visited
  lineCap: number; // abort propagation/search past this many line solves
  probeLineCap: number; // abort probing past this many line solves
  nodeCap: number; // abort search past this many nodes
}

// Line solving to a fixed point. `dirtyRows`/`dirtyCols` name the lines whose
// inputs may have changed since the grid was last at a fixed point; only
// those are solved first, and a line that gains a cell marks the
// perpendicular lines dirty. Starting from a fixed point this is exact and
// far cheaper than re-solving every line after every single-cell change
// (a probe trial touches one cell, so one row and one column).
function propagate(
  p: Puzzle,
  grid: Int8Array,
  work: Work,
  dirtyRows?: Uint8Array,
  dirtyCols?: Uint8Array,
): Status {
  const { width: W, height: H } = p;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (;;) {
    let changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      for (let x = 0; x < W; x++) rowBuf[x] = grid[y * W + x] as number;
      if (++work.lines > work.lineCap) return 'stuck';
      if (!solveLine(rowBuf, p.rows[y] as number[], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x] as number;
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x] as number;
      if (++work.lines > work.lineCap) return 'stuck';
      if (!solveLine(colBuf, p.cols[x] as number[], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y] as number;
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(p, grid) ? 'solved' : 'contradiction';
}

// One probing pass over the unknown cells, in row-major order: try each cell
// both ways under propagation; a value that contradicts is ruled out, and
// cells both trials agree on are kept. Repeats until a pass moves nothing.
function probe(p: Puzzle, grid: Int8Array, work: Work): Status {
  const { width: W, height: H } = p;
  const first = propagate(p, grid, work);
  if (first !== 'stuck') return first;
  // Passes repeat until one moves nothing: each pass's settled cells let the
  // next pass's trials find more. The probe line cap is the only guard.
  for (let moved = true; moved; ) {
    moved = false;
    // Trials run most-constrained cells first (fewest unknowns in their row
    // or column), so the informative trials come first. The probe line cap
    // is the only guard on a pass: cutting a pass short mid-order starves
    // productive probes (their settling trials are spread through the order),
    // while the cap bounds the useless ones.
    const rowUnknown = new Int32Array(H);
    const colUnknown = new Int32Array(W);
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN) {
        rowUnknown[(i / W) | 0]++;
        colUnknown[i % W]++;
      }
    }
    const cells: number[] = [];
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cells.push(i);
    cells.sort((a, b) => {
      const ka = Math.min(rowUnknown[(a / W) | 0] as number, colUnknown[a % W] as number);
      const kb = Math.min(rowUnknown[(b / W) | 0] as number, colUnknown[b % W] as number);
      return ka - kb || a - b;
    });
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.lines > work.probeLineCap) return 'stuck';
      // Each trial changes one cell, so only its row and column can move:
      // propagate from a dirty mask of exactly those two lines. The mask is
      // fresh per trial: propagate clears the entries it processes.
      const row = (cell / W) | 0;
      const col = cell % W;
      const mask = (): [Uint8Array, Uint8Array] => {
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[row] = 1;
        dc[col] = 1;
        return [dr, dc];
      };
      const trialA = grid.slice();
      trialA[cell] = FILLED;
      const [drA, dcA] = mask();
      const a = propagate(p, trialA, work, drA, dcA);
      if (a === 'solved') {
        grid.set(trialA);
        return 'solved';
      }
      const trialB = grid.slice();
      trialB[cell] = EMPTY;
      const [drB, dcB] = mask();
      const b = propagate(p, trialB, work, drB, dcB);
      if (b === 'solved') {
        grid.set(trialB);
        return 'solved';
      }
      if (work.lines > work.probeLineCap) return 'stuck';
      if (a === 'contradiction' && b === 'contradiction') return 'contradiction';
      let changed = false;
      if (a === 'contradiction') {
        grid.set(trialB);
        changed = true;
      } else if (b === 'contradiction') {
        grid.set(trialA);
        changed = true;
      } else {
        // Cells both trials agree on are forced; re-propagate only the
        // lines that gained a cell.
        const changedRows = new Uint8Array(H);
        const changedCols = new Uint8Array(W);
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && trialA[i] !== UNKNOWN && trialA[i] === trialB[i]) {
            grid[i] = trialA[i] as number;
            changedRows[(i / W) | 0] = 1;
            changedCols[i % W] = 1;
            changed = true;
          }
        }
        if (changed) {
          const r = propagate(p, grid, work, changedRows, changedCols);
          if (r !== 'stuck') return r;
        }
      }
      if (changed) moved = true;
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(p, grid) ? 'solved' : 'contradiction';
}

// The undecided line (row or column) with the fewest consistent placements.
// Counting placements for every line at every node costs more than the search
// itself (a 70-cell line's DP is ~1,000 operations, times 140 lines), so the
// candidates are first narrowed by unknown-cell count — a cheap scan — and
// only the few most constrained lines get their placements counted.
// Returns null when every line is decided (or contradicts, count 0).
function branchLine(p: Puzzle, grid: Int8Array): { isRow: boolean; index: number; count: number } | null {
  const { width: W, height: H } = p;
  const cands: { isRow: boolean; index: number; unknown: number }[] = [];
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0) cands.push({ isRow: true, index: y, unknown });
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0) cands.push({ isRow: false, index: x, unknown });
  }
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.unknown - b.unknown);
  const rowBuf = new Int8Array(W);
  const colBuf = new Int8Array(H);
  let best: { isRow: boolean; index: number; count: number } | null = null;
  for (const cand of cands.slice(0, 6)) {
    let count: number;
    if (cand.isRow) {
      for (let x = 0; x < W; x++) rowBuf[x] = grid[cand.index * W + x] as number;
      count = countPlacements(rowBuf, p.rows[cand.index] as number[], 1000000);
    } else {
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + cand.index] as number;
      count = countPlacements(colBuf, p.cols[cand.index] as number[], 1000000);
    }
    if (count === 0) return { isRow: cand.isRow, index: cand.index, count: 0 };
    if (best === null || count < best.count) best = { isRow: cand.isRow, index: cand.index, count };
  }
  return best;
}

// Depth-first search: propagate (from the dirty mask the parent hands down),
// then branch on the placements of the most constrained line (or on one cell
// when that line is too wide). Probing runs only at the root, in solvePuzzle:
// a probe inside every node costs more than it prunes. Returns a solved grid,
// or null when the budget runs out / no solution here.
function search(
  p: Puzzle,
  grid: Int8Array,
  work: Work,
  depth: number,
  dirtyRows?: Uint8Array,
  dirtyCols?: Uint8Array,
): Int8Array | null {
  if (++work.nodes > work.nodeCap) return null;
  const settled = propagate(p, grid, work, dirtyRows, dirtyCols);
  if (settled === 'solved') return grid;
  if (settled === 'contradiction') return null;
  if (work.lines > work.lineCap || work.nodes > work.nodeCap) return null;
  const branch = branchLine(p, grid);
  if (branch === null) return null; // no undecided line left but not verified solved
  if (branch.count === 0) return null;
  const { width: W, height: H } = p;
  if (branch.count <= 32) {
    const line = branch.isRow ? new Int8Array(W) : new Int8Array(H);
    const clue = branch.isRow ? (p.rows[branch.index] as number[]) : (p.cols[branch.index] as number[]);
    if (branch.isRow) {
      for (let x = 0; x < W; x++) line[x] = grid[branch.index * W + x] as number;
    } else {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + branch.index] as number;
    }
    // Placing a line changes only the perpendicular lines' inputs. The mask
    // is fresh per child: propagate clears the entries it processes.
    for (const placement of enumeratePlacements(line, clue, 32)) {
      const next = grid.slice();
      if (branch.isRow) {
        for (let x = 0; x < W; x++) next[branch.index * W + x] = placement[x] as number;
      } else {
        for (let y = 0; y < H; y++) next[y * W + branch.index] = placement[y] as number;
      }
      const childRows = branch.isRow ? undefined : new Uint8Array(H).fill(1);
      const childCols = branch.isRow ? new Uint8Array(W).fill(1) : undefined;
      const found = search(p, next, work, depth + 1, childRows, childCols);
      if (found !== null) return found;
      if (work.nodes > work.nodeCap || work.lines > work.lineCap) return null;
    }
    return null;
  }
  // Wide line: branch on its first unknown cell instead.
  let cell = -1;
  if (branch.isRow) {
    for (let x = 0; x < W; x++) {
      if (grid[branch.index * W + x] === UNKNOWN) {
        cell = branch.index * W + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + branch.index] === UNKNOWN) {
        cell = y * W + branch.index;
        break;
      }
    }
  }
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[cell] = v;
    const cellRows = new Uint8Array(H);
    const cellCols = new Uint8Array(W);
    cellRows[(cell / W) | 0] = 1;
    cellCols[cell % W] = 1;
    const found = search(p, next, work, depth + 1, cellRows, cellCols);
    if (found !== null) return found;
    if (work.nodes > work.nodeCap || work.lines > work.lineCap) return null;
  }
  return null;
}

// Solve one puzzle. Budgets scale with the grid's tier so the whole set stays
// inside the wall by work, never by the clock — and a shared cap across the
// set stops a hard draw from eating the wall on its last instances. The
// mid tier (40–50 a side) is where probing pays, so it gets the room; the
// big tier (60–70) is near-unique random grids where probing moves nothing
// and search thrashes, so it fails fast. Always returns a full grid
// (unknowns written empty) so the instance is answered in format.
let globalLines = 0;
const GLOBAL_LINE_CAP = 300000;

function solvePuzzle(p: Puzzle): Int8Array {
  const cells = p.width * p.height;
  const grid = new Int8Array(cells);
  const tier = cells <= 1100 ? 0 : cells <= 2600 ? 1 : 2;
  const remaining = GLOBAL_LINE_CAP - globalLines;
  const work: Work = {
    lines: 0,
    nodes: 0,
    // Probing gets its own smaller cap so a probe that moves nothing (the
    // big random grids) cannot eat the search budget; search keeps the rest.
    probeLineCap: Math.max(200, Math.min(tier === 0 ? 60000 : tier === 1 ? 80000 : 12000, remaining)),
    lineCap: Math.max(200, Math.min(tier === 2 ? 50000 : 120000, remaining)),
    nodeCap: tier === 2 ? 4000 : 30000,
  };
  const first = probe(p, grid, work);
  if (first === 'solved') {
    globalLines += work.lines;
    return grid;
  }
  if (first !== 'contradiction') {
    const found = search(p, grid, work, 0);
    if (found !== null) {
      globalLines += work.lines;
      return found;
    }
  }
  globalLines += work.lines;
  // Fallback: the best-known grid (propagated, probed), unknowns as empty.
  const best = grid.slice();
  for (let i = 0; i < best.length; i++) if (best[i] === UNKNOWN) best[i] = EMPTY;
  return best;
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const { width: W, height: H } = p;
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
}
