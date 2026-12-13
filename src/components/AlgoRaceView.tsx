import { useEffect, useRef, useState } from 'react';
import { Flag, Hand, Pause, Play, RotateCcw, Trophy, X } from 'lucide-react';
import {
  ALGO_PRESETS,
  ALGO_RACE_ORDER,
  ALGO_VISUAL_META,
  forwardWithActivations,
} from '../ml';
import {
  FRAME_DT,
  createRobotEnvironment,
  interpolateRobotFrame,
  type RobotEnvironment,
} from '../physics';
import {
  TASK_METADATA,
  type AlgorithmId,
  type CreatorStudioConfig,
  type Genome,
  type RobotFrame,
  type SimConfig,
} from '../types/sim';
import { useKeyedValue } from '../hooks/useKeyedValue';
import { createPokeSparks } from '../render/effects';
import { drawRobotScene } from '../render/scene';
import type { PokePulse, RaceRenderEntry, RobotColorTheme } from '../render/types';

export interface AlgoRaceViewProps {
  config: SimConfig;
  playbackSpeed: number;
  creatorConfig: CreatorStudioConfig;
  onClose: () => void;
}

interface RacerRuntime {
  id: AlgorithmId;
  genome: Genome;
  env: RobotEnvironment;
  sensors: number[];
  prevFrame: RobotFrame | null;
  currFrame: RobotFrame | null;
  bestDistance: number;
}

interface LeaderboardRow {
  id: AlgorithmId;
  label: string;
  shortLabel: string;
  color: string;
  distance: number;
  alive: boolean;
  generation: number;
  rank: number;
}

const RACE_THEMES: Record<AlgorithmId, RobotColorTheme> = {
  es: {
    stroke: '#38bdf8',
    visor: '#22d3ee',
    led: '#67e8f9',
    limbStroke: 'rgba(56, 189, 248, 0.95)',
    limbBackStroke: 'rgba(14, 165, 233, 0.55)',
    piston: 'rgba(34, 211, 238, 0.45)',
    glow: 'rgba(34, 211, 238, 0.34)',
  },
  'ga-elitist': {
    stroke: '#fbbf24',
    visor: '#fde68a',
    led: '#f59e0b',
    limbStroke: 'rgba(251, 191, 36, 0.95)',
    limbBackStroke: 'rgba(217, 119, 6, 0.55)',
    piston: 'rgba(245, 158, 11, 0.45)',
    glow: 'rgba(245, 158, 11, 0.34)',
  },
  'hybrid-adaptive': {
    stroke: '#34d399',
    visor: '#6ee7b7',
    led: '#10b981',
    limbStroke: 'rgba(52, 211, 153, 0.95)',
    limbBackStroke: 'rgba(5, 150, 105, 0.55)',
    piston: 'rgba(16, 185, 129, 0.45)',
    glow: 'rgba(16, 185, 129, 0.34)',
  },
};

