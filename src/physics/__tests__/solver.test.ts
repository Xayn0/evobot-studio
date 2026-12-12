import { describe, expect, it } from 'vitest';
import {
  CONTACT_SLOP,
  addBody,
  addJoint,
  createTerrain,
  createWorld,
  localToWorld,
  setJointActions,
  stepWorld,
  type PhysicsWorld,
  type RigidBody,
  type TerrainProfile,
} from '../index';
import { LINEAR_DAMPING } from '../constants';

/**
 * Unit tests for the rigid-body solver itself, on hand-built worlds (no robots, no ML).
 * Each test compares against a closed-form result or a conservation law.
 */

const G = 9.81;
const FPS = 60;
const flat = createTerrain('flat', 1, 1);

/** Infinite inclined plane rising towards +x at angle `theta`. */
function inclinedPlane(theta: number): TerrainProfile {
  const t = Math.tan(theta);
  return {
    id: 'flat',
    curriculumLevel: 1,
    getHeight: (x) => x * t,
    getNormal: () => ({ nx: -Math.sin(theta), ny: Math.cos(theta) }),
    samplePoints: () => [],
  };
}

function run(world: PhysicsWorld, frames: number, each?: (frame: number) => void): void {
  for (let i = 0; i < frames; i += 1) {
    stepWorld(world);
    each?.(i);
  }
}

function kineticEnergy(bodies: RigidBody[]): number {
  return bodies.reduce((s, b) => s + 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy) + 0.5 * b.inertia * b.omega * b.omega, 0);
}

/** Two boxes floating in zero gravity, hinged at (0.3, 5). */
function hingedPair(world: PhysicsWorld, limits: [number, number], motor?: { maxTorque: number; kp: number; kd: number }) {
  const a = addBody(world, { id: 'a', role: 'torso', x: 0, y: 5, halfW: 0.3, halfH: 0.1, mass: 3, collidesWithTerrain: false });
  const b = addBody(world, { id: 'b', role: 'thigh', x: 0.5, y: 5, halfW: 0.2, halfH: 0.05, mass: 1, collidesWithTerrain: false });
  const joint = addJoint(world, {
    id: 'hinge',
    bodyA: a.index,
    bodyB: b.index,
    anchorX: 0.3,
    anchorY: 5,
    minAngle: limits[0],
    maxAngle: limits[1],
    maxTorque: motor?.maxTorque ?? 0,
    kp: motor?.kp ?? 0,
    kd: motor?.kd ?? 0,
    restAngle: 0,
  });
  return { a, b, joint };
}

describe('resting contact', () => {
  it('settles a dropped box: no drift, no spin, penetration within the slop, normal force = m·g', () => {
    const world = createWorld(flat, G);
    const box = addBody(world, { id: 'box', role: 'torso', x: 0, y: 0.3, halfW: 0.3, halfH: 0.1, mass: 2, restitution: 0 });
    let maxPenetration = 0;
    run(world, 5 * FPS, (i) => {
      if (i > 2 * FPS) maxPenetration = Math.max(maxPenetration, box.halfH - box.y);
    });

    expect(Math.hypot(box.vx, box.vy)).toBeLessThan(1e-9);
    expect(Math.abs(box.omega)).toBeLessThan(1e-9);
    expect(Math.abs(box.x)).toBeLessThan(1e-6);
    expect(Math.abs(box.angle)).toBeLessThan(1e-6);
    // Baumgarte stops correcting inside the slop, so the box rests slightly inside the ground.
    expect(maxPenetration).toBeGreaterThan(0);
    expect(maxPenetration).toBeLessThanOrEqual(CONTACT_SLOP + 1e-6);

    const fy = world.groundForces.reduce((s, f) => s + f.fy, 0);
    const fx = world.groundForces.reduce((s, f) => s + f.fx, 0);
    expect(fy).toBeCloseTo(box.mass * G, 1);
    expect(Math.abs(fx)).toBeLessThan(1e-6);
    expect(box.groundContact).toBe(true);
  });

  it('keeps a crate resting on a box through a registered body/body pair', () => {
    const world = createWorld(flat, G);
    const base = addBody(world, { id: 'base', role: 'torso', x: 0, y: 0.101, halfW: 0.5, halfH: 0.1, mass: 1, restitution: 0 });
    const top = addBody(world, {
      id: 'top',
      role: 'cargo',
      x: 0,
      y: 0.302,
      halfW: 0.15,
      halfH: 0.1,
      mass: 1,
      restitution: 0,
      collidesWithTerrain: false,
    });
    world.collisionPairs.push([base.index, top.index]);
    run(world, 5 * FPS);

    const gap = top.y - top.halfH - (base.y + base.halfH);
    expect(gap).toBeLessThan(0);
    expect(gap).toBeGreaterThanOrEqual(-(CONTACT_SLOP + 1e-6));
    expect(Math.abs(top.vy)).toBeLessThan(1e-9);
    expect(top.bodyContact).toBe(true);
    // The ground carries both boxes.
    const fy = world.groundForces.reduce((s, f) => s + f.fy, 0);
    expect(fy).toBeCloseTo((base.mass + top.mass) * G, 1);
  });

  it('warm starting removes the jitter of a heavy box on a light one', () => {
    const settle = (warmStarting: boolean) => {
      const world = createWorld(flat, G);
      world.warmStarting = warmStarting;
      const base = addBody(world, { id: 'base', role: 'torso', x: 0, y: 0.101, halfW: 0.5, halfH: 0.1, mass: 1, restitution: 0 });
      const top = addBody(world, {
        id: 'top',
        role: 'cargo',
        x: 0,
        y: 0.302,
        halfW: 0.15,
        halfH: 0.1,
        mass: 10,
        restitution: 0,
        collidesWithTerrain: false,
      });
      world.collisionPairs.push([base.index, top.index]);
      let jitter = 0;
      let groundPenetration = 0;
      run(world, 5 * FPS, (i) => {
        if (i < 2 * FPS) return;
        jitter = Math.max(jitter, Math.abs(top.vy));
        groundPenetration = Math.max(groundPenetration, base.halfH - base.y);
      });
      return { jitter, groundPenetration };
    };
    const warm = settle(true);
    const cold = settle(false);
    expect(warm.jitter).toBeLessThan(1e-9);
    expect(cold.jitter).toBeGreaterThan(1e-3);
    expect(warm.groundPenetration).toBeLessThan(CONTACT_SLOP);
    expect(cold.groundPenetration).toBeGreaterThan(2 * warm.groundPenetration);
  });
});

