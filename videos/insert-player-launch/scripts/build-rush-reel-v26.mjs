/** Rush v26 reel for the multigame film: two real stretches of the frame-exact
 * Player One + Elon (CPU ally) capture on the current engine, cropped to the
 * game canvas recorded in capture.json and scaled to 1920×1080 (the Rush
 * page letterboxes its arena). Native trims, no retiming or inference. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const captureDir = 'assets/captures/rush-player-one-elon-v26b';
const master = `${captureDir}/master.mp4`;
const reel = 'assets/rush-reel-player-one-v26.mp4';
const manifestPath = 'provenance/rush-launch-v26-cuts.json';
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
for (const path of [reel, manifestPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);
const capture = JSON.parse(readFileSync(resolve(root, `${captureDir}/capture.json`)));
assert.equal(capture.mode, 'rush');
const box = capture.canvasBox;
assert(Math.abs(box.width / box.height - 16 / 9) < 0.01, `canvas ${JSON.stringify(box)} is not 16:9`);

const selections = [
  { id: 'rush-cut-01', label: 'wave 2: Player One and Elon against hostiles', start: 12.5, duration: 3.0 },
  { id: 'rush-cut-02', label: 'roadblock 3: gate captain', start: 27.5, duration: 2.5 },
];
let reelAt = 0;
const cuts = selections.map(cut => {
  const from = Math.round(cut.start * 30); const to = from + Math.round(cut.duration * 30);
  const progress = capture.frames.slice(from, to).map(f => f.progress);
  const moving = capture.frames.slice(from, to).some(f => f.actors.some(a => a.action !== 'idle'));
  assert(moving, `${cut.id}: nobody acts`);
  const entry = { ...cut, firstFrame: from, frames: to - from, progressRange: [Math.min(...progress), Math.max(...progress)], reelStart: Number(reelAt.toFixed(2)) };
  reelAt += cut.duration; return entry;
});
const reelSeconds = Number(reelAt.toFixed(2));
const filters = cuts.map((cut, i) => `[0:v]trim=start=${cut.start}:duration=${cut.duration},setpts=PTS-STARTPTS,crop=${box.width}:${box.height}:${box.x}:${box.y},scale=1920:1080:flags=lanczos,setsar=1,fps=30[c${i}]`);
filters.push(cuts.map((_, i) => `[c${i}]`).join('') + `concat=n=${cuts.length}:v=1:a=0[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', resolve(root, master), '-filter_complex', filters.join(';'), '-map', '[out]',
  '-c:v', 'libx264', '-crf', '17', '-preset', 'slow', '-g', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', resolve(root, reel)], { stdio: 'inherit' });
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolve(root, reel)], { encoding: 'utf8' }));
assert(Math.abs(Number(probe.format.duration) - reelSeconds) < 0.04);
const manifest = { revision: 26, game: 'rush', p1: capture.p1, ally: capture.p2,
  capture: { dir: captureDir, sourceCommit: capture.sourceCommit, gameDiffHash: capture.gameDiffHash, method: capture.method, canvasBox: box,
    masterSha256: hash(master), captureJsonSha256: hash(`${captureDir}/capture.json`), seconds: capture.seconds },
  reel, reelSha256: hash(reel), reelSeconds, cuts,
  note: 'Real Rush gameplay, frame-exact at 30 fps, cropped to the recorded canvas box and scaled to 1080p. Native trims concatenated once at CRF 17. No retiming, interpolation or inference.' };
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`rush reel v26: ${cuts.length} cuts, ${reelSeconds}s`);
