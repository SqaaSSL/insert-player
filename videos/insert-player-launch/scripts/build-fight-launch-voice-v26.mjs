/** Fight launch v26 voice: no new inference. Re-slice two approved Orus takes
 * at measured silence (peaks below -55 dBFS within ±10 ms of every cut):
 *   tts-launch-friends-v4.wav        "Upload a photo. Insert Player turns you and
 *                                     your friends into arcade fighters." /
 *                                     "Create your own fighters, then challenge
 *                                     each other in the arena." / "Ready? Insert Player."
 *   tts-launch-three-games-v20-matched.wav
 *                                    "Challenge your friends in Fight. Your
 *                                     fighters. Your rivalry."
 * Output is one 48 kHz stereo WAV at film length (the carve decoder ignores
 * trims on split audio tags), plus captions and the edit manifest. Refuses to
 * overwrite any existing output. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
const FILM = 23.35;
const takes = {
  friends: 'assets/generated/tts-launch-friends-v4.wav',
  games: 'assets/generated/tts-launch-three-games-v20-matched.wav',
};
const output = 'assets/generated/launch-voice-fight-v26.wav';
const manifestPath = 'provenance/fight-launch-v26-voice.json';
const captionPath = 'provenance/fight-launch-v26-en.vtt';
for (const path of [output, manifestPath, captionPath]) assert(!existsSync(resolve(root, path)), `Preserve existing version: ${path}`);

const cues = [
  { source: 'friends', range: [0, 5.6], at: 0, text: 'Upload a photo. Insert Player turns you and your\nfriends into arcade fighters.', speech: [0.3, 5.39] },
  { source: 'friends', range: [5.6, 9.58], at: 6.4, text: 'Create your own fighters, then challenge each other\nin the arena.', speech: [6.1, 9.58] },
  { source: 'games', range: [2.9, 7.3], at: 11.2, text: 'Challenge your friends in Fight. Your fighters.\nYour rivalry.', speech: [3.08, 7.3] },
  { source: 'friends', range: [9.58, 12.04], at: 18.8, text: 'Ready? Insert Player.', speech: [9.58, 11.8] },
];
for (let i = 1; i < cues.length; i++) assert(cues[i].at >= cues[i - 1].at + (cues[i - 1].range[1] - cues[i - 1].range[0]), 'Cues must not overlap');
assert(cues.at(-1).at + cues.at(-1).range[1] - cues.at(-1).range[0] <= FILM);

// Every cut must land in silence on the source take.
const peakDb = (file, at) => {
  const r = spawnSync('ffmpeg', ['-ss', String(Math.max(0, at - 0.01)), '-t', '0.02', '-i', resolve(root, file), '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(r.stderr.match(/max_volume: ([-\d.]+) dB/)[1]);
};
const silence = cues.flatMap(cue => cue.range.filter(edge => edge > 0).map(edge => ({ source: cue.source, at: edge, peakDb: peakDb(takes[cue.source], edge) })));
for (const point of silence) assert(point.peakDb < -55, `Cut in speech: ${point.source} @ ${point.at}s (${point.peakDb} dB)`);

const inputs = Object.values(takes).flatMap(file => ['-i', resolve(root, file)]);
const index = { friends: 0, games: 1 };
const filters = cues.map((cue, i) =>
  `[${index[cue.source]}:a]atrim=start=${cue.range[0]}:end=${cue.range[1]},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(cue.at * 1000)}|${Math.round(cue.at * 1000)}[v${i}]`);
filters.push(cues.map((_, i) => `[v${i}]`).join('') + `amix=inputs=${cues.length}:normalize=0,apad,atrim=duration=${FILM}[out]`);
execFileSync('ffmpeg', ['-v', 'error', '-n', ...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', resolve(root, output)], { stdio: 'inherit' });

const round = n => Number(n.toFixed(2));
const captions = cues.map(cue => ({ start: round(cue.at + cue.speech[0] - cue.range[0]), end: round(cue.at + cue.speech[1] - cue.range[0]), text: cue.text }));
const stamp = seconds => `00:${String(Math.floor(seconds)).padStart(2, '0')}.${String(Math.round(seconds * 1000) % 1000).padStart(3, '0')}`;
writeFileSync(resolve(root, captionPath), 'WEBVTT\n\n' + captions.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}`).join('\n\n') + '\n', { flag: 'wx' });
const manifest = {
  revision: 26, game: 'fight', duration: FILM, output, sha256: hash(output), newInference: false, playbackRate: 1,
  sources: Object.fromEntries(Object.entries(takes).map(([key, file]) => [key, { file, sha256: hash(file) }])),
  cues, silence, captions,
};
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`fight voice v26: ${cues.length} cues, ${FILM}s, no inference; cut peaks ${silence.map(p => p.peakDb).join(', ')} dB`);
