import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bot,
  Box,
  Clapperboard,
  Columns2,
  ExternalLink,
  Film,
  Flag,
  Footprints,
  Hand,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { createRoboticsSfx, type RoboticsSfx } from './audio/sfx';
import { TRAINED_PRESETS, exportBrainJson, importBrainJson } from './ml';
import { FRAME_DT, interpolateGhostFrames, interpolateRobotFrame } from './physics';
import {
  TrainerClient,
  createLiveSwarm,
  type LiveSwarmController,
  type TrainerSnapshot,
} from './simulation';
import {
  DEFAULT_SIM_CONFIG,
  TASK_METADATA,
  type CreatorStudioConfig,
  type Genome,
  type RewardWeights,
  type RobotFrame,
  type RobotTaskId,
  type SimConfig,
} from './types/sim';
import { AlgoRaceView } from './components/AlgoRaceView';
import { BrainCanvas, type BrainCanvasHandle } from './components/BrainCanvas';
import { CompareView } from './components/CompareView';
import { ControlPanel } from './components/ControlPanel';
import { CreatorBar } from './components/CreatorBar';
import { SimCanvas, type SimCanvasHandle } from './components/SimCanvas';
import { createPokeSparks } from './render/effects';
import type { PokePulse, StoryBannerOverlay } from './render/types';
import { TelemetryChart } from './components/TelemetryChart';

const DEFAULT_CREATOR_CONFIG: CreatorStudioConfig = {
  aspect: 'studio',
  showGhosts: true,
  ghostCount: 3,
  showBrain: true,
  showForces: true,
  showTrajectory: true,
  showHud: true,
  watermark: '@xayn0',
  cameraMode: 'champion',
};

const TASK_TABS: Array<{
  id: RobotTaskId;
  shortName: string;
  testId: string;
}> = [
  { id: 'biped', shortName: 'Biped', testId: 'task-tab-biped' },
  { id: 'quadruped', shortName: 'Quadruped', testId: 'task-tab-quadruped' },
  { id: 'carrier', shortName: 'Cargo Carrier', testId: 'task-tab-carrier' },
  { id: 'hopper', shortName: 'Hopper', testId: 'task-tab-hopper' },
];

interface StoryStage {
  generation: number;
  title: string;
  durationSec: number;
  minDurationSec: number;
  genome: Genome;
}

function buildStoryStages(task: RobotTaskId): StoryStage[] {
  const preset = TRAINED_PRESETS[task];
  const sorted = [...preset.milestones].sort((a, b) => a.generation - b.generation);
  const stage1Genome = preset.baseline;
  const stage2Entry = sorted[1] ?? { generation: 8, genome: preset.baseline };
  const stage3Entry = sorted[2] ?? sorted[sorted.length - 1] ?? { generation: 20, genome: preset.champion };
  const champ = preset.champion;

  return [
    {
      generation: stage1Genome.generation,
      title: `Gen ${stage1Genome.generation} · Untrained Fall`,
      durationSec: 3.2,
      minDurationSec: 1.9,
      genome: stage1Genome,
    },
    {
      generation: stage2Entry.generation,
      title: `Gen ${stage2Entry.generation} · Finding Footing`,
      durationSec: 3.8,
      minDurationSec: 2.2,
      genome: stage2Entry.genome,
    },
    {
      generation: stage3Entry.generation,
      title: `Gen ${stage3Entry.generation} · Learning Gait`,
      durationSec: 4.0,
      minDurationSec: 2.4,
      genome: stage3Entry.genome,
    },
    {
      generation: champ.generation,
      title: `Champion (G${champ.generation}) · Full Sprint`,
      durationSec: 5.5,
      minDurationSec: 4.0,
      genome: champ,
    },
  ];
}

function computeSnapshotBestDistance(snap: TrainerSnapshot): number {
  const latest = snap.latestStats?.bestDistance ?? snap.champion.distance;
  const peakHistory = snap.history.reduce((max, h) => Math.max(max, h.bestDistance), 0);
  return Math.max(latest, peakHistory, snap.champion.distance);
}

type ViewportMode = 'live' | 'compare' | 'montage' | 'algo-race';

interface PendingLiveSwarm {
  champion: Genome;
  peers: Genome[];
  config: SimConfig;
  curriculumLevel: number;
  maxGhosts: number;
}

const HIT_STOP_MS = 35;

