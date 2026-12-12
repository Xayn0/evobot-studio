import type { BodyPartState, GroundForce, JointState } from '../types/sim';
import type { TerrainProfile } from './terrain';

/**
 * Deterministic 2D articulated rigid-body impulse solver.
 *
 * - Semi-implicit Euler with 2 substeps per 1/60s frame (dtSub = 1/120).
 * - 10 sequential-impulse iterations per substep with warm starting.
 * - Revolute joints: point-to-point constraint (Baumgarte + position projection),
 *   one-sided angular limits and an implicit (soft-constraint) PD motor whose
 *   torque is clamped to `[-maxTorque, maxTorque]`.
 * - Box/heightfield contacts with Coulomb friction, plus oriented box/corner
 *   contacts for explicitly registered body pairs (carrier cradle ↔ cargo crate).
 * - Every velocity, impulse and position is clamped and finite-checked, and a
 *   substep that would ever produce a non-finite state is rolled back.
 */

export type BodyRole = BodyPartState['role'];
export type BodyShape = BodyPartState['shape'];

export interface Vec2 {
  x: number;
  y: number;
}

/** Extra collision box rigidly attached to a body (in the body's local frame). */
export interface Fixture {
  id: string;
  role: BodyRole;
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

export interface RigidBody {
  id: string;
  index: number;
  mass: number;
  invMass: number;
  inertia: number;
  invInertia: number;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  omega: number;
  halfW: number;
  halfH: number;
  shape: BodyShape;
  role: BodyRole;
  friction: number;
  restitution: number;
  collidesWithTerrain: boolean;
  groundContact: boolean;
  /** True while touching another body through a registered collision pair. */
  bodyContact: boolean;
  /** Extra rigidly attached collision boxes (e.g. cradle lips). */
  fixtures: Fixture[];
  /** Local-frame terrain probe points (box corners + edge subdivisions). */
  localPoints: Vec2[];
}

export interface BodyDef {
  id: string;
  role: BodyRole;
  shape?: BodyShape;
  x: number;
  y: number;
  angle?: number;
  halfW: number;
  halfH: number;
  mass: number;
  friction?: number;
  restitution?: number;
  collidesWithTerrain?: boolean;
  fixtures?: Fixture[];
}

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
  kp: number;
  kd: number;
  restAngle?: number;
  motorScale?: number;
  refAngle?: number;
}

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
  /** Count of substeps rolled back by the NaN guard (diagnostics). */
  recoveries: number;
}

export const FRAME_DT = 1 / 60;
export const SUBSTEPS_PER_FRAME = 2;
export const SUBSTEP_DT = FRAME_DT / SUBSTEPS_PER_FRAME;
export const SOLVER_ITERATIONS = 10;

const MAX_LINEAR_SPEED = 25;
const MAX_ANGULAR_SPEED = 40;
const MAX_POSITION = 1e5;
const CONTACT_BAUMGARTE = 0.2;
const JOINT_BAUMGARTE = 0.15;
const LIMIT_BAUMGARTE = 0.2;
const CONTACT_SLOP = 0.004;
const SPECULATIVE_DISTANCE = 0.01;
const TOUCH_DISTANCE = 0.004;
const MAX_CORRECTION_SPEED = 2;
const MAX_JOINT_ERROR = 0.2;
const POSITION_ITERATIONS = 2;
const LINEAR_DAMPING = 0.05;
const ANGULAR_DAMPING = 0.2;
const POINT_SPACING = 0.12;
const MAX_IMPULSE = 1e4;

/** Clamp that maps NaN to the in-range value closest to zero. */
export function clamp(value: number, lo: number, hi: number): number {
  if (Number.isNaN(value)) return Math.min(hi, Math.max(lo, 0));
  return value < lo ? lo : value > hi ? hi : value;
}

/** Returns `value` if finite, otherwise `fallback`. */
export function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Wrap an angle into `[-π, π]`. */
export function wrapAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  else if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function rotate(angle: number, lx: number, ly: number): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: c * lx - s * ly, y: s * lx + c * ly };
}

/** Local point of a body → world point. */
export function localToWorld(body: RigidBody, lx: number, ly: number): Vec2 {
  const r = rotate(body.angle, lx, ly);
  return { x: body.x + r.x, y: body.y + r.y };
}

