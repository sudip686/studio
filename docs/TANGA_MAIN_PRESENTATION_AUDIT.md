# Tanga desktop presentation review

Baseline: GitHub main at `1ae95b8`, 29 November 2026. The chapter order comes from the presentation navigator. The shot IDs below come from `STORY_SHOTS` in `TangaDeckWorkbench.tsx`.

## Design direction

Keep the scene in focus. An overview establishes location and scale. A detail shot answers one question and leaves its controls within reach. Preserve the exact colour key while orbiting, and preserve the viewer's chosen subject when a filter changes.

EcoGraf's Epanko presentation pairs a whole-site aerial with labelled machinery views. Use that sequence for Tanga's conceptual plant, following the material from feed to concentrate. [EcoGraf, page 18](https://www.ecograf.com.au/wp-content/uploads/2026/11/3156984.pdf)

VRIFY's presenter guide uses a saved camera angle to recover the authored shot after live exploration. Use that principle for return-to-overview and selected-feature controls. [VRIFY presenter guide](https://help.vrify.com/en/articles/12120430-presentation-success-guide)

Black Rock Mining publishes its Mahenge project film alongside the investor presentations. Use the film as a reference when reviewing how changes of scale tell the project story. Shot timing and camera paths still require visual review. [Mahenge project film](https://blackrockmining.com.au/mahenge-graphite-project-video/)

Esri's sidecar pairs the map with a docked narrative panel and lets a reader change its subject in place. Check longer evidence panels against this pattern, especially pit grade selection and sample results. [ArcGIS StoryMaps](https://storymaps.arcgis.com/stories/82509aafc8ba435f8c1264122d299763)

## Chapter and mode checklist

Tick a cell only after inspecting the rendered scene at 1366 × 768 and 1707 × 842. Record the browser, revision, shot, interaction and evidence. Check direct entry, in-deck navigation and return from exploration. In kiosk mode also check idle advance, interaction and exit. For presenter controls check notes, layers, sources, index, fullscreen, blackout and return wherever offered. Intentional dialogs must receive focus, close reliably and restore access to the triggering control.

| Chapter | Authored shots | Detail to operate | Story | Explore | Inspect | Tour / kiosk |
|---|---|---|---|---|---|---|
| Project | licence, tested-ground | Finding the project and reading the footprint | [ ] | [ ] | [ ] | [ ] |
| Regional setting | country, tanga | Coast and project remain identifiable during zoom | [ ] | [ ] | [ ] | [ ] |
| Work completed | drilling, survey, resource, testwork | Milestone photo, caption and report | [ ] | [ ] | [ ] | [ ] |
| Topography | relief, raking-light | Slope, elevation profile and surface opacity | [ ] | [ ] | [ ] | [ ] |
| Drilling | coverage, section, intercepts | Selected hole, interval, camera and layers | [ ] | [ ] | [ ] | [ ] |
| Geology | plan, relief, framework, section | Toggle individual units, tilt and reveal interpreted depth | [ ] | [ ] | [ ] | [ ] |
| Resource | resource, grade, section | Grade filter, category, section and reported figures | [ ] | [ ] | [ ] | [ ] |
| Peer comparison | baseline, tanga-enters | Select a globe marker or row, reveal Tanga and read reporting basis | [ ] | [ ] | [ ] | [ ] |
| Mine planning | shell, pit-blocks, north-pit, south-pit, waste, feed, plant, services, tailings, campus | Both pits, grade filters, facility selection and site tour | [ ] | [ ] | [ ] | [ ] |
| Metallurgy | samples | Plant overview, individual process stages, roof opening, testwork and end uses | [ ] | [ ] | [ ] | [ ] |
| Logistics | corridor, coastal-link | Select each route and read the distance basis | [ ] | [ ] | [ ] | [ ] |
| Closing | site, port-link, decisions | Site-to-coast move, decision links, share and replay | [ ] | [ ] | [ ] | [ ] |

For each shot check the settled view and its transition. The subject, active control and navigation must remain visible. Check keyboard access, pointer hit targets, clipped text, focus restoration, panel scroll, reduced motion and scene readiness. Capture overlaps before and after a fix. Record unsupported mode combinations explicitly. A chapter-entry screenshot covers only the opening shot.

## Verified interactions

- [x] Resource filtering, keyboard grades and section controls at both desktop sizes in local Chrome. The 8% threshold displayed 2,003 source cells; returning to 3% displayed 151,987 cells. Enter and Space selected/cleared a grade without starting chapter playback. The section slider set the rendered section to 70%, and Reset restored the full model. TypeScript and the production build passed.
- [x] Drillhole source controls at both desktop sizes in local Chrome. Select TGDD1001 and TGDD1002, follow each recorded trace, verify the readout identifies that hole, stop the journey, then open Camera & surface and reset. All four follow/stop flows passed. The journey handler now also synchronizes the selected-hole control when a rendered trace starts the journey.
- [x] Fix Explore's chapter ticks touching the playback row, the command field behind the Evidence buttons and the compass partly behind the information card. The repeated 12-chapter check at both desktop sizes reported zero measured intersections or page overflow after adding the command field, Evidence group and compass to the audit. All chapter-inspection routes returned to Story. Evidence: `tmp/review/explore-results.json` and `tmp/review/explore-<chapter>-<width>.png`.
- [x] Fix Explore Metallurgy's footer crossing the stage buttons. The panel now allocates separate rows to the scene, stage strip and footer, matching the Inspect structure. At 1366 × 768 the strip ends at 598.61 px and the footer begins at 610.61 px.
- [x] Verify the pushed Explore fix on Vercel revision `6688b81f65d2`. At 1366 × 768 and 1707 × 842, the Project command field cleared Evidence, chapter ticks cleared playback, the map compass occupied its new position at (24, 180), and the page had no horizontal overflow. The alias initially served `3a3771c`, then updated on fresh navigation. Final local Next.js and Cloudflare builds passed. This hosted check covers the shared controls on Project; remaining selected-view hosted checks stay open.

- [x] Metallurgy selected-stage review in local foreground Chrome at 1366 × 768 and 1707 × 842. All five stage buttons selected their matching process area, reached settled camera/roof states and revealed the selected roof. Closing each roof updated the rendered state. The evidence board returned to the plant successfully. Flotation retains a scrollable inspector with its reported TC/recovery card visible. Captures and results: `tmp/review/plant-<width>-<stage>.png`, `tmp/review/plant-details.json`.
- [x] Remove the Inspect chapter navigator's act labels that crossed the plant footer. At 1366 × 768, the plant ends at 652 px, chapter ticks occupy 662–684 px and playback starts at 696 px. At 1707 × 842 those bounds are 726, 736–758 and 770 px respectively. Both measured layouts are clear.
- [x] Select EV-anode and refractory pathways and return to the factory at both desktop sizes in local Chrome with reduced motion enabled. All four route captures completed and both return controls restored the factory. Captures: `tmp/review/enduse-<width>-<route-index>.png`. The 1366 × 768 refractory view was visually reviewed with its header, process strip, pathway steps and disclosure visible.
- [x] Run the timed full Metallurgy sequence in foreground Chrome at 1366 × 768 with motion enabled. The five-area plant tour advanced into the anode route, the final pathway step completed and Replay pathway appeared. The production build after the navigator adjustment passed, including TypeScript and static generation.
- [x] Exercise Geology's three-stage sequence in foreground Chrome at 1366 × 768 and 1707 × 842. Hide and restore each of eight mapped units, select and clear graphitic schist, switch through mapped surface, relief and interpreted depth, then open and close the source disclosure. All six stage screenshots completed. The 1366 × 768 interpreted-depth view was visually reviewed with the seven-unit model legend, stage selector and source disclosure clear of navigation. Captures: `tmp/review/geology-<width>-<stage-index>.png`.

- [x] Run the local Chrome opening-view sweep at 1366 × 768. Eleven chapters produced Cinema and Inspect captures with zero detected intersections among the measured panels, zero document overflow and no JavaScript exceptions. Resource's initial screenshot timed out while waiting for fonts. Its separate retry captured both modes at scene-ready with no document overflow or JavaScript exceptions. Captures and measurements are in `tmp/review/`. These checks cover opening views; the chapter/mode matrix above still requires selected controls and authored detail shots.
- [x] Make transparency controls collapsible in Inspect. In local Chrome at 1366 × 768, Escape from a slider closed the control and restored focus to its button. Cinema also closed the popover on an outside pointer action. The Inspect control starts collapsed.
- [x] Reframe Geology when switching between Cinema and Inspect. The source-map shot restores its orthographic inspection camera and fits below the stage selector and above chapter navigation. Returning to Cinema restores perspective. Visually reviewed `tmp/review/geology-mode-fit-final-1366.png`; the eight mapped units remain available in the left rail.
- [x] Reduce Metallurgy Cinema bloom that obscured the campus in the opening screenshot. The refined local 1366 × 768 capture shows distinct roofs, tanks, steelwork and conveyor lines. Before: `tmp/review/metallurgy-cinema.png`; after: `tmp/review/metallurgy-bloom-refined.png`.
- [x] Build and push the refinement as `3a3771c`. TypeScript, optimized Next.js generation and Cloudflare/OpenNext packaging passed. Hosted Vercel Geology at 1366 × 768 reached ready, switched to the orthographic Inspect camera, kept transparency collapsed and had no document overflow. Its screenshot request timed out waiting for fonts; the local screenshot supplies the visual evidence.
- [x] Repeat the opening-view sweep at 1707 × 842 for the eleven chapters other than Resource. All 22 captures reached the expected map/Three.js ready state with no measured panel intersection, document overflow or JavaScript exception. The Inspect contact sheet was visually reviewed. Evidence: `tmp/review-1707/results.json` and `tmp/review-1707/inspect-contact.jpg`. Resource's screenshot timed out in the batch and is being checked separately.
- [x] Complete Resource's separate 1707 × 842 screenshot retry. Both Cinema and Inspect captures completed at scene-ready after allowing 60 seconds for screenshot delivery. The Inspect screenshot was visually reviewed: the source grade model fits between the side rails and the reported figures and grade-filter disclosure remain readable. Captures: `tmp/review-1707/resource-cinema.png` and `tmp/review-1707/resource-inspect.png`.

- [x] Booth controls in local Chrome. The cue cleared Cinema's toolbar at 1366 × 768 and 1707 × 842. Clicking the scene switched to exploration and left the chapter navigator visible after its idle timer. After 60 seconds the guided tour restarted. The Exit booth button and Escape both exited booth mode.
- [x] Closing animation in local Chrome at 1707 × 842. Opening Closing from the decisions shot displayed the full-viewport animation. Escape returned to the chapter.
- [x] Peer Comparison in Cinema presents the benchmark in two shots. Local Chrome at 1366 × 768 and 1707 × 842 showed 10 labels on entry, 11 after advancing, and 10 again after stepping back. The single 3D canvas stayed mounted and the fifth-place figure appeared only for the reveal.
- [x] Restore presenter overlays in Cinema. The Cinema layout was hiding mounted overlays and the closing animation. At 1366 × 768 and 1707 × 842 in local Chrome, the Project chapter's index, shortcuts, speaker notes, blackout and command palette opened from the keyboard and closed with Escape. Escape closed the index while a button retained focus. Manual Cinema navigation stayed visible after the idle timer expired. Closing playback and kiosk behavior still need a rendered check.

- [x] Mine Planning, Inspect, North and South pit. On Vercel preview `92f4750`, select each pit and toggle the highest grade band on and off. At both desktop sizes all eight selections retained the correct pit in the share URL and the 3D renderer. The four filters form two aligned rows. Screenshot at 1366 × 768: `.playwright-mcp/main-pit-inspect-1366.png`.
- [x] Correct the South pit detail extending under the desktop side panels. The individual pit shots now fit the projected crest and floor between the side controls. The inspector keeps the pit name visible during scrolling. Local Chrome showed the South shell clear of both rails at 1366 × 768. For North and South at 1366 × 768 and 1707 × 842, operating the grade control kept the heading inside the panel and preserved the selected pit, with zero document overflow.