export function App() {
  const [config, setConfig] = useState<SimConfig>(() => ({
    ...DEFAULT_SIM_CONFIG,
    hiddenLayers: [...DEFAULT_SIM_CONFIG.hiddenLayers] as [number, number],
    rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights },
  }));
  const [snapshot, setSnapshot] = useState<TrainerSnapshot | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [isTrainingLive, setIsTrainingLive] = useState(false);
  const [burstProgress, setBurstProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('live');
  const [milestonePreviewGen, setMilestonePreviewGen] = useState<number | null>(null);
  const [storyModeActive, setStoryModeActive] = useState(false);
  const [storyStageIdx, setStoryStageIdx] = useState(0);
  const [creatorConfig, setCreatorConfig] = useState<CreatorStudioConfig>(DEFAULT_CREATOR_CONFIG);
  const [isRecording, setIsRecording] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** Bumped whenever a trained preset or story stage replaces the run, forcing an immediate live-swarm rebuild. */
  const [presetLoadSeq, setPresetLoadSeq] = useState(0);

  const clientRef = useRef<TrainerClient | null>(null);
  const sfxRef = useRef<RoboticsSfx | null>(null);
  const lastRecordDistanceRef = useRef<number>(0);
  const swarmRef = useRef<LiveSwarmController | null>(null);
  const simCanvasRef = useRef<SimCanvasHandle | null>(null);
  const brainCanvasRef = useRef<BrainCanvasHandle | null>(null);

  // Interpolation double buffers (prev + curr) for butter-smooth 60/120/144Hz rendering
  const prevChampionFrameRef = useRef<RobotFrame | null>(null);
  const lastChampionFrameRef = useRef<RobotFrame | null>(null);
  const prevGhostFramesRef = useRef<RobotFrame[]>([]);
  const lastGhostFramesRef = useRef<RobotFrame[]>([]);
  const interpAlphaRef = useRef<number>(1);

  const trailRef = useRef<Array<{ x: number; y: number }>>([]);
  const pokePulsesRef = useRef<PokePulse[]>([]);
  const cameraXRef = useRef<number>(0);
  const deadTimerRef = useRef<number>(0);
  const hitStopUntilRef = useRef<number>(0);
  const cameraShakeRef = useRef({ x: 0, y: 0, vx: 0, vy: 0 });
  const storyStageElapsedRef = useRef<number>(0);

  const sessionSeqRef = useRef<number>(0);
  const busyStepRef = useRef<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);
  const drawCurrentSceneRef = useRef<(() => void) | null>(null);
  const pendingLiveSwarmRef = useRef<PendingLiveSwarm | null>(null);
  const isTrainingLiveRef = useRef(false);
  const lastStructuralKeyRef = useRef<string>('');

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3400);
  }, []);

  const storyStages = useMemo(() => buildStoryStages(config.task), [config.task]);
  const activeStoryStage = storyModeActive
    ? storyStages[Math.min(storyStageIdx, storyStages.length - 1)]
    : null;

  const effectiveGhostCount = creatorConfig.showGhosts ? (creatorConfig.ghostCount ?? 3) : 0;

  // Active champion genome (Evolution Story stage > inspected milestone > live generation champion)
  const displayedChampion: Genome | null = useMemo(() => {
    if (activeStoryStage) return activeStoryStage.genome;
    if (!snapshot) return null;
    if (milestonePreviewGen !== null) {
      const found = snapshot.milestones.find((m) => m.generation === milestonePreviewGen);
      if (found) return found.genome;
    }
    return snapshot.champion;
  }, [activeStoryStage, snapshot, milestonePreviewGen]);

  const displayedGeneration = useMemo(() => {
    if (activeStoryStage) return activeStoryStage.generation;
    if (milestonePreviewGen !== null) return milestonePreviewGen;
    return snapshot?.generation ?? 0;
  }, [activeStoryStage, snapshot, milestonePreviewGen]);

  const bestDistance = useMemo(() => {
    if (!snapshot) return 0;
    const latest = snapshot.latestStats?.bestDistance ?? snapshot.champion.distance;
    const peakHistory = snapshot.history.reduce((max, h) => Math.max(max, h.bestDistance), 0);
    return Math.max(latest, peakHistory, snapshot.champion.distance);
  }, [snapshot]);

  const bestFitness = useMemo(() => {
    if (!snapshot) return 0;
    return snapshot.latestStats?.bestFitness ?? snapshot.champion.fitness;
  }, [snapshot]);

  const drawCurrentScene = useCallback(() => {
    const swarm = swarmRef.current;
    if (!swarm) return;

    const alpha = isPaused ? 1 : interpAlphaRef.current;
    const smoothFrame = interpolateRobotFrame(
      prevChampionFrameRef.current,
      lastChampionFrameRef.current,
      alpha,
    );
    const smoothGhosts = interpolateGhostFrames(
      prevGhostFramesRef.current,
      lastGhostFramesRef.current,
      alpha,
    );

    let storyBanner: StoryBannerOverlay | null = null;
    if (activeStoryStage) {
      const stageProgress = Math.min(
        1,
        Math.max(0, storyStageElapsedRef.current / Math.max(0.5, activeStoryStage.durationSec)),
      );
      const liveDist = smoothFrame?.distance ?? activeStoryStage.genome.distance;
      storyBanner = {
        stageIndex: storyStageIdx,
        stageCount: storyStages.length,
        generation: activeStoryStage.generation,
        title: activeStoryStage.title,
        subtitle: `${liveDist.toFixed(2)}m · Peak ${activeStoryStage.genome.distance.toFixed(1)}m`,
        stageProgress,
        overallProgress: (storyStageIdx + stageProgress) / Math.max(1, storyStages.length),
      };
    }

    const shake = cameraShakeRef.current;
    simCanvasRef.current?.renderFrame({
      frame: smoothFrame,
      ghostFrames: smoothGhosts,
      terrain: swarm.getTerrain(),
      trail: trailRef.current,
      pokePulses: pokePulsesRef.current,
      cameraShake: shake.x !== 0 || shake.y !== 0 ? { x: shake.x, y: shake.y } : null,
      storyBanner,
      task: config.task,
      algorithm: config.algorithm,
      generation: displayedGeneration,
      bestDistance,
      bestFitness,
      creatorConfig,
      isRecording,
      championGenome: displayedChampion,
      cameraXRef,
      milestoneBanner:
        !activeStoryStage && milestonePreviewGen !== null
          ? `MILESTONE G${milestonePreviewGen}`
          : null,
    });
    brainCanvasRef.current?.renderBrain(lastChampionFrameRef.current);
  }, [
    isPaused,
    activeStoryStage,
    storyStageIdx,
    storyStages.length,
    config.task,
    config.algorithm,
    displayedGeneration,
    bestDistance,
    bestFitness,
    creatorConfig,
    isRecording,
    displayedChampion,
    milestonePreviewGen,
  ]);

  useEffect(() => {
    drawCurrentSceneRef.current = drawCurrentScene;
  }, [drawCurrentScene]);

  useEffect(() => {
    isTrainingLiveRef.current = isTrainingLive;
  }, [isTrainingLive]);

  /** Builds a fresh live swarm from `payload`, resets playback state and steps Frame 1. */
  const installSwarm = useCallback((payload: PendingLiveSwarm): LiveSwarmController => {
    const swarm = createLiveSwarm(
      [payload.champion, ...payload.peers],
      payload.config,
      payload.curriculumLevel,
      payload.maxGhosts,
    );
    swarmRef.current = swarm;
    trailRef.current = [];
    pokePulsesRef.current = [];
    deadTimerRef.current = 0;
    storyStageElapsedRef.current = 0;
    interpAlphaRef.current = 1;

    // Immediately step one frame so the robot & neural activations appear on Frame 1
    const first = swarm.step(FRAME_DT);
    prevChampionFrameRef.current = first.championFrame;
    lastChampionFrameRef.current = first.championFrame;
    prevGhostFramesRef.current = first.ghostFrames;
    lastGhostFramesRef.current = first.ghostFrames;
    cameraXRef.current = first.championFrame.torsoX + 0.5;
    trailRef.current.push({ x: first.championFrame.torsoX, y: first.championFrame.torsoY });
    return swarm;
  }, []);

  // Core arena parameters: when any of these change the swarm is rebuilt immediately.
  const structuralKey = [
    snapshot?.config.task,
    snapshot?.config.terrain,
    snapshot?.config.gravity,
    snapshot?.config.seed,
    milestonePreviewGen,
    storyModeActive ? `story-${storyStageIdx}` : 'live',
    effectiveGhostCount,
    presetLoadSeq,
  ].join('|');

  // Rebuild the live swarm whenever champion, story stage, ghost count, milestone, or physics environment changes
  useEffect(() => {
    if (!snapshot || !displayedChampion) return;

    const maxGhosts = storyModeActive || milestonePreviewGen !== null ? 0 : effectiveGhostCount;
    const peerGenomes =
      maxGhosts === 0
        ? []
        : snapshot.population
            .filter((g) => g.id !== displayedChampion.id)
            .slice(0, maxGhosts);
    const payload: PendingLiveSwarm = {
      champion: displayedChampion,
      peers: peerGenomes,
      config: storyModeActive
        ? {
            ...snapshot.config,
            terrain: 'flat',
            gravity: DEFAULT_SIM_CONFIG.gravity,
          }
        : snapshot.config,
      curriculumLevel: storyModeActive ? 1 : snapshot.curriculumLevel,
      maxGhosts,
    };

    const structuralChanged = lastStructuralKeyRef.current !== structuralKey;
    if (isTrainingLiveRef.current && !structuralChanged && swarmRef.current) {
      pendingLiveSwarmRef.current = payload;
      return;
    }
    lastStructuralKeyRef.current = structuralKey;
    pendingLiveSwarmRef.current = null;

    installSwarm(payload);
    drawCurrentSceneRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedChampion, structuralKey, snapshot?.curriculumLevel]);

  // Leaving "Train Live": adopt any parked champion right away instead of waiting for an episode end.
  useEffect(() => {
    if (isTrainingLive) return;
    const pending = pendingLiveSwarmRef.current;
    if (!pending) return;
    pendingLiveSwarmRef.current = null;
    installSwarm(pending);
    drawCurrentSceneRef.current?.();
  }, [isTrainingLive, installSwarm]);

  // Non-live modes stop background evolution and Story Mode
  useEffect(() => {
    if (viewportMode !== 'live') {
      setIsTrainingLive(false);
      setStoryModeActive(false);
    }
  }, [viewportMode]);

  // Instant Trained Boot: immediately load verified baked biped champion so Frame 1 shows smooth upright walking!
  useEffect(() => {
    let cancelled = false;
    const client = new TrainerClient();
    const sfx = createRoboticsSfx();
    clientRef.current = client;
    sfxRef.current = sfx;
    const seq = ++sessionSeqRef.current;

    const boot = async () => {
      try {
        await client.init(config);
        const booted = await client.loadPreset(TRAINED_PRESETS.biped);
        if (!cancelled && sessionSeqRef.current === seq) {
          setSnapshot(booted);
          setConfig(booted.config);
          lastRecordDistanceRef.current = computeSnapshotBestDistance(booted);
        }
      } catch (err) {
        if (!cancelled) {
          notify(err instanceof Error ? err.message : 'Failed to initialize trainer');
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      client.dispose();
      sfx.dispose();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
      if (sfxRef.current === sfx) {
        sfxRef.current = null;
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
    // Boot once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-render current frame when visual creator settings change while paused
  useEffect(() => {
    if (viewportMode === 'live') {
      drawCurrentScene();
    }
  }, [creatorConfig, isRecording, viewportMode, drawCurrentScene]);

  // 60/120fps interpolated continuous live swarm playback loop with hit-stop & spring shake
  useEffect(() => {
    if (viewportMode !== 'live') return;
    let rafId = 0;
    let lastNow = performance.now();
    let accumulator = 0;

    const loop = (now: number) => {
      const elapsedSec = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;

      // Damped harmonic spring camera shake update
      const sh = cameraShakeRef.current;
      if (
        Math.abs(sh.x) > 0.04 ||
        Math.abs(sh.y) > 0.04 ||
        Math.abs(sh.vx) > 0.04 ||
        Math.abs(sh.vy) > 0.04
      ) {
        const dt = Math.min(0.033, elapsedSec || 0.016);
        const stiffness = 320;
        const damping = 19;
        sh.vx += (-stiffness * sh.x - damping * sh.vx) * dt;
        sh.vy += (-stiffness * sh.y - damping * sh.vy) * dt;
        sh.x += sh.vx * dt;
        sh.y += sh.vy * dt;
      } else {
        sh.x = 0;
        sh.y = 0;
        sh.vx = 0;
        sh.vy = 0;
      }

      const inHitStop = now < hitStopUntilRef.current;
      let swarm = swarmRef.current;
      if (swarm && !isPaused && !inHitStop) {
        accumulator += elapsedSec * playbackSpeed;
        const maxSubSteps = Math.max(2, Math.ceil(playbackSpeed * 2));
        let stepped = 0;

        while (accumulator >= FRAME_DT && stepped < maxSubSteps) {
          // Shift double buffers before physics step
          prevChampionFrameRef.current = lastChampionFrameRef.current;
          prevGhostFramesRef.current = lastGhostFramesRef.current;

          const res = swarm.step(FRAME_DT);
          lastChampionFrameRef.current = res.championFrame;
          lastGhostFramesRef.current = res.ghostFrames;

          if (!res.championFrame.alive) {
            deadTimerRef.current += FRAME_DT;
          } else {
            deadTimerRef.current = 0;
          }

          const trail = trailRef.current;
          const prevPt = trail[trail.length - 1];
          if (
            !prevPt ||
            Math.hypot(res.championFrame.torsoX - prevPt.x, res.championFrame.torsoY - prevPt.y) >
              0.04
          ) {
            trail.push({ x: res.championFrame.torsoX, y: res.championFrame.torsoY });
            if (trail.length > 160) trail.shift();
          }

          if (storyModeActive && activeStoryStage) {
            storyStageElapsedRef.current += FRAME_DT;
            const earlyFallDone =
              deadTimerRef.current >= 0.75 &&
              storyStageElapsedRef.current >= activeStoryStage.minDurationSec;
            if (storyStageElapsedRef.current >= activeStoryStage.durationSec || earlyFallDone) {
              storyStageElapsedRef.current = 0;
              setStoryStageIdx((idx) => (idx + 1) % storyStages.length);
              accumulator = 0;
              break;
            }
          } else {
            const episodeLimit = swarm.getConfig().episodeSeconds;
            if (res.done || res.time >= episodeLimit || deadTimerRef.current >= 0.85) {
              const pending = pendingLiveSwarmRef.current;
              if (pending) {
                pendingLiveSwarmRef.current = null;
                swarm = installSwarm(pending);
              } else {
                swarm.reset();
                trailRef.current = [];
                deadTimerRef.current = 0;
                const fresh = swarm.step(FRAME_DT);
                prevChampionFrameRef.current = fresh.championFrame;
                lastChampionFrameRef.current = fresh.championFrame;
                prevGhostFramesRef.current = fresh.ghostFrames;
                lastGhostFramesRef.current = fresh.ghostFrames;
                cameraXRef.current = fresh.championFrame.torsoX + 0.5;
              }
              accumulator = 0;
              break;
            }
          }

          accumulator -= FRAME_DT;
          stepped += 1;
        }

        // Fractional interpolation weight for silky 60/120/144Hz rendering
        interpAlphaRef.current = Math.min(1, Math.max(0, accumulator / FRAME_DT));
      }

      if (pokePulsesRef.current.length > 0) {
        pokePulsesRef.current = pokePulsesRef.current.filter(
          (p) => now - p.createdAt <= p.durationMs,
        );
      }

      drawCurrentSceneRef.current?.();
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [
    isPaused,
    playbackSpeed,
    viewportMode,
    installSwarm,
    storyModeActive,
    activeStoryStage,
    storyStages.length,
  ]);

  // Continuous background "Train Live" evolution loop
  useEffect(() => {
    if (!isTrainingLive || burstProgress !== null) return;
    let cancelled = false;
    let timerId: number | null = null;

    const runStep = async () => {
      if (cancelled || busyStepRef.current) return;
      const client = clientRef.current;
      if (!client) return;

      const seq = sessionSeqRef.current;
      busyStepRef.current = true;
      try {
        const nextSnapshot = await client.stepGenerations(1);
        if (!cancelled && sessionSeqRef.current === seq) {
          setSnapshot(nextSnapshot);
          const nextBest = computeSnapshotBestDistance(nextSnapshot);
          if (nextBest >= lastRecordDistanceRef.current + 0.4) {
            lastRecordDistanceRef.current = nextBest;
            sfxRef.current?.playNewRecord();
          }
        }
      } catch (err) {
        if (!cancelled) {
          setIsTrainingLive(false);
          notify(err instanceof Error ? err.message : 'Live training paused due to error');
        }
      } finally {
        busyStepRef.current = false;
      }

      if (!cancelled) {
        timerId = window.setTimeout(() => {
          void runStep();
        }, 45);
      }
    };

    timerId = window.setTimeout(() => {
      void runStep();
    }, 30);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [isTrainingLive, burstProgress, notify]);

  const reinitializeWithConfig = useCallback(
    async (nextConfig: SimConfig, message?: string) => {
      const client = clientRef.current;
      if (!client) return;

      setIsTrainingLive(false);
      setBurstProgress(null);
      setMilestonePreviewGen(null);
      setStoryModeActive(false);
      setViewportMode('live');
      setConfig(nextConfig);

      const seq = ++sessionSeqRef.current;
      busyStepRef.current = true;
      try {
        await client.init(nextConfig);
        const gen1 = await client.stepGenerations(1);
        if (sessionSeqRef.current === seq) {
          setSnapshot(gen1);
          setConfig(gen1.config);
          lastRecordDistanceRef.current = computeSnapshotBestDistance(gen1);
          if (message) notify(message);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to switch simulation config');
      } finally {
        busyStepRef.current = false;
      }
    },
    [notify],
  );

  const handleSelectTask = (task: RobotTaskId) => {
    if (task === config.task) return;
    const nextConfig: SimConfig = {
      ...config,
      task,
      rewardWeights: { ...config.rewardWeights },
      hiddenLayers: [...config.hiddenLayers] as [number, number],
    };
    void reinitializeWithConfig(nextConfig, `Switched to ${TASK_METADATA[task].name}`);
  };

  const handleUpdateConfig = async (patch: Partial<SimConfig>) => {
    const nextConfig: SimConfig = {
      ...config,
      ...patch,
      rewardWeights: patch.rewardWeights
        ? { ...config.rewardWeights, ...patch.rewardWeights }
        : { ...config.rewardWeights },
      hiddenLayers: patch.hiddenLayers
        ? ([...patch.hiddenLayers] as [number, number])
        : ([...config.hiddenLayers] as [number, number]),
    };
    setConfig(nextConfig);

    const client = clientRef.current;
    if (!client) return;
    const seq = sessionSeqRef.current;
    try {
      const updated = await client.updateConfig(patch);
      if (sessionSeqRef.current === seq) {
        setSnapshot(updated);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update configuration');
    }
  };

  const handleUpdateRewardWeights = (patch: Partial<RewardWeights>) => {
    void handleUpdateConfig({
      rewardWeights: {
        ...config.rewardWeights,
        ...patch,
      },
    });
  };

  const handleTurboBurst = async () => {
    const client = clientRef.current;
    if (!client || burstProgress !== null) return;

    setIsTrainingLive(false);
    setMilestonePreviewGen(null);
    setStoryModeActive(false);
    const total = 10;
    const seq = sessionSeqRef.current;
    setBurstProgress({ completed: 0, total });
    busyStepRef.current = true;

    try {
      let last: TrainerSnapshot | null = null;
      for (let i = 0; i < total; i++) {
        if (sessionSeqRef.current !== seq) return;
        const stepSnap = await client.stepGenerations(1);
        if (sessionSeqRef.current !== seq) return;
        last = stepSnap;
        setSnapshot(stepSnap);
        setBurstProgress({ completed: i + 1, total });
      }
      if (last) {
        lastRecordDistanceRef.current = computeSnapshotBestDistance(last);
        sfxRef.current?.playTurboComplete();
        notify(
          `Turbo Burst complete · Gen ${last.generation} (${(
            last.latestStats?.bestDistance ?? last.champion.distance
          ).toFixed(2)}m)`,
        );
      }
    } catch (err) {
      if (sessionSeqRef.current === seq) {
        notify(err instanceof Error ? err.message : 'Turbo burst failed');
      }
    } finally {
      if (sessionSeqRef.current === seq) {
        busyStepRef.current = false;
        setBurstProgress(null);
      }
    }
  };

  const handleLoadPreset = async () => {
    const client = clientRef.current;
    if (!client) return;
    const preset = TRAINED_PRESETS[config.task];

    setIsTrainingLive(false);
    setBurstProgress(null);
    setMilestonePreviewGen(null);
    setStoryModeActive(false);
    setViewportMode('live');

    const nextConfig: SimConfig = {
      ...config,
      algorithm: 'es',
      terrain: 'flat',
      hiddenLayers: [...DEFAULT_SIM_CONFIG.hiddenLayers] as [number, number],
      gravity: DEFAULT_SIM_CONFIG.gravity,
      episodeSeconds: DEFAULT_SIM_CONFIG.episodeSeconds,
      rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights },
    };
    setConfig(nextConfig);

    const seq = ++sessionSeqRef.current;
    busyStepRef.current = true;
    try {
      await client.init(nextConfig);
      const loaded = await client.loadPreset(preset);
      if (sessionSeqRef.current === seq) {
        setConfig(loaded.config);
        setPresetLoadSeq((n) => n + 1);
        setSnapshot(loaded);
        lastRecordDistanceRef.current = computeSnapshotBestDistance(loaded);
        sfxRef.current?.playPresetLoaded();
        notify(
          `Loaded ${preset.label} (Gen ${preset.champion.generation}, ${preset.champion.distance.toFixed(2)}m) — try Evolution Story or Algo Race!`,
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load trained champion preset');
    } finally {
      busyStepRef.current = false;
    }
  };

  const handleToggleEvolutionStory = () => {
    if (storyModeActive) {
      setStoryModeActive(false);
      notify('Exited Evolution Story reel');
      return;
    }
    setIsTrainingLive(false);
    setMilestonePreviewGen(null);
    setViewportMode('live');
    setIsPaused(false);
    setStoryStageIdx(0);
    setStoryModeActive(true);
    setPresetLoadSeq((n) => n + 1);
    notify(`Evolution Story · ${TASK_METADATA[config.task].name} (Fall → Learn → Sprint)`);
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      sfxRef.current?.setEnabled(next);
      return next;
    });
  };

  const handlePoke = useCallback(
    (fx = -150, fy = 55, worldX?: number, worldY?: number) => {
      const swarm = swarmRef.current;
      if (!swarm) return;
      swarm.pokeChampion(fx, fy);
      sfxRef.current?.playPoke();

      const now = performance.now();
      // 35ms tactile hit-stop micro-freeze
      hitStopUntilRef.current = now + HIT_STOP_MS;

      // Damped spring camera shake velocity kick proportional to force
      const sh = cameraShakeRef.current;
      sh.vx += Math.max(-240, Math.min(240, fx * 1.1));
      sh.vy += Math.max(-200, Math.min(200, -fy * 1.1));

      const frame = lastChampionFrameRef.current;
      const px = worldX ?? frame?.torsoX ?? 0;
      const py = worldY ?? frame?.torsoY ?? 0.6;
      const newtons = Math.max(1, Math.round(Math.hypot(fx, fy)));
      const sign = fx < 0 ? '-' : '+';

      pokePulsesRef.current.push({
        x: px,
        y: py,
        createdAt: now,
        durationMs: 720,
        label: `${sign}${newtons} N`,
        fx,
        fy,
        sparks: createPokeSparks(fx, fy, 18),
      });
      drawCurrentScene();
    },
    [drawCurrentScene],
  );

  const handleResetTraining = () => {
    const nextConfig: SimConfig = {
      ...config,
      seed: Math.floor(Date.now() % 1_000_000_000),
      rewardWeights: { ...config.rewardWeights },
      hiddenLayers: [...config.hiddenLayers] as [number, number],
    };
    void reinitializeWithConfig(nextConfig, 'Training reset — Fresh Gen 1 population');
  };

  const handleExportBrain = () => {
    if (!snapshot || !displayedChampion) {
      notify('No trained brain available to export yet.');
      return;
    }
    const json = exportBrainJson(
      displayedChampion,
      snapshot.config,
      milestonePreviewGen !== null || storyModeActive ? undefined : (snapshot.latestStats ?? undefined),
    );
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `evobot-${snapshot.config.task}-gen${displayedGeneration}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    notify(`Exported ${TASK_METADATA[snapshot.config.task].name} Gen ${displayedGeneration} brain`);
  };

  const handleImportBrainFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = importBrainJson(text);
      if (!imported) {
        notify('Invalid EvoBot brain JSON file.');
        return;
      }

      const client = clientRef.current;
      if (!client) return;

      setIsTrainingLive(false);
      setBurstProgress(null);
      setMilestonePreviewGen(null);
      setStoryModeActive(false);
      setViewportMode('live');

      const seq = ++sessionSeqRef.current;
      const nextConfig: SimConfig = {
        ...config,
        ...(imported.recommendedConfig ?? {}),
        task: imported.task,
        hiddenLayers: imported.hiddenLayers,
      };
      setConfig(nextConfig);

      await client.init(nextConfig);
      const injected = await client.injectBrain(imported.genome.weights);
      if (sessionSeqRef.current === seq) {
        setSnapshot(injected);
        lastRecordDistanceRef.current = computeSnapshotBestDistance(injected);
        notify(`Loaded ${TASK_METADATA[imported.task].name} brain (Gen ${imported.genome.generation})`);
      }
    } catch {
      notify('Could not read the selected brain file.');
    }
  };

  const taskMeta = TASK_METADATA[config.task];

  return (
    <div
      data-testid="evobot-app"
      className="evo-bg-grid min-h-screen w-full text-slate-100 flex flex-col overflow-x-hidden"
    >
      {/* Top Robotics Studio Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#050812]/88 backdrop-blur-xl">
        <div className="mx-auto max-w-[1600px] px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/25 via-sky-500/15 to-emerald-500/25 border border-cyan-400/35 shadow-[0_0_20px_rgba(34,211,238,0.18)]">
              <Bot className="h-5 w-5 text-cyan-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-extrabold tracking-tight bg-gradient-to-r from-cyan-300 via-sky-200 to-emerald-300 bg-clip-text text-transparent truncate">
                  EvoBot Studio
                </h1>
                <span className="hidden sm:inline-flex items-center rounded-full bg-cyan-500/10 border border-cyan-400/25 px-2 py-0.5 text-[10px] font-mono text-cyan-300">
                  v2.0 · 2D Physics + NN
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate max-w-[230px] sm:max-w-xs">
                {taskMeta.tagline}
              </p>
            </div>
          </div>

          {/* Robot Task Switcher Tabs */}
          <nav
            aria-label="Robot tasks"
            className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-900/90 border border-slate-800 p-1 max-w-full"
          >
            {TASK_TABS.map((tab) => {
              const active = config.task === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={tab.testId}
                  aria-pressed={active}
                  onClick={() => handleSelectTask(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-cyan-500/25 to-emerald-500/20 text-cyan-200 border border-cyan-400/45 shadow-[0_0_16px_rgba(34,211,238,0.18)]'
                      : 'text-slate-400 hover:text-slate-100 border border-transparent'
                  }`}
                >
                  {tab.id === 'biped' && <Footprints className="h-3.5 w-3.5" />}
                  {tab.id === 'quadruped' && <Activity className="h-3.5 w-3.5" />}
                  {tab.id === 'carrier' && <Box className="h-3.5 w-3.5 text-amber-300" />}
                  {tab.id === 'hopper' && <ArrowUpRight className="h-3.5 w-3.5 text-emerald-300" />}
                  <span>{tab.shortName}</span>
                </button>
              );
            })}
          </nav>

          {/* Live Telemetry Readouts + Sound Toggle + Cross-Link */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-xl bg-slate-900/85 border border-slate-800 px-2.5 py-1.5 text-xs font-mono evo-tabular">
              <span className="text-[10px] uppercase text-slate-400">Gen</span>
              <span data-testid="gen-counter" className="font-bold text-cyan-300">
                {snapshot ? snapshot.generation : 0}
              </span>
              <span className="text-slate-700">|</span>
              <span className="text-[10px] uppercase text-slate-400">Best</span>
              <span data-testid="best-distance-stat" className="font-bold text-emerald-300">
                {bestDistance.toFixed(2)}m
              </span>
              <span className="text-slate-700">|</span>
              <span className="text-[10px] uppercase text-slate-400">Fit</span>
              <span data-testid="best-fitness-stat" className="font-bold text-sky-300">
                {bestFitness.toFixed(1)}
              </span>
            </div>

            <button
              type="button"
              data-testid="btn-sound-toggle"
              aria-pressed={soundEnabled}
              aria-label={soundEnabled ? 'Mute robotics sound effects' : 'Enable robotics sound effects'}
              title={soundEnabled ? 'Robotics SFX: On' : 'Robotics SFX: Muted'}
              onClick={handleToggleSound}
              className={`inline-flex items-center justify-center rounded-xl border p-1.5 transition cursor-pointer ${
                soundEnabled
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.18)]'
                  : 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:text-slate-100 hover:border-slate-500'
              }`}
            >
              {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            </button>

            <a
              href="https://xayn0.github.io/pocketplay-os/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-400/50 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition"
            >
              <span>Open PocketPlay OS</span>
              <ExternalLink className="h-3 w-3 text-cyan-300" />
            </a>
          </div>
        </div>
      </header>

      {/* Main Responsive Workspace */}
      <main className="mx-auto w-full max-w-[1600px] flex-1 p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-start">
        {/* Left/Primary Stage Column */}
        <div className="lg:col-span-8 flex flex-col gap-3 min-w-0">
          {/* Action Toolbar */}
          <div className="evo-glass rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="btn-play-pause"
                onClick={() => setIsPaused((p) => !p)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer border ${
                  isPaused
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                    : 'bg-slate-900/90 border-slate-700 text-slate-100 hover:border-slate-500'
                }`}
              >
                {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                <span>{isPaused ? 'Resume' : 'Pause'}</span>
              </button>

              <button
                type="button"
                aria-pressed={isTrainingLive}
                disabled={viewportMode !== 'live'}
                title={viewportMode !== 'live' ? 'Return to the live arena to train live' : undefined}
                onClick={() => {
                  setStoryModeActive(false);
                  setIsTrainingLive((live) => !live);
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed border ${
                  isTrainingLive
                    ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200 shadow-[0_0_16px_rgba(52,211,153,0.22)]'
                    : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:border-emerald-400/50'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                <span>{isTrainingLive ? 'Stop Live Train' : 'Train Live'}</span>
              </button>

              <button
                type="button"
                data-testid="btn-turbo-burst"
                disabled={burstProgress !== null}
                onClick={() => void handleTurboBurst()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500/25 to-sky-500/25 hover:from-cyan-500/35 hover:to-sky-500/35 disabled:opacity-60 border border-cyan-400/55 px-3 py-1.5 text-xs font-bold text-cyan-100 transition cursor-pointer shadow-[0_0_16px_rgba(34,211,238,0.16)]"
              >
                <Zap className="h-3.5 w-3.5 text-cyan-300" />
                <span>
                  {burstProgress
                    ? `Evolving ${burstProgress.completed}/${burstProgress.total}`
                    : '+10 Gens Turbo'}
                </span>
              </button>

              <button
                type="button"
                data-testid="btn-load-preset"
                onClick={() => void handleLoadPreset()}
                title={`Load pre-evolved ${TRAINED_PRESETS[config.task].label} champion & milestones`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500/20 via-teal-500/20 to-amber-500/25 hover:from-emerald-500/30 hover:to-amber-500/35 border border-amber-400/50 px-3 py-1.5 text-xs font-bold text-amber-100 transition cursor-pointer shadow-[0_0_16px_rgba(251,191,36,0.16)]"
              >
                <Trophy className="h-3.5 w-3.5 text-amber-300" />
                <span>Trained Champion</span>
              </button>

              <button
                type="button"
                data-testid="btn-evolution-story"
                aria-pressed={storyModeActive}
                onClick={handleToggleEvolutionStory}
                title="Auto-play 4-stage Fall → Learn → Sprint evolution showcase reel"
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer border ${
                  storyModeActive
                    ? 'bg-gradient-to-r from-cyan-500/35 to-emerald-500/35 border-cyan-300/75 text-white shadow-[0_0_18px_rgba(34,211,238,0.28)]'
                    : 'bg-slate-900/90 border-indigo-400/45 text-indigo-200 hover:border-cyan-400/60 hover:text-white'
                }`}
              >
                <Film className="h-3.5 w-3.5 text-cyan-300" />
                <span>{storyModeActive ? 'Stop Story' : 'Evolution Story'}</span>
              </button>

              <button
                type="button"
                data-testid="btn-poke"
                onClick={() => handlePoke(-150, 55)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/45 px-3 py-1.5 text-xs font-bold text-rose-200 transition cursor-pointer"
              >
                <Hand className="h-3.5 w-3.5 text-rose-300" />
                <span>Poke Bot</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="mode-algo-race"
                aria-pressed={viewportMode === 'algo-race'}
                disabled={isRecording}
                title={isRecording ? 'Stop recording before switching view' : 'Race OpenAI ES vs Elitist GA vs Hybrid ES+GA live'}
                onClick={() =>
                  setViewportMode((m) => (m === 'algo-race' ? 'live' : 'algo-race'))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
                  viewportMode === 'algo-race'
                    ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200 shadow-[0_0_14px_rgba(52,211,153,0.2)]'
                    : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
                }`}
              >
                <Flag className="h-3.5 w-3.5 text-emerald-300" />
                <span>Algo Race</span>
              </button>

              <button
                type="button"
                data-testid="btn-compare-mode"
                aria-pressed={viewportMode === 'compare'}
                disabled={isRecording}
                title={isRecording ? 'Stop recording before switching view' : undefined}
                onClick={() =>
                  setViewportMode((m) => (m === 'compare' ? 'live' : 'compare'))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
                  viewportMode === 'compare'
                    ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200'
                    : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span>Compare</span>
              </button>

              <button
                type="button"
                data-testid="btn-montage-mode"
                aria-pressed={viewportMode === 'montage'}
                disabled={isRecording}
                title={isRecording ? 'Stop recording before switching view' : undefined}
                onClick={() =>
                  setViewportMode((m) => (m === 'montage' ? 'live' : 'montage'))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
                  viewportMode === 'montage'
                    ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
                    : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
                }`}
              >
                <Clapperboard className="h-3.5 w-3.5" />
                <span>Montage</span>
              </button>

              <button
                type="button"
                data-testid="btn-reset-training"
                onClick={handleResetTraining}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/85 hover:bg-slate-800 border border-slate-700/80 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:text-white transition cursor-pointer"
                title="Reset training to a fresh Gen 1 population"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Reset</span>
              </button>
            </div>
          </div>

          {/* Primary Physics Viewport OR Algo Race / Compare / Montage Mode */}
          {viewportMode === 'live' || !snapshot || !displayedChampion ? (
            <SimCanvas
              ref={simCanvasRef}
              creatorConfig={creatorConfig}
              isRecording={isRecording}
              isPaused={isPaused}
              isTrainingLive={isTrainingLive}
              burstProgress={burstProgress}
              milestonePreviewGen={milestonePreviewGen}
              isStoryMode={storyModeActive}
              onExitMilestonePreview={() => setMilestonePreviewGen(null)}
              onExitStoryMode={() => setStoryModeActive(false)}
              onCanvasPoke={handlePoke}
            />
          ) : viewportMode === 'algo-race' ? (
            <AlgoRaceView
              config={snapshot.config}
              playbackSpeed={playbackSpeed}
              creatorConfig={creatorConfig}
              onClose={() => setViewportMode('live')}
            />
          ) : (
            <CompareView
              mode={viewportMode}
              config={snapshot.config}
              curriculumLevel={snapshot.curriculumLevel}
              milestones={snapshot.milestones}
              champion={displayedChampion}
              generation={displayedGeneration}
              creatorConfig={creatorConfig}
              onClose={() => setViewportMode('live')}
            />
          )}

          {/* Creator Studio Framing & 60fps Video Recorder */}
          <CreatorBar
            creatorConfig={creatorConfig}
            onChange={(patch) => setCreatorConfig((prev) => ({ ...prev, ...patch }))}
            getCanvas={() => simCanvasRef.current?.getCanvas() ?? null}
            task={config.task}
            generation={displayedGeneration}
            isRecording={isRecording}
            onRecordingChange={setIsRecording}
            onNotify={notify}
            isLiveViewport={viewportMode === 'live'}
          />

          {/* Live Evolution Telemetry Chart + Clickable Milestones */}
          <TelemetryChart
            history={snapshot?.history ?? []}
            milestones={snapshot?.milestones ?? []}
            activeMilestoneGen={milestonePreviewGen}
            onSelectMilestone={(gen) => {
              setStoryModeActive(false);
              setMilestonePreviewGen(gen);
              if (gen !== null) {
                setViewportMode('live');
                notify(`Previewing Gen ${gen} milestone champion`);
              }
            }}
          />
        </div>

        {/* Right Sidebar: Live Neural Network Brain + Lab Control Panel */}
        <aside className="lg:col-span-4 flex flex-col gap-3 min-w-0">
          <BrainCanvas
            ref={brainCanvasRef}
            task={config.task}
            champion={displayedChampion}
            generation={displayedGeneration}
          />

          <ControlPanel
            config={config}
            playbackSpeed={playbackSpeed}
            onUpdateConfig={(patch) => void handleUpdateConfig(patch)}
            onUpdateRewardWeights={handleUpdateRewardWeights}
            onChangeSpeed={setPlaybackSpeed}
            onExportBrain={handleExportBrain}
            onImportBrainFile={(file) => void handleImportBrainFile(file)}
            isBusy={burstProgress !== null}
          />
        </aside>
      </main>

      {/* Non-blocking Toast Banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl bg-slate-900/95 border border-cyan-400/45 px-3.5 py-2.5 text-xs font-medium text-cyan-100 shadow-[0_8px_30px_rgba(0,0,0,0.55)] backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
