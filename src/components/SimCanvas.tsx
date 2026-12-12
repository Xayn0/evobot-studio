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

export interface PokeSpark {
  vx: number;
  vy: number;
  size: number;
  color: string;
}

export interface PokePulse {
  x: number;
  y: number;
  createdAt: number;
  durationMs: number;
  label?: string;
  fx?: number;
  fy?: number;
  sparks?: PokeSpark[];
}

export interface SlingshotState {
  active: boolean;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  fx: number;
  fy: number;
  newtons: number;
}

export interface StoryBannerOverlay {
  stageIndex: number;
  stageCount: number;
  generation: number;
  title: string;
  subtitle: string;
  stageProgress: number;
  overallProgress: number;
}

export interface RobotColorTheme {
  stroke: string;
  visor: string;
  led: string;
  limbStroke: string;
  limbBackStroke: string;
  piston: string;
  glow: string;
}

export interface RaceRenderEntry {
  id: AlgorithmId;
  label: string;
  shortLabel: string;
  color: string;
  theme: RobotColorTheme;
  frame: RobotFrame;
  distance: number;
  rank: number;
}

export interface SceneRenderOptions {
  frame: RobotFrame | null;
  ghostFrames?: RobotFrame[];
  raceEntries?: RaceRenderEntry[];
  terrain?: TerrainProfile | null;
  terrainPoints?: Array<{ x: number; y: number }>;
  trail?: Array<{ x: number; y: number }>;
  pokePulses?: PokePulse[];
  slingshot?: SlingshotState | null;
  cameraShake?: { x: number; y: number } | null;
  storyBanner?: StoryBannerOverlay | null;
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
  isStoryMode?: boolean;
  onExitMilestonePreview: () => void;
  onExitStoryMode?: () => void;
  onCanvasPoke: (fx: number, fy: number, worldX?: number, worldY?: number) => void;
}

const ALGORITHM_SHORT: Record<AlgorithmId, string> = {
  es: 'OpenAI ES',
  'ga-elitist': 'Elitist GA',
  'hybrid-adaptive': 'Hybrid ES+GA',
};

const DEFAULT_ROBOT_THEME: RobotColorTheme = {
  stroke: '#38bdf8',
  visor: '#22d3ee',
  led: '#34d399',
  limbStroke: 'rgba(125, 211, 252, 0.9)',
  limbBackStroke: 'rgba(56, 189, 248, 0.55)',
  piston: 'rgba(52, 211, 153, 0.35)',
  glow: 'rgba(34, 211, 238, 0.3)',
};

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

interface SceneCache {
  skyH: number;
  skyGrad: CanvasGradient | null;
  groundKey: string;
  groundGrad: CanvasGradient | null;
  gridTilePx: number;
  gridPattern: CanvasPattern | null;
}

const sceneCacheMap = new WeakMap<HTMLCanvasElement, SceneCache>();

