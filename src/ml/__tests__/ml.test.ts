import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, TASK_METADATA } from '../../types/sim';
import type { AlgorithmId, Genome, RobotTaskId, SimConfig } from '../../types/sim';
import {
  ALGO_PRESETS,
  ALGO_RACE_ORDER,
  ALGO_VISUAL_META,
  EvolutionTrainer,
  TRAINED_PRESETS,
  computeWeightCount,
  createRandomWeights,
  createRng,
  exportBrainJson,
  extractLayerWeights,
  forwardWithActivations,
  getLayerSizes,
  importBrainJson,
} from '../index';
import type { EpisodeEvaluator } from '../index';

/**
 * Multi-dimensional control benchmark: the controller must reproduce a fixed (hidden) teacher
 * policy over a set of sensor states. Fitness is positive and rises as output error falls.
 */
function makeControlBenchmark(config: SimConfig): EpisodeEvaluator {
  const sizes = getLayerSizes(config.task, config.hiddenLayers);
  const rng = createRng(4242);
  const teacher = createRandomWeights(sizes, rng).map((w) => w * 2.5);
  const samples = Array.from({ length: 12 }, () =>
    Array.from({ length: sizes[0] }, () => rng.next() * 2 - 1),
  );
  const targets = samples.map((s) => forwardWithActivations(teacher, sizes, s).outputs);

  return (genome: Genome) => {
    let sq = 0;
    let n = 0;
    samples.forEach((sample, si) => {
      const out = forwardWithActivations(genome.weights, sizes, sample).outputs;
      out.forEach((o, j) => {
        sq += (o - targets[si][j]) ** 2;
        n++;
      });
    });
    const mse = sq / n;
    const fitness = 100 / (1 + 20 * mse);
    return {
      fitness,
      distance: fitness * 0.1,
      survivedSeconds: 10,
      cargoKeptSeconds: 5,
      steps: 600,
    };
  };
}

function runGenerations(algorithm: AlgorithmId, generations: number) {
  const config: SimConfig = { ...DEFAULT_SIM_CONFIG, algorithm, populationSize: 40 };
  const trainer = new EvolutionTrainer(config);
  const evaluate = makeControlBenchmark(config);
  const stats = [];
  for (let g = 0; g < generations; g++) stats.push(trainer.stepGeneration(evaluate));
  return { trainer, stats };
}

describe('createRng', () => {
  it('is reproducible for the same seed and differs across seeds', () => {
    const a = createRng(123);
    const b = createRng(123);
    const c = createRng(124);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    const seqC = Array.from({ length: 20 }, () => c.next());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    expect(seqA.every((v) => v >= 0 && v < 1)).toBe(true);
  });

  it('produces roughly standard-normal gaussians deterministically', () => {
    const rng = createRng(7);
    const samples = Array.from({ length: 4000 }, () => rng.gaussian());
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
    const variance = samples.reduce((s, v) => s + (v - mean) ** 2, 0) / samples.length;
    expect(Math.abs(mean)).toBeLessThan(0.08);
    expect(variance).toBeGreaterThan(0.9);
    expect(variance).toBeLessThan(1.1);
    const again = createRng(7);
    expect(Array.from({ length: 5 }, () => again.gaussian())).toEqual(samples.slice(0, 5));
  });

  it('int stays inclusive in range and fork is deterministic and independent', () => {
    const rng = createRng(99);
    const values = Array.from({ length: 500 }, () => rng.int(3, 6));
    expect(Math.min(...values)).toBe(3);
    expect(Math.max(...values)).toBe(6);

    const f1 = createRng(5).fork(1);
    const f1b = createRng(5).fork(1);
    const f2 = createRng(5).fork(2);
    expect(f1.next()).toBe(f1b.next());
    expect(createRng(5).fork(1).next()).not.toBe(f2.next());
  });
});

