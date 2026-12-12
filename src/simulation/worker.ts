import type { GenerationStats, Genome, SimConfig } from '../types/sim';
import { EvolutionTrainer } from '../ml';
import type { TrainedPreset } from '../ml';
import { createPhysicsEvaluator } from './runner';

/** The parts of a {@link TrainedPreset} the trainer needs to resume from it. */
export type TrainedPresetPayload = Pick<TrainedPreset, 'baseline' | 'champion' | 'history'> &
  Partial<Pick<TrainedPreset, 'milestones'>>;

export interface TrainerSnapshot {
  config: SimConfig;
  generation: number;
  curriculumLevel: number;
  champion: Genome;
  latestStats: GenerationStats | null;
  history: GenerationStats[];
  milestones: Array<{ generation: number; genome: Genome }>;
  population: Genome[];
}

export type WorkerRequest =
  | { id: number; type: 'init'; config: SimConfig }
  | { id: number; type: 'step-generations'; count: number }
  | { id: number; type: 'update-config'; patch: Partial<SimConfig> }
  | { id: number; type: 'inject-brain'; weights: number[] }
  | { id: number; type: 'load-preset'; preset: TrainedPresetPayload };

export type WorkerResponse =
  | { id: number; type: 'progress'; completed: number; total: number; stats: GenerationStats }
  | { id: number; type: 'result'; state: TrainerSnapshot }
  | { id: number; type: 'error'; error: string };

const evaluator = createPhysicsEvaluator();
let trainer: EvolutionTrainer | null = null;

function buildSnapshot(activeTrainer: EvolutionTrainer): TrainerSnapshot {
  const history = activeTrainer.getHistory();
  return {
    config: activeTrainer.getConfig(),
    generation: activeTrainer.getGeneration(),
    curriculumLevel: activeTrainer.getCurriculumLevel(),
    champion: activeTrainer.getChampion(),
    latestStats: history.length > 0 ? history[history.length - 1] : null,
    history,
    milestones: activeTrainer.getMilestones(),
    population: activeTrainer.getPopulation(),
  };
}

if (typeof self !== 'undefined' && typeof (self as unknown as DedicatedWorkerGlobalScope).postMessage === 'function') {
  const ctx = self as unknown as DedicatedWorkerGlobalScope;
  ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
    const req = event.data;
    try {
      if (req.type === 'init') {
        trainer = new EvolutionTrainer(req.config);
        ctx.postMessage({ id: req.id, type: 'result', state: buildSnapshot(trainer) } satisfies WorkerResponse);
        return;
      }

      if (!trainer) {
        throw new Error('Trainer not initialized');
      }

      if (req.type === 'update-config') {
        trainer.updateConfig(req.patch);
        ctx.postMessage({ id: req.id, type: 'result', state: buildSnapshot(trainer) } satisfies WorkerResponse);
        return;
      }

      if (req.type === 'inject-brain') {
        trainer.injectChampionWeights(req.weights);
        ctx.postMessage({ id: req.id, type: 'result', state: buildSnapshot(trainer) } satisfies WorkerResponse);
        return;
      }

      if (req.type === 'load-preset') {
        trainer.loadPreset(req.preset);
        ctx.postMessage({ id: req.id, type: 'result', state: buildSnapshot(trainer) } satisfies WorkerResponse);
        return;
      }

      if (req.type === 'step-generations') {
        const count = Math.max(1, Math.floor(req.count));
        for (let i = 0; i < count; i++) {
          const stats = trainer.stepGeneration(evaluator);
          ctx.postMessage({
            id: req.id,
            type: 'progress',
            completed: i + 1,
            total: count,
            stats,
          } satisfies WorkerResponse);
        }
        ctx.postMessage({ id: req.id, type: 'result', state: buildSnapshot(trainer) } satisfies WorkerResponse);
      }
    } catch (err) {
      ctx.postMessage({
        id: req.id,
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      } satisfies WorkerResponse);
    }
  };
}

interface DedicatedWorkerGlobalScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
}
