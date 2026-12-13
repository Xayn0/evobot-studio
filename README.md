# EvoBot Studio

A 2D rigid-body physics engine written from scratch in TypeScript, plus neuroevolution
(OpenAI-ES, a genetic algorithm and an ES/GA hybrid with a terrain curriculum) that teaches
simulated robots to walk. Everything runs in the browser, with no physics library and no backend.

**Live demo:** <https://xayn0.github.io/evobot-studio/>

![Biped walking in the arena, with the live network panel and training controls](docs/screenshots/overview.png)

| Cargo carrier with a separately simulated crate | Three training algorithms racing the same robot |
| --- | --- |
| ![Quadruped carrier with crate](docs/screenshots/carrier.png) | ![Algorithm race](docs/screenshots/algo-race.png) |

## What it does

* Simulates four articulated robots (biped, quadruped, cargo carrier, one-legged hopper) built
  from rigid boxes, motorised hinge joints and contacts with procedural terrain (flat, hills,
  hurdles, stairs, ramps, gaps, curriculum).
* Controls each robot with a small neural network (a tanh MLP: sensors → 12 → 8 → one target
  angle per joint) and trains the weights with evolution strategies or a genetic algorithm in a
  Web Worker, while the main thread plays back the current champion at 60 Hz.
* Shows what is going on: ground reaction forces, joint torque load, the network's live
  activations and weights, the fitness history per generation, and stored milestone champions you
  can replay or compare side by side.
* Lets you interfere: push the robot (click or drag on the arena), change gravity, terrain, reward
  weights and hyperparameters while it trains, export and import trained networks as JSON.