describe('neural network', () => {
  const cases: Array<[RobotTaskId, [number, number], number[]]> = [
    ['biped', [12, 8], [16, 12, 8, 4]],
    ['quadruped', [16, 12], [24, 16, 12, 8]],
    ['carrier', [16, 12], [28, 16, 12, 8]],
  ];

  it.each(cases)('builds exact %s layer shapes and bounded outputs', (task, hidden, expected) => {
    const sizes = getLayerSizes(task, hidden);
    expect(sizes).toEqual(expected);
    expect(sizes[0]).toBe(TASK_METADATA[task].inputCount);
    expect(sizes[3]).toBe(TASK_METADATA[task].outputCount);

    const weights = createRandomWeights(sizes, createRng(1));
    expect(weights).toHaveLength(computeWeightCount(sizes));

    const rng = createRng(2);
    const inputs = Array.from({ length: sizes[0] }, () => rng.gaussian() * 5);
    const result = forwardWithActivations(weights, sizes, inputs);
    expect(result.hidden1).toHaveLength(hidden[0]);
    expect(result.hidden2).toHaveLength(hidden[1]);
    expect(result.outputs).toHaveLength(sizes[3]);
    expect(result.activations.map((a) => a.length)).toEqual(sizes);
    for (const o of result.outputs) {
      expect(o).toBeGreaterThanOrEqual(-1);
      expect(o).toBeLessThanOrEqual(1);
    }
  });

  it('computes weight count as weights + biases per dense layer', () => {
    expect(computeWeightCount([16, 12, 8, 4])).toBe(16 * 12 + 12 + 12 * 8 + 8 + 8 * 4 + 4);
  });

  it('never propagates NaN from bad inputs or short weight vectors', () => {
    const sizes = getLayerSizes('biped', [12, 8]);
    const weights = createRandomWeights(sizes, createRng(3));
    const bad = forwardWithActivations(weights, sizes, [NaN, Infinity, -Infinity]);
    expect(bad.outputs.every(Number.isFinite)).toBe(true);
    const short = forwardWithActivations(weights.slice(0, 50), sizes, []);
    expect(short.outputs.every(Number.isFinite)).toBe(true);
    expect(short.hidden1).toHaveLength(12);
  });

  it('extracts per-layer matrices and biases consistent with the flat layout', () => {
    const sizes = getLayerSizes('biped', [12, 8]);
    const weights = createRandomWeights(sizes, createRng(4)).map((w, i) => w + (i % 7) * 0.01);
    const l0 = extractLayerWeights(weights, sizes, 0);
    expect(l0.matrix).toHaveLength(12);
    expect(l0.matrix[0]).toHaveLength(16);
    expect(l0.bias).toHaveLength(12);
    expect(l0.matrix[3][5]).toBe(weights[3 * 16 + 5]);
    expect(l0.bias[2]).toBe(weights[16 * 12 + 2]);

    const l2 = extractLayerWeights(weights, sizes, 2);
    expect(l2.matrix).toHaveLength(4);
    expect(l2.matrix[0]).toHaveLength(8);
    const off = 16 * 12 + 12 + 12 * 8 + 8;
    expect(l2.matrix[1][2]).toBe(weights[off + 1 * 8 + 2]);
    expect(l2.bias[3]).toBe(weights[off + 4 * 8 + 3]);

    expect(extractLayerWeights(weights, sizes, 3)).toEqual({ matrix: [], bias: [] });
  });
});

