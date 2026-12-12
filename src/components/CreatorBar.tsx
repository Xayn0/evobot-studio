import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  CircleDot,
  ImageDown,
  Square,
  Video,
} from 'lucide-react';
import type { CreatorAspect, CreatorStudioConfig, RobotTaskId } from '../types/sim';

export interface CreatorBarProps {
  creatorConfig: CreatorStudioConfig;
  onChange: (patch: Partial<CreatorStudioConfig>) => void;
  getCanvas: () => HTMLCanvasElement | null;
  task: RobotTaskId;
  generation: number;
  isRecording: boolean;
  onRecordingChange: (recording: boolean) => void;
  onNotify: (message: string) => void;
  /** False while Compare/Montage replaces the live arena canvas; an active recording is stopped. */
  isLiveViewport?: boolean;
}

const ASPECT_OPTIONS: Array<{
  id: CreatorAspect;
  label: string;
  short: string;
  testId: string;
}> = [
  { id: 'studio', label: 'Studio', short: 'Studio', testId: 'aspect-btn-studio' },
  { id: 'reels-9-16', label: '9:16 Reels', short: '9:16', testId: 'aspect-btn-reels-9-16' },
  { id: 'youtube-16-9', label: '16:9 YT', short: '16:9', testId: 'aspect-btn-youtube-16-9' },
  { id: 'square-1-1', label: '1:1 Square', short: '1:1', testId: 'aspect-btn-square-1-1' },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? '';
}

