import type { JointState } from '../types/sim';
import { applyImpulse, worldToLocal, type RigidBody } from './body';
import {
  JOINT_BAUMGARTE,
  LIMIT_BAUMGARTE,
  MAX_CORRECTION_SPEED,
  MAX_IMPULSE,
  MAX_JOINT_ERROR,
  POSITION_ITERATIONS,
} from './constants';
import { clamp, finite, rotate, wrapAngle, type Vec2 } from './math';
import type { PhysicsWorld } from './world';

/**
 * Motorised revolute (hinge) joints.
 *
 * Each joint contributes three kinds of constraint rows to the sequential-impulse solver:
 * 1. A 2-DOF point-to-point constraint keeping both anchors together (solved as a 2×2 block).
 * 2. Two one-sided angular limit rows (lower / upper), speculative while inactive.
 * 3. An implicit PD motor formulated as a soft angular constraint with clamped impulse.
 */

export interface RevoluteJoint extends JointState {
  localAnchorA: Vec2;
  localAnchorB: Vec2;
  /** Relative angle (angleB - angleA) that counts as joint angle 0. */
  refAngle: number;
  kp: number;
  kd: number;
  motorScale: number;
  /** Neutral target angle commanded by action 0. */
  restAngle: number;
  targetAngle: number;
  action: number;
  // Solver accumulators (warm started across substeps).
  impulseX: number;
  impulseY: number;
  motorImpulse: number;
  lowerImpulse: number;
  upperImpulse: number;
}

export interface JointDef {
  id: string;
  bodyA: number;
  bodyB: number;
  /** World-space anchor at construction time. */
  anchorX: number;
  anchorY: number;
  minAngle: number;
  maxAngle: number;
  maxTorque: number;
  /** PD motor stiffness (N·m/rad) and damping (N·m·s/rad). */
  kp: number;
  kd: number;
  restAngle?: number;
  motorScale?: number;
  refAngle?: number;
}

/** Per-substep values that stay constant during the velocity iterations. */
export interface JointSolverCache {
  rAx: number;
  rAy: number;
  rBx: number;
  rBy: number;
  biasX: number;
  biasY: number;
  angMass: number;
  motorBias: number;
  motorGamma: number;
  motorMass: number;
  maxMotorImpulse: number;
  lowerC: number;
  upperC: number;
}

/** Relative joint angle (angleB - angleA - refAngle) wrapped to [-π, π]. */
export function jointAngle(world: PhysicsWorld, joint: RevoluteJoint): number {
  const a = world.bodies[joint.bodyA];
  const b = world.bodies[joint.bodyB];
  return wrapAngle(b.angle - a.angle - joint.refAngle);
}

/** Builds a joint between bodies `a` and `b`, anchored at the def's world-space point. */
export function createJoint(def: JointDef, a: RigidBody, b: RigidBody): RevoluteJoint {
  const minAngle = Math.min(def.minAngle, def.maxAngle);
  const maxAngle = Math.max(def.minAngle, def.maxAngle);
  const restAngle = clamp(def.restAngle ?? (minAngle + maxAngle) / 2, minAngle, maxAngle);
  return {
    id: def.id,
    bodyA: def.bodyA,
    bodyB: def.bodyB,
    anchorX: def.anchorX,
    anchorY: def.anchorY,
    angle: 0,
    angularVelocity: 0,
    torque: 0,
    minAngle,
    maxAngle,
    maxTorque: Math.max(0, def.maxTorque),
    localAnchorA: worldToLocal(a, def.anchorX, def.anchorY),
    localAnchorB: worldToLocal(b, def.anchorX, def.anchorY),
    refAngle: def.refAngle ?? 0,
    kp: Math.max(0, def.kp),
    kd: Math.max(0, def.kd),
    motorScale: def.motorScale ?? 1,
    restAngle,
    targetAngle: restAngle,
    action: 0,
    impulseX: 0,
    impulseY: 0,
    motorImpulse: 0,
    lowerImpulse: 0,
    upperImpulse: 0,
  };
}

/**
 * Map neural actions in `[-1, 1]` onto PD target angles.
 * Action 0 holds the rest pose; ±1 reaches the joint limits.
 */
