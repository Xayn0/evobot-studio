import { describe, it, expect } from 'vitest';
import { DEFAULT_SIM_CONFIG, TASK_METADATA, type RobotTaskId, type SimConfig } from '../../types/sim';
import { EvolutionTrainer } from '../../ml';
import { createPhysicsEvaluator, createLiveSwarm, recordEpisode, TrainerClient } from '../index';

function makeFastConfig(task: RobotTaskId, overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    task,
    algorithm: 'es',
    terrain: 'flat',
    populationSize: 16,
    hiddenLayers: task === 'biped' ? [12, 8] : [16, 12],
    episodeSeconds: 6,
    ...overrides,
  };
}

describe('Physics + ML Simulation Convergence & Swarm Runner', () => {
  it('records full episodes with neural activations and terrain profiles across all 3 robots', () => {
    const tasks: RobotTaskId[] = ['biped', 'quadruped', 'carrier'];
    for (const task of tasks) {
      const cfg = makeFastConfig(task, { episodeSeconds: 2 });
      const trainer = new EvolutionTrainer(cfg);
      const champion = trainer.getChampion();
      const recorded = recordEpisode(champion, cfg, 1, {
        maxSeconds: 2,
        pokeAtSeconds: 0.5,
        pokeImpulse: { fx: 15, fy: 0 },
      });

      expect(recorded.frames.length).toBeGreaterThanOrEqual(60);
      expect(recorded.terrainPoints.length).toBeGreaterThan(20);

      const first = recorded.frames[0];
      expect(first.nnInputs).toHaveLength(TASK_METADATA[task].inputCount);
      expect(first.nnOutputs).toHaveLength(TASK_METADATA[task].outputCount);
      expect(first.nnHidden1).toHaveLength(cfg.hiddenLayers[0]);
      expect(first.nnHidden2).toHaveLength(cfg.hiddenLayers[1]);
      expect(first.bodies.length).toBeGreaterThan(0);
      expect(first.joints.length).toBe(TASK_METADATA[task].outputCount);
    }
  });

  it('steps a live ghost swarm and responds physically to poke impulses', () => {
    const cfg = makeFastConfig('biped', { populationSize: 8 });
    const trainer = new EvolutionTrainer(cfg);
    const evaluator = createPhysicsEvaluator();
    trainer.stepGeneration(evaluator);

    const swarm = createLiveSwarm(trainer.getPopulation(), cfg, 1, 5);
    const s1 = swarm.step();
    expect(s1.ghostFrames).toHaveLength(5);
    expect(Number.isFinite(s1.championFrame.torsoX)).toBe(true);

    const beforeVx = s1.championFrame.bodies[0].vx;
    swarm.pokeChampion(45, 0);
    const s2 = swarm.step();
    expect(Math.abs(s2.championFrame.bodies[0].vx - beforeVx)).toBeGreaterThan(0.5);

    swarm.reset();
    const sReset = swarm.step();
    expect(sReset.time).toBeLessThan(0.05);
  });

  it('evolves genuine locomotion improvements on biped, quadruped, and carrier', () => {
    const evaluator = createPhysicsEvaluator();
    const tasks: RobotTaskId[] = ['biped', 'quadruped', 'carrier'];

    for (const task of tasks) {
      const cfg = makeFastConfig(task, { populationSize: 24, episodeSeconds: 6 });
      const trainer = new EvolutionTrainer(cfg);

      const g1 = trainer.stepGeneration(evaluator);
      let latest = g1;
      for (let gen = 2; gen <= 18; gen++) {
        latest = trainer.stepGeneration(evaluator);
      }

      const history = trainer.getHistory();
      const peakFitness = Math.max(...history.map((h) => h.bestFitness));
      const peakDistance = Math.max(...history.map((h) => h.bestDistance));
      const champion = trainer.getChampion();

      expect(Number.isFinite(latest.bestFitness)).toBe(true);
      expect(Number.isFinite(latest.bestDistance)).toBe(true);
      expect(champion.fitness).toBeGreaterThan(g1.bestFitness);
      expect(peakFitness).toBeGreaterThan(g1.bestFitness);
      expect(latest.meanFitness).toBeGreaterThan(g1.meanFitness);
      expect(peakDistance).toBeGreaterThan(1.0);
    }
  }, 30000);

  it('TrainerClient manages init, generation steps, config updates, brain injection, and dispose', async () => {
    const client = new TrainerClient();
    const initState = await client.init(makeFastConfig('biped', { populationSize: 8, episodeSeconds: 2 }));
    expect(initState.generation).toBe(0);
    expect(initState.population).toHaveLength(8);

    const progressUpdates: number[] = [];
    const stepped = await client.stepGenerations(2, (completed) => progressUpdates.push(completed));
    expect(progressUpdates).toEqual([1, 2]);
    expect(stepped.generation).toBe(2);
    expect(stepped.history).toHaveLength(2);

    const updated = await client.updateConfig({ gravity: 1.62 });
    expect(updated.config.gravity).toBe(1.62);

    const injected = await client.injectBrain(stepped.champion.weights.map((w) => w * 0.9));
    expect(injected.champion.weights.length).toBe(stepped.champion.weights.length);

    client.dispose();
  });
});
