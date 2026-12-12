import { TASK_METADATA } from '../types/sim';
import type {
  AlgorithmId,
  Genome,
  GenerationStats,
  RobotTaskId,
  RewardWeights,
  SimConfig,
  TerrainId,
} from '../types/sim';
import { computeWeightCount } from './nn';

export const BRAIN_FORMAT = 'evobot-brain-v1' as const;

const MAX_HIDDEN_SIZE = 512;

const TASKS: RobotTaskId[] = ['biped', 'quadruped', 'carrier', 'hopper'];
const ALGORITHMS: AlgorithmId[] = ['es', 'ga-elitist', 'hybrid-adaptive'];
const TERRAINS: TerrainId[] = ['flat', 'hills', 'hurdles', 'stairs', 'ramps', 'gaps', 'curriculum'];

export interface SerializedBrainFile {
  format: typeof BRAIN_FORMAT;
  task: RobotTaskId;
  layerSizes: number[];
  weights: number[];
  generation: number;
  fitness: number;
  distance: number;
  survivedSeconds?: number;
  cargoKeptSeconds?: number;
  configSnapshot: SimConfig;
  exportedAt: string;
}

export interface ImportedBrain {
  genome: Genome;
  task: RobotTaskId;
  hiddenLayers: [number, number];
  recommendedConfig?: Partial<SimConfig>;
}

/** Infers the task a genome was built for from its input/output layer sizes. */
function inferTask(layerSizes: number[], fallback: RobotTaskId): RobotTaskId {
  const inputs = layerSizes[0];
  const outputs = layerSizes[layerSizes.length - 1];
  const match = TASKS.find(
    (t) => TASK_METADATA[t].inputCount === inputs && TASK_METADATA[t].outputCount === outputs,
  );
  return match ?? fallback;
}

/**
 * The genome's own generation/fitness/distance are authoritative; `_stats` is accepted only for
 * call-site compatibility (run-level stats must never overwrite a milestone genome's metadata).
 */
export function exportBrainJson(genome: Genome, config: SimConfig, _stats?: GenerationStats): string {
  const file: SerializedBrainFile = {
    format: BRAIN_FORMAT,
    task: inferTask(genome.layerSizes, config.task),
    layerSizes: [...genome.layerSizes],
    weights: [...genome.weights],
    generation: genome.generation,
    fitness: genome.fitness,
    distance: genome.distance,
    survivedSeconds: genome.survivedSeconds,
    cargoKeptSeconds: genome.cargoKeptSeconds,
    configSnapshot: {
      ...config,
      hiddenLayers: [...config.hiddenLayers] as [number, number],
      rewardWeights: { ...config.rewardWeights },
    },
    exportedAt: new Date().toISOString(),
  };
  return JSON.stringify(file, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

/** Extracts only well-typed, in-range fields from the stored config snapshot. */
function sanitizeConfigSnapshot(raw: unknown): Partial<SimConfig> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Partial<SimConfig> = {};

  const task = pickEnum(raw.task, TASKS);
  if (task) out.task = task;
  const algorithm = pickEnum(raw.algorithm, ALGORITHMS);
  if (algorithm) out.algorithm = algorithm;
  const terrain = pickEnum(raw.terrain, TERRAINS);
  if (terrain) out.terrain = terrain;

  const num = (
    key: 'populationSize' | 'mutationRate' | 'mutationScale' | 'eliteFraction' | 'gravity' | 'episodeSeconds' | 'seed',
    map: (v: number) => number = (v) => v,
  ) => {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = map(v);
  };
  const clampTo = (lo: number, hi: number) => (v: number) => Math.min(hi, Math.max(lo, v));
  num('populationSize', (v) => Math.floor(clampTo(2, 60)(v)));
  num('mutationRate');
  num('mutationScale', clampTo(0.001, 2));
  num('eliteFraction');
  num('gravity', clampTo(0, 30));
  num('episodeSeconds', clampTo(0.5, 30));
  num('seed', (v) => Math.floor(v) >>> 0);

  if (
    Array.isArray(raw.hiddenLayers) &&
    raw.hiddenLayers.length === 2 &&
    raw.hiddenLayers.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_HIDDEN_SIZE)
  ) {
    out.hiddenLayers = [raw.hiddenLayers[0], raw.hiddenLayers[1]];
  }

  if (isRecord(raw.rewardWeights)) {
    const rw = raw.rewardWeights;
    const reward: Partial<RewardWeights> = {};
    for (const key of ['distance', 'upright', 'energyPenalty', 'cargoStability'] as const) {
      const v = rw[key];
      if (typeof v === 'number' && Number.isFinite(v)) reward[key] = v;
    }
    if (Object.keys(reward).length === 4) out.rewardWeights = reward as RewardWeights;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/** Strictly validates and parses a brain file; returns `null` for anything malformed. */
export function importBrainJson(json: string): ImportedBrain | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.format !== BRAIN_FORMAT) return null;

  const task = pickEnum(parsed.task, TASKS);
  if (!task) return null;

  const layerSizes = parsed.layerSizes;
  if (!Array.isArray(layerSizes) || layerSizes.length !== 4) return null;
  const meta = TASK_METADATA[task];
  const [inputs, hidden1, hidden2, outputs] = layerSizes as unknown[];
  if (inputs !== meta.inputCount || outputs !== meta.outputCount) return null;
  for (const h of [hidden1, hidden2]) {
    if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > MAX_HIDDEN_SIZE) return null;
  }
  const sizes = [inputs, hidden1, hidden2, outputs] as number[];

  const weights = parsed.weights;
  if (!Array.isArray(weights) || weights.length !== computeWeightCount(sizes)) return null;
  for (const w of weights) {
    if (typeof w !== 'number' || !Number.isFinite(w)) return null;
  }

  const generation = Math.max(0, Math.floor(finiteOr(parsed.generation, 0)));
  const genome: Genome = {
    id: `imported-g${generation}`,
    weights: weights.slice() as number[],
    layerSizes: sizes,
    fitness: finiteOr(parsed.fitness, 0),
    distance: finiteOr(parsed.distance, 0),
    generation,
    survivedSeconds: finiteOr(parsed.survivedSeconds, 0),
    cargoKeptSeconds: finiteOr(parsed.cargoKeptSeconds, 0),
  };

  const hiddenLayers: [number, number] = [sizes[1], sizes[2]];
  const snapshot = sanitizeConfigSnapshot(parsed.configSnapshot);
  const recommendedConfig: Partial<SimConfig> | undefined = snapshot
    ? { ...snapshot, task, hiddenLayers }
    : undefined;

  return { genome, task, hiddenLayers, recommendedConfig };
}
