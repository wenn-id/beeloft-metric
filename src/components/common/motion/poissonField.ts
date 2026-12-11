/**
 * Pure deterministic field helpers for the WebGL2 GPGPU hero particle engine:
 * - Bridson 2D Poisson Disk Sampling (even spatial distribution without clumping)
 * - 1D smooth value noise (organic idle ring drift matching antigravity.google)
 */

export interface PoissonSampleResult {
  /** Normalized XY pairs in [-1, 1], length === count * 2 */
  coords: Float32Array;
  /** Deterministic per-particle random seed in [0, 1), length === count */
  seeds: Float32Array;
  count: number;
}

export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates evenly-spaced 2D points on [0, span] x [0, span] via Bridson's fast
 * Poisson Disk Sampling, then centers and normalizes them into [-1, 1].
 * Matches the density curve observed on antigravity.google:
 *   minDist = density * (2 - 10) / 300 + 10
 *   maxDist = density * (3 - 11) / 300 + 11
 */
export function samplePoissonDiskField(options: {
  density: number;
  span?: number;
  tries?: number;
  maxPoints?: number;
  seed?: number;
}): PoissonSampleResult {
  const span = options.span ?? 500;
  const tries = Math.max(4, Math.min(30, options.tries ?? 20));
  const maxPoints = options.maxPoints ?? 65536;
  const clampedDensity = Math.max(40, Math.min(280, options.density));

  const minDist = (clampedDensity * (2 - 10)) / 300 + 10;
  const maxDist = Math.max(minDist + 0.5, (clampedDensity * (3 - 11)) / 300 + 11);
  const minDistSq = minDist * minDist;

  const cellSize = minDist / Math.SQRT2;
  const gridCols = Math.ceil(span / cellSize);
  const gridRows = Math.ceil(span / cellSize);
  const grid = new Int32Array(gridCols * gridRows);
  grid.fill(-1);

  const rng = createMulberry32(options.seed ?? 0x564f5554); // 'VOUT'
  const ptsX: number[] = [];
  const ptsY: number[] = [];
  const active: number[] = [];

  const insertPoint = (x: number, y: number): number => {
    const idx = ptsX.length;
    ptsX.push(x);
    ptsY.push(y);
    active.push(idx);
    const gx = Math.min(gridCols - 1, Math.max(0, Math.floor(x / cellSize)));
    const gy = Math.min(gridRows - 1, Math.max(0, Math.floor(y / cellSize)));
    grid[gy * gridCols + gx] = idx;
    return idx;
  };

  insertPoint(span * 0.5 + (rng() - 0.5) * minDist, span * 0.5 + (rng() - 0.5) * minDist);

  while (active.length > 0 && ptsX.length < maxPoints) {
    const activeSlot = Math.floor(rng() * active.length);
    const baseIdx = active[activeSlot];
    const bx = ptsX[baseIdx];
    const by = ptsY[baseIdx];
    let accepted = false;

    for (let attempt = 0; attempt < tries; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = minDist + rng() * (maxDist - minDist);
      const cx = bx + Math.cos(angle) * radius;
      const cy = by + Math.sin(angle) * radius;

      if (cx < 0 || cx >= span || cy < 0 || cy >= span) continue;

      const gx = Math.floor(cx / cellSize);
      const gy = Math.floor(cy / cellSize);
      const x0 = Math.max(0, gx - 2);
      const x1 = Math.min(gridCols - 1, gx + 2);
      const y0 = Math.max(0, gy - 2);
      const y1 = Math.min(gridRows - 1, gy + 2);

      let tooClose = false;
      for (let ny = y0; ny <= y1 && !tooClose; ny += 1) {
        const rowOffset = ny * gridCols;
        for (let nx = x0; nx <= x1; nx += 1) {
          const neighbor = grid[rowOffset + nx];
          if (neighbor !== -1) {
            const dx = cx - ptsX[neighbor];
            const dy = cy - ptsY[neighbor];
            if (dx * dx + dy * dy < minDistSq) {
              tooClose = true;
              break;
            }
          }
        }
      }

      if (!tooClose) {
        insertPoint(cx, cy);
        accepted = true;
        break;
      }
    }

    if (!accepted) {
      active[activeSlot] = active[active.length - 1];
      active.pop();
    }
  }

  const count = ptsX.length;
  const coords = new Float32Array(count * 2);
  const seeds = new Float32Array(count);
  const half = span * 0.5;
  const invHalf = 1 / half;

  for (let i = 0; i < count; i += 1) {
    coords[i * 2] = (ptsX[i] - half) * invHalf;
    coords[i * 2 + 1] = (ptsY[i] - half) * invHalf;
    seeds[i] = rng();
  }

  return { coords, seeds, count };
}

/**
 * Smooth 1D value noise in [-1, 1] using cubic Hermite interpolation over a
 * periodic lookup table, used to drive weightless idle ring drift.
 */
export function createSmoothNoise1D(seed: number, tableSize = 256): (x: number) => number {
  const rng = createMulberry32(seed);
  const mask = tableSize - 1;
  const table = new Float32Array(tableSize);
  for (let i = 0; i < tableSize; i += 1) {
    table[i] = rng() * 2 - 1;
  }

  return (x: number): number => {
    const xi = Math.floor(x);
    const xf = x - xi;
    const t = xf * xf * (3 - 2 * xf);
    const v0 = table[xi & mask];
    const v1 = table[(xi + 1) & mask];
    return v0 + (v1 - v0) * t;
  };
}
