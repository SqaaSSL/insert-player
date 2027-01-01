# Launch films v27: Fight against the champions (2027-01-01)

Owner direction after reviewing v26: the Fight film must combine several
battles and show the celebrities, like the old four-stage montage, instead
of one Antonio vs Player One round. v27 replaces only the Fight footage; the
intro, voice, music bed, carve, labels, end card and timeline of the v26
Fight and multigame films are unchanged (the rendered audio is bit-identical
to the v26 delivery renders). Aura v26 stands.

## Captures (`assets/captures/fight-antonio-*-v27`, gitignored)

Four 40 s frame-exact rounds with `capture-identity-gameplay-v27.mjs` (the
v26 script plus `CAPTURE_STAGE`, recorded in `capture.json`):

| capture | opponent | stage | outcome of round 1 |
| --- | --- | --- | --- |
| `fight-antonio-trump-v27` | Donald Trump | Executive Rumble | Trump wins (KO 26.0 s) |
| `fight-antonio-elon-v27` | Elon Musk | Mars Incorporated | Antonio wins (KO 35.2 s) |
| `fight-antonio-rosalia-v27` | Rosalía | Tablao 3000 | Antonio wins (KO 29.5 s) |
| `fight-antonio-lamine-v27` | Lamine Yamal | La Jaula 304 | Antonio wins (KO 26.3 s) |

The first two attempts died: the capture asserts every HUD name is fully
readable and "DONALD TRUMP" was clipped at 1080p ("DONALD TRU…", the stage
label also ended in an ellipsis), and Arcade champions showed an initial
instead of a face because the roster never fetched a source view. Fixed in
the game first (PR #383: name 16px, tag 9px, two-line match label,
`includePortraitSource` fetches the clean side view for Fight), then all
four captured again against a local Vite with that fix applied
(`gameDiffHash` in each `capture.json` covers the uncommitted diff at the
time; the fix is commit e7e4106 on this branch). Editing `src/` while a
capture runs reloads the page and kills it: never do that.

## Reel (`build-fight-reel-v27.mjs`)

`assets/fight-reel-champions-v27.mp4`, 13.7 s (exactly the v26 reel slot), 8
native trims at CRF 17 chosen on 4 fps contact sheets and 10 fps strips
(`provenance/fight-launch-v27-selections.json`, manifest
`fight-launch-v27-cuts.json`):

| # | source | start | s | what |
| --- | --- | --- | --- | --- |
| 1 | Trump | 0.2 | 1.8 | Antonio leaps in, Trump's jump kick connects |
| 2 | Trump | 13.4 | 1.5 | Trump SUPER fireball |
| 3 | Elon | 14.2 | 1.6 | Elon's jump kick, Antonio answers with a SUPER |
| 4 | Elon | 28.2 | 1.6 | Antonio's fireball, Elon jumps |
| 5 | Lamine | 2.3 | 1.4 | Lamine leaps, Antonio's counter sends him flying |
| 6 | Lamine | 24.3 | 1.6 | Antonio SUPER fireball on Lamine |
| 7 | Rosalía | 10.4 | 1.2 | Antonio SUPER on Rosalía |
| 8 | Rosalía | 29.0 | 3.0 | K.O. on Rosalía and the victory pose |

## Films

`films/fight-v27` is `films/fight-v26` with the reel swapped (same 23.35 s
timeline, voice `launch-voice-fight-v26.wav`, carve, labels, CTA).
`films/games-v27` is `films/games-v26` with its three Fight trims taken from
the new reel at 0/1.8, 7.9/1.6 and 10.7/3.0 (Trump leap, Lamine SUPER,
Rosalía KO); Rush and Aura trims unchanged. `npm run check` passed on both.

| film | duration | delivery | web (CRF, bytes) | LUFS / TP |
| --- | --- | --- | --- | --- |
| `films/fight-v27` | 23.35 s | `renders/insert-player-launch-fight-v27-delivery.mp4` | 24, 10,533,698 | -19.1 / -3.8 |
| `films/games-v27` | 29.25 s | `renders/insert-player-launch-games-v27-delivery.mp4` | 23, 11,711,541 | -19.4 / -4.1 |

Web audio is PCM-identical to each delivery render, and each delivery audio
is PCM-identical to the v26 delivery of the same film (`cmp` on decoded
WAVs). The Fight web encode needed CRF 24 to stay under 12 MiB (CRF 22 gave
13.9 MB: four stages compress worse than one).

## Not done until the owner approves

Publishing to `public/assets/`, switching `LaunchFilm.tsx`, the root CI test
strings, per-film `verify-*-v27.mjs` QA JSON and Vitest fixtures; deleting
the capture PNG frames (8.8 GB with v26; `master.mp4` + `capture.json` stay).
