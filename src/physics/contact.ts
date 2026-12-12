import { applyImpulse, type RigidBody } from './body';
import type { ContactPoint } from './collision';
import {
  CONTACT_BAUMGARTE,
  CONTACT_SLOP,
  MAX_CORRECTION_SPEED,
  MAX_IMPULSE,
  RESTITUTION_THRESHOLD,
} from './constants';
import { clamp, type Vec2 } from './math';
import type { PhysicsWorld } from './world';

/**
 * Contact constraints for the sequential-impulse solver (Catto, "Iterative Dynamics with Temporal
 * Coherence", GDC 2005; "Fast and Simple Physics using Sequential Impulses", GDC 2006).
 *
 * Each contact has a non-penetration row along the normal n and a Coulomb friction row along the
 * tangent t = (n.y, -n.x). Both use accumulated impulses:
 *
 *   λn ← max(0, λn + mN·(v_target − vn))           (normal, never pulls)
 *   λt ← clamp(λt − mT·vt, −μ·λn, μ·λn)              (friction cone, 2D = a segment)
 *
 * with effective masses m = 1 / (1/mA + 1/mB + (rA×n)²/IA + (rB×n)²/IB).
 */
export interface Contact extends ContactPoint {
  /** Lever arms from each centre of mass to the contact point. */
  rAx: number;
  rAy: number;
  rBx: number;
  rBy: number;
  /** Effective mass along the normal / tangent. */
  massN: number;
  massT: number;
  /** Target normal velocity: Baumgarte push-out, speculative approach limit or restitution bounce. */
  targetVn: number;
  /** Accumulated normal / tangent impulses (N·s), warm started from the previous substep. */
  accN: number;
  accT: number;
}

/**
 * Turns a geometric contact point into a solver constraint for a substep of length `h`:
 * computes lever arms, effective masses, the velocity bias, and loads the cached impulses.
 */
export function prepareContact(world: PhysicsWorld, point: ContactPoint, h: number): Contact {
  const a: RigidBody | null = point.a >= 0 ? world.bodies[point.a] : null;
  const b = world.bodies[point.b];
  const { px, py, nx, ny, depth, friction, restitution, key } = point;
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
    // Baumgarte: push out (β/h)·(depth − slop), capped to avoid launching bodies.
    targetVn = Math.min((CONTACT_BAUMGARTE * Math.max(0, depth - CONTACT_SLOP)) / h, MAX_CORRECTION_SPEED);
  }
  if (vn < -RESTITUTION_THRESHOLD) targetVn = Math.max(targetVn, -restitution * vn);

  const cached = world.contactCache.get(key);
  return {
    ...point,
    rAx,
    rAy,
    rBx,
    rBy,
    massN: kN > 0 ? 1 / kN : 0,
    massT: kT > 0 ? 1 / kT : 0,
    targetVn,
    accN: cached ? cached[0] : 0,
    // The cached friction impulse is re-projected onto the cone of the cached normal impulse.
    accT: cached ? clamp(cached[1], -friction * cached[0], friction * cached[0]) : 0,
  };
}

/** Re-applies last substep's accumulated impulses (warm starting). */
export function warmStartContact(world: PhysicsWorld, c: Contact): void {
  const A = c.a >= 0 ? world.bodies[c.a] : null;
  const B = world.bodies[c.b];
  const ix = c.accN * c.nx + c.accT * c.ny;
  const iy = c.accN * c.ny - c.accT * c.nx;
  applyImpulse(A, -1, ix, iy, c.rAx, c.rAy);
  applyImpulse(B, 1, ix, iy, c.rBx, c.rBy);
}

/** One projected Gauss-Seidel update of a contact: friction row first, then the normal row. */
export function solveContact(world: PhysicsWorld, c: Contact): void {
  const A = c.a >= 0 ? world.bodies[c.a] : null;
  const B = world.bodies[c.b];
  const tx = c.ny;
  const ty = -c.nx;

  const relVel = (): Vec2 => {
    const vax = A ? A.vx - A.omega * c.rAy : 0;
    const vay = A ? A.vy + A.omega * c.rAx : 0;
    return { x: B.vx - B.omega * c.rBy - vax, y: B.vy + B.omega * c.rBx - vay };
  };

  // Friction first (bounded by the normal impulse of the previous iteration).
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
