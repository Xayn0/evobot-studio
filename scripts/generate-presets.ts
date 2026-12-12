/**
 * Trains the baked showcase champions in `src/ml/presets.ts` with the real EvolutionTrainer and
 * physics evaluator, so "load a pre-trained robot" shows genuine evolved behaviour.
 *
 *   npx vite-node scripts/generate-presets.ts
 *
 * For each task it trains plain ES (pop 28, hidden [12, 8]) from a fixed seed, rounds the weights
 * to 4 decimals, then re-evaluates the ROUNDED weights in the physics engine and only accepts a
 * champion that clears the task's benchmark (distance, upright for the whole episode, and for the
 * carrier, never dropping the crate). If a seed falls short it trains a little longer, then moves
 * on to the next seed. Output is fully deterministic.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SIM_CONFIG, TASK_METADATA } from '../src/types/sim';
import type { GenerationStats, Genome, RobotTaskId, SimConfig } from '../src/types/sim';
import { EvolutionTrainer } from '../src/ml/trainer';
import type { EpisodeEvalResult } from '../src/ml/trainer';
import { createPhysicsEvaluator } from '../src/simulation/runner';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = join(ROOT, 'src', 'ml', 'presets.ts');

const GENERATIONS = 45;
const EXTENDED_GENERATIONS = 60;

interface TaskPlan {
  task: RobotTaskId;
  label: string;
  minDistance: number;
  seeds: number[];
}

const PLANS: TaskPlan[] = [
  { task: 'biped', label: 'Stride Master', minDistance: 7, seeds: [20261201, 20261202, 20261203, 20261204] },
  { task: 'quadruped', label: 'Gallop Pro', minDistance: 10, seeds: [20261211, 20261212, 20261213, 20261214] },
  { task: 'carrier', label: 'Steady Hauler', minDistance: 8, seeds: [20261221, 20261222, 20261223, 20261224] },
  { task: 'hopper', label: 'Pogo Ace', minDistance: 7, seeds: [20261231, 20261232, 20261233, 20261234] },
];

const evaluate = createPhysicsEvaluator();

const round = (v: number, digits = 4): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

function configFor(task: RobotTaskId, seed: number): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    task,
    algorithm: 'es',
    terrain: 'flat',
    hiddenLayers: [12, 8],
    populationSize: 28,
    seed,
    rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights },
  };
}

/** Rounds weights and replaces the genome's metrics with those its rounded weights really achieve. */
function bake(genome: Genome, config: SimConfig): { genome: Genome; result: EpisodeEvalResult } {
  const weights = genome.weights.map((w) => round(w));
  const probe: Genome = { ...genome, weights, layerSizes: genome.layerSizes.slice() };
  const result = evaluate(probe, config, 1);
  return {
    genome: {
      ...probe,
      fitness: round(result.fitness),
      distance: round(result.distance),
      survivedSeconds: round(result.survivedSeconds),
      cargoKeptSeconds: round(result.cargoKeptSeconds),
    },
    result,
  };
}

function passes(plan: TaskPlan, config: SimConfig, result: EpisodeEvalResult): boolean {
  const fullEpisode = config.episodeSeconds - 0.1;
  return (
    result.distance >= plan.minDistance &&
    result.survivedSeconds >= fullEpisode &&
    (plan.task !== 'carrier' || result.cargoKeptSeconds >= fullEpisode)
  );
}

interface BakedRun {
  seed: number;
  generations: number;
  config: SimConfig;
  baseline: Genome;
  champion: Genome;
  history: GenerationStats[];
  milestones: Array<{ generation: number; genome: Genome }>;
}

/** Best-fitness genome (overall champion first, then per-generation champions) that passes once rounded. */
function pickChampion(plan: TaskPlan, config: SimConfig, trainer: EvolutionTrainer): Genome | null {
  const candidates = [trainer.getChampion(), ...trainer.getHistory().map((s) => s.championGenome)]
    .filter((g) => g.generation > 1)
    .sort((a, b) => b.fitness - a.fitness);
  for (const candidate of candidates) {
    const baked = bake(candidate, config);
    if (passes(plan, config, baked.result)) return baked.genome;
  }
  return null;
}

