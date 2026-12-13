/**
 * Time stepping and solver tuning constants.
 *
 * Units are SI throughout: metres, kilograms, seconds, radians, newtons.
 * See `docs/PHYSICS.md` for how each constant enters the solver.
 */

/** Simulation frame length (s). The environment and the renderer both advance in these frames. */
export const FRAME_DT = 1 / 60;
/** Each frame is split into this many solver substeps. */
export const SUBSTEPS_PER_FRAME = 2;
/** Substep length h (s). */
export const SUBSTEP_DT = FRAME_DT / SUBSTEPS_PER_FRAME;
/** Sequential-impulse (projected Gauss-Seidel) velocity iterations per substep. */
export const SOLVER_ITERATIONS = 10;
/** Non-linear Gauss-Seidel position iterations for joint drift per substep. */
export const POSITION_ITERATIONS = 2;

/** Per-axis linear velocity clamp (m/s). */
export const MAX_LINEAR_SPEED = 25;
/** Angular velocity clamp (rad/s). */
export const MAX_ANGULAR_SPEED = 40;
/** Any body further than this from the origin (m) is treated as an explosion and rolled back. */
export const MAX_POSITION = 1e5;
/** Upper bound for any accumulated impulse (N·s). */
export const MAX_IMPULSE = 1e4;

/** Baumgarte factor β for contact penetration. */
export const CONTACT_BAUMGARTE = 0.2;
/** Baumgarte factor β for the revolute point-to-point constraint. */
export const JOINT_BAUMGARTE = 0.15;
/** Baumgarte factor β for violated joint angle limits. */
export const LIMIT_BAUMGARTE = 0.2;
/** Penetration (m) that is tolerated without position correction, to avoid jitter. */
export const CONTACT_SLOP = 0.004;
/** Contacts are created up to this separation (m) and solved speculatively. */
export const SPECULATIVE_DISTANCE = 0.01;
/** Separation (m) below which a contact counts as "touching" for sensors. */
export const TOUCH_DISTANCE = 0.004;
/** Cap on the Baumgarte correction velocity (m/s). */
export const MAX_CORRECTION_SPEED = 2;
/** Joint position error (m, per axis) is clamped to this before it feeds the bias. */
export const MAX_JOINT_ERROR = 0.2;
/** Restitution only applies when the approach speed exceeds this (m/s). */
export const RESTITUTION_THRESHOLD = 1;

/** Linear velocity damping rate (1/s), applied implicitly: v ← v / (1 + h·c). */
export const LINEAR_DAMPING = 0.05;
/** Angular velocity damping rate (1/s), applied implicitly. */
export const ANGULAR_DAMPING = 0.2;

/** Spacing (m) of terrain probe points along box edges. */
export const POINT_SPACING = 0.12;