export function CreatorBar({
  creatorConfig,
  onChange,
  getCanvas,
  task,
  generation,
  isRecording,
  onRecordingChange,
  onNotify,
  isLiveViewport = true,
}: CreatorBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    if (!isRecording) {
      setRecordSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, []);

  // The recorded canvas is unmounted outside the live viewport, so finish the clip instead of
  // silently capturing a frozen frame.
  useEffect(() => {
    if (isLiveViewport || !isRecording) return;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        onRecordingChange(false);
      }
    } else {
      onRecordingChange(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLiveViewport, isRecording]);

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        onRecordingChange(false);
      }
    } else {
      onRecordingChange(false);
    }
  };

  const handleToggleRecord = () => {
    if (isRecording) {
      stopRecording();
      return;
    }

    const canvas = getCanvas();
    if (!canvas) {
      onNotify('Switch back to the Live Arena to record video.');
      return;
    }

    const captureStream = (canvas as HTMLCanvasElement & {
      captureStream?: (fps?: number) => MediaStream;
    }).captureStream;

    if (typeof captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      onNotify('Video recording requires a browser with Canvas captureStream & MediaRecorder support.');
      return;
    }

    try {
      const stream = captureStream.call(canvas, 60);
      const mimeType = pickSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        onRecordingChange(false);
        const blob = new Blob(chunksRef.current, { type: mimeType || 'video/webm' });
        chunksRef.current = [];
        stream.getTracks().forEach((track) => track.stop());

        if (blob.size > 0) {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `evobot-${task}-gen${generation}-${creatorConfig.aspect}.webm`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(url), 4000);
          onNotify(`Saved 60fps video (${(blob.size / (1024 * 1024)).toFixed(2)} MB .webm)`);
        }
      };

      recorder.onerror = () => {
        onRecordingChange(false);
        onNotify('Video recording stopped due to a browser encoder error.');
      };

      recorderRef.current = recorder;
      recorder.start(250);
      onRecordingChange(true);
      onNotify('Recording 60fps WebM video with HUD overlay...');
    } catch {
      onRecordingChange(false);
      onNotify('Could not start MediaRecorder in this browser environment.');
    }
  };

  const handleExportPng = () => {
    const canvas = getCanvas();
    if (!canvas) {
      onNotify('Switch back to the Live Arena to export a PNG thumbnail.');
      return;
    }

    const filename = `evobot-${task}-gen${generation}-${creatorConfig.aspect}.png`;

    const downloadHref = (href: string, revokeAfter: boolean) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (revokeAfter) {
        window.setTimeout(() => URL.revokeObjectURL(href), 4000);
      }
      onNotify(`Saved PNG thumbnail (${filename})`);
    };

    const fallbackToDataUrl = () => {
      try {
        if (typeof canvas.toDataURL === 'function') {
          const dataUrl = canvas.toDataURL('image/png');
          if (dataUrl) {
            downloadHref(dataUrl, false);
            return;
          }
        }
        onNotify('PNG thumbnail export is unavailable in this browser environment.');
      } catch {
        onNotify('PNG thumbnail export is unavailable in this browser environment.');
      }
    };

    if (typeof canvas.toBlob === 'function') {
      try {
        canvas.toBlob((blob) => {
          if (blob && typeof URL.createObjectURL === 'function') {
            const url = URL.createObjectURL(blob);
            downloadHref(url, true);
          } else {
            fallbackToDataUrl();
          }
        }, 'image/png');
      } catch {
        fallbackToDataUrl();
      }
    } else {
      fallbackToDataUrl();
    }
  };

  const toggleFlags: Array<{
    key: 'showBrain' | 'showForces' | 'showTrajectory' | 'showHud';
    label: string;
  }> = [
    { key: 'showBrain', label: 'Brain Inset' },
    { key: 'showForces', label: 'Forces' },
    { key: 'showTrajectory', label: 'Trail' },
    { key: 'showHud', label: 'HUD Burn-In' },
  ];

  const activeGhostCount: 0 | 3 | 8 = !creatorConfig.showGhosts
    ? 0
    : (creatorConfig.ghostCount ?? 3);

  const handleSelectGhostCount = (count: 0 | 3 | 8) => {
    onChange({
      showGhosts: count > 0,
      ghostCount: count,
    });
  };

  return (
    <div className="evo-glass-subtle rounded-xl p-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Creator Studio Drawer Toggle */}
        <button
          type="button"
          data-testid="btn-creator-studio"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition cursor-pointer ${
            expanded || creatorConfig.aspect !== 'studio'
              ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
              : 'bg-slate-900/80 border-slate-700/80 text-slate-200 hover:border-slate-500'
          }`}
        >
          <Camera className="h-3.5 w-3.5 text-cyan-300" />
          <span>Creator Studio</span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {/* Aspect Framing Pills (Always reachable) */}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Video aspect ratio framing">
          {ASPECT_OPTIONS.map((opt) => {
            const active = creatorConfig.aspect === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={opt.testId}
                aria-pressed={active}
                onClick={() => onChange({ aspect: opt.id })}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer border ${
                  active
                    ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.18)]'
                    : 'bg-slate-900/75 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                <span className="hidden sm:inline">{opt.label}</span>
                <span className="sm:hidden">{opt.short}</span>
              </button>
            );
          })}
        </div>

        {/* Ghosts Count Pill Selector (Always reachable: Off / 3 / 8) */}
        <div
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900/80 border border-slate-800 px-1.5 py-0.5 text-[11px]"
          role="group"
          aria-label="Ghost swarm count"
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-1">
            Ghosts
          </span>
          {([0, 3, 8] as const).map((count) => {
            const active = activeGhostCount === count;
            return (
              <button
                key={count}
                type="button"
                data-testid={`ghost-count-${count}`}
                aria-pressed={active}
                onClick={() => handleSelectGhostCount(count)}
                className={`rounded-md px-2 py-0.5 font-mono font-semibold transition cursor-pointer ${
                  active
                    ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/45'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {count === 0 ? 'Off' : count}
              </button>
            );
          })}
        </div>

        {/* PNG Thumbnail + Record 60fps Video Buttons */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="btn-snapshot-png"
            onClick={handleExportPng}
            title="Export current frame as a PNG thumbnail"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer border bg-slate-900/90 hover:bg-slate-800 border-cyan-500/40 text-cyan-200"
          >
            <ImageDown className="h-3.5 w-3.5 text-cyan-300" />
            <span>PNG</span>
          </button>

          <button
            type="button"
            data-testid="btn-record-video"
            onClick={handleToggleRecord}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer border ${
              isRecording
                ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white shadow-[0_0_18px_rgba(244,63,94,0.45)]'
                : 'bg-slate-900/90 hover:bg-slate-800 border-rose-500/45 text-rose-200'
            }`}
          >
            {isRecording ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                <span className="evo-tabular">Stop {formatDuration(recordSeconds)}</span>
              </>
            ) : (
              <>
                <Video className="h-3.5 w-3.5 text-rose-400" />
                <span>Record Video</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Expandable Creator Studio Overlay Controls */}
      {expanded && (
        <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {toggleFlags.map(({ key, label }) => {
              const active = creatorConfig[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ [key]: !active })}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer border ${
                    active
                      ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                      : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <CircleDot className="h-3 w-3" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg bg-slate-900/85 border border-slate-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => onChange({ cameraMode: 'champion' })}
                className={`rounded-md px-2 py-0.5 font-medium transition cursor-pointer ${
                  creatorConfig.cameraMode === 'champion'
                    ? 'bg-cyan-500/25 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Champion Cam
              </button>
              <button
                type="button"
                onClick={() => onChange({ cameraMode: 'swarm' })}
                className={`rounded-md px-2 py-0.5 font-medium transition cursor-pointer ${
                  creatorConfig.cameraMode === 'swarm'
                    ? 'bg-cyan-500/25 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Swarm Cam
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>Watermark</span>
              <input
                type="text"
                value={creatorConfig.watermark}
                maxLength={28}
                onChange={(e) => onChange({ watermark: e.target.value })}
                placeholder="@xayn0"
                className="w-28 rounded-lg bg-slate-950/90 border border-slate-700/80 px-2 py-1 text-[11px] font-mono text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