function nearestMilestone(available: number[], target: number, exclude: Set<number>): number | null {
  let best: number | null = null;
  for (const g of available) {
    if (exclude.has(g)) continue;
    if (best === null || Math.abs(g - target) < Math.abs(best - target)) best = g;
  }
  return best;
}

function train(plan: TaskPlan): BakedRun {
  for (const seed of plan.seeds) {
    const config = configFor(plan.task, seed);
    const trainer = new EvolutionTrainer(config);
    let champion: Genome | null = null;
    for (const target of [GENERATIONS, EXTENDED_GENERATIONS]) {
      while (trainer.getGeneration() < target) trainer.stepGeneration(evaluate);
      champion = pickChampion(plan, config, trainer);
      if (champion) break;
    }
    if (!champion) {
      console.log(`  ${plan.task}: seed ${seed} missed the benchmark after ${EXTENDED_GENERATIONS} generations`);
      continue;
    }

    // The preset's run "ends" at the generation that produced its champion.
    const champGen = champion.generation;
    const history = trainer.getHistory().filter((s) => s.generation <= champGen);
    const baseline = bake(history[0].championGenome, config).genome;

    const available = trainer
      .getMilestones()
      .map((m) => m.generation)
      .filter((g) => g > 1 && g < champGen);
    const picked = new Set<number>();
    for (const fraction of [1 / 3, 2 / 3]) {
      const g = nearestMilestone(available, champGen * fraction, picked);
      if (g !== null) picked.add(g);
    }
    const byGeneration = new Map(trainer.getMilestones().map((m) => [m.generation, m.genome]));
    const milestones = [
      { generation: 1, genome: baseline },
      ...[...picked]
        .sort((a, b) => a - b)
        .map((g) => ({ generation: g, genome: bake(byGeneration.get(g) as Genome, config).genome })),
      { generation: champGen, genome: champion },
    ];

    return { seed, generations: trainer.getGeneration(), config, baseline, champion, history, milestones };
  }
  throw new Error(`No seed reached the ${plan.task} benchmark; add seeds or generations.`);
}

// ---------------------------------------------------------------------------------------------
// Code generation
// ---------------------------------------------------------------------------------------------

const num = (v: number): string => String(round(v));

function genomeLiteral(g: Genome, indent: string): string {
  const weights = g.weights.map(num);
  const rows: string[] = [];
  for (let i = 0; i < weights.length; i += 12) rows.push(`${indent}    ${weights.slice(i, i + 12).join(', ')},`);
  return [
    `{`,
    `${indent}  id: '${g.id}',`,
    `${indent}  generation: ${g.generation},`,
    `${indent}  fitness: ${num(g.fitness)},`,
    `${indent}  distance: ${num(g.distance)},`,
    `${indent}  survivedSeconds: ${num(g.survivedSeconds)},`,
    `${indent}  cargoKeptSeconds: ${num(g.cargoKeptSeconds)},`,
    `${indent}  weights: [`,
    ...rows,
    `${indent}  ],`,
    `${indent}}`,
  ].join('\n');
}

function historyRow(s: GenerationStats): string {
  const c = s.championGenome;
  return `[${[
    s.generation,
    num(s.bestFitness),
    num(s.meanFitness),
    num(s.medianFitness),
    num(s.bestDistance),
    num(s.meanDistance),
    num(s.curriculumLevel),
    s.elapsedSimSteps,
    `'${c.id}'`,
    num(c.fitness),
    num(c.distance),
    num(c.survivedSeconds),
    num(c.cargoKeptSeconds),
  ].join(', ')}]`;
}

function presetLiteral(plan: TaskPlan, run: BakedRun): string {
  const i = '    ';
  return [
    `  ${plan.task}: expandPreset({`,
    `    task: '${plan.task}',`,
    `    label: '${plan.label}',`,
    `    seed: ${run.seed},`,
    `    layerSizes: [${run.champion.layerSizes.join(', ')}],`,
    `    baseline: ${genomeLiteral(run.baseline, i)},`,
    `    champion: ${genomeLiteral(run.champion, i)},`,
    `    milestones: [`,
    ...run.milestones
      .filter((m) => m.generation !== 1 && m.generation !== run.champion.generation)
      .map((m) => `      ${genomeLiteral(m.genome, '      ')},`),
    `    ],`,
    `    history: [`,
    ...run.history.map((s) => `      ${historyRow(s)},`),
    `    ],`,
    `  }),`,
  ].join('\n');
}

