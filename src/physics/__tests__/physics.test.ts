import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, TASK_METADATA } from '../../types/sim';
import type { RobotFrame, RobotTaskId, SimConfig, TerrainId } from '../../types/sim';
import {
  PHASE_FREQUENCY,
  createRobotEnvironment,
  createTerrain,
  interpolateGhostFrames,
  interpolateRobotFrame,
  lerpAngle,
  mulberry32,
} from '../index';
import type { RobotEnvironment } from '../index';

const TASKS: RobotTaskId[] = ['biped', 'quadruped', 'carrier', 'hopper'];
const TERRAINS: TerrainId[] = ['flat', 'hills', 'hurdles', 'stairs', 'ramps', 'gaps', 'curriculum'];

function cfg(patch: Partial<SimConfig>): SimConfig {
  return { ...DEFAULT_SIM_CONFIG, episodeSeconds: 120, ...patch };
}

function zeros(task: RobotTaskId): number[] {
  return new Array(TASK_METADATA[task].outputCount).fill(0);
}

function sinusoid(task: RobotTaskId, step: number, amp = 0.8): number[] {
  const t = step / 60;
  return Array.from({ length: TASK_METADATA[task].outputCount }, (_, k) => amp * Math.sin(2 * Math.PI * 1.3 * t + k * 1.7));
}

function frameIsFinite(frame: RobotFrame, reward: number): boolean {
  const nums: number[] = [reward, frame.time, frame.torsoX, frame.torsoY, frame.torsoAngle, frame.distance, frame.fitness];
  for (const b of frame.bodies) nums.push(b.x, b.y, b.angle, b.vx, b.vy, b.omega, b.halfW, b.halfH);
  for (const j of frame.joints) nums.push(j.anchorX, j.anchorY, j.angle, j.angularVelocity, j.torque);
  for (const g of frame.groundForces) nums.push(g.x, g.y, g.fx, g.fy);
  nums.push(...frame.nnInputs, ...frame.nnOutputs);
  return nums.every(Number.isFinite);
}

describe('terrain', () => {
  it('keeps the spawn area level on every terrain and is deterministic per seed', () => {
    for (const id of TERRAINS) {
      const a = createTerrain(id, 1234, 1);
      const b = createTerrain(id, 1234, 1);
      for (let x = -3; x <= 2.5; x += 0.25) expect(a.getHeight(x)).toBe(0);
      for (let x = 0; x < 60; x += 0.37) {
        expect(a.getHeight(x)).toBe(b.getHeight(x));
        const n = a.getNormal(x);
        expect(Math.hypot(n.nx, n.ny)).toBeCloseTo(1, 6);
        expect(n.ny).toBeGreaterThan(0);
      }
    }
  });

  it('generates features after the spawn zone and scales the curriculum', () => {
    const relief = (id: TerrainId, level = 1): number => {
      const t = createTerrain(id, 99, level);
      return Math.max(...t.samplePoints(3, 40, 0.02).map((p) => Math.abs(p.y)));
    };
    expect(relief('flat')).toBe(0);
    expect(relief('hills')).toBeGreaterThan(0.1);
    expect(relief('hurdles')).toBeGreaterThan(0.05);
    expect(relief('stairs')).toBeGreaterThan(0.1);
    expect(relief('ramps')).toBeGreaterThan(0.12);
    expect(relief('gaps')).toBeGreaterThan(0.08);
    expect(relief('curriculum', 0)).toBe(0);
    expect(relief('curriculum', 0.5)).toBeGreaterThan(0);
    expect(relief('curriculum', 0.5)).toBeLessThan(relief('curriculum', 1));
  });

  it('gaps terrain includes recessed drops below 0 and stepped elevated ledges', () => {
    const gaps = createTerrain('gaps', 42, 1);
    const ys = gaps.samplePoints(3, 30, 0.02).map((p) => p.y);
    expect(Math.min(...ys)).toBeLessThan(-0.08);
    expect(Math.max(...ys)).toBeGreaterThan(0.03);
  });
});

