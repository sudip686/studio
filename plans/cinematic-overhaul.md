# Cinematic overhaul — branch `design/cinematic-overhaul`
Full plan: https://claude.ai/artifact/FaVrsac1SQjP2hKbtGp8Aa
Rules: keep Next/Cesium/Three/overlay-slot architecture. Keep evidence tags (Conceptual / Illustrative / Indicated) visible. 60fps @1920x1080. Verify with one 1366x768 screenshot per chapter into tmp/shots.

## P0 (do first, one commit each)
1. Cinema/Inspect mode: default Cinema = title + hero number + hairline progress; all panels/legends/tools hidden. Key `I` / tap toggles Inspect (existing panels slide in).
2. Replace both nav bars with one auto-hiding 12-tick scrubber grouped by act.
3. One type system: wide grotesk display (titles 56-72px, hero numbers 120-160px) + mono for data. Remove serif/sans mix. Tokens in tokens.css / tailwind.config.ts.
4. Palette: #0B0D10 base, warm-silver text, orange ONLY for Tanga.
5. Shared post stack both engines: ACES tonemap, selective bloom, fog/atmosphere, low sun, vignette, grain, DoF on close-ups. Cesium PostProcessStageLibrary; Three EffectComposer. Terrain grade teal/orange, greens -40% sat.
6. Fix Ch06 (host rock): dark theme, geology draped on 3D terrain.

## P1
Spline camera flights between chapters (2.5-4s ease); hex-tile wipe for Cesium<->Three switches; cold-open graphite flake -> orbit -> dive to Tanga; closing bookend reverses it; hero-number lockups.

## P2 hero per chapter
01 flake dive · 02 night globe + light pillars · 03 four visual beats · 04 laser sweep + contours · 05 glass ground, drillholes descend · 06 geology peel/exploded layers · 07 voxel assembly + cut-off sweep, "148 Mt" · 08 skyline monoliths · 09 pit time-lapse day->dusk · 10 hologram plant + flake return · 11 drone chase light trail · 12 reverse bookend + 3 hex beacons.

## P3
Ambient sound, presenter remote, 4K kiosk polish, perf pass with adaptive post level.
