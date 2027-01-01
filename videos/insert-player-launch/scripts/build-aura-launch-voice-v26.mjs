/** Aura launch v26 voice: no new inference. Re-slice the approved v22 film
 * voice track (launch-voice-aura-v22.wav: Orus, hook / flow / friends / group
 * chat, with the v4 "Ready? Insert Player." close) at measured silence into a
 * 22.65 s film: the Fight and Rush side-activity lines are dropped. Output is
 * one 48 kHz stereo WAV at film length plus captions and the manifest. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
const FILM = 22.65;
const source = 'assets/generated/launch-voice-aura-v22.wav';
const output = 'assets/generated/launch-voice-aura-v26.wav';
const manifestPath = 'provenance/aura-launch-v26-voice.json';
const captionPath = 'provenance/aura-launch-v26-en.vtt';
for (const path of [output, manifestPath, captionPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);
const v22 = JSON.parse(readFileSync(resolve(root, 'provenance/aura-launch-v22-cues.json')));

// Source ranges on the v22 track and where they land in this film.
const ranges = [
  { range: [0, 15.5], at: 0, roles: ['aura-hook', 'aura-flow', 'aura-friends'] },
  { range: [18.5, 21.6], at: 15.9, roles: ['aura-social'] },
  { range: [35.15, 40.15], at: 19.6, roles: ['brand-close'] },
];
for (let i = 1; i < ranges.length; i++) assert(ranges[i].at >= ranges[i - 1].at + ranges[i - 1].range[1] - ranges[i - 1].range[0]);
assert(ranges.at(-1).at + ranges.at(-1).range[1] - ranges.at(-1).range[0] <= FILM + 2.5); // the close may run under the end card's silence
const peakDb = at => {
  const r = spawnSync('ffmpeg', ['-ss', String(Math.max(0, at - 0.01)), '-t', '0.02', '-i', resolve(root, source), '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(r.stderr.match(/max_volume: ([-\d.]+) dB/)[1]);
};
const silence = ranges.flatMap(r => r.range.filter(edge => edge > 0 && edge < 40.15).map(at => ({ at, peakDb: peakDb(at) })));
for (const point of silence) assert(point.peakDb < -55, `Cut in speech at ${point.at}s (${point.peakDb} dB)`);

const filters = ranges.map((r, i) => `[0:a]atrim=start=${r.range[0]}:end=${r.range[1]},asetpts=PTS-STARTPTS,adelay=${Math.round(r.at * 1000)}|${Math.round(r.at * 1000)}[v${i}]`);
filters.push(ranges.map((_, i) => `[v${i}]`).join('') + `amix=inputs=${ranges.length}:normalize=0,apad,atrim=duration=${FILM}[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', resolve(root, source), '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', resolve(root, output)], { stdio: 'inherit' });

const round = n => Number(n.toFixed(2));
const captions = ranges.flatMap(r => v22.captions
  .filter(c => c.start >= r.range[0] && c.end <= r.range[1])
  .map(c => ({ start: round(r.at + c.start - r.range[0]), end: round(r.at + c.end - r.range[0]), text: c.text })));
assert.equal(captions.length, 6);
const stamp = seconds => `00:${String(Math.floor(seconds)).padStart(2, '0')}.${String(Math.round(seconds * 1000) % 1000).padStart(3, '0')}`;
writeFileSync(resolve(root, captionPath), 'WEBVTT\n\n' + captions.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}`).join('\n\n') + '\n', { flag: 'wx' });
const manifest = { revision: 26, game: 'aura', duration: FILM, source, sourceSha256: hash(source), output, sha256: hash(output),
  newInference: false, playbackRate: 1, ranges, silence, captions };
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`aura voice v26: ${ranges.length} ranges, ${FILM}s, no inference; cut peaks ${silence.map(p => p.peakDb).join(', ')} dB`);