describe('EvolutionTrainer convergence', () => {
  const algorithms: AlgorithmId[] = ['es', 'ga-elitist', 'hybrid-adaptive'];

  it.each(algorithms)('%s improves best and mean fitness substantially over 25 generations', (algorithm) => {
    const { trainer, stats } = runGenerations(algorithm, 25);
    expect(trainer.getGeneration()).toBe(25);
    expect(trainer.getHistory()).toHaveLength(25);
    const first = stats[0];
    const last = stats[24];
    expect(last.bestFitness).toBeGreaterThan(first.bestFitness * 1.3);
    expect(last.meanFitness).toBeGreaterThan(first.meanFitness * 1.3);
    expect(trainer.getChampion().fitness).toBeGreaterThanOrEqual(last.bestFitness);
    expect(last.elapsedSimSteps).toBeGreaterThan(first.elapsedSimSteps);
    expect(last.championGenome.weights).toHaveLength(computeWeightCount(first.championGenome.layerSizes));
  });

  it.each(algorithms)('%s is deterministic for a fixed seed', (algorithm) => {
    const a = runGenerations(algorithm, 4).stats.map((s) => s.bestFitness);
    const b = runGenerations(algorithm, 4).stats.map((s) => s.bestFitness);
    expect(a).toEqual(b);
  });

  it('hybrid-adaptive raises curriculumLevel as score rises; others stay at full difficulty', () => {
    const { trainer, stats } = runGenerations('hybrid-adaptive', 25);
    expect(stats[0].curriculumLevel).toBe(0);
    expect(trainer.getCurriculumLevel()).toBeGreaterThan(0.2);
    expect(trainer.getCurriculumLevel()).toBeLessThanOrEqual(1);
    const levels = stats.map((s) => s.curriculumLevel);
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThanOrEqual(levels[i - 1] - 0.05 - 1e-9);

    expect(runGenerations('es', 3).trainer.getCurriculumLevel()).toBe(1);
  });

  it('eases curriculum back when performance collapses', () => {
    const config: SimConfig = { ...DEFAULT_SIM_CONFIG, algorithm: 'hybrid-adaptive', populationSize: 20 };
    const trainer = new EvolutionTrainer(config);
    // Fitness rises for 8 generations, then collapses.
    let calls = 0;
    const perGen = config.populationSize;
    const evaluate: EpisodeEvaluator = () => {
      const gen = Math.floor(calls++ / perGen);
      const fitness = gen < 8 ? 10 * (gen + 1) : 0.5;
      return { fitness, distance: fitness, survivedSeconds: 1, cargoKeptSeconds: 0 };
    };
    for (let g = 0; g < 8; g++) trainer.stepGeneration(evaluate);
    const peak = trainer.getCurriculumLevel();
    expect(peak).toBeGreaterThan(0);
    for (let g = 0; g < 8; g++) trainer.stepGeneration(evaluate);
    expect(trainer.getCurriculumLevel()).toBeLessThan(peak);
  });
});