describe('frame interpolation', () => {
  it('interpolates angles along the shortest arc across the ±π seam', () => {
    const a = Math.PI - 0.1;
    const b = -Math.PI + 0.1;
    const mid = lerpAngle(a, b, 0.5);
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(1e-6);
    expect(lerpAngle(0, 1, 0.25)).toBeCloseTo(0.25, 6);
  });

  it('interpolates body positions, angles, and joint anchors cleanly and guards reset jumps', () => {
    const env = createRobotEnvironment(cfg({ task: 'biped' }));
    env.reset();
    const f0 = env.step(sinusoid('biped', 0, 0.8)).frame;
    const f1 = env.step(sinusoid('biped', 1, 0.8)).frame;

    const mid = interpolateRobotFrame(f0, f1, 0.5);
    expect(mid).not.toBeNull();
    expect(mid!.torsoX).toBeCloseTo((f0.torsoX + f1.torsoX) / 2, 6);
    expect(mid!.torsoY).toBeCloseTo((f0.torsoY + f1.torsoY) / 2, 6);
    expect(mid!.bodies[0].x).toBeCloseTo((f0.bodies[0].x + f1.bodies[0].x) / 2, 6);
    expect(mid!.joints[0].anchorX).toBeCloseTo((f0.joints[0].anchorX + f1.joints[0].anchorX) / 2, 6);
    expect(mid!.joints[0].anchorY).toBeCloseTo((f0.joints[0].anchorY + f1.joints[0].anchorY) / 2, 6);

    // Reset discontinuity jump (> 2.5m) snaps directly to curr without ghost-stretching
    const jumped = { ...f1, torsoX: f0.torsoX + 6 };
    expect(interpolateRobotFrame(f0, jumped, 0.5)).toBe(jumped);

    // Ghost slice interpolation
    const ghosts = interpolateGhostFrames([f0], [f1], 0.5);
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].torsoX).toBeCloseTo((f0.torsoX + f1.torsoX) / 2, 6);
  });
});