describe('Coulomb friction', () => {
  /** Places a box flush on a slope, lets contacts form, then measures the next `seconds`. */
  const onSlope = (degrees: number, mu: number, seconds = 1) => {
    const theta = (degrees * Math.PI) / 180;
    const world = createWorld(inclinedPlane(theta), G);
    const halfH = 0.05;
    const x0 = 1;
    const box = addBody(world, {
      id: 'box',
      role: 'torso',
      x: x0,
      y: x0 * Math.tan(theta) + halfH / Math.cos(theta) + 0.001,
      angle: theta,
      halfW: 0.15,
      halfH,
      mass: 1,
      friction: mu,
      restitution: 0,
    });
    const along = () => box.vx * Math.cos(theta) + box.vy * Math.sin(theta);
    run(world, 30);
    const t0 = world.time;
    const v0 = along();
    const s0 = { x: box.x, y: box.y };
    let maxRatio = 0;
    let totalRatio = 0;
    run(world, Math.round(seconds * FPS), () => {
      let sumN = 0;
      let sumT = 0;
      for (const [normal, tangent] of world.contactCache.values()) {
        maxRatio = Math.max(maxRatio, Math.abs(tangent) / normal);
        sumN += normal;
        sumT += tangent;
      }
      totalRatio = Math.abs(sumT) / sumN;
    });
    return { theta, t0, t1: world.time, v0, v1: along(), moved: Math.hypot(box.x - s0.x, box.y - s0.y), maxRatio, totalRatio, box };
  };

  it('holds a box still when tan(θ) < μ (static friction)', () => {
    const r = onSlope(20, 0.6);
    expect(r.moved).toBeLessThan(1e-9);
    expect(Math.abs(r.v1)).toBeLessThan(1e-9);
    // In total the contacts need exactly |F_t| / |F_n| = tan(20°) ≈ 0.364 …
    expect(r.totalRatio).toBeCloseTo(Math.tan(r.theta), 6);
    // … and every individual contact stays strictly inside its cone.
    expect(r.maxRatio).toBeLessThan(0.6);
  });

  it.each([
    [30, 0.3],
    [35, 0.5],
    [30, 0],
  ])('slides down a %i° slope with μ = %f at a = g(sin θ − μ cos θ)', (degrees, mu) => {
    const r = onSlope(degrees, mu);
    // Velocity along +x (uphill) after implicit linear damping c: v' = a(1 − e^{−c t}) / c.
    const a = -G * (Math.sin(r.theta) - mu * Math.cos(r.theta));
    const c = LINEAR_DAMPING;
    const expectedDv = (a / c) * (Math.exp(-c * r.t0) - Math.exp(-c * r.t1)) * Math.exp(c * r.t0);
    const decayedV0 = r.v0 * Math.exp(-c * (r.t1 - r.t0));
    expect(r.v1 - decayedV0).toBeCloseTo(expectedDv, 2);
    expect(Math.abs(r.box.angle - r.theta)).toBeLessThan(1e-4); // slides, does not tumble
    // Kinetic friction saturates the cone |λt| ≤ μ·λn and never exceeds it.
    if (mu > 0) expect(r.maxRatio).toBeCloseTo(mu, 6);
    expect(r.maxRatio).toBeLessThanOrEqual(mu + 1e-9);
  });
});

