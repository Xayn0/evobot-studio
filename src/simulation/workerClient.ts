import type { GenerationStats, SimConfig } from '../types/sim';
import { EvolutionTrainer } from '../ml';
import { createPhysicsEvaluator } from './runner';
import type { TrainedPresetPayload, TrainerSnapshot, WorkerRequest, WorkerResponse } from './worker';

export type ProgressCallback = (completed: number, total: number, stats: GenerationStats) => void;

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WorkerPayload = DistributeOmit<WorkerRequest, 'id'>;

interface PendingRequest {
  resolve: (snapshot: TrainerSnapshot) => void;
  reject: (err: Error) => void;
  onProgress?: ProgressCallback;
}

/**
 * Promise-based client around the neuroevolution WebWorker with a seamless
 * in-process synchronous fallback when running inside test environments without Workers.
 */
export class TrainerClient {
  private worker: Worker | null = null;
  private fallbackTrainer: EvolutionTrainer | null = null;
  private fallbackEvaluator = createPhysicsEvaluator();
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  constructor() {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          const msg = event.data;
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          if (msg.type === 'progress') {
            entry.onProgress?.(msg.completed, msg.total, msg.stats);
            return;
          }
          this.pending.delete(msg.id);
          if (msg.type === 'error') {
            entry.reject(new Error(msg.error));
          } else {
            entry.resolve(msg.state);
          }
        };
        this.worker.onerror = (err) => {
          const message = err.message || 'Simulation worker crashed';
          for (const [, entry] of this.pending) {
            entry.reject(new Error(message));
          }
          this.pending.clear();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  private buildFallbackSnapshot(): TrainerSnapshot {
    if (!this.fallbackTrainer) {
      throw new Error('Trainer not initialized');
    }
    const history = this.fallbackTrainer.getHistory();
    return {
      config: this.fallbackTrainer.getConfig(),
      generation: this.fallbackTrainer.getGeneration(),
      curriculumLevel: this.fallbackTrainer.getCurriculumLevel(),
      champion: this.fallbackTrainer.getChampion(),
      latestStats: history.length > 0 ? history[history.length - 1] : null,
      history,
      milestones: this.fallbackTrainer.getMilestones(),
      population: this.fallbackTrainer.getPopulation(),
    };
  }

  private sendWorker(req: WorkerPayload, onProgress?: ProgressCallback): Promise<TrainerSnapshot> {
    const worker = this.worker!;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  async init(config: SimConfig): Promise<TrainerSnapshot> {
    if (this.worker) {
      return this.sendWorker({ type: 'init', config });
    }
    this.fallbackTrainer = new EvolutionTrainer(config);
    return this.buildFallbackSnapshot();
  }

  async stepGenerations(count: number, onProgress?: ProgressCallback): Promise<TrainerSnapshot> {
    if (this.worker) {
      return this.sendWorker({ type: 'step-generations', count }, onProgress);
    }
    if (!this.fallbackTrainer) {
      throw new Error('Trainer not initialized');
    }
    const n = Math.max(1, Math.floor(count));
    for (let i = 0; i < n; i++) {
      const stats = this.fallbackTrainer.stepGeneration(this.fallbackEvaluator);
      onProgress?.(i + 1, n, stats);
    }
    return this.buildFallbackSnapshot();
  }

  async updateConfig(patch: Partial<SimConfig>): Promise<TrainerSnapshot> {
    if (this.worker) {
      return this.sendWorker({ type: 'update-config', patch });
    }
    if (!this.fallbackTrainer) {
      throw new Error('Trainer not initialized');
    }
    this.fallbackTrainer.updateConfig(patch);
    return this.buildFallbackSnapshot();
  }

  async injectBrain(weights: number[]): Promise<TrainerSnapshot> {
    if (this.worker) {
      return this.sendWorker({ type: 'inject-brain', weights });
    }
    if (!this.fallbackTrainer) {
      throw new Error('Trainer not initialized');
    }
    this.fallbackTrainer.injectChampionWeights(weights);
    return this.buildFallbackSnapshot();
  }

  async loadPreset(preset: TrainedPresetPayload): Promise<TrainerSnapshot> {
    if (this.worker) {
      return this.sendWorker({ type: 'load-preset', preset });
    }
    if (!this.fallbackTrainer) {
      throw new Error('Trainer not initialized');
    }
    this.fallbackTrainer.loadPreset(preset);
    return this.buildFallbackSnapshot();
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.fallbackTrainer = null;
  }
}
