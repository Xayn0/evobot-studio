/**
 * Deterministic seeded pseudo-random number generator.
 *
 * mulberry32 core + Box-Muller Gaussian transform. Every stochastic decision in
 * `src/ml/` flows through this module so identical seeds reproduce identical training runs.
 */
export interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
  /** Standard normal sample (mean 0, variance 1). */
  gaussian(): number;
  /** Uniform integer in [min, maxInclusive]. */
  int(min: number, maxInclusive: number): number;
  /** Independent child stream derived from this generator's seed and `salt`; does not consume parent state. */
  fork(salt: number): Rng;
}

/** Avalanche mixer so nearby seeds / salts produce unrelated streams. */
function mixSeed(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function toSeed32(seed: number): number {
  return Number.isFinite(seed) ? Math.floor(seed) >>> 0 : 0;
}

export function createRng(seed: number): Rng {
  const baseSeed = toSeed32(seed);
  let state = baseSeed;
  let spare: number | null = null;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const gaussian = (): number => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    const u1 = Math.max(next(), 1e-12);
    const u2 = next();
    const radius = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    spare = radius * Math.sin(theta);
    return radius * Math.cos(theta);
  };

  const int = (min: number, maxInclusive: number): number => {
    const lo = Math.ceil(Math.min(min, maxInclusive));
    const hi = Math.floor(Math.max(min, maxInclusive));
    return lo + Math.floor(next() * (hi - lo + 1));
  };

  const fork = (salt: number): Rng => createRng(mixSeed(baseSeed, toSeed32(salt)));

  return { next, gaussian, int, fork };
}
