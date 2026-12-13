import type { TerrainProfile } from '../physics';

/** Low-level canvas helpers shared by all painters. */

export interface SceneCache {
  skyH: number;
  skyGrad: CanvasGradient | null;
  groundKey: string;
  groundGrad: CanvasGradient | null;
  gridTilePx: number;
  gridPattern: CanvasPattern | null;
}

const sceneCacheMap = new WeakMap<HTMLCanvasElement, SceneCache>();

export function getSceneCache(canvas: HTMLCanvasElement): SceneCache {
  let cache = sceneCacheMap.get(canvas);
  if (!cache) {
    cache = {
      skyH: 0,
      skyGrad: null,
      groundKey: '',
      groundGrad: null,
      gridTilePx: 0,
      gridPattern: null,
    };
    sceneCacheMap.set(canvas, cache);
  }
  return cache;
}

export function getOrCreateGridPattern(
  ctx: CanvasRenderingContext2D,
  cache: SceneCache,
  scale: number,
): { pattern: CanvasPattern | null; tilePx: number } {
  const tilePx = Math.max(24, Math.round(scale));
  if (cache.gridTilePx === tilePx && cache.gridPattern) {
    return { pattern: cache.gridPattern, tilePx };
  }
  if (typeof document === 'undefined') {
    return { pattern: null, tilePx };
  }
  try {
    const tile = document.createElement('canvas');
    tile.width = tilePx;
    tile.height = tilePx;
    const tctx = tile.getContext('2d');
    if (!tctx) return { pattern: null, tilePx };

    const half = Math.round(tilePx / 2) + 0.5;
    // Minor 0.5m lines
    tctx.strokeStyle = 'rgba(56, 189, 248, 0.045)';
    tctx.lineWidth = 1;
    tctx.beginPath();
    tctx.moveTo(half, 0);
    tctx.lineTo(half, tilePx);
    tctx.moveTo(0, half);
    tctx.lineTo(tilePx, half);
    tctx.stroke();

    // Major 1.0m lines at edge (0.5px crisp)
    tctx.strokeStyle = 'rgba(56, 189, 248, 0.095)';
    tctx.beginPath();
    tctx.moveTo(0.5, 0);
    tctx.lineTo(0.5, tilePx);
    tctx.moveTo(0, 0.5);
    tctx.lineTo(tilePx, 0.5);
    tctx.stroke();

    const pattern = ctx.createPattern(tile, 'repeat');
    cache.gridTilePx = tilePx;
    cache.gridPattern = pattern;
    return { pattern, tilePx };
  } catch {
    return { pattern: null, tilePx };
  }
}

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** Terrain height at `x`, from the live profile or by interpolating pre-sampled points. */
export function sampleTerrainHeightAt(
  x: number,
  terrain: TerrainProfile | null | undefined,
  terrainPoints: Array<{ x: number; y: number }> | undefined,
): number {
  if (terrain) return terrain.getHeight(x);
  if (!terrainPoints || terrainPoints.length === 0) return 0;
  if (x <= terrainPoints[0].x) return terrainPoints[0].y;
  const last = terrainPoints[terrainPoints.length - 1];
  if (x >= last.x) return last.y;
  let lo = 0;
  let hi = terrainPoints.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (terrainPoints[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const p0 = terrainPoints[lo];
  const p1 = terrainPoints[hi];
  const span = p1.x - p0.x;
  if (span <= 1e-6) return p0.y;
  const t = (x - p0.x) / span;
  return p0.y + (p1.y - p0.y) * t;
}
