/** Fight launch v26: cut the frame-exact Antonio vs Player One capture
 * (current engine: hit flash, KO camera, announcements) into one reel the
 * composition plays as native trims. No retiming, no interpolation, no new
 * inference. Refuses to overwrite any existing output. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const captureDir = 'assets/captures/fight-antonio-player-one-v26';
const master = `${captureDir}/master.mp4`;
const reel = 'assets/fight-reel-antonio-v26.mp4';
const manifestPath = 'provenance/fight-launch-v26-cuts.json';
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
for (const path of [reel, manifestPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);
const capture = JSON.parse(readFileSync(resolve(root, `${captureDir}/capture.json`)));
assert.equal(capture.mode, 'fight');
assert.equal(capture.fps, 30);
assert.equal(capture.frames.length, 1800);

// Source seconds in the 60 s master. Chosen on contact sheets: the opening
// jump clash, the crouch exchange, a jump kick, a sparks exchange, the first
// knockdown with the white hit flash, a counter, the SUPER fireball, and the
// KO with the K.O. call and the victory pose. Round 1 only (the KO lands at
// 27.4 s; ROUND 2 starts at 30.4 s).
const selections = [
  { id: 'fight-cut-01', label: 'opening jump clash', start: 0.8, duration: 1.8 },
  { id: 'fight-cut-02', label: 'crouch exchange', start: 2.9, duration: 1.5 },
  { id: 'fight-cut-03', label: 'jump kick and hits', start: 5.4, duration: 1.7 },
  { id: 'fight-cut-04', label: 'sparks exchange', start: 8.6, duration: 1.3 },
  { id: 'fight-cut-05', label: 'knockdown with hit flash', start: 13.2, duration: 1.6 },
  { id: 'fight-cut-06', label: 'counter', start: 17.4, duration: 1.2 },
  { id: 'fight-cut-07', label: 'SUPER fireball', start: 23.4, duration: 1.6 },
  { id: 'fight-cut-08', label: 'KO call and victory pose', start: 26.6, duration: 3.0 },
];
let reelAt = 0;
const cuts = selections.map(cut => {
  const frames = Math.round(cut.duration * 30);
  const firstFrame = Math.round(cut.start * 30);
  assert(firstFrame + frames <= 1800);
  const entry = { ...cut, firstFrame, frames, reelStart: Number(reelAt.toFixed(2)) };
  reelAt += cut.duration;
  return entry;
});
const reelSeconds = Number(reelAt.toFixed(2));

const filters = cuts.map((cut, i) => `[0:v]trim=start=${cut.start}:duration=${cut.duration},setpts=PTS-STARTPTS,setsar=1,fps=30[c${i}]`);
filters.push(cuts.map((_, i) => `[c${i}]`).join('') + `concat=n=${cuts.length}:v=1:a=0[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', resolve(root, master), '-filter_complex', filters.join(';'), '-map', '[out]',
  '-c:v', 'libx264', '-crf', '17', '-preset', 'slow', '-g', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', resolve(root, reel)], { stdio: 'inherit' });
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolve(root, reel)], { encoding: 'utf8' }));
const video = probe.streams.find(s => s.codec_type === 'video');
assert.equal(video.width, 1920); assert.equal(video.height, 1080); assert.equal(video.r_frame_rate, '30/1');
assert(Math.abs(Number(probe.format.duration) - reelSeconds) < 0.04, `reel ${probe.format.duration}s vs plan ${reelSeconds}s`);

const manifest = {
  revision: 26, game: 'fight', p1: capture.p1, p2: capture.p2, stage: 'Executive Rumble',
  capture: { dir: captureDir, sourceCommit: capture.sourceCommit, gameDiffHash: capture.gameDiffHash, method: capture.method,
    masterSha256: hash(master), captureJsonSha256: hash(`${captureDir}/capture.json`), seconds: capture.seconds },
  reel, reelSha256: hash(reel), reelSeconds, cuts,
  note: 'Real gameplay, frame-exact at 30 fps; cuts are native trims concatenated once at CRF 17. No retiming, interpolation or inference.',
};
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`fight reel v26: ${cuts.length} cuts, ${reelSeconds}s, ${manifest.reelSha256.slice(0, 12)}`);
