import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  TASK_METADATA,
  type AlgorithmId,
  type BodyPartState,
  type CreatorAspect,
  type CreatorStudioConfig,
  type Genome,
  type RobotFrame,
  type RobotTaskId,
} from '../types/sim';
import type { TerrainProfile } from '../physics';

export interface PokePulse {
  x: number;
  y: number;
  createdAt: number;
  durationMs: number;
  label?: string;
}

export interface SceneRenderOptions {
  frame: RobotFrame | null;
  ghostFrames?: RobotFrame[];
  terrain?: TerrainProfile | null;
  terrainPoints?: Array<{ x: number; y: number }>;
  trail?: Array<{ x: number; y: number }>;
  pokePulses?: PokePulse[];
  task: RobotTaskId;
  algorithm?: AlgorithmId;
  generation: number;
  bestDistance: number;
  bestFitness: number;
  creatorConfig: CreatorStudioConfig;
  isRecording?: boolean;
  championGenome?: Genome | null;
  cameraXRef?: { current: number };
  milestoneBanner?: string | null;
  compact?: boolean;
}

export interface SimCanvasHandle {
  renderFrame: (options: SceneRenderOptions) => void;
  getCanvas: () => HTMLCanvasElement | null;
}

export interface SimCanvasProps {
  creatorConfig: CreatorStudioConfig;
  isRecording: boolean;
  isPaused: boolean;
  isTrainingLive: boolean;
  burstProgress: { completed: number; total: number } | null;
  milestonePreviewGen: number | null;
  onExitMilestonePreview: () => void;
  onCanvasPoke: (fx: number, fy: number, worldX?: number, worldY?: number) => void;
}

const ALGORITHM_SHORT: Record<AlgorithmId, string> = {
  es: 'OpenAI ES',
  'ga-elitist': 'Elitist GA',
  'hybrid-adaptive': 'Hybrid ES+GA',
};

