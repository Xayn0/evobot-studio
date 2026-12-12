/**
 * Supported articulated robotics locomotion and payload-carrying environments.
 */
export type RobotTaskId = 'biped' | 'quadruped' | 'carrier' | 'hopper';

/**
 * Available neuroevolution / reinforcement training algorithms.
 */
export type AlgorithmId = 'es' | 'ga-elitist' | 'hybrid-adaptive';

/**
 * Procedural terrain difficulty profiles.
 */
export type TerrainId = 'flat' | 'hills' | 'hurdles' | 'stairs' | 'ramps' | 'gaps' | 'curriculum';

/**
 * Gravity preset used to tune planetary physics simulation.
 */
export interface GravityPreset {
  id: string;
  label: string;
  g: number;
}

export const GRAVITY_PRESETS: GravityPreset[] = [
  { id: 'earth', label: 'Earth (9.81 m/s²)', g: 9.81 },
  { id: 'moon', label: 'Moon (1.62 m/s²)', g: 1.62 },
  { id: 'mars', label: 'Mars (3.71 m/s²)', g: 3.71 },
  { id: 'low-g', label: 'Low-G (4.50 m/s²)', g: 4.5 },
  { id: 'heavy', label: 'Heavy (16.0 m/s²)', g: 16.0 },
];

/**
 * Multi-objective fitness shaping weights adjusted live by the user.
 */
export interface RewardWeights {
  distance: number;
  upright: number;
  energyPenalty: number;
  cargoStability: number;
}

/**
 * Complete simulation and training configuration for EvoBot Studio.
 */
export interface SimConfig {
  task: RobotTaskId;
  algorithm: AlgorithmId;
  terrain: TerrainId;
  populationSize: number;
  hiddenLayers: [number, number];
  mutationRate: number;
  mutationScale: number;
  eliteFraction: number;
  gravity: number;
  episodeSeconds: number;
  seed: number;
  rewardWeights: RewardWeights;
}

/**
 * Single rigid-body limb, chassis, or payload crate state at one physics tick.
 */
export interface BodyPartState {
  id: string;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  omega: number;
  halfW: number;
  halfH: number;
  shape: 'box' | 'circle';
  role: 'torso' | 'thigh' | 'calf' | 'foot' | 'cargo' | 'cradle';
  groundContact: boolean;
}

/**
 * Single revolute joint with angular limits and motor torque telemetry.
 */
export interface JointState {
  id: string;
  bodyA: number;
  bodyB: number;
  anchorX: number;
  anchorY: number;
  angle: number;
  angularVelocity: number;
  torque: number;
  minAngle: number;
  maxAngle: number;
  maxTorque: number;
}

/**
 * Contact reaction force vector applied at a foot or body contact point.
 */
export interface GroundForce {
  x: number;
  y: number;
  fx: number;
  fy: number;
}

/**
 * Complete simulation frame exported to the Canvas renderer and Neural Network visualizer.
 */
export interface RobotFrame {
  time: number;
  bodies: BodyPartState[];
  joints: JointState[];
  torsoX: number;
  torsoY: number;
  torsoAngle: number;
  distance: number;
  fitness: number;
  alive: boolean;
  cargoDropped: boolean;
  nnInputs: number[];
  nnHidden1: number[];
  nnHidden2: number[];
  nnOutputs: number[];
  groundForces: GroundForce[];
}

/**
 * Serialized neural controller genome with achieved evaluation metrics.
 */
export interface Genome {
  id: string;
  weights: number[];
  layerSizes: number[];
  fitness: number;
  distance: number;
  generation: number;
  survivedSeconds: number;
  cargoKeptSeconds: number;
}

/**
 * Summary statistics recorded at the end of each training generation.
 */
export interface GenerationStats {
  generation: number;
  bestFitness: number;
  meanFitness: number;
  medianFitness: number;
  bestDistance: number;
  meanDistance: number;
  curriculumLevel: number;
  championGenome: Genome;
  elapsedSimSteps: number;
}

/**
 * Social video framing aspect ratios supported by Creator Studio Mode.
 */
export type CreatorAspect = 'studio' | 'reels-9-16' | 'youtube-16-9' | 'square-1-1';

/**
 * Creator Studio visual overlay & recording settings.
 */
export interface CreatorStudioConfig {
  aspect: CreatorAspect;
  showGhosts: boolean;
  /** Number of live ghost peers stepped & rendered (0 = Off, 3 = Smooth default, 8 = Dense). */
  ghostCount?: 0 | 3 | 8;
  showBrain: boolean;
  showForces: boolean;
  showTrajectory: boolean;
  showHud: boolean;
  watermark: string;
  cameraMode: 'champion' | 'swarm';
}

/**
 * Static topology and sensor/motor label metadata for each robotics task.
 */
