import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import QRCode from 'qrcode';
import { PHONE } from '../playwright.config';
import { DEMO, Phone } from './helpers';

/** Chromium plays this file as its camera. */
const film = join(mkdtempSync(join(tmpdir(), 'fip-camera-')), 'camera.mjpeg');
test.use({
  baseURL: PHONE,
  // The full browser. The smaller one that Playwright uses for headless runs cannot play a file as its camera.
  channel: 'chromium',
  viewport: { width: 390, height: 844 },
  permissions: ['camera'],
  launchOptions: {
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`],
  },
});

test('reads a tag with the camera and passes the unit without leaving it', async ({ page }) => {
  // The browser's tag reader is a download from a public server. The phones use their own.
  const reader = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await page.route('**/zxing_reader.wasm', (route) =>
    route.fulfill({
      body: readFileSync(reader),
      contentType: 'application/wasm',
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  const phone = await Phone.signIn(DEMO.ana, DEMO.password);
  const { visits, units, sites } = await phone.pull();
  const visit = visits.find((row) =>
    sites.some((site) => site.id === row.siteId && site.name === 'Curtis Bay Storage'),
  )!;
  const unit = units.find((row) => row.siteId === visit.siteId)!;

  await page.goto('/');
  // Drawn with the same settings as on the label sheet.
  const code = await QRCode.toDataURL(unit.tagCode!, { margin: 0, errorCorrectionLevel: 'M', width: 220 });
  const frame = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [640, 480];
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#d8d2c4';
    draw.fillRect(0, 0, 640, 480);
    draw.fillStyle = '#fff';
    draw.fillRect(170, 90, 300, 300);
    draw.translate(320, 240);
    draw.rotate(0.12);
    draw.drawImage(image, -110, -110);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  }, code);
  writeFileSync(film, Buffer.from(frame, 'base64'));

  await page.getByLabel('Email').fill(DEMO.ana);
  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Curtis Bay Storage' }).click();
  await page.getByRole('button', { name: 'Check in' }).click();
  await page.getByRole('button', { name: 'Scan units' }).click();
  const allow = page.getByRole('button', { name: 'Allow camera' });
  if (await allow.isVisible()) await allow.click();
  await page.getByRole('button', { name: 'All passed' }).click();
  await expect(page.getByText('Saved. Scan the next unit.')).toBeVisible();
  await expect(page.getByText(unit.tagCode!, { exact: true }).last()).toBeVisible();
  await expect
    .poll(
      async () =>
        (await phone.pull()).inspections.filter(
          (row) => row.unitId === unit.id && Date.now() - Date.parse(row.performedAt) < 60_000,
        ).length,
    )
    .toBe(1);
});