export function setJointActions(world: PhysicsWorld, actions: ArrayLike<number>): void {
  world.joints.forEach((joint, i) => {
    const raw = i < actions.length ? actions[i] : 0;
    const action = clamp(finite(raw) * joint.motorScale, -1, 1);
    joint.action = action;
    const span = action >= 0 ? joint.maxAngle - joint.restAngle : joint.restAngle - joint.minAngle;
    joint.targetAngle = clamp(joint.restAngle + action * span, joint.minAngle, joint.maxAngle);
  });
}

/** Computes lever arms, Baumgarte biases, effective masses and motor softness for one substep. */
export function prepareJoint(world: PhysicsWorld, j: RevoluteJoint, h: number): JointSolverCache {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const rA = rotate(A.angle, j.localAnchorA.x, j.localAnchorA.y);
  const rB = rotate(B.angle, j.localAnchorB.x, j.localAnchorB.y);
  const cx = clamp(B.x + rB.x - (A.x + rA.x), -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
  const cy = clamp(B.y + rB.y - (A.y + rA.y), -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
  const iSum = A.invInertia + B.invInertia;
  const angle = jointAngle(world, j);

  // Implicit PD motor as a soft angular constraint (unconditionally stable):
  //   γ = 1 / (h·(kd + h·kp)),  β = h·kp / (kd + h·kp),  bias = (β/h)·(θ − θ_target)
  const hk = h * j.kp;
  const denom = j.kd + hk;
  const motorGamma = denom > 0 ? 1 / (h * denom) : 0;
  const beta = denom > 0 ? hk / denom : 0;
  const motorBias = (beta / h) * (angle - j.targetAngle);

  return {
    rAx: rA.x,
    rAy: rA.y,
    rBx: rB.x,
    rBy: rB.y,
    biasX: (JOINT_BAUMGARTE / h) * cx,
    biasY: (JOINT_BAUMGARTE / h) * cy,
    angMass: iSum > 0 ? 1 / iSum : 0,
    motorBias,
    motorGamma,
    motorMass: iSum + motorGamma > 0 ? 1 / (iSum + motorGamma) : 0,
    maxMotorImpulse: j.maxTorque * h,
    lowerC: angle - j.minAngle,
    upperC: j.maxAngle - angle,
  };
}

/**
 * Velocity bias for a one-sided limit with position error C (C ≥ 0 means inside the limit):
 * inactive limits are speculative (may close at most C this substep), violated ones get Baumgarte.
 */
export function limitBias(C: number, h: number): number {
  return C > 0 ? C / h : Math.max((LIMIT_BAUMGARTE * C) / h, -MAX_CORRECTION_SPEED * 4);
}

/** Forgets the joint's accumulated impulses (cold start). */
export function resetJointImpulses(j: RevoluteJoint): void {
  j.impulseX = 0;
  j.impulseY = 0;
  j.motorImpulse = 0;
  j.lowerImpulse = 0;
  j.upperImpulse = 0;
}

/** Re-applies last substep's accumulated joint impulses (warm starting). */
export function warmStartJoint(world: PhysicsWorld, j: RevoluteJoint, jc: JointSolverCache): void {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const ang = j.motorImpulse + j.lowerImpulse - j.upperImpulse;
  A.omega -= A.invInertia * ang;
  B.omega += B.invInertia * ang;
  applyImpulse(A, -1, j.impulseX, j.impulseY, jc.rAx, jc.rAy);
  applyImpulse(B, 1, j.impulseX, j.impulseY, jc.rBx, jc.rBy);
}

/** One sequential-impulse pass over a joint: motor, lower/upper limits, then point-to-point. */
export function solveJoint(world: PhysicsWorld, j: RevoluteJoint, jc: JointSolverCache, h: number): void {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const iA = A.invInertia;
  const iB = B.invInertia;

  // PD motor: soft constraint, λ = −m_soft·(Ċ + bias + γ·λ_acc), clamped to ±maxTorque·h.
  if (j.maxTorque > 0 && jc.motorMass > 0) {
    const cdot = B.omega - A.omega;
    const old = j.motorImpulse;
    const lambda = -jc.motorMass * (cdot + jc.motorBias + jc.motorGamma * old);
    j.motorImpulse = clamp(old + lambda, -jc.maxMotorImpulse, jc.maxMotorImpulse);
    const d = j.motorImpulse - old;
    A.omega -= iA * d;
    B.omega += iB * d;
  }

  // Lower / upper angular limits (one-sided, speculative when inactive).
  if (jc.angMass > 0) {
    {
      const cdot = B.omega - A.omega;
      const old = j.lowerImpulse;
      j.lowerImpulse = clamp(old - jc.angMass * (cdot + limitBias(jc.lowerC, h)), 0, MAX_IMPULSE);
      const d = j.lowerImpulse - old;
      A.omega -= iA * d;
      B.omega += iB * d;
    }
    {
      const cdot = A.omega - B.omega;
      const old = j.upperImpulse;
      j.upperImpulse = clamp(old - jc.angMass * (cdot + limitBias(jc.upperC, h)), 0, MAX_IMPULSE);
      const d = j.upperImpulse - old;
      A.omega += iA * d;
      B.omega -= iB * d;
    }
  }

  // Point-to-point constraint: solve the 2×2 system K·P = −(Ċ + bias) by Cramer's rule.
  const mA = A.invMass;
  const mB = B.invMass;
  const { rAx, rAy, rBx, rBy } = jc;
  const cdx = B.vx - B.omega * rBy - (A.vx - A.omega * rAy);
  const cdy = B.vy + B.omega * rBx - (A.vy + A.omega * rAx);
  const k11 = mA + mB + iA * rAy * rAy + iB * rBy * rBy;
  const k12 = -iA * rAx * rAy - iB * rBx * rBy;
  const k22 = mA + mB + iA * rAx * rAx + iB * rBx * rBx;
  const det = k11 * k22 - k12 * k12;
  if (det <= 1e-12) return;
  const bx = -(cdx + jc.biasX);
  const by = -(cdy + jc.biasY);
  const px = clamp((k22 * bx - k12 * by) / det, -MAX_IMPULSE, MAX_IMPULSE);
  const py = clamp((k11 * by - k12 * bx) / det, -MAX_IMPULSE, MAX_IMPULSE);
  j.impulseX += px;
  j.impulseY += py;
  applyImpulse(A, -1, px, py, rAx, rAy);
  applyImpulse(B, 1, px, py, rBx, rBy);
}

/** Non-linear Gauss-Seidel projection removing residual joint anchor drift after integration. */
export function projectJointPositions(world: PhysicsWorld): void {
  for (let it = 0; it < POSITION_ITERATIONS; it += 1) {
    for (const j of world.joints) {
      const A = world.bodies[j.bodyA];
      const B = world.bodies[j.bodyB];
      const rA = rotate(A.angle, j.localAnchorA.x, j.localAnchorA.y);
      const rB = rotate(B.angle, j.localAnchorB.x, j.localAnchorB.y);
      const cx = clamp(B.x + rB.x - A.x - rA.x, -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
      const cy = clamp(B.y + rB.y - A.y - rA.y, -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
      if (Math.abs(cx) + Math.abs(cy) < 1e-5) continue;
      const mA = A.invMass;
      const mB = B.invMass;
      const iA = A.invInertia;
      const iB = B.invInertia;
      const k11 = mA + mB + iA * rA.y * rA.y + iB * rB.y * rB.y;
      const k12 = -iA * rA.x * rA.y - iB * rB.x * rB.y;
      const k22 = mA + mB + iA * rA.x * rA.x + iB * rB.x * rB.x;
      const det = k11 * k22 - k12 * k12;
      if (det <= 1e-12) continue;
      // 0.8 = under-relaxation so the projection never overshoots.
      const px = (-(k22 * cx - k12 * cy) / det) * 0.8;
      const py = (-(k11 * cy - k12 * cx) / det) * 0.8;
      A.x -= mA * px;
      A.y -= mA * py;
      A.angle -= iA * (rA.x * py - rA.y * px);
      B.x += mB * px;
      B.y += mB * py;
      B.angle += iB * (rB.x * py - rB.y * px);
    }
  }
}
