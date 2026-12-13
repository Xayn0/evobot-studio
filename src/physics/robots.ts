import { TASK_METADATA } from '../types/sim';
import type { RobotFrame, RobotTaskId, SimConfig } from '../types/sim';
import { createTerrain } from './terrain';
import type { TerrainProfile } from './terrain';
import { worldToLocal, type Fixture, type RigidBody } from './body';
import { FRAME_DT } from './constants';
import { setJointActions, type JointDef } from './joint';
import { clamp, finite, wrapAngle, type Vec2 } from './math';
import { stepWorld } from './solver';
import {
  addBody,
  addJoint,
  applyPoke as applyWorldPoke,
  createWorld,
  getBodyStates,
  getJointStates,
  type PhysicsWorld,
} from './world';

export interface RobotEnvironment {
  reset(): number[];
  getSensors(): number[];
  step(
    actions: number[],
    dt?: number,
    nnTrace?: { hidden1: number[]; hidden2: number[] },
  ): { frame: RobotFrame; reward: number; done: boolean };
  applyPoke(fx: number, fy: number): void;
  getTerrain(): TerrainProfile;
}

/** Torso tilt (rad) beyond which the robot is considered fallen. */
export const FALL_ANGLE = 1.25;
/** Gait phase oscillator frequency (Hz) exposed as the `Phase sin(t)` sensor. */
export const PHASE_FREQUENCY = 1.25;
const SPAWN_X = 0;
const SPAWN_CLEARANCE = 0.02;
const SENSOR_LIMIT = 5;
const LEG_FRICTION = 1.4;

// ---------------------------------------------------------------------------
// Robot blueprints
// ---------------------------------------------------------------------------

interface LinkSpec {
  halfW: number;
  halfH: number;
  mass: number;
}

interface JointSpec {
  rest: number;
  min: number;
  max: number;
  maxTorque: number;
  kp: number;
  kd: number;
  /** Fraction of the joint's range one unit of policy action can command (default 1). */
  motorScale?: number;
}

interface LegSpec {
  name: string;
  /** Hip anchor in torso-local coordinates. */
  hip: Vec2;
  thigh: LinkSpec;
  calf: LinkSpec;
  /** Optional foot sole rigidly attached to the bottom of the calf (calf-local box). */
  foot?: { cx: number; cy: number; halfW: number; halfH: number };
  hipJoint: JointSpec;
  kneeJoint: JointSpec;
}

interface CargoSpec extends LinkSpec {
  friction: number;
}

interface Blueprint {
  torso: LinkSpec & { friction: number; fixtures: Fixture[] };
  legs: LegSpec[];
  cargo?: CargoSpec;
  /**
   * Extra fall penalty per second of episode time forfeited. Passively unstable bodies need it,
   * otherwise "lunge forward and topple" out-scores learning to balance.
   */
  fallPenaltyPerSecondLeft?: number;
}

const joint = (
  rest: number,
  min: number,
  max: number,
  maxTorque: number,
  kp: number,
  kd: number,
  motorScale?: number,
): JointSpec => ({
  rest,
  min,
  max,
  maxTorque,
  kp,
  kd,
  motorScale,
});

function bipedBlueprint(): Blueprint {
  const thigh = { halfW: 0.05, halfH: 0.2, mass: 1.2 };
  const calf = { halfW: 0.045, halfH: 0.2, mass: 0.8 };
  const hip = { x: 0, y: -0.1 };
  // Toe-forward foot sole: gives a real support polygon for balance and push-off.
  const foot = { cx: 0.035, cy: -calf.halfH - 0.015, halfW: 0.09, halfH: 0.02 };
  // Legs rest slightly splayed (an A-frame) so the zero-action pose is statically stable;
  // it settles into a slight forward walking lean (~0.15 rad).
  return {
    torso: { halfW: 0.22, halfH: 0.12, mass: 6, friction: 0.8, fixtures: [] },
    legs: [
      {
        name: 'L',
        hip,
        thigh,
        calf,
        foot,
        hipJoint: joint(0.35, -0.9, 1.1, 60, 180, 6),
        kneeJoint: joint(-0.25, -1.5, 0, 60, 180, 6),
      },
      {
        name: 'R',
        hip,
        thigh,
        calf,
        foot,
        hipJoint: joint(-0.1, -0.9, 1.1, 60, 180, 6),
        kneeJoint: joint(-0.25, -1.5, 0, 60, 180, 6),
      },
    ],
  };
}

