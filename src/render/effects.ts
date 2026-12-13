import type { GroundForce, RobotFrame } from '../types/sim';
import { drawRoundedRectPath } from './canvas';
import type { PokePulse, PokeSpark, SlingshotState, WorldToScreen } from './types';

/** Interaction effects: poke shockwaves and sparks, slingshot aim arrow, ground reaction forces. */

const SPARK_COLORS = ['#fb7185', '#22d3ee', '#fbbf24', '#f472b6', '#67e8f9', '#fde68a'];

/**
 * Creates 18 energetic glowing impact sparks biased along the poke impulse direction.
 */
export function createPokeSparks(fx: number, fy: number, count = 18): PokeSpark[] {
  const baseAngle = Math.atan2(-fy, fx); // screen-space Y is inverted
  const mag = Math.min(260, Math.max(60, Math.hypot(fx, fy)));
  const speedScale = 0.7 + (mag / 220) * 0.9;
  const sparks: PokeSpark[] = [];
  for (let i = 0; i < count; i++) {
    // Deterministic-feeling spread mixed with jitter for vibrant burst
    const spread = ((i / count) - 0.5) * Math.PI * 1.65 + (Math.random() - 0.5) * 0.35;
    const angle = i < count * 0.65 ? baseAngle + spread * 0.65 : (i / count) * Math.PI * 2;
    const speed = (65 + Math.random() * 145) * speedScale;
    sparks.push({
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 25,
      size: 1.8 + Math.random() * 2.4,
      color: SPARK_COLORS[i % SPARK_COLORS.length],
    });
  }
  return sparks;
}