describe('restitution and energy', () => {
  it.each([0, 0.5, 0.8])('bounces back with ≈ e·v (e = %f)', (e) => {
    const world = createWorld(flat, G);
    const box = addBody(world, { id: 'box', role: 'torso', x: 0, y: 1.1, halfW: 0.1, halfH: 0.1, mass: 1, restitution: e });
    let impact = 0;
    let rebound = 0;
    run(world, 2 * FPS, () => {
      impact = Math.min(impact, box.vy);
      if (impact < -3) rebound = Math.max(rebound, box.vy);
    });
    expect(impact).toBeCloseTo(-Math.sqrt(2 * G * 1), 0);
    expect(rebound / -impact).toBeCloseTo(e, 1);
  });

  it('never gains mechanical energy overall when an inelastic, spinning box lands', () => {
    const world = createWorld(flat, G);
    const box = addBody(world, { id: 'box', role: 'torso', x: 0, y: 1, angle: 0.4, halfW: 0.2, halfH: 0.1, mass: 1, restitution: 0 });
    box.vx = 1;
    box.omega = 2;
    const energy = () => kineticEnergy([box]) + box.mass * G * box.y;
    const e0 = energy();
    let peak = e0;
    let prev = e0;
    let largestStepGain = 0;
    run(world, 5 * FPS, () => {
      const e = energy();
      peak = Math.max(peak, e);
      largestStepGain = Math.max(largestStepGain, e - prev);
      prev = e;
    });
    expect(peak).toBeLessThanOrEqual(e0 + 1e-9);
    // Position correction can add a little energy in a single frame, but never more than 1 %.
    expect(largestStepGain).toBeLessThan(0.01 * e0);
    // At rest only the potential energy of the flat-lying box (y ≈ halfH − slop) remains.
    expect(prev).toBeCloseTo(box.mass * G * box.halfH, 1);
  });
});

describe('revolute joints', () => {
  it('conserves linear momentum (up to uniform damping) and never adds kinetic energy in free flight', () => {
    const world = createWorld(flat, 0);
    const { a, b, joint } = hingedPair(world, [-3, 3]);
    a.vx = 0.5;
    a.vy = 0.2;
    b.vy = 2;
    b.omega = 3;
    const momentum = () => [a.mass * a.vx + b.mass * b.vx, a.mass * a.vy + b.mass * b.vy];
    const p0 = momentum();
    let prevKe = kineticEnergy([a, b]);
    let keGain = 0;
    let maxAnchorGap = 0;
    const frames = 4 * FPS;
    run(world, frames, () => {
      const ke = kineticEnergy([a, b]);
      keGain = Math.max(keGain, ke - prevKe);
      prevKe = ke;
      const pa = localToWorld(a, joint.localAnchorA.x, joint.localAnchorA.y);
      const pb = localToWorld(b, joint.localAnchorB.x, joint.localAnchorB.y);
      maxAnchorGap = Math.max(maxAnchorGap, Math.hypot(pa.x - pb.x, pa.y - pb.y));
    });

    // Joint impulses are equal and opposite, so only the implicit damping v ← v/(1 + h·c) changes P.
    const damping = Math.pow(1 / (1 + (1 / 120) * LINEAR_DAMPING), frames * 2);
    const p = momentum();
    expect(p[0]).toBeCloseTo(p0[0] * damping, 10);
    expect(p[1]).toBeCloseTo(p0[1] * damping, 10);
    expect(keGain).toBeLessThanOrEqual(1e-12);
    expect(maxAnchorGap).toBeLessThan(1e-4);
  });

  it('enforces angle limits against fast spins in both directions', () => {
    const world = createWorld(flat, 0);
    const { a, b, joint } = hingedPair(world, [-0.4, 0.3]);
    b.omega = 15;
    a.omega = -5;
    let max = -Infinity;
    let min = Infinity;
    run(world, 2 * FPS, (i) => {
      if (i === FPS) b.omega = -20;
      max = Math.max(max, joint.angle);
      min = Math.min(min, joint.angle);
    });
    expect(max).toBeLessThanOrEqual(0.3 + 1e-3);
    expect(min).toBeGreaterThanOrEqual(-0.4 - 1e-3);
    // Both limits were actually reached.
    expect(max).toBeGreaterThan(0.29);
    expect(min).toBeLessThan(-0.39);
  });

  it('drives the PD motor to its target without exceeding the torque limit', () => {
    const world = createWorld(flat, 0);
    const { joint } = hingedPair(world, [-1, 1], { maxTorque: 5, kp: 100, kd: 4 });
    setJointActions(world, [0.5]);
    expect(joint.targetAngle).toBeCloseTo(0.5, 12);
    let peakTorque = 0;
    run(world, 3 * FPS, () => {
      peakTorque = Math.max(peakTorque, Math.abs(joint.torque));
    });
    expect(joint.angle).toBeCloseTo(0.5, 3);
    expect(peakTorque).toBeLessThanOrEqual(5 + 1e-9);
    expect(peakTorque).toBeCloseTo(5, 6); // saturated while accelerating
  });

  it('maps actions onto the asymmetric range around the rest angle and clamps garbage', () => {
    const world = createWorld(flat, 0);
    const { joint } = hingedPair(world, [-0.4, 1.2]);
    setJointActions(world, [1]);
    expect(joint.targetAngle).toBeCloseTo(1.2, 12);
    setJointActions(world, [-1]);
    expect(joint.targetAngle).toBeCloseTo(-0.4, 12);
    setJointActions(world, [-0.5]);
    expect(joint.targetAngle).toBeCloseTo(-0.2, 12);
    setJointActions(world, [Number.NaN]);
    expect(joint.targetAngle).toBe(0);
    setJointActions(world, [Number.POSITIVE_INFINITY]);
    expect(joint.targetAngle).toBe(0);
  });
});

