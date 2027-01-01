/** Aura launch v26: cut the frame-exact Trump vs Rosalía capture (current
 * engine) into one reel of audited moves. Every cut is checked against
 * capture.json exactly like v24/v25: active slot throughout, never resting,
 * at least 6 unique poses, no pose held longer than 15 frames, one animation
 * per cut. Native trims concatenated once; no retiming or inference. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const captureDir = 'assets/captures/aura-trump-rosalia-v26c';
const master = `${captureDir}/master.mp4`;
const reel = 'assets/aura-reel-trump-rosalia-v26.mp4';
const manifestPath = 'provenance/aura-launch-v26-cuts.json';
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
for (const path of [reel, manifestPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);
const capture = JSON.parse(readFileSync(resolve(root, `${captureDir}/capture.json`)));
assert.equal(capture.mode, 'aura');
const frames = capture.frames;
const names = [capture.p1, capture.p2];

// [source start, duration, slot]: seven moves, both performers, no repeats back to back.
const selections = [
  [0.3, 1.6, 0], // Trump: one-leg hop
  [9.8, 1.6, 1], // Rosalía: glide
  [3.8, 1.9, 0], // Trump: floor worm
  [22.8, 2.2, 1], // Rosalía: mog check
  [19.3, 1.9, 0], // Trump: six seven
  [27.0, 2.0, 1], // Rosalía: six seven
  [34.9, 1.8, 0], // Trump: glide
];
let reelAt = 0;
const cuts = selections.map(([start, duration, slot], index) => {
  const selected = frames.slice(Math.round(start * 30), Math.round((start + duration) * 30));
  assert.equal(selected.length, Math.round(duration * 30));
  assert(selected.every(frame => frame.slot === slot && !frame.actors[slot].resting), `cut ${index + 1}: inactive or resting frames`);
  const poses = new Set(); const animations = new Set();
  let prior; let held = 0; let longestHold = 0;
  for (const frame of selected) {
    const actor = frame.actors[slot];
    const pose = `${actor.animation}:${actor.frame}`;
    poses.add(pose); animations.add(actor.animation);
    held = prior === pose ? held + 1 : 1; prior = pose; longestHold = Math.max(longestHold, held);
  }
  assert(poses.size >= 6 && longestHold <= 15, `cut ${index + 1}: ${poses.size} poses, hold ${longestHold}`);
  assert.equal(animations.size, 1);
  const cut = { id: `aura-cut-${String(index + 1).padStart(2, '0')}`, start, duration, slot, character: names[slot],
    animations: [...animations], uniquePoses: poses.size, longestHoldSeconds: longestHold / 30, restingFrames: 0,
    reelStart: Number(reelAt.toFixed(2)) };
  reelAt += duration;
  return cut;
});
const reelSeconds = Number(reelAt.toFixed(2));
assert.equal(new Set(cuts.flatMap(c => c.animations)).size, 5);

const filters = cuts.map((cut, i) => `[0:v]trim=start=${cut.start}:duration=${cut.duration},setpts=PTS-STARTPTS,setsar=1,fps=30[c${i}]`);
filters.push(cuts.map((_, i) => `[c${i}]`).join('') + `concat=n=${cuts.length}:v=1:a=0[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', resolve(root, master), '-filter_complex', filters.join(';'), '-map', '[out]',
  '-c:v', 'libx264', '-crf', '17', '-preset', 'slow', '-g', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', resolve(root, reel)], { stdio: 'inherit' });
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolve(root, reel)], { encoding: 'utf8' }));
assert(Math.abs(Number(probe.format.duration) - reelSeconds) < 0.04);

const manifest = {
  revision: 26, game: 'aura', p1: capture.p1, p2: capture.p2,
  capture: { dir: captureDir, sourceCommit: capture.sourceCommit, gameDiffHash: capture.gameDiffHash, method: capture.method,
    masterSha256: hash(master), captureJsonSha256: hash(`${captureDir}/capture.json`), seconds: capture.seconds,
    scores: [frames[0].scores, frames.at(-1).scores] },
  reel, reelSha256: hash(reel), reelSeconds, cuts,
  note: 'Real Aura gameplay, frame-exact at 30 fps, audited per frame from capture.json. Native trims concatenated once at CRF 17. No retiming, interpolation or inference.',
};
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`aura reel v26: ${cuts.length} cuts, ${reelSeconds}s; poses ${cuts.map(c => c.uniquePoses).join('/')}`);