function getSceneCache(canvas: HTMLCanvasElement): SceneCache {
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

function getOrCreateGridPattern(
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

function drawChampionRobot(
  ctx: CanvasRenderingContext2D,
  frame: RobotFrame,
  worldToScreen: (wx: number, wy: number) => { sx: number; sy: number },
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
    const blink = Math.floor(performance.now() / 500) % 2 === 0;
    ctx.fillStyle = blink ? '#ef4444' : 'rgba(239, 68, 68, 0.4)';
    ctx.beginPath();
    ctx.arc(statsX + 14, statsY + 14, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Watermark bottom-left (raised slightly if Evolution Story banner is shown)
  const bottomOffset = options.storyBanner ? 84 : pad;
  const watermark = (creatorConfig.watermark || '@xayn0').trim();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${watermark} · EvoBot Studio`, pad + 2, height - bottomOffset);

  // Mini NN inset bottom-right when enabled
  if (creatorConfig.showBrain && frame && width >= 260 && height >= 260) {
    const insetW = isVertical ? Math.min(156, width - pad * 2) : 176;
    const insetH = isVertical ? 96 : 108;
    const insetY = options.storyBanner ? height - 86 - insetH : height - pad - insetH;
    drawMiniBrainInset(ctx, frame, width - pad - insetW, Math.max(pad + 54, insetY), insetW, insetH);
  }

  ctx.restore();
}

function drawStoryLowerThird(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  story: StoryBannerOverlay,
  task: RobotTaskId,
): void {
  const isCompact = width < 480;
  const pad = isCompact ? 10 : 16;
  const barH = isCompact ? 62 : 66;
  const barW = Math.min(width - pad * 2, isCompact ? width - pad * 2 : 520);
  const x = pad;
  const y = height - pad - barH;

  ctx.save();
  // Dark frosted LinkedIn lower-third card
  ctx.fillStyle = 'rgba(5, 10, 22, 0.88)';
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
  ctx.lineWidth = 1.25;
  drawRoundedRectPath(ctx, x, y, barW, barH, 12);
  ctx.fill();
  ctx.stroke();

  // Left vertical neon accent stripe
  const accentGrad = ctx.createLinearGradient(x, y, x, y + barH);
  accentGrad.addColorStop(0, '#22d3ee');
  accentGrad.addColorStop(1, '#34d399');
  ctx.fillStyle = accentGrad;
  drawRoundedRectPath(ctx, x + 1.5, y + 7, 4, barH - 18, 2);
  ctx.fill();

  // Top meta badge
  const stageTag = `EVOLUTION STORY · STAGE ${story.stageIndex + 1}/${story.stageCount} · ${TASK_METADATA[task].name.toUpperCase()}`;
  ctx.fillStyle = '#38bdf8';
  ctx.font = `700 ${isCompact ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(stageTag, x + 15, y + 8);

  // Bold main headline
  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 ${isCompact ? 13 : 16}px Inter, ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText(story.title, x + 15, y + 21);

  // Right-side subtitle metric
  ctx.fillStyle = '#6ee7b7';
  ctx.font = `700 ${isCompact ? 10 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = 'right';
  ctx.fillText(story.subtitle, x + barW - 12, y + (isCompact ? 24 : 25));

  // Segmented progress track along bottom edge
  const trackX = x + 15;
  const trackY = y + barH - 12;
  const trackW = barW - 28;
  const trackH = 4.5;
  const segGap = 4;
  const segW = (trackW - segGap * (story.stageCount - 1)) / Math.max(1, story.stageCount);

  for (let i = 0; i < story.stageCount; i++) {
    const sx = trackX + i * (segW + segGap);
    ctx.fillStyle = 'rgba(51, 65, 85, 0.78)';
    drawRoundedRectPath(ctx, sx, trackY, segW, trackH, 2.5);
    ctx.fill();

    const fillFrac = i < story.stageIndex ? 1 : i === story.stageIndex ? Math.max(0.05, Math.min(1, story.stageProgress)) : 0;
    if (fillFrac > 0) {
      const pGrad = ctx.createLinearGradient(sx, trackY, sx + segW, trackY);
      pGrad.addColorStop(0, '#22d3ee');
      pGrad.addColorStop(1, '#34d399');
      ctx.fillStyle = pGrad;
      drawRoundedRectPath(ctx, sx, trackY, segW * fillFrac, trackH, 2.5);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawSlingshotOverlay(
  ctx: CanvasRenderingContext2D,
  slingshot: SlingshotState,
  frame: RobotFrame | null,
  worldToScreen: (wx: number, wy: number) => { sx: number; sy: number },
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

function drawRaceLeaderboardAndNameplates(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  raceEntries: RaceRenderEntry[],
  worldToScreen: (wx: number, wy: number) => { sx: number; sy: number },
): void {
  const sorted = [...raceEntries].sort((a, b) => a.rank - b.rank);
  const rankLabels = ['1ST', '2ND', '3RD'];

  ctx.save();
  // Floating distance nameplates above each racer (stagger vertical offset if close horizontally)
  const placed: Array<{ sx: number; sy: number }> = [];
  for (const entry of sorted) {
    const pos = worldToScreen(entry.frame.torsoX, entry.frame.torsoY + 0.48);
    let sy = Math.max(58, pos.sy);
    for (const prev of placed) {
      if (Math.abs(prev.sx - pos.sx) < 76 && Math.abs(prev.sy - sy) < 22) {
        sy = Math.max(46, prev.sy - 22);
      }
    }
    placed.push({ sx: pos.sx, sy });

    const text = `${entry.shortLabel} ${entry.distance.toFixed(1)}m`;
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(text).width + 16;
    const bx = Math.max(8, Math.min(cssW - tw - 8, pos.sx - tw / 2));

    ctx.fillStyle = 'rgba(5, 10, 22, 0.86)';
    ctx.strokeStyle = entry.color;
    ctx.lineWidth = 1.4;
    drawRoundedRectPath(ctx, bx, sy - 10, tw, 20, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = entry.color;
    ctx.beginPath();
    ctx.arc(bx + 7, sy, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 13, sy + 0.5);
  }

  // Top live 1st/2nd/3rd leaderboard bar
  const pad = 10;
  const itemW = Math.min(165, (cssW - pad * 2 - 12) / Math.max(1, sorted.length));
  const totalW = itemW * sorted.length + 6 * (sorted.length - 1);
  let cursorX = Math.max(pad, (cssW - totalW) / 2);
  const barY = 10;

  sorted.forEach((entry, i) => {
    ctx.fillStyle = 'rgba(5, 10, 22, 0.86)';
    ctx.strokeStyle = i === 0 ? entry.color : 'rgba(71, 85, 105, 0.65)';
    ctx.lineWidth = i === 0 ? 1.6 : 1;
    drawRoundedRectPath(ctx, cursorX, barY, itemW, 30, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = entry.color;
    ctx.font = '800 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(rankLabels[i] ?? `#${i + 1}`, cursorX + 8, barY + 15);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 10px Inter, ui-sans-serif, system-ui, sans-serif';
    const name = itemW < 120 ? entry.shortLabel : entry.label;
    ctx.fillText(name, cursorX + 32, barY + 15);

    ctx.fillStyle = entry.color;
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`${entry.distance.toFixed(1)}m`, cursorX + itemW - 8, barY + 15);

    cursorX += itemW + 6;
  });

  ctx.restore();
}

/**
 * Shared 60/120fps HiDPI robotics scene renderer used by SimCanvas, CompareView, and AlgoRaceView.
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
  const raceEntries = options.raceEntries;
  const isRace = Boolean(raceEntries && raceEntries.length > 0);
  const ghostLimit = options.creatorConfig.showGhosts
    ? (options.creatorConfig.ghostCount ?? 3)
    : 0;
  const zoomBoost = isRace
    ? 0.86
    : options.creatorConfig.cameraMode === 'swarm' &&
        ghostLimit > 0 &&
        (options.ghostFrames?.length ?? 0) > 0
      ? 0.86
      : 1;

  const baseScale = isPortrait
    ? Math.min(cssW / 2.6, cssH / 3.9)
    : Math.min(cssW / 4.2, cssH / 2.45);
  const scale = Math.max(38, Math.min(185, baseScale * zoomBoost));
  const originX = cssW * (isPortrait ? 0.44 : isRace ? 0.42 : 0.36);
  const originY = cssH * (isPortrait ? 0.72 : 0.75);

  const targetCamX = (() => {
    if (isRace && raceEntries) {
      const sorted = [...raceEntries].sort((a, b) => b.frame.torsoX - a.frame.torsoX);
      const leaderX = sorted[0].frame.torsoX;
      const midX = sorted[Math.min(1, sorted.length - 1)].frame.torsoX;
      return leaderX * 0.72 + midX * 0.28 + (isPortrait ? 0.1 : 0.35);
    }
    const frame = options.frame;
    if (!frame) return 0.5;
    if (
      options.creatorConfig.cameraMode === 'swarm' &&
      ghostLimit > 0 &&
      options.ghostFrames &&
      options.ghostFrames.length > 0
    ) {
      let sumX = frame.torsoX * 2;
      let weight = 2;
      for (const gf of options.ghostFrames.slice(0, ghostLimit)) {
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
      options.cameraXRef.current += (targetCamX - options.cameraXRef.current) * 0.16;
    }
    camX = options.cameraXRef.current;
  }

  if (!ctx) {
    return { camX, scale, originX, originY };
  }

  const cache = getSceneCache(canvas);
  const shakeX = options.cameraShake?.x ?? 0;
  const shakeY = options.cameraShake?.y ?? 0;

  ctx.save();
  ctx.scale(dpr, dpr);

  // 1. Cached deep lab dark navy sky gradient
  if (cache.skyH !== cssH || !cache.skyGrad) {
    const skyGrad = ctx.createLinearGradient(0, 0, 0, cssH);
    skyGrad.addColorStop(0, '#040814');
    skyGrad.addColorStop(0.58, '#091225');
    skyGrad.addColorStop(1, '#0d1930');
    cache.skyH = cssH;
    cache.skyGrad = skyGrad;
  }
  ctx.fillStyle = cache.skyGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  // World-space pass (receives damped spring camera shake)
  ctx.save();
  if (shakeX !== 0 || shakeY !== 0) {
    ctx.translate(shakeX, shakeY);
  }

  const worldToScreen = (wx: number, wy: number) => ({
    sx: originX + (wx - camX) * scale,
    sy: originY - wy * scale,
  });

  // 2. Cached parallax technical blueprint grid tile
  const { pattern: gridPattern, tilePx } = getOrCreateGridPattern(ctx, cache, scale);
  if (gridPattern) {
    const offX = ((originX - camX * scale) % tilePx + tilePx) % tilePx;
    const offY = ((originY % tilePx) + tilePx) % tilePx;
    ctx.save();
    ctx.translate(offX, offY);
    ctx.fillStyle = gridPattern;
    ctx.fillRect(-tilePx - 16, -tilePx - 16, cssW + tilePx * 2 + 32, cssH + tilePx * 2 + 32);
    ctx.restore();
  }

  const minWorldX = camX - originX / scale - 1;
  const maxWorldX = camX + (cssW - originX) / scale + 1;

  // 3. Procedural terrain polygon + glowing contour
  const stepM = 0.1;
  const surfacePts: Array<{ sx: number; sy: number; wx: number; wy: number }> = [];
  for (let wx = minWorldX; wx <= maxWorldX + stepM; wx += stepM) {
    const wy = sampleTerrainHeightAt(wx, options.terrain, options.terrainPoints);
    const { sx, sy } = worldToScreen(wx, wy);
    surfacePts.push({ sx, sy, wx, wy });
  }

  if (surfacePts.length > 1) {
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

    // Outer glow contour + crisp neon surface edge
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

  // Distance marker flags every 5m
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

  // Best record marker flag if visible (non-race)
  if (
    !isRace &&
    options.bestDistance >= 1.2 &&
    options.bestDistance >= minWorldX &&
    options.bestDistance <= maxWorldX
  ) {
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
  if (!isRace && options.creatorConfig.showTrajectory && options.trail && options.trail.length > 1) {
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

  // 5. Ghost Swarm (0 / 3 / 8 translucent peer walkers)
  if (!isRace && ghostLimit > 0 && options.ghostFrames && options.ghostFrames.length > 0) {
    const visibleGhosts = options.ghostFrames.slice(0, ghostLimit);
    visibleGhosts.forEach((gf, idx) => {
      const alpha = Math.max(0.16, 0.3 - idx * 0.02);
      drawGhostRobot(ctx, gf, worldToScreen, scale, alpha);
    });
  }

  // 6. Robots: either 3-Way Algo Race OR single Champion
  if (isRace && raceEntries) {
    // Draw 3rd -> 2nd -> 1st so the leader sits cleanly on top
    const drawOrder = [...raceEntries].sort((a, b) => b.rank - a.rank);
    for (const entry of drawOrder) {
      drawChampionRobot(ctx, entry.frame, worldToScreen, scale, entry.theme);
    }
  } else if (options.frame) {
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
  }

  // 8. Juicy Poke Sparks + Expanding Double Shockwave Ring + Floating Newton Tag
  if (options.pokePulses && options.pokePulses.length > 0) {
    const now = performance.now();
    ctx.save();
    for (const pulse of options.pokePulses) {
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

      // Outer neon shockwave ring
      ctx.strokeStyle = `rgba(251, 113, 133, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 3.2 * (1 - progress) + 0.8;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Inner expanding cyan shockwave ring
      ctx.strokeStyle = `rgba(34, 211, 238, ${(alpha * 0.85).toFixed(2)})`;
      ctx.lineWidth = 2.0 * (1 - progress) + 0.6;
      ctx.beginPath();
      ctx.arc(sx, sy, radius * 0.62, 0, Math.PI * 2);
      ctx.stroke();

      // 18 glowing neon impact sparks with ballistic arc & velocity streaks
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

      // Floating Newton impact tag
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

  // 9. Active Slingshot Drag Force Vector Arrow
  if (options.slingshot?.active) {
    drawSlingshotOverlay(ctx, options.slingshot, options.frame, worldToScreen);
  }

  ctx.restore(); // end world shake transform

  // 10. Algo Race Nameplates & Leaderboard (screen-space, rock-steady)
  if (isRace && raceEntries) {
    drawRaceLeaderboardAndNameplates(ctx, cssW, raceEntries, worldToScreen);
  }

  // 11. Creator Studio Burn-In HUD (recording OR social aspect framing)
  const shouldBurnHud =
    !options.compact &&
    !isRace &&
    options.creatorConfig.showHud &&
    (options.isRecording || options.creatorConfig.aspect !== 'studio');
  if (shouldBurnHud) {
    drawBurnInHud(ctx, cssW, cssH, options);
  }

  // 12. Evolution Story Lower-Third Title Banner (always burned into canvas for recordings/PNGs!)
  if (options.storyBanner && !options.compact) {
    drawStoryLowerThird(ctx, cssW, cssH, options.storyBanner, options.task);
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

const SLINGSHOT_DRAG_THRESHOLD_PX = 10;
const SLINGSHOT_FORCE_PER_PX = 1.45;
const SLINGSHOT_MAX_NEWTONS = 260;

export const SimCanvas = forwardRef<SimCanvasHandle, SimCanvasProps>(function SimCanvas(
  {
    creatorConfig,
    isRecording,
    isPaused,
    isTrainingLive,
    burstProgress,
    milestonePreviewGen,
    isStoryMode = false,
    onExitMilestonePreview,
    onExitStoryMode,
    onCanvasPoke,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastTransformRef = useRef({ camX: 0, scale: 95, originX: 200, originY: 260 });
  const lastOptionsRef = useRef<SceneRenderOptions | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    worldX: number;
    worldY: number;
    slingshot: SlingshotState;
  } | null>(null);

  const renderWithSlingshot = (options: SceneRenderOptions) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const slingshot = dragRef.current?.slingshot.active ? dragRef.current.slingshot : null;
    lastTransformRef.current = drawRobotScene(canvas, {
      ...options,
      slingshot,
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      renderFrame(options: SceneRenderOptions) {
        lastOptionsRef.current = options;
        renderWithSlingshot(options);
      },
      getCanvas() {
        return canvasRef.current;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (lastOptionsRef.current) {
        renderWithSlingshot(lastOptionsRef.current);
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const computeSlingshotImpulse = (dx: number, dy: number): { fx: number; fy: number; newtons: number } => {
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return { fx: 0, fy: 0, newtons: 0 };
    const mag = Math.min(SLINGSHOT_MAX_NEWTONS, dist * SLINGSHOT_FORCE_PER_PX);
    // Screen Y points down, physics Y points up
    const fx = (dx / dist) * mag;
    const fy = (-dy / dist) * mag;
    return { fx, fy, newtons: Math.round(mag) };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top;
    const { camX, scale, originX, originY } = lastTransformRef.current;
    const worldX = camX + (startX - originX) / Math.max(1, scale);
    const worldY = (originY - startY) / Math.max(1, scale);

    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }

    dragRef.current = {
      pointerId: e.pointerId,
      startX,
      startY,
      worldX,
      worldY,
      slingshot: {
        active: false,
        startX,
        startY,
        currX: startX,
        currY: startY,
        fx: 0,
        fy: 0,
        newtons: 0,
      },
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const currX = e.clientX - rect.left;
    const currY = e.clientY - rect.top;
    const dx = currX - drag.startX;
    const dy = currY - drag.startY;
    const dist = Math.hypot(dx, dy);

    if (dist >= SLINGSHOT_DRAG_THRESHOLD_PX) {
      const { fx, fy, newtons } = computeSlingshotImpulse(dx, dy);
      drag.slingshot = {
        active: true,
        startX: drag.startX,
        startY: drag.startY,
        currX,
        currY,
        fx,
        fy,
        newtons,
      };
      if (lastOptionsRef.current) {
        renderWithSlingshot(lastOptionsRef.current);
      }
    } else if (drag.slingshot.active) {
      drag.slingshot = { ...drag.slingshot, active: false, currX, currY, fx: 0, fy: 0, newtons: 0 };
      if (lastOptionsRef.current) {
        renderWithSlingshot(lastOptionsRef.current);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      canvas?.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore
    }

    const frame = lastOptionsRef.current?.frame;
    if (drag.slingshot.active && drag.slingshot.newtons > 0) {
      onCanvasPoke(
        drag.slingshot.fx,
        drag.slingshot.fy,
        frame?.torsoX ?? drag.worldX,
        frame?.torsoY ?? drag.worldY,
      );
    } else {
      // Crisp quick-tap knockback push away from click with upward lift
      const torsoX = frame?.torsoX ?? 0;
      const dir = torsoX - drag.worldX >= 0 ? 1 : -1;
      onCanvasPoke(dir * 135, 45, drag.worldX, drag.worldY);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      if (lastOptionsRef.current) {
        renderWithSlingshot(lastOptionsRef.current);
      }
    }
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
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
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
              {isPaused ? 'PAUSED' : isStoryMode ? 'EVOLUTION STORY' : aspectBadgeLabel[creatorConfig.aspect]}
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

        {/* Evolution Story exit pill */}
        {isStoryMode && onExitStoryMode && (
          <div className="absolute top-2.5 right-2.5 flex items-center gap-2 rounded-full bg-cyan-500/20 border border-cyan-400/50 px-3 py-1 text-[11px] font-semibold text-cyan-100 backdrop-blur-md">
            <span>Story Reel</span>
            <button
              type="button"
              onClick={onExitStoryMode}
              className="rounded-full bg-cyan-400/25 hover:bg-cyan-400/40 px-2 py-0.5 text-[10px] font-bold text-white transition cursor-pointer"
            >
              Exit
            </button>
          </div>
        )}

        {/* Milestone preview banner */}
        {!isStoryMode && milestonePreviewGen !== null && (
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

        {/* Interactive slingshot hint */}
        {creatorConfig.aspect === 'studio' && !burstProgress && !isStoryMode && (
          <div className="pointer-events-none absolute bottom-2 right-2.5 hidden sm:block text-[10px] font-mono text-slate-400/80 bg-slate-950/60 px-2 py-0.5 rounded-md border border-slate-800/70">
            Drag to slingshot · Tap to poke
          </div>
        )}
      </div>
    </div>
  );
});
