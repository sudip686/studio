# Tanga presentation design phase A–D checklist

Branch: `design/cinematic-overhaul`  
Scope: desktop first, all 12 chapters, Cinema, Inspect and Explore where available.

## Phase A — shared foundation

- [x] A1. Unify next/previous behaviour across buttons and keyboard, including authored views. Cinema Next now shows the next authored view first, then the next chapter. Verified directly from the Geology interpreted-host view: the control advanced to the section view and updated the share URL. Screenshot review also moved the Next cue above the chapter scrubber so the two controls no longer collide.
- [ ] A2. Establish shared desktop safe areas, title scale, typography, panel spacing and contrast.
- [ ] A3. Keep scene framing clear of overlays and make reset camera easy to find.
- [ ] A4. Simplify Inspect controls and keep one clear contextual evidence panel.
- [ ] A5. Verify scene transitions, loading, reduced motion, focus and route restoration.

## Phase B — evidence story, chapters 1–8

- [ ] 01 Meet Tanga — establish location and project boundary.
- [ ] 02 Regional setting — locate project, region and coast.
- [ ] 03 Work completed — show dated, sourced evidence milestones.
- [ ] 04 Topography — explain measured relief and elevation profile.
- [ ] 05 Drilling — reveal recorded holes and selected intervals clearly.
- [ ] 06 Geology — transition from mapped units to interpreted depth.
- [ ] 07 Resource — frame the model and explain reported figures versus display filters.
- [ ] 08 Peer comparison — reveal the dated benchmark and Tanga's position transparently.

## Phase C — development story, chapters 9–11

- [ ] 09 Mine planning — connect both pits, blocks, haulage and conceptual campus.
- [ ] 10 Metallurgy — connect plant stages, animations and laboratory results.
- [ ] 11 Logistics — explain the site-to-port connection and distance basis.

## Phase D — presentation finish

- [ ] 12 Conclusion — close on verified evidence, open questions and chapter links.
- [ ] Rebalance executive tour timing across evidence, mine planning and metallurgy.
- [ ] Check Cinema, Inspect and Explore at 1366×768 and 1707×842.
- [ ] Check all authored shots, chapter navigation, scene readiness and browser console.
- [ ] Run typecheck and production/Cloudflare builds.
- [ ] Review final diff, commit and push this branch.

## Completion log

Record each completed item with the changed files, screenshot paths, viewport, mode and commit. Leave items unchecked when only the opening view or an earlier baseline screenshot has been reviewed.

- A1 changed `TangaDeckWorkbench.tsx`, `TangaCinemaLayer.tsx` and `cinema.css`. TypeScript passed. Local Chrome at 1366×768 verified the Geology Cinema cue and its transition from `framework` to `section`.
