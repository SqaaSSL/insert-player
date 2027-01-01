/** Capture the home's real attract demo (CPU vs CPU, the live FightScene) as
 * the gameplay poster loop, engine canvas only: no DOM bar, HUD, marquee or
 * shade is baked in, because the live cabinet overlays the real ones.
 *
 * Requires local Vite on the public Arcade API, Playwright Chromium, ffmpeg,
 * ffprobe and cwebp:
 *   VITE_API_BASE_URL=https://api.insertplayer.ai npx vite --port 5291
 *   FIGHT_PREVIEW_BASE=http://127.0.0.1:5291 node scripts/capture-fight-gameplay-preview.mjs
 * Use --encode-only to re-encode the frames of the last capture.
 *
 * The browser only GETs the public Arcade roster and its public sprite assets;
 * product events are answered locally and every other API method is blocked.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync, renameSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

const inputBase = new URL(process.env.FIGHT_PREVIEW_BASE ?? 'http://127.0.0.1:5291');
assert(inputBase.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(inputBase.hostname), 'This capture harness only supports local Vite');
const base = inputBase.origin;
const API_ORIGIN = 'https://api.insertplayer.ai';
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const viewport = { width: 1280, height: 768 }; // 48px bar + a 16:9 arena
const output = resolve('.artifacts/fight-gameplay-preview');
const OUT_SIZE = { width: 1280, height: 720 };
const CLIP_SECONDS = 12;
const KO_TAIL_SECONDS = 2.6; // the KO close-up before the demo restarts
const MAX_BYTES = 3 * 1024 * 1024;

function encode(capture) {
  assert(capture.passed && capture.clip.frames.length > 150, 'A validated real capture is required');
  const crop = capture.crop;
  const filter = `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${OUT_SIZE.width}:${OUT_SIZE.height}:in_range=full:out_range=tv,fps=30,format=yuv420p`;
  const encodedVideo = join(output, 'encoded.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-safe', '0', '-i', join(output, 'clip.ffconcat'), '-an', '-vf', filter,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-maxrate', '1600k', '-bufsize', '3200k', '-color_range', 'tv', '-movflags', '+faststart', encodedVideo], { stdio: 'inherit' });
  const metadata = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate,duration', '-show_entries', 'format=size,duration', '-of', 'json', encodedVideo], { encoding: 'utf8' }));
  assert.equal(metadata.streams.length, 1, 'The poster loop must have no audio track');
  assert.equal(metadata.streams[0].codec_name, 'h264');
  assert.equal(metadata.streams[0].pix_fmt, 'yuv420p');
  assert.equal(metadata.streams[0].width, OUT_SIZE.width);
  assert.equal(metadata.streams[0].height, OUT_SIZE.height);
  assert(Number(metadata.format.size) < MAX_BYTES, `Poster loop too heavy: ${metadata.format.size} bytes`);
  assert(Number(metadata.format.duration) >= 8 && Number(metadata.format.duration) <= 16, `Unexpected duration ${metadata.format.duration}`);
  const videoBytes = readFileSync(encodedVideo);
  assert(videoBytes.indexOf(Buffer.from('moov')) < videoBytes.indexOf(Buffer.from('mdat')), 'MP4 metadata must precede media for fast start');
  const videoSha256 = createHash('sha256').update(videoBytes).digest('hex');
  const video = `public/assets/insert-player-gameplay-${videoSha256.slice(0, 8)}.mp4`;
  const poster = `public/assets/play-mode-fight-gameplay-poster-${videoSha256.slice(0, 8)}.webp`;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.5', '-i', encodedVideo, '-frames:v', '1', '-update', '1', join(output, 'poster.png')]);
  execFileSync('cwebp', ['-quiet', '-q', '86', join(output, 'poster.png'), '-o', join(output, 'poster.webp')]);
  mkdirSync(resolve('public/assets'), { recursive: true });
  renameSync(encodedVideo, resolve(video));
  renameSync(join(output, 'poster.webp'), resolve(poster));
  const result = { sourceSha: capture.sourceSha, video, poster, metadata, clip: capture.clip.summary, videoSha256,
    posterSha256: createHash('sha256').update(readFileSync(poster)).digest('hex') };
  writeFileSync(join(output, 'encoding.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv.includes('--encode-only')) {
  encode(JSON.parse(readFileSync(join(output, 'report.json'), 'utf8')));
  process.exit(0);
}

rmSync(join(output, 'frames'), { recursive: true, force: true });
mkdirSync(join(output, 'frames'), { recursive: true });
const report = { sourceSha, viewport, startedAt: new Date().toISOString(),
  method: 'CDP viewport screencast of the real attract demo (CPU vs CPU FightScene) on the cabinet home, DOM overlays hidden, cropped to the engine canvas. No fabricated gameplay.',
  pageErrors: [], blocked: [], announcements: [], frames: [] };
const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block' });
const page = await context.newPage();
page.on('pageerror', (error) => report.pageErrors.push(error.message));
await context.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
  if (url.origin === base) return route.continue();
  if (url.origin !== API_ORIGIN) {
    report.blocked.push({ method: request.method(), url: `${url.origin}${url.pathname}` });
    return route.abort('blockedbyclient');
  }
  const cors = { 'access-control-allow-origin': base, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,OPTIONS' };
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (url.pathname === '/api/product-events') return route.fulfill({ status: 204, headers: cors });
  if (request.method() !== 'GET' || !(url.pathname === '/api/arcade' || url.pathname.startsWith('/public-assets/'))) {
    report.blocked.push({ method: request.method(), url: `${url.origin}${url.pathname}` });
    return route.abort('blockedbyclient');
  }
  const response = await route.fetch();
  return route.fulfill({ response, headers: { ...response.headers(), ...cors } });
});
await context.addInitScript(() => {
  window.__capture = { announcements: [], hud: [] };
  window.addEventListener('asf-announce', (event) => window.__capture.announcements.push({ at: performance.now(), ...event.detail }));
  window.addEventListener('asf-hud-state', (event) => { window.__capture.hud.push({ at: performance.now(), p1: event.detail?.p1?.health, p2: event.detail?.p2?.health }); });
});

try {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.cabinet');
  await page.addStyleTag({ content: '.cabinet__bar, .cabinet__marquee, .cabinet__proof, .cabinet__shade, .cabinet__poster, .fight-hud, .cabinet__pause, .game-shell__ambilight { visibility: hidden !important; }' });
  await page.waitForFunction(() => document.querySelector('.cabinet')?.getAttribute('data-phase') === 'attract', null, { timeout: 90000 });
  console.log('attract demo running');
  report.crop = await page.locator('#cabinet-game canvas').evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  });
  assert(report.crop.width >= 1000 && Math.abs(report.crop.width / report.crop.height - 16 / 9) < 0.02, `Unexpected canvas geometry ${JSON.stringify(report.crop)}`);
  const cdp = await context.newCDPSession(page);
  const started = Date.now();
  cdp.on('Page.screencastFrame', (event) => {
    void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
    const index = report.frames.length;
    const filename = `${String(index).padStart(5, '0')}.jpg`;
    writeFileSync(join(output, 'frames', filename), Buffer.from(event.data, 'base64'));
    report.frames.push({ filename, timestamp: event.metadata.timestamp });
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
  console.log(`recording, crop ${JSON.stringify(report.crop)}`);
  // Record until the demo round ends in a KO (plus its close-up) or the timer runs out.
  const koSeen = await page.waitForFunction(() => window.__capture.announcements.some((a) => /ko/i.test(String(a.kind ?? a.text ?? ''))), null, { timeout: 110000 }).then(() => true).catch(() => false);
  await page.waitForTimeout(KO_TAIL_SECONDS * 1000);
  await cdp.send('Page.stopScreencast');
  report.recordedSeconds = (Date.now() - started) / 1000;
  report.announcements = await page.evaluate(() => window.__capture.announcements);
  report.koSeen = koSeen;
  assert.equal(report.pageErrors.length, 0, report.pageErrors.join('\n'));
  assert(report.frames.length > 150, `Too few frames: ${report.frames.length}`);

  // Pick the clip: the last CLIP_SECONDS of the recording (they end on the KO close-up).
  const end = report.frames.at(-1).timestamp;
  const start = Math.max(report.frames[0].timestamp, end - CLIP_SECONDS);
  const frames = report.frames.filter((frame) => frame.timestamp >= start);
  const durations = frames.slice(0, -1).map((frame, index) => frames[index + 1].timestamp - frame.timestamp);
  const clipSeconds = frames.at(-1).timestamp - frames[0].timestamp;
  const fps = (frames.length - 1) / clipSeconds;
  assert(fps >= 18, `Capture too choppy: ${fps.toFixed(1)} fps`);
  writeFileSync(join(output, 'clip.ffconcat'), 'ffconcat version 1.0\n' + frames.map((frame, index) => `file 'frames/${frame.filename}'\noption framerate 60\nduration ${durations[index] ?? (1 / 30)}\n`).join(''));
  report.clip = { frames, summary: { seconds: Number(clipSeconds.toFixed(2)), fps: Number(fps.toFixed(1)), koSeen, maxFrameInterval: Number(Math.max(...durations).toFixed(3)) } };
  report.passed = true;
  console.log(`${report.frames.length} frames over ${report.recordedSeconds.toFixed(1)}s; clip ${clipSeconds.toFixed(1)}s at ${fps.toFixed(1)} fps; KO seen: ${koSeen}`);
} catch (error) {
  report.error = error.stack;
  await page.screenshot({ path: join(output, 'error.png') }).catch(() => {});
  throw error;
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
}
encode(report);