function quadLegs(torsoHalfW: number, strength: number): LegSpec[] {
  const thigh = { halfW: 0.04, halfH: 0.13, mass: 0.7 };
  const calf = { halfW: 0.035, halfH: 0.13, mass: 0.45 };
  const hx = torsoHalfW - 0.08;
  const t = 20 * strength;
  const kp = 110 * strength;
  const kd = 3.5 * strength;
  // Front knees fold backwards, back knees fold forwards (mammalian stance).
  return [
    { name: 'FL', hip: { x: hx, y: -0.05 }, thigh, calf, hipJoint: joint(0.32, -1, 1, t, kp, kd), kneeJoint: joint(-0.55, -1.4, 0.2, t, kp, kd) },
    { name: 'FR', hip: { x: hx, y: -0.05 }, thigh, calf, hipJoint: joint(0.18, -1, 1, t, kp, kd), kneeJoint: joint(-0.45, -1.4, 0.2, t, kp, kd) },
    { name: 'BL', hip: { x: -hx, y: -0.05 }, thigh, calf, hipJoint: joint(-0.32, -1, 1, t, kp, kd), kneeJoint: joint(0.55, -0.2, 1.4, t, kp, kd) },
    { name: 'BR', hip: { x: -hx, y: -0.05 }, thigh, calf, hipJoint: joint(-0.18, -1, 1, t, kp, kd), kneeJoint: joint(0.45, -0.2, 1.4, t, kp, kd) },
  ];
}

function quadrupedBlueprint(): Blueprint {
  return {
    torso: { halfW: 0.42, halfH: 0.08, mass: 6, friction: 0.8, fixtures: [] },
    legs: quadLegs(0.42, 1),
  };
}

const CRADLE_HALF_W = 0.5;
const CRADLE_HALF_H = 0.06;
const LIP_HALF_W = 0.03;
const LIP_HEIGHT = 0.05;

function carrierBlueprint(): Blueprint {
  const lipTop = CRADLE_HALF_H + LIP_HEIGHT;
  // Lips extend down into the floor so contacts never resolve "downwards" through it.
  const lip = (id: string, sign: number): Fixture => ({
    id,
    role: 'cradle',
    cx: sign * (CRADLE_HALF_W - LIP_HALF_W),
    cy: lipTop / 2,
    halfW: LIP_HALF_W,
    halfH: lipTop / 2,
  });
  return {
    torso: {
      halfW: CRADLE_HALF_W,
      halfH: CRADLE_HALF_H,
      mass: 6.5,
      friction: 0.78,
      fixtures: [lip('cradle-lip-front', 1), lip('cradle-lip-back', -1)],
    },
    legs: quadLegs(CRADLE_HALF_W, 1.15),
    // μ = tan(38°) ≈ 0.78: the crate starts sliding once the cradle tilts past ~38°.
    cargo: { halfW: 0.14, halfH: 0.12, mass: 1.5, friction: 0.78 },
  };
}

function hopperBlueprint(): Blueprint {
  const thigh = { halfW: 0.05, halfH: 0.22, mass: 1.1 };
  const calf = { halfW: 0.045, halfH: 0.22, mass: 0.8 };
  // Long ski-like sole, set back under the hips: knee flexion swings the hips (and COM) backwards,
  // so the support polygon extends further behind the ankle than in front of it.
  const foot = { cx: -0.08, cy: -calf.halfH - 0.015, halfW: 0.28, halfH: 0.022 };
  // Hip + knee rest angles cancel so the sole lands flat (it is rigid to the calf); reduced motor
  // authority keeps random early policies from instantly pitching the single-leg stance over.
  return {
    torso: { halfW: 0.16, halfH: 0.16, mass: 5, friction: 0.8, fixtures: [] },
    legs: [
      {
        name: 'H',
        hip: { x: 0, y: -0.1 },
        thigh,
        calf,
        foot,
        hipJoint: joint(0.2, -0.95, 1.05, 75, 200, 6, 0.6),
        kneeJoint: joint(-0.2, -1.5, 0.05, 85, 220, 6, 0.8),
      },
    ],
    fallPenaltyPerSecondLeft: 1.5,
  };
}

