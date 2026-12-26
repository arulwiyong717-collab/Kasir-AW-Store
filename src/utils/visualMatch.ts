export interface VisualFingerprint {
  hist: number[];  // 16-bin lighting-tolerant HSV+luminance histogram (L2 normalized)
  grid: number[];  // 4x4x3 spatial color signature (luminance-compensated, 48 values)
  edges: number[]; // 8x8 luminance gradient strength map (64 values, L2 normalized)
}

export interface VisualCatalogEntry {
  productId: string;
  fp: VisualFingerprint;
  centerFp?: VisualFingerprint;
}

export interface VisualMatchResult {
  productId: string;
  score: number;     // 0..100 integer similarity score
  confident: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function l2Normalize(arr: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < arr.length; i++) sumSq += arr[i] * arr[i];
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-8) return arr.map(() => 0);
  return arr.map((v) => Math.round((v / norm) * 10000) / 10000);
}

function cosineSim(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    sa += a[i] * a[i];
    sb += b[i] * b[i];
  }
  const denom = Math.sqrt(sa) * Math.sqrt(sb);
  if (denom < 1e-8) return 0;
  return clamp01(dot / denom);
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rf) h = ((gf - bf) / d) % 6;
    else if (max === gf) h = (bf - rf) / d + 2;
    else h = (rf - gf) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max < 1e-6 ? 0 : d / max;
  return [h, s, max];
}

/**
 * Extracts a compact, lighting-tolerant visual fingerprint from RGBA pixel data.
 * Uses three complementary signals:
 * - 16-bin hue/value histogram (rotation & shift invariant)
 * - 4x4 spatial chroma+luma grid (captures color layout)
 * - 8x8 gradient magnitude map (captures logos, borders & text contrast)
 */
export function extractVisualFingerprint(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number
): VisualFingerprint {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));

  // 1) 16-bin histogram: 12 chromatic hue bins + 4 achromatic value bins
  const hist = new Array<number>(16).fill(0);

  // 2) 4x4 spatial grid (r, g, b weighted average per cell)
  const G = 4;
  const gridR = new Array<number>(G * G).fill(0);
  const gridG = new Array<number>(G * G).fill(0);
  const gridB = new Array<number>(G * G).fill(0);
  const gridCount = new Array<number>(G * G).fill(0);

  // 3) 8x8 luminance map for gradient magnitude
  const E = 8;
  const lumGrid = new Array<number>(E * E).fill(0);
  const lumCount = new Array<number>(E * E).fill(0);

  let meanLum = 0;
  let totalWeight = 0;

  for (let y = 0; y < h; y++) {
    const gy = Math.min(G - 1, Math.floor((y * G) / h));
    const ey = Math.min(E - 1, Math.floor((y * E) / h));
    // Gentle center weight so packaging matters more than table edges
    const ny = (y / h) - 0.5;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const a = rgba[idx + 3] !== undefined ? rgba[idx + 3] : 255;
      if (a < 32) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      const nx = (x / w) - 0.5;
      const distSq = nx * nx + ny * ny;
      const weight = 1 - 0.45 * Math.min(1, distSq * 2.4);

      const [hue, sat, val] = rgbToHsv(r, g, b);
      // Softly split between chromatic hue and neutral brightness
      const chromaW = Math.min(1, sat * 1.6) * weight;
      const neutralW = Math.max(0, 1 - sat * 1.6) * weight;
      if (chromaW > 0) {
        const hBin = Math.min(11, Math.floor(hue / 30));
        hist[hBin] += chromaW;
      }
      if (neutralW > 0) {
        const vBin = Math.min(3, Math.floor(val * 4));
        hist[12 + vBin] += neutralW;
      }

      const gx = Math.min(G - 1, Math.floor((x * G) / w));
      const gIdx = gy * G + gx;
      gridR[gIdx] += r / 255;
      gridG[gIdx] += g / 255;
      gridB[gIdx] += b / 255;
      gridCount[gIdx] += 1;

      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const ex = Math.min(E - 1, Math.floor((x * E) / w));
      const eIdx = ey * E + ex;
      lumGrid[eIdx] += lum;
      lumCount[eIdx] += 1;

      meanLum += lum;
      totalWeight += 1;
    }
  }

  const avgL = totalWeight > 0 ? meanLum / totalWeight : 0.5;
  const grid: number[] = [];
  for (let i = 0; i < G * G; i++) {
    const cnt = gridCount[i] || 1;
    const mr = gridR[i] / cnt;
    const mg = gridG[i] / cnt;
    const mb = gridB[i] / cnt;
    const cellL = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    // Store chroma differences + mean-centered brightness (lighting-invariant)
    grid.push(
      Math.round((mr - cellL) * 1000) / 1000,
      Math.round((mb - cellL) * 1000) / 1000,
      Math.round((cellL - avgL) * 1000) / 1000
    );
  }

  const lums = lumGrid.map((v, i) => (lumCount[i] > 0 ? v / lumCount[i] : avgL));
  const rawEdges: number[] = [];
  for (let y = 0; y < E; y++) {
    for (let x = 0; x < E; x++) {
      const l = x > 0 ? lums[y * E + (x - 1)] : lums[y * E + x];
      const r = x + 1 < E ? lums[y * E + (x + 1)] : lums[y * E + x];
      const u = y > 0 ? lums[(y - 1) * E + x] : lums[y * E + x];
      const d = y + 1 < E ? lums[(y + 1) * E + x] : lums[y * E + x];
      rawEdges.push(Math.hypot(r - l, d - u));
    }
  }

  return {
    hist: l2Normalize(hist),
    grid: l2Normalize(grid),
    edges: l2Normalize(rawEdges),
  };
}