/** World point → body local point. */
export function worldToLocal(body: RigidBody, wx: number, wy: number): Vec2 {
  return rotate(-body.angle, wx - body.x, wy - body.y);
}

interface Box {
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

function bodyBoxes(body: RigidBody): Box[] {
  return [{ cx: 0, cy: 0, halfW: body.halfW, halfH: body.halfH }, ...body.fixtures];
}

function boxPerimeterPoints(box: Box): Vec2[] {
  const pts: Vec2[] = [];
  const nx = Math.max(1, Math.ceil((box.halfW * 2) / POINT_SPACING));
  const ny = Math.max(1, Math.ceil((box.halfH * 2) / POINT_SPACING));
  for (let i = 0; i <= nx; i += 1) {
    const x = box.cx - box.halfW + (2 * box.halfW * i) / nx;
    pts.push({ x, y: box.cy - box.halfH }, { x, y: box.cy + box.halfH });
  }
  for (let j = 1; j < ny; j += 1) {
    const y = box.cy - box.halfH + (2 * box.halfH * j) / ny;
    pts.push({ x: box.cx - box.halfW, y }, { x: box.cx + box.halfW, y });
  }
  return pts;
}

function boxCorners(box: Box): Vec2[] {
  return [
    { x: box.cx - box.halfW, y: box.cy - box.halfH },
    { x: box.cx + box.halfW, y: box.cy - box.halfH },
    { x: box.cx + box.halfW, y: box.cy + box.halfH },
    { x: box.cx - box.halfW, y: box.cy + box.halfH },
  ];
}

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
    recoveries: 0,
  };
}

export function addBody(world: PhysicsWorld, def: BodyDef): RigidBody {
  const shape = def.shape ?? 'box';
  const mass = Math.max(1e-3, finite(def.mass, 1));
  const halfW = Math.max(1e-3, finite(def.halfW, 0.1));
  const halfH = shape === 'circle' ? halfW : Math.max(1e-3, finite(def.halfH, 0.1));
  const inertia = shape === 'circle' ? 0.5 * mass * halfW * halfW : (mass * (4 * halfW * halfW + 4 * halfH * halfH)) / 12;
  const fixtures = def.fixtures ?? [];
  const localPoints =
    shape === 'circle'
      ? [{ x: 0, y: 0 }]
      : bodyBoxes({ halfW, halfH, fixtures } as RigidBody).flatMap((b) => boxPerimeterPoints(b));
  const body: RigidBody = {
    id: def.id,
    index: world.bodies.length,
    mass,
    invMass: 1 / mass,
    inertia,
    invInertia: 1 / inertia,
    x: finite(def.x),
    y: finite(def.y),
    angle: finite(def.angle ?? 0),
    vx: 0,
    vy: 0,
    omega: 0,
    halfW,
    halfH,
    shape,
    role: def.role,
    friction: clamp(finite(def.friction ?? 0.8, 0.8), 0, 4),
    restitution: clamp(finite(def.restitution ?? 0.02, 0), 0, 1),
    collidesWithTerrain: def.collidesWithTerrain ?? true,
    groundContact: false,
    bodyContact: false,
    fixtures,
    localPoints,
  };
  world.bodies.push(body);
  return body;
}

/** Relative joint angle (angleB - angleA - refAngle) wrapped to [-π, π]. */
export function jointAngle(world: PhysicsWorld, joint: RevoluteJoint): number {
  const a = world.bodies[joint.bodyA];
  const b = world.bodies[joint.bodyB];
  return wrapAngle(b.angle - a.angle - joint.refAngle);
}