export function AlgoRaceView({
  config,
  playbackSpeed,
  creatorConfig,
  onClose,
}: AlgoRaceViewProps) {
  const [playing, setPlaying] = useState(true);
  const [raceTick, setRaceTick] = useState(0);
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>(() =>
    ALGO_RACE_ORDER.map((id, i) => ({
      id,
      label: ALGO_VISUAL_META[id].label,
      shortLabel: ALGO_VISUAL_META[id].shortLabel,
      color: ALGO_VISUAL_META[id].color,
      distance: 0,
      alive: true,
      generation: ALGO_PRESETS[config.task][id].generation,
      rank: i + 1,
    })),
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const racersRef = useRef<RacerRuntime[]>([]);
  const cameraXRef = useRef<number>(0);
  const pokePulsesRef = useRef<PokePulse[]>([]);
  const shakeRef = useRef({ vx: 0, vy: 0, x: 0, y: 0 });
  const simTimeRef = useRef(0);

  // The race only restarts when the arena itself changes (or on an explicit restart), not when the
  // parent hands over a fresh copy of the same config.
  const raceConfig = useKeyedValue(config, [config.task, config.terrain, config.gravity, config.seed].join('|'));

  // Build 3 live independent physics environments on the exact same terrain & gravity.
  // `raceTick` is bumped by the restart button to rebuild the same race.
  useEffect(() => {
    const taskPresets = ALGO_PRESETS[raceConfig.task];
    const racers: RacerRuntime[] = ALGO_RACE_ORDER.map((id) => {
      const genome = taskPresets[id];
      const env = createRobotEnvironment(
        {
          ...raceConfig,
          algorithm: id,
          episodeSeconds: Math.max(raceConfig.episodeSeconds, 12),
        },
        1,
      );
      const sensors = env.reset();
      const net = forwardWithActivations(genome.weights, genome.layerSizes, sensors);
      const first = env.step(net.outputs, FRAME_DT, {
        hidden1: net.hidden1,
        hidden2: net.hidden2,
      });
      return {
        id,
        genome,
        env,
        sensors: env.getSensors(),
        prevFrame: first.frame,
        currFrame: first.frame,
        bestDistance: first.frame.distance,
      };
    });

    racersRef.current = racers;
    pokePulsesRef.current = [];
    cameraXRef.current = 0.6;
    simTimeRef.current = 0;

    setLeaderboard(
      racers.map((r, i) => ({
        id: r.id,
        label: ALGO_VISUAL_META[r.id].label,
        shortLabel: ALGO_VISUAL_META[r.id].shortLabel,
        color: ALGO_VISUAL_META[r.id].color,
        distance: r.currFrame?.distance ?? 0,
        alive: r.currFrame?.alive ?? true,
        generation: r.genome.generation,
        rank: i + 1,
      })),
    );
  }, [raceConfig, raceTick]);

  // 60/120fps interpolated multi-robot live physics loop
  useEffect(() => {
    let rafId = 0;
    let lastNow = performance.now();
    let accumulator = 0;
    let lastHudSync = 0;

    const resetPack = () => {
      for (const r of racersRef.current) {
        r.sensors = r.env.reset();
        const net = forwardWithActivations(r.genome.weights, r.genome.layerSizes, r.sensors);
        const first = r.env.step(net.outputs, FRAME_DT, {
          hidden1: net.hidden1,
          hidden2: net.hidden2,
        });
        r.sensors = r.env.getSensors();
        r.prevFrame = first.frame;
        r.currFrame = first.frame;
        r.bestDistance = first.frame.distance;
      }
      cameraXRef.current = 0.6;
      simTimeRef.current = 0;
    };

    const loop = (now: number) => {
      const elapsedSec = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;

      const racers = racersRef.current;
      if (playing && racers.length > 0) {
        accumulator += elapsedSec * playbackSpeed;
        const maxSubSteps = Math.max(2, Math.ceil(playbackSpeed * 2));
        let stepped = 0;

        while (accumulator >= FRAME_DT && stepped < maxSubSteps) {
          let allDead = true;
          for (const r of racers) {
            r.prevFrame = r.currFrame;
            const net = forwardWithActivations(r.genome.weights, r.genome.layerSizes, r.sensors);
            const res = r.env.step(net.outputs, FRAME_DT, {
              hidden1: net.hidden1,
              hidden2: net.hidden2,
            });
            r.currFrame = res.frame;
            r.sensors = r.env.getSensors();
            r.bestDistance = Math.max(r.bestDistance, res.frame.distance);
            if (res.frame.alive) allDead = false;
          }
          simTimeRef.current += FRAME_DT;

          const raceDuration = Math.max(config.episodeSeconds, 12);
          if (simTimeRef.current >= raceDuration || (allDead && simTimeRef.current > 1.5)) {
            resetPack();
            accumulator = 0;
            break;
          }

          accumulator -= FRAME_DT;
          stepped += 1;
        }
      }

      // Damped spring shake decay
      const sh = shakeRef.current;
      if (Math.abs(sh.x) > 0.05 || Math.abs(sh.y) > 0.05 || Math.abs(sh.vx) > 0.05 || Math.abs(sh.vy) > 0.05) {
        const dt = Math.min(0.033, elapsedSec || 0.016);
        const k = 280;
        const d = 18;
        sh.vx += (-k * sh.x - d * sh.vx) * dt;
        sh.vy += (-k * sh.y - d * sh.vy) * dt;
        sh.x += sh.vx * dt;
        sh.y += sh.vy * dt;
      } else {
        sh.x = 0;
        sh.y = 0;
        sh.vx = 0;
        sh.vy = 0;
      }

      if (pokePulsesRef.current.length > 0) {
        pokePulsesRef.current = pokePulsesRef.current.filter((p) => now - p.createdAt <= p.durationMs);
      }

      // Interpolate all 3 racers by alpha = accumulator / FRAME_DT
      const alpha = playing ? Math.min(1, Math.max(0, accumulator / FRAME_DT)) : 1;
      const unsorted = racers
        .map((r) => {
          const frame = interpolateRobotFrame(r.prevFrame, r.currFrame, alpha);
          if (!frame) return null;
          return { r, frame, distance: frame.distance };
        })
        .filter((x): x is { r: RacerRuntime; frame: RobotFrame; distance: number } => x !== null);

      const rankOrder = [...unsorted].sort((a, b) => b.distance - a.distance);
      const rankMap = new Map<AlgorithmId, number>();
      rankOrder.forEach((item, idx) => rankMap.set(item.r.id, idx + 1));

      const raceEntries: RaceRenderEntry[] = unsorted.map(({ r, frame, distance }) => ({
        id: r.id,
        label: ALGO_VISUAL_META[r.id].label,
        shortLabel: ALGO_VISUAL_META[r.id].shortLabel,
        color: ALGO_VISUAL_META[r.id].color,
        theme: RACE_THEMES[r.id],
        frame,
        distance,
        rank: rankMap.get(r.id) ?? 1,
      }));

      const canvas = canvasRef.current;
      if (canvas && raceEntries.length > 0) {
        const terrain = racers[0]?.env.getTerrain() ?? null;
        const leader = rankOrder[0];
        drawRobotScene(canvas, {
          frame: leader?.frame ?? null,
          raceEntries,
          terrain,
          pokePulses: pokePulsesRef.current,
          cameraShake: sh.x !== 0 || sh.y !== 0 ? { x: sh.x, y: sh.y } : null,
          task: config.task,
          algorithm: leader?.r.id ?? 'es',
          generation: leader?.r.genome.generation ?? 1,
          bestDistance: leader?.distance ?? 0,
          bestFitness: leader?.frame.fitness ?? 0,
          creatorConfig: {
            ...creatorConfig,
            aspect: 'studio',
            showGhosts: false,
            showHud: false,
          },
          cameraXRef,
        });
      }

      // Update React leaderboard bar at ~12Hz to avoid React re-render overhead at 120fps
      if (now - lastHudSync >= 85 && rankOrder.length > 0) {
        lastHudSync = now;
        setLeaderboard(
          rankOrder.map((item, idx) => ({
            id: item.r.id,
            label: ALGO_VISUAL_META[item.r.id].label,
            shortLabel: ALGO_VISUAL_META[item.r.id].shortLabel,
            color: ALGO_VISUAL_META[item.r.id].color,
            distance: item.distance,
            alive: item.frame.alive,
            generation: item.r.genome.generation,
            rank: idx + 1,
          })),
        );
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [playing, playbackSpeed, config, creatorConfig]);

  const handlePokePack = () => {
    const now = performance.now();
    for (const r of racersRef.current) {
      const fx = -110;
      const fy = 45;
      r.env.applyPoke(fx, fy);
      if (r.currFrame) {
        pokePulsesRef.current.push({
          x: r.currFrame.torsoX,
          y: r.currFrame.torsoY,
          createdAt: now,
          durationMs: 650,
          label: '-119 N',
          fx,
          fy,
          sparks: createPokeSparks(fx, fy, 12),
        });
      }
    }
    shakeRef.current.vx = -140;
    shakeRef.current.vy = 60;
  };

  return (
    <div
      data-testid="algo-race-view"
      className="relative rounded-2xl bg-[#040814] border border-cyan-500/35 p-3 flex flex-col gap-2.5 shadow-[0_0_32px_rgba(34,211,238,0.12)]"
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">
            <Flag className="h-4 w-4" />
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-100">
              3-Algorithm Live Comparison Race · {TASK_METADATA[config.task].name}
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              OpenAI ES vs Elitist GA vs Hybrid ES+GA on shared {config.terrain} terrain
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePokePack}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/45 px-2.5 py-1.5 text-xs font-semibold text-rose-200 transition cursor-pointer"
            title="Apply identical disturbance push to all 3 algorithms"
          >
            <Hand className="h-3.5 w-3.5" />
            Poke Pack
          </button>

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
            onClick={() => setRaceTick((t) => t + 1)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 px-2 py-1.5 text-xs text-slate-200 transition cursor-pointer"
            title="Restart race from 0m"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 px-2 py-1.5 text-xs text-slate-300 transition cursor-pointer"
            title="Return to live arena"
          >
            <X className="h-3.5 w-3.5" />
            Live
          </button>
        </div>
      </div>

      {/* Live 1st / 2nd / 3rd Leaderboard Cards */}
      <div
        data-testid="algo-race-leaderboard"
        className="grid grid-cols-3 gap-2"
      >
        {leaderboard.map((row) => (
          <div
            key={row.id}
            className="rounded-xl bg-slate-950/85 border px-2.5 py-1.5 flex items-center justify-between gap-2"
            style={{
              borderColor: row.rank === 1 ? row.color : 'rgba(51, 65, 85, 0.7)',
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-extrabold font-mono"
                style={{
                  backgroundColor: ALGO_VISUAL_META[row.id].badgeBg,
                  color: row.color,
                }}
              >
                {row.rank === 1 ? <Trophy className="h-3 w-3" /> : `#${row.rank}`}
              </span>
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-slate-100 truncate">{row.label}</div>
                <div className="text-[9.5px] font-mono text-slate-400">
                  G{row.generation} · {row.alive ? 'RUNNING' : 'FALLEN'}
                </div>
              </div>
            </div>
            <div
              className="text-xs sm:text-sm font-extrabold font-mono evo-tabular shrink-0"
              style={{ color: row.color }}
            >
              {row.distance.toFixed(2)}m
            </div>
          </div>
        ))}
      </div>

      {/* Shared 3-Robot Race Canvas */}
      <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-[#050914]">
        <canvas
          ref={canvasRef}
          data-testid="algo-race-canvas"
          className="block w-full aspect-[16/9] min-h-[240px] sm:min-h-[320px] max-h-[430px]"
          aria-label="3-Algorithm Live Comparison Race Physics Canvas"
        />
      </div>
    </div>
  );
}
