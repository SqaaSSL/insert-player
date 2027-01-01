# Launch films v26: Fight, Aura and the multigame cut (2027-01-01)

Three films from fresh frame-exact captures of the current engine, assembled
with the v25 method (HyperFrames 0.8.40, native trims, voice frozen to one WAV,
carve 0.25, voice 0.82, music 1, 5 s end card, 0.3 s terminal fade). No new
inference: every voice line is an approved Orus take re-sliced at measured
silence (peaks below -50 dBFS within ±10 ms of each cut). The private Neon
Arena bed `assets/generated/launch-bed-aura-v21.wav` runs from zero in all
three. Candidates for review; nothing is published.

## Captures (`assets/captures/`, gitignored; `capture.json` and `master.mp4` kept)

| id | mode | players | seconds | script |
| --- | --- | --- | --- | --- |
| `fight-antonio-player-one-v26` | fight | Antonio vs Player One, Executive Rumble | 60 | `capture-identity-gameplay.mjs` |
| `aura-trump-rosalia-v26c` | aura | Donald Trump vs Rosalía | 40 | `capture-identity-gameplay-v26.mjs` |
| `rush-player-one-elon-v26b` | rush | Player One + Elon Musk (CPU ally) | 40 | `capture-identity-gameplay-v26.mjs` |

`capture-identity-gameplay-v26.mjs` is the v23 script minus the Aura HUD
portrait probe (the scene no longer exposes it), plus the Rush "Ready when you
are" sheet and the canvas box recorded for cropping. All captures ran against
a local Vite on the public Arcade API at commit `4d4000a`.

## Reels (native trims concatenated once, CRF 17)

- `build-fight-reel-v26.mjs` → `assets/fight-reel-antonio-v26.mp4`, 8 cuts, 13.7 s (`provenance/fight-launch-v26-cuts.json`).
- `build-aura-reel-v26.mjs` → `assets/aura-reel-trump-rosalia-v26.mp4`, 7 audited moves, 13 s (`provenance/aura-launch-v26-cuts.json`; per-frame audit as v24/v25).
- `build-rush-reel-v26.mjs` → `assets/rush-reel-player-one-v26.mp4`, 2 cuts, 5.5 s, cropped to the recorded canvas box and scaled to 1080p (`provenance/rush-launch-v26-cuts.json`).

## Voice (`build-*-launch-voice-v26.mjs`, captions written beside each)

- Fight: v4 "Upload a photo…arcade fighters." / v4 "Create your own fighters, then challenge each other in the arena." / v20 "Challenge your friends in Fight. Your fighters. Your rivalry." / v4 "Ready? Insert Player."
- Aura: the v22 film track `[0,15.5]`, `[18.5,21.6]`, close `[35.15,40.15]`.
- Multigame: v20 "One character. Three games." / v20 Fight line / v20 "Team up with a CPU ally in Rush." / v21 "This is Aura farming." / v21 "Hit the beat, build your flow, stack up Aura." / v4 close.

## Films (`films/<name>/index.html`, each with its own `compositions/frames/`)

| film | duration | picture | CTA | delivery render | web (CRF, bytes) | LUFS / TP |
| --- | --- | --- | --- | --- | --- | --- |
| `films/fight-v26` | 23.35 s | intro (ANTONIO card) → Fight reel → end card | CREATE YOUR FIGHTER FOR FREE | `renders/insert-player-launch-fight-v26-delivery.mp4` | 22, 10,923,624 | -19.44 / -3.80 |
| `films/aura-v26` | 22.65 s | intro → Aura reel → end card | START FARMING AURA FOR FREE | `renders/insert-player-launch-aura-v26-delivery.mp4` | 22, 5,109,801 | -18.98 / -4.02 |
| `films/games-v26` | 29.25 s | intro → Fight 6.4 s → Rush 5.5 s → Aura 7.7 s → end card | CREATE YOUR CHARACTER FOR FREE | `renders/insert-player-launch-games-v26-delivery.mp4` | 23, 11,253,077 | -19.65 / -4.13 |

The intro `01-transform-v26.html` is `01-transform.html` with the friend card
lettered ANTONIO (the demo fighter was renamed on 2027-01-01). The carve was
computed with the HyperFrames 0.10.56 media-use `carve.mjs` (0.8.40 ships no
CLI for it) at strength 0.25; rendering stayed on the pinned 0.8.40. Web audio
is PCM-identical to each delivery render. `npm run check` passed on all three
(0 errors, 0 warnings, all contrast checks).

## Not done until the owner approves

Publishing to `public/assets/`, switching `LaunchFilm.tsx`, the root CI test
strings, per-film `verify-*-v26.mjs` QA JSON and Vitest fixtures.