describe('milestones, config updates & injection', () => {
  it('preserves Gen 1 alongside later generations', () => {
    const { trainer } = runGenerations('es', 52);
    const gens = trainer.getMilestones().map((m) => m.generation);
    expect(gens).toEqual([1, 2, 3, 5, 10, 15, 20, 30, 40, 50]);
    const milestones = trainer.getMilestones();
    const gen1 = milestones[0].genome;
    const gen50 = milestones[milestones.length - 1].genome;
    expect(gen1.generation).toBe(1);
    expect(gen50.generation).toBe(50);
    expect(gen50.fitness).toBeGreaterThan(gen1.fitness);
    expect(gen1.weights).not.toEqual(gen50.weights);
    expect(gen1.weights).toEqual(trainer.getHistory()[0].championGenome.weights);
  });

  it('keeps trained state on compatible updates and resets on topology change', () => {
    const { trainer } = runGenerations('ga-elitist', 3);
    const championBefore = trainer.getChampion();

    trainer.updateConfig({ mutationScale: 0.1, populationSize: 30, algorithm: 'es' });
    expect(trainer.getGeneration()).toBe(3);
    expect(trainer.getChampion().weights).toEqual(championBefore.weights);
    expect(trainer.getConfig().populationSize).toBe(30);

    trainer.updateConfig({ hiddenLayers: [10, 6] });
    expect(trainer.getGeneration()).toBe(0);
    expect(trainer.getHistory()).toHaveLength(0);
    expect(trainer.getMilestones()).toHaveLength(0);
    expect(trainer.getChampion().layerSizes).toEqual([16, 10, 6, 4]);

    trainer.updateConfig({ task: 'carrier' });
    expect(trainer.getChampion().layerSizes).toEqual([28, 10, 6, 8]);
  });

  describe('stale champion invalidation on environment / reward changes', () => {
    /** Same control benchmark, but the score is scaled / penalised by the live environment config. */
    const environmentAwareEvaluator = (base: EpisodeEvaluator): EpisodeEvaluator => (genome, config, level) => {
      const result = base(genome, config, level);
      const terrainScale = config.terrain === 'flat' ? 1 : 0.1;
      const fitness = result.fitness * terrainScale - config.rewardWeights.energyPenalty * 200;
      return { ...result, fitness, distance: fitness * 0.1 };
    };

    const cases: Array<[string, Partial<SimConfig>]> = [
      ['terrain', { terrain: 'hills' }],
      ['energy penalty', { rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights, energyPenalty: 0.4 } }],
    ];

    it.each(cases)('promotes the true best genome after %s changes', (_label, patch) => {
      const config: SimConfig = { ...DEFAULT_SIM_CONFIG, algorithm: 'es', populationSize: 20 };
      const trainer = new EvolutionTrainer(config);
      const evaluate = environmentAwareEvaluator(makeControlBenchmark(config));
      for (let g = 0; g < 6; g++) trainer.stepGeneration(evaluate);
      const oldChampion = trainer.getChampion();

      trainer.updateConfig(patch);
      const stats = trainer.stepGeneration(evaluate);

      const champion = trainer.getChampion();
      expect(stats.bestFitness).toBeLessThan(oldChampion.fitness);
      expect(champion.generation).toBe(stats.generation);
      expect(champion.fitness).toBe(stats.bestFitness);
      expect(champion.weights).toEqual(stats.championGenome.weights);
    });

    it('keeps the champion when nothing environment-related changed', () => {
      const config: SimConfig = { ...DEFAULT_SIM_CONFIG, algorithm: 'es', populationSize: 20 };
      const trainer = new EvolutionTrainer(config);
      const evaluate = environmentAwareEvaluator(makeControlBenchmark(config));
      for (let g = 0; g < 6; g++) trainer.stepGeneration(evaluate);
      const before = trainer.getChampion();

      trainer.updateConfig({ mutationScale: 0.2 });
      trainer.stepGeneration(evaluate);
      expect(trainer.getChampion().fitness).toBeGreaterThanOrEqual(before.fitness);
    });
  });

  it('injects champion weights only when the length matches', () => {
    const trainer = new EvolutionTrainer(DEFAULT_SIM_CONFIG);
    const sizes = getLayerSizes('biped', DEFAULT_SIM_CONFIG.hiddenLayers);
    const weights = createRandomWeights(sizes, createRng(77));
    trainer.injectChampionWeights(weights);
    expect(trainer.getChampion().weights).toEqual(weights);

    const before = trainer.getChampion().weights;
    trainer.injectChampionWeights([1, 2, 3]);
    expect(trainer.getChampion().weights).toEqual(before);
  });
});

