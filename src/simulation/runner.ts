import type { Genome, RobotFrame, SimConfig } from '../types/sim';
import { forwardWithActivations, type EpisodeEvaluator } from '../ml';
import { FRAME_DT, createRobotEnvironment, type RobotEnvironment, type TerrainProfile } from '../physics';

export interface RecordedEpisode {
  frames: RobotFrame[];
  terrainPoints: Array<{ x: number; y: number }>;
  fitness: number;
  distance: number;
  survivedSeconds: number;
  cargoKeptSeconds: number;
}

export interface RecordEpisodeOptions {
  maxSeconds?: number;
  pokeAtSeconds?: number;
  pokeImpulse?: { fx: number; fy: number };
}

export interface SwarmStepResult {
  championFrame: RobotFrame;
  ghostFrames: RobotFrame[];
  done: boolean;
  time: number;
}

export interface LiveSwarmController {
  step(dt?: number): SwarmStepResult;
  pokeChampion(fx: number, fy: number): void;
  reset(): void;
  getTerrain(): TerrainProfile;
  getConfig(): SimConfig;
}

/**
 * Evaluates a candidate neural-network genome directly inside the 2D articulated physics engine.
 */
export function createPhysicsEvaluator(): EpisodeEvaluator {
  return (genome: Genome, config: SimConfig, curriculumLevel: number) => {
    const env = createRobotEnvironment(config, curriculumLevel);
    const totalSteps = Math.max(1, Math.round(config.episodeSeconds / FRAME_DT));

    let sensors = env.reset();
    let totalReward = 0;
    let survivedSeconds = 0;
    let cargoKeptSeconds = 0;
    let distance = 0;
    let steps = 0;

    for (let stepIdx = 0; stepIdx < totalSteps; stepIdx++) {
      const { outputs, hidden1, hidden2 } = forwardWithActivations(
        genome.weights,
        genome.layerSizes,
        sensors,
      );
      const { frame, reward, done } = env.step(outputs, FRAME_DT, { hidden1, hidden2 });
      totalReward += reward;
      distance = frame.distance;
      steps = stepIdx + 1;

      if (frame.alive) {
        survivedSeconds = frame.time;
        if (!frame.cargoDropped) {
          cargoKeptSeconds = frame.time;
        }
      }

      if (done) {
        break;
      }

      sensors = env.getSensors();
    }

    return {
      fitness: totalReward,
      distance,
      survivedSeconds,
      cargoKeptSeconds,
      steps,
    };
  };
}

/**
 * Records a full frame-by-frame episode trace (including neural activations & contact forces)
 * for smooth replay, Gen-1 vs Champion comparison, and montage playback.
 */
export function recordEpisode(
  genome: Genome,
  config: SimConfig,
  curriculumLevel = 1,
  options: RecordEpisodeOptions = {},
): RecordedEpisode {
  const env = createRobotEnvironment(config, curriculumLevel);
  const maxSeconds = Math.max(0.5, options.maxSeconds ?? config.episodeSeconds);
  const totalSteps = Math.max(1, Math.round(maxSeconds / FRAME_DT));

  let sensors = env.reset();
  const frames: RobotFrame[] = [];
  let totalReward = 0;
  let survivedSeconds = 0;
  let cargoKeptSeconds = 0;
  let distance = 0;
  let poked = false;

  for (let stepIdx = 0; stepIdx < totalSteps; stepIdx++) {
    const simTime = (stepIdx + 1) * FRAME_DT;
    if (
      !poked &&
      options.pokeAtSeconds !== undefined &&
      simTime >= options.pokeAtSeconds &&
      options.pokeImpulse
    ) {
      env.applyPoke(options.pokeImpulse.fx, options.pokeImpulse.fy);
      poked = true;
    }

    const { outputs, hidden1, hidden2 } = forwardWithActivations(
      genome.weights,
      genome.layerSizes,
      sensors,
    );
    const { frame, reward } = env.step(outputs, FRAME_DT, { hidden1, hidden2 });

    totalReward += reward;
    distance = frame.distance;
    if (frame.alive) {
      survivedSeconds = frame.time;
      if (!frame.cargoDropped) {
        cargoKeptSeconds = frame.time;
      }
    }

    frames.push(frame);
    sensors = env.getSensors();
  }

  const maxX = Math.max(18, distance + 8);
  const terrainPoints = env.getTerrain().samplePoints(-4, maxX, 0.25);

  return {
    frames,
    terrainPoints,
    fitness: totalReward,
    distance,
    survivedSeconds,
    cargoKeptSeconds,
  };
}

/**
 * Steps a live champion robot alongside parallel translucent ghost peers for 60fps Canvas playback.
 */
export function createLiveSwarm(
  genomes: Genome[],
  config: SimConfig,
  curriculumLevel = 1,
  maxGhosts = 14,
): LiveSwarmController {
  const safeGenomes = genomes.length > 0 ? genomes : [];
  const championGenome = safeGenomes[0];
  const ghostGenomes = safeGenomes.slice(1, 1 + Math.max(0, maxGhosts));

  const championEnv: RobotEnvironment = createRobotEnvironment(config, curriculumLevel);
  const ghostEnvs: RobotEnvironment[] = ghostGenomes.map(() =>
    createRobotEnvironment(config, curriculumLevel),
  );

  let championSensors = championEnv.reset();
  let ghostSensors = ghostEnvs.map((env) => env.reset());
  let latestChampionFrame: RobotFrame | null = null;

  const step = (dt = FRAME_DT): SwarmStepResult => {
    const champNet = championGenome
      ? forwardWithActivations(championGenome.weights, championGenome.layerSizes, championSensors)
      : { outputs: [], hidden1: [], hidden2: [] };
    const champStep = championEnv.step(champNet.outputs, dt, {
      hidden1: champNet.hidden1,
      hidden2: champNet.hidden2,
    });
    latestChampionFrame = champStep.frame;
    championSensors = championEnv.getSensors();

    const ghostFrames: RobotFrame[] = ghostEnvs.map((env, idx) => {
      const g = ghostGenomes[idx];
      const net = forwardWithActivations(g.weights, g.layerSizes, ghostSensors[idx]);
      const res = env.step(net.outputs, dt, { hidden1: net.hidden1, hidden2: net.hidden2 });
      ghostSensors[idx] = env.getSensors();
      return res.frame;
    });

    return {
      championFrame: latestChampionFrame,
      ghostFrames,
      done: champStep.done,
      time: champStep.frame.time,
    };
  };

  const reset = () => {
    championSensors = championEnv.reset();
    ghostSensors = ghostEnvs.map((env) => env.reset());
    latestChampionFrame = null;
  };

  const pokeChampion = (fx: number, fy: number) => {
    championEnv.applyPoke(fx, fy);
  };

  return {
    step,
    pokeChampion,
    reset,
    getTerrain: () => championEnv.getTerrain(),
    getConfig: () => config,
  };
}
