import { getOrCreateGridPattern, getSceneCache } from './canvas';
import { drawGroundForces, drawPokePulses, drawSlingshotOverlay } from './effects';
import { drawBestMarker, drawDistanceFlags, drawTerrain, drawTrail, type GroundView } from './ground';
import { drawBurnInHud, drawRaceLeaderboardAndNameplates, drawStoryLowerThird } from './hud';
import { drawChampionRobot, drawGhostRobot } from './robot';
import type { SceneRenderOptions, WorldToScreen } from './types';

/** Camera parameters of the last drawn frame, used to map pointer events back to world space. */
export interface SceneTransform {
  camX: number;
  scale: number;
  originX: number;
  originY: number;
}

interface CameraLayout {
  scale: number;
  originX: number;
  originY: number;
  targetCamX: number;
}

/** Zoom, screen origin and the x position the camera wants to look at for this frame. */
function layoutCamera(cssW: number, cssH: number, options: SceneRenderOptions): CameraLayout {
  const isPortrait = cssH > cssW * 1.1;
  const raceEntries = options.raceEntries;
  const isRace = Boolean(raceEntries && raceEntries.length > 0);
  const ghostLimit = options.creatorConfig.showGhosts ? (options.creatorConfig.ghostCount ?? 3) : 0;
  const zoomBoost = isRace
    ? 0.86
    : options.creatorConfig.cameraMode === 'swarm' && ghostLimit > 0 && (options.ghostFrames?.length ?? 0) > 0
      ? 0.86
      : 1;

  const baseScale = isPortrait ? Math.min(cssW / 2.6, cssH / 3.9) : Math.min(cssW / 4.2, cssH / 2.45);
  const scale = Math.max(38, Math.min(185, baseScale * zoomBoost));
  const originX = cssW * (isPortrait ? 0.44 : isRace ? 0.42 : 0.36);
  const originY = cssH * (isPortrait ? 0.72 : 0.75);

  const targetCamX = (() => {
    if (isRace && raceEntries) {
      // Follow the leader, pulled slightly towards second place.
      const sorted = [...raceEntries].sort((a, b) => b.frame.torsoX - a.frame.torsoX);
      const leaderX = sorted[0].frame.torsoX;
      const midX = sorted[Math.min(1, sorted.length - 1)].frame.torsoX;
      return leaderX * 0.72 + midX * 0.28 + (isPortrait ? 0.1 : 0.35);
    }
    const frame = options.frame;
    if (!frame) return 0.5;
    if (
      options.creatorConfig.cameraMode === 'swarm' &&
      ghostLimit > 0 &&
      options.ghostFrames &&
      options.ghostFrames.length > 0
    ) {
      // Weighted centre of the champion (×2) and all living ghosts.
      let sumX = frame.torsoX * 2;
      let weight = 2;
      for (const gf of options.ghostFrames.slice(0, ghostLimit)) {
        if (gf.alive) {
          sumX += gf.torsoX;
          weight += 1;
        }
      }
      return sumX / weight + (isPortrait ? 0.15 : 0.55);
    }
    return frame.torsoX + (isPortrait ? 0.18 : 0.6);
  })();

  return { scale, originX, originY, targetCamX };
}

/** Smoothly follows `target` (exponential smoothing), snapping on large jumps such as resets. */
function followCamera(target: number, cameraXRef?: { current: number }): number {
  if (!cameraXRef) return target;
  if (!Number.isFinite(cameraXRef.current)) {
    cameraXRef.current = target;
  } else if (Math.abs(target - cameraXRef.current) > 4.5) {
    cameraXRef.current = target;
  } else {
    cameraXRef.current += (target - cameraXRef.current) * 0.16;
  }
  return cameraXRef.current;
}

/** Resizes the backing store to CSS size × devicePixelRatio (capped at 2). */
function fitCanvas(canvas: HTMLCanvasElement): { cssW: number; cssH: number; dpr: number } {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 640));
  const cssH = Math.max(1, Math.round(rect.height || canvas.clientHeight || 360));
  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  return { cssW, cssH, dpr };
}

/**
 * Draws one complete frame of the arena: background, terrain, trail, ghosts, robots, forces,
 * effects and overlays. Shared by the live view (SimCanvas), Compare/Montage and the Algo Race.
 */
