#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const SVG_PATH = join(PUBLIC_DIR, 'icon.svg');

const TARGETS = [
  { size: 192, file: 'icon-192.png' },
  { size: 512, file: 'icon-512.png' },
];

async function main() {
  const svgMarkup = readFileSync(SVG_PATH, 'utf8');
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        background: transparent;
        overflow: hidden;
      }
      svg {
        display: block;
        width: 100%;
        height: 100%;
      }
    </style>
  </head>
  <body>${svgMarkup}</body>
</html>`;

  const browser = await chromium.launch();
  try {
    for (const target of TARGETS) {
      const page = await browser.newPage({
        viewport: { width: target.size, height: target.size },
        deviceScaleFactor: 1,
      });
      await page.setContent(html, { waitUntil: 'load' });
      const outPath = join(PUBLIC_DIR, target.file);
      await page.screenshot({
        path: outPath,
        type: 'png',
        omitBackground: true,
      });
      await page.close();
      console.log(`[render-icons] wrote public/${target.file} (${target.size}x${target.size})`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[render-icons] failed:', err);
  process.exit(1);
});