The physics is the core of the project. The same author's
[mujoco-rl-3d](https://github.com/Xayn0/mujoco-rl-3d) is the 3D counterpart that uses
DeepMind's MuJoCo instead; here the engine itself is hand-written.

## How it works

### Physics engine (`src/physics/`)

A sequential-impulse solver in the style of Erin Catto's Box2D-lite, documented in detail in
**[docs/PHYSICS.md](docs/PHYSICS.md)**. In short:

* **Integration:** semi-implicit Euler, each 1/60 s frame split into two substeps, implicit
  velocity damping.
* **Collision detection:** boxes probe the terrain heightfield at their corners and along their
  edges; explicitly registered body pairs (the carrier's cradle and crate) use oriented
  point-in-box tests. There is no broad phase and robots do not self-collide.
* **Contacts:** non-penetration and **Coulomb friction** rows solved with accumulated, clamped
  impulses (10 projected Gauss-Seidel iterations), restitution above a 1 m/s threshold.
* **Stabilisation:** **Baumgarte** position correction with a 4 mm slop and a capped push-out
  speed, plus speculative contacts that stop bodies at the surface instead of after penetrating.
* **Warm starting:** accumulated impulses are cached per contact key and joint and re-applied at
  the start of the next substep.
* **Revolute joints:** a 2×2 block-solved point constraint, one-sided **angle limits**, and a PD
  motor implemented as an implicit soft constraint with a torque limit; joint drift is removed by
  a position projection pass.
* **Robustness:** NaN-safe clamps on every input, velocity and impulse caps, and a **NaN
  rollback** that restores the last finite state of a substep. The step is deterministic.

The solver is tested against closed-form results rather than snapshots: a resting box carries
exactly `m·g`, a box on an incline holds below `tan θ = μ` and otherwise slides with
`a = g(sin θ − μ cos θ)`, free hinged bodies conserve momentum and never gain kinetic energy,
limits hold under fast spins, motors saturate at their torque limit, and warm starting measurably
removes stacking jitter (`src/physics/__tests__/solver.test.ts`).

### Learning (`src/ml/`)

Each candidate is a flat weight vector for the MLP. One generation evaluates every candidate for
one episode (default 10 s) in the physics engine and scores it with a shaped reward: forward
progress, staying upright, a small alive bonus, an energy penalty on the actions, a fall penalty,
and, for the carrier, keeping the crate in its cradle. Three trainers are available
(`src/ml/trainer.ts`):

* **OpenAI-ES** (Salimans et al., 2017): antithetic Gaussian perturbations around a mean vector,
  centred-rank fitness shaping, and an Adam step (Kingma & Ba, 2015) on the estimated gradient.
  The unperturbed mean is evaluated every generation so the champion reflects the search centre.
* **Elitist GA** (in the spirit of Such et al., 2017): the top fraction survives unchanged, the
  rest are children from tournament selection (size 3), uniform or blend crossover and per-gene
  Gaussian mutation.
* **Hybrid ES + GA with curriculum:** elites, the ES mean, antithetic ES samples and a GA child in
  one population; the terrain difficulty rises by 0.1 when mean or best fitness has improved
  enough relative to where the level started, and drops slightly if performance collapses
  (curriculum learning, Bengio et al., 2009).

Training runs deterministically from a seed, so a run can be reproduced exactly. The pre-trained
champions behind "Trained Champion", "Evolution Story" and "Algo Race" were produced by the same
trainer offline (`scripts/generate-presets.ts`, `scripts/generate-algo-presets.ts`); the test
suite re-runs the "Trained Champion" runs in the current engine and checks they still walk.

### References

* E. Catto, *Iterative Dynamics with Temporal Coherence*, GDC 2005; *Fast and Simple Physics using
  Sequential Impulses*, GDC 2006; *Soft Constraints*, GDC 2011. <https://box2d.org/publications/>
* J. Baumgarte, *Stabilization of constraints and integrals of motion in dynamical systems*, 1972.
* T. Salimans, J. Ho, X. Chen, S. Sidor, I. Sutskever, *Evolution Strategies as a Scalable
  Alternative to Reinforcement Learning*, arXiv:1703.03864, 2017.
* F. P. Such et al., *Deep Neuroevolution: Genetic Algorithms Are a Competitive Alternative for
  Training Deep Neural Networks for Reinforcement Learning*, arXiv:1712.06567, 2017.
* D. P. Kingma, J. Ba, *Adam: A Method for Stochastic Optimization*, ICLR 2015.
* Y. Bengio, J. Louradour, R. Collobert, J. Weston, *Curriculum Learning*, ICML 2009.

## Architecture

```mermaid
flowchart LR
  subgraph Worker["Web Worker"]
    T["EvolutionTrainer<br/>ES / GA / hybrid"] -->|candidate weights| E["Episode evaluator"]
    E -->|fitness| T
  end
  subgraph Physics["src/physics (no dependencies)"]
    R["robots.ts<br/>sensors, reward, termination"] --> S["solver.ts<br/>substeps, impulses, rollback"]
    S --> C["collision.ts / contact.ts"]
    S --> J["joint.ts"]
  end
  E --> R
  T -->|snapshot: champion, population, history| UI["React UI<br/>useTrainerSession"]
  UI --> A["useLiveArena<br/>live swarm at 60 Hz"]
  A --> R
  A --> V["src/render<br/>canvas painters"]
```

Training and playback use the same physics code: the worker evaluates candidates headlessly, and
the UI re-simulates the current champion and a few population members on the main thread for
display, interpolating between physics frames on high-refresh screens.

## Tech stack

TypeScript (strict), React 19, Vite 6, Tailwind CSS 4, Canvas 2D, Web Workers, Vitest,
Playwright, ESLint. Capacitor 7 for the optional Android build. The physics and learning code
(`src/physics`, `src/ml`) has no runtime dependencies.

## Run locally

Requires Node 22 or newer.

```bash
npm install
npm run dev        # http://localhost:5173
```

```bash
npm run build      # type-check + production build into dist/
npm run preview    # serve the production build
```

## Testing

```bash
npm run typecheck
npm run lint
npm test           # Vitest: physics solver, robot environments, trainers, convergence, UI
npm run test:e2e   # Playwright on desktop, phone and tablet viewports (run npm run build first)
```

* `src/physics/__tests__/solver.test.ts`: the solver against closed-form physics (see above).
* `src/physics/__tests__/physics.test.ts`: robot environments, finite state for every robot ×
  terrain under random and bang-bang actions with injected NaN, determinism, falls, the crate.
* `src/ml/__tests__/ml.test.ts`: network, PRNG, ES / GA / hybrid updates, curriculum, brain
  serialisation and import sanitising.
* `src/simulation/__tests__/convergence.test.ts`: short training runs that must improve
  locomotion, and checks that every baked champion still walks in the current engine.
* `e2e/evobot.spec.ts`: boots the production build and fails on any console error, overflow or
  broken canvas.

CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit tests and the build on every push and
pull request.

## Project structure

```
src/physics/     physics engine (see docs/PHYSICS.md), terrain, robot environments
src/ml/          MLP, seeded PRNG, ES / GA / hybrid trainer, baked presets, brain JSON
src/simulation/  episode evaluator, live swarm runner, Web Worker and its client
src/render/      canvas painters for the arena, robots, effects, HUD and network panel
src/hooks/       trainer session, live arena loop, toast, keyed values
src/components/  React components (header, toolbar, arena, network panel, charts, controls)
src/app/         Evolution Story stages
docs/            PHYSICS.md, screenshots
e2e/             Playwright suite
scripts/         preset generators, icon renderer, Android project configuration
```

## Limitations

* The engine is specialised for these robots: no broad phase, no self-collision, only
  box/heightfield and registered box/box contacts, point-sampled terrain contact. See the
  limitations section of [docs/PHYSICS.md](docs/PHYSICS.md).
* Training budgets are small because everything runs in a browser tab: populations of up to 64,
  a single episode per candidate, and networks with a few hundred weights. Policies are therefore
  brittle; a champion evolved on flat ground usually fails on stairs, and results depend on the
  seed.
* Fitness is a hand-shaped reward, and evolution optimises exactly that reward: the gaits that
  come out are effective in the simulator but do not look like natural walking.
* The live view re-simulates the champion on the main thread, so very slow devices may drop
  frames during playback; training itself is in the worker.
* The "Trained Champion" runs are baked into the bundle; the test suite re-checks them, but any
  change to the physics requires regenerating them with the scripts.

## Extras

* **Capture:** PNG snapshots and WebM recording of the arena (MediaRecorder), with optional 9:16,
  16:9 and 1:1 framing and overlays.
* **Sound:** optional synthesised WebAudio effects, muted by default.
* **Android:** the same web build wrapped with Capacitor. A debug APK is built by
  `.github/workflows/build-apk.yml` on every push to `main` and attached to the
  [`latest-apk` release](https://github.com/Xayn0/evobot-studio/releases/tag/latest-apk).
  Local build: `npm run build && npx cap add android && node scripts/configure-android.mjs &&
  npm run cap:sync && (cd android && ./gradlew assembleDebug)`.
* **PWA:** installable from the browser; a small service worker caches the app shell.

## License

[MIT](LICENSE) © 2026 Zayn Alboudi
