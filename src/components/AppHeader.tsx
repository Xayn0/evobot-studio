import { Activity, ArrowUpRight, Bot, Box, ExternalLink, Footprints, Volume2, VolumeX } from 'lucide-react';
import { TASK_METADATA, type RobotTaskId } from '../types/sim';

const TASK_TABS: Array<{ id: RobotTaskId; shortName: string; testId: string }> = [
  { id: 'biped', shortName: 'Biped', testId: 'task-tab-biped' },
  { id: 'quadruped', shortName: 'Quadruped', testId: 'task-tab-quadruped' },
  { id: 'carrier', shortName: 'Cargo Carrier', testId: 'task-tab-carrier' },
  { id: 'hopper', shortName: 'Hopper', testId: 'task-tab-hopper' },
];

export interface AppHeaderProps {
  task: RobotTaskId;
  generation: number;
  bestDistance: number;
  bestFitness: number;
  soundEnabled: boolean;
  onSelectTask: (task: RobotTaskId) => void;
  onToggleSound: () => void;
}

/** Title, robot tabs, run statistics and the sound toggle. */
export function AppHeader({
  task,
  generation,
  bestDistance,
  bestFitness,
  soundEnabled,
  onSelectTask,
  onToggleSound,
}: AppHeaderProps) {
  const taskMeta = TASK_METADATA[task];
  return (
    <header className="relative lg:sticky lg:top-0 z-30 border-b border-slate-800/80 bg-[#050812]/88 backdrop-blur-xl">
      <div className="mx-auto max-w-[1600px] px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        {/* Brand */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/25 via-sky-500/15 to-emerald-500/25 border border-cyan-400/35 shadow-[0_0_20px_rgba(34,211,238,0.18)]">
            <Bot className="h-5 w-5 text-cyan-300" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight bg-gradient-to-r from-cyan-300 via-sky-200 to-emerald-300 bg-clip-text text-transparent truncate">
                EvoBot Studio
              </h1>
              <span className="hidden sm:inline-flex items-center rounded-full bg-cyan-500/10 border border-cyan-400/25 px-2 py-0.5 text-[10px] font-mono text-cyan-300">
                own 2D physics engine + neuroevolution
              </span>
            </div>
            <p className="text-[11px] text-slate-400 truncate max-w-[230px] sm:max-w-xs">
              {taskMeta.tagline}
            </p>
          </div>
        </div>

        {/* Robot Task Switcher Tabs */}
        <nav
          aria-label="Robot tasks"
          className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-900/90 border border-slate-800 p-1 max-w-full"
        >
          {TASK_TABS.map((tab) => {
            const active = task === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={tab.testId}
                aria-pressed={active}
                onClick={() => onSelectTask(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'bg-gradient-to-r from-cyan-500/25 to-emerald-500/20 text-cyan-200 border border-cyan-400/45 shadow-[0_0_16px_rgba(34,211,238,0.18)]'
                    : 'text-slate-400 hover:text-slate-100 border border-transparent'
                }`}
              >
                {tab.id === 'biped' && <Footprints className="h-3.5 w-3.5" />}
                {tab.id === 'quadruped' && <Activity className="h-3.5 w-3.5" />}
                {tab.id === 'carrier' && <Box className="h-3.5 w-3.5 text-amber-300" />}
                {tab.id === 'hopper' && <ArrowUpRight className="h-3.5 w-3.5 text-emerald-300" />}
                <span>{tab.shortName}</span>
              </button>
            );
          })}
        </nav>

        {/* Run statistics, sound toggle, source link */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-xl bg-slate-900/85 border border-slate-800 px-2.5 py-1.5 text-xs font-mono evo-tabular">
            <span className="text-[10px] uppercase text-slate-400">Gen</span>
            <span data-testid="gen-counter" className="font-bold text-cyan-300">
              {generation}
            </span>
            <span className="text-slate-700">|</span>
            <span className="text-[10px] uppercase text-slate-400">Best</span>
            <span data-testid="best-distance-stat" className="font-bold text-emerald-300">
              {bestDistance.toFixed(2)}m
            </span>
            <span className="text-slate-700">|</span>
            <span className="text-[10px] uppercase text-slate-400">Fit</span>
            <span data-testid="best-fitness-stat" className="font-bold text-sky-300">
              {bestFitness.toFixed(1)}
            </span>
          </div>

          <button
            type="button"
            data-testid="btn-sound-toggle"
            aria-pressed={soundEnabled}
            aria-label={soundEnabled ? 'Mute robotics sound effects' : 'Enable robotics sound effects'}
            title={soundEnabled ? 'Robotics SFX: On' : 'Robotics SFX: Muted'}
            onClick={onToggleSound}
            className={`inline-flex items-center justify-center rounded-xl border p-1.5 transition cursor-pointer ${
              soundEnabled
                ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.18)]'
                : 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:text-slate-100 hover:border-slate-500'
            }`}
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          <a
            href="https://github.com/Xayn0/evobot-studio"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-400/50 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition"
          >
            <span>Source</span>
            <ExternalLink className="h-3 w-3 text-cyan-300" />
          </a>
        </div>
      </div>
    </header>
  );
}
