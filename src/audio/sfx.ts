export interface RoboticsSfx {
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  playPoke: () => void;
  playPresetLoaded: () => void;
  playTurboComplete: () => void;
  playNewRecord: () => void;
  dispose: () => void;
}

type WebkitWindow = Window & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

function resolveAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as WebkitWindow;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Self-contained procedural WebAudio synthesizer for optional robotics studio SFX.
 * Muted by default and lazily initializes AudioContext only after user opt-in.
 */
export function createRoboticsSfx(): RoboticsSfx {
  let enabled = false;
  let disposed = false;
  let ctx: AudioContext | null = null;

  const ensureContext = (): AudioContext | null => {
    if (!enabled || disposed) return null;
    if (!ctx) {
      const Ctor = resolveAudioContextCtor();
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay resume rejections in restricted environments
      });
    }
    return ctx;
  };

  const scheduleTone = (
    audioCtx: AudioContext,
    options: {
      type: OscillatorType;
      startFreq: number;
      endFreq?: number;
      startOffsetSec?: number;
      durationSec: number;
      peakGain: number;
    },
  ): void => {
    const start = audioCtx.currentTime + (options.startOffsetSec ?? 0);
    const end = start + options.durationSec;

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = options.type;
    osc.frequency.setValueAtTime(Math.max(20, options.startFreq), start);
    if (options.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, options.endFreq), end);
    }

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(options.peakGain, start + Math.min(0.015, options.durationSec * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    osc.start(start);
    osc.stop(end + 0.01);
  };

  return {
    setEnabled(next: boolean) {
      enabled = Boolean(next);
    },

    isEnabled() {
      return enabled;
    },

    playPoke() {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      // Mechanical impulse thump + short servo chirp
      scheduleTone(audioCtx, {
        type: 'triangle',
        startFreq: 195,
        endFreq: 68,
        durationSec: 0.11,
        peakGain: 0.09,
      });
      scheduleTone(audioCtx, {
        type: 'sine',
        startFreq: 520,
        endFreq: 310,
        startOffsetSec: 0.015,
        durationSec: 0.08,
        peakGain: 0.045,
      });
    },

    playPresetLoaded() {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      // Crisp 3-note ascending robotics power-up triad (C5 -> E5 -> G5)
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, idx) => {
        scheduleTone(audioCtx, {
          type: idx === 2 ? 'sine' : 'triangle',
          startFreq: freq,
          startOffsetSec: idx * 0.065,
          durationSec: 0.14,
          peakGain: 0.065,
        });
      });
    },

    playTurboComplete() {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      // Brisk telemetry completion chime (A4 -> E5 -> A5)
      const notes = [440, 659.25, 880];
      notes.forEach((freq, idx) => {
        scheduleTone(audioCtx, {
          type: 'sine',
          startFreq: freq,
          startOffsetSec: idx * 0.055,
          durationSec: 0.12,
          peakGain: 0.06,
        });
      });
    },

    playNewRecord() {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      // Subtle crystalline record chime (E5 -> B5)
      scheduleTone(audioCtx, {
        type: 'sine',
        startFreq: 659.25,
        startOffsetSec: 0,
        durationSec: 0.11,
        peakGain: 0.055,
      });
      scheduleTone(audioCtx, {
        type: 'triangle',
        startFreq: 987.77,
        startOffsetSec: 0.065,
        durationSec: 0.16,
        peakGain: 0.055,
      });
    },

    dispose() {
      disposed = true;
      enabled = false;
      if (ctx) {
        const current = ctx;
        ctx = null;
        void current.close().catch(() => {
          // Ignore close errors
        });
      }
    },
  };
}
