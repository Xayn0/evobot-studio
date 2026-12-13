import { useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, Columns2, Pause, Play, RotateCcw, X } from 'lucide-react';
import { recordEpisode, type RecordedEpisode } from '../simulation';
import {
  TASK_METADATA,
  type CreatorStudioConfig,
  type Genome,
  type SimConfig,
} from '../types/sim';
import { useKeyedValue } from '../hooks/useKeyedValue';
import { drawRobotScene } from '../render/scene';

export interface CompareViewProps {
  mode: 'compare' | 'montage';
  config: SimConfig;
  curriculumLevel: number;
  milestones: Array<{ generation: number; genome: Genome }>;
  champion: Genome;
  generation: number;
  creatorConfig: CreatorStudioConfig;
  onClose: () => void;
}

interface MontageClip {
  generation: number;
  title: string;
  subtitle: string;
  episode: RecordedEpisode;
}

function montageTitleFor(generation: number, index: number, total: number, distance: number): string {
  if (generation <= 1 || index === 0) return 'Learning Balance';
  if (index === total - 1 && distance >= 3) return 'Full Dynamic Stride';
  if (generation <= 5) return 'First Steps';
  if (generation <= 15) return 'Gait Discovery';
  return 'Momentum & Mastery';
}

export function CompareView({
  mode,
  config,
  curriculumLevel,
  milestones,
  champion,
  generation,
  creatorConfig,
  onClose,
}: CompareViewProps) {
  const [playing, setPlaying] = useState(true);
  const [frameIndex, setFrameIndex] = useState(0);
  const [montageIdx, setMontageIdx] = useState(0);

  const baselineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const championCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const montageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const camBaseRef = useRef(0);
  const camChampRef = useRef(0);
  const camMontageRef = useRef(0);

  // Episodes are keyed on primitives so harmless parent re-renders (fresh object identities for the
  // same champion/config) never re-record clips or reset playback.
  const rw = config.rewardWeights;
  const configKey = [
    config.task,
    config.terrain,
    config.gravity,
    config.seed,
    config.episodeSeconds,
    rw.distance,
    rw.upright,
    rw.energyPenalty,
    rw.cargoStability,
    curriculumLevel,
  ].join('|');
  const milestonesKey = milestones.map((m) => `${m.generation}:${m.genome.id}`).join('|');
  const championKey = `${champion.id}:${champion.generation}:${champion.fitness}`;
  const stableConfig = useKeyedValue(config, configKey);
  const stableMilestones = useKeyedValue(milestones, milestonesKey);
  const stableChampion = useKeyedValue(champion, championKey);

  const baselineEntry = useMemo(() => {
    if (stableMilestones.length > 0) return stableMilestones[0];
    return { generation: Math.max(1, stableChampion.generation), genome: stableChampion };
  }, [stableMilestones, stableChampion]);

  // Pre-record compare episodes cleanly
  const compareEpisodes = useMemo(() => {
    if (mode !== 'compare') return null;
    const maxSeconds = Math.min(stableConfig.episodeSeconds, 7.5);
    const baseline = recordEpisode(baselineEntry.genome, stableConfig, curriculumLevel, { maxSeconds });
    const latest = recordEpisode(stableChampion, stableConfig, curriculumLevel, { maxSeconds });
    return { baseline, latest };
  }, [mode, baselineEntry, stableChampion, stableConfig, curriculumLevel]);

  // Pre-record montage clips across up to 5 milestone checkpoints
  const montageClips = useMemo<MontageClip[]>(() => {
    if (mode !== 'montage') return [];
    const entries: Array<{ generation: number; genome: Genome }> = [];
    const seen = new Set<number>();

    const sorted = [...stableMilestones].sort((a, b) => a.generation - b.generation);
    if (sorted.length <= 4) {
      for (const m of sorted) {
        entries.push(m);
        seen.add(m.generation);
      }
    } else {
      const picks = [
        sorted[0],
        sorted[Math.floor(sorted.length * 0.33)],
        sorted[Math.floor(sorted.length * 0.66)],
        sorted[sorted.length - 1],
      ];
      for (const p of picks) {
        if (!seen.has(p.generation)) {
          entries.push(p);
          seen.add(p.generation);
        }
      }
    }

    if (!seen.has(generation)) {
      entries.push({ generation, genome: stableChampion });
    }
    if (entries.length === 0) {
      entries.push({ generation: Math.max(1, generation), genome: stableChampion });
    }

    const clipSeconds = Math.min(stableConfig.episodeSeconds, 4.0);
    return entries.map((entry, idx) => {
      const episode = recordEpisode(entry.genome, stableConfig, curriculumLevel, {
        maxSeconds: clipSeconds,
      });
      return {
        generation: entry.generation,
        title: montageTitleFor(entry.generation, idx, entries.length, episode.distance),
        subtitle: `${episode.distance.toFixed(2)}m · Fit ${episode.fitness.toFixed(0)}`,
        episode,
      };
    });
  }, [mode, stableMilestones, stableChampion, generation, stableConfig, curriculumLevel]);

  // Reset scrubbers when mode or episodes change
  useEffect(() => {
    setFrameIndex(0);
    setMontageIdx(0);
    camBaseRef.current = 0;
    camChampRef.current = 0;
    camMontageRef.current = 0;
  }, [mode, compareEpisodes, montageClips]);

  // Playback loop
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let lastTime = performance.now();
    let acc = 0;
    const stepMs = 1000 / 60;

    const tick = (now: number) => {
      const dt = Math.min(100, now - lastTime);
      lastTime = now;
      acc += dt;

      if (acc >= stepMs) {
        const steps = Math.min(4, Math.floor(acc / stepMs));
        acc -= steps * stepMs;

        if (mode === 'compare' && compareEpisodes) {
          const maxFrames = Math.max(
            compareEpisodes.baseline.frames.length,
            compareEpisodes.latest.frames.length,
          );
          if (maxFrames > 0) {
            setFrameIndex((prev) => (prev + steps) % maxFrames);
          }
        } else if (mode === 'montage' && montageClips.length > 0) {
          setFrameIndex((prev) => {
            const clipLen = Math.max(1, montageClips[montageIdx]?.episode.frames.length ?? 1);
            const next = prev + steps;
            if (next >= clipLen) {
              setMontageIdx((mIdx) => (mIdx + 1) % montageClips.length);
              camMontageRef.current = 0;
              return 0;
            }
            return next;
          });
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, mode, compareEpisodes, montageClips, montageIdx]);

  // Draw canvases whenever frameIndex changes
  useEffect(() => {
    const cleanCreator: CreatorStudioConfig = {
      ...creatorConfig,
      aspect: 'studio',
      showGhosts: false,
      showHud: false,
    };

    if (mode === 'compare' && compareEpisodes) {
      const bFrames = compareEpisodes.baseline.frames;
      const lFrames = compareEpisodes.latest.frames;
      const bFrame = bFrames[Math.min(frameIndex, Math.max(0, bFrames.length - 1))] ?? null;
      const lFrame = lFrames[Math.min(frameIndex, Math.max(0, lFrames.length - 1))] ?? null;

      if (baselineCanvasRef.current) {
        drawRobotScene(baselineCanvasRef.current, {
          frame: bFrame,
          terrainPoints: compareEpisodes.baseline.terrainPoints,
          task: config.task,
          algorithm: config.algorithm,
          generation: baselineEntry.generation,
          bestDistance: compareEpisodes.baseline.distance,
          bestFitness: compareEpisodes.baseline.fitness,
          creatorConfig: cleanCreator,
          cameraXRef: camBaseRef,
          compact: true,
        });
      }

      if (championCanvasRef.current) {
        drawRobotScene(championCanvasRef.current, {
          frame: lFrame,
          terrainPoints: compareEpisodes.latest.terrainPoints,
          task: config.task,
          algorithm: config.algorithm,
          generation,
          bestDistance: compareEpisodes.latest.distance,
          bestFitness: compareEpisodes.latest.fitness,
          creatorConfig: cleanCreator,
          cameraXRef: camChampRef,
          compact: true,
        });
      }
    } else if (mode === 'montage' && montageClips.length > 0) {
      const clip = montageClips[Math.min(montageIdx, montageClips.length - 1)];
      const frames = clip.episode.frames;
      const frame = frames[Math.min(frameIndex, Math.max(0, frames.length - 1))] ?? null;
      if (montageCanvasRef.current) {
        drawRobotScene(montageCanvasRef.current, {
          frame,
          terrainPoints: clip.episode.terrainPoints,
          task: config.task,
          algorithm: config.algorithm,
          generation: clip.generation,
          bestDistance: clip.episode.distance,
          bestFitness: clip.episode.fitness,
          creatorConfig: {
            ...creatorConfig,
            aspect: 'studio',
            showGhosts: false,
            showHud: false,
          },
          cameraXRef: camMontageRef,
          compact: false,
        });
      }
    }
  }, [mode, frameIndex, montageIdx, compareEpisodes, montageClips, config, generation, baselineEntry, creatorConfig]);

  const compareDelta = useMemo(() => {
    if (!compareEpisodes) return 0;
    const bFrames = compareEpisodes.baseline.frames;
    const lFrames = compareEpisodes.latest.frames;
    const bDist = bFrames[Math.min(frameIndex, Math.max(0, bFrames.length - 1))]?.distance ?? 0;
    const lDist = lFrames[Math.min(frameIndex, Math.max(0, lFrames.length - 1))]?.distance ?? 0;
    return lDist - bDist;
  }, [compareEpisodes, frameIndex]);

  const activeClip = montageClips[Math.min(montageIdx, Math.max(0, montageClips.length - 1))];

  return (
    <div
      data-testid={mode === 'compare' ? 'compare-view' : 'montage-view'}
      className="relative rounded-2xl bg-[#040814] border border-cyan-500/35 p-3 flex flex-col gap-3 shadow-[0_0_32px_rgba(34,211,238,0.12)]"
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-400/35 text-cyan-300">
            {mode === 'compare' ? (
              <Columns2 className="h-4 w-4" />
            ) : (
              <Clapperboard className="h-4 w-4" />
            )}
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-100">
              {mode === 'compare'
                ? `Gen ${baselineEntry.generation} vs Gen ${generation} Split-Screen`
                : `Milestone Timelapse Montage · ${TASK_METADATA[config.task].name}`}
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              {mode === 'compare'
                ? 'Synchronized frame-by-frame evolution proof'
                : `Cycling ${montageClips.length} captured milestone checkpoint${montageClips.length === 1 ? '' : 's'}`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {mode === 'compare' && (
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-mono font-bold border ${
                compareDelta >= 0
                  ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-400/40 text-amber-300'
              }`}
            >
              {compareDelta >= 0 ? '+' : ''}
              {compareDelta.toFixed(2)}m delta
            </span>
          )}

          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-100 transition cursor-pointer"
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {playing ? 'Pause' : 'Play'}
          </button>

          <button
            type="button"
            onClick={() => {
              setFrameIndex(0);
              setMontageIdx(0);
              camBaseRef.current = 0;
              camChampRef.current = 0;
              camMontageRef.current = 0;
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 px-2 py-1.5 text-xs text-slate-200 transition cursor-pointer"
            title="Replay from start"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 px-2 py-1.5 text-xs text-slate-300 transition cursor-pointer"
            title="Exit back to live arena"
          >
            <X className="h-3.5 w-3.5" />
            Live
          </button>
        </div>
      </div>

      {/* Mode Viewport */}
      {mode === 'compare' && compareEpisodes ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Baseline Panel */}
          <div className="relative rounded-xl overflow-hidden border border-slate-700/80 bg-[#050914]">
            <div className="absolute top-2 left-2 z-10 flex items-center gap-2 rounded-lg bg-slate-950/85 border border-slate-700/80 px-2.5 py-1 text-[11px] font-mono">
              <span className="font-bold text-slate-200">GEN {baselineEntry.generation}</span>
              <span className="text-slate-400">Baseline</span>
              <span className="text-amber-300 font-semibold">
                {(
                  compareEpisodes.baseline.frames[
                    Math.min(frameIndex, Math.max(0, compareEpisodes.baseline.frames.length - 1))
                  ]?.distance ?? 0
                ).toFixed(2)}
                m
              </span>
            </div>
            <canvas ref={baselineCanvasRef} className="block w-full h-[220px] sm:h-[260px]" />
          </div>

          {/* Champion Panel */}
          <div className="relative rounded-xl overflow-hidden border border-emerald-500/45 bg-[#050914]">
            <div className="absolute top-2 left-2 z-10 flex items-center gap-2 rounded-lg bg-slate-950/85 border border-emerald-400/40 px-2.5 py-1 text-[11px] font-mono">
              <span className="font-bold text-emerald-300">GEN {generation}</span>
              <span className="text-slate-300">Champion</span>
              <span className="text-cyan-300 font-semibold">
                {(
                  compareEpisodes.latest.frames[
                    Math.min(frameIndex, Math.max(0, compareEpisodes.latest.frames.length - 1))
                  ]?.distance ?? 0
                ).toFixed(2)}
                m
              </span>
            </div>
            <canvas ref={championCanvasRef} className="block w-full h-[220px] sm:h-[260px]" />
          </div>
        </div>
      ) : (
        <div className="relative rounded-xl overflow-hidden border border-cyan-500/40 bg-[#050914]">
          <canvas ref={montageCanvasRef} className="block w-full h-[270px] sm:h-[340px]" />

          {/* Bold Cinematic Generation Title Card */}
          {activeClip && (
            <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-start justify-between gap-2">
              <div className="rounded-xl bg-slate-950/85 border border-cyan-400/40 px-3.5 py-2 backdrop-blur-md shadow-xl">
                <div className="text-[10px] font-mono uppercase tracking-widest text-cyan-300">
                  TIMELAPSE MILESTONE {montageIdx + 1} / {montageClips.length}
                </div>
                <div className="text-base sm:text-lg font-extrabold tracking-tight text-white">
                  GEN {activeClip.generation} · {activeClip.title}
                </div>
                <div className="text-[11px] font-mono text-emerald-300">{activeClip.subtitle}</div>
              </div>
            </div>
          )}

          {/* Milestone progress bar */}
          <div className="absolute bottom-2.5 inset-x-3 flex items-center gap-1.5">
            {montageClips.map((clip, i) => (
              <button
                key={`${clip.generation}-${i}`}
                type="button"
                onClick={() => {
                  setMontageIdx(i);
                  setFrameIndex(0);
                  camMontageRef.current = 0;
                }}
                className={`flex-1 rounded-full h-1.5 transition cursor-pointer ${
                  i === montageIdx
                    ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]'
                    : i < montageIdx
                      ? 'bg-emerald-400/75'
                      : 'bg-slate-700/80 hover:bg-slate-600'
                }`}
                title={`Jump to Gen ${clip.generation}`}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
