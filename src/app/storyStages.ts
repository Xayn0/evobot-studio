import { TRAINED_PRESETS } from '../ml';
import type { TrainerSnapshot } from '../simulation';
import type { Genome, RobotTaskId } from '../types/sim';

/** One stage of the "Evolution Story" replay: a stored genome from a baked training run. */
export interface StoryStage {
  generation: number;
  title: string;
  durationSec: number;
  /** A stage whose robot falls may end early, but not before this many seconds. */
  minDurationSec: number;
  genome: Genome;
}

/** Four stages from a baked run: untrained baseline, two milestones, final champion. */
export function buildStoryStages(task: RobotTaskId): StoryStage[] {
  const preset = TRAINED_PRESETS[task];
  const sorted = [...preset.milestones].sort((a, b) => a.generation - b.generation);
  const stage1Genome = preset.baseline;
  const stage2Entry = sorted[1] ?? { generation: 8, genome: preset.baseline };
  const stage3Entry = sorted[2] ?? sorted[sorted.length - 1] ?? { generation: 20, genome: preset.champion };
  const champ = preset.champion;

  return [
    {
      generation: stage1Genome.generation,
      title: `Gen ${stage1Genome.generation} · Untrained Fall`,
      durationSec: 3.2,
      minDurationSec: 1.9,
      genome: stage1Genome,
    },
    {
      generation: stage2Entry.generation,
      title: `Gen ${stage2Entry.generation} · Finding Footing`,
      durationSec: 3.8,
      minDurationSec: 2.2,
      genome: stage2Entry.genome,
    },
    {
      generation: stage3Entry.generation,
      title: `Gen ${stage3Entry.generation} · Learning Gait`,
      durationSec: 4.0,
      minDurationSec: 2.4,
      genome: stage3Entry.genome,
    },
    {
      generation: champ.generation,
      title: `Champion (G${champ.generation}) · Full Sprint`,
      durationSec: 5.5,
      minDurationSec: 4.0,
      genome: champ,
    },
  ];
}

/** Best distance seen in a run: latest generation, the whole history, and the stored champion. */
export function computeSnapshotBestDistance(snap: TrainerSnapshot): number {
  const latest = snap.latestStats?.bestDistance ?? snap.champion.distance;
  const peakHistory = snap.history.reduce((max, h) => Math.max(max, h.bestDistance), 0);
  return Math.max(latest, peakHistory, snap.champion.distance);
}
