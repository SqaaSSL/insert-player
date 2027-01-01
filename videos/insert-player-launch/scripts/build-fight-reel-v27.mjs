/** Fight launch v27: four real rounds of Antonio against the Arcade
 * champions (Trump on Executive Rumble, Elon on Mars Incorporated, Rosalía on
 * Tablao 3000, Lamine on La Jaula 304), frame-exact on the current engine,
 * cut into one 13.7 s reel that drops into the v26 Fight film timeline
 * unchanged (same voice, same carve, same end card). Native trims
 * concatenated once; no retiming, interpolation or inference. Refuses to
 * overwrite any existing output. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const reel = 'assets/fight-reel-champions-v27.mp4';
const manifestPath = 'provenance/fight-launch-v27-cuts.json';
const REEL_SECONDS = 13.7; // must equal the v26 fight-reel slot
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
for (const path of [reel, manifestPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);

const captures = Object.fromEntries(['trump', 'elon', 'rosalia', 'lamine'].map(key => {
  const dir = `assets/captures/fight-antonio-${key}-v27`;
  const capture = JSON.parse(readFileSync(resolve(root, `${dir}/capture.json`)));
  assert.equal(capture.mode, 'fight'); assert.equal(capture.fps, 30); assert.equal(capture.p1, 'Antonio');
  assert.equal(capture.frames.length, capture.seconds * 30);
  return [key, { dir, master: `${dir}/master.mp4`, capture }];
}));

// Source seconds in each 40 s master, chosen on contact sheets (see
// provenance/FILMS_V27.md). Filled in after review.
const selections = JSON.parse(readFileSync(resolve(root, 'provenance/fight-launch-v27-selections.json'), 'utf8'));
let reelAt = 0;
const cuts = selections.map((cut, index) => {
  const source = captures[cut.source];
  assert(source, `unknown capture ${cut.source}`);
  const frames = Math.round(cut.duration * 30);
  const firstFrame = Math.round(cut.start * 30);
  assert(firstFrame + frames <= source.capture.frames.length, `${cut.id}: past the end of the master`);
  const entry = { id: `fight-cut-${String(index + 1).padStart(2, '0')}`, ...cut, opponent: source.capture.p2, stage: source.capture.stage, firstFrame, frames, reelStart: Number(reelAt.toFixed(2)) };
  reelAt += cut.duration;
  return entry;
});
const reelSeconds = Number(reelAt.toFixed(2));
assert.equal(reelSeconds, REEL_SECONDS, `reel ${reelSeconds}s must fill the ${REEL_SECONDS}s slot`);
assert(new Set(cuts.map(c => c.source)).size === 4, 'every champion appears');

const inputs = Object.keys(captures);
const filters = cuts.map((cut, i) => `[${inputs.indexOf(cut.source)}:v]trim=start=${cut.start}:duration=${cut.duration},setpts=PTS-STARTPTS,setsar=1,fps=30[c${i}]`);
filters.push(cuts.map((_, i) => `[c${i}]`).join('') + `concat=n=${cuts.length}:v=1:a=0[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', ...inputs.flatMap(key => ['-i', resolve(root, captures[key].master)]), '-filter_complex', filters.join(';'), '-map', '[out]',
  '-c:v', 'libx264', '-crf', '17', '-preset', 'slow', '-g', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', resolve(root, reel)], { stdio: 'inherit' });
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolve(root, reel)], { encoding: 'utf8' }));
const video = probe.streams.find(s => s.codec_type === 'video');
assert.equal(video.width, 1920); assert.equal(video.height, 1080); assert.equal(video.r_frame_rate, '30/1');
assert(Math.abs(Number(probe.format.duration) - reelSeconds) < 0.04, `reel ${probe.format.duration}s vs plan ${reelSeconds}s`);

const manifest = {
  revision: 27, game: 'fight', p1: 'Antonio',
  captures: Object.fromEntries(Object.entries(captures).map(([key, c]) => [key, { dir: c.dir, opponent: c.capture.p2, stage: c.capture.stage, sourceCommit: c.capture.sourceCommit, gameDiffHash: c.capture.gameDiffHash, method: c.capture.method,
    masterSha256: hash(c.master), captureJsonSha256: hash(`${c.dir}/capture.json`), seconds: c.capture.seconds }])),
  reel, reelSha256: hash(reel), reelSeconds, cuts,
  note: 'Real gameplay, frame-exact at 30 fps, four rounds against the Arcade champions; cuts are native trims concatenated once at CRF 17. No retiming, interpolation or inference.',
};
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`fight reel v27: ${cuts.length} cuts, ${reelSeconds}s, ${manifest.reelSha256.slice(0, 12)}`);