describe('loadPreset & baked TRAINED_PRESETS', () => {
  const PRESET_TASKS: RobotTaskId[] = ['biped', 'quadruped', 'carrier', 'hopper'];
  const presetConfig = (task: RobotTaskId): SimConfig => ({
    ...DEFAULT_SIM_CONFIG,
    task,
    algorithm: 'es',
    hiddenLayers: [12, 8],
    populationSize: 28,
  });

  it('ships one preset per task with finite weights matching the [12, 8] topology', () => {
    expect(Object.keys(TRAINED_PRESETS).sort()).toEqual([...PRESET_TASKS].sort());
    for (const task of PRESET_TASKS) {
      const preset = TRAINED_PRESETS[task];
      const sizes = getLayerSizes(task, [12, 8]);
      const count = computeWeightCount(sizes);
      expect(preset.task).toBe(task);
      expect(preset.label.length).toBeGreaterThan(0);
      const genomes = [preset.baseline, preset.champion, ...preset.milestones.map((m) => m.genome)];
      for (const g of genomes) {
        expect(g.layerSizes).toEqual(sizes);
        expect(g.weights).toHaveLength(count);
        expect(g.weights.every(Number.isFinite)).toBe(true);
        // Rounded to 4 decimals to keep the bundle small.
        expect(g.weights.every((w) => Math.abs(w * 10000 - Math.round(w * 10000)) < 1e-6)).toBe(true);
      }
      expect(preset.baseline.generation).toBe(1);
      expect(preset.champion.generation).toBeGreaterThanOrEqual(30);
      expect(preset.champion.distance).toBeGreaterThan(preset.baseline.distance);

      const milestoneGens = preset.milestones.map((m) => m.generation);
      expect(milestoneGens[0]).toBe(1);
      expect(milestoneGens[milestoneGens.length - 1]).toBe(preset.champion.generation);
      expect(milestoneGens.length).toBeGreaterThanOrEqual(3);
      expect(milestoneGens.length).toBeLessThanOrEqual(4);
      expect(milestoneGens).toEqual([...milestoneGens].sort((a, b) => a - b));

      expect(preset.history).toHaveLength(preset.champion.generation);
      preset.history.forEach((s, i) => {
        expect(s.generation).toBe(i + 1);
        expect([s.bestFitness, s.meanFitness, s.medianFitness, s.bestDistance, s.meanDistance].every(Number.isFinite)).toBe(true);
      });
    }
  });

  it('restores champion, history, milestones and a lively population from a preset', () => {
    for (const task of PRESET_TASKS) {
      const preset = TRAINED_PRESETS[task];
      const trainer = new EvolutionTrainer(presetConfig(task));
      trainer.loadPreset(preset);

      expect(trainer.getGeneration()).toBe(preset.champion.generation);
      expect(trainer.getCurriculumLevel()).toBe(1);
      expect(trainer.getChampion()).toEqual(preset.champion);
      expect(trainer.getHistory()).toEqual(preset.history);
      expect(trainer.getMilestones().map((m) => m.generation)).toEqual(preset.milestones.map((m) => m.generation));
      expect(trainer.getMilestones()[0].genome.weights).toEqual(preset.baseline.weights);

      const population = trainer.getPopulation();
      expect(population).toHaveLength(28);
      expect(population[0].weights).toEqual(preset.champion.weights);
      for (const ghost of population.slice(1)) {
        expect(ghost.weights).toHaveLength(preset.champion.weights.length);
        expect(ghost.weights).not.toEqual(preset.champion.weights);
        const maxDelta = Math.max(...ghost.weights.map((w, i) => Math.abs(w - preset.champion.weights[i])));
        expect(maxDelta).toBeLessThan(0.5);
      }

    }

    // The trainer keeps its own copy: later edits to the preset object never leak into it.
    const source = structuredClone(TRAINED_PRESETS.biped);
    const trainer = new EvolutionTrainer(presetConfig('biped'));
    trainer.loadPreset(source);
    const bestBefore = source.history[0].bestFitness;
    source.history[0].bestFitness = 1e9;
    source.champion.weights[0] = 1e9;
    expect(trainer.getHistory()[0].bestFitness).toBe(bestBefore);
    expect(trainer.getChampion().weights[0]).toBe(TRAINED_PRESETS.biped.champion.weights[0]);
  });

  it('continues training from the preset generation, keeping the champion unless beaten', () => {
    const preset = TRAINED_PRESETS.hopper;
    const config = presetConfig('hopper');
    const trainer = new EvolutionTrainer(config);
    trainer.loadPreset(preset);
    const evaluate = makeControlBenchmark(config);
    const stats = trainer.stepGeneration(evaluate);
    expect(stats.generation).toBe(preset.champion.generation + 1);
    expect(trainer.getHistory()).toHaveLength(preset.history.length + 1);
    // Sim-step accounting continues from the restored run instead of restarting at zero.
    expect(trainer.getHistory()[preset.history.length].elapsedSimSteps).toBeGreaterThan(
      preset.history[preset.history.length - 1].elapsedSimSteps,
    );
  });

  it('uses the last curriculum level for hybrid-adaptive and rejects mismatched presets', () => {
    const preset = TRAINED_PRESETS.biped;
    const hybrid = new EvolutionTrainer({ ...presetConfig('biped'), algorithm: 'hybrid-adaptive' });
    const history = preset.history.map((s, i) => ({ ...s, curriculumLevel: i === preset.history.length - 1 ? 0.6 : 0.3 }));
    hybrid.loadPreset({ ...preset, history });
    expect(hybrid.getCurriculumLevel()).toBe(0.6);

    const wrongTopology = new EvolutionTrainer({ ...presetConfig('biped'), hiddenLayers: [10, 6] });
    expect(() => wrongTopology.loadPreset(preset)).toThrow(/topology/);
    expect(wrongTopology.getGeneration()).toBe(0);

    const trainer = new EvolutionTrainer(presetConfig('biped'));
    const corrupt = { ...preset.champion, weights: preset.champion.weights.map((w, i) => (i === 3 ? Number.NaN : w)) };
    expect(() => trainer.loadPreset({ ...preset, champion: corrupt })).toThrow();
    expect(() => trainer.loadPreset({ ...preset, baseline: { ...preset.baseline, weights: [1, 2, 3] } })).toThrow();
    expect(() => new EvolutionTrainer(presetConfig('quadruped')).loadPreset(preset)).toThrow();
    expect(trainer.getGeneration()).toBe(0);

    // Milestones are optional: Gen 1 baseline and the champion are always restored.
    trainer.loadPreset({ baseline: preset.baseline, champion: preset.champion, history: preset.history });
    expect(trainer.getMilestones().map((m) => m.generation)).toEqual([1, preset.champion.generation]);
  });

  it('ships valid 4-decimal pre-trained ALGO_PRESETS for all 4 robots x 3 algorithms', () => {
    expect(ALGO_RACE_ORDER).toEqual(['es', 'ga-elitist', 'hybrid-adaptive']);
    for (const alg of ALGO_RACE_ORDER) {
      expect(ALGO_VISUAL_META[alg].label.length).toBeGreaterThan(0);
      expect(ALGO_VISUAL_META[alg].color).toMatch(/^#/);
    }

    for (const task of PRESET_TASKS) {
      const sizes = getLayerSizes(task, [12, 8]);
      const count = computeWeightCount(sizes);
      const byAlgo = ALGO_PRESETS[task];
      expect(Object.keys(byAlgo).sort()).toEqual(['es', 'ga-elitist', 'hybrid-adaptive']);

      for (const alg of ALGO_RACE_ORDER) {
        const g = byAlgo[alg];
        expect(g.layerSizes).toEqual(sizes);
        expect(g.weights).toHaveLength(count);
        expect(g.weights.every(Number.isFinite)).toBe(true);
        expect(g.weights.every((w) => Math.abs(w * 10000 - Math.round(w * 10000)) < 1e-6)).toBe(true);
        expect(g.distance).toBeGreaterThanOrEqual(4);
        expect(g.survivedSeconds).toBeGreaterThanOrEqual(9.5);
        if (task === 'carrier') {
          expect(g.cargoKeptSeconds).toBeGreaterThanOrEqual(9.5);
        }
      }

      // Each algorithm produced a distinct trained policy
      expect(byAlgo.es.weights).not.toEqual(byAlgo['ga-elitist'].weights);
      expect(byAlgo.es.weights).not.toEqual(byAlgo['hybrid-adaptive'].weights);
    }
  });
});

describe('brain serialization', () => {
  it('round-trips exact weights and metadata', () => {
    const { trainer, stats } = runGenerations('es', 3);
    const champion = trainer.getChampion();
    const json = exportBrainJson(champion, trainer.getConfig(), stats[2]);
    const imported = importBrainJson(json);
    expect(imported).not.toBeNull();
    expect(imported!.genome.weights).toEqual(champion.weights);
    expect(imported!.genome.layerSizes).toEqual(champion.layerSizes);
    expect(imported!.task).toBe('biped');
    expect(imported!.hiddenLayers).toEqual([12, 8]);
    expect(imported!.genome.generation).toBe(champion.generation);
    expect(imported!.genome.fitness).toBe(champion.fitness);
    expect(imported!.genome.distance).toBe(champion.distance);
    expect(imported!.recommendedConfig?.algorithm).toBe('es');
    expect(JSON.parse(json).format).toBe('evobot-brain-v1');
  });

  it('writes the exported genome\'s own generation/fitness/distance even when latest stats differ', () => {
    const { trainer, stats } = runGenerations('es', 40);
    const gen5 = trainer.getMilestones().find((m) => m.generation === 5)!.genome;
    const latest = stats[stats.length - 1];
    expect(latest.generation).toBe(40);

    const file = JSON.parse(exportBrainJson(gen5, trainer.getConfig(), latest)) as Record<string, unknown>;
    expect(file.generation).toBe(5);
    expect(file.fitness).toBe(gen5.fitness);
    expect(file.distance).toBe(gen5.distance);
    expect(file.survivedSeconds).toBe(gen5.survivedSeconds);
    expect(file.cargoKeptSeconds).toBe(gen5.cargoKeptSeconds);
    expect(file.fitness).not.toBe(latest.bestFitness);
  });

  it('clamps crafted config snapshots to safe bounds on import', () => {
    const { trainer } = runGenerations('es', 1);
    const good = JSON.parse(exportBrainJson(trainer.getChampion(), trainer.getConfig())) as Record<string, unknown>;
    const crafted = {
      ...good,
      configSnapshot: {
        ...(good.configSnapshot as Record<string, unknown>),
        populationSize: 5_000_000,
        episodeSeconds: 1e9,
        mutationScale: 1e9,
        gravity: -50,
        seed: -3.5,
      },
    };
    const imported = importBrainJson(JSON.stringify(crafted));
    expect(imported).not.toBeNull();
    const rec = imported!.recommendedConfig!;
    expect(rec.populationSize).toBeLessThanOrEqual(60);
    expect(rec.populationSize).toBeGreaterThanOrEqual(2);
    expect(rec.episodeSeconds).toBeLessThanOrEqual(30);
    expect(rec.mutationScale).toBeLessThanOrEqual(2);
    expect(rec.gravity).toBe(0);
    expect(Number.isInteger(rec.seed)).toBe(true);
    expect(rec.seed).toBeGreaterThanOrEqual(0);

    const tiny = importBrainJson(
      JSON.stringify({
        ...good,
        configSnapshot: { ...(good.configSnapshot as Record<string, unknown>), populationSize: -4, episodeSeconds: 0, mutationScale: 0 },
      }),
    );
    expect(tiny!.recommendedConfig!.populationSize).toBe(2);
    expect(tiny!.recommendedConfig!.episodeSeconds).toBe(0.5);
    expect(tiny!.recommendedConfig!.mutationScale).toBe(0.001);
  });

  it('trainer sanitizes absurd population / episode / gravity values', () => {
    const trainer = new EvolutionTrainer({
      ...DEFAULT_SIM_CONFIG,
      populationSize: 5_000_000,
      episodeSeconds: 1e9,
      mutationScale: 1e9,
      gravity: 1e9,
    });
    const cfg = trainer.getConfig();
    expect(cfg.populationSize).toBeLessThanOrEqual(64);
    expect(cfg.episodeSeconds).toBeLessThanOrEqual(30);
    expect(cfg.mutationScale).toBeLessThanOrEqual(2);
    expect(cfg.gravity).toBeLessThanOrEqual(30);
    expect(trainer.getPopulation()).toHaveLength(cfg.populationSize);
  });

  it('rejects malformed, mistyped and wrong-length files with null', () => {
    const { trainer } = runGenerations('es', 1);
    const good = JSON.parse(exportBrainJson(trainer.getChampion(), trainer.getConfig())) as Record<string, unknown>;
    const weights = good.weights as number[];

    const bad = (patch: Record<string, unknown>) => importBrainJson(JSON.stringify({ ...good, ...patch }));

    expect(importBrainJson('not json {')).toBeNull();
    expect(importBrainJson('null')).toBeNull();
    expect(importBrainJson('[]')).toBeNull();
    expect(bad({ format: 'evobot-brain-v2' })).toBeNull();
    expect(bad({ task: 'hexapod' })).toBeNull();
    expect(bad({ task: 'quadruped' })).toBeNull();
    expect(bad({ layerSizes: [16, 12, 8] })).toBeNull();
    expect(bad({ layerSizes: [16, 0, 8, 4] })).toBeNull();
    expect(bad({ weights: weights.slice(1) })).toBeNull();
    expect(bad({ weights: [...weights, 0] })).toBeNull();
    expect(bad({ weights: weights.map((w, i) => (i === 5 ? 'x' : w)) })).toBeNull();
    expect(bad({ weights: weights.map((w, i) => (i === 5 ? null : w)) })).toBeNull();
    expect(importBrainJson(JSON.stringify(good))).not.toBeNull();
  });
});
