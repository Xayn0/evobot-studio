import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import type { CreatorAspect, CreatorStudioConfig } from '../types/sim';
import { drawRobotScene, type SceneTransform } from '../render/scene';
import type { SceneRenderOptions, SlingshotState } from '../render/types';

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
  const lastTransformRef = useRef<SceneTransform>({ camX: 0, scale: 95, originX: 200, originY: 260 });
  const lastOptionsRef = useRef<SceneRenderOptions | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    worldX: number;
    worldY: number;
    slingshot: SlingshotState;
  } | null>(null);

  // Only touches refs, so it is stable for the component's lifetime.
  const renderWithSlingshot = useCallback((options: SceneRenderOptions) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const slingshot = dragRef.current?.slingshot.active ? dragRef.current.slingshot : null;
    lastTransformRef.current = drawRobotScene(canvas, {
      ...options,
      slingshot,
    });
  }, []);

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
    [renderWithSlingshot],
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
  }, [renderWithSlingshot]);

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
