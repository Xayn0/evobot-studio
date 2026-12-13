import { bodyBoxes, boxCorners, worldToLocal, type Box, type RigidBody } from './body';
import { SPECULATIVE_DISTANCE } from './constants';
import { rotate, type Vec2 } from './math';
import type { PhysicsWorld } from './world';

/**
 * Narrow-phase collision detection. Produces purely geometric contact points; turning them into
 * solver constraints (effective masses, bias velocities, warm starting) happens in `contact.ts`.
 *
 * Two kinds of contact exist:
 * 1. Body ↔ terrain heightfield: every terrain probe point of a box (corners + edge samples) is
 *    tested against the height function and its local normal.
 * 2. Body ↔ body, only for explicitly registered pairs (robots never self-collide): oriented
 *    box/point tests in both directions, using the nearest face of the penetrated box as normal.
 */

export interface ContactPoint {
  /** Stable id used to look up warm-start impulses from the previous substep. */
  key: number;
  /** Body index that pushes (-1 = static terrain). */
  a: number;
  /** Body index that is pushed. */
  b: number;
  /** World-space contact point. */
  px: number;
  py: number;
  /** Unit normal pointing from A towards B. */
  nx: number;
  ny: number;
  /** Penetration depth along the normal (m); negative = separated (speculative contact). */
  depth: number;
  friction: number;
  restitution: number;
}

/** Key layout: terrain contacts use `body * 1000 + point`; pair contacts start at 1e6. */
const PAIR_KEY_BASE = 1_000_000;
const PAIR_KEY_STRIDE = 100_000;
const PAIR_KEY_DIRECTION = 50_000;

/** Contacts between every terrain-colliding body and the heightfield. */
export function collectTerrainContacts(world: PhysicsWorld, out: ContactPoint[]): void {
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
        out.push({
          key: body.index * 1000,
          a: -1,
          b: body.index,
          px,
          py,
          nx: n.nx,
          ny: n.ny,
          depth,
          friction: body.friction,
          restitution: body.restitution,
        });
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
      // Cheap vertical reject before sampling the normal.
      if (ground - py < -SPECULATIVE_DISTANCE * 2) continue;
      const n = terrain.getNormal(px);
      // Vertical gap projected onto the surface normal ≈ signed distance for gentle slopes.
      const depth = (ground - py) * n.ny;
      if (depth <= -SPECULATIVE_DISTANCE) continue;
      out.push({
        key: body.index * 1000 + i,
        a: -1,
        b: body.index,
        px,
        py,
        nx: n.nx,
        ny: n.ny,
        depth,
        friction: body.friction,
        restitution: body.restitution,
      });
    }
  }
}

/**
 * Oriented box/corner contacts between the two bodies of `world.collisionPairs[pairIndex]`
 * (each body may own several boxes). Probe points of B inside A's boxes push B out along A's
 * nearest face; corners of A inside B's boxes push B away along the inverse of B's nearest face.
 */
export function collectPairContacts(world: PhysicsWorld, pairIndex: number, out: ContactPoint[]): void {
  const [ia, ib] = world.collisionPairs[pairIndex];
  const A = world.bodies[ia];
  const B = world.bodies[ib];
  if (!A || !B || A.shape !== 'box' || B.shape !== 'box') return;
  // Geometric mean friction, max restitution (the usual combination rules).
  const friction = Math.sqrt(A.friction * B.friction);
  const restitution = Math.max(A.restitution, B.restitution);
  const boxesA = bodyBoxes(A);
  const boxesB = bodyBoxes(B);
  const base = PAIR_KEY_BASE + pairIndex * PAIR_KEY_STRIDE;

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
        out.push({
          key: base + dir * PAIR_KEY_DIRECTION + k * 1000 + p,
          a: A.index,
          b: B.index,
          px: wx,
          py: wy,
          nx,
          ny,
          depth,
          friction,
          restitution,
        });
      }
    }
  };

  // Points of B inside A's boxes.
  test(B, A, boxesA, B.localPoints, 0);
  // Corners of A's boxes inside B.
  test(A, B, boxesB, boxesA.flatMap((b) => boxCorners(b)), 1);
}