describe('robot environments', () => {
  it.each(TASKS)('%s exposes exact sensor/joint counts matching TASK_METADATA', (task) => {
    const meta = TASK_METADATA[task];
    const env = createRobotEnvironment(cfg({ task }));
    const sensors = env.reset();
    expect(sensors).toHaveLength(meta.inputCount);
    expect(env.getSensors()).toHaveLength(meta.inputCount);
    const { frame } = env.step(zeros(task));
    expect(frame.joints).toHaveLength(meta.outputCount);
    expect(frame.joints.map((j) => j.id)).toEqual(meta.outputLabels);
    expect(frame.nnInputs).toHaveLength(meta.inputCount);
    expect(frame.nnOutputs).toHaveLength(meta.outputCount);
    // Joint indices address the real bodies at the front of the frame body list.
    for (const j of frame.joints) {
      expect(frame.bodies[j.bodyA]).toBeDefined();
      expect(frame.bodies[j.bodyB].role).toMatch(/thigh|calf/);
    }
  });

  it.each(TASKS)('%s stands stably under zero actions and reports ground reaction forces', (task) => {
    const env = createRobotEnvironment(cfg({ task }));
    env.reset();
    let frame!: RobotFrame;
    for (let i = 0; i < 300; i += 1) frame = env.step(zeros(task)).frame;
    expect(frame.alive).toBe(true);
    expect(Math.abs(frame.torsoAngle)).toBeLessThan(0.3);
    expect(Math.abs(frame.distance)).toBeLessThan(0.3);
    const totalFy = frame.groundForces.reduce((s, g) => s + g.fy, 0);
    expect(totalFy).toBeGreaterThan(0);
  });

  describe('zero NaN / Infinity across all robots and terrains', () => {
    for (const task of TASKS) {
      for (const terrain of TERRAINS) {
        it(`${task} on ${terrain}: 1,200 sinusoidal + extreme random steps`, () => {
          const env = createRobotEnvironment(cfg({ task, terrain }), 1);
          env.reset();
          const rnd = mulberry32(17);
          const n = TASK_METADATA[task].outputCount;
          for (let i = 0; i < 1200; i += 1) {
            const actions =
              i < 600
                ? sinusoid(task, i, 1)
                : Array.from({ length: n }, () => (rnd() < 0.5 ? (rnd() < 0.5 ? -1 : 1) : rnd() * 2 - 1));
            const { frame, reward } = env.step(actions);
            if (!frameIsFinite(frame, reward)) throw new Error(`non-finite state at step ${i}`);
            if (i % 50 === 0) expect(env.getSensors().every(Number.isFinite)).toBe(true);
          }
        });
      }
    }

    it.each(TASKS)('%s survives 5,000 extreme bang-bang steps, pokes and garbage inputs', (task) => {
      const env = createRobotEnvironment(cfg({ task, terrain: 'curriculum' }), 1);
      env.reset();
      const rnd = mulberry32(5);
      const n = TASK_METADATA[task].outputCount;
      for (let i = 0; i < 5000; i += 1) {
        const actions: number[] = Array.from({ length: n }, () => (rnd() < 0.5 ? -1 : 1));
        if (i % 997 === 0) actions[0] = Number.NaN;
        if (i % 1499 === 0) actions[1] = Number.POSITIVE_INFINITY;
        if (i % 1777 === 0) env.applyPoke((rnd() * 2 - 1) * 80, (rnd() * 2 - 1) * 80);
        const { frame, reward } = env.step(actions);
        if (!frameIsFinite(frame, reward)) throw new Error(`non-finite state at step ${i}`);
      }
      expect(env.getSensors().every(Number.isFinite)).toBe(true);
    });
  });

  it.each(TASKS)('%s is deterministic across fresh environments and resets', (task) => {
    const run = (env: RobotEnvironment): RobotFrame => {
      const rnd = mulberry32(2026);
      const n = TASK_METADATA[task].outputCount;
      let frame!: RobotFrame;
      for (let i = 0; i < 400; i += 1) frame = env.step(Array.from({ length: n }, () => rnd() * 2 - 1)).frame;
      return frame;
    };
    const envA = createRobotEnvironment(cfg({ task, terrain: 'hills', seed: 77 }));
    const envB = createRobotEnvironment(cfg({ task, terrain: 'hills', seed: 77 }));
    envA.reset();
    envB.reset();
    const a = run(envA);
    const b = run(envB);
    expect(b.bodies).toEqual(a.bodies);
    expect(b.joints).toEqual(a.joints);
    expect(b.fitness).toBe(a.fitness);
    envA.reset();
    const again = run(envA);
    expect(again.bodies).toEqual(a.bodies);
    expect(again.fitness).toBe(a.fitness);
  });

  it('responds to gravity: Moon (1.62) drops visibly slower than Heavy (16.0)', () => {
    const drop = (gravity: number): number => {
      const env = createRobotEnvironment(cfg({ task: 'biped', gravity }));
      env.reset();
      const y0 = env.step(zeros('biped')).frame.torsoY;
      let frame!: RobotFrame;
      for (let i = 0; i < 3; i += 1) frame = env.step(zeros('biped')).frame;
      return y0 - frame.torsoY;
    };
    const moon = drop(1.62);
    const heavy = drop(16);
    expect(heavy).toBeGreaterThan(moon + 0.005);
    expect(heavy).toBeGreaterThan(moon * 3);
  });

  it.each(TASKS)('%s: applyPoke measurably alters torso velocity and angle', (task) => {
    const settle = (): RobotEnvironment => {
      const env = createRobotEnvironment(cfg({ task }));
      env.reset();
      for (let i = 0; i < 60; i += 1) env.step(zeros(task));
      return env;
    };
    const control = settle();
    const poked = settle();
    poked.applyPoke(12, 0);
    const c = control.step(zeros(task)).frame;
    const p = poked.step(zeros(task)).frame;
    expect(p.bodies[0].vx - c.bodies[0].vx).toBeGreaterThan(0.5);
    let cf = c;
    let pf = p;
    let maxAngleDiff = 0;
    for (let i = 0; i < 10; i += 1) {
      cf = control.step(zeros(task)).frame;
      pf = poked.step(zeros(task)).frame;
      maxAngleDiff = Math.max(maxAngleDiff, Math.abs(pf.torsoAngle - cf.torsoAngle));
    }
    expect(maxAngleDiff).toBeGreaterThan(0.005);
    expect(pf.torsoX - cf.torsoX).toBeGreaterThan(0.02);
  });

  it('terminates on a fall and penalises it', () => {
    const env = createRobotEnvironment(cfg({ task: 'biped' }));
    env.reset();
    env.applyPoke(40, 0);
    let result = env.step(zeros('biped'));
    for (let i = 0; i < 600 && !result.done; i += 1) result = env.step(zeros('biped'));
    expect(result.done).toBe(true);
    expect(result.frame.alive).toBe(false);
    expect(result.reward).toBeLessThan(0);
  });

  it('ends the episode after episodeSeconds', () => {
    const env = createRobotEnvironment(cfg({ task: 'quadruped', episodeSeconds: 1 }));
    env.reset();
    let steps = 0;
    let done = false;
    while (!done && steps < 200) {
      done = env.step(zeros('quadruped')).done;
      steps += 1;
    }
    expect(steps).toBe(60);
  });
});