export function addJoint(world: PhysicsWorld, def: JointDef): RevoluteJoint {
  const a = world.bodies[def.bodyA];
  const b = world.bodies[def.bodyB];
  const minAngle = Math.min(def.minAngle, def.maxAngle);
  const maxAngle = Math.max(def.minAngle, def.maxAngle);
  const restAngle = clamp(def.restAngle ?? (minAngle + maxAngle) / 2, minAngle, maxAngle);
  const joint: RevoluteJoint = {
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
  world.joints.push(joint);
  joint.angle = jointAngle(world, joint);
  return joint;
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

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

interface Contact {
  key: number;
  /** Body index pushing (-1 = static terrain). */
  a: number;
  b: number;
  px: number;
  py: number;
  nx: number;
  ny: number;
  depth: number;
  rAx: number;
  rAy: number;
  rBx: number;
  rBy: number;
  massN: number;
  massT: number;
  friction: number;
  targetVn: number;
  accN: number;
  accT: number;
}

function makeContact(
  world: PhysicsWorld,
  key: number,
  a: RigidBody | null,
  b: RigidBody,
  px: number,
  py: number,
  nx: number,
  ny: number,
  depth: number,
  friction: number,
  restitution: number,
  h: number,
): Contact {
  const rAx = a ? px - a.x : 0;
  const rAy = a ? py - a.y : 0;
  const rBx = px - b.x;
  const rBy = py - b.y;
  const invMA = a ? a.invMass : 0;
  const invIA = a ? a.invInertia : 0;
  const rnA = rAx * ny - rAy * nx;
  const rnB = rBx * ny - rBy * nx;
  const tx = ny;
  const ty = -nx;
  const rtA = rAx * ty - rAy * tx;
  const rtB = rBx * ty - rBy * tx;
  const kN = invMA + b.invMass + invIA * rnA * rnA + b.invInertia * rnB * rnB;
  const kT = invMA + b.invMass + invIA * rtA * rtA + b.invInertia * rtB * rtB;

  // Relative normal velocity at the contact (for restitution).
  const vax = a ? a.vx - a.omega * rAy : 0;
  const vay = a ? a.vy + a.omega * rAx : 0;
  const vn = (b.vx - b.omega * rBy - vax) * nx + (b.vy + b.omega * rBx - vay) * ny;

  let targetVn: number;
  if (depth < 0) {
    // Speculative: allow closing exactly the remaining gap this substep.
    targetVn = depth / h;
  } else {
    targetVn = Math.min((CONTACT_BAUMGARTE * Math.max(0, depth - CONTACT_SLOP)) / h, MAX_CORRECTION_SPEED);
  }
  if (vn < -1) targetVn = Math.max(targetVn, -restitution * vn);

  const cached = world.contactCache.get(key);
  return {
    key,
    a: a ? a.index : -1,
    b: b.index,
    px,
    py,
    nx,
    ny,
    depth,
    rAx,
    rAy,
    rBx,
    rBy,
    massN: kN > 0 ? 1 / kN : 0,
    massT: kT > 0 ? 1 / kT : 0,
    friction,
    targetVn,
    accN: cached ? cached[0] : 0,
    accT: cached ? clamp(cached[1], -friction * cached[0], friction * cached[0]) : 0,
  };
}

function collectTerrainContacts(world: PhysicsWorld, h: number, out: Contact[]): void {
  const terrain = world.terrain;
  for (const body of world.bodies) {
    if (!body.collidesWithTerrain) continue;
    if (body.shape === 'circle') {
      const ground = terrain.getHeight(body.x);
      const n = terrain.getNormal(body.x);
      const depth = (ground - body.y) * n.ny + body.halfW;
      if (depth > -SPECULATIVE_DISTANCE) {
        const px = body.x - n.nx * body.halfW;
        const py = body.y - n.ny * body.halfW;
        out.push(makeContact(world, body.index * 1000, null, body, px, py, n.nx, n.ny, depth, body.friction, body.restitution, h));
      }
      continue;
    }
    const c = Math.cos(body.angle);
    const s = Math.sin(body.angle);
    for (let i = 0; i < body.localPoints.length; i += 1) {
      const lp = body.localPoints[i];
      const px = body.x + c * lp.x - s * lp.y;
      const py = body.y + s * lp.x + c * lp.y;
      const ground = terrain.getHeight(px);
      if (ground - py < -SPECULATIVE_DISTANCE * 2) continue;
      const n = terrain.getNormal(px);
      const depth = (ground - py) * n.ny;
      if (depth <= -SPECULATIVE_DISTANCE) continue;
      out.push(makeContact(world, body.index * 1000 + i, null, body, px, py, n.nx, n.ny, depth, body.friction, body.restitution, h));
    }
  }
}

/**
 * Oriented box/corner contacts between two bodies (each body may own several boxes).
 * Points of B inside A's boxes push B out along A's nearest face; points of A inside
 * B's boxes push B away along the inverse of B's nearest face.
 */
function collectPairContacts(world: PhysicsWorld, pairIndex: number, h: number, out: Contact[]): void {
  const [ia, ib] = world.collisionPairs[pairIndex];
  const A = world.bodies[ia];
  const B = world.bodies[ib];
  if (!A || !B || A.shape !== 'box' || B.shape !== 'box') return;
  const friction = Math.sqrt(A.friction * B.friction);
  const restitution = Math.max(A.restitution, B.restitution);
  const boxesA = bodyBoxes(A);
  const boxesB = bodyBoxes(B);
  const base = 1_000_000 + pairIndex * 100_000;

  const test = (owner: RigidBody, other: RigidBody, otherBoxes: Box[], points: Vec2[], dir: 0 | 1): void => {
    // `owner` owns the points; `other` owns the boxes.
    const c = Math.cos(owner.angle);
    const s = Math.sin(owner.angle);
    for (let p = 0; p < points.length; p += 1) {
      const lp = points[p];
      const wx = owner.x + c * lp.x - s * lp.y;
      const wy = owner.y + s * lp.x + c * lp.y;
      const local = worldToLocal(other, wx, wy);
      for (let k = 0; k < otherBoxes.length; k += 1) {
        const box = otherBoxes[k];
        const dx = local.x - box.cx;
        const dy = local.y - box.cy;
        const penX = box.halfW - Math.abs(dx);
        const penY = box.halfH - Math.abs(dy);
        if (penX <= 0 || penY <= 0) continue;
        // Outward face normal of `other` box at the nearest face (local frame).
        let lnx = 0;
        let lny = 0;
        let depth: number;
        if (penY <= penX) {
          lny = dy >= 0 ? 1 : -1;
          depth = penY;
        } else {
          lnx = dx >= 0 ? 1 : -1;
          depth = penX;
        }
        const wn = rotate(other.angle, lnx, lny);
        // Normal always points from A (pusher) to B (pushed).
        const nx = dir === 0 ? wn.x : -wn.x;
        const ny = dir === 0 ? wn.y : -wn.y;
        const key = base + dir * 50_000 + k * 1000 + p;
        out.push(makeContact(world, key, A, B, wx, wy, nx, ny, depth, friction, restitution, h));
      }
    }
  };

  // Points of B inside A's boxes.
  test(B, A, boxesA, B.localPoints, 0);
  // Corners of A's boxes inside B.
  test(A, B, boxesB, boxesA.flatMap((b) => boxCorners(b)), 1);
}

function applyImpulse(body: RigidBody | null, sign: number, px: number, py: number, rx: number, ry: number): void {
  if (!body) return;
  body.vx += sign * body.invMass * px;
  body.vy += sign * body.invMass * py;
  body.omega += sign * body.invInertia * (rx * py - ry * px);
}

function solveContact(world: PhysicsWorld, c: Contact): void {
  const A = c.a >= 0 ? world.bodies[c.a] : null;
  const B = world.bodies[c.b];
  const tx = c.ny;
  const ty = -c.nx;

  const relVel = (): Vec2 => {
    const vax = A ? A.vx - A.omega * c.rAy : 0;
    const vay = A ? A.vy + A.omega * c.rAx : 0;
    return { x: B.vx - B.omega * c.rBy - vax, y: B.vy + B.omega * c.rBx - vay };
  };

  // Friction first (uses previous normal impulse bound).
  let v = relVel();
  const vt = v.x * tx + v.y * ty;
  const maxT = c.friction * c.accN;
  const oldT = c.accT;
  c.accT = clamp(oldT - c.massT * vt, -maxT, maxT);
  const dT = c.accT - oldT;
  applyImpulse(A, -1, dT * tx, dT * ty, c.rAx, c.rAy);
  applyImpulse(B, 1, dT * tx, dT * ty, c.rBx, c.rBy);

  // Normal (non-penetration).
  v = relVel();
  const vn = v.x * c.nx + v.y * c.ny;
  const oldN = c.accN;
  c.accN = clamp(oldN + c.massN * (c.targetVn - vn), 0, MAX_IMPULSE);
  const dN = c.accN - oldN;
  applyImpulse(A, -1, dN * c.nx, dN * c.ny, c.rAx, c.rAy);
  applyImpulse(B, 1, dN * c.nx, dN * c.ny, c.rBx, c.rBy);
}

// ---------------------------------------------------------------------------
// Joints
// ---------------------------------------------------------------------------

interface JointCache {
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

function prepareJoint(world: PhysicsWorld, j: RevoluteJoint, h: number): JointCache {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const rA = rotate(A.angle, j.localAnchorA.x, j.localAnchorA.y);
  const rB = rotate(B.angle, j.localAnchorB.x, j.localAnchorB.y);
  const cx = clamp(B.x + rB.x - (A.x + rA.x), -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
  const cy = clamp(B.y + rB.y - (A.y + rA.y), -MAX_JOINT_ERROR, MAX_JOINT_ERROR);
  const iSum = A.invInertia + B.invInertia;
  const angle = jointAngle(world, j);

  // Implicit PD motor as a soft angular constraint (unconditionally stable).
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

function limitBias(C: number, h: number): number {
  return C > 0 ? C / h : Math.max((LIMIT_BAUMGARTE * C) / h, -MAX_CORRECTION_SPEED * 4);
}

function solveJoint(world: PhysicsWorld, j: RevoluteJoint, jc: JointCache, h: number): void {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const iA = A.invInertia;
  const iB = B.invInertia;

  // PD motor.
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

  // Point-to-point constraint.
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

function warmStartJoint(world: PhysicsWorld, j: RevoluteJoint, jc: JointCache): void {
  const A = world.bodies[j.bodyA];
  const B = world.bodies[j.bodyB];
  const ang = j.motorImpulse + j.lowerImpulse - j.upperImpulse;
  A.omega -= A.invInertia * ang;
  B.omega += B.invInertia * ang;
  applyImpulse(A, -1, j.impulseX, j.impulseY, jc.rAx, jc.rAy);
  applyImpulse(B, 1, j.impulseX, j.impulseY, jc.rBx, jc.rBy);
}

/** Non-linear Gauss-Seidel projection removing residual joint drift. */
function projectJointPositions(world: PhysicsWorld): void {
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

// ---------------------------------------------------------------------------
// Stepping
// ---------------------------------------------------------------------------

function bodyIsFinite(b: RigidBody): boolean {
  return (
    Number.isFinite(b.x) &&
    Number.isFinite(b.y) &&
    Number.isFinite(b.angle) &&
    Number.isFinite(b.vx) &&
    Number.isFinite(b.vy) &&
    Number.isFinite(b.omega) &&
    Math.abs(b.x) < MAX_POSITION &&
    Math.abs(b.y) < MAX_POSITION
  );
}

function substep(world: PhysicsWorld, h: number, recordForces: boolean): void {
  const bodies = world.bodies;
  const snapshot = bodies.map((b) => [b.x, b.y, b.angle, b.vx, b.vy, b.omega] as const);

  // 1. External forces + damping.
  const linDamp = 1 / (1 + h * LINEAR_DAMPING);
  const angDamp = 1 / (1 + h * ANGULAR_DAMPING);
  for (const b of bodies) {
    b.vy -= world.gravity * h;
    b.vx *= linDamp;
    b.vy *= linDamp;
    b.omega *= angDamp;
  }

  // 2. Contacts.
  const contacts: Contact[] = [];
  collectTerrainContacts(world, h, contacts);
  const terrainContactCount = contacts.length;
  for (let p = 0; p < world.collisionPairs.length; p += 1) collectPairContacts(world, p, h, contacts);

  // 3. Prepare + warm start.
  const jointCaches = world.joints.map((j) => prepareJoint(world, j, h));
  world.joints.forEach((j, i) => warmStartJoint(world, j, jointCaches[i]));
  for (const c of contacts) {
    const A = c.a >= 0 ? bodies[c.a] : null;
    const B = bodies[c.b];
    const ix = c.accN * c.nx + c.accT * c.ny;
    const iy = c.accN * c.ny - c.accT * c.nx;
    applyImpulse(A, -1, ix, iy, c.rAx, c.rAy);
    applyImpulse(B, 1, ix, iy, c.rBx, c.rBy);
  }

  // 4. Sequential impulse iterations.
  for (let it = 0; it < world.iterations; it += 1) {
    for (let i = 0; i < world.joints.length; i += 1) solveJoint(world, world.joints[i], jointCaches[i], h);
    for (const c of contacts) solveContact(world, c);
  }

  // 5. Clamp velocities and integrate positions.
  for (const b of bodies) {
    b.vx = clamp(b.vx, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
    b.vy = clamp(b.vy, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
    b.omega = clamp(b.omega, -MAX_ANGULAR_SPEED, MAX_ANGULAR_SPEED);
    b.x += b.vx * h;
    b.y += b.vy * h;
    b.angle += b.omega * h;
  }
  projectJointPositions(world);

  // 6. NaN guard: roll back the whole substep if anything went non-finite.
  if (!bodies.every(bodyIsFinite)) {
    bodies.forEach((b, i) => {
      const s = snapshot[i];
      b.x = finite(s[0]);
      b.y = finite(s[1]);
      b.angle = finite(s[2]);
      b.vx = 0;
      b.vy = 0;
      b.omega = 0;
    });
    for (const j of world.joints) {
      j.impulseX = 0;
      j.impulseY = 0;
      j.motorImpulse = 0;
      j.lowerImpulse = 0;
      j.upperImpulse = 0;
    }
    world.contactCache.clear();
    world.recoveries += 1;
    return;
  }
  for (const b of bodies) b.angle = wrapAngle(b.angle);

  // 7. Persist warm-start impulses + contact telemetry.
  world.contactCache.clear();
  for (const c of contacts) {
    if (c.accN > 0 && Number.isFinite(c.accN) && Number.isFinite(c.accT)) world.contactCache.set(c.key, [c.accN, c.accT]);
  }
  for (const j of world.joints) {
    if (!Number.isFinite(j.impulseX) || !Number.isFinite(j.impulseY)) {
      j.impulseX = 0;
      j.impulseY = 0;
    }
    j.motorImpulse = finite(j.motorImpulse);
    j.lowerImpulse = finite(j.lowerImpulse);
    j.upperImpulse = finite(j.upperImpulse);
  }

  if (recordForces) {
    for (const b of bodies) {
      b.groundContact = false;
      b.bodyContact = false;
    }
    world.groundForces = [];
    for (let i = 0; i < contacts.length; i += 1) {
      const c = contacts[i];
      const touching = c.accN > 1e-6 || c.depth > -TOUCH_DISTANCE;
      if (!touching) continue;
      if (i < terrainContactCount) {
        bodies[c.b].groundContact = true;
        if (c.accN > 1e-6) {
          const tx = c.ny;
          const ty = -c.nx;
          world.groundForces.push({
            x: c.px,
            y: c.py,
            fx: finite((c.accN * c.nx + c.accT * tx) / h),
            fy: finite((c.accN * c.ny + c.accT * ty) / h),
          });
        }
      } else {
        bodies[c.b].bodyContact = true;
        if (c.a >= 0) bodies[c.a].bodyContact = true;
      }
    }
  }
}

/**
 * Advance the world by one frame (`dt` defaults to 1/60s, split into 1/120s substeps).
 */
export function stepWorld(world: PhysicsWorld, dt = FRAME_DT): void {
  const frameDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : FRAME_DT;
  const n = clamp(Math.round(frameDt / SUBSTEP_DT), 1, 12);
  const h = frameDt / n;
  for (let i = 0; i < n; i += 1) substep(world, h, i === n - 1);
  for (const j of world.joints) {
    const A = world.bodies[j.bodyA];
    const B = world.bodies[j.bodyB];
    j.angle = jointAngle(world, j);
    j.angularVelocity = finite(B.omega - A.omega);
    j.torque = finite(j.motorImpulse / h);
    const anchor = localToWorld(A, j.localAnchorA.x, j.localAnchorA.y);
    j.anchorX = anchor.x;
    j.anchorY = anchor.y;
  }
  world.time += frameDt;
  world.frameCount += 1;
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
