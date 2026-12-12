import type { Genome, GenerationStats, SimConfig } from '../types/sim';
import { computeWeightCount, createRandomWeights, getLayerSizes } from './nn';
import { createRng } from './prng';
import type { Rng } from './prng';

/** Result of one episode rollout, produced by the injected simulator. */
export interface EpisodeEvalResult {
  fitness: number;
  distance: number;
  survivedSeconds: number;
  cargoKeptSeconds: number;
  steps?: number;
}

/** Dependency-injected episode runner (keeps `src/ml` decoupled from the physics engine). */
export type EpisodeEvaluator = (
  genome: Genome,
  config: SimConfig,
  curriculumLevel: number,
) => EpisodeEvalResult;

const FITNESS_FLOOR = -1e6;
const SIM_STEPS_PER_SECOND = 60;

const ADAM_BETA1 = 0.9;
const ADAM_BETA2 = 0.999;
const ADAM_EPS = 1e-8;

const TOURNAMENT_SIZE = 3;
const CURRICULUM_UP_STEP = 0.1;
const CURRICULUM_DOWN_STEP = 0.05;
const CURRICULUM_MIN_SCALE = 0.05;

const MILESTONE_GENERATIONS = new Set([1, 2, 3, 5, 10, 15, 20, 30, 40, 50, 75, 100]);