function drawRoundedRectPath(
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

function torqueColor(ratio: number): string {
  const r = Math.min(1, Math.max(0, ratio));
  if (r < 0.45) {
    return '#22d3ee'; // cool electric cyan
  }
  if (r < 0.78) {
    return '#fbbf24'; // high-torque amber
  }
  return '#fb7185'; // peak-load rose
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

function sampleTerrainHeightAt(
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

function drawGhostRobot(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  worldToScreen: (wx: number, wy: number) => { sx: number; sy: number },
  scale: number,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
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
    ctx.lineWidth = 1.15;
    drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.35);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawChampionRobot(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  worldToScreen: (wx: number, wy: number) => { sx: number; sy: number },
  scale: number,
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
      // Distinct industrial amber cargo crate with hazard stripes (rose alert if dropped)
      const dropped = frame.cargoDropped;
      if (dropped) {
        ctx.shadowColor = 'rgba(244, 63, 94, 0.85)';
        ctx.shadowBlur = 18;
      } else {
        ctx.shadowColor = 'rgba(251, 191, 36, 0.38)';
        ctx.shadowBlur = 10;
      }

      const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
      if (dropped) {
        grad.addColorStop(0, '#fb7185');
        grad.addColorStop(1, '#be123c');
      } else {
        grad.addColorStop(0, '#fcd34d');
        grad.addColorStop(1, '#d97706');
      }
      ctx.fillStyle = grad;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.fill();
      ctx.shadowBlur = 0;

      // Diagonal hazard stripes clipped to crate
      ctx.save();
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.clip();
      ctx.strokeStyle = dropped ? 'rgba(15, 23, 42, 0.45)' : 'rgba(15, 23, 42, 0.32)';
      ctx.lineWidth = Math.max(3, w * 0.14);
      for (let d = -w - h; d < w + h; d += Math.max(9, w * 0.34)) {
        ctx.beginPath();
        ctx.moveTo(d, -h);
        ctx.lineTo(d + h, h);
        ctx.stroke();
      }
      ctx.restore();

      // Steel rim & corner pins
      ctx.strokeStyle = dropped ? '#fecdd3' : '#fef3c7';
      ctx.lineWidth = 1.8;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 5);
      ctx.stroke();

      // Inner emblem dot
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-w * 0.18, -h * 0.12, w * 0.36, h * 0.24);
      ctx.fillStyle = dropped ? '#fb7185' : '#fde68a';
      ctx.fillRect(-w * 0.12, -h * 0.06, w * 0.24, h * 0.12);
    } else if (part.role === 'torso') {
      // Sleek articulated chassis with glowing visor & status LED
      ctx.shadowColor = frame.alive ? 'rgba(34, 211, 238, 0.32)' : 'rgba(244, 63, 94, 0.45)';
      ctx.shadowBlur = 14;
      const torsoGrad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      torsoGrad.addColorStop(0, '#1e293b');
      torsoGrad.addColorStop(0.5, '#0f172a');
      torsoGrad.addColorStop(1, '#0b1220');
      ctx.fillStyle = torsoGrad;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.36);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = frame.alive ? '#38bdf8' : '#fb7185';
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
      ctx.shadowColor = frame.alive ? '#22d3ee' : '#f43f5e';
      ctx.shadowBlur = 8;
      ctx.fillStyle = frame.alive ? '#22d3ee' : '#fb7185';
      drawRoundedRectPath(ctx, visorX, visorY, visorW, visorH, visorH * 0.5);
      ctx.fill();
      ctx.shadowBlur = 0;

      // Rear telemetry LED
      ctx.fillStyle = frame.alive ? '#34d399' : '#f43f5e';
      ctx.beginPath();
      ctx.arc(-w * 0.34, 0, Math.max(2.2, Math.min(w, h) * 0.14), 0, Math.PI * 2);
      ctx.fill();
    } else if (part.role === 'cradle') {
      // Brushed alloy cradle retaining walls
      ctx.fillStyle = '#334155';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.4;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, 3);
      ctx.fill();
      ctx.stroke();
    } else {
      // Articulated limbs (thigh, calf, foot)
      const isBackLeg =
        part.id.startsWith('L-') || part.id.startsWith('FL-') || part.id.startsWith('BL-');
      const limbGrad = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
      if (part.role === 'foot') {
        limbGrad.addColorStop(0, part.groundContact ? '#10b981' : '#334155');
        limbGrad.addColorStop(1, part.groundContact ? '#059669' : '#1e293b');
      } else if (isBackLeg) {
        limbGrad.addColorStop(0, '#1e293b');
        limbGrad.addColorStop(1, '#0f172a');
      } else {
        limbGrad.addColorStop(0, '#334155');
        limbGrad.addColorStop(1, '#1e293b');
      }

      ctx.fillStyle = limbGrad;
      drawRoundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.min(w, h) * 0.45);
      ctx.fill();

      ctx.strokeStyle = part.groundContact
        ? '#34d399'
        : isBackLeg
          ? 'rgba(56, 189, 248, 0.55)'
          : 'rgba(125, 211, 252, 0.9)';
      ctx.lineWidth = part.groundContact ? 1.9 : 1.4;
      ctx.stroke();

      // Subtle pneumatic piston stripe along thigh/calf
      if (part.role === 'thigh' || part.role === 'calf') {
        ctx.strokeStyle = isBackLeg ? 'rgba(56, 189, 248, 0.25)' : 'rgba(52, 211, 153, 0.35)';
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
  for (const joint of frame.joints) {
    const { sx, sy } = worldToScreen(joint.anchorX, joint.anchorY);
    const ratio = Math.min(1, Math.abs(joint.torque) / Math.max(1, joint.maxTorque));
    const color = torqueColor(ratio);
    const radius = Math.max(3.6, Math.min(6.5, scale * 0.045));

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 4 + ratio * 10;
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
    ctx.restore();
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

function drawMiniBrainInset(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const layers = [
    frame.nnInputs.slice(0, 12),
    frame.nnHidden1,
    frame.nnHidden2,
    frame.nnOutputs,
  ].filter((l) => l.length > 0);
  if (layers.length < 2) return;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 10, 22, 0.78)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, x, y, w, h, 10);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('LIVE NN BRAIN', x + 9, y + 6);

  const padX = 14;
  const padTop = 20;
  const padBottom = 8;
  const innerW = w - padX * 2;
  const innerH = h - padTop - padBottom;

  const coords: Array<Array<{ cx: number; cy: number; act: number }>> = layers.map((layer, lIdx) => {
    const cx = x + padX + (innerW * lIdx) / (layers.length - 1);
    const count = layer.length;
    return layer.map((act, i) => {
      const cy =
        count === 1
          ? y + padTop + innerH / 2
          : y + padTop + (innerH * i) / (count - 1);
      return { cx, cy, act };
    });
  });

  // Edges
  for (let l = 0; l < coords.length - 1; l++) {
    const from = coords[l];
    const to = coords[l + 1];
    for (let i = 0; i < from.length; i++) {
      const a = from[i];
      const mag = Math.min(1, Math.abs(a.act));
      if (mag < 0.18) continue;
      for (let j = 0; j < to.length; j++) {
        if ((i + j) % 2 !== 0 && from.length > 8) continue;
        const b = to[j];
        const signal = a.act * b.act;
        ctx.strokeStyle =
          signal >= 0
            ? `rgba(34, 211, 238, ${(0.08 + mag * 0.24).toFixed(2)})`
            : `rgba(251, 113, 133, ${(0.08 + mag * 0.22).toFixed(2)})`;
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(a.cx, a.cy);
        ctx.lineTo(b.cx, b.cy);
        ctx.stroke();
      }
    }
  }

  // Nodes
  for (const layer of coords) {
    for (const node of layer) {
      const clamped = Math.max(-1, Math.min(1, node.act));
      ctx.fillStyle =
        clamped >= 0.08
          ? `rgba(34, 211, 238, ${(0.35 + clamped * 0.65).toFixed(2)})`
          : clamped <= -0.08
            ? `rgba(251, 113, 133, ${(0.35 + Math.abs(clamped) * 0.65).toFixed(2)})`
            : 'rgba(100, 116, 139, 0.55)';
      ctx.beginPath();
      ctx.arc(node.cx, node.cy, 2.5 + Math.abs(clamped) * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawBurnInHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: SceneRenderOptions,
): void {
  const { frame, task, algorithm, generation, bestDistance, bestFitness, creatorConfig, isRecording } =
    options;
  const meta = TASK_METADATA[task];
  const isVertical = width < 480;
  const pad = isVertical ? 12 : 16;

  ctx.save();

  // Top-left identity pill
  const topLeftTitle = `GEN ${generation} · ${meta.name.toUpperCase()}`;
  const topLeftSub = `${algorithm ? ALGORITHM_SHORT[algorithm] : 'NEUROEVOLUTION'}${
    options.milestoneBanner ? ` · ${options.milestoneBanner}` : ''
  }`;
  ctx.font = '700 12px Inter, ui-sans-serif, system-ui, sans-serif';
  const titleW = ctx.measureText(topLeftTitle).width;
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const subW = ctx.measureText(topLeftSub).width;
  const pillW = Math.min(width - pad * 2, Math.max(titleW, subW) + 26);

  ctx.fillStyle = 'rgba(6, 10, 22, 0.78)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.34)';
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, pad, pad, pillW, 42, 11);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 12px Inter, ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(topLeftTitle, pad + 12, pad + 8);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(topLeftSub, pad + 12, pad + 24);

  // Top-right telemetry pill
  const liveDist = frame ? frame.distance : bestDistance;
  const liveFit = frame ? frame.fitness : bestFitness;
  const distText = `${liveDist.toFixed(2)}m`;
  const fitText = `FIT ${liveFit.toFixed(0)}`;
  const statsW = isVertical ? 116 : 148;
  const statsX = width - pad - statsW;
  const statsY = isVertical && pillW > width - statsW - pad * 3 ? pad + 50 : pad;

  ctx.fillStyle = 'rgba(6, 10, 22, 0.78)';
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.34)';
  drawRoundedRectPath(ctx, statsX, statsY, statsW, 42, 11);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#34d399';
  ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(distText, statsX + statsW - 11, statsY + 7);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(fitText, statsX + statsW - 11, statsY + 25);

  if (isRecording) {
    // Subtle pulsing REC badge
    const blink = Math.floor(performance.now() / 500) % 2 === 0;
    ctx.fillStyle = blink ? '#ef4444' : 'rgba(239, 68, 68, 0.4)';
    ctx.beginPath();
    ctx.arc(statsX + 14, statsY + 14, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Watermark bottom-left
  const watermark = (creatorConfig.watermark || '@xayn0').trim();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${watermark} · EvoBot Studio`, pad + 2, height - pad);

  // Mini NN inset bottom-right when enabled
  if (creatorConfig.showBrain && frame && width >= 260 && height >= 260) {
    const insetW = isVertical ? Math.min(156, width - pad * 2) : 176;
    const insetH = isVertical ? 96 : 108;
    drawMiniBrainInset(ctx, frame, width - pad - insetW, height - pad - insetH, insetW, insetH);
  }

  ctx.restore();
}

/**
 * Shared 60fps HiDPI robotics scene renderer used by both the live SimCanvas and CompareView.
 */
export function drawRobotScene(
  canvas: HTMLCanvasElement,
  options: SceneRenderOptions,
): { camX: number; scale: number; originX: number; originY: number } {
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 640));
  const cssH = Math.max(1, Math.round(rect.height || canvas.clientHeight || 360));
  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const isPortrait = cssH > cssW * 1.1;
  const zoomBoost = options.creatorConfig.cameraMode === 'swarm' && (options.ghostFrames?.length ?? 0) > 0 ? 0.84 : 1;
  const baseScale = isPortrait
    ? Math.min(cssW / 2.6, cssH / 3.9)
    : Math.min(cssW / 4.2, cssH / 2.45);
  const scale = Math.max(38, Math.min(185, baseScale * zoomBoost));
  const originX = cssW * (isPortrait ? 0.44 : 0.36);
  const originY = cssH * (isPortrait ? 0.72 : 0.75);

  const targetCamX = (() => {
    const frame = options.frame;
    if (!frame) return 0.5;
    if (options.creatorConfig.cameraMode === 'swarm' && options.ghostFrames && options.ghostFrames.length > 0) {
      let sumX = frame.torsoX * 2;
      let weight = 2;
      for (const gf of options.ghostFrames) {
        if (gf.alive) {
          sumX += gf.torsoX;
          weight += 1;
        }
      }
      return sumX / weight + (isPortrait ? 0.15 : 0.55);
    }
    return frame.torsoX + (isPortrait ? 0.18 : 0.6);
  })();

  let camX = targetCamX;
  if (options.cameraXRef) {
    if (!Number.isFinite(options.cameraXRef.current)) {
      options.cameraXRef.current = targetCamX;
    } else if (Math.abs(targetCamX - options.cameraXRef.current) > 4.5) {
      options.cameraXRef.current = targetCamX;
    } else {
      options.cameraXRef.current += (targetCamX - options.cameraXRef.current) * 0.14;
    }
    camX = options.cameraXRef.current;
  }

  if (!ctx) {
    return { camX, scale, originX, originY };
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  const worldToScreen = (wx: number, wy: number) => ({
    sx: originX + (wx - camX) * scale,
    sy: originY - wy * scale,
  });

  // 1. Deep lab dark navy sky gradient
  const skyGrad = ctx.createLinearGradient(0, 0, 0, cssH);
  skyGrad.addColorStop(0, '#040814');
  skyGrad.addColorStop(0.58, '#091225');
  skyGrad.addColorStop(1, '#0d1930');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  // Subtle ambient lab spotlight behind robot
  const spotX = options.frame ? worldToScreen(options.frame.torsoX, 0.7).sx : cssW * 0.4;
  const spotGrad = ctx.createRadialGradient(spotX, originY * 0.62, 10, spotX, originY * 0.62, Math.max(cssW, cssH) * 0.52);
  spotGrad.addColorStop(0, 'rgba(34, 211, 238, 0.11)');
  spotGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.03)');
  spotGrad.addColorStop(1, 'rgba(4, 8, 20, 0)');
  ctx.fillStyle = spotGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  // 2. Parallax technical blueprint grid
  const minWorldX = camX - originX / scale - 1;
  const maxWorldX = camX + (cssW - originX) / scale + 1;
  const minWorldY = -1.5;
  const maxWorldY = originY / scale + 1;

  // Minor grid (0.5m)
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.045)';
  ctx.lineWidth = 1;
  const startMinorX = Math.floor(minWorldX * 2) / 2;
  ctx.beginPath();
  for (let gx = startMinorX; gx <= maxWorldX; gx += 0.5) {
    const sx = originX + (gx - camX) * scale;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, cssH);
  }
  const startMinorY = Math.floor(minWorldY * 2) / 2;
  for (let gy = startMinorY; gy <= maxWorldY; gy += 0.5) {
    const sy = originY - gy * scale;
    ctx.moveTo(0, sy);
    ctx.lineTo(cssW, sy);
  }
  ctx.stroke();

  // Major grid (1.0m)
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.095)';
  ctx.beginPath();
  const startMajorX = Math.floor(minWorldX);
  for (let gx = startMajorX; gx <= maxWorldX; gx += 1) {
    const sx = originX + (gx - camX) * scale;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, cssH);
  }
  for (let gy = Math.floor(minWorldY); gy <= maxWorldY; gy += 1) {
    const sy = originY - gy * scale;
    ctx.moveTo(0, sy);
    ctx.lineTo(cssW, sy);
  }
  ctx.stroke();

  // 3. Procedural terrain polygon + glowing contour
  const stepM = 0.12;
  const surfacePts: Array<{ sx: number; sy: number; wx: number; wy: number }> = [];
  for (let wx = minWorldX; wx <= maxWorldX + stepM; wx += stepM) {
    const wy = sampleTerrainHeightAt(wx, options.terrain, options.terrainPoints);
    const { sx, sy } = worldToScreen(wx, wy);
    surfacePts.push({ sx, sy, wx, wy });
  }

  if (surfacePts.length > 1) {
    // Subsurface gradient fill
    const groundGrad = ctx.createLinearGradient(0, originY - scale * 0.4, 0, cssH);
    groundGrad.addColorStop(0, '#10203a');
    groundGrad.addColorStop(0.35, '#0a1428');
    groundGrad.addColorStop(1, '#040812');

    ctx.beginPath();
    ctx.moveTo(surfacePts[0].sx, cssH + 20);
    for (const pt of surfacePts) {
      ctx.lineTo(pt.sx, pt.sy);
    }
    ctx.lineTo(surfacePts[surfacePts.length - 1].sx, cssH + 20);
    ctx.closePath();
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Subtle engineering ground ticks beneath surface
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let wx = Math.floor(minWorldX); wx <= maxWorldX; wx += 0.5) {
      const wy = sampleTerrainHeightAt(wx, options.terrain, options.terrainPoints);
      const { sx, sy } = worldToScreen(wx, wy);
      ctx.moveTo(sx, sy + 2);
      ctx.lineTo(sx - 6, sy + 12);
    }
    ctx.stroke();

    // Outer glow contour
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

    // Crisp neon surface edge
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.1;
    ctx.stroke();
    ctx.restore();
  }

  // Distance marker flags every 5m (0m, 5m, 10m, 15m, 20m...)
  const firstFlag = Math.max(0, Math.floor(minWorldX / 5) * 5);
  for (let m = firstFlag; m <= maxWorldX + 1; m += 5) {
    const gy = sampleTerrainHeightAt(m, options.terrain, options.terrainPoints);
    const { sx, sy } = worldToScreen(m, gy);
    if (sx < -6 || sx > cssW + 6) continue;
    const poleH = options.compact ? 26 : 36;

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

  // Best record marker flag if visible
  if (options.bestDistance >= 1.2 && options.bestDistance >= minWorldX && options.bestDistance <= maxWorldX) {
    const gy = sampleTerrainHeightAt(options.bestDistance, options.terrain, options.terrainPoints);
    const { sx, sy } = worldToScreen(options.bestDistance, gy);
    if (sx >= -6 && sx <= cssW + 6) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - 64);
      ctx.stroke();
      ctx.setLineDash([]);

      const label = `BEST ${options.bestDistance.toFixed(1)}m`;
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
  }

  // 4. Trajectory ribbon behind champion torso
  if (options.creatorConfig.showTrajectory && options.trail && options.trail.length > 1) {
    ctx.save();
    for (let i = 1; i < options.trail.length; i++) {
      const p0 = worldToScreen(options.trail[i - 1].x, options.trail[i - 1].y);
      const p1 = worldToScreen(options.trail[i].x, options.trail[i].y);
      const t = i / options.trail.length;
      ctx.strokeStyle = `rgba(34, 211, 238, ${(t * 0.62).toFixed(2)})`;
      ctx.lineWidth = 1 + t * 2.4;
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Ghost Swarm (up to 12 translucent peer walkers)
  if (options.creatorConfig.showGhosts && options.ghostFrames && options.ghostFrames.length > 0) {
    const visibleGhosts = options.ghostFrames.slice(0, 12);
    visibleGhosts.forEach((gf, idx) => {
      const alpha = Math.max(0.14, 0.28 - idx * 0.012);
      drawGhostRobot(ctx, gf, worldToScreen, scale, alpha);
    });
  }

  // 6. Champion Robot
  if (options.frame) {
    drawChampionRobot(ctx, options.frame, worldToScreen, scale);

    // 7. Ground Reaction Forces
    if (options.creatorConfig.showForces && options.frame.groundForces.length > 0) {
      ctx.save();
      for (const gf of options.frame.groundForces) {
        const mag = Math.hypot(gf.fx, gf.fy);
        if (mag < 0.05) continue;
        const { sx, sy } = worldToScreen(gf.x, gf.y);
        const arrowScale = Math.min(58, 12 + Math.log1p(mag) * 14);
        const nx = gf.fx / mag;
        const ny = gf.fy / mag;
        const ex = sx + nx * arrowScale;
        const ey = sy - ny * arrowScale;

        // Contact glow ring
        ctx.fillStyle = 'rgba(52, 211, 153, 0.35)';
        ctx.beginPath();
        ctx.arc(sx, sy, 4, 0, Math.PI * 2);
        ctx.fill();

        // Force arrow shaft
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2.2;
        ctx.shadowColor = '#34d399';
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Arrowhead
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
  }

  // 8. Poke shockwave rings
  if (options.pokePulses && options.pokePulses.length > 0) {
    const now = performance.now();
    ctx.save();
    for (const pulse of options.pokePulses) {
      const progress = (now - pulse.createdAt) / pulse.durationMs;
      if (progress < 0 || progress > 1) continue;
      const { sx, sy } = worldToScreen(pulse.x, pulse.y);
      const radius = 10 + progress * 64;
      const alpha = (1 - progress) * 0.9;

      ctx.strokeStyle = `rgba(251, 113, 133, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 2.5 * (1 - progress) + 0.8;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(34, 211, 238, ${(alpha * 0.7).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sx, sy, radius * 0.65, 0, Math.PI * 2);
      ctx.stroke();

      if (pulse.label && progress < 0.8) {
        ctx.fillStyle = `rgba(254, 205, 211, ${alpha.toFixed(2)})`;
        ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(pulse.label, sx, sy - 12 - progress * 24);
      }
    }
    ctx.restore();
  }

  // 9. Creator Studio Burn-In HUD (active when recording OR in non-studio social aspect framing)
  const shouldBurnHud =
    !options.compact &&
    options.creatorConfig.showHud &&
    (options.isRecording || options.creatorConfig.aspect !== 'studio');
  if (shouldBurnHud) {
    drawBurnInHud(ctx, cssW, cssH, options);
  }

  ctx.restore();
  return { camX, scale, originX, originY };
}

function aspectContainerClasses(aspect: CreatorAspect): string {
  switch (aspect) {
    case 'reels-9-16':
      return 'w-full max-w-[310px] sm:max-w-[330px] aspect-[9/16] mx-auto rounded-2xl ring-1 ring-cyan-400/35 shadow-[0_0_40px_rgba(34,211,238,0.14)]';
    case 'youtube-16-9':
      return 'w-full aspect-video max-h-[460px] mx-auto rounded-2xl ring-1 ring-cyan-400/35 shadow-[0_0_40px_rgba(34,211,238,0.12)]';
    case 'square-1-1':
      return 'w-full max-w-[440px] aspect-square mx-auto rounded-2xl ring-1 ring-cyan-400/35 shadow-[0_0_40px_rgba(34,211,238,0.12)]';
    case 'studio':
    default:
      return 'w-full aspect-[16/9] min-h-[250px] sm:min-h-[340px] max-h-[470px] rounded-xl';
  }
}

export const SimCanvas = forwardRef<SimCanvasHandle, SimCanvasProps>(function SimCanvas(
  {
    creatorConfig,
    isRecording,
    isPaused,
    isTrainingLive,
    burstProgress,
    milestonePreviewGen,
    onExitMilestonePreview,
    onCanvasPoke,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastTransformRef = useRef({ camX: 0, scale: 95, originX: 200, originY: 260 });
  const lastOptionsRef = useRef<SceneRenderOptions | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      renderFrame(options: SceneRenderOptions) {
        lastOptionsRef.current = options;
        const canvas = canvasRef.current;
        if (!canvas) return;
        lastTransformRef.current = drawRobotScene(canvas, options);
      },
      getCanvas() {
        return canvasRef.current;
      },
    }),
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (lastOptionsRef.current && canvasRef.current) {
        lastTransformRef.current = drawRobotScene(canvasRef.current, lastOptionsRef.current);
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const { camX, scale, originX, originY } = lastTransformRef.current;
    const worldX = camX + (clickX - originX) / Math.max(1, scale);
    const worldY = (originY - clickY) / Math.max(1, scale);

    const frame = lastOptionsRef.current?.frame;
    const torsoX = frame?.torsoX ?? 0;
    const dx = torsoX - worldX;
    // Push robot away from click with a playful upward lift
    const dir = dx >= 0 ? 1 : -1;
    const fx = dir * 135;
    const fy = 45;
    onCanvasPoke(fx, fy, worldX, worldY);
  };

  const aspectBadgeLabel: Record<CreatorAspect, string> = {
    studio: 'LIVE ARENA',
    'reels-9-16': '9:16 REELS / SHORTS',
    'youtube-16-9': '16:9 YOUTUBE HD',
    'square-1-1': '1:1 LINKEDIN SQUARE',
  };

  return (
    <div
      className={`relative w-full overflow-hidden rounded-2xl bg-[#040814] border border-slate-800/80 ${
        creatorConfig.aspect !== 'studio' ? 'p-3 sm:p-4 bg-[#03060f]' : ''
      }`}
    >
      <div className={`relative overflow-hidden ${aspectContainerClasses(creatorConfig.aspect)}`}>
        <canvas
          ref={canvasRef}
          data-testid="sim-canvas"
          onPointerDown={handlePointerDown}
          className="block w-full h-full cursor-crosshair touch-none select-none"
          aria-label="EvoBot Studio 2D Articulated Robotics Physics Canvas"
        />

        {/* Subtle interactive UI badges (outside burned-in canvas recording) */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap items-center gap-1.5">
          {creatorConfig.aspect === 'studio' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-950/80 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-cyan-300 border border-cyan-400/25 backdrop-blur-md">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isPaused ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
                }`}
              />
              {isPaused ? 'PAUSED' : aspectBadgeLabel[creatorConfig.aspect]}
            </span>
          )}

          {isTrainingLive && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-emerald-300 border border-emerald-400/35 backdrop-blur-md">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-ping" />
              EVOLVING LIVE
            </span>
          )}

          {isRecording && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-600/85 px-2.5 py-1 text-[10px] font-bold tracking-wider text-white border border-rose-400/50">
              <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
              REC 60FPS
            </span>
          )}
        </div>

        {/* Milestone preview banner */}
        {milestonePreviewGen !== null && (
          <div className="absolute top-2.5 right-2.5 flex items-center gap-2 rounded-full bg-amber-500/20 border border-amber-400/45 px-3 py-1 text-[11px] font-semibold text-amber-200 backdrop-blur-md">
            <span>Inspecting Gen {milestonePreviewGen}</span>
            <button
              type="button"
              onClick={onExitMilestonePreview}
              className="rounded-full bg-amber-400/25 hover:bg-amber-400/40 px-2 py-0.5 text-[10px] font-bold text-amber-100 transition cursor-pointer"
            >
              Live
            </button>
          </div>
        )}

        {/* Turbo Burst animated progress overlay */}
        {burstProgress && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded-xl bg-slate-950/90 border border-cyan-400/40 p-2.5 backdrop-blur-md shadow-lg">
            <div className="flex items-center justify-between text-[11px] font-mono text-cyan-200 mb-1.5">
              <span className="font-semibold">TURBO EVOLUTION BURST</span>
              <span>
                Gen +{burstProgress.completed} / {burstProgress.total}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-emerald-400 transition-all duration-150"
                style={{
                  width: `${Math.min(100, Math.round((burstProgress.completed / Math.max(1, burstProgress.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Click-to-poke hint */}
        {creatorConfig.aspect === 'studio' && !burstProgress && (
          <div className="pointer-events-none absolute bottom-2 right-2.5 hidden sm:block text-[10px] font-mono text-slate-400/75 bg-slate-950/55 px-2 py-0.5 rounded-md border border-slate-800/70">
            Click arena to poke robot
          </div>
        )}
      </div>
    </div>
  );
});
