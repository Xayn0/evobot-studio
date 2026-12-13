import { isBodyFinite, localToWorld } from './body';
import { collectPairContacts, collectTerrainContacts, type ContactPoint } from './collision';
import {
  ANGULAR_DAMPING,
  FRAME_DT,
  LINEAR_DAMPING,
  MAX_ANGULAR_SPEED,
  MAX_LINEAR_SPEED,
  SUBSTEP_DT,
  TOUCH_DISTANCE,
} from './constants';
import { prepareContact, solveContact, warmStartContact, type Contact } from './contact';
import {
  jointAngle,
  prepareJoint,
  projectJointPositions,
  resetJointImpulses,
  solveJoint,
  warmStartJoint,
} from './joint';
import { clamp, finite, wrapAngle } from './math';
import type { PhysicsWorld } from './world';

/**
 * Time stepping: a semi-implicit (symplectic) Euler integrator wrapped around a sequential-impulse
 * velocity solver, in the style of Box2D-lite.
 *
 * One substep of length h:
 *   1. v ← v + h·g, then implicit damping.
 *   2. Narrow phase → contact points; prepare contact + joint constraints for this h.
 *   3. Warm start: re-apply last substep's accumulated impulses.
 *   4. `world.iterations` Gauss-Seidel sweeps over all joint rows then all contact rows.
 *   5. Clamp velocities, x ← x + h·v, then project joint anchors back together.
 *   6. If anything became non-finite, restore the pre-substep positions and zero all velocities
 *      and caches (the "NaN rollback").
 *   7. Store accumulated contact impulses for the next substep and record ground reaction forces.
 */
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
  const points: ContactPoint[] = [];
  collectTerrainContacts(world, points);
  const terrainContactCount = points.length;
  for (let p = 0; p < world.collisionPairs.length; p += 1) collectPairContacts(world, p, points);
  const contacts: Contact[] = points.map((point) => prepareContact(world, point, h));

  // 3. Prepare + warm start.
  const jointCaches = world.joints.map((j) => prepareJoint(world, j, h));
  if (!world.warmStarting) {
    for (const j of world.joints) resetJointImpulses(j);
    for (const c of contacts) {
      c.accN = 0;
      c.accT = 0;
    }
  }
  world.joints.forEach((j, i) => warmStartJoint(world, j, jointCaches[i]));
  for (const c of contacts) warmStartContact(world, c);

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
  if (!bodies.every(isBodyFinite)) {
    bodies.forEach((b, i) => {
      const s = snapshot[i];
      b.x = finite(s[0]);
      b.y = finite(s[1]);
      b.angle = finite(s[2]);
      b.vx = 0;
      b.vy = 0;
      b.omega = 0;
    });
    for (const j of world.joints) resetJointImpulses(j);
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

  if (recordForces) recordContactTelemetry(world, contacts, terrainContactCount, h);
}

/** Updates per-body contact flags and the ground reaction forces (F = λ/h) for sensors and drawing. */
function recordContactTelemetry(world: PhysicsWorld, contacts: Contact[], terrainContactCount: number, h: number): void {
  const bodies = world.bodies;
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

/**
 * Advance the world by one frame (`dt` defaults to 1/60 s, split into 1/120 s substeps).
 * Non-finite or non-positive `dt` falls back to {@link FRAME_DT}; `dt` is capped at 0.1 s.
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
