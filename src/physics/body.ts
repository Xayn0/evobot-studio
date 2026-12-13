import type { BodyPartState } from '../types/sim';
import { MAX_POSITION, POINT_SPACING } from './constants';
import { clamp, finite, rotate, type Vec2 } from './math';

/**
 * Rigid bodies and their collision geometry.
 *
 * Every body is a dynamic box (or circle) with its own mass and rotational inertia. Extra boxes
 * ("fixtures", e.g. a foot sole or the carrier's cradle lips) can be welded onto a body; they share
 * its mass properties but add collision geometry.
 */

export type BodyRole = BodyPartState['role'];
export type BodyShape = BodyPartState['shape'];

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

/** Axis-aligned box in a body's local frame. */
export interface Box {
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

/** The body's own box followed by its fixtures, all in body-local coordinates. */
export function bodyBoxes(body: Pick<RigidBody, 'halfW' | 'halfH' | 'fixtures'>): Box[] {
  return [{ cx: 0, cy: 0, halfW: body.halfW, halfH: body.halfH }, ...body.fixtures];
}

/** Corners plus evenly spaced edge points (spacing ≤ {@link POINT_SPACING}) of a box. */
export function boxPerimeterPoints(box: Box): Vec2[] {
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

/** The four corners of a box, counter-clockwise from bottom-left. */
export function boxCorners(box: Box): Vec2[] {
  return [
    { x: box.cx - box.halfW, y: box.cy - box.halfH },
    { x: box.cx + box.halfW, y: box.cy - box.halfH },
    { x: box.cx + box.halfW, y: box.cy + box.halfH },
    { x: box.cx - box.halfW, y: box.cy + box.halfH },
  ];
}

/**
 * Builds a body from a definition, sanitising every input. Box inertia is m(w² + h²)/12 with
 * full extents w = 2·halfW, h = 2·halfH; a circle uses m·r²/2.
 */
export function createBody(def: BodyDef, index: number): RigidBody {
  const shape = def.shape ?? 'box';
  const mass = Math.max(1e-3, finite(def.mass, 1));
  const halfW = Math.max(1e-3, finite(def.halfW, 0.1));
  const halfH = shape === 'circle' ? halfW : Math.max(1e-3, finite(def.halfH, 0.1));
  const inertia = shape === 'circle' ? 0.5 * mass * halfW * halfW : (mass * (4 * halfW * halfW + 4 * halfH * halfH)) / 12;
  const fixtures = def.fixtures ?? [];
  const localPoints =
    shape === 'circle' ? [{ x: 0, y: 0 }] : bodyBoxes({ halfW, halfH, fixtures }).flatMap((b) => boxPerimeterPoints(b));
  return {
    id: def.id,
    index,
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

/**
 * Applies the impulse `sign·(px, py)` at lever arm `(rx, ry)` from the centre of mass:
 * Δv = sign·P/m, Δω = sign·(r × P)/I. A `null` body is static and ignores impulses.
 */
export function applyImpulse(body: RigidBody | null, sign: number, px: number, py: number, rx: number, ry: number): void {
  if (!body) return;
  body.vx += sign * body.invMass * px;
  body.vy += sign * body.invMass * py;
  body.omega += sign * body.invInertia * (rx * py - ry * px);
}

/** True if the body's state is finite and inside the simulation bounds. */
export function isBodyFinite(b: RigidBody): boolean {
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
