import { useCallback, useEffect, useEffectEvent, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { RoboticsSfx } from '../audio/sfx';
import type { StoryStage } from '../app/storyStages';
import type { BrainCanvasHandle } from '../components/BrainCanvas';
import type { SimCanvasHandle } from '../components/SimCanvas';
import { FRAME_DT, interpolateGhostFrames, interpolateRobotFrame } from '../physics';
import { createPokeSparks } from '../render/effects';
import type { PokePulse, StoryBannerOverlay } from '../render/types';
import { createLiveSwarm, type LiveSwarmController, type TrainerSnapshot } from '../simulation';
import { DEFAULT_SIM_CONFIG, type CreatorStudioConfig, type Genome, type RobotFrame, type SimConfig } from '../types/sim';

/**
 * Drives the live arena: a champion plus a few "ghost" population members simulated on the main
 * thread at a fixed 60 Hz physics rate, rendered with interpolation at the display's refresh rate.
 *
 * The physics runs in a fixed-timestep accumulator loop; rendering blends the last two physics
 * frames by the leftover fraction, so 120/144 Hz displays get smooth motion without changing the
 * simulation.
 */

interface PendingLiveSwarm {
  champion: Genome;
  peers: Genome[];
  config: SimConfig;
  curriculumLevel: number;
  maxGhosts: number;
}

export interface LiveArenaOptions {
  snapshot: TrainerSnapshot | null;
  config: SimConfig;
  displayedChampion: Genome | null;
  displayedGeneration: number;
  bestDistance: number;
  bestFitness: number;
  creatorConfig: CreatorStudioConfig;
  effectiveGhostCount: number;
  isRecording: boolean;
  isPaused: boolean;
  isTrainingLive: boolean;
  playbackSpeed: number;
  isLiveViewport: boolean;
  milestonePreviewGen: number | null;
  storyModeActive: boolean;
  storyStageIdx: number;
  storyStages: StoryStage[];
  activeStoryStage: StoryStage | null;
  setStoryStageIdx: Dispatch<SetStateAction<number>>;
  /** Bumped when a preset or story stage must force a rebuild even if nothing else changed. */
  presetLoadSeq: number;
  sfxRef: RefObject<RoboticsSfx | null>;
}

const HIT_STOP_MS = 35;
const MAX_TRAIL_POINTS = 160;
/** A champion that has been down this long (s) ends the episode early. */
const DEAD_RESET_SECONDS = 0.85;
const STORY_FALL_SECONDS = 0.75;

export function useLiveArena(options: LiveArenaOptions) {
  const {
    snapshot,
    config,
    displayedChampion,
    displayedGeneration,
    bestDistance,
    bestFitness,
    creatorConfig,
    effectiveGhostCount,
    isRecording,
    isPaused,
    isTrainingLive,
    playbackSpeed,
    isLiveViewport,
    milestonePreviewGen,
    storyModeActive,
    storyStageIdx,
    storyStages,
    activeStoryStage,
    setStoryStageIdx,
    presetLoadSeq,
    sfxRef,
  } = options;

  const simCanvasRef = useRef<SimCanvasHandle | null>(null);
  const brainCanvasRef = useRef<BrainCanvasHandle | null>(null);
  const swarmRef = useRef<LiveSwarmController | null>(null);

  // Interpolation double buffers (previous + current physics frame).
  const prevChampionFrameRef = useRef<RobotFrame | null>(null);
  const lastChampionFrameRef = useRef<RobotFrame | null>(null);
  const prevGhostFramesRef = useRef<RobotFrame[]>([]);
  const lastGhostFramesRef = useRef<RobotFrame[]>([]);
  const interpAlphaRef = useRef(1);

  const trailRef = useRef<Array<{ x: number; y: number }>>([]);
  const pokePulsesRef = useRef<PokePulse[]>([]);
  const cameraXRef = useRef(0);
  const deadTimerRef = useRef(0);
  const hitStopUntilRef = useRef(0);
  const cameraShakeRef = useRef({ x: 0, y: 0, vx: 0, vy: 0 });
  const storyStageElapsedRef = useRef(0);
  const drawCurrentSceneRef = useRef<(() => void) | null>(null);
  /** A new champion that arrived while training live; adopted at the next episode boundary. */
  const pendingLiveSwarmRef = useRef<PendingLiveSwarm | null>(null);
  const lastStructuralKeyRef = useRef('');

  const drawCurrentScene = useCallback(() => {
    const swarm = swarmRef.current;
    if (!swarm) return;

    const alpha = isPaused ? 1 : interpAlphaRef.current;
    const smoothFrame = interpolateRobotFrame(prevChampionFrameRef.current, lastChampionFrameRef.current, alpha);
    const smoothGhosts = interpolateGhostFrames(prevGhostFramesRef.current, lastGhostFramesRef.current, alpha);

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
      milestoneBanner: !activeStoryStage && milestonePreviewGen !== null ? `MILESTONE G${milestonePreviewGen}` : null,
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

  /** Builds a fresh live swarm from `payload`, resets playback state and steps frame 1. */
  const installSwarm = useCallback((payload: PendingLiveSwarm): LiveSwarmController => {
    const swarm = createLiveSwarm([payload.champion, ...payload.peers], payload.config, payload.curriculumLevel, payload.maxGhosts);
    swarmRef.current = swarm;
    trailRef.current = [];
    pokePulsesRef.current = [];
    deadTimerRef.current = 0;
    storyStageElapsedRef.current = 0;
    interpAlphaRef.current = 1;

    // Step one frame immediately so the robot and network activations appear on frame 1.
    const first = swarm.step(FRAME_DT);
    prevChampionFrameRef.current = first.championFrame;
    lastChampionFrameRef.current = first.championFrame;
    prevGhostFramesRef.current = first.ghostFrames;
    lastGhostFramesRef.current = first.ghostFrames;
    cameraXRef.current = first.championFrame.torsoX + 0.5;
    trailRef.current.push({ x: first.championFrame.torsoX, y: first.championFrame.torsoY });
    return swarm;
  }, []);

  // Arena parameters whose change must rebuild the swarm immediately, even while training live.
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

  /**
   * Rebuilds (or, while training live, parks) the swarm for a new champion / arena. An Effect Event:
   * it reads the latest snapshot and view state, but only the effect below decides *when* it runs.
   */
  const onArenaChanged = useEffectEvent((champion: Genome | null, key: string) => {
    if (!snapshot || !champion) return;

    const maxGhosts = storyModeActive || milestonePreviewGen !== null ? 0 : effectiveGhostCount;
    const peers = maxGhosts === 0 ? [] : snapshot.population.filter((g) => g.id !== champion.id).slice(0, maxGhosts);
    const payload: PendingLiveSwarm = {
      champion,
      peers,
      // The story replays baked runs, which were evolved on flat ground under Earth gravity.
      config: storyModeActive ? { ...snapshot.config, terrain: 'flat', gravity: DEFAULT_SIM_CONFIG.gravity } : snapshot.config,
      curriculumLevel: storyModeActive ? 1 : snapshot.curriculumLevel,
      maxGhosts,
    };

    const structuralChanged = lastStructuralKeyRef.current !== key;
    if (isTrainingLive && !structuralChanged && swarmRef.current) {
      pendingLiveSwarmRef.current = payload;
      return;
    }
    lastStructuralKeyRef.current = key;
    pendingLiveSwarmRef.current = null;
    installSwarm(payload);
    drawCurrentSceneRef.current?.();
  });

  const curriculumLevel = snapshot?.curriculumLevel;
  useEffect(() => {
    onArenaChanged(displayedChampion, structuralKey);
  }, [displayedChampion, structuralKey, curriculumLevel]);

  // Leaving "Train Live": adopt any parked champion right away instead of waiting for an episode end.
  useEffect(() => {
    if (isTrainingLive) return;
    const pending = pendingLiveSwarmRef.current;
    if (!pending) return;
    pendingLiveSwarmRef.current = null;
    installSwarm(pending);
    drawCurrentSceneRef.current?.();
  }, [isTrainingLive, installSwarm]);

  // Re-render the current frame when visual settings change while paused.
  useEffect(() => {
    if (isLiveViewport) drawCurrentScene();
  }, [creatorConfig, isRecording, isLiveViewport, drawCurrentScene]);

  // Fixed-timestep playback loop with interpolation, hit-stop and a spring camera shake.
  useEffect(() => {
    if (!isLiveViewport) return;
    let rafId = 0;
    let lastNow = performance.now();
    let accumulator = 0;

    const loop = (now: number) => {
      const elapsedSec = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;

      // Damped spring camera shake.
      const sh = cameraShakeRef.current;
      if (Math.abs(sh.x) > 0.04 || Math.abs(sh.y) > 0.04 || Math.abs(sh.vx) > 0.04 || Math.abs(sh.vy) > 0.04) {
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
          prevChampionFrameRef.current = lastChampionFrameRef.current;
          prevGhostFramesRef.current = lastGhostFramesRef.current;

          const res = swarm.step(FRAME_DT);
          lastChampionFrameRef.current = res.championFrame;
          lastGhostFramesRef.current = res.ghostFrames;
          deadTimerRef.current = res.championFrame.alive ? 0 : deadTimerRef.current + FRAME_DT;

          const trail = trailRef.current;
          const prevPt = trail[trail.length - 1];
          if (!prevPt || Math.hypot(res.championFrame.torsoX - prevPt.x, res.championFrame.torsoY - prevPt.y) > 0.04) {
            trail.push({ x: res.championFrame.torsoX, y: res.championFrame.torsoY });
            if (trail.length > MAX_TRAIL_POINTS) trail.shift();
          }

          if (storyModeActive && activeStoryStage) {
            storyStageElapsedRef.current += FRAME_DT;
            const earlyFallDone =
              deadTimerRef.current >= STORY_FALL_SECONDS && storyStageElapsedRef.current >= activeStoryStage.minDurationSec;
            if (storyStageElapsedRef.current >= activeStoryStage.durationSec || earlyFallDone) {
              storyStageElapsedRef.current = 0;
              setStoryStageIdx((idx) => (idx + 1) % storyStages.length);
              accumulator = 0;
              break;
            }
          } else {
            const episodeLimit = swarm.getConfig().episodeSeconds;
            if (res.done || res.time >= episodeLimit || deadTimerRef.current >= DEAD_RESET_SECONDS) {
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

        // Fraction of a physics frame left over: the interpolation weight for rendering.
        interpAlphaRef.current = Math.min(1, Math.max(0, accumulator / FRAME_DT));
      }

      if (pokePulsesRef.current.length > 0) {
        pokePulsesRef.current = pokePulsesRef.current.filter((p) => now - p.createdAt <= p.durationMs);
      }

      drawCurrentSceneRef.current?.();
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isPaused, playbackSpeed, isLiveViewport, installSwarm, storyModeActive, activeStoryStage, storyStages.length, setStoryStageIdx]);

  /** Applies an impulse (N·s) to the champion's torso, with hit-stop, camera shake and sparks. */
  const poke = useCallback(
    (fx = -150, fy = 55, worldX?: number, worldY?: number) => {
      const swarm = swarmRef.current;
      if (!swarm) return;
      swarm.pokeChampion(fx, fy);
      sfxRef.current?.playPoke();

      const now = performance.now();
      hitStopUntilRef.current = now + HIT_STOP_MS;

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
    [drawCurrentScene, sfxRef],
  );

  return { simCanvasRef, brainCanvasRef, poke };
}
