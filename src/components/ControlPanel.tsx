import { useRef } from 'react';
import { Download, Sliders, Upload } from 'lucide-react';
import {
  GRAVITY_PRESETS,
  type AlgorithmId,
  type RewardWeights,
  type SimConfig,
  type TerrainId,
} from '../types/sim';

export interface ControlPanelProps {
  config: SimConfig;
  playbackSpeed: number;
  onUpdateConfig: (patch: Partial<SimConfig>) => void;
  onUpdateRewardWeights: (patch: Partial<RewardWeights>) => void;
  onChangeSpeed: (speed: number) => void;
  onExportBrain: () => void;
  onImportBrainFile: (file: File) => void;
  /** True while a turbo burst is running; brain import is blocked until it finishes. */
  isBusy?: boolean;
}

export function ControlPanel({
  config,
  playbackSpeed,
  onUpdateConfig,
  onUpdateRewardWeights,
  onChangeSpeed,
  onExportBrain,
  onImportBrainFile,
  isBusy = false,
}: ControlPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeGravityPreset =
    GRAVITY_PRESETS.find((p) => Math.abs(p.g - config.gravity) < 0.05)?.id ?? 'earth';

  return (
    <section className="evo-glass rounded-2xl p-3 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 border border-indigo-400/30 text-indigo-300">
            <Sliders className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold tracking-wide uppercase text-slate-100">
              Lab Controls & Shaping
            </h2>
            <p className="text-[10px] font-mono text-slate-400">
              Live physics, optimizer & reward weights
            </p>
          </div>
        </div>
      </div>

      {/* Environment & Optimizer Selectors */}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Terrain
          </span>
          <select
            data-testid="terrain-select"
            value={config.terrain}
            onChange={(e) => onUpdateConfig({ terrain: e.target.value as TerrainId })}
            className="rounded-lg bg-slate-950/90 border border-slate-700/80 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:outline-none focus:border-cyan-400"
          >
            <option value="flat">Flat Lab</option>
            <option value="hills">Rolling Hills</option>
            <option value="hurdles">Low Hurdles</option>
            <option value="stairs">Stair Steps</option>
            <option value="ramps">Ski Ramps</option>
            <option value="gaps">Platform Gaps</option>
            <option value="curriculum">Adaptive Curriculum</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Algorithm
          </span>
          <select
            data-testid="algorithm-select"
            value={config.algorithm}
            onChange={(e) => onUpdateConfig({ algorithm: e.target.value as AlgorithmId })}
            className="rounded-lg bg-slate-950/90 border border-slate-700/80 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:outline-none focus:border-cyan-400"
          >
            <option value="es">OpenAI ES</option>
            <option value="ga-elitist">Elitist GA</option>
            <option value="hybrid-adaptive">Hybrid Adaptive</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Gravity
          </span>
          <select
            data-testid="gravity-select"
            value={activeGravityPreset}
            onChange={(e) => {
              const preset = GRAVITY_PRESETS.find((p) => p.id === e.target.value);
              if (preset) onUpdateConfig({ gravity: preset.g });
            }}
            className="rounded-lg bg-slate-950/90 border border-slate-700/80 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:outline-none focus:border-cyan-400"
          >
            {GRAVITY_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Playback Speed
          </span>
          <select
            data-testid="speed-select"
            value={String(playbackSpeed)}
            onChange={(e) => onChangeSpeed(Number(e.target.value))}
            className="rounded-lg bg-slate-950/90 border border-slate-700/80 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:outline-none focus:border-cyan-400"
          >
            <option value="0.25">0.25× Ultra Slow-Mo</option>
            <option value="0.5">0.5× Slow-Mo</option>
            <option value="1">1× Real-Time</option>
            <option value="2">2× Fast</option>
            <option value="4">4× Hyper</option>
          </select>
        </label>
      </div>

      {/* Quick Planetary Gravity Preset Pills */}
      <div className="flex items-center justify-between gap-1.5" role="group" aria-label="Quick gravity presets">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 shrink-0">
          Gravity
        </span>
        <div className="grid grid-cols-4 gap-1 flex-1">
          {[
            { id: 'earth', name: 'Earth', g: 9.81 },
            { id: 'moon', name: 'Moon', g: 1.62 },
            { id: 'mars', name: 'Mars', g: 3.71 },
            { id: 'heavy', name: 'Heavy', g: 16.0 },
          ].map((preset) => {
            const active = activeGravityPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`gravity-pill-${preset.id}`}
                aria-pressed={active}
                onClick={() => onUpdateConfig({ gravity: preset.g })}
                className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold transition cursor-pointer border ${
                  active
                    ? 'bg-cyan-500/25 border-cyan-400/55 text-cyan-200 shadow-[0_0_10px_rgba(34,211,238,0.16)]'
                    : 'bg-slate-950/80 border-slate-800 text-slate-400 hover:text-slate-100 hover:border-slate-600'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* Neuroevolution Hyperparameters */}
      <div className="rounded-xl bg-slate-950/55 border border-slate-800/80 p-2.5 flex flex-col gap-2">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
          Evolution Hyperparameters
        </div>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-300">Population Swarm</span>
            <span className="font-mono text-cyan-300 evo-tabular">{config.populationSize}</span>
          </div>
          <input
            type="range"
            min={10}
            max={60}
            step={2}
            value={config.populationSize}
            onChange={(e) => onUpdateConfig({ populationSize: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-300">Mutation Scale (σ)</span>
            <span className="font-mono text-cyan-300 evo-tabular">
              {config.mutationScale.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0.05}
            max={0.75}
            step={0.05}
            value={config.mutationScale}
            onChange={(e) => onUpdateConfig({ mutationScale: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>
      </div>

      {/* Live Multi-Objective Reward Weights */}
      <div className="rounded-xl bg-slate-950/55 border border-slate-800/80 p-2.5 flex flex-col gap-2">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
          Reward Shaping
        </div>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-300">Forward Distance</span>
            <span className="font-mono text-emerald-300 evo-tabular">
              {config.rewardWeights.distance.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={3}
            step={0.1}
            value={config.rewardWeights.distance}
            onChange={(e) => onUpdateRewardWeights({ distance: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-300">Upright Posture</span>
            <span className="font-mono text-emerald-300 evo-tabular">
              {config.rewardWeights.upright.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={config.rewardWeights.upright}
            onChange={(e) => onUpdateRewardWeights({ upright: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>

        <label className="flex flex-col gap-1">
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-300">Energy Cost Penalty</span>
            <span className="font-mono text-rose-300 evo-tabular">
              {config.rewardWeights.energyPenalty.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={0.4}
            step={0.01}
            value={config.rewardWeights.energyPenalty}
            onChange={(e) => onUpdateRewardWeights({ energyPenalty: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>

        <label
          className={`flex flex-col gap-1 ${
            config.task === 'carrier' ? 'opacity-100' : 'opacity-65'
          }`}
        >
          <div className="flex justify-between text-[11px]">
            <span className="text-amber-200">
              Cargo Stability {config.task === 'carrier' ? '★' : ''}
            </span>
            <span className="font-mono text-amber-300 evo-tabular">
              {config.rewardWeights.cargoStability.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={3}
            step={0.1}
            value={config.rewardWeights.cargoStability}
            onChange={(e) => onUpdateRewardWeights({ cargoStability: Number(e.target.value) })}
            className="evo-slider"
          />
        </label>
      </div>

      {/* Brain JSON Export / Import */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          data-testid="btn-export-brain"
          onClick={onExportBrain}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/90 px-3 py-2 text-xs font-semibold text-cyan-200 transition cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Export Brain
        </button>

        <button
          type="button"
          data-testid="btn-import-brain"
          disabled={isBusy}
          title={isBusy ? 'Wait for the turbo burst to finish' : undefined}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/90 px-3 py-2 text-xs font-semibold text-emerald-200 transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <Upload className="h-3.5 w-3.5" />
          Import Brain
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onImportBrainFile(file);
              e.target.value = '';
            }
          }}
        />
      </div>
    </section>
  );
}
