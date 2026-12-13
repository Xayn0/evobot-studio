# The physics engine

EvoBot Studio does not use Box2D, Matter.js, Rapier or any other physics library. The robots are
simulated by a small 2D rigid-body engine written for this project in `src/physics/`
(about 1,200 lines of TypeScript, not counting the robot blueprints and the terrain generator). This document
explains what it computes and why, using the same names as the code.

The design follows Erin Catto's *sequential impulses* approach as presented in his GDC talks and in
Box2D-lite. Nothing here is new; the point of the project was to implement it from the equations,
make it robust enough for millions of random-policy rollouts during neuroevolution, and test it
against closed-form results.

## Contents

1. [Conventions](#1-conventions)
2. [Bodies](#2-bodies)
3. [Time stepping](#3-time-stepping)
4. [Collision detection](#4-collision-detection)
5. [Sequential impulses](#5-sequential-impulses)
6. [Contacts: non-penetration, friction, restitution](#6-contacts)
7. [Baumgarte stabilisation and speculative contacts](#7-baumgarte-stabilisation-and-speculative-contacts)
8. [Warm starting](#8-warm-starting)
9. [Revolute joints: anchor, limits, PD motor](#9-revolute-joints)
10. [Robustness: clamps and NaN rollback](#10-robustness)
11. [What the tests check](#11-what-the-tests-check)
12. [Limitations](#12-limitations)
13. [References](#13-references)

| File | Responsibility |
| --- | --- |
| `math.ts` | `clamp` (NaN-safe), `finite`, `wrapAngle`, `rotate` |
| `constants.ts` | time step, iteration counts, Baumgarte factors, slop, clamps |
| `body.ts` | `RigidBody`, fixtures, inertia, `applyImpulse` |
| `collision.ts` | narrow phase: terrain probe points, box/box points |
| `contact.ts` | `prepareContact`, `warmStartContact`, `solveContact` |
| `joint.ts` | `prepareJoint`, `warmStartJoint`, `solveJoint`, `projectJointPositions` |
| `solver.ts` | `stepWorld`: substeps, iteration loop, NaN rollback, force telemetry |
| `world.ts` | `createWorld`, `addBody`, `addJoint`, `applyPoke`, state snapshots |
| `terrain.ts` | procedural heightfields `y = h(x)` with normals |
| `robots.ts` | robot blueprints, sensors, reward, termination (the "environment") |

## 1. Conventions

SI units everywhere (m, kg, s, rad, N). `+x` points forward, `+y` points up, angles are
counter-clockwise. The 2D cross product of vectors is the scalar `a × b = a.x·b.y − a.y·b.x`, and
the cross product of a scalar angular velocity with a vector is `ω × r = (−ω·r.y, ω·r.x)`.
The velocity of a point at lever arm `r` from a body's centre of mass is therefore

```
v_p = v + ω × r = (vx − ω·ry, vy + ω·rx)
```

which is exactly the expression that appears throughout `contact.ts` and `joint.ts`.

## 2. Bodies

Every body is dynamic (there are no static bodies; the terrain is the only static object) and is a
box with half extents `halfW × halfH`, or optionally a circle (`body.ts`, `createBody`).
Rotational inertia about the centre of mass:

```
box:    I = m·((2·halfW)² + (2·halfH)²) / 12
circle: I = m·r² / 2
```

A body may own *fixtures*: extra boxes welded to it in its local frame, for example the biped's
foot soles or the carrier's cradle lips. Fixtures add collision geometry but not mass.

Applying an impulse `P` at lever arm `r` changes the velocities by

```
Δv = P / m        Δω = (r × P) / I
```

(`applyImpulse`). Every solver step below is built out of this one operation.

## 3. Time stepping

`stepWorld(world, dt = 1/60)` splits the frame into `n = round(dt / (1/120))` substeps of length
`h` (normally 2 × 1/120 s). One substep (`solver.ts`, `substep`) is:

1. **Forces.** `v.y ← v.y − g·h`, then implicit damping `v ← v / (1 + h·c)` with
   `c = 0.05 s⁻¹` (linear) and `0.2 s⁻¹` (angular). The implicit form can never flip the sign of a
   velocity, whatever `h` is.
2. **Collision detection** produces contact points (section 4) which are turned into contact
   constraints with lever arms, effective masses and target velocities (section 6).
3. **Prepare joints** (section 9) and **warm start** contacts and joints (section 8).
4. **Velocity iterations:** 10 Gauss-Seidel sweeps; each sweep solves every joint, then every
   contact.
5. **Integrate positions:** clamp velocities, then `x ← x + h·v`, `θ ← θ + h·ω`. Because the new
   velocity is used, this is *semi-implicit* (symplectic) Euler, which does not pump energy into
   oscillators the way explicit Euler does. Then two passes of joint position projection.
6. **NaN guard** (section 10).
7. **Store** the accumulated contact impulses for the next substep and, on the last substep of the
   frame, record contact flags and ground reaction forces `F = λ / h` for sensors and drawing.

Substepping (two small steps instead of one large one) is a cheap way to make the joint chains
stiffer: the linearisation error of every constraint shrinks with `h`, and the implicit PD motors in
section 9 can use higher gains without going soft.

## 4. Collision detection

There is no broad phase. Two kinds of contact exist (`collision.ts`):

**Body against terrain.** At construction each box gets *probe points*: its corners plus points
along every edge with spacing ≤ `POINT_SPACING = 0.12 m` (fixtures included). Each substep, every
probe point `p` is transformed to world space and compared with the heightfield:

```
depth = (h(p.x) − p.y) · n.y        n = terrain normal at p.x
```

For a plane this is exactly the signed distance along the normal (the vertical gap times `cos` of
the slope). A contact is created when `depth > −SPECULATIVE_DISTANCE` (1 cm), i.e. slightly
*before* the point touches.

**Body against body.** Robots never collide with themselves. Pairs that should collide are
registered explicitly in `world.collisionPairs` (the carrier's cradle and its crate). For a pair
`(A, B)` the narrow phase tests probe points of B against each box of A, and the corners of A's
boxes against each box of B, in the box's local frame. For a point inside a box with penetrations
`penX = halfW − |dx|` and `penY = halfH − |dy|`, the smaller one selects the nearest face, whose
outward normal becomes the contact normal and whose penetration becomes the depth. Normals are
oriented from A to B. Friction is combined as `√(μA·μB)`, restitution as `max(eA, eB)`.

Every contact gets a stable integer `key` (body index and probe point index, or pair, direction,
box and point index), which is what makes warm starting possible.

## 5. Sequential impulses

A constraint is written as a function of positions `C(x) = 0` (equality) or `C(x) ≥ 0`
(inequality). Differentiating gives a velocity constraint

```
Ċ = J·v = 0
```

where `J` is the Jacobian and `v` stacks the velocities of the two bodies. An impulse along the
constraint direction, `P = Jᵀ·λ`, changes the velocities by `M⁻¹·Jᵀ·λ`. Requiring the constraint
to hold afterwards gives the impulse magnitude

```
λ = −m_eff · (J·v + b)        m_eff = 1 / (J·M⁻¹·Jᵀ)
```

where `b` is a bias velocity (section 7). Solving each constraint in isolation, applying its
impulse immediately and sweeping over all constraints several times is a projected Gauss-Seidel
iteration on the coupled system; Catto calls it *sequential impulses*.

Two details make it converge to the right answer for inequality constraints:

* **Accumulated impulses.** The clamp is applied to the *total* impulse of the substep, not to
  each increment: `λ_acc ← clamp(λ_acc + Δλ, lo, hi)`, and only the difference is applied. An
  individual iteration may therefore pull back part of an earlier push, which is required for
  convergence, while the total never violates the constraint (a contact never pulls).
* **Warm starting** (section 8) starts `λ_acc` from the previous solution.

For a single point with normal `n` and lever arms `rA`, `rB`, the effective mass reduces to

```
1 / m_eff = 1/mA + 1/mB + (rA × n)²/IA + (rB × n)²/IB
```

which is `kN` in `prepareContact` (and `kT` with the tangent instead of the normal).

## 6. Contacts

Each contact has two rows (`contact.ts`). With `t = (n.y, −n.x)` and `v_rel` the relative velocity
of the contact point (B minus A):

**Friction** (solved first):

```
vt     = v_rel · t
λt_acc ← clamp(λt_acc − mT·vt, −μ·λn_acc, +μ·λn_acc)
```

**Non-penetration:**

```
vn     = v_rel · n
λn_acc ← clamp(λn_acc + mN·(v_target − vn), 0, MAX_IMPULSE)
```

The friction clamp is the **Coulomb cone**, which in 2D is the segment `|λt| ≤ μ·λn`. It uses the
normal impulse of the previous iteration (Box2D-lite does the same); as the iteration converges
the bound converges with it. The friction tests check that a box on an inclined plane stays put
when `tan θ < μ`, slides with acceleration `g·(sin θ − μ·cos θ)` otherwise, and that no contact
ever leaves the cone.

**Restitution.** If the contact approaches faster than 1 m/s at the start of the substep
(`vn < −1`), the target becomes at least `−e·vn`, so the body leaves with `e` times its approach
speed. The threshold avoids micro-bounces of resting bodies.

## 7. Baumgarte stabilisation and speculative contacts

Solving `Ċ = 0` only stops errors from growing; it does not remove penetration that already
exists (from discretisation, from large time steps, or from motors pushing a foot into the
ground). Baumgarte stabilisation feeds a fraction of the position error back into the velocity
target:

```
v_target = min( (β/h)·max(0, depth − slop),  MAX_CORRECTION_SPEED )
```

with `β = 0.2` (`CONTACT_BAUMGARTE`), `slop = 4 mm` (`CONTACT_SLOP`) and a 2 m/s cap. The slop
lets resting bodies sink a few millimetres into the ground without being corrected, which is what
removes jitter; the resting-contact test checks that a settled box sits strictly inside
`(0, slop]`. The cap prevents deep penetrations from launching bodies.

Baumgarte is known to add energy (the push-out velocity is real velocity). The energy test bounds
it: total mechanical energy of a landing box never exceeds the initial energy, and no single frame
gains more than 1 %.

For points that are *not yet* touching (`depth < 0`) the contact is **speculative**:
`v_target = depth / h`, which allows the point to approach by exactly the remaining gap during this
substep and no further. A falling body therefore stops at the surface instead of first penetrating
and then being pushed out, without any explicit time-of-impact computation.

## 8. Warm starting

Joint chains and stacked contacts are coupled: the correct impulse for one depends on all others,
and 10 Gauss-Seidel sweeps are not enough to propagate that information from scratch every substep.
Because the configuration hardly changes between substeps, the previous solution is an excellent
initial guess. After each substep the solver stores `(λn_acc, λt_acc)` per contact key in
`world.contactCache`; the next substep loads them (the friction part re-clamped to the stored
normal impulse) and applies them before the first iteration. Joints keep their accumulated
impulses on the joint itself.

`world.warmStarting = false` disables this. With the default 10 iterations, a 10 kg crate on a
1 kg box then keeps jittering at about 3 cm/s and the stack sinks several times deeper into the
ground, while with warm starting it is at rest to machine precision (test *warm starting removes the jitter of a
heavy box on a light one*).

## 9. Revolute joints

A joint (`joint.ts`) connects anchor points fixed in the two bodies' local frames. It contributes
three groups of rows, solved in this order every iteration:

**PD motor (soft constraint).** The policy outputs an action in `[−1, 1]` that `setJointActions`
maps to a target angle: 0 is the rest pose, ±1 reach the joint limits. The joint then behaves like
a spring-damper `τ = −kp·(θ − θ*) − kd·ω`, integrated *implicitly* so that stiff gains stay stable.
Writing the implicit Euler step for the relative angular velocity and solving for the impulse gives
a constraint of the same shape as the rigid ones, plus a softness term (Catto, *Soft Constraints*,
GDC 2011):

```
γ = 1 / (h·(kd + h·kp))          β = h·kp / (kd + h·kp)
λ = −(1 / (1/IA + 1/IB + γ)) · (Ċ + (β/h)·(θ − θ*) + γ·λ_acc)
λ_acc clamped to ±maxTorque·h
```

`γ` turns the rigid constraint into a spring, `β/h` is the spring's pull towards the target, and the
torque clamp models a motor with limited strength. The reported joint torque is `λ_acc / h`; the
motor test checks that it saturates at exactly `maxTorque` and never exceeds it.

**Angle limits.** Two one-sided rows, `C_lower = θ − θ_min ≥ 0` and `C_upper = θ_max − θ ≥ 0`,
each with an accumulated impulse clamped to `≥ 0`. While inside the range they are speculative
(`bias = C/h`, the limit may be approached by exactly the remaining angle); once violated they get
a Baumgarte bias (`β = 0.2`). Inactive limits therefore cost nothing but prevent fast swings from
tunnelling through the stop. The limit test spins a joint at 15–20 rad/s into both stops and checks
that the angle never exceeds the limit by more than 1 mrad.

**Point-to-point constraint.** `C = (xB + rB) − (xA + rA) = 0` is a 2D vector constraint, so its
effective mass is a 2×2 matrix

```
K = (1/mA + 1/mB)·I₂ + (1/IA)·[ rA.y²   −rA.x·rA.y ; −rA.x·rA.y  rA.x² ] + (same for B)
```

and `K·P = −(Ċ + β/h·C)` is solved directly with Cramer's rule (`k11`, `k12`, `k22`, `det` in
`solveJoint`) with `β = 0.15`. Solving both axes together instead of one after the other makes long
leg chains noticeably less springy.

**Position projection.** After integration, `projectJointPositions` runs two non-linear
Gauss-Seidel passes that move the bodies directly (not their velocities) to close remaining anchor
gaps, with 0.8 under-relaxation. Because this changes positions only, it removes drift without
adding kinetic energy; the free-flight test confirms that a spinning hinged pair never gains
kinetic energy and its anchors stay within 0.1 mm.

## 10. Robustness

Neuroevolution evaluates thousands of random networks, many of which command bang-bang torques.
The engine is defensive:

* `clamp` maps NaN to the in-range value closest to zero, and all inputs (`addBody`, actions,
  pokes, `dt`) are sanitised.
* Velocities are clamped to 25 m/s per axis and 40 rad/s, impulses to 10⁴ N·s, joint position
  errors to 0.2 m before they feed a bias.
* **NaN rollback:** each substep snapshots positions and velocities first. If any body ends the
  substep with a non-finite value or further than 10⁵ m from the origin, the substep is undone:
  positions restored, velocities, joint impulses and the contact cache zeroed, and
  `world.recoveries` incremented. The environment tests run 1,200 random and sinusoidal steps on
  every robot × terrain combination, plus 5,000 bang-bang steps with injected NaN / infinite
  actions and random pokes per robot, and require every reported number to be finite.
* The step is fully deterministic: no randomness, no time-dependent state, iteration order fixed by
  body and contact indices. Two worlds fed the same inputs agree bit for bit, which is what makes
  evolved controllers replayable.

## 11. What the tests check

`src/physics/__tests__/solver.test.ts` builds worlds by hand (no robots, no learning):

| Test | Compared against |
| --- | --- |
| Box dropped on flat ground | rest with `‖v‖ < 1e−9`, penetration in `(0, slop]`, `ΣF_y = m·g` |
| Crate on box (pair contact) | gap within slop, ground carries `(m₁ + m₂)·g` |
| Warm vs cold start | jitter `< 1e−9` m/s warm, `> 1e−3` cold |
| Box on 20° slope, μ = 0.6 | no motion; `ΣF_t / ΣF_n = tan 20°` to 6 digits |
| Box on 30°/35° slopes | `a = g(sin θ − μ cos θ)` including implicit damping, cone saturated |
| Bounce, e ∈ {0, 0.5, 0.8} | rebound / impact speed ≈ e |
| Inelastic landing | energy never above `E₀`, per-frame gain < 1 % |
| Hinged pair in zero g | momentum = `P₀·(1 + h·c)^−n` to 10 digits, no kinetic-energy gain |
| Fast spin into limits | angle within 1 mrad of both limits |
| PD motor | reaches target, torque saturates at `maxTorque` and never exceeds it |
| NaN velocity / NaN position | sanitised by clamp / rolled back, simulation continues |
| Two identical worlds | bit-identical state and contact cache |

`src/physics/__tests__/physics.test.ts` covers the robot environments on top: sensor and joint
counts, standing stability, 1,200-step finite-state checks for every robot × terrain, determinism
across resets, gravity response, push recovery, falls and the carrier's crate.

## 12. Limitations

* **No broad phase and no general body/body collision.** Only terrain contacts and explicitly
  registered pairs exist; limbs pass through each other. That is fine for the robots here, but it
  is not a general-purpose engine.
* **Point-sampled terrain contact.** Boxes touch the terrain only at their probe points (≤ 12 cm
  apart). A terrain feature narrower than that could slip between two points, and the depth formula
  `(h(x) − y)·n.y` is exact for planes but only approximate on strongly curved ground.
* **Box/box only through point-in-box tests**, no circle/box pairs, and no proper clipping of
  contact manifolds (each penetrating probe point becomes one contact).
* **Large mass ratios converge slowly.** A 30:1 heavy-on-light stack still jitters with 10
  iterations, the usual weakness of Gauss-Seidel solvers.
* **Baumgarte adds energy** during deep penetration recovery (bounded and tested, but present).
  Box2D v3 replaced it with soft constraints plus relaxation iterations; that would be the next
  improvement.
* **Speculative margin, not continuous collision detection.** Bodies are capped at 25 m/s and the
  speculative distance is 1 cm, which is enough for walking robots but not for bullets.
* No sleeping, islands or parallelism; cost grows linearly with probe points and joints. A 10 s
  episode (600 frames) takes roughly 15–60 ms depending on the robot on a laptop CPU, i.e. 10–40×
  faster than real time, which bounds how many rollouts the in-browser trainer can afford.

## 13. References

* Erin Catto, *Iterative Dynamics with Temporal Coherence*, Game Developers Conference 2005.
  Sequential impulses, accumulated impulses, warm starting.
* Erin Catto, *Fast and Simple Physics using Sequential Impulses*, GDC 2006, and the accompanying
  Box2D-lite source. Contact solver structure and friction ordering used here.
* Erin Catto, *Modeling and Solving Constraints*, GDC 2009. Jacobians, effective mass, revolute
  joint derivation.
* Erin Catto, *Soft Constraints: Reinventing the Spring*, GDC 2011. The `γ`/`β` soft-constraint
  form used for the PD motors.
* J. Baumgarte, *Stabilization of constraints and integrals of motion in dynamical systems*,
  Computer Methods in Applied Mechanics and Engineering 1(1), 1972.
* Erin Catto's talks and slides are available at <https://box2d.org/publications/>.
