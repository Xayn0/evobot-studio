import type { BodyPartState, JointState, RobotFrame } from '../types/sim';

/**
 * Shortest-arc linear interpolation between two angles in radians.
 * Ensures limbs never spin 360° across the ±π discontinuity.
 */
export function lerpAngle(a: number, b: number, alpha: number): number {
  const t = Math.min(1, Math.max(0, alpha));
  let delta = (b - a) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  else if (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Maximum torso jump (meters) still treated as continuous motion rather than a reset. */
const MAX_CONTINUOUS_JUMP_M = 2.5;

/**
 * Interpolates rigid-body poses (`x, y, angle`) and joint anchors (`anchorX, anchorY, angle, torque`)
 * between `prev` and `curr` by `alpha = accumulator / FRAME_DT` for butter-smooth 60/120/144Hz rendering.
 */
export function interpolateRobotFrame(
  prev: RobotFrame | null,
  curr: RobotFrame | null,
  alpha: number,
): RobotFrame | null {
  if (!curr) return null;
  const t = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
  if (
    !prev ||
    t >= 0.999 ||
    prev.bodies.length !== curr.bodies.length ||
    prev.joints.length !== curr.joints.length ||
    Math.abs(curr.torsoX - prev.torsoX) > MAX_CONTINUOUS_JUMP_M ||
    Math.abs(curr.torsoY - prev.torsoY) > MAX_CONTINUOUS_JUMP_M
  ) {
    return curr;
  }

  const bodies: BodyPartState[] = new Array(curr.bodies.length);
  for (let i = 0; i < curr.bodies.length; i++) {
    const a = prev.bodies[i];
    const b = curr.bodies[i];
    bodies[i] = {
      ...b,
      x: lerpNum(a.x, b.x, t),
      y: lerpNum(a.y, b.y, t),
      angle: lerpAngle(a.angle, b.angle, t),
    };
  }

  const joints: JointState[] = new Array(curr.joints.length);
  for (let i = 0; i < curr.joints.length; i++) {
    const a = prev.joints[i];
    const b = curr.joints[i];
    joints[i] = {
      ...b,
      anchorX: lerpNum(a.anchorX, b.anchorX, t),
      anchorY: lerpNum(a.anchorY, b.anchorY, t),
      angle: lerpAngle(a.angle, b.angle, t),
      torque: lerpNum(a.torque, b.torque, t),
    };
  }

  return {
    ...curr,
    time: lerpNum(prev.time, curr.time, t),
    torsoX: lerpNum(prev.torsoX, curr.torsoX, t),
    torsoY: lerpNum(prev.torsoY, curr.torsoY, t),
    torsoAngle: lerpAngle(prev.torsoAngle, curr.torsoAngle, t),
    distance: lerpNum(prev.distance, curr.distance, t),
    bodies,
    joints,
  };
}

/**
 * Interpolates a slice of parallel ghost frames between consecutive physics ticks.
 */
export function interpolateGhostFrames(
  prevGhosts: RobotFrame[],
  currGhosts: RobotFrame[],
  alpha: number,
): RobotFrame[] {
  if (currGhosts.length === 0) return currGhosts;
  const t = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
  if (prevGhosts.length === 0 || t >= 0.999) return currGhosts;
  return currGhosts.map((curr, idx) => interpolateRobotFrame(prevGhosts[idx] ?? null, curr, t) ?? curr);
}
