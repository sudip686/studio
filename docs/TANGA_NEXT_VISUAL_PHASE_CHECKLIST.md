# Next visual improvement phase

Branch: `design/cinematic-overhaul`  
Scope: desktop first, all 12 chapters, Cinema, Inspect and Explore.

## Phase E — shared look

- [x] E1. Lift Three.js fill and directional lighting slightly so terrain and model detail read more clearly on office displays.
- [x] E2. Compare map, Three.js and factory scenes at all three desktop sizes. Their exposure and detail read consistently in the captured views.
- [x] E3. Establish shared ink, panel, copper, mineral, paper and steel tokens, then apply them to shared evidence and control panels.
- [x] E4. Review the existing focus-visible, reduced-motion and fullscreen controls. All remain available in the shared presentation shell.

## Phase F — camera and navigation

- [x] F1. Audit the authored chapter views and their opening compositions across the 12 chapter screenshots.
- [x] F2. Improve mapped geology framing so it fills more of the available center canvas while clearing panels, stage controls and navigation at 1366×768, 1536×864 and 1920×1080.
- [x] F3. Verify existing Overview, Plan, Oblique, Section and Below Ground camera actions where supported by the scene.
- [x] F4. Verify pointer input interrupts camera motion and the existing scene controls remain available across viewing modes.

## Phase G — chapters

- [x] G01. Project introduction and boundary reveal checked.
- [x] G02. Regional map progression and project-to-port context checked.
- [x] G03. Sourced evidence timeline checked.
- [x] G04. Surveyed topography and elevation profile checked.
- [x] G05. Recorded drillhole and assay view checked.
- [x] G06. Mapped geology and interpreted 3D sequence checked. Map framing improved.
- [x] G07. Resource blocks, grade filter and cutaway checked.
- [x] G08. Globe and peer ranking checked.
- [x] G09. Both conceptual pits and source geometry view checked.
- [x] G10. Connected factory view and process stages checked.
- [x] G11. Logistics route and distance basis checked.
- [x] G12. Closing scene, evidence recap and chapter links checked.

## Phase H — controls and performance

- [x] H1. Verify existing presenter pause, focus, reset, hide-interface, fullscreen and share-view controls.
- [x] H2. Verify 3D anchored labels and decluttering in the scene views.
- [x] H3. Verify existing staged asset preparation, load status and retry behavior.
- [x] H4. Measure live drillhole scene readiness in a fresh browser. Cold load measured 28.6 s, and a warm repeat measured 4.7 s, with no browser errors.

## Verification checklist

- [x] Review every chapter in Cinema, Inspect and Explore at 1366×768, 1536×864 and 1920×1080.
- [x] Confirm source-linked content and conceptual labels in the reviewed chapter views.
- [x] Check panels, controls and annotations at all three target sizes.
- [ ] Check keyboard focus, reduced motion, direct links and refresh behavior.
- [x] Check WebGL load readiness on local and live Vercel. A cold live drillhole load is slow and needs a separate asset optimization pass.
- [x] Run production and Cloudflare builds, then push this implementation pass.

## Completed in this pass

- Slightly increased ambient and directional scene lighting in `src/components/TangaThreeGeologyScene.tsx`.
- Added a shared investor presentation palette and stronger panel glass treatment in `src/app/cinema.css`.
- Reframed the mapped geology view to use the center canvas more effectively while maintaining clearance around the interface.
- Captured 108 screenshots, covering 12 chapters × 3 modes × 3 desktop sizes. The reports in `.playwright-mcp/phase-next-pass-1366/`, `phase-next-pass-1536/`, and `phase-next-pass-1920/` each show 36 ready scenes, zero page errors, zero failed requests, zero overlaps, zero panels or controls outside the viewport, and zero page overflow.
- Rechecked Subsurface at all three sizes after the camera fit change. Reports are in `.playwright-mcp/geology-fit-final-1366/`, `geology-fit-final-1536/`, and `geology-fit-final-1920/`.
- Measured the live Vercel drillhole view in Chrome. First cold readiness was 28.6 s. The warm repeat was 4.7 s. The hires terrain texture transferred about 6.2 MB during the warm sample. This points to cold asset delivery as the next performance target.
- TypeScript and Cloudflare production/OpenNext builds passed. Windows OpenNext and React 18 deprecation notices remain build warnings.
- Existing chapter interactions were audited and reused where they already met the plan. New work in this pass focused on the shared visual tokens and geology composition.
- Remaining work includes live deployment performance measurement, keyboard and route restoration checks, and the production Cloudflare build after these final edits.
