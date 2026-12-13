import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoboticsSfx, type RoboticsSfx } from '../audio/sfx';
import { computeSnapshotBestDistance } from '../app/storyStages';
import { TRAINED_PRESETS, importBrainJson } from '../ml';
import { TrainerClient, type TrainerSnapshot } from '../simulation';
import { DEFAULT_SIM_CONFIG, TASK_METADATA, type RewardWeights, type SimConfig } from '../types/sim';

/**
 * Owns the connection to the training Web Worker: the current config, the latest trainer snapshot,
 * and every action that changes the run (boot, live training, turbo bursts, presets, imports).
 *
 * `onTakeover` lets the UI leave milestone / story views when an action replaces what is shown:
 * `'replace'` swaps the whole run (also return to the live arena), `'burst'` only advances it.
 */
export interface TrainerSessionOptions {
  notify: (message: string) => void;
  onTakeover: (kind: 'replace' | 'burst') => void;
  /** Called after a baked preset has been loaded, so the arena rebuilds even if nothing else changed. */
  onPresetLoaded: () => void;
}

export interface BurstProgress {
  completed: number;
  total: number;
}

const TURBO_GENERATIONS = 10;
const NEW_RECORD_MARGIN_M = 0.4;

const cloneConfig = (config: SimConfig): SimConfig => ({
  ...config,
  rewardWeights: { ...config.rewardWeights },
  hiddenLayers: [...config.hiddenLayers] as [number, number],
});

