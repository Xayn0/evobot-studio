import type { BodyPartState, RobotFrame } from '../types/sim';
import { drawRoundedRectPath } from './canvas';
import type { RobotColorTheme, WorldToScreen } from './types';

/** Painters for the articulated robots: the champion in full detail, ghosts as translucent outlines. */

export const DEFAULT_ROBOT_THEME: RobotColorTheme = {
  stroke: '#38bdf8',
  visor: '#22d3ee',
  led: '#34d399',
  limbStroke: 'rgba(125, 211, 252, 0.9)',
  limbBackStroke: 'rgba(56, 189, 248, 0.55)',
  piston: 'rgba(52, 211, 153, 0.35)',
  glow: 'rgba(34, 211, 238, 0.3)',
};

function torqueColor(ratio: number): string {
  const r = Math.min(1, Math.max(0, ratio));
  if (r < 0.45) return '#22d3ee';
  if (r < 0.78) return '#fbbf24';
  return '#fb7185';
}

function bodyDrawOrder(part: BodyPartState): number {
  if (part.role === 'cargo') return 50;
  if (part.role === 'cradle') return 40;
  if (part.role === 'torso') return 30;
  const isBackLeg = part.id.startsWith('L-') || part.id.startsWith('FL-') || part.id.startsWith('BL-');
  if (part.role === 'foot') return isBackLeg ? 12 : 36;
  if (part.role === 'calf') return isBackLeg ? 11 : 35;
  return isBackLeg ? 10 : 34;
}

export function drawGhostRobot(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  worldToScreen: WorldToScreen,
  scale: number,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1.15;
  for (const part of frame.bodies) {
    const { sx, sy } = worldToScreen(part.x, part.y);
    const w = Math.max(2, part.halfW * 2 * scale);
    const h = Math.max(2, part.halfH * 2 * scale);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-part.angle);
    if (part.role === 'cargo') {
      ctx.fillStyle = 'rgba(251, 191, 36, 0.35)';
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.7)';
    } else if (part.role === 'torso') {
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
    } else {
      ctx.fillStyle = 'rgba(129, 140, 248, 0.22)';
      ctx.strokeStyle = 'rgba(129, 140, 248, 0.55)';
    }
    drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.35);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

