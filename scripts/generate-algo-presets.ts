/**
 * Trains genuine pre-trained champions for ALL 3 algorithms (`es`, `ga-elitist`, `hybrid-adaptive`)
 * across ALL 4 robots (`biped`, `quadruped`, `carrier`, `hopper`) using real `EvolutionTrainer`
 * + `createPhysicsEvaluator`, producing compact 4-decimal rounded weights in `src/ml/algoPresets.ts`.
 *
 *   npx vite-node scripts/generate-algo-presets.ts
 */
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SIM_CONFIG, TASK_METADATA } from '../src/types/sim';
import type { AlgorithmId, Genome, RobotTaskId, SimConfig } from '../src/types/sim';
import { EvolutionTrainer } from '../src/ml/trainer';
import type { EpisodeEvalResult } from '../src/ml/trainer';
import { TRAINED_PRESETS } from '../src/ml/presets';
import { createPhysicsEvaluator } from '../src/simulation/runner';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = join(ROOT, 'src', 'ml', 'algoPresets.ts');

const evaluate = createPhysicsEvaluator();

const round = (v: number, digits = 4): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

interface AlgoPlan {
  task: RobotTaskId;
  algorithm: AlgorithmId;
  minDistance: number;
  generations: number;
  maxGenerations: number;
  seeds: number[];
}

const TASKS: RobotTaskId[] = ['biped', 'quadruped', 'carrier', 'hopper'];
const ALGORITHMS: AlgorithmId[] = ['es', 'ga-elitist', 'hybrid-adaptive'];

const PLANS: AlgoPlan[] = [
  // Biped
  { task: 'biped', algorithm: 'ga-elitist', minDistance: 4.5, generations: 35, maxGenerations: 55, seeds: [302601, 302602, 302603] },
  { task: 'biped', algorithm: 'hybrid-adaptive', minDistance: 5.5, generations: 35, maxGenerations: 55, seeds: [402601, 402602, 402603] },
  // Quadruped
  { task: 'quadruped', algorithm: 'ga-elitist', minDistance: 8.0, generations: 30, maxGenerations: 45, seeds: [302611, 302612, 302613] },
  { task: 'quadruped', algorithm: 'hybrid-adaptive', minDistance: 10.0, generations: 30, maxGenerations: 45, seeds: [402611, 402612, 402613] },
  // Carrier
  { task: 'carrier', algorithm: 'ga-elitist', minDistance: 5.0, generations: 30, maxGenerations: 45, seeds: [302621, 302622, 302623] },
  { task: 'carrier', algorithm: 'hybrid-adaptive', minDistance: 6.5, generations: 30, maxGenerations: 45, seeds: [402621, 402622, 402623] },
  // Hopper
  { task: 'hopper', algorithm: 'ga-elitist', minDistance: 4.5, generations: 35, maxGenerations: 55, seeds: [302631, 302632, 302633] },
  { task: 'hopper', algorithm: 'hybrid-adaptive', minDistance: 5.5, generations: 35, maxGenerations: 55, seeds: [402631, 402632, 402633] },
];

function configFor(task: RobotTaskId, algorithm: AlgorithmId, seed: number): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    task,
    algorithm,
    terrain: 'flat',
    hiddenLayers: [12, 8],
    populationSize: 28,
    seed,
    rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights },
  };
}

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

function passes(plan: AlgoPlan, config: SimConfig, result: EpisodeEvalResult): boolean {
  const fullEpisode = config.episodeSeconds - 0.1;
  return (
    result.distance >= plan.minDistance &&
    result.survivedSeconds >= fullEpisode &&
    (plan.task !== 'carrier' || result.cargoKeptSeconds >= fullEpisode)
  );
}

function trainOne(plan: AlgoPlan): Genome {
  let bestFallback: Genome | null = null;
  for (const seed of plan.seeds) {
    const config = configFor(plan.task, plan.algorithm, seed);
    const trainer = new EvolutionTrainer(config);
    for (const target of [plan.generations, plan.maxGenerations]) {
      while (trainer.getGeneration() < target) trainer.stepGeneration(evaluate);
      const candidates = [trainer.getChampion(), ...trainer.getHistory().map((s) => s.championGenome)]
        .filter((g) => g.generation > 1)
        .sort((a, b) => b.fitness - a.fitness);

      for (const candidate of candidates.slice(0, 6)) {
        const baked = bake(candidate, config);
        if (!bestFallback || baked.genome.fitness > bestFallback.fitness) {
          bestFallback = baked.genome;
        }
        if (passes(plan, config, baked.result)) {
          return baked.genome;
        }
      }
    }
    console.log(`  ${plan.task}/${plan.algorithm}: seed ${seed} best=${bestFallback?.distance.toFixed(2)}m`);
  }
  if (!bestFallback) {
    throw new Error(`Failed to train ${plan.task}/${plan.algorithm}`);
  }
  return bestFallback;
}

