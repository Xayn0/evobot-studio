import type { TerrainId } from '../types/sim';

/**
 * Procedural 2D heightfield terrain.
 *
 * Coordinates are right-handed physics coordinates: `+x` is forward (right),
 * `+y` is UP and `y = 0` is the flat base ground. Every profile keeps the
 * spawn area (`x <= 2.5m`) perfectly level so robots always start stably.
 */
export interface TerrainProfile {
  id: TerrainId;
  curriculumLevel: number;
  getHeight(x: number): number;
  getNormal(x: number): { nx: number; ny: number };
  samplePoints(xMin: number, xMax: number, step: number): Array<{ x: number; y: number }>;
}

/** Spawn zone that always stays level on every terrain. */
export const SPAWN_FLAT_END = 2.5;
const HILLS_RAMP_END = 4.5;
const HURDLES_START = 3.0;
const STAIRS_START = 3.0;
const RAMPS_START = 3.0;
const GAPS_START = 3.0;
/** Procedural features are generated up to this distance (well beyond any episode). */
const FEATURE_EXTENT = 400;
/** Width of the smoothed bevel on each stair edge (keeps normals finite). */
const STAIR_BEVEL = 0.06;
const NORMAL_EPS = 0.004;
const MAX_SAMPLE_POINTS = 20000;

/** Small, fast, deterministic PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = (Math.floor(Number.isFinite(seed) ? seed : 0) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

type HeightFn = (x: number) => number;

const flatHeight: HeightFn = () => 0;

/** Smooth seeded multi-octave rolling hills, faded in after the spawn zone. */
function makeHills(rand: () => number): HeightFn {
  // Wavelength / amplitude octaves chosen to keep slopes below ~25°.
  const octaves = [
    { wavelength: lerp(6.5, 8.0, rand()), amp: lerp(0.18, 0.24, rand()) },
    { wavelength: lerp(2.8, 3.4, rand()), amp: lerp(0.06, 0.09, rand()) },
    { wavelength: lerp(1.4, 1.7, rand()), amp: lerp(0.018, 0.028, rand()) },
  ].map((o) => ({ freq: (Math.PI * 2) / o.wavelength, amp: o.amp, phase: rand() * Math.PI * 2 }));
  // Offset so every octave starts at zero height at the ramp start.
  const base = octaves.reduce((sum, o) => sum + o.amp * Math.sin(o.phase), 0);
  return (x) => {
    if (x <= SPAWN_FLAT_END) return 0;
    let h = -base;
    for (const o of octaves) h += o.amp * Math.sin(o.freq * (x - SPAWN_FLAT_END) + o.phase);
    return h * smoothstep(SPAWN_FLAT_END, HILLS_RAMP_END, x);
  };
}

interface Hurdle {
  center: number;
  halfTop: number;
  bevel: number;
  height: number;
}

/** Periodic, smoothly bevelled low hurdles with clear stride gaps between them. */
function makeHurdles(rand: () => number): HeightFn {
  const hurdles: Hurdle[] = [];
  let x = HURDLES_START + 0.7;
  while (x < FEATURE_EXTENT) {
    hurdles.push({
      center: x,
      halfTop: lerp(0.06, 0.1, rand()),
      bevel: lerp(0.1, 0.14, rand()),
      height: lerp(0.07, 0.12, rand()),
    });
    x += lerp(1.7, 2.3, rand());
  }
  const centers = hurdles.map((h) => h.center);
  const bump = (h: Hurdle, px: number): number => {
    const d = Math.abs(px - h.center);
    if (d <= h.halfTop) return h.height;
    if (d >= h.halfTop + h.bevel) return 0;
    const t = (d - h.halfTop) / h.bevel;
    return h.height * 0.5 * (1 + Math.cos(Math.PI * t));
  };
  return (px) => {
    if (px <= HURDLES_START || hurdles.length === 0) return 0;
    const i = upperBound(centers, px);
    let h = 0;
    if (i > 0) h = Math.max(h, bump(hurdles[i - 1], px));
    if (i < hurdles.length) h = Math.max(h, bump(hurdles[i], px));
    return h;
  };
}

interface StairEdge {
  x: number;
  before: number;
  after: number;
}

/** Ascending and descending step platforms with bevelled edges. */
function makeStairs(rand: () => number): HeightFn {
  const edges: StairEdge[] = [];
  let x = STAIRS_START;
  let level = 0;
  while (x < FEATURE_EXTENT) {
    const steps = 3 + Math.floor(rand() * 3);
    const rise = lerp(0.05, 0.085, rand());
    const tread = lerp(0.6, 0.85, rand());
    for (let i = 0; i < steps; i += 1) {
      edges.push({ x, before: level, after: level + rise });
      level += rise;
      x += tread;
    }
    x += lerp(0.6, 1.2, rand()); // landing
    for (let i = 0; i < steps; i += 1) {
      edges.push({ x, before: level, after: level - rise });
      level -= rise;
      x += tread;
    }
    level = 0;
    x += lerp(1.0, 1.8, rand()); // flat recovery gap
  }
  const xs = edges.map((e) => e.x - STAIR_BEVEL / 2);
  return (px) => {
    if (px <= STAIRS_START - STAIR_BEVEL || edges.length === 0) return 0;
    const i = upperBound(xs, px) - 1;
    if (i < 0) return 0;
    const e = edges[i];
    return lerp(e.before, e.after, smoothstep(e.x - STAIR_BEVEL / 2, e.x + STAIR_BEVEL / 2, px));
  };
}

