import type { TerrainProfile } from '../physics';
import { drawRoundedRectPath, sampleTerrainHeightAt, type SceneCache } from './canvas';
import type { WorldToScreen } from './types';

/** World-space background painters: terrain surface, distance flags, best-distance marker, trail. */

export interface GroundView {
  worldToScreen: WorldToScreen;
  cssW: number;
  cssH: number;
  scale: number;
  originY: number;
  /** Visible world x range (with a 1 m margin on both sides). */
  minWorldX: number;
  maxWorldX: number;
  terrain?: TerrainProfile | null;
  terrainPoints?: Array<{ x: number; y: number }>;
}

const heightAt = (view: GroundView, x: number): number => sampleTerrainHeightAt(x, view.terrain, view.terrainPoints);

/** Filled terrain polygon with hatch ticks, a soft glow and a crisp surface line. */
export function drawTerrain(ctx: CanvasRenderingContext2D, view: GroundView, cache: SceneCache): void {
  const { worldToScreen, minWorldX, maxWorldX, cssH, originY, scale } = view;
  const stepM = 0.1;
  const surfacePts: Array<{ sx: number; sy: number; wx: number; wy: number }> = [];
  for (let wx = minWorldX; wx <= maxWorldX + stepM; wx += stepM) {
    const wy = heightAt(view, wx);
    const { sx, sy } = worldToScreen(wx, wy);
    surfacePts.push({ sx, sy, wx, wy });
  }
  if (surfacePts.length <= 1) return;

  const gKey = `${Math.round(originY)}|${Math.round(scale)}|${cssH}`;
  if (cache.groundKey !== gKey || !cache.groundGrad) {
    const groundGrad = ctx.createLinearGradient(0, originY - scale * 0.4, 0, cssH);
    groundGrad.addColorStop(0, '#10203a');
    groundGrad.addColorStop(0.35, '#0a1428');
    groundGrad.addColorStop(1, '#040812');
    cache.groundKey = gKey;
    cache.groundGrad = groundGrad;
  }

  ctx.beginPath();
  ctx.moveTo(surfacePts[0].sx, cssH + 24);
  for (const pt of surfacePts) {
    ctx.lineTo(pt.sx, pt.sy);
  }
  ctx.lineTo(surfacePts[surfacePts.length - 1].sx, cssH + 24);
  ctx.closePath();
  ctx.fillStyle = cache.groundGrad;
  ctx.fill();

  // Hatch ticks beneath the surface
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let wx = Math.floor(minWorldX); wx <= maxWorldX; wx += 0.5) {
    const wy = heightAt(view, wx);
    const { sx, sy } = worldToScreen(wx, wy);
    ctx.moveTo(sx, sy + 2);
    ctx.lineTo(sx - 6, sy + 12);
  }
  ctx.stroke();

  // Outer glow contour + crisp surface edge
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(surfacePts[0].sx, surfacePts[0].sy);
  for (let i = 1; i < surfacePts.length; i++) {
    ctx.lineTo(surfacePts[i].sx, surfacePts[i].sy);
  }
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.28)';
  ctx.lineWidth = 6.5;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.1;
  ctx.stroke();
  ctx.restore();
}

/** Distance marker flags every 5 m. */
export function drawDistanceFlags(ctx: CanvasRenderingContext2D, view: GroundView, compact: boolean): void {
  const { worldToScreen, minWorldX, maxWorldX, cssW } = view;
  const firstFlag = Math.max(0, Math.floor(minWorldX / 5) * 5);
  for (let m = firstFlag; m <= maxWorldX + 1; m += 5) {
    const gy = heightAt(view, m);
    const { sx, sy } = worldToScreen(m, gy);
    if (sx < -6 || sx > cssW + 6) continue;
    const poleH = compact ? 26 : 36;

    ctx.save();
    ctx.strokeStyle = m === 0 ? 'rgba(52, 211, 153, 0.75)' : 'rgba(56, 189, 248, 0.65)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx, sy - poleH);
    ctx.stroke();

    const flagText = `${m}m`;
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const fw = Math.max(26, ctx.measureText(flagText).width + 10);
    const boxX = Math.max(6, Math.min(cssW - fw - 6, sx));
    ctx.fillStyle = m === 0 ? 'rgba(16, 185, 129, 0.24)' : 'rgba(14, 165, 233, 0.22)';
    ctx.strokeStyle = m === 0 ? '#34d399' : '#38bdf8';
    ctx.lineWidth = 1;
    drawRoundedRectPath(ctx, boxX, sy - poleH, fw, 16, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = m === 0 ? '#a7f3d0' : '#bae6fd';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(flagText, boxX + fw / 2, sy - poleH + 8.5);
    ctx.restore();
  }
}

/** Dashed "BEST x.xm" marker at the best distance reached so far, if it is on screen. */
export function drawBestMarker(ctx: CanvasRenderingContext2D, view: GroundView, bestDistance: number): void {
  const { worldToScreen, minWorldX, maxWorldX, cssW } = view;
  if (bestDistance < 1.2 || bestDistance < minWorldX || bestDistance > maxWorldX) return;
  const gy = heightAt(view, bestDistance);
  const { sx, sy } = worldToScreen(bestDistance, gy);
  if (sx < -6 || sx > cssW + 6) return;

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(sx, sy - 64);
  ctx.stroke();
  ctx.setLineDash([]);

  const label = `BEST ${bestDistance.toFixed(1)}m`;
  ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  const lw = ctx.measureText(label).width + 10;
  const clampedBoxX = Math.max(8, Math.min(cssW - lw - 8, sx - lw / 2));
  ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, clampedBoxX, sy - 80, lw, 16, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fde68a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, clampedBoxX + lw / 2, sy - 72);
  ctx.restore();
}

/** Fading trajectory ribbon behind the champion's torso. */
export function drawTrail(
  ctx: CanvasRenderingContext2D,
  trail: Array<{ x: number; y: number }>,
  worldToScreen: WorldToScreen,
): void {
  ctx.save();
  for (let i = 1; i < trail.length; i++) {
    const p0 = worldToScreen(trail[i - 1].x, trail[i - 1].y);
    const p1 = worldToScreen(trail[i].x, trail[i].y);
    const t = i / trail.length;
    ctx.strokeStyle = `rgba(34, 211, 238, ${(t * 0.62).toFixed(2)})`;
    ctx.lineWidth = 1 + t * 2.4;
    ctx.beginPath();
    ctx.moveTo(p0.sx, p0.sy);
    ctx.lineTo(p1.sx, p1.sy);
    ctx.stroke();
  }
  ctx.restore();
}
