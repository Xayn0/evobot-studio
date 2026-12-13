import { TASK_METADATA, type AlgorithmId, type RobotFrame, type RobotTaskId } from '../types/sim';
import { drawRoundedRectPath } from './canvas';
import type { RaceRenderEntry, SceneRenderOptions, StoryBannerOverlay, WorldToScreen } from './types';

/** Screen-space overlays: burn-in HUD, mini network inset, story lower third, race leaderboard. */

const ALGORITHM_SHORT: Record<AlgorithmId, string> = {
  es: 'OpenAI ES',
  'ga-elitist': 'Elitist GA',
  'hybrid-adaptive': 'Hybrid ES+GA',
};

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

export function drawBurnInHud(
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

export function drawStoryLowerThird(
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

export function drawRaceLeaderboardAndNameplates(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  raceEntries: RaceRenderEntry[],
  worldToScreen: WorldToScreen,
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
