import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.VEIL_URL ?? 'http://127.0.0.1:8787';
const outDir = '/opt/cursor/artifacts';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-gpu',
  ],
});

async function makePeer(name) {
  const context = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`[${name} console]`, msg.text());
  });
  page.on('pageerror', (err) => console.log(`[${name} pageerror]`, err.message));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="your-code"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-testid="your-code"]')?.textContent ?? '';
    return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/.test(text.trim());
  });
  return { context, page };
}

function fail(message) {
  throw new Error(message);
}

const a = await makePeer('A');
const b = await makePeer('B');

const codeA = (await a.page.locator('[data-testid="your-code"]').innerText()).trim();
const codeB = (await b.page.locator('[data-testid="your-code"]').innerText()).trim();
console.log('codes', codeA, codeB);
if (codeA === codeB) fail('codes collided');

await a.page.screenshot({ path: `${outDir}/veil-lobby-a.png`, fullPage: true });

await a.page.click('[data-testid="filter-face"]');
await a.page.waitForTimeout(500);
const canvasHasPixels = await a.page.evaluate(() => {
  const canvas = document.querySelector('[data-testid="preview-canvas"]');
  if (!(canvas instanceof HTMLCanvasElement)) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const sample = ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 8, 8).data;
  return sample.some((v, i) => i % 4 !== 3 && v !== 0);
});
if (!canvasHasPixels) fail('preview canvas did not render frames');
await a.page.screenshot({ path: `${outDir}/veil-lobby-face-blur.png`, fullPage: true });

await a.page.fill('[data-testid="partner-code-input"]', codeB);
await a.page.click('[data-testid="connect-button"]');
await a.page.waitForSelector('[data-testid="waiting-status"]');

await b.page.fill('[data-testid="partner-code-input"]', codeA);
await b.page.click('[data-testid="connect-button"]');

await a.page.waitForSelector('[data-testid="confirm-screen"]');
await b.page.waitForSelector('[data-testid="confirm-screen"]');
await a.page.waitForFunction(() => {
  const hex = document.querySelector('[data-testid="sas-hex"]')?.textContent ?? '';
  return /^[0-9A-F]{6}$/.test(hex.trim());
});
await b.page.waitForFunction(() => {
  const hex = document.querySelector('[data-testid="sas-hex"]')?.textContent ?? '';
  return /^[0-9A-F]{6}$/.test(hex.trim());
});

const sasA = {
  emojis: (await a.page.locator('[data-testid="sas-emojis"]').innerText()).trim(),
  hex: (await a.page.locator('[data-testid="sas-hex"]').innerText()).trim(),
};
const sasB = {
  emojis: (await b.page.locator('[data-testid="sas-emojis"]').innerText()).trim(),
  hex: (await b.page.locator('[data-testid="sas-hex"]').innerText()).trim(),
};
console.log('sas', sasA, sasB);
if (sasA.hex !== sasB.hex || sasA.emojis !== sasB.emojis) fail('SAS mismatch');

await a.page.screenshot({ path: `${outDir}/veil-confirm-a.png` });

await a.page.click('[data-testid="confirm-button"]');
await a.page.waitForSelector('[data-testid="confirm-status"]');
const waiting = await a.page.locator('[data-testid="confirm-status"]').innerText();
if (!waiting.includes('Waiting for partner')) fail(`expected waiting status, got ${waiting}`);

await b.page.click('[data-testid="confirm-button"]');
await a.page.waitForSelector('[data-testid="call-screen"]', { timeout: 15000 });
await b.page.waitForSelector('[data-testid="call-screen"]', { timeout: 15000 });

await a.page.waitForFunction(() => {
  const badge = document.querySelector('[data-testid="security-badge"]')?.textContent ?? '';
  return badge.includes('DTLS-SRTP');
});
await a.page.waitForFunction(() => {
  const video = document.querySelector('[data-testid="remote-video"]');
  return video instanceof HTMLVideoElement && video.videoWidth > 0;
}, null, { timeout: 20000 });
await b.page.waitForFunction(() => {
  const video = document.querySelector('[data-testid="remote-video"]');
  return video instanceof HTMLVideoElement && video.videoWidth > 0;
}, null, { timeout: 20000 });

const badgeA = await a.page.locator('[data-testid="security-badge"]').innerText();
const badgeB = await b.page.locator('[data-testid="security-badge"]').innerText();
console.log('badges', badgeA, badgeB);

await a.page.click('[data-testid="filter-full"]');
await a.page.click('[data-testid="filter-pixelate"]');
await a.page.click('[data-testid="toggle-mic"]');
await a.page.screenshot({ path: `${outDir}/veil-call-a.png` });
await b.page.screenshot({ path: `${outDir}/veil-call-b.png` });

await a.page.click('[data-testid="end-call"]');
await a.page.waitForSelector('[data-testid="your-code"]');
await b.page.waitForSelector('[data-testid="your-code"]', { timeout: 10000 });

console.log('E2E handshake + call + filters succeeded');
await browser.close();
