// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver,
// 29 November 2026" bounty (rubiks-cube-solver-01-run-20261129).
//
// Herbert Kociemba's two-phase algorithm, implemented here from the
// published description: phase 1 reaches the subgroup <U,D,R2,F2,L2,B2>
// (corner/edge orientation plus the UD-slice edges), phase 2 finishes
// inside it. Move and pruning tables are built at run time, so the entry
// ships code, not precomputed answers.
//
// On top of the search, the driver tries every whole-cube orientation
// (24 rotations) of the cube and of its inverse (48 views) and keeps the
// shortest solution, each view searched with a fixed node budget. The
// search is deterministic: node budgets, never the clock, cut it off,
// so two runs write identical bytes. No network, no files outside the
// repository, nothing read at run time but the input cubes.
// Dev copy of my own two-phase Rubik's Cube solver (Kociemba's algorithm,
// implemented from the published description). Used to validate the tables
// and search before assembling the single-file entry main.ts.
// Coordinates: twist (corner orientation), flip (edge orientation),
// FRtoBR (slice-edge permutation), URFtoDLF / URtoDF / URtoUL / UBtoDF.

const FACES = 'URFDLB';

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Corners 0..7: URF UFL ULB UBR DFR DLF DBL DRB
// Edges   0..11: UR UF UL UB DR DF DL DB FR FL BL BR
// A face turn lists, for each position, which cubie moves there and how its
// orientation changes. Written from the geometry of a quarter turn of the
// named face (clockwise looking at that face).
const TURNS = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions (face*9 + row*3 + col, rows read top to bottom as the
// face is seen from outside, U up) of each cubie, in the cubie's own
// orientation order. The solved cube reads UUU...RRR...FFF...DDD...LLL...BBB.
const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  cornerMultiply(t) {
    const cp = new Array(8), co = new Array(8);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[t.cp[i]]; co[i] = (this.co[t.cp[i]] + t.co[i]) % 3; }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(t) {
    const ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[t.ep[i]]; eo[i] = (this.eo[t.ep[i]] + t.eo[i]) % 2; }
    this.ep = ep; this.eo = eo;
    return this;
  }
  // Move number m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m) {
    const t = TURNS[(m / 3) | 0];
    const n = (m % 3) + 1;
    for (let k = 0; k < n; k++) this.cornerMultiply(t).edgeMultiply(t);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      const cols = CORNER_COLORS[this.cp[i]];
      for (let n = 0; n < 3; n++) out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = cols[n];
    }
    for (let i = 0; i < 12; i++) {
      const cols = EDGE_COLORS[this.ep[i]];
      for (let n = 0; n < 2; n++) out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = cols[n];
    }
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELETS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELETS[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex((cc) => cc[0] === s[CORNER_FACELETS[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELETS[i][0]], b = s[EDGE_FACELETS[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ coordinates
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

// Index of a subset permutation: `pieces` are the cubie numbers tracked
// (a contiguous range start..end), over `total` positions. The index packs
// a combination rank (which positions hold them) and a Lehmer rank (their order).
function subsetIndex(isCorner, start, end, fromEnd) {
  const n = isCorner ? 8 : 12;
  const k = end - start + 1; // tracked pieces
  const f = fact(k);
  return {
    get(cube) {
      const perm = isCorner ? cube.cp : cube.ep;
      // combination rank: walk positions, count how the tracked pieces sit
      let a = 0, x = 0;
      const ours = [];
      if (fromEnd) {
        for (let j = n - 1; j >= 0; j--) {
          if (perm[j] >= start && perm[j] <= end) { a += cnk(n - 1 - j, x + 1); ours[k - 1 - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j < n; j++) {
          if (perm[j] >= start && perm[j] <= end) { a += cnk(j, x + 1); ours[x] = perm[j]; x++; }
        }
      }
      // Lehmer rank of `ours` (values start..end, in order of appearance):
      // rank = L[0]*(k-1)! + L[1]*(k-2)! + ... , L[j] = smaller elements right of j.
      let b = 0;
      for (let j = 0; j < k; j++) {
        let smaller = 0;
        for (let t = j + 1; t < k; t++) if (ours[t] < ours[j]) smaller++;
        b = b * (k - j) + smaller;
      }
      return a * f + b;
    },
    set(cube, index) {
      const perm = isCorner ? cube.cp : cube.ep;
      let b = index % f;
      let a = (index / f) | 0;
      // unrank the permutation (Lehmer)
      const ours = [];
      const pool = [];
      for (let i = 0; i < k; i++) pool.push(start + i);
      for (let j = 0; j < k; j++) {
        const div = fact(k - 1 - j);
        const pick = (b / div) | 0;
        b %= div;
        ours.push(pool.splice(pick, 1)[0]);
      }
      // unrank the combination: choose the positions holding the tracked pieces
      for (let i = 0; i < n; i++) perm[i] = -1;
      let x = k - 1, oi = 0;
      if (fromEnd) {
        for (let j = 0; j < n; j++) {
          const c = cnk(n - 1 - j, x + 1);
          if (a >= c) { perm[j] = ours[k - 1 - x]; a -= c; x--; }
        }
      } else {
        for (let j = n - 1; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a >= c) { perm[j] = ours[x]; a -= c; x--; }
        }
      }
      return cube;
    },
  };
}

const COORD = {
  twist: {
    set(cube, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { cube.co[i] = v % 3; parity += cube.co[i]; v = (v / 3) | 0; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { cube.eo[i] = v % 2; parity += cube.eo[i]; v = (v / 2) | 0; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: subsetIndex(true, 0, 5),
  URtoUL: subsetIndex(false, 0, 2),
  UBtoDF: subsetIndex(false, 3, 5),
  URtoDF: subsetIndex(false, 0, 5),
  FRtoBR: subsetIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function buildMoveTable(isCorner, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = isCorner ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](TURNS[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](TURNS[j]);
    }
  }
  return table;
}

function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(true, 'twist', N_TWIST);
  T.flip = buildMoveTable(false, 'flip', N_FLIP);
  T.FRtoBR = buildMoveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = buildMoveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = buildMoveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = buildMoveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = buildMoveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = buildPruningTable(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruningTable(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = buildPruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = buildPruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search
// Kociemba two-phase: phase 1 reaches the subgroup <U,D,R2,F2,L2,B2> by
// iterative deepening; for each phase-1 sequence, phase 2 finishes inside
// the subgroup. Keeps the shortest solution found within the node budget.
function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null, bestLen = maxLength + 1, spent = 0, stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE * flip + slice], T.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m],
        T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
    let urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}



const NORM = { U: [0, 1, 0], D: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], L: [-1, 0, 0] };
function faceletPos(face, r, c) {
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'F': return [c - 1, 1 - r, 1];
    case 'B': return [1 - c, 1 - r, -1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'L': return [-1, 1 - r, c - 1];
  }
}
function posToFacelet(x, y, z, nx, ny, nz) {
  const face = FACE_BY_NORM[[nx, ny, nz].join(',')];
  let r, c;
  switch (face) {
    case 'U': c = x + 1; r = z + 1; break;
    case 'D': c = x + 1; r = 1 - z; break;
    case 'F': c = x + 1; r = 1 - y; break;
    case 'B': c = 1 - x; r = 1 - y; break;
    case 'R': c = 1 - z; r = 1 - y; break;
    case 'L': c = z + 1; r = 1 - y; break;
  }
  return { face, r, c };
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const key = (v) => v.join(',');
const FACE_BY_NORM = {};
for (const f of FACES) FACE_BY_NORM[key(NORM[f])] = f;
function makeRotations() {
  const rots = [];
  for (const uFace of FACES) for (const fFace of FACES) {
    if (fFace === uFace || FACES.indexOf(fFace) === (FACES.indexOf(uFace) + 3) % 6) continue;
    const U = NORM[uFace], F = NORM[fFace];
    const R = cross(U, F);
    const mat = { x: R, y: U, z: F };
    const apply = (p) => [mat.x[0] * p[0] + mat.y[0] * p[1] + mat.z[0] * p[2], mat.x[1] * p[0] + mat.y[1] * p[1] + mat.z[1] * p[2], mat.x[2] * p[0] + mat.y[2] * p[1] + mat.z[2] * p[2]];
    const perm = new Array(54);
    for (let fi = 0; fi < 6; fi++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const oldIdx = fi * 9 + r * 3 + c;
      const q = apply(faceletPos(FACES[fi], r, c));
      const nq = apply(NORM[FACES[fi]]);
      const nf = posToFacelet(q[0], q[1], q[2], nq[0], nq[1], nq[2]);
      perm[oldIdx] = FACES.indexOf(nf.face) * 9 + nf.r * 3 + nf.c;
    }
    const faceMap = {}; const letterMap = {};
    for (const f of FACES) {
      const nf = FACE_BY_NORM[key(apply(NORM[f]))];
      faceMap[nf] = f; letterMap[f] = nf;
    }
    rots.push({ perm, faceMap, letterMap });
  }
  return rots;
}
const ROTS = makeRotations();
function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = rot.letterMap[s[i]];
  return out.join('');
}
function mapMovesBack(moves, rot) {
  return moves.map((m) => FACES.indexOf(rot.faceMap[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}
function invertCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2)));
}


function solveCube(cube, nodesPerView, doSweep) {
  // Safety: a first solution in the original orientation, found the way
  // the house baseline searches (first solution of at most 22 moves).
  // Everything after this only ever replaces it with something shorter,
  // so the entry always answers every cube.
  let best = solve(cube, { maxLength: 22, first: true }).moves;
  if (best === null) throw new Error('no solution of at most 22 moves found');
  const s = cube.toFacelets();
  const invS = invertCube(cube).toFacelets();
  const views = [];
  for (const rot of ROTS) views.push({ str: rotateFacelets(s, rot), rot, inv: false });
  for (const rot of ROTS) views.push({ str: rotateFacelets(invS, rot), rot, inv: true });
  if (doSweep) {
    for (const v of views) {
      const r = solve(Cube.fromFacelets(v.str), { maxLength: 22, first: true });
      if (!r.moves) continue;
      let m = mapMovesBack(r.moves, v.rot);
      if (v.inv) m = invertMoves(m);
      if (m.length < best.length) best = m;
    }
  }
  for (const v of views) {
    if (best.length <= 14) break; // cannot beat par meaningfully; save time (still deterministic)
    const r = solve(Cube.fromFacelets(v.str), { maxLength: best.length - 1, nodes: nodesPerView });
    if (!r.moves) continue;
    let m = mapMovesBack(r.moves, v.rot);
    if (v.inv) m = invertMoves(m);
    if (m.length < best.length) best = m;
  }
  return best;
}


// ------------------------------------------------------------------ entry point
// Node runs `node /bot/main.ts`: one program answers every cube in the input
// directory, writing <id>/solution.txt for each. Deterministic: every search
// is cut off by a fixed node count, never by the clock.

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const NODES_PER_VIEW = 700000;

initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const best = solveCube(cube, NODES_PER_VIEW, false);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), best.map(moveName).join(' ') + '\n');
}