export function drawSlingshotOverlay(
  ctx: CanvasRenderingContext2D,
  slingshot: SlingshotState,
  frame: RobotFrame | null,
  worldToScreen: WorldToScreen,
): void {
  if (!slingshot.active) return;

  const anchor = frame
    ? worldToScreen(frame.torsoX, frame.torsoY)
    : { sx: slingshot.startX, sy: slingshot.startY };

  const dx = slingshot.currX - slingshot.startX;
  const dy = slingshot.currY - slingshot.startY;
  const dragLen = Math.hypot(dx, dy);
  if (dragLen < 10) return;

  const power = Math.min(1, slingshot.newtons / 220);
  const color = power < 0.36 ? '#22d3ee' : power < 0.7 ? '#fbbf24' : '#fb7185';
  const arrowLen = Math.min(145, Math.max(28, dragLen * 0.85));
  const ux = dx / dragLen;
  const uy = dy / dragLen;
  const endX = anchor.sx + ux * arrowLen;
  const endY = anchor.sy + uy * arrowLen;

  ctx.save();

  // Concentric glowing power ring around torso
  const ringR = 22 + power * 24;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.28 + power * 0.35;
  ctx.lineWidth = 2 + power * 2.5;
  ctx.beginPath();
  ctx.arc(anchor.sx, anchor.sy, ringR, 0, Math.PI * 2);
  ctx.stroke();

  // Arc gauge showing power percentage around ring
  ctx.globalAlpha = 0.92;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(anchor.sx, anchor.sy, ringR + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * power);
  ctx.stroke();

  // Dashed guide line from drag anchor
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(slingshot.startX, slingshot.startY);
  ctx.lineTo(slingshot.currX, slingshot.currY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Glowing force vector shaft from robot torso
  ctx.strokeStyle = color;
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.moveTo(anchor.sx, anchor.sy);
  ctx.lineTo(endX, endY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Crisp arrowhead
  const headAngle = Math.atan2(uy, ux);
  const headLen = 13 + power * 4;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(endX, endY);
  ctx.lineTo(endX - headLen * Math.cos(headAngle - 0.45), endY - headLen * Math.sin(headAngle - 0.45));
  ctx.lineTo(endX - headLen * Math.cos(headAngle + 0.45), endY - headLen * Math.sin(headAngle + 0.45));
  ctx.closePath();
  ctx.fill();

  // Live Newton readout pill
  const label = `${slingshot.newtons} N`;
  ctx.font = '800 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  const tw = ctx.measureText(label).width + 16;
  const tagX = endX + ux * 16;
  const tagY = endY + uy * 16;
  ctx.fillStyle = 'rgba(6, 10, 22, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  drawRoundedRectPath(ctx, tagX - tw / 2, tagY - 11, tw, 22, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, tagX, tagY);

  ctx.restore();
}

/** Ground reaction force arrows at every loaded foot contact (log-scaled length). */
export function drawGroundForces(
  ctx: CanvasRenderingContext2D,
  groundForces: GroundForce[],
  worldToScreen: WorldToScreen,
): void {
  ctx.save();
  for (const gf of groundForces) {
    const mag = Math.hypot(gf.fx, gf.fy);
    if (mag < 0.05) continue;
    const { sx, sy } = worldToScreen(gf.x, gf.y);
    const arrowScale = Math.min(58, 12 + Math.log1p(mag) * 14);
    const nx = gf.fx / mag;
    const ny = gf.fy / mag;
    const ex = sx + nx * arrowScale;
    const ey = sy - ny * arrowScale;

    ctx.fillStyle = 'rgba(52, 211, 153, 0.35)';
    ctx.beginPath();
    ctx.arc(sx, sy, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    const headAngle = Math.atan2(ey - sy, ex - sx);
    const headLen = 7;
    ctx.fillStyle = '#6ee7b7';
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - headLen * Math.cos(headAngle - 0.5), ey - headLen * Math.sin(headAngle - 0.5));
    ctx.lineTo(ex - headLen * Math.cos(headAngle + 0.5), ey - headLen * Math.sin(headAngle + 0.5));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Poke feedback: impact flash, two expanding shockwave rings, ballistic sparks and a force tag. */
export function drawPokePulses(ctx: CanvasRenderingContext2D, pokePulses: PokePulse[], worldToScreen: WorldToScreen): void {
  const now = performance.now();
  ctx.save();
  for (const pulse of pokePulses) {
    const progress = (now - pulse.createdAt) / pulse.durationMs;
    if (progress < 0 || progress > 1) continue;
    const elapsedSec = (now - pulse.createdAt) / 1000;
    const { sx, sy } = worldToScreen(pulse.x, pulse.y);
    const easeOut = 1 - Math.pow(1 - progress, 3);
    const radius = 10 + easeOut * 78;
    const alpha = (1 - progress) * 0.95;

    // Brief impact flash core
    if (progress < 0.2) {
      const flashAlpha = (1 - progress / 0.2) * 0.65;
      ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 14 * (1 - progress * 2), 0, Math.PI * 2);
      ctx.fill();
    }

    // Outer shockwave ring
    ctx.strokeStyle = `rgba(251, 113, 133, ${alpha.toFixed(2)})`;
    ctx.lineWidth = 3.2 * (1 - progress) + 0.8;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Inner shockwave ring
    ctx.strokeStyle = `rgba(34, 211, 238, ${(alpha * 0.85).toFixed(2)})`;
    ctx.lineWidth = 2.0 * (1 - progress) + 0.6;
    ctx.beginPath();
    ctx.arc(sx, sy, radius * 0.62, 0, Math.PI * 2);
    ctx.stroke();

    // Sparks on a ballistic arc with short velocity streaks
    if (pulse.sparks && pulse.sparks.length > 0) {
      const sparkAlpha = Math.max(0, 1 - progress * 1.15);
      for (const sp of pulse.sparks) {
        const px = sx + sp.vx * elapsedSec;
        const py = sy + sp.vy * elapsedSec + 220 * elapsedSec * elapsedSec;
        const tailX = px - sp.vx * 0.025;
        const tailY = py - (sp.vy + 440 * elapsedSec) * 0.025;
        ctx.globalAlpha = sparkAlpha;
        ctx.strokeStyle = sp.color;
        ctx.lineWidth = Math.max(1.2, sp.size * (1 - progress * 0.5));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, sp.size * 0.45 * (1 - progress * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Floating impulse tag
    if (pulse.label && progress < 0.88) {
      const tagAlpha = Math.min(1, (1 - progress / 0.88) * 1.35);
      const tagY = sy - 18 - easeOut * 34;
      ctx.font = '800 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(pulse.label).width + 14;
      ctx.globalAlpha = tagAlpha;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 1.2;
      drawRoundedRectPath(ctx, sx - tw / 2, tagY - 11, tw, 20, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffe4e6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pulse.label, sx, tagY - 0.5);
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}