function rotateGrid4(grid: number[], quarterTurns: number): number[] {
  const t = ((quarterTurns % 4) + 4) % 4;
  if (t === 0) return grid;
  const G = 4;
  const out = new Array<number>(grid.length).fill(0);
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      let nx = x;
      let ny = y;
      if (t === 1) { nx = G - 1 - y; ny = x; }
      else if (t === 2) { nx = G - 1 - x; ny = G - 1 - y; }
      else if (t === 3) { nx = y; ny = G - 1 - x; }
      const src = (y * G + x) * 3;
      const dst = (ny * G + nx) * 3;
      out[dst] = grid[src];
      out[dst + 1] = grid[src + 1];
      out[dst + 2] = grid[src + 2];
    }
  }
  return out;
}

function rotateEdges8(edges: number[], quarterTurns: number): number[] {
  const t = ((quarterTurns % 4) + 4) % 4;
  if (t === 0) return edges;
  const E = 8;
  const out = new Array<number>(edges.length).fill(0);
  for (let y = 0; y < E; y++) {
    for (let x = 0; x < E; x++) {
      let nx = x;
      let ny = y;
      if (t === 1) { nx = E - 1 - y; ny = x; }
      else if (t === 2) { nx = E - 1 - x; ny = E - 1 - y; }
      else if (t === 3) { nx = y; ny = E - 1 - x; }
      out[ny * E + nx] = edges[y * E + x];
    }
  }
  return out;
}

export function compareVisualFingerprints(
  query: VisualFingerprint,
  ref: VisualFingerprint
): number {
  const histScore = cosineSim(query.hist, ref.hist);
  let bestSpatial = 0;
  for (let rot = 0; rot < 4; rot++) {
    const rGrid = rotateGrid4(ref.grid, rot);
    const rEdge = rotateEdges8(ref.edges, rot);
    // Map cosine [-1..1] for centered grid safely to [0..1]
    const gSim = clamp01((cosineSim(query.grid, rGrid)));
    const eSim = cosineSim(query.edges, rEdge);
    const combined = 0.62 * gSim + 0.38 * eSim;
    if (combined > bestSpatial) bestSpatial = combined;
  }
  const raw = 0.52 * histScore + 0.48 * bestSpatial;
  return Math.round(clamp01(raw) * 100);
}

export function rankVisualMatches(
  query: VisualFingerprint,
  catalog: VisualCatalogEntry[],
  limit = 3
): VisualMatchResult[] {
  if (!query || !Array.isArray(catalog) || catalog.length === 0) return [];
  const scored = catalog.map((entry) => {
    const fullScore = compareVisualFingerprints(query, entry.fp);
    const centerScore = entry.centerFp
      ? compareVisualFingerprints(query, entry.centerFp)
      : 0;
    return {
      productId: entry.productId,
      score: Math.max(fullScore, centerScore),
    };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, Math.max(1, limit));
  const best = top[0];
  const secondScore = top.length > 1 ? top[1].score : 0;
  return top.map((it, idx) => ({
    productId: it.productId,
    score: it.score,
    confident:
      idx === 0 &&
      best.score >= 62 &&
      (best.score - secondScore >= 6 || best.score >= 78),
  }));
}