interface SkiRamp {
  start: number;
  crestStart: number;
  crestEnd: number;
  end: number;
  height: number;
}

/** Rolling ski ramps: smooth concave launch inclines with rounded crests and landing slopes. */
function makeRamps(rand: () => number): HeightFn {
  const ramps: SkiRamp[] = [];
  let x = RAMPS_START + 0.35;
  while (x < FEATURE_EXTENT) {
    const upLen = lerp(1.35, 2.0, rand());
    const crestLen = lerp(0.18, 0.34, rand());
    const downLen = lerp(0.85, 1.35, rand());
    const height = lerp(0.16, 0.28, rand());
    const start = x;
    const crestStart = start + upLen;
    const crestEnd = crestStart + crestLen;
    const end = crestEnd + downLen;
    ramps.push({ start, crestStart, crestEnd, end, height });
    x = end + lerp(1.0, 1.65, rand());
  }
  const starts = ramps.map((r) => r.start);
  return (px) => {
    if (px <= RAMPS_START || ramps.length === 0) return 0;
    const i = upperBound(starts, px) - 1;
    if (i < 0) return 0;
    const r = ramps[i];
    if (px >= r.end) return 0;
    if (px <= r.crestStart) {
      // Gently accelerating ski-jump launch curve
      const t = (px - r.start) / (r.crestStart - r.start);
      const ease = 0.35 * (t * t) + 0.65 * (t * t * (3 - 2 * t));
      return r.height * ease;
    }
    if (px <= r.crestEnd) return r.height;
    return r.height * (1 - smoothstep(r.crestEnd, r.end, px));
  };
}

/** Stepped platform ledges separated by narrow bevelled drops. */
function makeGaps(rand: () => number): HeightFn {
  const edges: StairEdge[] = [];
  let x = GAPS_START;
  let platformLevel = 0;
  while (x < FEATURE_EXTENT) {
    const dropDepth = -lerp(0.11, 0.19, rand());
    const gapWidth = lerp(0.26, 0.42, rand());
    const nextLevel = lerp(0, 0.14, rand());
    const ledgeLen = lerp(1.15, 1.85, rand());

    // Drop into narrow gap
    edges.push({ x, before: platformLevel, after: dropDepth });
    x += gapWidth;
    // Climb onto next stepped platform ledge
    edges.push({ x, before: dropDepth, after: nextLevel });
    platformLevel = nextLevel;
    x += ledgeLen;
  }
  const xs = edges.map((e) => e.x - STAIR_BEVEL / 2);
  return (px) => {
    if (px <= GAPS_START - STAIR_BEVEL || edges.length === 0) return 0;
    const i = upperBound(xs, px) - 1;
    if (i < 0) return 0;
    const e = edges[i];
    return lerp(e.before, e.after, smoothstep(e.x - STAIR_BEVEL / 2, e.x + STAIR_BEVEL / 2, px));
  };
}

/** Index of the first element strictly greater than `value` (sorted ascending input). */
function upperBound(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Build a deterministic terrain profile.
 *
 * @param id Terrain type.
 * @param seed Seed for procedural features (identical seeds → identical terrain).
 * @param curriculumLevel 0 = flat, 1 = full difficulty (only used by `'curriculum'`).
 */
export function createTerrain(id: TerrainId, seed: number, curriculumLevel = 0): TerrainProfile {
  const level = Number.isFinite(curriculumLevel) ? Math.min(1, Math.max(0, curriculumLevel)) : 0;
  const rand = mulberry32(seed);
  let height: HeightFn;
  switch (id) {
    case 'hills':
      height = makeHills(rand);
      break;
    case 'hurdles':
      height = makeHurdles(rand);
      break;
    case 'stairs':
      height = makeStairs(rand);
      break;
    case 'ramps':
      height = makeRamps(rand);
      break;
    case 'gaps':
      height = makeGaps(rand);
      break;
    case 'curriculum': {
      const hills = makeHills(rand);
      const hurdles = makeHurdles(rand);
      height = level <= 0 ? flatHeight : (x) => level * (hills(x) + hurdles(x));
      break;
    }
    case 'flat':
    default:
      height = flatHeight;
      break;
  }

  const getHeight = (x: number): number => {
    if (!Number.isFinite(x)) return 0;
    const h = height(x);
    return Number.isFinite(h) ? h : 0;
  };

  const getNormal = (x: number): { nx: number; ny: number } => {
    const slope = (getHeight(x + NORMAL_EPS) - getHeight(x - NORMAL_EPS)) / (2 * NORMAL_EPS);
    const len = Math.sqrt(1 + slope * slope);
    if (!Number.isFinite(len) || len === 0) return { nx: 0, ny: 1 };
    return { nx: -slope / len, ny: 1 / len };
  };

  const samplePoints = (xMin: number, xMax: number, step: number): Array<{ x: number; y: number }> => {
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax < xMin) return [];
    const safeStep = Number.isFinite(step) && step > 0 ? Math.max(step, (xMax - xMin) / MAX_SAMPLE_POINTS) : 0.1;
    const points: Array<{ x: number; y: number }> = [];
    for (let x = xMin; x < xMax; x += safeStep) points.push({ x, y: getHeight(x) });
    points.push({ x: xMax, y: getHeight(xMax) });
    return points;
  };

  return { id, curriculumLevel: level, getHeight, getNormal, samplePoints };
}