function isMilestoneGeneration(generation: number): boolean {
  return (
    MILESTONE_GENERATIONS.has(generation) || (generation > 100 && (generation - 100) % 25 === 0)
  );
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function sanitizeConfig(config: SimConfig): SimConfig {
  return {
    ...config,
    hiddenLayers: [config.hiddenLayers[0], config.hiddenLayers[1]],
    rewardWeights: { ...config.rewardWeights },
    populationSize: Number.isFinite(config.populationSize)
      ? clamp(Math.floor(config.populationSize), 2, 64)
      : 28,
    mutationRate: clamp(Number.isFinite(config.mutationRate) ? config.mutationRate : 0.1, 0, 1),
    mutationScale: clamp(Number.isFinite(config.mutationScale) ? config.mutationScale : 0.25, 1e-3, 2),
    eliteFraction: clamp(Number.isFinite(config.eliteFraction) ? config.eliteFraction : 0.2, 0, 0.9),
    gravity: clamp(Number.isFinite(config.gravity) ? config.gravity : 9.81, 0, 30),
    episodeSeconds: clamp(Number.isFinite(config.episodeSeconds) ? config.episodeSeconds : 10, 0.5, 30),
    seed: Number.isFinite(config.seed) ? Math.floor(config.seed) >>> 0 : 1,
  };
}

function cloneGenome(genome: Genome): Genome {
  return { ...genome, weights: genome.weights.slice(), layerSizes: genome.layerSizes.slice() };
}

function sameSizes(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** One population member to evaluate; ES-derived members carry the noise that produced them. */
interface Candidate {
  weights: number[];
  noise?: number[];
  sign?: 1 | -1;
}

interface CurriculumReference {
  mean: number;
  best: number;
  generations: number;
}

/**
 * Neuroevolution trainer supporting OpenAI-style Evolution Strategies, an elitist GA,
 * and an adaptive-curriculum ES/elite hybrid. Fully deterministic for a given seed + evaluator.
 */
export class EvolutionTrainer {
  private config: SimConfig;
  private layerSizes: number[];
  private rng: Rng;

  /** Current parameter mean (ES center / best-known weights for GA). */
  private mean: number[];
  private adamM: number[];
  private adamV: number[];
  private adamT = 0;

  private population: Genome[] = [];
  private history: GenerationStats[] = [];
  private milestones = new Map<number, Genome>();

  private champion!: Genome;
  private championLevel = 0;
  /** True until a generation has produced a champion for the current setup (fresh or injected). */
  private championStale = true;

  private generation = 0;
  private curriculumLevel = 1;
  private curriculumRef: CurriculumReference | null = null;
  private totalSimSteps = 0;

  constructor(config: SimConfig) {
    this.config = sanitizeConfig(config);
    this.layerSizes = getLayerSizes(this.config.task, this.config.hiddenLayers);
    this.rng = createRng(this.config.seed);
    this.mean = [];
    this.adamM = [];
    this.adamV = [];
    this.reset();
  }

  getConfig(): SimConfig {
    return sanitizeConfig(this.config);
  }

  getGeneration(): number {
    return this.generation;
  }

  getCurriculumLevel(): number {
    return this.curriculumLevel;
  }

  getHistory(): GenerationStats[] {
    return this.history.slice();
  }

  getMilestones(): Array<{ generation: number; genome: Genome }> {
    return [...this.milestones.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([generation, genome]) => ({ generation, genome: cloneGenome(genome) }));
  }

  getChampion(): Genome {
    return cloneGenome(this.champion);
  }

  getPopulation(): Genome[] {
    return this.population.map(cloneGenome);
  }

  /** Loads external weights (e.g. an imported brain) as the new search center and champion. */
  injectChampionWeights(weights: number[]): void {
    if (
      weights.length !== computeWeightCount(this.layerSizes) ||
      !weights.every((w) => Number.isFinite(w))
    ) {
      return;
    }
    this.mean = weights.slice();
    this.adamM.fill(0);
    this.adamV.fill(0);
    this.adamT = 0;

    const injected = this.makeGenome(weights.slice(), `injected-${this.generation}`);
    this.population[0] = injected;
    this.champion = cloneGenome(injected);
    this.championStale = true;
  }

  /**
   * Restores a pre-trained run (e.g. a baked showcase preset): the champion becomes the new search
   * center, history/milestones are restored for telemetry & comparisons, and the population is
   * seeded with small perturbations of the champion so the live ghost swarm is populated at once.
   * Throws if any genome does not fit the current network topology.
   */
  loadPreset(preset: {
    baseline: Genome;
    champion: Genome;
    history: GenerationStats[];
    milestones?: Array<{ generation: number; genome: Genome }>;
  }): void {
    const count = computeWeightCount(this.layerSizes);
    const fits = (genome: Genome): boolean =>
      genome.weights.length === count &&
      genome.weights.every((w) => Number.isFinite(w)) &&
      (genome.layerSizes.length === 0 || sameSizes(genome.layerSizes, this.layerSizes));
    const milestones = preset.milestones ?? [];
    if (!fits(preset.baseline) || !fits(preset.champion) || !milestones.every((m) => fits(m.genome))) {
      throw new Error(
        `Preset does not match the current network topology [${this.layerSizes.join(', ')}]`,
      );
    }

    this.mean = preset.champion.weights.slice();
    this.adamM = new Array<number>(count).fill(0);
    this.adamV = new Array<number>(count).fill(0);
    this.adamT = 0;

    const history = preset.history.map((s) => ({ ...s, championGenome: cloneGenome(s.championGenome) }));
    const last = history[history.length - 1];
    // Continue numbering after the restored history so new generations never collide with it.
    this.generation = Math.max(1, preset.champion.generation, last?.generation ?? 0);
    this.curriculumLevel =
      this.config.algorithm === 'hybrid-adaptive' ? (last?.curriculumLevel ?? 1) : 1;
    this.curriculumRef = null;
    this.history = history;
    this.totalSimSteps = last?.elapsedSimSteps ?? 0;

    this.milestones.clear();
    const sorted = milestones.slice().sort((a, b) => a.generation - b.generation);
    for (const m of sorted) this.milestones.set(m.generation, cloneGenome(m.genome));
    this.milestones.set(1, cloneGenome(preset.baseline));
    this.milestones.set(Math.max(1, preset.champion.generation), cloneGenome(preset.champion));

    const sigma = 0.05;
    this.population = [cloneGenome(preset.champion)];
    while (this.population.length < this.config.populationSize) {
      const weights = preset.champion.weights.map((w) => w + this.rng.gaussian() * sigma);
      this.population.push(this.makeGenome(weights, `preset-${this.population.length}`));
    }

    this.champion = cloneGenome(preset.champion);
    this.championLevel = this.curriculumLevel;
    this.championStale = false;
  }

  updateConfig(patch: Partial<SimConfig>): void {
    const prev = this.config;
    const next = sanitizeConfig({
      ...prev,
      ...patch,
      rewardWeights: { ...prev.rewardWeights, ...patch.rewardWeights },
    });
    const nextSizes = getLayerSizes(next.task, next.hiddenLayers);
    const topologyChanged = next.task !== prev.task || !sameSizes(nextSizes, this.layerSizes);

    this.config = next;
    if (topologyChanged) {
      this.layerSizes = nextSizes;
      this.reset();
      return;
    }

    // The environment or fitness function changed, so the stored champion's score is no longer
    // comparable: let the next generation promote its true best under the new setup.
    const pw = prev.rewardWeights;
    const nw = next.rewardWeights;
    if (
      next.terrain !== prev.terrain ||
      next.gravity !== prev.gravity ||
      next.episodeSeconds !== prev.episodeSeconds ||
      nw.distance !== pw.distance ||
      nw.upright !== pw.upright ||
      nw.energyPenalty !== pw.energyPenalty ||
      nw.cargoStability !== pw.cargoStability
    ) {
      this.championStale = true;
      this.curriculumRef = null;
    }

    if (next.seed !== prev.seed) this.rng = createRng(next.seed + this.generation);
    if (next.populationSize !== prev.populationSize) this.resizePopulation();
    if (next.algorithm !== prev.algorithm) {
      this.curriculumLevel = next.algorithm === 'hybrid-adaptive' ? 0 : 1;
      this.curriculumRef = null;
    }
  }

  stepGeneration(evaluate: EpisodeEvaluator): GenerationStats {
    const generation = this.generation + 1;
    const level = this.curriculumLevel;
    const evalConfig = this.getConfig();

    let candidates: Candidate[];
    switch (this.config.algorithm) {
      case 'ga-elitist':
        candidates = this.buildGaCandidates();
        break;
      case 'hybrid-adaptive':
        candidates = this.buildHybridCandidates();
        break;
      case 'es':
      default:
        candidates = this.buildEsCandidates();
        break;
    }

    const evaluated: Genome[] = [];
    let stepsThisGen = 0;
    candidates.forEach((candidate, index) => {
      const genome = this.makeGenome(candidate.weights, `g${generation}-${index}`, generation);
      const result = evaluate(genome, evalConfig, level);
      genome.fitness = Number.isFinite(result.fitness) ? result.fitness : FITNESS_FLOOR;
      genome.distance = Number.isFinite(result.distance) ? result.distance : 0;
      genome.survivedSeconds = Number.isFinite(result.survivedSeconds) ? result.survivedSeconds : 0;
      genome.cargoKeptSeconds = Number.isFinite(result.cargoKeptSeconds) ? result.cargoKeptSeconds : 0;
      stepsThisGen +=
        result.steps !== undefined && Number.isFinite(result.steps)
          ? result.steps
          : Math.round(evalConfig.episodeSeconds * SIM_STEPS_PER_SECOND);
      evaluated.push(genome);
    });
    this.totalSimSteps += stepsThisGen;

    // Parameter updates (use evaluation order, which matches `candidates`).
    if (this.config.algorithm === 'es' || this.config.algorithm === 'hybrid-adaptive') {
      this.esUpdate(candidates, evaluated);
    }

    const ranked = evaluated.slice().sort((a, b) => b.fitness - a.fitness);
    const best = ranked[0];
    if (this.config.algorithm === 'ga-elitist') this.mean = best.weights.slice();
    this.population = ranked;

    if (this.championStale || level !== this.championLevel || best.fitness > this.champion.fitness) {
      this.champion = cloneGenome(best);
      this.championLevel = level;
      this.championStale = false;
    }

    const fitnesses = ranked.map((g) => g.fitness);
    const sortedAsc = fitnesses.slice().reverse();
    const mid = sortedAsc.length >> 1;
    const median =
      sortedAsc.length % 2 === 1 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;

    const stats: GenerationStats = {
      generation,
      bestFitness: best.fitness,
      meanFitness: fitnesses.reduce((s, f) => s + f, 0) / fitnesses.length,
      medianFitness: median,
      bestDistance: ranked.reduce((m, g) => Math.max(m, g.distance), -Infinity),
      meanDistance: ranked.reduce((s, g) => s + g.distance, 0) / ranked.length,
      curriculumLevel: level,
      championGenome: cloneGenome(best),
      elapsedSimSteps: this.totalSimSteps,
    };

    this.generation = generation;
    this.history.push(stats);
    if (isMilestoneGeneration(generation)) this.milestones.set(generation, cloneGenome(best));
    if (this.config.algorithm === 'hybrid-adaptive') this.adaptCurriculum(stats);

    return stats;
  }

  // ---------------------------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------------------------

  private reset(): void {
    const count = computeWeightCount(this.layerSizes);
    this.rng = createRng(this.config.seed);
    this.mean = createRandomWeights(this.layerSizes, this.rng);
    this.adamM = new Array<number>(count).fill(0);
    this.adamV = new Array<number>(count).fill(0);
    this.adamT = 0;

    this.population = [];
    for (let i = 0; i < this.config.populationSize; i++) {
      this.population.push(this.makeGenome(createRandomWeights(this.layerSizes, this.rng), `init-${i}`, 0));
    }

    this.history = [];
    this.milestones.clear();
    this.generation = 0;
    this.totalSimSteps = 0;
    this.curriculumLevel = this.config.algorithm === 'hybrid-adaptive' ? 0 : 1;
    this.curriculumRef = null;

    this.champion = this.makeGenome(this.mean.slice(), 'init-mean', 0);
    this.championLevel = this.curriculumLevel;
    this.championStale = true;
  }

  private resizePopulation(): void {
    const target = this.config.populationSize;
    if (this.population.length > target) {
      this.population = this.population.slice(0, target);
      return;
    }
    const sigma = this.config.mutationScale;
    const base = this.population.length;
    while (this.population.length < target) {
      const source = base > 0 ? this.population[this.population.length % base].weights : this.mean;
      const weights = source.map((w) => w + this.rng.gaussian() * sigma * 0.5);
      this.population.push(this.makeGenome(weights, `grow-${this.population.length}`, this.generation));
    }
  }

  private makeGenome(weights: number[], id: string, generation = this.generation): Genome {
    return {
      id,
      weights,
      layerSizes: this.layerSizes.slice(),
      fitness: 0,
      distance: 0,
      generation,
      survivedSeconds: 0,
      cargoKeptSeconds: 0,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Evolution Strategies
  // ---------------------------------------------------------------------------------------------

  /** Mean vector + antithetic noise pairs (+eps, -eps) (+ one unpaired sample if budget is even). */
  private buildPerturbations(budget: number): Candidate[] {
    const sigma = this.config.mutationScale;
    const dim = this.mean.length;
    const pairs = Math.max(1, Math.floor(budget / 2));
    const out: Candidate[] = [];

    const push = (noise: number[], sign: 1 | -1) => {
      out.push({ weights: this.mean.map((m, i) => m + sign * sigma * noise[i]), noise, sign });
    };
    for (let p = 0; p < pairs; p++) {
      const noise = new Array<number>(dim);
      for (let i = 0; i < dim; i++) noise[i] = this.rng.gaussian();
      push(noise, 1);
      push(noise, -1);
    }
    if (budget > pairs * 2) {
      const noise = new Array<number>(dim);
      for (let i = 0; i < dim; i++) noise[i] = this.rng.gaussian();
      push(noise, 1);
    }
    return out;
  }

  private buildEsCandidates(): Candidate[] {
    // Slot 0 evaluates the current mean so champion tracking reflects the actual search center.
    return [{ weights: this.mean.slice() }, ...this.buildPerturbations(this.config.populationSize - 1)];
  }

  /** Centered-rank shaped gradient estimate followed by an Adam ascent step on the mean. */
  private esUpdate(candidates: Candidate[], evaluated: Genome[]): void {
    const idx: number[] = [];
    candidates.forEach((c, i) => {
      if (c.noise) idx.push(i);
    });
    const k = idx.length;
    if (k < 2) return;

    const order = idx.slice().sort((a, b) => evaluated[a].fitness - evaluated[b].fitness);
    const utility = new Map<number, number>();
    order.forEach((candidateIndex, rank) => utility.set(candidateIndex, rank / (k - 1) - 0.5));

    const sigma = this.config.mutationScale;
    const dim = this.mean.length;
    const grad = new Array<number>(dim).fill(0);
    for (const i of idx) {
      const c = candidates[i];
      const u = (utility.get(i) as number) * (c.sign as number);
      const noise = c.noise as number[];
      for (let d = 0; d < dim; d++) grad[d] += u * noise[d];
    }
    const scale = 1 / (k * sigma);

    const lr = clamp(sigma * 0.2, 0.005, 0.1);
    this.adamT += 1;
    const c1 = 1 - Math.pow(ADAM_BETA1, this.adamT);
    const c2 = 1 - Math.pow(ADAM_BETA2, this.adamT);
    for (let d = 0; d < dim; d++) {
      const g = grad[d] * scale;
      const m = ADAM_BETA1 * this.adamM[d] + (1 - ADAM_BETA1) * g;
      const v = ADAM_BETA2 * this.adamV[d] + (1 - ADAM_BETA2) * g * g;
      this.adamM[d] = m;
      this.adamV[d] = v;
      this.mean[d] += (lr * (m / c1)) / (Math.sqrt(v / c2) + ADAM_EPS);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Genetic algorithm
  // ---------------------------------------------------------------------------------------------

  private eliteCount(): number {
    const n = this.config.populationSize;
    return clamp(Math.round(n * this.config.eliteFraction), 1, Math.max(1, n - 1));
  }

  private buildGaCandidates(): Candidate[] {
    const n = this.config.populationSize;
    if (this.generation === 0) return this.population.map((g) => ({ weights: g.weights.slice() }));

    const parents = this.population;
    const eliteCount = this.eliteCount();
    const out: Candidate[] = [];
    for (let i = 0; i < eliteCount; i++) out.push({ weights: parents[i].weights.slice() });
    while (out.length < n) out.push({ weights: this.makeChild(parents) });
    return out;
  }

  private tournament(parents: Genome[]): Genome {
    let winner = parents[this.rng.int(0, parents.length - 1)];
    for (let i = 1; i < TOURNAMENT_SIZE; i++) {
      const challenger = parents[this.rng.int(0, parents.length - 1)];
      if (challenger.fitness > winner.fitness) winner = challenger;
    }
    return winner;
  }

  /** Tournament selection, uniform or blend crossover, then per-gene Gaussian mutation. */
  private makeChild(parents: Genome[]): number[] {
    const a = this.tournament(parents).weights;
    const b = this.tournament(parents).weights;
    const { mutationRate, mutationScale } = this.config;
    const uniform = this.rng.next() < 0.5;
    const blend = this.rng.next();
    const child = new Array<number>(a.length);
    for (let i = 0; i < a.length; i++) {
      let gene = uniform ? (this.rng.next() < 0.5 ? a[i] : b[i]) : blend * a[i] + (1 - blend) * b[i];
      if (this.rng.next() < mutationRate) gene += this.rng.gaussian() * mutationScale;
      child[i] = gene;
    }
    return child;
  }

  // ---------------------------------------------------------------------------------------------
  // Hybrid: elites + ES perturbations + GA child, with adaptive curriculum
  // ---------------------------------------------------------------------------------------------

  private buildHybridCandidates(): Candidate[] {
    const n = this.config.populationSize;
    const eliteCount = Math.min(this.eliteCount(), Math.max(1, Math.floor(n / 2)));
    const out: Candidate[] = [];

    for (let i = 0; i < eliteCount; i++) out.push({ weights: this.population[i].weights.slice() });
    out.push({ weights: this.mean.slice() });

    const remaining = n - out.length;
    const pairs = Math.max(1, Math.floor(remaining / 2));
    out.push(...this.buildPerturbations(pairs * 2));
    if (remaining - pairs * 2 > 0) {
      out.push({ weights: this.makeChild(this.population.slice(0, Math.max(2, eliteCount))) });
    }
    return out;
  }

  /**
   * Raises difficulty when mean/best fitness has improved well beyond where this level started,
   * and eases it back slightly if performance collapses. Thresholds are relative to the
   * fitness scale seen at the level's first generation, so they are unit-agnostic.
   */
  private adaptCurriculum(stats: GenerationStats): void {
    if (this.curriculumRef === null) {
      this.curriculumRef = { mean: stats.meanFitness, best: stats.bestFitness, generations: 1 };
      return;
    }
    const ref = this.curriculumRef;
    ref.generations += 1;

    const scale = Math.max(Math.abs(ref.mean), Math.abs(ref.best), CURRICULUM_MIN_SCALE);
    const meanGain = stats.meanFitness - ref.mean;
    const bestGain = stats.bestFitness - ref.best;

    if (ref.generations >= 2 && this.curriculumLevel < 1 && (meanGain >= 0.2 * scale || bestGain >= 0.3 * scale)) {
      this.curriculumLevel = Math.min(1, this.curriculumLevel + CURRICULUM_UP_STEP);
      this.curriculumRef = null;
    } else if (
      ref.generations >= 3 &&
      this.curriculumLevel > 0 &&
      meanGain < -0.6 * scale &&
      bestGain < -0.4 * scale
    ) {
      this.curriculumLevel = Math.max(0, this.curriculumLevel - CURRICULUM_DOWN_STEP);
      this.curriculumRef = null;
    }
    // Avoid float drift (0.1 * 10 !== 1).
    this.curriculumLevel = Math.round(this.curriculumLevel * 1000) / 1000;
  }
}