export function useTrainerSession({ notify, onTakeover, onPresetLoaded }: TrainerSessionOptions) {
  const [config, setConfig] = useState<SimConfig>(() => cloneConfig(DEFAULT_SIM_CONFIG));
  const [snapshot, setSnapshot] = useState<TrainerSnapshot | null>(null);
  const [isTrainingLive, setIsTrainingLive] = useState(false);
  const [burstProgress, setBurstProgress] = useState<BurstProgress | null>(null);

  const clientRef = useRef<TrainerClient | null>(null);
  const sfxRef = useRef<RoboticsSfx | null>(null);
  const lastRecordDistanceRef = useRef(0);
  /** Incremented whenever the run is replaced; stale async results compare against it and are dropped. */
  const sessionSeqRef = useRef(0);
  const busyStepRef = useRef(false);

  // Boot: load the baked biped champion so the first frame already shows a trained walker.
  // An Effect Event, because it must read the initial config without re-running the boot.
  const bootTrainer = useEffectEvent(async (client: TrainerClient, isCancelled: () => boolean) => {
    const seq = ++sessionSeqRef.current;
    try {
      await client.init(config);
      const booted = await client.loadPreset(TRAINED_PRESETS.biped);
      if (!isCancelled() && sessionSeqRef.current === seq) {
        setSnapshot(booted);
        setConfig(booted.config);
        lastRecordDistanceRef.current = computeSnapshotBestDistance(booted);
      }
    } catch (err) {
      if (!isCancelled()) notify(err instanceof Error ? err.message : 'Failed to initialize trainer');
    }
  });

  useEffect(() => {
    let cancelled = false;
    const client = new TrainerClient();
    const sfx = createRoboticsSfx();
    clientRef.current = client;
    sfxRef.current = sfx;
    void bootTrainer(client, () => cancelled);
    return () => {
      cancelled = true;
      client.dispose();
      sfx.dispose();
      if (clientRef.current === client) clientRef.current = null;
      if (sfxRef.current === sfx) sfxRef.current = null;
    };
  }, []);

  // "Train Live": evolve one generation at a time in the background while the arena keeps playing.
  useEffect(() => {
    if (!isTrainingLive || burstProgress !== null) return;
    let cancelled = false;
    let timerId: number | null = null;

    const runStep = async () => {
      if (cancelled || busyStepRef.current) return;
      const client = clientRef.current;
      if (!client) return;

      const seq = sessionSeqRef.current;
      busyStepRef.current = true;
      try {
        const nextSnapshot = await client.stepGenerations(1);
        if (!cancelled && sessionSeqRef.current === seq) {
          setSnapshot(nextSnapshot);
          const nextBest = computeSnapshotBestDistance(nextSnapshot);
          if (nextBest >= lastRecordDistanceRef.current + NEW_RECORD_MARGIN_M) {
            lastRecordDistanceRef.current = nextBest;
            sfxRef.current?.playNewRecord();
          }
        }
      } catch (err) {
        if (!cancelled) {
          setIsTrainingLive(false);
          notify(err instanceof Error ? err.message : 'Live training paused due to error');
        }
      } finally {
        busyStepRef.current = false;
      }

      if (!cancelled) {
        timerId = window.setTimeout(() => {
          void runStep();
        }, 45);
      }
    };

    timerId = window.setTimeout(() => {
      void runStep();
    }, 30);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [isTrainingLive, burstProgress, notify]);

  /** Starts a fresh run with `nextConfig` and evolves its first generation. */
  const reinitializeWithConfig = useCallback(
    async (nextConfig: SimConfig, message?: string) => {
      const client = clientRef.current;
      if (!client) return;

      setIsTrainingLive(false);
      setBurstProgress(null);
      onTakeover('replace');
      setConfig(nextConfig);

      const seq = ++sessionSeqRef.current;
      busyStepRef.current = true;
      try {
        await client.init(nextConfig);
        const gen1 = await client.stepGenerations(1);
        if (sessionSeqRef.current === seq) {
          setSnapshot(gen1);
          setConfig(gen1.config);
          lastRecordDistanceRef.current = computeSnapshotBestDistance(gen1);
          if (message) notify(message);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to switch simulation config');
      } finally {
        busyStepRef.current = false;
      }
    },
    [notify, onTakeover],
  );

  const selectTask = (task: SimConfig['task']) => {
    if (task === config.task) return;
    void reinitializeWithConfig({ ...cloneConfig(config), task }, `Switched to ${TASK_METADATA[task].name}`);
  };

  const resetTraining = () => {
    void reinitializeWithConfig(
      { ...cloneConfig(config), seed: Math.floor(Date.now() % 1_000_000_000) },
      'Training reset — Fresh Gen 1 population',
    );
  };

  /** Applies a live config change (terrain, gravity, hyperparameters, reward weights) to the run. */
  const updateConfig = async (patch: Partial<SimConfig>) => {
    const nextConfig: SimConfig = {
      ...config,
      ...patch,
      rewardWeights: patch.rewardWeights ? { ...config.rewardWeights, ...patch.rewardWeights } : { ...config.rewardWeights },
      hiddenLayers: patch.hiddenLayers
        ? ([...patch.hiddenLayers] as [number, number])
        : ([...config.hiddenLayers] as [number, number]),
    };
    setConfig(nextConfig);

    const client = clientRef.current;
    if (!client) return;
    const seq = sessionSeqRef.current;
    try {
      const updated = await client.updateConfig(patch);
      if (sessionSeqRef.current === seq) setSnapshot(updated);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update configuration');
    }
  };

  const updateRewardWeights = (patch: Partial<RewardWeights>) => {
    void updateConfig({ rewardWeights: { ...config.rewardWeights, ...patch } });
  };

  /** Evolves {@link TURBO_GENERATIONS} generations back to back, reporting progress per generation. */
  const turboBurst = async () => {
    const client = clientRef.current;
    if (!client || burstProgress !== null) return;

    setIsTrainingLive(false);
    onTakeover('burst');
    const total = TURBO_GENERATIONS;
    const seq = sessionSeqRef.current;
    setBurstProgress({ completed: 0, total });
    busyStepRef.current = true;

    try {
      let last: TrainerSnapshot | null = null;
      for (let i = 0; i < total; i++) {
        if (sessionSeqRef.current !== seq) return;
        const stepSnap = await client.stepGenerations(1);
        if (sessionSeqRef.current !== seq) return;
        last = stepSnap;
        setSnapshot(stepSnap);
        setBurstProgress({ completed: i + 1, total });
      }
      if (last) {
        lastRecordDistanceRef.current = computeSnapshotBestDistance(last);
        sfxRef.current?.playTurboComplete();
        notify(
          `Turbo Burst complete · Gen ${last.generation} (${(last.latestStats?.bestDistance ?? last.champion.distance).toFixed(2)}m)`,
        );
      }
    } catch (err) {
      if (sessionSeqRef.current === seq) notify(err instanceof Error ? err.message : 'Turbo burst failed');
    } finally {
      if (sessionSeqRef.current === seq) {
        busyStepRef.current = false;
        setBurstProgress(null);
      }
    }
  };

  /** Replaces the run with the baked, pre-evolved run for the current robot. */
  const loadPreset = async () => {
    const client = clientRef.current;
    if (!client) return;
    const preset = TRAINED_PRESETS[config.task];

    setIsTrainingLive(false);
    setBurstProgress(null);
    onTakeover('replace');

    const nextConfig: SimConfig = {
      ...config,
      algorithm: 'es',
      terrain: 'flat',
      hiddenLayers: [...DEFAULT_SIM_CONFIG.hiddenLayers] as [number, number],
      gravity: DEFAULT_SIM_CONFIG.gravity,
      episodeSeconds: DEFAULT_SIM_CONFIG.episodeSeconds,
      rewardWeights: { ...DEFAULT_SIM_CONFIG.rewardWeights },
    };
    setConfig(nextConfig);

    const seq = ++sessionSeqRef.current;
    busyStepRef.current = true;
    try {
      await client.init(nextConfig);
      const loaded = await client.loadPreset(preset);
      if (sessionSeqRef.current === seq) {
        setConfig(loaded.config);
        onPresetLoaded();
        setSnapshot(loaded);
        lastRecordDistanceRef.current = computeSnapshotBestDistance(loaded);
        sfxRef.current?.playPresetLoaded();
        notify(
          `Loaded ${preset.label} (Gen ${preset.champion.generation}, ${preset.champion.distance.toFixed(2)}m) — try Evolution Story or Algo Race!`,
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load trained champion preset');
    } finally {
      busyStepRef.current = false;
    }
  };

  /** Loads a brain exported earlier (JSON) as the new search centre and champion. */
  const importBrainFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = importBrainJson(text);
      if (!imported) {
        notify('Invalid EvoBot brain JSON file.');
        return;
      }

      const client = clientRef.current;
      if (!client) return;

      setIsTrainingLive(false);
      setBurstProgress(null);
      onTakeover('replace');

      const seq = ++sessionSeqRef.current;
      const nextConfig: SimConfig = {
        ...config,
        ...(imported.recommendedConfig ?? {}),
        task: imported.task,
        hiddenLayers: imported.hiddenLayers,
      };
      setConfig(nextConfig);

      await client.init(nextConfig);
      const injected = await client.injectBrain(imported.genome.weights);
      if (sessionSeqRef.current === seq) {
        setSnapshot(injected);
        lastRecordDistanceRef.current = computeSnapshotBestDistance(injected);
        notify(`Loaded ${TASK_METADATA[imported.task].name} brain (Gen ${imported.genome.generation})`);
      }
    } catch {
      notify('Could not read the selected brain file.');
    }
  };

  return {
    config,
    snapshot,
    isTrainingLive,
    setIsTrainingLive,
    burstProgress,
    sfxRef,
    selectTask,
    resetTraining,
    updateConfig,
    updateRewardWeights,
    turboBurst,
    loadPreset,
    importBrainFile,
  };
}
