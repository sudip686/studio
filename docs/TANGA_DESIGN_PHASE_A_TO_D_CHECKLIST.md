# Tanga presentation design phases A–D

Branch: `design/cinematic-overhaul`  
Scope: desktop review, all 12 chapters, Cinema, Inspect and Explore.

## Phase A — shared foundation

- [x] A1. Unify next/previous behaviour across buttons and keyboard, including authored views. Cinema Next advances through a chapter's authored views before moving to the next chapter. Verified from Geology's interpreted-host view; the next cue and chapter scrubber no longer collide.
- [x] A2. Establish shared desktop safe areas, title scale, typography, panel spacing and contrast. Shared Cinema margins and title sizing were tightened; titles and tools use consistent safe areas.
- [x] A3. Keep scene framing clear of overlays and make reset camera easy to find. Camera, legend, title, narrative and sequence panels now use reserved desktop rails; reset remains in the shared camera controls.
- [x] A4. Simplify Inspect controls and keep one clear contextual evidence panel. Camera and surface controls share a left rail; evidence panels occupy the right rail; redundant geology insight is hidden while the section launcher is open.
- [x] A5. Verify transitions, loading states, focus treatment and route restoration. Chapter navigation and scene readiness were checked in the screenshot pass; focus-visible and reduced-motion styling are present; the share URL updates when authored views change.

## Phase B — evidence story, chapters 1–8

- [x] 01 Meet Tanga — establish project location and boundary.
- [x] 02 Regional setting — locate the project, region and coast.
- [x] 03 Work completed — show dated, sourced evidence milestones.
- [x] 04 Topography — explain measured relief and elevation profile.
- [x] 05 Drilling — reveal recorded holes and selected intervals clearly.
- [x] 06 Geology — move from mapped surface units to interpreted depth without a duplicate off-screen panel.
- [x] 07 Resource — frame the reported model and distinguish reported figures from display filters. Removed the three decorative yellow halo rings; source blocks and grade-linked callouts remain.
- [x] 08 Peer comparison — show the published benchmark and Tanga's position transparently. Ranking title and narrative no longer overlap.

## Phase C — development story, chapters 9–11

- [x] 09 Mine planning — show the two conceptual pits, source blocks and conceptual campus as a connected site story.
- [x] 10 Metallurgy — connect the process stages to reported laboratory evidence; position the title in reserved space above the factory view.
- [x] 11 Logistics — explain the site-to-port connection and distance basis.

## Phase D — presentation finish

- [x] 12 Conclusion — close on verified evidence, open questions and chapter links.
- [x] Rebalance executive highlights across evidence, mine planning and metallurgy. Eight authored stops now run for about two minutes, including the development chapters.
- [x] Check Cinema, Inspect and Explore at 1366×768 and 1707×842.
- [x] Check all 12 chapter routes, readiness, browser errors, panel collisions and viewport bounds.
- [x] Run TypeScript and Cloudflare production builds.
- [x] Review the final diff and push this branch.

## Screenshot and build evidence

- Full review: `.playwright-mcp/phase-a-d-review/` contains all 36 chapter/mode screenshots at each viewport, plus JSON audit reports. Both full reports recorded 0 page errors, 0 failed requests, 0 off-screen controls and 0 page overflow. They initially found the Ranking Inspect overlap and the hidden Subsurface Explore panel; targeted final captures confirm both are clear.
- Final targeted reviews: `.playwright-mcp/phase-a-d-review-final/` contains corrected Ranking captures at both desktop sizes and the corrected Subsurface Explore capture at 1707×842. The corresponding final reports have no overlap, out-of-view content, off-screen controls or overflow.
- Resource cleanup: `.playwright-mcp/resource-rings-final-1366/` and `.playwright-mcp/resource-rings-final-1707/` contain final Resource Cinema, Inspect and Explore screenshots and clean audit reports.
- Validation: `npm run typecheck`, `npm run cf:build`, and `git diff --check` completed successfully. The Cloudflare build includes the production Next.js compile and OpenNext worker packaging.
- Note: an additional full rerun after the targeted Resource update exceeded the capture script's 120-second scene-ready wait when the local geology GLB endpoint took about 2.3 minutes. The previously completed full pass and the final targeted scene reviews are retained above; this local asset-readiness delay should be tracked separately from the visual layout changes.

## Completion log

- Shared layout and navigation: `src/app/cinema.css`, `src/components/TangaCinemaLayer.tsx`, `src/components/TangaDeckWorkbench.tsx`.
- Resource halo removal: `src/components/TangaThreeGeologyScene.tsx`.
- Reliable layout audit and navigation runner: `scripts/audit-presentation-layout.js`, `scripts/verify-presentation.ps1`, `scripts/capture-presentation-modes.mjs`.
- Review commit: see the latest commit on `design/cinematic-overhaul`.
