/** Multigame launch v26 voice: no new inference. Approved Orus takes sliced at
 * measured silence:
 *   v20 "One character. Three games." / "Challenge your friends in Fight. Your
 *       fighters. Your rivalry." / "Team up with a CPU ally in Rush."
 *   v21 "This is Aura farming. Hit the beat, build your flow, stack up Aura."
 *   v4  "Ready? Insert Player."
 * One 48 kHz stereo WAV at film length, captions and the manifest. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
const FILM = 29.25;
const takes = {
  games: 'assets/generated/tts-launch-three-games-v20-matched.wav',
  aura: 'assets/generated/tts-launch-aura-farming-v21-matched.wav',
  friends: 'assets/generated/tts-launch-friends-v4.wav',
};
const output = 'assets/generated/launch-voice-games-v26.wav';
const manifestPath = 'provenance/games-launch-v26-voice.json';
const captionPath = 'provenance/games-launch-v26-en.vtt';
for (const path of [output, manifestPath, captionPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);

const cues = [
  { source: 'games', range: [0, 2.9], at: 1.2, text: 'One character. Three games.', speech: [0.19, 2.9] },
  { source: 'games', range: [2.9, 7.3], at: 4.9, text: 'Challenge your friends in Fight. Your fighters.\nYour rivalry.', speech: [3.15, 7.2] },
  { source: 'games', range: [7.4, 10.4], at: 11.3, text: 'Team up with a CPU ally in Rush.', speech: [7.49, 10.3] },
  { source: 'aura', range: [0, 2.3], at: 16.6, text: 'This is Aura farming.', speech: [0.28, 2.2] },
  { source: 'aura', range: [2.3, 7.55], at: 18.95, text: 'Hit the beat. Build your flow. Stack up Aura.', speech: [2.3, 7.5] },
  { source: 'friends', range: [9.58, 12.04], at: 25.0, text: 'Ready? Insert Player.', speech: [9.58, 11.8] },
];
for (let i = 1; i < cues.length; i++) assert(cues[i].at >= cues[i - 1].at + (cues[i - 1].range[1] - cues[i - 1].range[0]), `cue ${i} overlaps`);
assert(cues.at(-1).at + cues.at(-1).range[1] - cues.at(-1).range[0] <= FILM);
const peakDb = (file, at) => {
  const r = spawnSync('ffmpeg', ['-ss', String(Math.max(0, at - 0.01)), '-t', '0.02', '-i', resolve(root, file), '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(r.stderr.match(/max_volume: ([-\d.]+) dB/)[1]);
};
const silence = cues.flatMap(cue => cue.range.filter(edge => edge > 0).map(at => ({ source: cue.source, at, peakDb: peakDb(takes[cue.source], at) })));
for (const point of silence) assert(point.peakDb < -50, `Cut in speech: ${point.source} @ ${point.at}s (${point.peakDb} dB)`);

const files = Object.values(takes);
const index = Object.fromEntries(Object.keys(takes).map((key, i) => [key, i]));
const filters = cues.map((cue, i) =>
  `[${index[cue.source]}:a]atrim=start=${cue.range[0]}:end=${cue.range[1]},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(cue.at * 1000)}|${Math.round(cue.at * 1000)}[v${i}]`);
filters.push(cues.map((_, i) => `[v${i}]`).join('') + `amix=inputs=${cues.length}:normalize=0,apad,atrim=duration=${FILM}[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', ...files.flatMap(f => ['-i', resolve(root, f)]), '-filter_complex', filters.join(';'), '-map', '[out]', '-t', String(FILM), '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', resolve(root, output)], { stdio: 'inherit' });

const round = n => Number(n.toFixed(2));
const captions = cues.map(cue => ({ start: round(cue.at + cue.speech[0] - cue.range[0]), end: round(cue.at + cue.speech[1] - cue.range[0]), text: cue.text }));
const stamp = seconds => `00:${String(Math.floor(seconds)).padStart(2, '0')}.${String(Math.round(seconds * 1000) % 1000).padStart(3, '0')}`;
writeFileSync(resolve(root, captionPath), 'WEBVTT\n\n' + captions.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}`).join('\n\n') + '\n', { flag: 'wx' });
const manifest = { revision: 26, game: 'multigame', duration: FILM, output, sha256: hash(output), newInference: false, playbackRate: 1,
  sources: Object.fromEntries(Object.entries(takes).map(([key, file]) => [key, { file, sha256: hash(file) }])), cues, silence, captions };
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`games voice v26: ${cues.length} cues, ${FILM}s, no inference; cut peaks ${silence.map(p => p.peakDb).join(', ')} dB`);