export function drawChampionRobot(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  worldToScreen: WorldToScreen,
  scale: number,
  theme: RobotColorTheme = DEFAULT_ROBOT_THEME,
): void {
  const ordered = [...frame.bodies].sort((a, b) => bodyDrawOrder(a) - bodyDrawOrder(b));

  for (const part of ordered) {
    const { sx, sy } = worldToScreen(part.x, part.y);
    const w = Math.max(3, part.halfW * 2 * scale);
    const h = Math.max(3, part.halfH * 2 * scale);

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-part.angle);

    if (part.role === 'cargo') {
      const dropped = frame.cargoDropped;
      ctx.fillStyle = dropped ? '#e11d48' : '#f59e0b';
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.fill();

      // Diagonal hazard stripes clipped to crate
      ctx.save();
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.clip();
      ctx.strokeStyle = dropped ? 'rgba(15, 23, 42, 0.45)' : 'rgba(15, 23, 42, 0.3)';
      ctx.lineWidth = Math.max(3, w * 0.14);
      for (let d = -w - h; d < w + h; d += Math.max(9, w * 0.34)) {
        ctx.beginPath();
        ctx.moveTo(d, -h);
        ctx.lineTo(d + h, h);
        ctx.stroke();
      }
      ctx.restore();

      ctx.strokeStyle = dropped ? '#fecdd3' : '#fef3c7';
      ctx.lineWidth = 1.8;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-w * 0.18, -h * 0.12, w * 0.36, h * 0.24);
      ctx.fillStyle = dropped ? '#fb7185' : '#fde68a';
      ctx.fillRect(-w * 0.12, -h * 0.06, w * 0.24, h * 0.12);
    } else if (part.role === 'torso') {
      // Sleek articulated chassis with glowing visor & status LED
      ctx.fillStyle = '#111b2e';
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.36);
      ctx.fill();

      // Outer subtle glow stroke instead of heavy per-frame shadowBlur
      ctx.strokeStyle = frame.alive ? theme.glow : 'rgba(244, 63, 94, 0.38)';
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.strokeStyle = frame.alive ? theme.stroke : '#fb7185';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Top metallic sheen stripe
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      drawRoundedRectPath(ctx, -w * 0.4, -h * 0.34, w * 0.8, Math.max(2, h * 0.18), 3);
      ctx.fill();

      // Forward-pointing optical sensor visor (+x is right)
      const visorW = Math.max(7, w * 0.24);
      const visorH = Math.max(4, h * 0.38);
      const visorX = w * 0.5 - visorW - Math.max(3, w * 0.06);
      const visorY = -visorH * 0.5;
      ctx.fillStyle = frame.alive ? theme.visor : '#fb7185';
      drawRoundedRectPath(ctx, visorX, visorY, visorW, visorH, visorH * 0.5);
      ctx.fill();

      // Rear telemetry LED
      ctx.fillStyle = frame.alive ? theme.led : '#f43f5e';
      ctx.beginPath();
      ctx.arc(-w * 0.34, 0, Math.max(2.2, Math.min(w, h) * 0.14), 0, Math.PI * 2);
      ctx.fill();
    } else if (part.role === 'cradle') {
      ctx.fillStyle = '#334155';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.4;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 3);
      ctx.fill();
      ctx.stroke();
    } else {
      // Articulated limbs (thigh, calf, foot) — solid crisp fills for max 120fps throughput
      const isBackLeg =
        part.id.startsWith('L-') || part.id.startsWith('FL-') || part.id.startsWith('BL-');
      if (part.role === 'foot') {
        ctx.fillStyle = part.groundContact ? '#059669' : '#263449';
      } else if (isBackLeg) {
        ctx.fillStyle = '#142033';
      } else {
        ctx.fillStyle = '#24344c';
      }

      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.45);
      ctx.fill();

      ctx.strokeStyle = part.groundContact
        ? '#34d399'
        : isBackLeg
          ? theme.limbBackStroke
          : theme.limbStroke;
      ctx.lineWidth = part.groundContact ? 1.9 : 1.5;
      ctx.stroke();

      if (part.role === 'thigh' || part.role === 'calf') {
        ctx.strokeStyle = isBackLeg ? theme.limbBackStroke : theme.piston;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(0, -h * 0.3);
        ctx.lineTo(0, h * 0.3);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // Revolute motor joints colored live by torque utilization
  const radius = Math.max(3.6, Math.min(6.5, scale * 0.045));
  for (const joint of frame.joints) {
    const { sx, sy } = worldToScreen(joint.anchorX, joint.anchorY);
    const ratio = Math.min(1, Math.abs(joint.torque) / Math.max(1, joint.maxTorque));
    const color = torqueColor(ratio);

    // Lightweight translucent halo instead of shadowBlur per joint
    if (ratio > 0.3) {
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.16 + ratio * 0.18;
      ctx.beginPath();
      ctx.arc(sx, sy, radius + 3.2 + ratio * 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = '#090f1d';
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8 + ratio * 1.4;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(sx, sy, radius * (0.32 + ratio * 0.28), 0, Math.PI * 2);
    ctx.fill();
  }

  // Cargo dropped floating tag
  if (frame.cargoDropped) {
    const cargoBody = frame.bodies.find((b) => b.role === 'cargo');
    if (cargoBody) {
      const { sx, sy } = worldToScreen(cargoBody.x, cargoBody.y + cargoBody.halfH + 0.16);
      ctx.save();
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const label = 'CARGO LOST';
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(159, 18, 57, 0.88)';
      drawRoundedRectPath(ctx, sx - tw / 2, sy - 11, tw, 18, 5);
      ctx.fill();
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ffe4e6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy - 2);
      ctx.restore();
    }
  }
}
