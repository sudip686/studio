# Studio — Next.js + Cesium + Three.js mine presentation
Be brief. No preamble, no recaps.

## Commands
- dev: `npm run dev` (port 9004) · typecheck: `npm run typecheck` · lint: `npm run lint`
- build: `npm run build` · deploy: `npm run cf:deploy`

## Layout
- `src/` app code · `scripts/` build/verify · `public/` assets (big files on R2) · `docs/`, `plans/` specs

## Rules
- Next.js here has breaking changes: check `node_modules/next/dist/docs/` before new APIs.
- Keep Next/Cesium/Three/overlay-slot architecture; reuse viewer controls + HUD components.
- No unsupported resource/reserve claims; show uncertainty.
- Don't read: node_modules, .next*, *.png, *.bin, geojson, logs, lockfile (denied in settings).
- Grep/Glob targeted paths in `src/`; never list repo root recursively.
- UI changes: one screenshot at 1366x768, save to `tmp/` only.
- Roles: see AGENTS.md (read only when task needs it).