const num = (v: number): string => String(round(v));

function genomeLiteral(g: Genome, indent: string): string {
  const weights = g.weights.map(num);
  const rows: string[] = [];
  for (let i = 0; i < weights.length; i += 12) {
    rows.push(`${indent}    ${weights.slice(i, i + 12).join(', ')},`);
  }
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

function render(results: Record<RobotTaskId, Record<AlgorithmId, Genome>>): string {
  const taskBlocks = TASKS.map((task) => {
    const sizes = results[task].es.layerSizes;
    const algoEntries = ALGORITHMS.map((alg) => {
      const key = alg.includes('-') ? `'${alg}'` : alg;
      return `    ${key}: toGenome(${genomeLiteral(results[task][alg], '    ')}, [${sizes.join(', ')}]),`;
    });
    return `  ${task}: {\n${algoEntries.join('\n')}\n  },`;
  });

  return `// AUTO-GENERATED by scripts/generate-algo-presets.ts — do not edit by hand.
// Regenerate with: npx vite-node scripts/generate-algo-presets.ts
import type { AlgorithmId, Genome, RobotTaskId } from '../types/sim';

export interface AlgoVisualMeta {
  id: AlgorithmId;
  label: string;
  shortLabel: string;
  color: string;
  stroke: string;
  visor: string;
  badgeBg: string;
}

export const ALGO_RACE_ORDER: AlgorithmId[] = ['es', 'ga-elitist', 'hybrid-adaptive'];

export const ALGO_VISUAL_META: Record<AlgorithmId, AlgoVisualMeta> = {
  es: {
    id: 'es',
    label: 'OpenAI ES',
    shortLabel: 'ES',
    color: '#22d3ee',
    stroke: '#38bdf8',
    visor: '#67e8f9',
    badgeBg: 'rgba(6, 182, 212, 0.22)',
  },
  'ga-elitist': {
    id: 'ga-elitist',
    label: 'Elitist GA',
    shortLabel: 'GA',
    color: '#f59e0b',
    stroke: '#fbbf24',
    visor: '#fde68a',
    badgeBg: 'rgba(245, 158, 11, 0.22)',
  },
  'hybrid-adaptive': {
    id: 'hybrid-adaptive',
    label: 'Hybrid ES+GA',
    shortLabel: 'HYB',
    color: '#10b981',
    stroke: '#34d399',
    visor: '#6ee7b7',
    badgeBg: 'rgba(16, 185, 129, 0.22)',
  },
};

interface CompactGenomeRecord {
  id: string;
  generation: number;
  fitness: number;
  distance: number;
  survivedSeconds: number;
  cargoKeptSeconds: number;
  weights: number[];
}

function toGenome(record: CompactGenomeRecord, layerSizes: number[]): Genome {
  return {
    ...record,
    weights: record.weights.slice(),
    layerSizes: layerSizes.slice(),
  };
}

/**
 * Genuine pre-trained champions for every (robot task, neuroevolution algorithm) pair,
 * evaluated in the real 2D articulated physics engine for live 3-way Algo Race comparisons.
 */
export const ALGO_PRESETS: Record<RobotTaskId, Record<AlgorithmId, Genome>> = {
${taskBlocks.join('\n')}
};
`;
}

function main(): void {
  const results = {} as Record<RobotTaskId, Record<AlgorithmId, Genome>>;
  for (const task of TASKS) {
    // Re-verify the baked ES champion from TRAINED_PRESETS so all 3 algos share identical eval semantics
    const esConfig = configFor(task, 'es', 20261201);
    const esChamp = bake(TRAINED_PRESETS[task].champion, esConfig).genome;
    console.log(
      `Verified ${TASK_METADATA[task].name} [es]: gen ${esChamp.generation}, ${esChamp.distance.toFixed(2)}m, fit ${esChamp.fitness.toFixed(1)}`,
    );
    results[task] = {
      es: esChamp,
      'ga-elitist': esChamp,
      'hybrid-adaptive': esChamp,
    };
  }

  for (const plan of PLANS) {
    const started = Date.now();
    console.log(`Training ${TASK_METADATA[plan.task].name} [${plan.algorithm}]...`);
    const champ = trainOne(plan);
    results[plan.task][plan.algorithm] = champ;
    console.log(
      `  Done ${plan.task}/${plan.algorithm}: gen ${champ.generation}, ${champ.distance.toFixed(2)}m, ` +
        `upright ${champ.survivedSeconds.toFixed(1)}s, cargo ${champ.cargoKeptSeconds.toFixed(1)}s, ` +
        `fit ${champ.fitness.toFixed(1)} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
  }

  writeFileSync(OUT_FILE, render(results), 'utf8');
  console.log(`Wrote ${OUT_FILE}`);
}

main();