describe('carrier cargo crate', () => {
  it('stays cradled under gentle stepping', () => {
    const env = createRobotEnvironment(cfg({ task: 'carrier' }));
    env.reset();
    let frame!: RobotFrame;
    for (let i = 0; i < 600; i += 1) frame = env.step(sinusoid('carrier', i, 0.25)).frame;
    expect(frame.alive).toBe(true);
    expect(frame.cargoDropped).toBe(false);
    const sensors = env.getSensors();
    expect(sensors[27]).toBe(1); // Cargo Contact
    expect(Math.abs(sensors[26])).toBeLessThan(0.3); // Cargo Tilt
    expect(frame.bodies.filter((b) => b.role === 'cargo')).toHaveLength(1);
    expect(frame.bodies.filter((b) => b.role === 'cradle')).toHaveLength(2);
  });

  it('physically drops the crate under a strong poke / tipping', () => {
    const env = createRobotEnvironment(cfg({ task: 'carrier' }));
    env.reset();
    for (let i = 0; i < 30; i += 1) env.step(zeros('carrier'));
    env.applyPoke(40, 0);
    let frame: RobotFrame | undefined;
    for (let i = 0; i < 240 && !frame?.cargoDropped; i += 1) frame = env.step(zeros('carrier')).frame;
    expect(frame?.cargoDropped).toBe(true);
    // The crate has physically left its cradled rest pose (torso frame: x = 0, y ≈ 0.18).
    const cargo = frame?.bodies.find((b) => b.role === 'cargo');
    expect(cargo).toBeDefined();
    if (!cargo || !frame) return;
    const dx = cargo.x - frame.torsoX;
    const dy = cargo.y - frame.torsoY;
    const c = Math.cos(-frame.torsoAngle);
    const s = Math.sin(-frame.torsoAngle);
    const local = { x: c * dx - s * dy, y: s * dx + c * dy };
    expect(Math.hypot(local.x, local.y - 0.18)).toBeGreaterThan(0.1);
  });

  it('simulates the crate as an independent body that shifts relative to the cradle', () => {
    const env = createRobotEnvironment(cfg({ task: 'carrier' }));
    env.reset();
    for (let i = 0; i < 30; i += 1) env.step(zeros('carrier'));
    const before = env.getSensors()[24];
    env.applyPoke(18, 0);
    let after = before;
    for (let i = 0; i < 30; i += 1) {
      env.step(zeros('carrier'));
      after = env.getSensors()[24];
    }
    // The cradle lurches forward under the crate, so the crate shifts backwards relative to it.
    expect(after).toBeLessThan(before - 0.02);
  });
});

describe('hopper (Pogo Hopper)', () => {
  it('builds one spring leg with an 11-sensor / 2-motor interface', () => {
    const env = createRobotEnvironment(cfg({ task: 'hopper' }));
    const sensors = env.reset();
    expect(sensors).toHaveLength(11);
    expect(TASK_METADATA.hopper.inputLabels).toHaveLength(11);
    const { frame } = env.step(zeros('hopper'));
    expect(frame.joints.map((j) => j.id)).toEqual(['Hip', 'Knee']);
    expect(frame.bodies.map((b) => b.role)).toEqual(['torso', 'thigh', 'calf', 'foot']);
    const torso = frame.bodies[0];
    expect(torso.halfW).toBeCloseTo(0.16);
    expect(torso.halfH).toBeCloseTo(0.16);
  });

  it('reports foot contact and the gait phase oscillator in its last two sensors', () => {
    const env = createRobotEnvironment(cfg({ task: 'hopper' }));
    env.reset();
    let sensors = env.getSensors();
    const phases: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      const { frame } = env.step(zeros('hopper'));
      sensors = env.getSensors();
      phases.push(sensors[10]);
      expect(sensors[10]).toBeCloseTo(Math.sin(2 * Math.PI * PHASE_FREQUENCY * frame.time), 6);
    }
    expect(sensors[9]).toBe(1); // standing on its foot
    expect(Math.max(...phases)).toBeGreaterThan(0.9);
    expect(Math.min(...phases)).toBeLessThan(-0.9);

    // A hard upward shove launches it: the foot leaves the ground.
    env.applyPoke(0, 60);
    let airborne = false;
    for (let i = 0; i < 20 && !airborne; i += 1) {
      env.step(zeros('hopper'));
      airborne = env.getSensors()[9] === 0;
    }
    expect(airborne).toBe(true);
  });

  it('penalises an early fall in proportion to the episode time it forfeits', () => {
    const fallReward = (pokeAfterSteps: number): number => {
      const env = createRobotEnvironment(cfg({ task: 'hopper', episodeSeconds: 10 }));
      env.reset();
      for (let i = 0; i < pokeAfterSteps; i += 1) env.step(zeros('hopper'));
      env.applyPoke(-45, 0);
      let result = env.step(zeros('hopper'));
      for (let i = 0; i < 600 && !result.done; i += 1) result = env.step(zeros('hopper'));
      expect(result.frame.alive).toBe(false);
      return result.reward;
    };
    const early = fallReward(10);
    const late = fallReward(420);
    expect(early).toBeLessThan(-12);
    expect(late).toBeGreaterThan(early + 8);

    // Other robots keep the flat fall penalty.
    const biped = createRobotEnvironment(cfg({ task: 'biped', episodeSeconds: 10 }));
    biped.reset();
    biped.applyPoke(40, 0);
    let result = biped.step(zeros('biped'));
    for (let i = 0; i < 600 && !result.done; i += 1) result = biped.step(zeros('biped'));
    expect(result.frame.alive).toBe(false);
    expect(result.reward).toBeGreaterThan(-3);
  });
});
