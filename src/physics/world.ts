import type { BodyPartState, GroundForce, JointState } from '../types/sim';
import { createBody, type BodyDef, type RigidBody } from './body';
import { MAX_ANGULAR_SPEED, MAX_LINEAR_SPEED, SOLVER_ITERATIONS, SUBSTEPS_PER_FRAME } from './constants';
import { createJoint, jointAngle, type JointDef, type RevoluteJoint } from './joint';
import { clamp, finite, rotate } from './math';
import type { TerrainProfile } from './terrain';

/**
 * The physics world: a flat list of rigid bodies, revolute joints between them, a static
 * heightfield terrain, and the warm-start cache carried between substeps. Stepping lives in
 * `solver.ts`; this module only builds and inspects worlds.
 */
export interface PhysicsWorld {
  terrain: TerrainProfile;
  gravity: number;
  time: number;
  frameCount: number;
  substepsPerFrame: number;
  iterations: number;
  bodies: RigidBody[];
  joints: RevoluteJoint[];
  /** Body index pairs that collide with each other (robots never self-collide otherwise). */
  collisionPairs: Array<[number, number]>;
  groundForces: GroundForce[];
  torsoIndex: number;
  /** Warm-start cache: contact key → [normalImpulse, tangentImpulse]. */
  contactCache: Map<number, [number, number]>;
  /**
   * Re-apply last substep's accumulated impulses before iterating (default `true`).
   * Turning it off is only useful to demonstrate how much warm starting helps convergence.
   */
  warmStarting: boolean;
  /** Count of substeps rolled back by the NaN guard (diagnostics). */
  recoveries: number;
}

/** Creates an empty world. `gravity` is the magnitude of downward acceleration (m/s², 0–100). */
export function createWorld(terrain: TerrainProfile, gravity: number): PhysicsWorld {
  return {
    terrain,
    gravity: clamp(finite(gravity, 9.81), 0, 100),
    time: 0,
    frameCount: 0,
    substepsPerFrame: SUBSTEPS_PER_FRAME,
    iterations: SOLVER_ITERATIONS,
    bodies: [],
    joints: [],
    collisionPairs: [],
    groundForces: [],
    torsoIndex: 0,
    contactCache: new Map(),
    warmStarting: true,
    recoveries: 0,
  };
}

/** Adds a dynamic rigid body; its `index` is its position in `world.bodies`. */
export function addBody(world: PhysicsWorld, def: BodyDef): RigidBody {
  const body = createBody(def, world.bodies.length);
  world.bodies.push(body);
  return body;
}

/** Adds a revolute joint between two existing bodies at a world-space anchor. */
export function addJoint(world: PhysicsWorld, def: JointDef): RevoluteJoint {
  const joint = createJoint(def, world.bodies[def.bodyA], world.bodies[def.bodyB]);
  world.joints.push(joint);
  joint.angle = jointAngle(world, joint);
  return joint;
}

/**
 * Apply a push impulse (N·s) to the torso at its top surface, like a
 * push-recovery shove. Off-centre application also induces a pitching moment.
 */
export function applyPoke(world: PhysicsWorld, fx: number, fy: number): void {
  const torso = world.bodies[world.torsoIndex];
  if (!torso) return;
  const px = clamp(finite(fx), -500, 500);
  const py = clamp(finite(fy), -500, 500);
  const r = rotate(torso.angle, 0, torso.halfH);
  torso.vx = clamp(torso.vx + px * torso.invMass, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
  torso.vy = clamp(torso.vy + py * torso.invMass, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
  torso.omega = clamp(torso.omega + torso.invInertia * (r.x * py - r.y * px), -MAX_ANGULAR_SPEED, MAX_ANGULAR_SPEED);
}

/** Snapshot of all rigid bodies (plus attached fixtures such as cradle lips) for rendering. */
export function getBodyStates(world: PhysicsWorld): BodyPartState[] {
  // Real bodies first so `JointState.bodyA/bodyB` index straight into this array;
  // attached fixtures (e.g. cradle lips) are appended afterwards.
  const out: BodyPartState[] = world.bodies.map((b) => ({
    id: b.id,
    x: b.x,
    y: b.y,
    angle: b.angle,
    vx: b.vx,
    vy: b.vy,
    omega: b.omega,
    halfW: b.halfW,
    halfH: b.halfH,
    shape: b.shape,
    role: b.role,
    groundContact: b.groundContact,
  }));
  for (const b of world.bodies) {
    for (const f of b.fixtures) {
      const r = rotate(b.angle, f.cx, f.cy);
      out.push({
        id: f.id,
        x: b.x + r.x,
        y: b.y + r.y,
        angle: b.angle,
        vx: b.vx - b.omega * r.y,
        vy: b.vy + b.omega * r.x,
        omega: b.omega,
        halfW: f.halfW,
        halfH: f.halfH,
        shape: 'box',
        role: f.role,
        groundContact: b.groundContact,
      });
    }
  }
  return out;
}

/** Snapshot of all joints (plain `JointState` objects). */
export function getJointStates(world: PhysicsWorld): JointState[] {
  return world.joints.map((j) => ({
    id: j.id,
    bodyA: j.bodyA,
    bodyB: j.bodyB,
    anchorX: j.anchorX,
    anchorY: j.anchorY,
    angle: j.angle,
    angularVelocity: j.angularVelocity,
    torque: j.torque,
    minAngle: j.minAngle,
    maxAngle: j.maxAngle,
    maxTorque: j.maxTorque,
  }));
}
