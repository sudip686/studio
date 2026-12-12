# Next visual improvement phase

Branch: `design/cinematic-overhaul`  
Scope: desktop first, all 12 chapters, Cinema, Inspect and Explore.

## Phase E — shared look

- [x] E1. Lift Three.js fill and directional lighting slightly so terrain and model detail read more clearly on office displays.
- [ ] E2. Align map, Three.js and factory exposure through screenshot comparison.
- [ ] E3. Finalize shared colour tokens, type scale and panel density.
- [ ] E4. Review focus, reduced-motion and fullscreen presentation behavior.

## Phase F — camera and navigation

- [ ] F1. Audit and author a distinct opening camera for every chapter.
- [ ] F2. Fit the camera to the unobstructed canvas when panels open.
- [ ] F3. Add consistent Home, Plan, Oblique, Section and Below Ground camera presets where the data supports them.
- [ ] F4. Keep camera motion interruptible and preserve orientation across Cinema, Inspect and Explore.

## Phase G — chapters

- [ ] G01. Project introduction and boundary reveal.
- [ ] G02. Regional map progression and project-to-port context.
- [ ] G03. Evidence timeline using sourced project photography.
- [ ] G04. Low altitude topography flight and synchronized elevation profile.
- [ ] G05. Recorded drillhole journey with depth and assay context.
- [ ] G06. Mapped geology to interpreted 3D model transition.
- [ ] G07. Drill evidence to resource block model reveal.
- [ ] G08. Globe and readable peer ranking transition.
- [ ] G09. Two-pit mine planning flyover with source geometry preserved.
- [ ] G10. Continuous factory view with staged process reveal.
- [ ] G11. Ground-following logistics route and distance basis.
- [ ] G12. Site-to-orbit closing sequence with evidence links.

## Phase H — controls and performance

- [ ] H1. Presenter pause, focus, reset, hide-interface and share-view controls.
- [ ] H2. World-anchored labels with decluttering and depth behavior.
- [ ] H3. Preload next-scene assets and show a clear lightweight loading state.
- [ ] H4. Measure interaction and load performance on the live deployment.

## Verification checklist

- [ ] Review every chapter and authored camera in Cinema, Inspect and Explore.
- [ ] Confirm source-linked values and label conceptual elements.
- [ ] Check panels, controls and annotations at 1366×768, 1536×864 and 1920×1080.
- [ ] Check keyboard focus, reduced motion, direct links and refresh behavior.
- [ ] Check WebGL performance and recovery on local and live Vercel builds.
- [ ] Run production and Cloudflare builds, then push the completed pass.

## Completed in this pass

- Slightly increased ambient and directional scene lighting in `src/components/TangaThreeGeologyScene.tsx`. This is a shared lighting adjustment. Chapter-specific exposures and screenshot validation remain open.
