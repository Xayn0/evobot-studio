import type { GenerationStats, SimConfig } from '../types/sim';
import { EvolutionTrainer } from '../ml';
import { createPhysicsEvaluator } from './runner';
import type { TrainedPresetPayload, TrainerSnapshot, WorkerRequest, WorkerResponse } from './worker';

export type ProgressCallback = (completed: number, total: number, stats: GenerationStats) => void;

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WorkerPayload = DistributeOmit<WorkerRequest, 'id'>;

/** A worker request that gets no response for this long is assumed hung. */
const REQUEST_TIMEOUT_MS = 60_000;

interface PendingRequest {
  resolve: (snapshot: TrainerSnapshot) => void;
  reject: (err: Error) => void;
  onProgress?: ProgressCallback;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Promise-based client around the neuroevolution WebWorker with a seamless
 * in-process synchronous fallback when running inside test environments without Workers.
 * A crashed or hung worker is terminated and respawned by the next `init()`.
 */
export class TrainerClient {
  private worker: Worker | null = null;
  private disposed = false;
  private fallbackTrainer: EvolutionTrainer | null = null;
  private fallbackEvaluator = createPhysicsEvaluator();
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  constructor() {
    this.ensureWorker();
  }

  /** Spawns the worker when Workers are supported and none is alive; returns it (or null). */
  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.disposed || typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (this.worker !== worker) return;
        const msg = event.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        if (msg.type === 'progress') {
          this.armTimeout(msg.id, entry);
          entry.onProgress?.(msg.completed, msg.total, msg.stats);
          return;
        }
        this.settle(msg.id);
        if (msg.type === 'error') {
          entry.reject(new Error(msg.error));
        } else {
          entry.resolve(msg.state);
        }
      };
      worker.onerror = (err) => {
        if (this.worker !== worker) return;
        this.killWorker(new Error(err.message || 'Simulation worker crashed'));
      };
      this.worker = worker;
    } catch {
      this.worker = null;
    }
    return this.worker;
  }

  /** Terminates the current worker and rejects every in-flight request with `reason`. */
  private killWorker(reason: Error): void {
    const worker = this.worker;
    this.worker = null;
    try {
      worker?.terminate();
    } catch {
      // Already dead
    }
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.reject(reason);
    }
  }

  private settle(id: number): void {
    const entry = this.pending.get(id);
    if (entry?.timer != null) clearTimeout(entry.timer);
    this.pending.delete(id);
  }

  private armTimeout(id: number, entry: PendingRequest): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (!this.pending.has(id)) return;
      this.killWorker(new Error('Simulation worker timed out; restarting it'));
    }, REQUEST_TIMEOUT_MS);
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
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('Simulation worker is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: PendingRequest = { resolve, reject, onProgress, timer: null };
      this.pending.set(id, entry);
      this.armTimeout(id, entry);
      try {
        worker.postMessage({ ...req, id } as WorkerRequest);
      } catch (err) {
        this.settle(id);
        reject(err instanceof Error ? err : new Error('Could not message the simulation worker'));
      }
    });
  }

  async init(config: SimConfig): Promise<TrainerSnapshot> {
    if (this.ensureWorker()) {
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
    this.disposed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.pending.clear();
    this.fallbackTrainer = null;
  }
}