export interface TaskMetadata {
  id: RobotTaskId;
  name: string;
  tagline: string;
  inputCount: number;
  outputCount: number;
  inputLabels: string[];
  outputLabels: string[];
}

/**
 * Authoritative sensor/motor schema shared between the physics engine, neural network, and UI.
 */
export const TASK_METADATA: Record<RobotTaskId, TaskMetadata> = {
  biped: {
    id: 'biped',
    name: 'Bipedal Walker',
    tagline: '2-leg articulated walker learning dynamic balance & forward stride',
    inputCount: 16,
    outputCount: 4,
    inputLabels: [
      'Torso Y',
      'Torso Angle',
      'Torso Vx',
      'Torso Vy',
      'Torso ω',
      'L-Hip θ',
      'L-Hip ω',
      'L-Knee θ',
      'L-Knee ω',
      'R-Hip θ',
      'R-Hip ω',
      'R-Knee θ',
      'R-Knee ω',
      'L-Foot Contact',
      'R-Foot Contact',
      'Phase sin(t)',
    ],
    outputLabels: ['L-Hip', 'L-Knee', 'R-Hip', 'R-Knee'],
  },
  quadruped: {
    id: 'quadruped',
    name: 'Quadruped Climber',
    tagline: '4-leg agile robot mastering hills, hurdles, and stair terrain',
    inputCount: 24,
    outputCount: 8,
    inputLabels: [
      'Torso Y',
      'Torso Angle',
      'Torso Vx',
      'Torso Vy',
      'Torso ω',
      'FL-Hip θ',
      'FL-Knee θ',
      'FR-Hip θ',
      'FR-Knee θ',
      'BL-Hip θ',
      'BL-Knee θ',
      'BR-Hip θ',
      'BR-Knee θ',
      'FL-Hip ω',
      'FL-Knee ω',
      'FR-Hip ω',
      'FR-Knee ω',
      'BL-Hip ω',
      'BL-Knee ω',
      'BR-Hip ω',
      'BR-Knee ω',
      'Front Contact',
      'Back Contact',
      'Phase sin(t)',
    ],
    outputLabels: [
      'FL-Hip',
      'FL-Knee',
      'FR-Hip',
      'FR-Knee',
      'BL-Hip',
      'BL-Knee',
      'BR-Hip',
      'BR-Knee',
    ],
  },
  carrier: {
    id: 'carrier',
    name: 'Cargo Carrier Bot',
    tagline: '4-leg payload carrier balancing & hauling an independent rigid crate',
    inputCount: 28,
    outputCount: 8,
    inputLabels: [
      'Torso Y',
      'Torso Angle',
      'Torso Vx',
      'Torso Vy',
      'Torso ω',
      'FL-Hip θ',
      'FL-Knee θ',
      'FR-Hip θ',
      'FR-Knee θ',
      'BL-Hip θ',
      'BL-Knee θ',
      'BR-Hip θ',
      'BR-Knee θ',
      'FL-Hip ω',
      'FL-Knee ω',
      'FR-Hip ω',
      'FR-Knee ω',
      'BL-Hip ω',
      'BL-Knee ω',
      'BR-Hip ω',
      'BR-Knee ω',
      'Front Contact',
      'Back Contact',
      'Phase sin(t)',
      'Cargo RelX',
      'Cargo RelY',
      'Cargo Tilt',
      'Cargo Contact',
    ],
    outputLabels: [
      'FL-Hip',
      'FL-Knee',
      'FR-Hip',
      'FR-Knee',
      'BL-Hip',
      'BL-Knee',
      'BR-Hip',
      'BR-Knee',
    ],
  },
  hopper: {
    id: 'hopper',
    name: 'Pogo Hopper',
    tagline: '1-leg spring-footed parkour jumper learning rhythmic leaps & balance',
    inputCount: 11,
    outputCount: 2,
    inputLabels: [
      'Torso Y',
      'Torso Angle',
      'Torso Vx',
      'Torso Vy',
      'Torso ω',
      'Hip θ',
      'Hip ω',
      'Knee θ',
      'Knee ω',
      'Foot Contact',
      'Phase sin(t)',
    ],
    outputLabels: ['Hip', 'Knee'],
  },
};

/**
 * Default simulation configuration ready for immediate 60fps training.
 */
export const DEFAULT_SIM_CONFIG: SimConfig = {
  task: 'biped',
  algorithm: 'es',
  terrain: 'flat',
  populationSize: 28,
  hiddenLayers: [12, 8],
  mutationRate: 0.12,
  mutationScale: 0.25,
  eliteFraction: 0.2,
  gravity: 9.81,
  episodeSeconds: 10,
  seed: 20261212,
  rewardWeights: {
    distance: 1.4,
    upright: 0.45,
    energyPenalty: 0.05,
    cargoStability: 1.1,
  },
};
