import type {
  AlgorithmId,
  CreatorStudioConfig,
  Genome,
  RobotFrame,
  RobotTaskId,
} from '../types/sim';
import type { TerrainProfile } from '../physics';

/** Maps world coordinates (m, +y up) to canvas CSS pixels (+y down). */
export type WorldToScreen = (wx: number, wy: number) => { sx: number; sy: number };

export interface PokeSpark {
  vx: number;
  vy: number;
  size: number;
  color: string;
}

export interface PokePulse {
  x: number;
  y: number;
  createdAt: number;
  durationMs: number;
  label?: string;
  fx?: number;
  fy?: number;
  sparks?: PokeSpark[];
}

export interface SlingshotState {
  active: boolean;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  fx: number;
  fy: number;
  newtons: number;
}

export interface StoryBannerOverlay {
  stageIndex: number;
  stageCount: number;
  generation: number;
  title: string;
  subtitle: string;
  stageProgress: number;
  overallProgress: number;
}

export interface RobotColorTheme {
  stroke: string;
  visor: string;
  led: string;
  limbStroke: string;
  limbBackStroke: string;
  piston: string;
  glow: string;
}

export interface RaceRenderEntry {
  id: AlgorithmId;
  label: string;
  shortLabel: string;
  color: string;
  theme: RobotColorTheme;
  frame: RobotFrame;
  distance: number;
  rank: number;
}

export interface SceneRenderOptions {
  frame: RobotFrame | null;
  ghostFrames?: RobotFrame[];
  raceEntries?: RaceRenderEntry[];
  terrain?: TerrainProfile | null;
  terrainPoints?: Array<{ x: number; y: number }>;
  trail?: Array<{ x: number; y: number }>;
  pokePulses?: PokePulse[];
  slingshot?: SlingshotState | null;
  cameraShake?: { x: number; y: number } | null;
  storyBanner?: StoryBannerOverlay | null;
  task: RobotTaskId;
  algorithm?: AlgorithmId;
  generation: number;
  bestDistance: number;
  bestFitness: number;
  creatorConfig: CreatorStudioConfig;
  isRecording?: boolean;
  championGenome?: Genome | null;
  cameraXRef?: { current: number };
  milestoneBanner?: string | null;
  compact?: boolean;
}
