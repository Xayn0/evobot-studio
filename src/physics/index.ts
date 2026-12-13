/**
 * Public API of the 2D rigid-body physics engine.
 *
 * Typical use:
 * ```ts
 * const world = createWorld(createTerrain('flat', 1, 1), 9.81);
 * const a = addBody(world, { id: 'a', role: 'torso', x: 0, y: 1, halfW: 0.2, halfH: 0.1, mass: 2 });
 * const b = addBody(world, { id: 'b', role: 'thigh', x: 0, y: 0.7, halfW: 0.05, halfH: 0.2, mass: 1 });
 * addJoint(world, { id: 'hip', bodyA: a.index, bodyB: b.index, anchorX: 0, anchorY: 0.9,
 *                   minAngle: -1, maxAngle: 1, maxTorque: 40, kp: 150, kd: 5 });
 * setJointActions(world, [0.5]);   // PD target halfway towards the upper limit
 * stepWorld(world);                // advance 1/60 s (2 substeps × 10 iterations)
 * ```
 *
 * Module layout (see docs/PHYSICS.md for the maths):
 * - `math.ts`       scalar / vector helpers
 * - `constants.ts`  time step and solver tuning
 * - `body.ts`       rigid bodies, fixtures, box geometry, impulse application
 * - `collision.ts`  narrow phase: terrain heightfield and box/box contact points
 * - `contact.ts`    contact constraints: non-penetration + Coulomb friction
 * - `joint.ts`      revolute joints: point constraint, angle limits, PD motor
 * - `solver.ts`     substepping, sequential impulses, warm starting, NaN rollback
 * - `world.ts`      world construction and state snapshots
 * - `terrain.ts`    procedural heightfields
 * - `robots.ts`     robot blueprints and the RL-style environment (sensors, reward, termination)
 */

export { clamp, finite, wrapAngle } from './math';
export type { Vec2 } from './math';
export {
  CONTACT_BAUMGARTE,
  CONTACT_SLOP,
  FRAME_DT,
  JOINT_BAUMGARTE,
  LIMIT_BAUMGARTE,
  SOLVER_ITERATIONS,
  SUBSTEPS_PER_FRAME,
  SUBSTEP_DT,
} from './constants';
export { localToWorld, worldToLocal } from './body';
export type { BodyDef, BodyRole, BodyShape, Fixture, RigidBody } from './body';
export { jointAngle, setJointActions } from './joint';
export type { JointDef, RevoluteJoint } from './joint';
export { addBody, addJoint, applyPoke, createWorld, getBodyStates, getJointStates } from './world';
export type { PhysicsWorld } from './world';
export { stepWorld } from './solver';

export { createTerrain, mulberry32, SPAWN_FLAT_END } from './terrain';
export type { TerrainProfile } from './terrain';
export { FALL_ANGLE, PHASE_FREQUENCY, createRobotEnvironment } from './robots';
export type { RobotEnvironment } from './robots';
export { lerpAngle, interpolateRobotFrame, interpolateGhostFrames } from './interpolation';
