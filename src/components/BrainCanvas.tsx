import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Cpu } from 'lucide-react';
import { extractLayerWeights } from '../ml';
import { TASK_METADATA, type Genome, type RobotFrame, type RobotTaskId } from '../types/sim';
import { drawBrainNetwork, type BackgroundCache } from '../render/brain';

export interface BrainCanvasHandle {
  renderBrain: (frame: RobotFrame | null) => void;
}

export interface BrainCanvasProps {
  task: RobotTaskId;
  champion: Genome | null;
  generation: number;
}

export const BrainCanvas = forwardRef<BrainCanvasHandle, BrainCanvasProps>(function BrainCanvas(
  { task, champion, generation },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFrameRef = useRef<RobotFrame | null>(null);
  const lastDrawMsRef = useRef<number>(0);
  const bgCacheRef = useRef<BackgroundCache['current']>(null);

  const meta = TASK_METADATA[task];

  const layerMatrices = useMemo(() => {
    if (!champion || champion.layerSizes.length < 2) return [];
    const mats: number[][][] = [];
    for (let l = 0; l < champion.layerSizes.length - 1; l++) {
      mats.push(extractLayerWeights(champion.weights, champion.layerSizes, l).matrix);
    }
    return mats;
  }, [champion]);

  const draw = useCallback(
    (frame: RobotFrame | null, force = false) => {
      lastFrameRef.current = frame;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      // Throttle live redraws to ~30 fps; the arena canvas is the one that needs every frame.
      if (!force && lastDrawMsRef.current > 0 && now - lastDrawMsRef.current < 33) {
        return;
      }
      lastDrawMsRef.current = now;
      const canvas = canvasRef.current;
      if (!canvas) return;
      drawBrainNetwork(
        canvas,
        {
          frame,
          layerSizes: champion?.layerSizes ?? [meta.inputCount, 12, 8, meta.outputCount],
          layerMatrices,
          inputLabels: meta.inputLabels,
          outputLabels: meta.outputLabels,
        },
        bgCacheRef,
      );
    },
    [champion, layerMatrices, meta],
  );

  useImperativeHandle(
    ref,
    () => ({
      renderBrain(frame: RobotFrame | null) {
        draw(frame, false);
      },
    }),
    [draw],
  );

  // Redraw immediately when the network (champion) or the task changes.
  useEffect(() => {
    draw(lastFrameRef.current, true);
  }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw(lastFrameRef.current, true));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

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
