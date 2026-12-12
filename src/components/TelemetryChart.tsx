import { useMemo } from 'react';
import { Activity, Flag, RotateCcw } from 'lucide-react';
import type { GenerationStats, Genome } from '../types/sim';

export interface TelemetryChartProps {
  history: GenerationStats[];
  milestones: Array<{ generation: number; genome: Genome }>;
  activeMilestoneGen: number | null;
  onSelectMilestone: (generation: number | null) => void;
}

export function TelemetryChart({
  history,
  milestones,
  activeMilestoneGen,
  onSelectMilestone,
}: TelemetryChartProps) {
  const chart = useMemo(() => {
    const w = 600;
    const h = 156;
    const padL = 38;
    const padR = 38;
    const padT = 14;
    const padB = 22;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    if (history.length === 0) {
      return {
        w,
        h,
        padL,
        padR,
        padT,
        padB,
        bestFitPath: '',
        bestFitArea: '',
        meanFitPath: '',
        distPath: '',
        minFit: 0,
        maxFit: 10,
        maxDist: 5,
        latestPoint: null as { x: number; yFit: number; yDist: number } | null,
      };
    }

    const fitVals = history.flatMap((s) => [s.bestFitness, s.meanFitness]);
    let minFit = Math.min(...fitVals);
    let maxFit = Math.max(...fitVals);
    if (Math.abs(maxFit - minFit) < 1) {
      minFit -= 1;
      maxFit += 1;
    }
    const fitPad = (maxFit - minFit) * 0.1;
    minFit -= fitPad;
    maxFit += fitPad;

    const maxDist = Math.max(2, ...history.map((s) => s.bestDistance)) * 1.12;
    const xAt = (idx: number) =>
      history.length === 1 ? padL + innerW * 0.5 : padL + (innerW * idx) / (history.length - 1);
    const yFitAt = (val: number) => padT + innerH - ((val - minFit) / (maxFit - minFit)) * innerH;
    const yDistAt = (val: number) => padT + innerH - (Math.max(0, val) / maxDist) * innerH;

    const bestPts = history.map((s, idx) => ({ x: xAt(idx), y: yFitAt(s.bestFitness) }));
    const meanPts = history.map((s, idx) => ({ x: xAt(idx), y: yFitAt(s.meanFitness) }));
    const distPts = history.map((s, idx) => ({ x: xAt(idx), y: yDistAt(s.bestDistance) }));

    const toPath = (pts: Array<{ x: number; y: number }>) =>
      pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

    const bestFitPath = toPath(bestPts);
    const baseLineY = padT + innerH;
    const bestFitArea =
      bestPts.length > 1
        ? `${bestFitPath} L${bestPts[bestPts.length - 1].x.toFixed(1)},${baseLineY.toFixed(1)} L${bestPts[0].x.toFixed(1)},${baseLineY.toFixed(1)} Z`
        : '';

    const lastIdx = history.length - 1;
    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      bestFitPath,
      bestFitArea,
      meanFitPath: toPath(meanPts),
      distPath: toPath(distPts),
      minFit,
      maxFit,
      maxDist,
      latestPoint: {
        x: bestPts[lastIdx].x,
        yFit: bestPts[lastIdx].y,
        yDist: distPts[lastIdx].y,
      },
    };
  }, [history]);

  const latest = history.length > 0 ? history[history.length - 1] : null;

  return (
    <section className="evo-glass rounded-2xl p-3 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold tracking-wide uppercase text-slate-100">
              Evolution Telemetry
            </h2>
            <p className="text-[10px] font-mono text-slate-400">
              {history.length} gen{history.length === 1 ? '' : 's'} tracked ·{' '}
              {latest ? `Mean ${latest.meanFitness.toFixed(1)} fit` : 'Waiting for Gen 1'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono">
          <span className="inline-flex items-center gap-1.5 text-cyan-300">
            <span className="h-0.5 w-3 bg-cyan-400 rounded-full" />
            Best Fit {latest ? latest.bestFitness.toFixed(1) : '--'}
          </span>
          <span className="inline-flex items-center gap-1.5 text-indigo-300">
            <span className="h-0.5 w-3 border-t border-dashed border-indigo-400" />
            Mean Fit {latest ? latest.meanFitness.toFixed(1) : '--'}
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="h-0.5 w-3 bg-emerald-400 rounded-full" />
            Dist {latest ? `${latest.bestDistance.toFixed(2)}m` : '--'}
          </span>
        </div>
      </div>

      {/* Responsive Training Curve SVG */}
      <div className="w-full rounded-xl bg-[#060c1a] border border-slate-800/90 overflow-hidden px-1 py-1">
        <svg
          viewBox={`0 0 ${chart.w} ${chart.h}`}
          className="w-full h-[136px] sm:h-[150px] block"
          role="img"
          aria-label="Training fitness and distance progression chart"
        >
          <defs>
            <linearGradient id="evoBestFitGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Horizontal reference gridlines */}
          {[0, 0.33, 0.66, 1].map((t) => {
            const y = chart.padT + (chart.h - chart.padT - chart.padB) * t;
            const fitLabel = chart.maxFit - (chart.maxFit - chart.minFit) * t;
            const distLabel = chart.maxDist * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={chart.padL}
                  y1={y}
                  x2={chart.w - chart.padR}
                  y2={y}
                  stroke="rgba(148,163,184,0.12)"
                  strokeWidth="1"
                />
                <text
                  x={chart.padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fill="rgba(148,163,184,0.65)"
                  fontSize="9"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {fitLabel.toFixed(0)}
                </text>
                <text
                  x={chart.w - chart.padR + 5}
                  y={y + 3}
                  textAnchor="start"
                  fill="rgba(52,211,153,0.65)"
                  fontSize="9"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {distLabel.toFixed(1)}m
                </text>
              </g>
            );
          })}

          {chart.bestFitArea && <path d={chart.bestFitArea} fill="url(#evoBestFitGrad)" />}
          {chart.meanFitPath && (
            <path
              d={chart.meanFitPath}
              fill="none"
              stroke="#818cf8"
              strokeWidth="1.6"
              strokeDasharray="4 3"
              strokeLinecap="round"
            />
          )}
          {chart.distPath && (
            <path
              d={chart.distPath}
              fill="none"
              stroke="#34d399"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {chart.bestFitPath && (
            <path
              d={chart.bestFitPath}
              fill="none"
              stroke="#22d3ee"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {chart.latestPoint && (
            <>
              <circle
                cx={chart.latestPoint.x}
                cy={chart.latestPoint.yFit}
                r="4"
                fill="#22d3ee"
                stroke="#060c1a"
                strokeWidth="1.5"
              />
              <circle
                cx={chart.latestPoint.x}
                cy={chart.latestPoint.yDist}
                r="3.5"
                fill="#34d399"
                stroke="#060c1a"
                strokeWidth="1.5"
              />
            </>
          )}

          {/* X-axis endpoints */}
          <text
            x={chart.padL}
            y={chart.h - 5}
            textAnchor="start"
            fill="rgba(148,163,184,0.6)"
            fontSize="9"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            Gen {history[0]?.generation ?? 1}
          </text>
          <text
            x={chart.w - chart.padR}
            y={chart.h - 5}
            textAnchor="end"
            fill="rgba(148,163,184,0.6)"
            fontSize="9"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            Gen {latest?.generation ?? 1}
          </text>
        </svg>
      </div>

      {/* Clickable Milestone Timeline Pills */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
          <Flag className="h-3 w-3 text-amber-400" />
          Milestones
        </span>

        {milestones.length === 0 ? (
          <span className="text-[11px] text-slate-500">Run training to capture milestones...</span>
        ) : (
          milestones.map((m) => {
            const isSelected = activeMilestoneGen === m.generation;
            return (
              <button
                key={m.generation}
                type="button"
                data-testid={`milestone-pill-${m.generation}`}
                onClick={() => onSelectMilestone(isSelected ? null : m.generation)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-mono font-semibold transition cursor-pointer border ${
                  isSelected
                    ? 'bg-amber-500/25 border-amber-400/70 text-amber-200 shadow-[0_0_12px_rgba(251,191,36,0.22)]'
                    : 'bg-slate-900/80 border-slate-700/70 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200'
                }`}
                title={`Preview Gen ${m.generation} (${m.genome.distance.toFixed(2)}m, fit ${m.genome.fitness.toFixed(1)})`}
              >
                <span>G{m.generation}</span>
                <span className="text-[10px] text-emerald-300/90">
                  {m.genome.distance.toFixed(1)}m
                </span>
              </button>
            );
          })
        )}

        {activeMilestoneGen !== null && (
          <button
            type="button"
            onClick={() => onSelectMilestone(null)}
            className="ml-auto inline-flex items-center gap-1 rounded-full bg-cyan-500/20 border border-cyan-400/40 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30 transition cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            Return to Live
          </button>
        )}
      </div>
    </section>
  );
}
