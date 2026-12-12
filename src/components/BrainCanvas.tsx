import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Cpu } from 'lucide-react';
import { extractLayerWeights } from '../ml';
import { TASK_METADATA, type Genome, type RobotFrame, type RobotTaskId } from '../types/sim';

export interface BrainCanvasHandle {
  renderBrain: (frame: RobotFrame | null) => void;
}

export interface BrainCanvasProps {
  task: RobotTaskId;
  champion: Genome | null;
  generation: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function activationColor(value: number): string {
  const v = clamp(value, -1, 1);
  if (v >= 0.05) {
    const a = 0.28 + v * 0.72;
    return `rgba(34, 211, 238, ${a.toFixed(2)})`;
  }
  if (v <= -0.05) {
    const a = 0.28 + Math.abs(v) * 0.72;
    return `rgba(251, 113, 133, ${a.toFixed(2)})`;
  }
  return 'rgba(100, 116, 139, 0.45)';
}

function shortInputLabel(label: string): string {
  return label
    .replace('Torso ', 'T.')
    .replace('Foot Contact', 'Foot')
    .replace('Contact', 'Cnt')
    .replace('Phase sin(t)', 'sin(t)')
    .replace('Cargo ', 'C.');
}

export const BrainCanvas = forwardRef<BrainCanvasHandle, BrainCanvasProps>(function BrainCanvas(
  { task, champion, generation },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFrameRef = useRef<RobotFrame | null>(null);
  const lastDrawMsRef = useRef<number>(0);
  const bgCacheRef = useRef<{ w: number; h: number; grad: CanvasGradient } | null>(null);

  const meta = TASK_METADATA[task];

  const layerMatrices = useMemo(() => {
    if (!champion || champion.layerSizes.length < 2) return [];
    const mats: number[][][] = [];
    for (let l = 0; l < champion.layerSizes.length - 1; l++) {
      mats.push(extractLayerWeights(champion.weights, champion.layerSizes, l).matrix);
    }
    return mats;
  }, [champion]);

  const draw = (frame: RobotFrame | null, force = false) => {
    lastFrameRef.current = frame;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Throttle live brain redraws to ~30fps so 60/120Hz mobile & desktop viewports stay silky smooth
    if (!force && lastDrawMsRef.current > 0 && now - lastDrawMsRef.current < 33) {
      return;
    }
    lastDrawMsRef.current = now;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 360));
    const cssH = Math.max(1, Math.round(rect.height || canvas.clientHeight || 250));
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      bgCacheRef.current = null;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Cached Background Gradient
    let bgCache = bgCacheRef.current;
    if (!bgCache || bgCache.w !== cssW || bgCache.h !== cssH) {
      const grad = ctx.createLinearGradient(0, 0, cssW, cssH);
      grad.addColorStop(0, '#060c1a');
      grad.addColorStop(1, '#081124');
      bgCache = { w: cssW, h: cssH, grad };
      bgCacheRef.current = bgCache;
    }
    ctx.fillStyle = bgCache.grad;
    ctx.fillRect(0, 0, cssW, cssH);

    const layerSizes = champion?.layerSizes ?? [meta.inputCount, 12, 8, meta.outputCount];
    const activations: number[][] = [
      frame?.nnInputs && frame.nnInputs.length === layerSizes[0]
        ? frame.nnInputs
        : new Array(layerSizes[0]).fill(0),
      frame?.nnHidden1 && frame.nnHidden1.length === layerSizes[1]
        ? frame.nnHidden1
        : new Array(layerSizes[1]).fill(0),
      frame?.nnHidden2 && frame.nnHidden2.length === layerSizes[2]
        ? frame.nnHidden2
        : new Array(layerSizes[2]).fill(0),
      frame?.nnOutputs && frame.nnOutputs.length === layerSizes[3]
        ? frame.nnOutputs
        : new Array(layerSizes[3]).fill(0),
    ];

    const leftPad = cssW < 340 ? 54 : 66;
    const rightPad = cssW < 340 ? 86 : 104;
    const topPad = 24;
    const bottomPad = 14;
    const graphW = Math.max(90, cssW - leftPad - rightPad);
    const graphH = Math.max(110, cssH - topPad - bottomPad);

    const colXs = [
      leftPad,
      leftPad + graphW * 0.36,
      leftPad + graphW * 0.69,
      leftPad + graphW,
    ];

    const headers = ['SENSORS', 'H1', 'H2', 'MOTORS'];
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    headers.forEach((h, i) => {
      ctx.fillText(h, colXs[i], 7);
    });

    const nodePositions: Array<Array<{ x: number; y: number; act: number }>> = activations.map(
      (layer, lIdx) => {
        const count = Math.max(1, layer.length);
        const span = lIdx === 3 ? graphH * 0.84 : graphH;
        const yStart = topPad + (graphH - span) / 2;
        return layer.map((act, i) => ({
          x: colXs[lIdx],
          y: count === 1 ? yStart + span / 2 : yStart + (span * i) / (count - 1),
          act: Number.isFinite(act) ? act : 0,
        }));
      },
    );

    // 1. Synaptic connections modulated by real weight * live source activation
    for (let l = 0; l < nodePositions.length - 1; l++) {
      const from = nodePositions[l];
      const to = nodePositions[l + 1];
      const matrix = layerMatrices[l];
      if (!matrix) continue;

      for (let o = 0; o < to.length; o++) {
        const row = matrix[o];
        if (!row) continue;
        const dst = to[o];

        for (let i = 0; i < from.length; i++) {
          const w = row[i] ?? 0;
          const absW = Math.abs(w);
          if (absW < 0.08) continue;

          const src = from[i];
          const liveSignal = src.act * w;
          const intensity = clamp(Math.abs(liveSignal) * 0.85 + absW * 0.22, 0.04, 1);

          if (intensity < 0.14 && from.length > 18) continue;

          const positive = liveSignal === 0 ? w >= 0 : liveSignal >= 0;
          const alpha = clamp(0.05 + intensity * 0.56, 0.05, 0.72);
          ctx.strokeStyle = positive
            ? `rgba(34, 211, 238, ${alpha.toFixed(2)})`
            : `rgba(251, 113, 133, ${alpha.toFixed(2)})`;
          ctx.lineWidth = 0.55 + intensity * 1.45;
          ctx.beginPath();
          ctx.moveTo(src.x, src.y);
          ctx.lineTo(dst.x, dst.y);
          ctx.stroke();
        }
      }
    }

    // 2. Neuron nodes
    nodePositions.forEach((layer, lIdx) => {
      const baseR = lIdx === 0 ? (layer.length > 20 ? 3.1 : 3.8) : lIdx === 3 ? 5.2 : 4.2;
      layer.forEach((node, idx) => {
        const clamped = clamp(node.act, -1, 1);
        const absAct = Math.abs(clamped);

        ctx.save();
        if (absAct > 0.52) {
          ctx.shadowColor = clamped >= 0 ? '#22d3ee' : '#fb7185';
          ctx.shadowBlur = 6 + absAct * 6;
        }
        ctx.fillStyle = '#091020';
        ctx.beginPath();
        ctx.arc(node.x, node.y, baseR + absAct * 1.1, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = activationColor(clamped);
        ctx.beginPath();
        ctx.arc(node.x, node.y, Math.max(1.8, baseR * 0.78), 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle =
          clamped >= 0.15
            ? 'rgba(103, 232, 249, 0.9)'
            : clamped <= -0.15
              ? 'rgba(253, 164, 175, 0.9)'
              : 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();

        // Compact input labels on left (spaced cleanly to prevent collisions)
        if (lIdx === 0) {
          const stride = layer.length > 20 ? 4 : layer.length > 14 ? 2 : 1;
          const isImportant = idx === 0 || idx === layer.length - 1 || idx % stride === 0;
          if (isImportant && meta.inputLabels[idx]) {
            ctx.font = '500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillStyle = absAct > 0.35 ? '#cbd5e1' : 'rgba(148, 163, 184, 0.65)';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.fillText(shortInputLabel(meta.inputLabels[idx]), node.x - 8, node.y);
          }
        }

        // All motor output labels + real-time bi-directional bars on right
        if (lIdx === 3) {
          const label = meta.outputLabels[idx] ?? `M${idx + 1}`;
          const barX = node.x + 11;
          const barW = Math.max(24, rightPad - 60);
          const barH = 6;
          const midX = barX + barW / 2;

          ctx.fillStyle = 'rgba(30, 41, 59, 0.9)';
          ctx.fillRect(barX, node.y - barH / 2, barW, barH);

          // Center zero tick
          ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.fillRect(midX - 0.5, node.y - barH / 2 - 1, 1, barH + 2);

          // Bi-directional activation fill
          const fillLen = (barW / 2) * absAct;
          ctx.fillStyle = clamped >= 0 ? '#22d3ee' : '#fb7185';
          if (clamped >= 0) {
            ctx.fillRect(midX, node.y - barH / 2, fillLen, barH);
          } else {
            ctx.fillRect(midX - fillLen, node.y - barH / 2, fillLen, barH);
          }

          ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = '#e2e8f0';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, barX + barW + 6, node.y);
        }
      });
    });

    ctx.restore();
  };

  useImperativeHandle(
    ref,
    () => ({
      renderBrain(frame: RobotFrame | null) {
        draw(frame, false);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layerMatrices, task, champion],
  );

  useEffect(() => {
    draw(lastFrameRef.current, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerMatrices, task, champion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw(lastFrameRef.current, true));
    ro.observe(canvas);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerMatrices, task]);

  const paramCount = champion?.weights.length ?? 0;
  const topologyText = (champion?.layerSizes ?? [meta.inputCount, 12, 8, meta.outputCount]).join('→');

  return (
    <section className="evo-glass rounded-2xl p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-400/30 text-cyan-300">
            <Cpu className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-bold tracking-wide uppercase text-slate-100 truncate">
              Live Neural Brain
            </h2>
            <p className="text-[10px] font-mono text-slate-400 truncate">
              {topologyText} · {paramCount} params · Gen {generation}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono shrink-0">
          <span className="inline-flex items-center gap-1 text-cyan-300">
            <span className="h-2 w-2 rounded-full bg-cyan-400" />
            +Excite
          </span>
          <span className="inline-flex items-center gap-1 text-rose-300">
            <span className="h-2 w-2 rounded-full bg-rose-400" />
            -Inhibit
          </span>
        </div>
      </div>

      <div className="relative w-full h-[230px] sm:h-[250px] rounded-xl overflow-hidden border border-slate-800/90 bg-[#060c1a]">
        <canvas
          ref={canvasRef}
          data-testid="brain-canvas"
          className="block w-full h-full"
          aria-label="Live Neural Network Activations and Synaptic Weights"
        />
      </div>
    </section>
  );
});
