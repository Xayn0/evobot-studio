# EvoBot Studio — Neural Network & Robotics Physics Training Visualizer

Train real **multi-layer perceptron (MLP) neural networks** inside a deterministic **2D articulated rigid-body physics engine**. EvoBot Studio runs 100% locally in your browser or on an Android phone, and it is built for **YouTube, Instagram Reels, and LinkedIn** AI / physics / robotics showcases.

> **Zero API keys, zero backend.** Physics, forward propagation, neuroevolution, and video capture all run client-side.

## Get it

| | |
| --- | --- |
| **Live website / PWA** | <https://xayn0.github.io/evobot-studio/> |
| **Direct Android `.apk` download** | <https://github.com/Xayn0/evobot-studio/releases/download/latest-apk/EvoBot-Studio-debug.apk> |
| **Latest release page** | <https://github.com/Xayn0/evobot-studio/releases/tag/latest-apk> |
| **Companion project** | **PocketPlay OS** — <https://xayn0.github.io/pocketplay-os/> |

**Android install:** open the `.apk` link on your phone, allow "install from this source" when prompted, and open **EvoBot Studio**. The APK is a debug build produced by GitHub Actions on every push to `main`. On any device you can also open the website and use "Install app" / "Add to Home Screen" for the PWA.

## How it works

### 2D rigid-body solver

Robots are built from rigid boxes (torso, thighs, calves, feet, cargo crate) connected by **revolute joints** with angular limits and motor torque caps. Each fixed-step tick:

1. Applies gravity (Earth, Moon, Mars, Low-G, and Heavy presets) and motor torques from the neural controller.
2. Integrates body velocities and positions.
3. Resolves ground and body contacts, and exposes ground reaction forces for the force-arrow overlay.
4. Iteratively solves joint constraints and limits.

The solver is deterministic for a given seed, so a run can be replayed or compared exactly. Terrain is procedural: **flat, hills, hurdles, stairs, and a curriculum** mode that raises difficulty as training progresses. Physics runs in a Web Worker so the UI stays at 60 fps.

### MLP controller

Each robot is driven by a fully connected MLP with two hidden layers. The default hidden sizes are `12 → 8`. Sensors (joint angles and velocities, torso pose, foot contacts, a phase oscillator, and cargo state) go in, and one torque target per motor comes out. The **Brain** panel draws live node activations and weighted synapses as the champion moves.

### Neuroevolution

Pick the training algorithm live:

- **ES** — OpenAI-style Evolution Strategies: the population is sampled around the current mean and the mean moves along the fitness-weighted gradient estimate.
- **GA (elitist)** — a Genetic Algorithm that keeps the top fraction untouched and refills the rest with mutated offspring.
- **Hybrid adaptive** — combines elitism with ES-style updates and adapts mutation scale and terrain curriculum to progress.

Fitness is shaped by live-adjustable reward weights for distance, staying upright, energy penalty, and cargo stability.

### Four robotics environments

| Environment | Sensors → motors | Challenge |
| --- | --- | --- |
| **Biped Walker** | `16 → 4` | 2-leg dynamic balance and a forward stride |
| **Quadruped Climber** | `24 → 8` | 4-leg gait over hills, hurdles, and stairs |
| **Cargo Carrier** | `28 → 8` | 4-leg robot hauling an independent rigid crate, with cargo position, tilt, and contact as sensors |
| **Pogo Hopper** | `11 → 2` | 1-leg spring-footed parkour jumper learning rhythmic leaps and upright landings |

### Creator Recording Studio

- Framing modes: **Studio**, **9:16 Reels / Shorts**, **16:9 YouTube**, and **1:1 Square** with viewport-clamped distance & `BEST` record markers.
- Overlay toggles for swarm ghosts, brain view, force arrows, trajectory ribbon, HUD, and watermark.
- **1-tap Trained Champions** loads pre-evolved showcase runs (including Gen 1 baseline, intermediate milestones, and high-distance champions) for every robot so Compare and Montage work immediately.
- **PNG Thumbnail export** saves the live arena frame directly as a crisp `.png`, and **Record Video** exports 60fps WebM through the native `MediaRecorder` API.
- **Optional WebAudio robotics SFX** (muted by default; toggle in the header) synthesizes poke, preset-load, turbo-complete, and new-record chimes with zero audio assets.
- **Compare mode** shows early and late generations side by side. **Montage mode** is for quick highlight clips.
- **Poke** pushes the robot mid-stride to show learned recovery reflexes. **Turbo Burst** trains 10 generations quickly.
- **Export / Import brain** saves and loads trained controller genomes as files.
- **Custom raster PWA & Android APK icons** (`public/icon-192.png` and `public/icon-512.png`, rendered from `public/icon.svg` via `node scripts/render-icons.mjs`) are bundled in `manifest.webmanifest` and copied into Android `mipmap-*` resources automatically.

## Development

Requires Node 22+.

```bash
npm install
npm run dev          # Vite dev server
npm run typecheck    # tsc --noEmit
npm test             # Vitest unit tests (physics, ML, simulation)
npm run build        # type-check + production build into dist/
npm run preview      # serve the production build
```

### End-to-end tests

Playwright drives the production build on three viewports: `desktop` (1280×800), `mobile-phone` (390×844), and `android-tablet` (1024×768). The tests check for uncaught errors, canvas rendering, horizontal overflow, training progress, task switching, and Creator Studio framing. Screenshots are written to `e2e/screenshots/`, which is git-ignored.

```bash
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright starts `vite preview` on `http://127.0.0.1:4174` itself, so run `npm run build` first.

### Android (Capacitor)

```bash
npm run build
npx cap add android                   # first time only
node scripts/configure-android.mjs    # app name, dark theme, hardened manifest, icons
npm run cap:sync                      # build + npx cap sync android
cd android && ./gradlew assembleDebug # APK at android/app/build/outputs/apk/debug/
```

`scripts/configure-android.mjs` is idempotent. It sets the app name to *EvoBot Studio*, applies the `#060913` status bar and window background, disables cleartext traffic and backups, keeps the activity resizeable, and requests only the `INTERNET` permission. App id: `dev.xayn0.evobotstudio`.

### CI / CD

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | push, PR | Node 22 → `npm ci` → typecheck → unit tests → build |
| `deploy-pages.yml` | push to `main` | Builds `dist/` and deploys to GitHub Pages |
| `build-apk.yml` | push to `main`, manual | Builds the debug APK, uploads the `EvoBot-Studio-debug-apk` artifact, and updates the `latest-apk` release |

## Project layout

```
src/audio/        Optional synthesized WebAudio robotics SFX
src/physics/      2D rigid-body solver, robot builders, procedural terrain
src/ml/           MLP, PRNG, ES / GA / hybrid trainer, trained presets, genome serialization
src/simulation/   Fixed-step runner, Web Worker and its client
src/types/        Shared task, sensor, and config schema
e2e/              Playwright end-to-end suite
scripts/          Android project configuration & raster PNG icon generator
```
