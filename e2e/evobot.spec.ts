import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const tid = (page: Page, id: string): Locator => page.getByTestId(id);

/** Collects uncaught page errors and non-favicon console errors for the whole test. */
function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const url = msg.location().url ?? '';
    if (/favicon/i.test(text) || /favicon/i.test(url)) return;
    errors.push(`console.error: ${text}`);
  });
  return errors;
}

/** Extracts the first number (integer or decimal, optional sign) from an element's text. */
async function readNumber(locator: Locator): Promise<number> {
  const text = (await locator.innerText()).replace(/,/g, '');
  const match = text.match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : Number.NaN;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const el = document.documentElement;
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  });
  expect(overflow.scrollWidth, 'page must not scroll horizontally').toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function expectCanvasRendered(page: Page, id: string): Promise<void> {
  const canvas = tid(page, id);
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box, `${id} bounding box`).not.toBeNull();
  expect(box!.width, `${id} width`).toBeGreaterThan(0);
  expect(box!.height, `${id} height`).toBeGreaterThan(0);
  const size = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    return { width: c.width, height: c.height };
  });
  expect(size.width, `${id} backing width`).toBeGreaterThan(0);
  expect(size.height, `${id} backing height`).toBeGreaterThan(0);
}

function shot(testInfo: TestInfo, name: string): string {
  return `e2e/screenshots/${name}-${testInfo.project.name}.png`;
}

test.describe('EvoBot Studio', () => {
  let errors: string[];

  test.beforeEach(async ({ page }) => {
    errors = trackErrors(page);
    await page.goto('/');
    await expect(tid(page, 'evobot-app')).toBeVisible();
  });

  test.afterEach(() => {
    expect(errors, 'no uncaught page errors or console errors').toEqual([]);
  });

  test('boots cleanly with both canvases and an initialized generation counter', async ({ page }, testInfo) => {
    await expectCanvasRendered(page, 'sim-canvas');
    await expectCanvasRendered(page, 'brain-canvas');
    await expectNoHorizontalOverflow(page);

    await expect(tid(page, 'gen-counter')).toContainText(/\d+/);
    await expect.poll(() => readNumber(tid(page, 'gen-counter'))).toBeGreaterThanOrEqual(1);

    await page.screenshot({ path: shot(testInfo, 'studio') });
  });

  test('turbo burst advances generations and poke keeps stats finite', async ({ page }) => {
    const gen = tid(page, 'gen-counter');
    await expect.poll(() => readNumber(gen)).toBeGreaterThanOrEqual(1);
    const before = await readNumber(gen);

    await tid(page, 'btn-turbo-burst').click();
    await expect.poll(() => readNumber(gen), { timeout: 25_000 }).toBeGreaterThan(before);

    await tid(page, 'btn-poke').click();

    const distance = await readNumber(tid(page, 'best-distance-stat'));
    const fitness = await readNumber(tid(page, 'best-fitness-stat'));
    expect(Number.isFinite(distance), 'best distance is finite').toBe(true);
    expect(Number.isFinite(fitness), 'best fitness is finite').toBe(true);
    await expectNoHorizontalOverflow(page);
  });

  test('task tabs switch to quadruped, carrier, and pogo hopper preset cleanly', async ({ page }, testInfo) => {
    await tid(page, 'task-tab-quadruped').click();
    await expectCanvasRendered(page, 'sim-canvas');
    await expectCanvasRendered(page, 'brain-canvas');

    await tid(page, 'task-tab-carrier').click();
    await expectCanvasRendered(page, 'sim-canvas');
    await expectCanvasRendered(page, 'brain-canvas');
    await expect.poll(() => readNumber(tid(page, 'gen-counter'))).toBeGreaterThanOrEqual(1);
    await expectNoHorizontalOverflow(page);

    // Let a few carrier frames draw before capturing.
    await page.waitForTimeout(800);
    await page.screenshot({ path: shot(testInfo, 'carrier') });

    // Switch to 4th task tab (Pogo Hopper) and load Trained Champion preset
    await tid(page, 'task-tab-hopper').click();
    await expectCanvasRendered(page, 'sim-canvas');
    await expectCanvasRendered(page, 'brain-canvas');

    await tid(page, 'btn-load-preset').click();
    await expect.poll(() => readNumber(tid(page, 'gen-counter')), { timeout: 10_000 }).toBeGreaterThanOrEqual(20);
    await expect
      .poll(() => readNumber(tid(page, 'best-distance-stat')), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(7);
    await expectCanvasRendered(page, 'sim-canvas');
    await expectNoHorizontalOverflow(page);

    await page.waitForTimeout(600);
    await page.screenshot({ path: shot(testInfo, 'hopper') });
  });

  test('creator studio 9:16 reels framing, PNG thumbnail export, and compare mode toggle', async ({ page }, testInfo) => {
    await expect.poll(() => readNumber(tid(page, 'gen-counter'))).toBeGreaterThanOrEqual(1);

    // Load a Trained Champion first so BEST X.Xm marker clamping is exercised on 9:16 Reels
    await tid(page, 'btn-load-preset').click();
    await expect.poll(() => readNumber(tid(page, 'gen-counter')), { timeout: 10_000 }).toBeGreaterThanOrEqual(20);

    const reels = tid(page, 'aspect-btn-reels-9-16');
    if (!(await reels.isVisible())) {
      await tid(page, 'btn-creator-studio').click();
    }
    await expect(reels).toBeVisible();
    await reels.click();
    await expectCanvasRendered(page, 'sim-canvas');
    await expectNoHorizontalOverflow(page);

    // Export PNG thumbnail cleanly
    await tid(page, 'btn-snapshot-png').click();
    await expectNoHorizontalOverflow(page);

    await page.waitForTimeout(500);
    await page.screenshot({ path: shot(testInfo, 'reels') });

    const compare = tid(page, 'btn-compare-mode');
    await compare.click();
    await expect(page.getByText(/Gen 1/i).first()).toBeVisible();
    await expect(page.locator('canvas').first()).toBeVisible();
    await compare.click();
    await expectCanvasRendered(page, 'sim-canvas');
    await expectNoHorizontalOverflow(page);
  });
});
