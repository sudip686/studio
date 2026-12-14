# Tanga desktop presentation review

## J · Visual design

- [x] Use the survey aerial in the Cinema opening and closing frames.
- [x] Keep the source photograph, date and selected evidence in Explore.
- [x] Use daylight for the processing exhibit with blueprint lighting available in the controls.
- [x] Keep the ranking chart and comparison basis visible in Cinema.
- [ ] Run a dedicated lighting, composition and anchored-label review of each scene from extreme camera angles.

## K · Camera and continuity

- [x] Use the same north-up geology opening across modes and retain the geology camera on return from Explore.
- [x] Render drill intervals at true vertical scale with recorded coordinates unchanged.
- [x] Give the full mine tour four timed stops across 45 seconds. Keep all manual shot links.
- [x] Add distinct, addressable plant, flotation and testwork views to the deck.
- [ ] Establish a common cross-section from the survey profile to the drilling, mapped geology and resource model. Confirm vertical reference and resolve the relevant collar discrepancies first. See [spatial registration audit](TANGA_SPATIAL_REGISTRATION_AUDIT_2026-10-23.md).
- [ ] Match the mine-plan arrival camera to the plant exhibit camera.

## L · Evidence and interaction

- [x] Link the closing evidence questions to the resource section, metallurgy testwork and mine overview.
- [x] Retain the dated comparator set and its basis, the separate mapped and project-stated access distances, and the conceptual scope of the mine and plant.
- [ ] Add a single coordinated observations-to-model comparison once the shared section is verified.
- [ ] Test a full guided return path from evidence to the closing view, including restarting the deck.

## M · Reliability and verification

- [x] Verify the terrain, survey and resource assets.
- [x] Check cold and repeat drilling readiness in local desktop Chrome. Repeat uses a full page reload.
- [x] Exercise Cinema, Inspect and Explore in the desktop screenshot matrix.
- [x] Open and capture all 41 authored camera stops at 1536 × 864. The three detailed mine views were opened by their share links in a separate pass.
- [ ] Confirm raster completeness on a throttled connection. Chapter readiness can precede the last visible tiles.
- [ ] Profile drill mesh decoding, GPU upload and first usable interaction in the branch deployment.
- [ ] Complete the full camera interruption, fullscreen and reduced-motion matrix.

Chrome captured 108 opening frames at 1366 × 768, 1536 × 864 and 1920 × 1080. The layout audit reported zero overlaps, offscreen controls, page overflows, failed HTTP responses or page exceptions. A targeted pass confirmed that the closing resource link opens the section and that the flotation and laboratory views render their intended content.

One local drillhole navigation pair took 11.2 s in a fresh context and 8.3 s on reload while captures were running. The deployed production baseline took 6.9 s and 4.3 s in a separate pair. These are navigation-to-ready times from separate environments and do not establish a speed improvement.

## Chapter checklist

| Chapter | Change or evidence check |
|---|---|
| 01 · Project | Survey aerial opening and source attribution. Next view retains the project terrain and boundary. |
| 02 · Regional | Satellite underlay and source map fallback for initial loading or error. |
| 03 · Evidence | Field photography and milestone selection in all modes. |
| 04 · Topography | Lead with the landform. Keep source spacing in the survey tools and use the existing A–B profile. |
| 05 · Drilling | True-scale traces and existing recorded-hole journey. |
| 06 · Geology | North-up opening, consistent orientation on mode changes and no drill legend on the geology slide. |
| 07 · Resource | Existing grade colouring and section. Clarify the role of the visible drill traces at the detail stop. |
| 08 · Peers | Dated reported values on horizontal bars beside the globe. |
| 09 · Mine concept | Overview, grade blocks in the pits, feed station and plant in the guided sequence. Source pits and blocks are unchanged. |
| 10 · Metallurgy | Daylight plant, roof-open flotation and laboratory evidence stops. |
| 11 · Port access | Consistent base imagery across modes and separate distance bases. |
| 12 · Conclusion | Survey aerial bookend and links to specific supporting views. |