describe('robustness', () => {
  it('sanitises a NaN velocity through the velocity clamp without a rollback', () => {
    const world = createWorld(flat, G);
    const box = addBody(world, { id: 'box', role: 'torso', x: 0.25, y: 0.5, halfW: 0.1, halfH: 0.1, mass: 1 });
    run(world, 5);
    box.vx = Number.NaN;
    box.omega = Number.POSITIVE_INFINITY;
    stepWorld(world);
    expect(world.recoveries).toBe(0);
    expect(box.vx).toBe(0);
    expect(Number.isFinite(box.omega)).toBe(true);
    expect([box.x, box.y, box.angle].every(Number.isFinite)).toBe(true);
  });

  it('rolls a substep back and zeroes velocities when a position becomes non-finite', () => {
    const world = createWorld(flat, G);
    const box = addBody(world, { id: 'box', role: 'torso', x: 0.25, y: 0.5, halfW: 0.1, halfH: 0.1, mass: 1 });
    run(world, 5);
    const before = { y: box.y, angle: box.angle, vy: box.vy };
    expect(before.vy).toBeLessThan(-0.5);
    box.x = Number.NaN;
    stepWorld(world);
    // First substep: rolled back, the NaN coordinate replaced by 0 and all motion stopped.
    // Second substep: an ordinary step from rest (one substep of gravity, implicitly damped).
    expect(world.recoveries).toBe(1);
    expect(box.x).toBe(0);
    expect(box.angle).toBe(before.angle);
    expect(box.vx).toBe(0);
    expect(box.omega).toBe(0);
    expect(box.vy).toBeCloseTo(-G / 120, 3);
    expect(box.y).toBeCloseTo(before.y, 2);
    // The simulation then continues normally.
    run(world, FPS);
    expect(box.y).toBeLessThan(before.y - 0.1);
    expect(world.recoveries).toBe(1);
  });

  it('is bit-for-bit deterministic for identical inputs', () => {
    const build = () => {
      const world = createWorld(flat, G);
      hingedPair(world, [-1, 1], { maxTorque: 20, kp: 120, kd: 4 });
      for (const b of world.bodies) {
        b.y -= 4.7;
        b.collidesWithTerrain = true;
      }
      return world;
    };
    const w1 = build();
    const w2 = build();
    for (let i = 0; i < 240; i += 1) {
      const action = Math.sin(i / 9);
      setJointActions(w1, [action]);
      setJointActions(w2, [action]);
      stepWorld(w1);
      stepWorld(w2);
    }
    expect(w2.bodies.map((b) => [b.x, b.y, b.angle, b.vx, b.vy, b.omega])).toEqual(
      w1.bodies.map((b) => [b.x, b.y, b.angle, b.vx, b.vy, b.omega]),
    );
    expect([...w2.contactCache]).toEqual([...w1.contactCache]);
  });
});