function blueprintFor(task: RobotTaskId): Blueprint {
  switch (task) {
    case 'hopper':
      return hopperBlueprint();
    case 'quadruped':
      return quadrupedBlueprint();
    case 'carrier':
      return carrierBlueprint();
    case 'biped':
    default:
      return bipedBlueprint();
  }
}

// ---------------------------------------------------------------------------
// World construction
// ---------------------------------------------------------------------------

interface RobotHandles {
  world: PhysicsWorld;
  torso: RigidBody;
  feet: RigidBody[];
  cargo: RigidBody | null;
  /** Torso height above ground in the rest pose. */
  nominalHeight: number;
  /** Cargo rest height above the torso centre (torso frame). */
  cargoRestY: number;
  fallPenaltyPerSecondLeft: number;
}

function buildRobot(task: RobotTaskId, terrain: TerrainProfile, gravity: number): RobotHandles {
  const bp = blueprintFor(task);
  const world = createWorld(terrain, gravity);

  // Build in a local frame with the torso at the origin, then lift onto the ground.
  const torso = addBody(world, {
    id: 'torso',
    role: 'torso',
    x: 0,
    y: 0,
    halfW: bp.torso.halfW,
    halfH: bp.torso.halfH,
    mass: bp.torso.mass,
    friction: bp.torso.friction,
    fixtures: bp.torso.fixtures,
  });
  world.torsoIndex = torso.index;

  const feet: RigidBody[] = [];
  const pending: Array<{ def: JointDef }> = [];
  for (const leg of bp.legs) {
    const hipAngle = leg.hipJoint.rest;
    const kneeAngleWorld = hipAngle + leg.kneeJoint.rest;
    const down = (angle: number, len: number): Vec2 => ({ x: Math.sin(angle) * len, y: -Math.cos(angle) * len });
    const hip = leg.hip;
    const thighOff = down(hipAngle, leg.thigh.halfH);
    const knee = { x: hip.x + 2 * thighOff.x, y: hip.y + 2 * thighOff.y };
    const calfOff = down(kneeAngleWorld, leg.calf.halfH);
    const thigh = addBody(world, {
      id: `${leg.name}-thigh`,
      role: 'thigh',
      x: hip.x + thighOff.x,
      y: hip.y + thighOff.y,
      angle: hipAngle,
      ...leg.thigh,
      friction: LEG_FRICTION,
    });
    const calf = addBody(world, {
      id: `${leg.name}-calf`,
      role: 'calf',
      x: knee.x + calfOff.x,
      y: knee.y + calfOff.y,
      angle: kneeAngleWorld,
      ...leg.calf,
      friction: LEG_FRICTION,
      fixtures: leg.foot ? [{ id: `${leg.name}-foot`, role: 'foot', ...leg.foot }] : [],
    });
    feet.push(calf);
    // Joint ids match TASK_METADATA.outputLabels; a single-leg robot needs no leg prefix.
    const prefix = bp.legs.length > 1 ? `${leg.name}-` : '';
    pending.push({ def: { id: `${prefix}Hip`, bodyA: torso.index, bodyB: thigh.index, anchorX: hip.x, anchorY: hip.y, ...jointLimits(leg.hipJoint) } });
    pending.push({ def: { id: `${prefix}Knee`, bodyA: thigh.index, bodyB: calf.index, anchorX: knee.x, anchorY: knee.y, ...jointLimits(leg.kneeJoint) } });
  }

  let cargo: RigidBody | null = null;
  let cargoRestY = 0;
  if (bp.cargo) {
    cargoRestY = bp.torso.halfH + bp.cargo.halfH + 0.002;
    cargo = addBody(world, {
      id: 'cargo',
      role: 'cargo',
      x: 0,
      y: cargoRestY,
      halfW: bp.cargo.halfW,
      halfH: bp.cargo.halfH,
      mass: bp.cargo.mass,
      friction: bp.cargo.friction,
      restitution: 0.05,
    });
    world.collisionPairs.push([torso.index, cargo.index]);
  }

  // Lift so the lowest terrain probe sits just above the (level) spawn ground.
  let minY = Infinity;
  for (const b of world.bodies) {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    for (const p of b.localPoints) minY = Math.min(minY, b.y + s * p.x + c * p.y);
  }
  const lift = terrain.getHeight(SPAWN_X) + SPAWN_CLEARANCE - minY;
  for (const b of world.bodies) {
    b.x += SPAWN_X;
    b.y += lift;
  }
  for (const p of pending) {
    addJoint(world, { ...p.def, anchorX: p.def.anchorX + SPAWN_X, anchorY: p.def.anchorY + lift });
  }
  setJointActions(world, []);

  return {
    world,
    torso,
    feet,
    cargo,
    nominalHeight: Math.max(0.1, torso.y - terrain.getHeight(torso.x) - SPAWN_CLEARANCE),
    cargoRestY,
    fallPenaltyPerSecondLeft: bp.fallPenaltyPerSecondLeft ?? 0,
  };
}

