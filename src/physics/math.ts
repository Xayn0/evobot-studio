/**
 * Small scalar / 2D-vector helpers shared by every physics module.
 *
 * Coordinates are right-handed: `+x` forward, `+y` up, angles counter-clockwise in radians.
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** Clamp that maps NaN to the in-range value closest to zero. */
export function clamp(value: number, lo: number, hi: number): number {
  if (Number.isNaN(value)) return Math.min(hi, Math.max(lo, 0));
  return value < lo ? lo : value > hi ? hi : value;
}

/** Returns `value` if finite, otherwise `fallback`. */
export function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Wrap an angle into `[-π, π]`. */
export function wrapAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  else if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/** Rotate the vector `(lx, ly)` by `angle` radians. */
export function rotate(angle: number, lx: number, ly: number): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: c * lx - s * ly, y: s * lx + c * ly };
}