export function drawRobotScene(canvas: HTMLCanvasElement, options: SceneRenderOptions): SceneTransform {
  const ctx = canvas.getContext('2d');
  const { cssW, cssH, dpr } = fitCanvas(canvas);
  const raceEntries = options.raceEntries;
  const isRace = Boolean(raceEntries && raceEntries.length > 0);
  const ghostLimit = options.creatorConfig.showGhosts ? (options.creatorConfig.ghostCount ?? 3) : 0;
  const { scale, originX, originY, targetCamX } = layoutCamera(cssW, cssH, options);
  const camX = followCamera(targetCamX, options.cameraXRef);

  if (!ctx) {
    return { camX, scale, originX, originY };
  }

  const cache = getSceneCache(canvas);
  const shakeX = options.cameraShake?.x ?? 0;
  const shakeY = options.cameraShake?.y ?? 0;

  ctx.save();
  ctx.scale(dpr, dpr);

  // 1. Sky gradient (cached per height)
  if (cache.skyH !== cssH || !cache.skyGrad) {
    const skyGrad = ctx.createLinearGradient(0, 0, 0, cssH);
    skyGrad.addColorStop(0, '#040814');
    skyGrad.addColorStop(0.58, '#091225');
    skyGrad.addColorStop(1, '#0d1930');
    cache.skyH = cssH;
    cache.skyGrad = skyGrad;
  }
  ctx.fillStyle = cache.skyGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  // World-space pass (receives the camera shake)
  ctx.save();
  if (shakeX !== 0 || shakeY !== 0) {
    ctx.translate(shakeX, shakeY);
  }

  const worldToScreen: WorldToScreen = (wx, wy) => ({
    sx: originX + (wx - camX) * scale,
    sy: originY - wy * scale,
  });

  // 2. 1 m grid (cached pattern tile scrolled with the camera)
  const { pattern: gridPattern, tilePx } = getOrCreateGridPattern(ctx, cache, scale);
  if (gridPattern) {
    const offX = (((originX - camX * scale) % tilePx) + tilePx) % tilePx;
    const offY = ((originY % tilePx) + tilePx) % tilePx;
    ctx.save();
    ctx.translate(offX, offY);
    ctx.fillStyle = gridPattern;
    ctx.fillRect(-tilePx - 16, -tilePx - 16, cssW + tilePx * 2 + 32, cssH + tilePx * 2 + 32);
    ctx.restore();
  }

  const view: GroundView = {
    worldToScreen,
    cssW,
    cssH,
    scale,
    originY,
    minWorldX: camX - originX / scale - 1,
    maxWorldX: camX + (cssW - originX) / scale + 1,
    terrain: options.terrain,
    terrainPoints: options.terrainPoints,
  };

  // 3. Terrain, distance flags and best-distance marker
  drawTerrain(ctx, view, cache);
  drawDistanceFlags(ctx, view, Boolean(options.compact));
  if (!isRace) drawBestMarker(ctx, view, options.bestDistance);

  // 4. Trajectory ribbon behind the champion's torso
  if (!isRace && options.creatorConfig.showTrajectory && options.trail && options.trail.length > 1) {
    drawTrail(ctx, options.trail, worldToScreen);
  }

  // 5. Ghost population members
  if (!isRace && ghostLimit > 0 && options.ghostFrames && options.ghostFrames.length > 0) {
    const visibleGhosts = options.ghostFrames.slice(0, ghostLimit);
    visibleGhosts.forEach((gf, idx) => {
      const alpha = Math.max(0.16, 0.3 - idx * 0.02);
      drawGhostRobot(ctx, gf, worldToScreen, scale, alpha);
    });
  }

  // 6. Robots: the three racers, or the single champion with its ground reaction forces
  if (isRace && raceEntries) {
    // Draw 3rd -> 2nd -> 1st so the leader sits on top
    const drawOrder = [...raceEntries].sort((a, b) => b.rank - a.rank);
    for (const entry of drawOrder) {
      drawChampionRobot(ctx, entry.frame, worldToScreen, scale, entry.theme);
    }
  } else if (options.frame) {
    drawChampionRobot(ctx, options.frame, worldToScreen, scale);
    if (options.creatorConfig.showForces && options.frame.groundForces.length > 0) {
      drawGroundForces(ctx, options.frame.groundForces, worldToScreen);
    }
  }

  // 7. Poke feedback and the slingshot aim arrow
  if (options.pokePulses && options.pokePulses.length > 0) {
    drawPokePulses(ctx, options.pokePulses, worldToScreen);
  }
  if (options.slingshot?.active) {
    drawSlingshotOverlay(ctx, options.slingshot, options.frame, worldToScreen);
  }

  ctx.restore(); // end world shake transform

  // 8. Screen-space overlays
  if (isRace && raceEntries) {
    drawRaceLeaderboardAndNameplates(ctx, cssW, raceEntries, worldToScreen);
  }
  const shouldBurnHud =
    !options.compact &&
    !isRace &&
    options.creatorConfig.showHud &&
    (options.isRecording || options.creatorConfig.aspect !== 'studio');
  if (shouldBurnHud) {
    drawBurnInHud(ctx, cssW, cssH, options);
  }
  if (options.storyBanner && !options.compact) {
    drawStoryLowerThird(ctx, cssW, cssH, options.storyBanner, options.task);
  }

  ctx.restore();
  return { camX, scale, originX, originY };
}