function jointLimits(spec: JointSpec): {
  minAngle: number;
  maxAngle: number;
  maxTorque: number;
  kp: number;
  kd: number;
  restAngle: number;
  motorScale?: number;
} {
  return {
    minAngle: spec.min,
    maxAngle: spec.max,
    maxTorque: spec.maxTorque,
    kp: spec.kp,
    kd: spec.kd,
    restAngle: spec.rest,
    motorScale: spec.motorScale,
  };
}

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

const sense = (v: number): number => clamp(finite(v), -SENSOR_LIMIT, SENSOR_LIMIT);

export function createRobotEnvironment(config: SimConfig, curriculumLevel = 0): RobotEnvironment {
  const task: RobotTaskId = config.task in TASK_METADATA ? config.task : 'biped';
  const meta = TASK_METADATA[task];
  const terrain = createTerrain(config.terrain, config.seed, curriculumLevel);
  const gravity = finite(config.gravity, 9.81);
  const episodeSeconds = clamp(finite(config.episodeSeconds, 10), 0.5, 30);
  const weights = config.rewardWeights;

  let robot: RobotHandles = buildRobot(task, terrain, gravity);
  let startX = robot.torso.x;
  let prevX = startX;
  let fitness = 0;
  let alive = true;
  let done = false;
  let cargoDropped = false;
  let lastSensors: number[] = [];

  const cargoLocal = (): { rel: Vec2; tilt: number } => {
    const cargo = robot.cargo;
    if (!cargo) return { rel: { x: 0, y: 0 }, tilt: 0 };
    return { rel: worldToLocal(robot.torso, cargo.x, cargo.y), tilt: wrapAngle(cargo.angle - robot.torso.angle) };
  };

  const getSensors = (): number[] => {
    const { world, torso, feet } = robot;
    const heightAboveGround = torso.y - terrain.getHeight(torso.x);
    const out: number[] = [
      heightAboveGround / robot.nominalHeight - 1,
      torso.angle,
      torso.vx / 2,
      torso.vy / 2,
      torso.omega / 4,
    ];
    const normAngle = (i: number): number => {
      const j = world.joints[i];
      const half = Math.max(1e-3, (j.maxAngle - j.minAngle) / 2);
      return (j.angle - j.restAngle) / half;
    };
    const normOmega = (i: number): number => world.joints[i].angularVelocity / 8;
    const phase = Math.sin(2 * Math.PI * PHASE_FREQUENCY * world.time);
    if (task === 'biped') {
      for (let i = 0; i < 4; i += 1) out.push(normAngle(i), normOmega(i));
      out.push(feet[0].groundContact ? 1 : 0, feet[1].groundContact ? 1 : 0, phase);
    } else if (task === 'hopper') {
      for (let i = 0; i < 2; i += 1) out.push(normAngle(i), normOmega(i));
      out.push(feet[0].groundContact ? 1 : 0, phase);
    } else {
      for (let i = 0; i < 8; i += 1) out.push(normAngle(i));
      for (let i = 0; i < 8; i += 1) out.push(normOmega(i));
      const front = feet[0].groundContact || feet[1].groundContact;
      const back = feet[2].groundContact || feet[3].groundContact;
      out.push(front ? 1 : 0, back ? 1 : 0, phase);
      if (task === 'carrier') {
        const { rel, tilt } = cargoLocal();
        const cargoContact = !cargoDropped && robot.cargo?.bodyContact ? 1 : 0;
        out.push(rel.x / robot.torso.halfW, (rel.y - robot.cargoRestY) / 0.1, tilt, cargoContact);
      }
    }
    return out.map(sense);
  };

  const reset = (): number[] => {
    robot = buildRobot(task, terrain, gravity);
    startX = robot.torso.x;
    prevX = startX;
    fitness = 0;
    alive = true;
    done = false;
    cargoDropped = false;
    lastSensors = getSensors();
    return lastSensors.slice();
  };

  const checkCargoDropped = (): boolean => {
    const cargo = robot.cargo;
    if (!cargo) return false;
    const { rel } = cargoLocal();
    return (
      cargo.groundContact ||
      Math.abs(rel.x) > robot.torso.halfW + 0.04 ||
      rel.y < robot.torso.halfH - 0.03 ||
      rel.y > robot.cargoRestY + 0.6
    );
  };

  const step = (
    actions: number[],
    dt = FRAME_DT,
    nnTrace?: { hidden1: number[]; hidden2: number[] },
  ): { frame: RobotFrame; reward: number; done: boolean } => {
    const frameDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : FRAME_DT;
    const inputs = lastSensors.length ? lastSensors : getSensors();
    const acts: number[] = [];
    for (let i = 0; i < meta.outputCount; i += 1) acts.push(clamp(finite(actions?.[i] ?? 0), -1, 1));

    const { world, torso } = robot;
    setJointActions(world, acts);
    stepWorld(world, frameDt);

    let reward = 0;
    if (!done) {
      const dx = finite(torso.x - prevX);
      prevX = torso.x;
      const tilt = Math.abs(torso.angle);
      const energy = acts.reduce((s, a) => s + a * a, 0) / acts.length;
      reward += weights.distance * dx * 10;
      reward += weights.upright * frameDt * Math.max(0, 1 - tilt / FALL_ANGLE);
      reward += 0.2 * frameDt; // alive bonus
      reward -= weights.energyPenalty * frameDt * energy * 2;

      if (robot.cargo && !cargoDropped) {
        if (checkCargoDropped()) {
          cargoDropped = true;
          reward -= weights.cargoStability * 8;
        } else {
          const { tilt: cargoTilt } = cargoLocal();
          reward += weights.cargoStability * frameDt * Math.max(0, 1 - Math.abs(cargoTilt));
        }
      }

      const fell = torso.groundContact || tilt > FALL_ANGLE || torso.y < terrain.getHeight(torso.x) - 0.5;
      if (fell) {
        alive = false;
        done = true;
        reward -= 2 + robot.fallPenaltyPerSecondLeft * Math.max(0, episodeSeconds - world.time);
      } else if (world.time >= episodeSeconds - 1e-9) {
        done = true;
      }
      reward = finite(reward);
      fitness += reward;
    } else if (robot.cargo && !cargoDropped && checkCargoDropped()) {
      // Keep tracking the crate after the episode ends (visual replays, demos).
      cargoDropped = true;
    }

    lastSensors = getSensors();
    const frame: RobotFrame = {
      time: world.time,
      bodies: getBodyStates(world),
      joints: getJointStates(world),
      torsoX: torso.x,
      torsoY: torso.y,
      torsoAngle: torso.angle,
      distance: torso.x - startX,
      fitness,
      alive,
      cargoDropped,
      nnInputs: inputs.slice(),
      nnHidden1: nnTrace?.hidden1 ? nnTrace.hidden1.slice() : [],
      nnHidden2: nnTrace?.hidden2 ? nnTrace.hidden2.slice() : [],
      nnOutputs: acts,
      groundForces: world.groundForces.slice(),
    };
    return { frame, reward, done };
  };

  lastSensors = getSensors();

  return {
    reset,
    getSensors: () => getSensors(),
    step,
    applyPoke: (fx: number, fy: number) => applyWorldPoke(robot.world, fx, fy),
    getTerrain: () => terrain,
  };
}
