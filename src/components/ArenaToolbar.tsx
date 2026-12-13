import { Clapperboard, Columns2, Film, Flag, Hand, Pause, Play, RotateCcw, Sparkles, Trophy, Zap } from 'lucide-react';
import type { BurstProgress } from '../hooks/useTrainerSession';

export type ViewportMode = 'live' | 'compare' | 'montage' | 'algo-race';

export interface ArenaToolbarProps {
  isPaused: boolean;
  isTrainingLive: boolean;
  burstProgress: BurstProgress | null;
  storyModeActive: boolean;
  viewportMode: ViewportMode;
  isRecording: boolean;
  presetLabel: string;
  onTogglePause: () => void;
  onToggleTrainLive: () => void;
  onTurboBurst: () => void;
  onLoadPreset: () => void;
  onToggleStory: () => void;
  onPoke: () => void;
  onToggleViewport: (mode: Exclude<ViewportMode, 'live'>) => void;
  onResetTraining: () => void;
}

/** Playback, training and view-mode buttons above the arena. */
export function ArenaToolbar({
  isPaused,
  isTrainingLive,
  burstProgress,
  storyModeActive,
  viewportMode,
  isRecording,
  presetLabel,
  onTogglePause,
  onToggleTrainLive,
  onTurboBurst,
  onLoadPreset,
  onToggleStory,
  onPoke,
  onToggleViewport,
  onResetTraining,
}: ArenaToolbarProps) {
  return (
    <div className="evo-glass rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="btn-play-pause"
          onClick={onTogglePause}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer border ${
            isPaused
              ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
              : 'bg-slate-900/90 border-slate-700 text-slate-100 hover:border-slate-500'
          }`}
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          <span>{isPaused ? 'Resume' : 'Pause'}</span>
        </button>

        <button
          type="button"
          aria-pressed={isTrainingLive}
          disabled={viewportMode !== 'live'}
          title={viewportMode !== 'live' ? 'Return to the live arena to train live' : undefined}
          onClick={onToggleTrainLive}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed border ${
            isTrainingLive
              ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200 shadow-[0_0_16px_rgba(52,211,153,0.22)]'
              : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:border-emerald-400/50'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
          <span>{isTrainingLive ? 'Stop Live Train' : 'Train Live'}</span>
        </button>

        <button
          type="button"
          data-testid="btn-turbo-burst"
          disabled={burstProgress !== null}
          onClick={onTurboBurst}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500/25 to-sky-500/25 hover:from-cyan-500/35 hover:to-sky-500/35 disabled:opacity-60 border border-cyan-400/55 px-3 py-1.5 text-xs font-bold text-cyan-100 transition cursor-pointer shadow-[0_0_16px_rgba(34,211,238,0.16)]"
        >
          <Zap className="h-3.5 w-3.5 text-cyan-300" />
          <span>
            {burstProgress
              ? `Evolving ${burstProgress.completed}/${burstProgress.total}`
              : '+10 Gens Turbo'}
          </span>
        </button>

        <button
          type="button"
          data-testid="btn-load-preset"
          onClick={onLoadPreset}
          title={`Load pre-evolved ${presetLabel} champion & milestones`}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500/20 via-teal-500/20 to-amber-500/25 hover:from-emerald-500/30 hover:to-amber-500/35 border border-amber-400/50 px-3 py-1.5 text-xs font-bold text-amber-100 transition cursor-pointer shadow-[0_0_16px_rgba(251,191,36,0.16)]"
        >
          <Trophy className="h-3.5 w-3.5 text-amber-300" />
          <span>Trained Champion</span>
        </button>

        <button
          type="button"
          data-testid="btn-evolution-story"
          aria-pressed={storyModeActive}
          onClick={onToggleStory}
          title="Replay four stored genomes of one training run: untrained, two milestones, champion"
          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition cursor-pointer border ${
            storyModeActive
              ? 'bg-gradient-to-r from-cyan-500/35 to-emerald-500/35 border-cyan-300/75 text-white shadow-[0_0_18px_rgba(34,211,238,0.28)]'
              : 'bg-slate-900/90 border-indigo-400/45 text-indigo-200 hover:border-cyan-400/60 hover:text-white'
          }`}
        >
          <Film className="h-3.5 w-3.5 text-cyan-300" />
          <span>{storyModeActive ? 'Stop Story' : 'Evolution Story'}</span>
        </button>

        <button
          type="button"
          data-testid="btn-poke"
          onClick={onPoke}
          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/45 px-3 py-1.5 text-xs font-bold text-rose-200 transition cursor-pointer"
        >
          <Hand className="h-3.5 w-3.5 text-rose-300" />
          <span>Poke Bot</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="mode-algo-race"
          aria-pressed={viewportMode === 'algo-race'}
          disabled={isRecording}
          title={isRecording ? 'Stop recording before switching view' : 'Race OpenAI ES vs Elitist GA vs Hybrid ES+GA live'}
          onClick={() => onToggleViewport('algo-race')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
            viewportMode === 'algo-race'
              ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200 shadow-[0_0_14px_rgba(52,211,153,0.2)]'
              : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
          }`}
        >
          <Flag className="h-3.5 w-3.5 text-emerald-300" />
          <span>Algo Race</span>
        </button>

        <button
          type="button"
          data-testid="btn-compare-mode"
          aria-pressed={viewportMode === 'compare'}
          disabled={isRecording}
          title={isRecording ? 'Stop recording before switching view' : undefined}
          onClick={() => onToggleViewport('compare')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
            viewportMode === 'compare'
              ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200'
              : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
          }`}
        >
          <Columns2 className="h-3.5 w-3.5" />
          <span>Compare</span>
        </button>

        <button
          type="button"
          data-testid="btn-montage-mode"
          aria-pressed={viewportMode === 'montage'}
          disabled={isRecording}
          title={isRecording ? 'Stop recording before switching view' : undefined}
          onClick={() => onToggleViewport('montage')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border ${
            viewportMode === 'montage'
              ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
              : 'bg-slate-900/85 border-slate-700/80 text-slate-300 hover:text-white'
          }`}
        >
          <Clapperboard className="h-3.5 w-3.5" />
          <span>Montage</span>
        </button>

        <button
          type="button"
          data-testid="btn-reset-training"
          onClick={onResetTraining}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/85 hover:bg-slate-800 border border-slate-700/80 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:text-white transition cursor-pointer"
          title="Reset training to a fresh Gen 1 population"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Reset</span>
        </button>
      </div>
    </div>
  );
}