function render(entries: Array<{ plan: TaskPlan; run: BakedRun }>): string {
  return `// AUTO-GENERATED by scripts/generate-presets.ts — do not edit by hand.
// Regenerate with: npx vite-node scripts/generate-presets.ts
import type { GenerationStats, Genome, RobotTaskId } from '../types/sim';

/** A genuinely evolved showcase run that can be loaded into the trainer with one tap. */
export interface TrainedPreset {
  task: RobotTaskId;
  label: string;
  baseline: Genome;
  champion: Genome;
  history: GenerationStats[];
  milestones: Array<{ generation: number; genome: Genome }>;
}

interface GenomeRecord {
  id: string;
  generation: number;
  fitness: number;
  distance: number;
  survivedSeconds: number;
  cargoKeptSeconds: number;
  weights: number[];
}

/**
 * [generation, bestFitness, meanFitness, medianFitness, bestDistance, meanDistance,
 *  curriculumLevel, elapsedSimSteps, championId, championFitness, championDistance,
 *  championSurvivedSeconds, championCargoKeptSeconds]
 */
type HistoryRow = [
  number, number, number, number, number, number, number, number, string, number, number, number, number,
];

interface PresetRecord {
  task: RobotTaskId;
  label: string;
  seed: number;
  layerSizes: number[];
  baseline: GenomeRecord;
  champion: GenomeRecord;
  /** Intermediate snapshots between Gen 1 (baseline) and the champion's generation. */
  milestones: GenomeRecord[];
  history: HistoryRow[];
}

function toGenome(record: GenomeRecord, layerSizes: number[]): Genome {
  return { ...record, weights: record.weights.slice(), layerSizes: layerSizes.slice() };
}

function expandPreset(raw: PresetRecord): TrainedPreset {
  const baseline = toGenome(raw.baseline, raw.layerSizes);
  const champion = toGenome(raw.champion, raw.layerSizes);
  const milestones = [
    { generation: 1, genome: baseline },
    ...raw.milestones.map((m) => ({ generation: m.generation, genome: toGenome(m, raw.layerSizes) })),
    { generation: champion.generation, genome: champion },
  ];
  // Per-generation champions keep their metrics; their weights are omitted to keep the bundle small
  // (replays use the baseline / milestone / champion genomes, which carry full weights).
  const history: GenerationStats[] = raw.history.map((row) => ({
    generation: row[0],
    bestFitness: row[1],
    meanFitness: row[2],
    medianFitness: row[3],
    bestDistance: row[4],
    meanDistance: row[5],
    curriculumLevel: row[6],
    elapsedSimSteps: row[7],
    championGenome: {
      id: row[8],
      weights: [],
      layerSizes: raw.layerSizes.slice(),
      fitness: row[9],
      distance: row[10],
      generation: row[0],
      survivedSeconds: row[11],
      cargoKeptSeconds: row[12],
    },
  }));
  return { task: raw.task, label: raw.label, baseline, champion, history, milestones };
}

export const TRAINED_PRESETS: Record<RobotTaskId, TrainedPreset> = {
${entries.map(({ plan, run }) => presetLiteral(plan, run)).join('\n')}
};
`;
}

function main(): void {
  const entries: Array<{ plan: TaskPlan; run: BakedRun }> = [];
  for (const plan of PLANS) {
    const started = Date.now();
    console.log(`Training ${TASK_METADATA[plan.task].name}...`);
    const run = train(plan);
    const c = run.champion;
    console.log(
      `  ${plan.task}: seed ${run.seed}, trained ${run.generations} gens, champion gen ${c.generation}: ` +
        `${c.distance.toFixed(2)} m, upright ${c.survivedSeconds.toFixed(2)} s, ` +
        `cargo ${c.cargoKeptSeconds.toFixed(2)} s, fitness ${c.fitness.toFixed(2)} ` +
        `(baseline ${run.baseline.distance.toFixed(2)} m) in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    entries.push({ plan, run });
  }
  writeFileSync(OUT_FILE, render(entries), 'utf8');
  console.log(`Wrote ${OUT_FILE}`);
}

main();
