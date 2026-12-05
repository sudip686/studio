'use client';

import {createPostStack, resolvePostQuality} from '@/lib/deck/post-stack';
import {TGC_GRADE_BINS, ASSAY_INTERVAL_BINS} from '@/lib/deck/grade-legend';

import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import dynamic from 'next/dynamic';
import * as THREE from 'three';
import {DRILLHOLE_DEPTH_SCALE} from '@/lib/deck/drill-display';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import proj4 from 'proj4';
import {planSiteFromPitSurfaces, sourcePitSurfaceCutRings, inside, rectangleContained, overlaps, rectangle, type SitePlan, type Point2, type SourcePitSurface, type SourcePitBenchDesign} from '@/lib/deck/site-planning';
import {buildConcentrator, placeConcentrator, buildMinePlanningPitSurface, sourcePitElevationAt, sourcePitTopographyAt, gradeConceptPad, showConceptTerrain, setPitTerrainComparison, conceptPadHeight, type ConceptPad} from '@/lib/deck/mine-scene';
import {cutPitTerrain} from '@/lib/deck/pit-terrain-cut';
import {planHaulRoute, buildHaulRoad, buildHaulTruck, routePosition} from '@/lib/deck/mine-haulage';
import {selectPitEvidenceHoles} from '@/lib/deck/mining-evidence';
import {buildGeologyRasterSurface,buildGeologyReferenceGrid,buildGeologySurface,GEOLOGY_SURFACE_DEFAULT_OPACITY,type GeologyRasterLayer,type GeologySurfaceData} from '@/lib/deck/geology-surface';
import {buildMineSiteCampus,type CampusFacility} from '@/lib/deck/mine-site-campus';
import {buildDevelopmentInfrastructure,proposeFeedApron} from '@/lib/deck/mine-development';
import {DEVELOPMENT_SITE, DEVELOPMENT_SOURCE} from '@/data/tanga-development';
import {stabilizeSceneMaterialAppearance} from '@/lib/deck/stable-materials';
import {configurePresentationRenderer, sizePresentationRenderer} from '@/lib/deck/render-foundation';
import {PRESENTATION_SUN, PRESENTATION_SUN_COLOR} from '@/lib/deck/presentation-light';
import {lowPowerPresentation} from '@/lib/deck/cinematic-style';
import {createSignalGlow} from '@/lib/deck/signal-glow';
import {MAPPED_SURFACE_UNITS,modelRockUnit} from '@/lib/deck/geology-palette';
import GeologyCrossSections from './GeologyCrossSections';
import {cachedDeckAsset} from '@/lib/cached-deck-asset';
import {assetUrl} from '@/lib/asset-url';
import {createSceneReveal,type RevealAction} from '@/lib/deck/scene-reveal';
import {sectionWorld,type SectionSource,type SectionDefinition} from '@/lib/deck/cross-section';
import {cameraEase} from '@/lib/deck/presentation-motion';
import {
  bestPerHole,
  computeIntercepts,
  formatIntercept,
  interceptTone,
  summariseIntercepts,
  type Intercept,
} from '@/lib/assay/intercepts';
import {DEFAULT_LAYER_SETTINGS, type DeckLayerId, type DeckLayerSettings} from '@/lib/deck/layers';
import TangaTransparency from './TangaTransparency';
import {loadBlenderModels} from '@/lib/deck/blender-models';
import {OpsReplay, drapedLine, type OpsBridge} from '@/lib/deck/mine-ops-replay';
import {placeLabels, type LabelCandidate, type Rect} from '@/lib/labels/declutter';
import {setWaterTime} from '@/lib/deck/water-fx';

// Keep the detailed factory model and downstream end-use scenes out of the
// shared geology/drilling client chunk. They are only needed after the viewer
// opens the Metallurgy chapter.
const MetallurgyVisualStory = dynamic(() => import('./MetallurgyProcessExhibit'), {
  ssr: false,
  loading: () => <section className="tanga-process-exhibit tanga-process-exhibit--factory tanga-process-exhibit--loading" role="status" aria-live="polite">Preparing the processing facility…</section>,
});

type GeologyMode = 'topography' | 'drillholes' | 'subsurface' | 'resource' | 'mine_planning' | 'metallurgy';
/**
 * Ground palette. The reference decks keep the earth desaturated and warm so
 * the orebody's saturated grade colours are the only vivid thing on screen.
 */
const TERRAIN_GROUND_COLOR = 0x9a8267;   // untextured fallback surface
const TOPOGRAPHY_ELEVATION_RAMP = [
  // Hypsometric display tint, not a claim about land cover or soil type.
  // Use a brighter daylight ramp so surveyed ridges separate from valleys
  // without changing sampled elevations or the measured vertical scale.
  {at: 0, color: new THREE.Color('#4f704f')},
  {at: 0.36, color: new THREE.Color('#899d5e')},
  {at: 0.72, color: new THREE.Color('#c3ac6e')},
  {at: 1, color: new THREE.Color('#e5cb92')},
];
/** Flat neutral sky, kept dark enough that the deck's HUD still reads over it. */
const SKY_COLOR = 0x2b2723;

export type LabelDensity = 'off' | 'key' | 'all';

/** Intercept labels drawn at each density tier. */
const INTERCEPT_LABEL_BUDGET: Record<LabelDensity, number> = {
  off: 0,
  // Keep one strong anchored intercept in the default story view; the ranked
  // evidence panel already carries the top three values, and All labels remains
  // available for detailed investigation.
  key: 1,
  all: 18,
};

/**
 * Nominal label footprints for collision checks, measured from the rendered
 * boxes rather than guessed: a story callout lays out at 192x82 and a compact
 * intercept label at 178x56 once its grade quote wraps to two lines. These are
 * rounded up, because over-reserving only leaves extra air between labels
 * whereas under-reserving lets them overlap.
 */
const STORY_LABEL_SIZE = {width: 200, height: 88} as const;
const INTERCEPT_LABEL_SIZE = {width: 184, height: 62} as const;

/**
 * A unit resource cell for InstancedMesh. MeshBasicMaterial does not need
 * per-face normals, so share the cube's eight corners instead of BoxGeometry's
 * 24 face-split vertices. Every instance keeps its source centre and dimensions.
 */
function createResourceCellGeometry() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    -.5, -.5, -.5,  .5, -.5, -.5,  .5, .5, -.5,  -.5, .5, -.5,
    -.5, -.5,  .5,  .5, -.5,  .5,  .5, .5,  .5,  -.5, .5,  .5,
  ], 3));
  geometry.setIndex([
    4, 5, 6, 4, 6, 7, // front (+Z)
    1, 2, 6, 1, 6, 5, // right (+X)
    0, 3, 2, 0, 2, 1, // back (-Z)
    0, 4, 7, 0, 7, 3, // left (-X)
    3, 7, 6, 3, 6, 2, // top (+Y)
    0, 1, 5, 0, 5, 4, // bottom (-Y)
  ]);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The part of the canvas host actually on screen, in host-local pixels.
 *
 * The host is sized by the deck stage and can extend past the window — a label
 * placed legitimately inside the host would then sit off the right edge, out
 * of the viewer's sight. Labels are laid out against this instead.
 */
function visibleStage(
  host: HTMLElement | null,
  width: number,
  height: number
): {width: number; height: number} {
  if (!host || typeof window === 'undefined') return {width, height};

  const box = host.getBoundingClientRect();
  // How much of the host lies within the window, measured from its own origin.
  const usableWidth = Math.min(width, window.innerWidth - box.left);
  const usableHeight = Math.min(height, window.innerHeight - box.top);

  return {
    // Never collapse to nothing: a degenerate stage would drop every label.
    width: Math.max(240, usableWidth),
    height: Math.max(200, usableHeight),
  };
}

/**
 * Panels and instruments that anchored labels must not cover. Selectors span
 * both this scene's own chrome and the deck chrome layered over it.
 */
/**
 * Presenter-facing layers.
 *
 * Borrowed from the GIS reference, where every layer has its own visibility
 * and opacity: in a Q&A someone asks to "turn the blocks off and just show the
 * holes", and switching scenes is too blunt an answer. Objects are tagged as
 * they are built and this walks the stage applying the current settings.
 */
/** Mark an object (and everything under it) as belonging to a presenter layer. */
function tagDeckLayer(object: THREE.Object3D, layer: DeckLayerId) {
  object.userData.deckLayer = layer;
}

/**
 * Apply visibility and opacity to every tagged object.
 *
 * Each material remembers the opacity it was built with, so repeated passes
 * scale from that baseline rather than compounding — otherwise dragging a
 * slider would ratchet a material darker on every frame it is applied.
 */
function applyDeckLayers(stage: THREE.Object3D, settings: DeckLayerSettings) {
  stage.traverse((object) => {
    const layer = object.userData?.deckLayer as DeckLayerId | undefined;
    if (!layer) return;
    const setting = settings[layer];
    if (!setting) return;

    object.visible = setting.visible;

    for (const material of materialsForObject(object)) {
      const m = material as THREE.Material & {opacity?: number; transparent?: boolean};
      if (typeof m.opacity !== 'number') continue;
      if (m.userData.deckBaseOpacity === undefined) {
        m.userData.deckBaseOpacity = m.opacity;
        m.userData.deckBaseTransparent = m.transparent;
        if ('depthWrite' in m) m.userData.deckBaseDepthWrite = (m as THREE.Material & {depthWrite:boolean}).depthWrite;
      }
      const base = m.userData.deckBaseOpacity as number;
      const next = base * setting.opacity;
      m.opacity = next;
      const layerFaded = setting.opacity < 0.999;
      const hasActiveHighlight = typeof m.userData.highlightTarget === 'number';
      const transparent = layerFaded || hasActiveHighlight || Boolean(m.userData.deckBaseTransparent);
      if (m.transparent !== transparent) {
        m.transparent = transparent;
        m.needsUpdate = true;
      }
      if ('depthWrite' in m) {
        const baseDepthWrite = Boolean(m.userData.deckBaseDepthWrite);
        const stablePalette = Boolean(object.userData.deckCameraStableColor || m.userData.deckCameraStableColor);
        // A layer opacity change can happen after the scene's materials have
        // been stabilized. Restoring the value captured before stabilization
        // would re-enable draw-order competition for opaque block/pad colors,
        // making them appear to flicker while OrbitControls moves the camera.
        (m as THREE.Material & {depthWrite:boolean}).depthWrite = layerFaded || hasActiveHighlight
          ? false
          : stablePalette
            ? true
            : baseDepthWrite;
      }
      if ('depthTest' in m && (object.userData.deckCameraStableColor || m.userData.deckCameraStableColor)) {
        (m as THREE.Material & {depthTest:boolean}).depthTest = true;
      }
    }
  });
}

const CHROME_SELECTORS = [
  '.tanga-deck__layers',
  '.tanga-deck__chapter-title',
  '.tanga-deck__explore-toggle',
  '.tanga-deck__planning-note',
  '.tanga-deck__notes',
  '.tanga-three__metallurgy',
  '.tanga-surface-control',
  '.tanga-geology-surface-legend',
  '.tanga-mine-story',
  '.tanga-geology-section',
  '.tanga-cross-launch',
  '.tanga-cross-section',
  '.tanga-met-report',
  '.tanga-three__scene-title',
  '.tanga-three__story-strip',
  '.tanga-three__nav-cluster',
  '.tanga-three__panel',
  '.tanga-three__legend',
  '.tanga-deck__intercepts',
  '.tanga-deck__depth-scale',
  '.tanga-deck__legend',
  '.tanga-deck__compass',
  '.tanga-deck__pager',
  '.tanga-deck__scale',
  // The right-hand stack was missing, so anchored labels were free to land
  // on the source-data panel and the grade legend — which is how the
  // resource scene ended up with a callout sitting 46% over its own panel.
  '.tanga-deck__data-panel',
  '.tanga-story-panel',
  '.tanga-story-cue',
  '.tanga-evidence-sequence',
  '.tanga-deck__insight-panel',
  '.tanga-deck__ranking',
  '.tanga-three__grade-legend',
  '.tanga-three__drill-legend',
  '.tanga-deck__caption',
  '.tanga-deck__act-rail',
  '.tanga-deck__act-ribbon',
  '.tanga-deck__voice',
] as const;

/**
 * Regions labels must avoid, measured from the live DOM rather than guessed as
 * fractions of the stage. Guessed rectangles drift the moment a panel is
 * restyled or reflows at a breakpoint — and drift silently, as labels sliding
 * under a panel. Measuring costs a handful of reads at 10Hz and is always
 * right.
 */
function chromeKeepOutRects(host: HTMLElement | null, width: number, height: number): Rect[] {
  // The stage edges are still worth reserving: nothing should be flush to them.
  const rects: Rect[] = [
    // The topbar and Act ribbon live outside the Three host in some layouts,
    // so their DOM coordinates are not always expressed in the same local
    // space. Reserve the authored top-chrome lane explicitly as a backstop.
    {x: 0, y: 0, width, height: 150},
    {x: 0, y: height - 56, width, height: 56},
  ];

  if (!host) return rects;

  const origin = host.getBoundingClientRect();

  for (const selector of CHROME_SELECTORS) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const box = element.getBoundingClientRect();
      // Skip anything collapsed or faded out — several of these panels are
      // hidden per scene, and reserving space for them would waste the stage.
      if (box.width <= 0 || box.height <= 0) continue;
      if (Number(getComputedStyle(element).opacity) < 0.05) continue;

      rects.push({
        x: box.left - origin.left,
        y: box.top - origin.top,
        width: box.width,
        height: box.height,
      });
    }
  }

  return rects;
}
type ResourceFocus = 'Indicated' | 'Inferred' | 'All' | 'HighTGC' | 'LowTGC' | 'LowUncertainty' | 'HighFlake';
type SceneLoadState = 'idle' | 'loading' | 'ready' | 'degraded' | 'error';
type AssetQuality = 'preview' | 'standard' | 'high';
type ThreeCameraCommand = {
  id: number;
  action: 'geologyPlan' | 'geologyTilt' | 'geologyDepth' | 'resetView' | 'terrainProfile' | 'developmentOverview' | 'sitePlan' | 'siteOblique' | 'feedPoint' | 'opsOverview' | 'siteServices' | 'tailingsView' | 'wasteView' | 'campusView' | 'plantDetail' | 'northPit' | 'southPit' | 'revealPitBlocks' | 'zoomIn' | 'zoomOut' | 'tiltUp' | 'projectAngle' | 'revealSection' | 'restoreSection' | 'bottomView' | 'rotateDegrees' | 'orbit360' | 'orbitVertical360';
  degrees?: 90 | 180 | 360;
  stage?: string;
  roofOpen?: boolean;
  pitIndex?: number;
};

type TangaThreeGeologySceneProps = {
  visible: boolean;
  mode: GeologyMode;
  resourceFocus: ResourceFocus;
  rotationKey: number;
  cameraDropKey: number;
  cameraCommand?: ThreeCameraCommand | null;
  recoveryView?: WebGlRecoveryView | null;
  onRecoveryViewChange?: (view: WebGlRecoveryView | null) => void;
  assetQuality?: AssetQuality;
  /**
   * How many data labels the scene may draw. `key` keeps the deck calm for a
   * presenter; `all` gives the dense drilling look for detailed questions.
   */
  labelDensity?: LabelDensity;
  layerSettings?: DeckLayerSettings;
  /** Drives the Transparency control in the Inspect controller column. */
  onLayerOpacity?: (id: DeckLayerId, opacity: number) => void;
  pitGradeFocus?: string | null;
  pitBlocksFocus?: boolean;
  /** Mine-planning "Run a day at the pits" slide: shared replay state, read each frame. */
  opsBridge?: OpsBridge;
  terrainCompare?: {enabled: boolean; split: number};
  onTerrainCompareSplit?: (split: number) => void;
  inspectionMode?: boolean;
  /** Cinema presentation: raking oblique framing for the mapped-surface stage. */
  cinematic?: boolean;
  /** Cinema only: a hotspot (callout) was clicked; the deck opens Inspect on it. */
  onCinemaHotspot?: (calloutId: string) => void;
  onInspectEvidence?: () => void;
  onRetry?: () => void;
  selectedGeologyUnit?: string | null;
  hiddenGeologyUnits?: string[];
  onSelectGeologyUnit?: (unit: DrillPickInfo) => void;
  resourceToolsMount?: HTMLDivElement | null;
  terrainToolsMount?: HTMLDivElement | null;
  onGeologyLegendMount?: (element: HTMLDivElement | null) => void;
  onSiteFacilities?: (ids:string[])=>void;
  motionPaused?: boolean;
  onMotionPausedChange?: (paused:boolean)=>void;
  /** Lifts the derived headline numbers out for the deck chrome to reuse. */
  onAssayFacts?: (facts: AssayFacts | null) => void;
  onLoadState?: (state: {
    scene: SceneLoadState;
    terrain: SceneLoadState;
    quality: AssetQuality;
    message: string;
    elapsedMs?: number;
  }) => void;
};

type ResourceBlock = {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  classification: string;
  carbon: number;
};

type ResourceCutoffMeshGroup = {
  mesh: THREE.InstancedMesh;
  wireMesh: THREE.InstancedMesh | null;
  gradesDescending: number[];
  prefixGradeSum: Float64Array;
};

type ResourceCutoffSummary = {
  visibleCells: number;
  availableCells: number;
  meanTgc: number;
};

type ResourceDrillRevealMesh = {
  mesh: THREE.InstancedMesh;
  revealRanks: number[];
};

type DrillSegment = {
  from: [number, number, number];
  to: [number, number, number];
  carbon: number;
  holeId: string;
  depthFrom: number;
  depthTo: number;
  lithology: string;
};

type ThreeOwnerLocalAnchor = {
  /** Coordinates belong to the callout owner's local Three.js coordinate frame. */
  space: 'three-owner-local';
  owner: 'scene-stage' | 'process-plant' | 'interpreted-unit';
  coordinates: readonly [number, number, number];
};

function threeOwnerLocalAnchor(
  point: readonly [number, number, number] | THREE.Vector3,
  owner: ThreeOwnerLocalAnchor['owner'] = 'scene-stage'
): ThreeOwnerLocalAnchor {
  const coordinates = point instanceof THREE.Vector3 ? point.toArray() : point;
  return {space: 'three-owner-local', owner, coordinates: [coordinates[0], coordinates[1], coordinates[2]]};
}

type ThreeCallout = {
  id: string;
  label: string;
  detail: string;
  x: number;
  y: number;
  tone: string;
  /** Explicit owner-local anchor; never a screen pixel, geographic pair, or world coordinate. */
  anchor: ThreeOwnerLocalAnchor;
  side?: 'left' | 'right' | 'top' | 'bottom';
  /**
   * `story` callouts are the hand-authored scene narration and always place
   * first; `intercept` callouts are derived from assay data and yield to them
   * when space is short.
   */
  kind?: 'story' | 'intercept';
  /** Higher wins when two callouts compete for the same pixels. */
  priority?: number;
  /** Small surface tags keep the mine overview readable while the site stays in view. */
  compact?: boolean;
  /** Compact, detail-free marker for the three-step whole-campus process sequence. */
  plantTag?: boolean;
  /** Test solid-scene visibility, intentionally show through geometry, or skip the test. */
  occlusion?: 'scene' | 'xray' | 'none';
};

type ThreeLegendItem = {
  label: string;
  detail: string;
  tone: string;
  // When set, hovering this legend row cross-highlights that grade population
  // in the 3D model (matches the `assay-<key>` / `resource-grade-<key>` meshes).
  binKey?: string;
};

type SurfaceCameraView = 'default' | 'top' | 'bottom';

/** Stable site-plan keys so a numbered callout keeps the same identity across
 * overview, pit and facility views even when some features are occluded. */
const MINE_SITE_CALLOUT_INDEX: Readonly<Record<string, string>> = {
  'pit-0': '01',
  'pit-1': '02',
  'development-feed': '03',
  'development-plant': '04',
  'facility-tailings': '05',
  'facility-water': '06',
  'facility-raw-water': '07',
  'facility-waste': '08',
};
const MINE_SITE_CALLOUT_SHORT_LABEL: Readonly<Record<string, string>> = {
  'pit-0': 'North pit',
  'pit-1': 'South pit',
  'development-feed': 'Feed point',
  'development-plant': 'Plant',
};

type ProjectedThreeCallout = ThreeCallout & {
  anchorPixelX: number;
  anchorPixelY: number;
  boxPixelX: number;
  boxPixelY: number;
};

type ProjectedCalloutFrame = {
  width: number;
  height: number;
  items: ProjectedThreeCallout[];
};

type ThreeNavInstrument = {
  northAngleDeg: number;
  scaleLabel: string;
  scaleWidth: number;
  scaleDetail: string;
};

type CameraShot = {
  from: THREE.Vector3;
  mid: THREE.Vector3;
  to: THREE.Vector3;
  targetMid: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  drift: THREE.Vector3;
  yawDrift: number;
  flySeconds: number;
};

type HoverTooltip = {
  x: number;
  y: number;
  title: string;
  rows: string[];
  tone: string;
};

type DrillPickInfo = {
  title: string;
  rows: string[];
  tone: string;
};

type MetallurgyPulse = {
  curve: THREE.CatmullRomCurve3;
  /** Composite id this sample represents, e.g. "TDM004". */
  label: string;
  delay: number;
  phase: number;
  speed: number;
};

type RevealMaterialState = {
  material: THREE.Material & {opacity?: number; transparent?: boolean};
  opacity: number;
};

type SceneRevealItem = {
  object: THREE.Object3D;
  materialStates: RevealMaterialState[];
  baseScale: THREE.Vector3;
  basePosition: THREE.Vector3;
  scaleFrom: number;
  yOffset: number;
  startTime: number;
  delay: number;
  duration: number;
};

type MetallurgyReceiver = {
  ring: THREE.Mesh;
  core: THREE.Mesh;
  ringMaterial: THREE.MeshBasicMaterial;
  coreMaterial: THREE.MeshBasicMaterial;
  baseRingOpacity: number;
  baseCoreOpacity: number;
  delay: number;
};

type TerrainMeta = {
  bounds_utm: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  };
  width: number;
  height: number;
  elevation_m: {min: number; max: number};
  context_grid?: {width: number; height: number; file: string};
  survey_surface?: {
    valid_output_fraction?: number;
    source_cell_size_m?: number[];
    elevation_range_m?: number[];
    derived_slope?: {units?: string; range_degrees?: number[]};
    vertical_datum?: string;
  };
};

type TangaTerrainResources = {
  meta: TerrainMeta;
  heightData: Float32Array;
  surveyHeightData: Float32Array | null;
  surveyCoverageData: Uint8Array | null;
  surveySlopeData: Float32Array | null;
  quality: AssetQuality;
};
type TerrainDisplay = 'elevation' | 'slope';
type TerrainProfilePoint = {x: number; north: number; elevation: number};

const THREE_STORY_FLOW = [
  {mode: 'drillholes', label: 'Collars', detail: 'on surface'},
  {mode: 'subsurface', label: 'Cutaway', detail: 'surface opened'},
  {mode: 'resource', label: 'Blocks', detail: 'grade model'},
  {mode: 'metallurgy', label: 'Met', detail: 'sample reveal'},
] as const;

const LITHOLOGY_PRIORITY = ['GRSC', 'Quartz-Feldspathic', 'Khondalite', 'Granulite', 'Marble', 'Schist', 'SOIL'];

const PROJECT_CENTER = {lon: 38.785, lat: -4.813};
const PROJECT_UTM_CENTER = (() => {
  const [easting, northing] = proj4('WGS84', 'EPSG:32737', [PROJECT_CENTER.lon, PROJECT_CENTER.lat]) as [number, number];
  return {easting, northing};
})();
const VERTICAL_EXAGGERATION = 1;
const LOCAL_VERTICAL_DATUM = 700;
const RESOURCE_SCENE_Y_MIN = -122;
const RESOURCE_SCENE_Y_MAX = 118;
const RESOURCE_BLOCK_SURFACE_CLEARANCE = 32;
const DRILL_TRACE_SURFACE_CLEARANCE = 9;
const DRILL_COLLAR_SURFACE_LIFT = 1;
const SURFACE_Y = 0;
const DEFAULT_CAMERA_TARGET = new THREE.Vector3(0, -60, 0);
// Large assets are served from Cloudflare R2 in production (set
// NEXT_PUBLIC_ASSET_BASE_URL on Vercel) and from /public locally. This keeps
// the 192 MB high-res texture and other heavy files out of the git repo and
// the Vercel deployment bundle.
const ASSET_BASE_URL = (process.env.NEXT_PUBLIC_ASSET_BASE_URL || '').replace(/\/$/, '');

// Resilient asset loading: prefer Cloudflare R2 (when NEXT_PUBLIC_ASSET_BASE_URL
// is set), but transparently fall back to the local /public copy if R2 is
// missing the object or unreachable. This means the app works whether or not
// every asset has been uploaded to R2 yet — no hard dependency on the bucket.
async function fetchAsset(path: string, init?: RequestInit): Promise<Response> {
  const usable = async (response: Response) => {
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) return false;
    if (/\.(bin|glb)(\?|$)/.test(path)) {
      // A successful HTTP status can still be a Git LFS pointer on Vercel.
      const reader = response.clone().body?.getReader();
      if (reader) {
        const {value} = await reader.read();
        void reader.cancel();
        if (value && new TextDecoder().decode(value.subarray(0, 80)).startsWith('version https://git-lfs.github.com/')) return false;
      }
    }
    return true;
  };
  let local: Response | null = null;
  try {
    local = await cachedDeckAsset(assetUrl(path), init);
    if (await usable(local)) return local;
  } catch { /* Try the public asset origin when the same-origin request fails. */ }
  if (ASSET_BASE_URL) {
    try {
      const remote = await cachedDeckAsset(`${ASSET_BASE_URL}${path}`, init);
      if (await usable(remote)) return remote;
    } catch { /* fall through to local */ }
  }
  throw new Error(`Asset unavailable or invalid: ${path.split('?')[0]}${local ? ` (${local.status})` : ''}`);
}
async function loadTextureWithFallback(path: string): Promise<THREE.Texture> {
  const loader = new THREE.TextureLoader();
  const local = assetUrl(path);
  try { return await loader.loadAsync(local); }
  catch { /* fall back to R2 when a texture is not in the static asset set */ }
  if (ASSET_BASE_URL) {
    try {
      return await loader.loadAsync(`${ASSET_BASE_URL}${path}`);
    } catch { /* fall through to local */ }
  }
  return loader.loadAsync(local);
}

// High-resolution project-window terrain (Copernicus DEM cubic-resampled over
// the ~7.6 km patch + Esri imagery) — replaces the coarse ~217 m/px region grid
// so the Three.js scenes read smooth and crisp. Generated by
// scripts/gen_hires_terrain.py + gen_hires_texture.py.
const TERRAIN_META_PATH = '/terrain_hires_meta.json?v=registered-grid-v2';
const TERRAIN_HEIGHT_PATH = '/terrain_context_512.bin?v=registered-grid-v2';
const TERRAIN_TEXTURE_PATHS: Record<AssetQuality, string> = {
  preview: '/terrain_texture_hires.jpg?v=survey-2026-10-21',
  standard: '/terrain_texture_hires.jpg?v=survey-2026-10-21',
  high: '/terrain_texture_hires.jpg?v=survey-2026-10-21',
};
const TERRAIN_PATCH_WIDTH = 7200;
const TERRAIN_PATCH_DEPTH = 10_400;
/** Datum joint fill: a dark, desaturated terrain tone that reads as a seam, not a hole. */
/** Resource section shot: lens and breathing room around the full width of the cut face. */
const SECTION_SHOT_FOV = 40;
const SECTION_SHOT_MARGIN = 1.6;
/** Surface roads: resample the ground this often along a road, and hold the line this far above it. */
const ROAD_DRAPE_STEP_M = 8;
const ROAD_DRAPE_LIFT_M = 4;
/** Mine-plan aerial perspective: far ridges soften toward a warm haze; near-field pits and plant stay true. */
const MINE_PLAN_HAZE = {strength: 0.5, color: 0x4a4540, startM: 2400, rangeM: 7000};
const TERRAIN_SEAM_COLOR = 0x34402f;
/** Mine planning: seam fill is dropped within this distance of a pit outline's bounding box. */
const PIT_SEAM_CLEARANCE_M = 60;
/** Topography: context terrain fades into the sky over this distance from the patch edge. */
const TOPOGRAPHY_EDGE_FADE_M = 900;
/**
 * The flotation lab. Deliberately a single abstract node rather than three
 * scattered ones: the slide is one process — material leaves the ground, goes
 * to a lab, a result comes back — and three targets made it read as ambient
 * motion with no destination. Sited off the deposit's north-east shoulder and
 * above the terrain so the arcs stay legible against the sky rather than
 * crossing the model.
 */
const METALLURGY_LAB_POSITION = new THREE.Vector3(760, 330, -980);
/** Seconds one sample takes to travel from its hole to the lab. */
/** Haul trucks on the pit-to-ROM ramp. Enough to read as traffic, not a convoy. */
const HAUL_TRUCK_COUNT = 5;
/** Seconds for one truck to run the ramp end to end. */
const HAUL_LAP_SECONDS = 9;
/** Presentation pacing for material moving along the report-traced concept conveyor. */
const SITE_TRANSFER_LOOP_SECONDS = 72;

const METALLURGY_TRAVEL_SECONDS = 2.6;
/** Gap between consecutive departures, so the eight read as a sequence. */
const METALLURGY_SAMPLE_STAGGER = 0.42;
const METALLURGY_REVEAL_COLORS = ['#d96b2b', '#b9954b', '#facc15'] as const;

/**
 * The eight flotation variability composites, with +150 µm mass fractions
 * reported in AMC MRE Table II. TC grade and recovery remain in the IMO report
 * evidence panel; these are separate measures and sources.
 *
 * Sending these — named, each carrying its own outcome — rather than ninety
 * anonymous particles is the point: a viewer sees that real, identified
 * material was tested, and the scene reads as a process instead of weather.
 */
const METALLURGY_COMPOSITES: ReadonlyArray<{id: string; result: string}> = [
  {id: 'TDM001', result: '34.6% +150 µm'},
  {id: 'TDM002', result: '42.2% +150 µm'},
  {id: 'TDM003', result: '60.5% +150 µm'},
  {id: 'TDM004', result: '60.5% +150 µm · 75.8% recovery'},
  {id: 'TDM005', result: '65.2% +150 µm'},
  {id: 'TDM006', result: '67.2% +150 µm'},
  {id: 'TDM007', result: '57.1% +150 µm'},
  {id: 'TDM008', result: '72.7% +150 µm · kaolinised'},
];
const DEFAULT_NAV_INSTRUMENT: ThreeNavInstrument = {
  northAngleDeg: 0,
  scaleLabel: '500 m',
  scaleWidth: 112,
  scaleDetail: 'local geology scale',
};
const NICE_SCALE_METERS = [25, 50, 100, 200, 500, 1000, 2000, 5000];

let blockPromise: Promise<ResourceBlock[]> | null = null;
let blockParserBackend: 'worker' | 'main-fallback' = 'worker';
let blockParserTiming: {parseMs: number; projectionMs: number; sourceFeatures: number} | null = null;
let drillPromise: Promise<DrillSegment[]> | null = null;
const terrainPromises = new Map<AssetQuality, Promise<TangaTerrainResources>>();
let terrainTexturePromise: Promise<THREE.Texture> | null = null;
function loadTerrainTexture() {
  return terrainTexturePromise ??= loadTextureWithFallback(TERRAIN_TEXTURE_PATHS.standard).catch(error => {
    terrainTexturePromise = null;
    throw error;
  });
}

try {
  if (!(proj4 as any).defs['EPSG:32737']) {
    proj4.defs('EPSG:32737', '+proj=utm +zone=37 +south +datum=WGS84 +units=m +no_defs');
  }
} catch {
  // No-op when proj4 already registered the projection.
}

function localPoint(lon: number, lat: number, elevation = 0) {
  const [easting, northing] = proj4('WGS84', 'EPSG:32737', [lon, lat]) as [number, number];
  return new THREE.Vector3(
    easting - PROJECT_UTM_CENTER.easting,
    (elevation - LOCAL_VERTICAL_DATUM) * VERTICAL_EXAGGERATION,
    -(northing - PROJECT_UTM_CENTER.northing)
  );
}

function sampleTerrainAtLocal(resources: TangaTerrainResources, x: number, planeY: number, lift = 0, verticalScale = VERTICAL_EXAGGERATION) {
  // All meshes share metre-valued UTM offsets. No projection per terrain vertex.
  const easting = PROJECT_UTM_CENTER.easting + x;
  const northing = PROJECT_UTM_CENTER.northing + planeY;
  const {bounds_utm, width, height} = resources.meta;
  const {minX, maxX, minY, maxY} = bounds_utm;
  const u = (easting - minX) / Math.max(1, maxX - minX);
  const v = (maxY - northing) / Math.max(1, maxY - minY);
  if (u < 0 || u > 1 || v < 0 || v > 1) {
    return {
      y: SURFACE_Y + surfaceRise(x, planeY) + lift,
      elevation: LOCAL_VERTICAL_DATUM + surfaceRise(x, planeY),
      u: clamp(u, 0, 1),
      v: clamp((northing - minY) / Math.max(1, maxY - minY), 0, 1),
    };
  }

  // Raster bounds describe cell edges; samples are at cell centres.
  const px = clamp(u * width - 0.5, 0, width - 1);
  const py = clamp(v * height - 0.5, 0, height - 1);
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const nearestIndex = Math.round(py) * width + Math.round(px);
  const surveyIndexes = [y0 * width + x0, y0 * width + x1, y1 * width + x0, y1 * width + x1];
  const isSurveyed = Boolean(resources.surveyCoverageData?.[nearestIndex]
    && resources.surveyCoverageData
    && surveyIndexes.every((index) => resources.surveyCoverageData![index] === 1));
  const sourceHeights = isSurveyed && resources.surveyHeightData ? resources.surveyHeightData : resources.heightData;
  const grid = isSurveyed ? {width, height} : (resources.meta.context_grid ?? {width, height});
  const gx = clamp(u * grid.width - 0.5, 0, grid.width - 1);
  const gy = clamp(v * grid.height - 0.5, 0, grid.height - 1);
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const jx = Math.min(ix + 1, grid.width - 1), jy = Math.min(iy + 1, grid.height - 1);
  const h00 = sourceHeights[iy * grid.width + ix];
  const h10 = sourceHeights[iy * grid.width + jx];
  const h01 = sourceHeights[jy * grid.width + ix];
  const h11 = sourceHeights[jy * grid.width + jx];
  const fx = gx - ix, fy = gy - iy;
  const top = h00 * (1 - fx) + h10 * fx;
  const bottom = h01 * (1 - fx) + h11 * fx;
  const terrainHeight = top * (1 - fy) + bottom * fy;

  return {
    y: (terrainHeight - LOCAL_VERTICAL_DATUM) * verticalScale + lift,
    elevation: terrainHeight,
    surveyed: isSurveyed,
    slopeDegrees: isSurveyed && resources.surveySlopeData ? resources.surveySlopeData[nearestIndex] : null,
    u: clamp(u, 0, 1),
    v: clamp((northing - minY) / Math.max(1, maxY - minY), 0, 1),
  };
}

function terrainSurfaceY(resources: TangaTerrainResources | null, x: number, planeY: number, lift = 0) {
  if (resources) {
    return sampleTerrainAtLocal(resources, x, planeY, lift).y;
  }

  return SURFACE_Y + surfaceRise(x, planeY) + lift;
}

function resourceBlockCenterY(block: ResourceBlock, _voxelScale: number, _resources: TangaTerrainResources | null) {
  // Keep measured model elevation; never push blocks beneath the terrain.
  return block.y;
}

/**
 * Keep source cells legible as individual blocks when the full pit population
 * is shown. The inset edge is derived from each unit cube's local coordinates,
 * so it stays fixed to the block while the camera moves and does not alter
 * source cell dimensions, grades, or positions.
 */
function addStableResourceCellEdges(material: THREE.MeshBasicMaterial) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vResourceCellLocalPosition;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvResourceCellLocalPosition = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vResourceCellLocalPosition;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float cellFaceX = step(0.499, abs(vResourceCellLocalPosition.x));
        float cellFaceY = step(0.499, abs(vResourceCellLocalPosition.y));
        float cellFaceZ = step(0.499, abs(vResourceCellLocalPosition.z));
        float cellEdgeX = smoothstep(0.43, 0.48, abs(vResourceCellLocalPosition.x));
        float cellEdgeY = smoothstep(0.43, 0.48, abs(vResourceCellLocalPosition.y));
        float cellEdgeZ = smoothstep(0.43, 0.48, abs(vResourceCellLocalPosition.z));
        float cellEdge = max(cellFaceX * max(cellEdgeY, cellEdgeZ),
          max(cellFaceY * max(cellEdgeX, cellEdgeZ), cellFaceZ * max(cellEdgeX, cellEdgeY)));
        diffuseColor.rgb *= mix(1.0, 0.34, cellEdge);`);
  };
  material.customProgramCacheKey = () => 'tanga-resource-cell-edges-v1';
}

type PitFootprintBounds = {minX:number;maxX:number;minZ:number;maxZ:number};
type PitCutawayShape = {pit:SitePlan['pits'][number];source:SourcePitSurface;bounds:PitFootprintBounds};

function preparePitCutawayShape(pit:SitePlan['pits'][number],source:SourcePitSurface):PitCutawayShape{
  const ring=pit.ring;
  return {pit,source,bounds:{minX:Math.min(...ring.map(([x])=>x)),maxX:Math.max(...ring.map(([x])=>x)),minZ:Math.min(...ring.map(([,z])=>z)),maxZ:Math.max(...ring.map(([,z])=>z))}};
}

/** Keep RF1 ore cells wholly inside the optimized shell and below local ground. */
function resourceBlockFitsPitCutaway(block: ResourceBlock, shape:PitCutawayShape, resources: TangaTerrainResources | null, pitHeightCache:Map<string,number|null>, terrainHeightCache:Map<string,number>) {
  const halfX=block.dx/2,halfZ=block.dy/2;
  // Reject almost all source cells before the exact raster-mask checks.
  const {pit,bounds}=shape;
  if(block.x-halfX<bounds.minX||block.x+halfX>bounds.maxX||block.z-halfZ<bounds.minZ||block.z+halfZ>bounds.maxZ)return false;
  let cutFloor=-Infinity;
  // Filter against the source raster itself. The convex hull is used only as
  // a broad phase; it never admits a resource cell outside the optimized mask.
  const acceptCorner=(x:number,z:number)=>{
    const key=`${Math.round(x*1000)}:${Math.round(z*1000)}`;
    let height=pitHeightCache.get(key);
    if(height===undefined&&!pitHeightCache.has(key)){height=sourcePitElevationAt(shape.source,x,z);pitHeightCache.set(key,height);}
    if(height===null||height===undefined)return false;
    cutFloor=Math.max(cutFloor,height);
    return true;
  };
  if(!acceptCorner(block.x-halfX,block.z-halfZ)||!acceptCorner(block.x+halfX,block.z-halfZ)||!acceptCorner(block.x+halfX,block.z+halfZ)||!acceptCorner(block.x-halfX,block.z+halfZ))return false;
  const blockBottom = block.y - block.dz / 2;
  const blockTop = block.y + block.dz / 2;
  const terrainKey=`${Math.round(block.x*1000)}:${Math.round(block.z*1000)}`;
  let groundTop=terrainHeightCache.get(terrainKey);
  if(groundTop===undefined){groundTop=terrainSurfaceY(resources,block.x,-block.z);terrainHeightCache.set(terrainKey,groundTop);}
  // Keep cells below the local registered ground surface so the source ore
  // does not appear to float above a crest.
  return Number.isFinite(cutFloor) && Number.isFinite(groundTop)
    && blockBottom >= cutFloor - 1.5
    && blockTop <= groundTop + 1.5;
}

function drillPointFromCoords(coords: [number, number, number]) {
  return localPoint(Number(coords[0]), Number(coords[1]), Number(coords[2] ?? 0));
}

type DrillRegistration = {
  /** Per-hole vertical offset; empty because collar RLs are never snapped. */
  offsets: Map<string, number>;
  /** Highest source RL per hole: the fixed point for display depth scaling. */
  collarY: Map<string, number>;
  /** Display-only depth stretch below each collar (1 = true scale). */
  depthScale: number;
};

function drillSurfaceOffsetByHole(segments: DrillSegment[], resources: TangaTerrainResources | null, depthScale = 1): DrillRegistration {
  // Keep the measured/source collar elevation intact. A vertical datum that is
  // not documented by the supplied DTM must not be hidden by surface snapping.
  void resources;
  const collarY = new Map<string, number>();
  if (depthScale !== 1) {
    for (const segment of segments) {
      const top = Math.max(drillPointFromCoords(segment.from).y, drillPointFromCoords(segment.to).y);
      collarY.set(segment.holeId, Math.max(collarY.get(segment.holeId) ?? -Infinity, top));
    }
  }
  return {offsets: new Map<string, number>(), collarY, depthScale};
}

function registeredDrillPoint(
  segment: DrillSegment,
  endpoint: 'from' | 'to',
  resources: TangaTerrainResources | null,
  registration: DrillRegistration
) {
  const point = drillPointFromCoords(segment[endpoint]);
  const collar = registration.collarY.get(segment.holeId);
  // Stretch depth below the collar only; the collar, plan position and interval order are unchanged.
  if (collar !== undefined) point.y = collar + (point.y - collar) * registration.depthScale;
  point.y += registration.offsets.get(segment.holeId) ?? 0;
  void resources;
  return point;
}

function collarSurfacePoint(segment: DrillSegment, resources: TangaTerrainResources | null, lift = DRILL_COLLAR_SURFACE_LIFT) {
  const point = drillPointFromCoords(segment.from);
  // A collar symbol marks the surface, while the drill trajectory keeps its
  // original surveyed RL and inclination. Never translate or clamp assay data.
  point.y = terrainSurfaceY(resources, point.x, -point.z) + Math.min(lift, 1);
  return point;
}

function loadTangaTerrainResources() {
  const existingPromise = terrainPromises.get('standard');
  if (existingPromise) return existingPromise;

  const optionalBinary = (path: string) => fetchAsset(path, {cache: 'force-cache'})
    .then((response) => response.ok ? response.arrayBuffer() : null)
    .catch(() => null);
  const terrainPromise = Promise.all([
      fetchAsset(TERRAIN_META_PATH, {cache: 'force-cache'}).then(async (response) => {
        if (!response.ok) throw new Error(`Terrain meta failed with ${response.status}`);
        return response.json() as Promise<TerrainMeta>;
      }),
      fetchAsset(TERRAIN_HEIGHT_PATH, {cache: 'force-cache'}).then(async (response) => {
        if (!response.ok) throw new Error(`Height grid failed with ${response.status}`);
        return response.arrayBuffer();
      }),
      optionalBinary('/survey_height_hires.bin?v=registered-grid-v2'),
      optionalBinary('/survey_coverage_hires.bin?v=registered-grid-v2'),
    ]).then(([meta, heightBuffer, surveyHeightBuffer, surveyCoverageBuffer]) => {
      const gridSize = meta.width * meta.height;
      const contextSize = (meta.context_grid?.width ?? meta.width) * (meta.context_grid?.height ?? meta.height);
      if (heightBuffer.byteLength !== contextSize * 4) {
        throw new Error('Terrain height grid does not match its metadata');
      }
      const surveyHeightData = surveyHeightBuffer && surveyHeightBuffer.byteLength === gridSize * 4
        ? new Float32Array(surveyHeightBuffer)
        : null;
      const surveyCoverageData = surveyCoverageBuffer && surveyCoverageBuffer.byteLength === gridSize
        ? new Uint8Array(surveyCoverageBuffer)
        : null;
      if (!surveyHeightData || !surveyCoverageData) throw new Error('Survey grid unavailable or incomplete; retry terrain loading');
      return {meta, heightData: new Float32Array(heightBuffer), surveyHeightData, surveyCoverageData, surveySlopeData: null as Float32Array | null, quality: 'standard' as AssetQuality};
    }).catch((error) => {
      terrainPromises.delete('standard');
      throw error;
    });

  terrainPromises.set('standard', terrainPromise);
  return terrainPromise;
}

function assayIntervalBin(value: number) {
  return ASSAY_INTERVAL_BINS.find((bin) => value >= bin.min) ?? null;
}

function tgcGradeBin(value: number) {
  return TGC_GRADE_BINS.find((bin) => value >= bin.min) ?? TGC_GRADE_BINS[TGC_GRADE_BINS.length - 1];
}

function lithologyLabel(value: string) {
  return value && value !== 'nan' ? value : 'Unknown lithology';
}

function drillKey(props: Record<string, any>) {
  return [
    String(props.hole_id ?? ''),
    Number(props.depth_from ?? 0).toFixed(2),
    Number(props.depth_to ?? 0).toFixed(2),
  ].join('|');
}

function resourceFocusLabel(focus: ResourceFocus) {
  const labels: Record<ResourceFocus, string> = {
    Indicated: 'Indicated',
    Inferred: 'Inferred',
    All: 'All',
    HighTGC: 'High TGC',
    LowTGC: 'Low TGC',
    LowUncertainty: 'Low uncertainty',
    HighFlake: 'High flake proxy',
  };
  return labels[focus];
}

function blockMatchesFocus(block: ResourceBlock, focus: ResourceFocus) {
  if (focus === 'All') return true;
  if (focus === 'HighTGC') return block.carbon >= 7;
  if (focus === 'LowTGC') return block.carbon > 0 && block.carbon < 3;
  if (focus === 'LowUncertainty') return block.classification === 'Indicated';
  if (focus === 'HighFlake') return block.classification === 'Indicated' && block.carbon >= 6;
  return block.classification === focus;
}

function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ');
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function formatScaleMeters(meters: number) {
  if (meters >= 1000) return `${Number((meters / 1000).toFixed(meters >= 2000 ? 0 : 1))} km`;
  return `${Math.round(meters)} m`;
}

function normalizeDegrees(degrees: number) {
  return ((degrees % 360) + 360) % 360;
}

function materialList(material: THREE.Material | THREE.Material[] | undefined) {
  if (!material) return [];
  return Array.isArray(material) ? material : [material];
}

function materialsForObject(object: THREE.Object3D) {
  const materials = new Set<THREE.Material & {opacity?: number; transparent?: boolean}>();
  object.traverse((child) => {
    const material = (child as THREE.Mesh).material;
    materialList(material).forEach((entry) => {
      materials.add(entry as THREE.Material & {opacity?: number; transparent?: boolean});
    });
  });
  return Array.from(materials);
}

/**
 * How opaque the ground is for a given scene and camera position.
 *
 * The reference decks make their strongest slide by letting you see the
 * orebody *inside* the rock. Every branch of this function used to return 1,
 * so the "subsurface cutaway" never opened the surface and the only way below
 * ground was to fly the camera under it. These values restore the intent:
 * ground stays solid where it is the subject, and turns to glass where the
 * subject is what lies beneath it.
 *
 * Never returns 0 — a fully invisible surface loses the horizon, and with it
 * any sense of where "ground level" is, which is the reference decks' whole
 * trick for making depth legible.
 */
function terrainOpacityForView(mode: GeologyMode, view: SurfaceCameraView, pitBlocksFocus = false) {
  // Looking up from beneath: the surface becomes a ceiling. Keep it faint so
  // it reads as the roof of the deposit without hiding the model.
  if (view === 'bottom') {
    if (mode === 'subsurface') return 0.16;
    if (mode === 'resource') return 0.2;
    if (mode === 'mine_planning') return 0.24;
    return 0.3;
  }

  // In mine-plan shots focused on source grade cells, match the Resource
  // chapter's terrain transparency so the identical TGC bands read clearly
  // through the surface. The site overview remains fully opaque and natural.
  if (mode === 'mine_planning' && pitBlocksFocus) return 0.32;

  // Plan view: the ground is the subject again, so keep it solid.
  if (view === 'top') {
    if (mode === 'subsurface') return 0.55;
    return 1;
  }

  // The default three-quarter view, where most of the deck is presented.
  if (mode === 'subsurface') return 0.28;
  // The drilling chapter opens like a satellite map, with the surface translucent
  // enough (0.5) for the recorded holes beneath it to read.
  if (mode === 'drillholes') return 0.5;
  if (mode === 'resource') return 0.32;
if (mode === 'mine_planning') return 1;
  return 1;
}

/** Authored surface opacity stays fixed while orbiting outside the subsurface chapter. */
function terrainOpacityForPresentation(mode: GeologyMode, view: SurfaceCameraView, mappedSurface = false, pitBlocksFocus = false) {
  if (mappedSurface) return .92;
  return terrainOpacityForView(mode, mode === 'subsurface' ? view : 'default', pitBlocksFocus);
}

function makeCameraShot(
  from: THREE.Vector3,
  to: THREE.Vector3,
  target: THREE.Vector3,
  options: {
    fov: number;
    lift: number;
    drift: THREE.Vector3;
    yawDrift: number;
    flySeconds: number;
  }
): CameraShot {
  const mid = from.clone().lerp(to, 0.48);
  mid.y += options.lift;
  const targetMid = DEFAULT_CAMERA_TARGET.clone().lerp(target, 0.62);
  targetMid.y += options.lift * 0.12;

  return {
    from,
    mid,
    to,
    targetMid,
    target,
    fov: options.fov,
    drift: options.drift,
    yawDrift: options.yawDrift,
    flySeconds: Math.min(4, Math.max(2.5, options.flySeconds)),
  };
}

// Cinema mapped-surface frame, tuned by measuring the lit slab at 1366x768: ~0.3 fills the frame with
// the terrain slab (it runs off the bottom edge, where the mask and title scrim fall off) and the
// screen-up shift keeps the lower-left title zone dimmer than the slab.
const CINEMATIC_RELIEF_FRAME = 0.3;
const CINEMATIC_RELIEF_SHIFT = 0.13;
// Share of the frame width the two pits should span in the Cinema mine-plan overview.
const CINEMATIC_PIT_FILL = 0.63; // tuned: yields ~55% measured

function cameraShotForMode(mode: GeologyMode, lowCamera: boolean): CameraShot {
  if (mode === 'topography') {
    return makeCameraShot(
      new THREE.Vector3(-6200, 4700, 8100),
      new THREE.Vector3(-4140, 2420, 5620),
      new THREE.Vector3(0, -30, 0),
      {fov: 42, lift: 170, drift: new THREE.Vector3(36, 8, 28), yawDrift: 0.006, flySeconds: 3.6}
    );
  }

  if (mode === 'resource') {
    return lowCamera
      ? makeCameraShot(
        new THREE.Vector3(-1720, 520, 2440),
        new THREE.Vector3(860, 150, 1320),
        new THREE.Vector3(40, -170, 20),
        {fov: 35, lift: 78, drift: new THREE.Vector3(46, 12, 34), yawDrift: 0.016, flySeconds: 3.35}
      )
      : makeCameraShot(
        new THREE.Vector3(-2380, 820, 3420),
        new THREE.Vector3(1120, 245, 1880),
        new THREE.Vector3(20, -160, 10),
        {fov: 36, lift: 130, drift: new THREE.Vector3(58, 16, 44), yawDrift: 0.019, flySeconds: 3.55}
      );
  }

  if (mode === 'metallurgy') {
    return lowCamera
      ? makeCameraShot(
        new THREE.Vector3(-1780, 610, 2460),
        new THREE.Vector3(1640, 310, 1320),
        new THREE.Vector3(730, 40, -830),
        {fov: 36, lift: 110, drift: new THREE.Vector3(52, 16, 38), yawDrift: 0.014, flySeconds: 3.2}
      )
      : makeCameraShot(
        new THREE.Vector3(-2340, 1040, 3340),
        new THREE.Vector3(2020, 500, 1900),
        new THREE.Vector3(700, 62, -800),
        {fov: 37, lift: 150, drift: new THREE.Vector3(62, 18, 46), yawDrift: 0.018, flySeconds: 3.4}
      );
  }

  if (mode === 'subsurface') {
    return lowCamera
      ? makeCameraShot(
        new THREE.Vector3(1780, 520, 2300),
        new THREE.Vector3(890, 150, 1170),
        new THREE.Vector3(80, -330, 20),
        {fov: 35, lift: 70, drift: new THREE.Vector3(34, 10, 28), yawDrift: 0.01, flySeconds: 3.55}
      )
      : makeCameraShot(
        new THREE.Vector3(2460, 960, 3220),
        new THREE.Vector3(1330, 280, 1770),
        new THREE.Vector3(40, -285, 0),
        {fov: 36, lift: 125, drift: new THREE.Vector3(42, 12, 34), yawDrift: 0.012, flySeconds: 3.65}
      );
  }

  if (mode === 'drillholes' && !lowCamera) {
    // Start the drilling chapter as an aerial evidence map: keep the survey
    // surface in frame and show the collar pattern from above instead of
    // opening at the near-horizon angle used by the earlier low oblique shot.
    return makeCameraShot(
      new THREE.Vector3(-4200, 5100, 5700),
      new THREE.Vector3(-700, 650, 1150),
      new THREE.Vector3(100, -125, -90),
      {fov: 42, lift: 240, drift: new THREE.Vector3(18, 5, 14), yawDrift: 0.005, flySeconds: 3.6}
    );
  }

  return lowCamera
    ? makeCameraShot(
      new THREE.Vector3(760, -1180, 1640),
      new THREE.Vector3(420, -1260, 1280),
      new THREE.Vector3(0, -250, -70),
      {fov: 47, lift: 28, drift: new THREE.Vector3(20, 6, 18), yawDrift: 0.006, flySeconds: 1.8}
    )
    : makeCameraShot(
      new THREE.Vector3(-2180, 820, 3180),
      new THREE.Vector3(1220, 285, 1840),
      new THREE.Vector3(100, -125, -90),
      {fov: 36, lift: 125, drift: new THREE.Vector3(52, 14, 40), yawDrift: 0.019, flySeconds: 3.45}
    );
}

function projectedCalloutPlacement(
  callout: ThreeCallout,
  anchorPixelX: number,
  anchorPixelY: number,
  width: number,
  height: number
) {
  const side = anchorPixelX > width * 0.58 ? 'left' : 'right';
  const xOffset = side === 'left' ? -178 : 178;
  let yOffset = -42;

  if (anchorPixelY < 190) yOffset = 112;
  if (anchorPixelY > height - 220) yOffset = -118;
  if (callout.id === 'blocks') yOffset = -132;
  if (callout.id === 'grade') yOffset = 78;
  if (callout.side === 'top') yOffset = -136;
  if (callout.side === 'bottom') yOffset = 118;

  return {
    side,
    boxPixelX: clamp(anchorPixelX + xOffset, 132, width - 132),
    boxPixelY: clamp(anchorPixelY + yOffset, 104, height - 112),
  } as const;
}

/**
 * Headline numbers derived once from the loaded assay intervals, so scene
 * labels can quote real drill results instead of describing the rendering.
 */
export type AssayFacts = {
  best: Intercept | null;
  /** Best intercept per hole, ranked by grade x thickness. */
  ranked: Intercept[];
  interceptCount: number;
  holeCount: number;
  cutoffLabel: string;
  bestGradePct: number;
  /** Deepest below-collar extent of any reportable intercept, in metres. */
  deepestOreM: number;
};

/** Adapt the scene's own segment shape to the shared intercept compositor. */
function assayFactsFromSegments(segments: DrillSegment[]): AssayFacts | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;

  const intercepts = computeIntercepts(
    segments.map((segment) => ({
      hole_id: segment.holeId,
      depth_from: segment.depthFrom,
      depth_to: segment.depthTo,
      graphitic_carbon: segment.carbon,
      lon: Number(segment.from?.[0]),
      lat: Number(segment.from?.[1]),
      elevation: Number(segment.from?.[2] ?? 0),
      feature: null,
    }))
  );

  if (intercepts.length === 0) return null;

  const summary = summariseIntercepts(intercepts);
  return {
    best: intercepts[0] ?? null,
    ranked: bestPerHole(intercepts),
    interceptCount: summary.count,
    holeCount: summary.holeCount,
    cutoffLabel: summary.cutoffLabel,
    bestGradePct: summary.bestGradePct,
    deepestOreM: intercepts.reduce((max, i) => Math.max(max, i.toM), 0),
  };
}

/**
 * Turn the top-ranked intercepts into anchored scene labels — the device the
 * reference deck leans on hardest. One label per hole, so a single deep hole
 * cannot monopolise the view, and capped by tier so the scene stays readable.
 */
function interceptCallouts(
  facts: AssayFacts | null,
  maxLabels: number,
  /** Hole already quoted by a story callout — labelling it twice says nothing new. */
  excludeHoleId?: string | null
): Array<{callout: ThreeCallout; intercept: Intercept}> {
  if (!facts || maxLabels <= 0) return [];

  return facts.ranked
    .filter((intercept) => intercept.holeId !== excludeHoleId)
    .slice(0, maxLabels)
    .map((intercept, index) => {
      const {headline, sub} = formatIntercept(intercept, {includeSubRun: true, includeDepth: false});
      return {
        intercept,
        callout: {
          id: `intercept-${intercept.holeId}-${intercept.fromM}`,
          label: headline,
          detail: sub,
          // Percentages are unused once declutter places the box, but keep a
          // sane fallback in case placement is skipped.
          x: 50,
          y: 50,
          tone: interceptTone(intercept.gradePct),
          anchor: threeOwnerLocalAnchor([0, 0, 0]),
          kind: 'intercept' as const,
          // Rank order becomes priority, so the strongest survive crowding.
          priority: facts.ranked.length - index,
        },
      };
    });
}

/**
 * A miniature process plant: pad, shed, tanks, stack and a short conveyor.
 *
 * Both the metallurgy lab and the mine-plan plant used to be a glowing torus
 * with a sphere in the middle — a circle floating in the air, which read as a
 * marker rather than as a place material goes to. This builds something small
 * that is recognisably a plant, so the arcs and haul routes terminate at an
 * object with a purpose.
 *
 * Returned centred on the origin with its base at y=0, so the caller can drop
 * it straight onto the terrain surface.
 */
function buildMiniPlant(options: {
  scale?: number;
  tone?: THREE.ColorRepresentation;
  accent?: THREE.ColorRepresentation;
  tankCount?: number;
}): THREE.Group {
  const {scale = 1, tone = 0xb9b3a6, accent = 0xd96b2b, tankCount = 3} = options;
  const group = new THREE.Group();

  const shellMaterial = new THREE.MeshStandardMaterial({
    color: tone,
    roughness: 0.62,
    metalness: 0.18,
  });
  const accentMaterial = new THREE.MeshStandardMaterial({
    color: accent,
    roughness: 0.5,
    metalness: 0.12,
    emissive: new THREE.Color(accent),
    emissiveIntensity: 0.22,
  });
  const padMaterial = new THREE.MeshBasicMaterial({
    color: 0x4a4238,
  });

  // Pad the plant stands on, so it reads as sited rather than dropped.
  const pad = new THREE.Mesh(new THREE.BoxGeometry(150 * scale, 3 * scale, 104 * scale), padMaterial);
  pad.position.y = 1.5 * scale;
  pad.receiveShadow = true;
  group.add(pad);

  // Main shed.
  const shed = new THREE.Mesh(new THREE.BoxGeometry(74 * scale, 30 * scale, 44 * scale), shellMaterial);
  shed.position.set(-24 * scale, 18 * scale, 0);
  shed.castShadow = true;
  group.add(shed);

  // Pitched roof, so the silhouette is not a plain block.
  const roof = new THREE.Mesh(new THREE.ConeGeometry(30 * scale, 14 * scale, 4), accentMaterial);
  roof.position.set(-24 * scale, 40 * scale, 0);
  roof.rotation.y = Math.PI / 4;
  group.add(roof);

  // Process tanks in a row.
  for (let i = 0; i < tankCount; i += 1) {
    const tank = new THREE.Mesh(
      new THREE.CylinderGeometry(11 * scale, 11 * scale, 34 * scale, 16),
      shellMaterial
    );
    tank.position.set((22 + i * 27) * scale, 20 * scale, -10 * scale);
    tank.castShadow = true;
    group.add(tank);

    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(12 * scale, 12 * scale, 3 * scale, 16),
      accentMaterial
    );
    cap.position.set((22 + i * 27) * scale, 38 * scale, -10 * scale);
    group.add(cap);
  }

  // Stack, the tallest thing on site — reads as "plant" from a distance.
  const stack = new THREE.Mesh(
    new THREE.CylinderGeometry(4.5 * scale, 6 * scale, 62 * scale, 12),
    shellMaterial
  );
  stack.position.set(4 * scale, 34 * scale, 18 * scale);
  stack.castShadow = true;
  group.add(stack);

  // Conveyor running into the shed.
  const conveyor = new THREE.Mesh(new THREE.BoxGeometry(58 * scale, 3 * scale, 8 * scale), accentMaterial);
  conveyor.position.set(-70 * scale, 26 * scale, 16 * scale);
  conveyor.rotation.z = -0.22;
  group.add(conveyor);

  return group;
}

/**
 * Scene narration. These labels state what the drilling found, not how the
 * renderer draws it — a viewer can read a grade off the screen without the
 * presenter having to say it. `detail` strings that quote assay numbers are
 * filled in from the derived intercepts, never typed in by hand, so they
 * cannot drift from `assay_data.geojson`.
 */
function threeCallouts(
  mode: GeologyMode,
  focus: ResourceFocus,
  assayFacts: AssayFacts | null
): ThreeCallout[] {
  const best = assayFacts?.best;
  const bestQuote = best ? `${best.holeId} · ${formatIntercept(best).sub}` : null;
  const coverage = assayFacts
    ? `${assayFacts.interceptCount} above-threshold intercepts across ${assayFacts.holeCount} intercept-bearing holes`
    : null;

  if (mode === 'topography') {
    return [
      {
        id: 'terrain-ridges',
        label: 'Ridge relief',
        detail: 'Measured project DEM · 1× vertical scale',
        x: 37, y: 32, tone: '#e4a85d', anchor: threeOwnerLocalAnchor([-1650, 180, -940]), side: 'right', kind: 'story', occlusion: 'scene',
      },
      {
        id: 'terrain-drainage',
        label: 'Slope & elevation',
        detail: 'Relief follows the measured project DEM',
        x: 62, y: 58, tone: '#84c7d5', anchor: threeOwnerLocalAnchor([1260, -20, 980]), side: 'left', kind: 'story', occlusion: 'scene',
      },
    ];
  }

  if (mode === 'drillholes') {
    return [
      {
        id: 'collars',
        label: assayFacts ? `${assayFacts.holeCount} holes with intercepts` : 'Drillhole collars',
        detail: coverage ?? 'Surface control points feeding the 3D assay trace',
        x: 47, y: 28, tone: '#facc15', anchor: threeOwnerLocalAnchor([-820, 30, 540]), side: 'right', kind: 'story',
      },
      {
        id: 'assays',
        label: best ? 'Best intercept' : 'Carbon intervals',
        detail: bestQuote ?? 'Red-yellow traces mark the stronger TGC intervals',
        x: 61, y: 52, tone: '#ef4444', anchor: threeOwnerLocalAnchor([280, -230, -120]), side: 'left', kind: 'story',
      },
    ];
  }
  if (mode === 'subsurface') {
    return [
      {
        id: 'cutaway',
        label: 'Interpreted geology',
        detail: 'Seven supplied units · colours correspond to source map',
        x: 40, y: 31, tone: '#7dd3fc', anchor: threeOwnerLocalAnchor([-780, 36, -650]), side: 'right', kind: 'story',
      },
      {
        id: 'volume',
        label: 'Evidence and interpretation',
        detail: 'Registered to drill coordinates; contacts need geological approval',
        x: 64, y: 58, tone: '#2dd4bf', anchor: threeOwnerLocalAnchor([360, -300, 190]), side: 'left', kind: 'story',
      },
    ];
  }
  if (mode === 'resource') {
    return [
      {
        id: 'blocks',
        label: `${resourceFocusLabel(focus)} blocks`,
        detail: 'Selected model population',
        x: 57, y: 35, tone: '#ef4444', anchor: threeOwnerLocalAnchor([420, -165, 420]), side: 'left', kind: 'story',
      },
      {
        id: 'grade',
        label: assayFacts
          ? `${assayFacts.cutoffLabel} to ${assayFacts.bestGradePct.toFixed(1)}% TGC`
          : 'TGC color ramp',
        detail: coverage ?? 'Every block is shaded by graphite grade',
        x: 36, y: 62, tone: '#facc15', anchor: threeOwnerLocalAnchor([-520, -140, 700]), side: 'right', kind: 'story',
      },
    ];
  }
  if (mode === 'mine_planning') {
    // One callout only, anchored on the pit/west side so its box sits in the
    // upper-left over the terrain — clear of both the right-docked Pit &
    // Financial panel and the bottom-left drillhole legend.
    return [
      {id: 'pit', label: 'Conceptual excavations', detail: 'Block-informed footprints · provisional boundary · not an economic design', x: 33, y: 34, tone: '#f59e0b', anchor: threeOwnerLocalAnchor([-620, -60, 300]), side: 'right', kind: 'story'},
    ];
  }
  // metallurgy (default)
  return [
    // Anchored at the two ends of the story the scene now tells: material
    // leaving identified holes, and the lab it arrives at.
    {id: 'samples', label: '8 variability composites', detail: 'Oxide, transition and fresh material leaving the drilled holes', x: 30, y: 40, tone: '#d96b2b', anchor: threeOwnerLocalAnchor([-360, 120, 220]), side: 'right', kind: 'story'},
    {id: 'recoveries', label: 'Flotation testwork', detail: 'TDM006 oxide: 93.0%; TDM001 fresh: 94.4%. TDM004 recovery: 75.8%.', x: 62, y: 52, tone: '#b9954b', anchor: threeOwnerLocalAnchor([METALLURGY_LAB_POSITION.x, METALLURGY_LAB_POSITION.y, METALLURGY_LAB_POSITION.z]), side: 'left', kind: 'story'},
  ];
}

const PLANT_ROOF_STAGE_GROUPS: Record<string, string[]> = {
  all: [],
  liberate: ['feed', 'milling'],
  separate: ['flotation'],
  dewater: ['dewatering', 'product'],
};
const PLANT_CAMERA_STAGE_FOR_FOCUS: Record<string, string> = {
  feed: 'feed', milling: 'milling', flotation: 'flotation', thickening: 'thickening', dewatering: 'dewatering', product: 'product',
  liberate: 'milling', separate: 'flotation', dewater: 'dewatering',
};

function plantRoofMatchesFocus(focus: string, stage: unknown) {
  if (focus === 'all') return true;
  const stages = PLANT_ROOF_STAGE_GROUPS[focus] ?? [focus];
  return typeof stage === 'string' && stages.includes(stage);
}

function drillholeLegend(mode: GeologyMode): ThreeLegendItem[] {
  if (mode === 'topography') {
    return [
      {label: 'Surveyed terrain', detail: 'August 2025 aerial DTM · elevation, 1:1 display', tone: '#d99a59'},
      {label: 'Survey coverage edge', detail: 'Orange line marks valid surveyed cells', tone: '#c7551b'},
      {label: 'Regional context', detail: 'Regional DEM outside valid survey coverage', tone: '#575957'},
    ];
  }
  if (mode === 'resource') {
    return [
      {label: 'Drill assays', detail: 'purple intervals kept as support', tone: '#c084fc'},
      {label: 'Collars', detail: 'hole starts tied to terrain', tone: '#eaffff'},
      {label: 'Traces', detail: 'black drill paths through block model', tone: '#111111'},
    ];
  }
  if (mode === 'metallurgy') {
    return [
      {label: 'Sample pulse', detail: 'Intervals moving to lab circuit', tone: '#facc15'},
      {label: 'Drill traces', detail: 'Assay support in 3D space', tone: '#a7f3d0'},
      {label: 'Recovery outlier', detail: 'TDM004 carbonate effect', tone: '#ef4444'},
    ];
  }
  if (mode === 'subsurface') {
    return [
      {label: '>8% TGC', detail: 'Purple assay intervals', tone: '#9d00ff', binKey: 'very-high'},
      {label: 'GRSC interpretation', detail: 'Pale-grey graphitic-schist unit', tone: '#d8d8e1'},
      {label: 'Drillhole collars', detail: 'Low-profile deep-indigo surface markers · hole starts', tone: '#180b65'},
    ];
  }
  return [
    {label: '>8% TGC', detail: 'Very high assay interval', tone: '#9d00ff', binKey: 'very-high'},
    {label: '6-8% TGC', detail: 'High assay interval', tone: '#ff1616', binKey: 'high'},
    {label: '3-6% TGC', detail: 'Mineralised assay interval', tone: '#ff9f0a', binKey: 'medium'},
    {label: 'Collars', detail: 'Vermilion collar with dark keyline · surface start', tone: '#ff542e'},
  ];
}


function parseBlockGeoJson(payload: any) {
  const features = Array.isArray(payload.features) ? payload.features : [];
  const measureParse=typeof window!=='undefined'&&new URLSearchParams(window.location.search).has('measure-block-parse');
  const parseStarted=measureParse?performance.now():0;
  const blocks: ResourceBlock[] = [];
  for (const feature of features) {
    const coords = feature.geometry?.coordinates ?? [];
    const props = feature.properties ?? {};
    if (!Array.isArray(coords) || coords.length < 3) continue;
    const lon=Number(coords[0]),lat=Number(coords[1]),elevation=Number(coords[2]??0);
    const [easting,northing]=proj4('WGS84','EPSG:32737',[lon,lat]) as [number,number];
    const x=easting-PROJECT_UTM_CENTER.easting;
    const y=(elevation-LOCAL_VERTICAL_DATUM)*VERTICAL_EXAGGERATION;
    const z=-(northing-PROJECT_UTM_CENTER.northing);
    const carbon = Number(props['Kr, GRAPHITIC_CARBON in GM_Litho: GRSC'] ?? 0);
    const dx=Number(props.dX??25),dy=Number(props.dY??25),dz=Number(props.dZ??10);
    // Project directly into scalar coordinates and reject invalid rows before
    // allocating a ResourceBlock. The previous path created a THREE.Vector3
    // for every source feature and then copied valid rows into a second array.
    if (!(carbon>0) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !(dx>0) || !(dy>0) || !(dz>0)) continue;
    const classification = String(props.RescCalc ?? props.classification ?? 'Unknown');
    blocks.push({
      x,y,z,dx,dy,dz,
      classification,
      carbon,
    });
  }
  if(measureParse)console.info(`[tanga-perf] block model projection/filter: ${blocks.length}/${features.length} cells in ${(performance.now()-parseStarted).toFixed(1)} ms`);
  return blocks;
}

function parseBlockModelBuffer(buffer: ArrayBuffer): ResourceBlock[] {
  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength)));
  if (magic !== 'TGRBIN01') return parseBlockGeoJson(JSON.parse(new TextDecoder().decode(buffer)));
  if (buffer.byteLength < 20) throw new Error('Compact resource model header is incomplete.');

  const view = new DataView(buffer);
  const count = view.getUint32(8, true);
  const stride = view.getUint32(12, true);
  const metadataLength = view.getUint32(16, true);
  const dataOffset = 20 + metadataLength;
  if (stride !== 44 || dataOffset > buffer.byteLength || count > Math.floor((buffer.byteLength - dataOffset) / stride)) {
    throw new Error('Compact resource model has an invalid size or record layout.');
  }
  const metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, metadataLength)));
  const classes: string[] = Array.isArray(metadata.classes) ? metadata.classes : [];
  const blocks: ResourceBlock[] = [];
  for (let index = 0; index < count; index += 1) {
    const offset = dataOffset + index * stride;
    const longitude = view.getFloat64(offset, true);
    const latitude = view.getFloat64(offset + 8, true);
    const elevation = view.getFloat64(offset + 16, true);
    const dx = view.getFloat32(offset + 24, true);
    const dy = view.getFloat32(offset + 28, true);
    const dz = view.getFloat32(offset + 32, true);
    const carbon = view.getFloat32(offset + 36, true);
    const classificationIndex = view.getUint32(offset + 40, true);
    if (!(carbon > 0) || !Number.isFinite(longitude) || !Number.isFinite(latitude) || !Number.isFinite(elevation) || !(dx > 0) || !(dy > 0) || !(dz > 0)) continue;
    const [easting, northing] = proj4('WGS84', 'EPSG:32737', [longitude, latitude]) as [number, number];
    const x = easting - PROJECT_UTM_CENTER.easting;
    const y = (elevation - LOCAL_VERTICAL_DATUM) * VERTICAL_EXAGGERATION;
    const z = -(northing - PROJECT_UTM_CENTER.northing);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    blocks.push({x, y, z, dx, dy, dz, carbon, classification: String(classes[classificationIndex] ?? 'Unknown')});
  }
  return blocks;
}

function loadBlocks() {
  if (!blockPromise) {
    // Use the versioned compact form derived from the reported block model.
    // It preserves every source cell while avoiding a large streamed GeoJSON
    // response, which could be truncated by the public R2 development host.
    blockPromise = cachedDeckAsset('/resource_blocks_v1.bin', {cache: 'force-cache'})
      .then(response => {if (!response.ok) throw new Error('Block model unavailable'); return parseBlockGeoJsonInWorker(response);})
      .catch(error => {blockPromise = null; throw error;});
  }
  return blockPromise;
}

async function parseBlockGeoJsonInWorker(response: Response): Promise<ResourceBlock[]> {
  const workerRef: {current: Worker | null} = {current: null};
  const buffer = await response.arrayBuffer();
  const fallbackBuffer = buffer.slice(0);
  if (typeof Worker === 'undefined') {
    blockParserBackend = 'main-fallback';
    return parseBlockModelBuffer(buffer);
  }

  try {
    const center = PROJECT_UTM_CENTER;
    const result = await new Promise<{blocks?: ResourceBlock[]; error?: string; parseMs?: number; projectionMs?: number; featureCount?: number}>((resolve, reject) => {
      workerRef.current = new Worker('/workers/block-model-parser.js', {name: 'tanga-block-model-parser'});
      workerRef.current.onmessage = event => {
        const data = event.data as {blocks?: ResourceBlock[]; error?: string; parseMs?: number; projectionMs?: number; featureCount?: number};
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      workerRef.current.onerror = event => reject(new Error(event.message || 'The block-model parser worker failed.'));
      workerRef.current.postMessage({buffer, centerEasting: center.easting, centerNorthing: center.northing, localVerticalDatum: LOCAL_VERTICAL_DATUM}, [buffer]);
    });
    if (!result.blocks) throw new Error('The block-model parser worker returned no cells.');
    blockParserBackend = 'worker';
    blockParserTiming = {parseMs: result.parseMs ?? 0, projectionMs: result.projectionMs ?? 0, sourceFeatures: result.featureCount ?? 0};
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('measure-block-parse')) {
      console.info(`[tanga-perf] block model worker parse/project: ${result.blocks.length}/${result.featureCount ?? 0} cells; JSON ${Math.round(result.parseMs ?? 0)} ms; projection ${Math.round(result.projectionMs ?? 0)} ms`);
    }
    return result.blocks;
  } catch (error) {
    workerRef.current?.terminate();
    blockParserBackend = 'main-fallback';
    console.warn('Block-model worker unavailable; using the main-thread parser.', error);
    return parseBlockModelBuffer(fallbackBuffer);
  } finally {
    workerRef.current?.terminate();
  }
}

let licenceBoundaryPromise: Promise<Array<Array<[number, number]>> | null> | null = null;

/**
 * The supplied merged outline, as lon/lat rings.
 *
 * Same source the 2D scenes draw from, so the boundary a viewer sees on the
 * map and the siting calculations use the same source geometry. The outline
 * is intentionally displayed only on the project-introduction map.
 */
function loadLicenceBoundary(): Promise<Array<Array<[number, number]>> | null> {
  if (licenceBoundaryPromise) return licenceBoundaryPromise;

  licenceBoundaryPromise = fetchAsset('/generated/merged-license-boundary.geojson', {cache: 'force-cache'})
    .then((response) => {
      if (!response.ok) throw new Error(`Project boundary unavailable: ${response.status}`);
      return response.json();
    })
    .then((payload) => {
      const features = Array.isArray(payload?.features) ? payload.features : [];
      const rings=features
        .filter((feature: any) => feature?.properties?.layer === 'Merged license boundary')
        .flatMap((feature: any) => feature?.geometry?.type==='MultiPolygon'
          ?feature.geometry.coordinates.flatMap((polygon: unknown[])=>polygon)
          :feature?.geometry?.coordinates??[])
        .map((ring: any[])=>ring
          .map((point: any) => [Number(point?.[0]), Number(point?.[1])] as [number, number])
          .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat)))
        .filter((ring: [number,number][])=>ring.length>=3);
      return rings.length?rings:null;
    })
    .catch(() => {
      // Do not pin a transient network/server failure for the lifetime of the tab.
      licenceBoundaryPromise = null;
      return null;
    });

  return licenceBoundaryPromise;
}

type SurfaceRoad = {coordinates: Array<[number, number]>; highway: string};

let surfaceRoadPromise: Promise<SurfaceRoad[]> | null = null;

/**
 * Real OSM roads and tracks across the project area.
 *
 * Draped on the terrain these do more work than their size suggests: a bare
 * landform reads as a rendering, whereas the same landform with the roads
 * people actually drive on reads as a place. They also give an unconscious
 * sense of scale that a scale bar alone does not.
 */
function loadSurfaceRoads(): Promise<SurfaceRoad[]> {
  if (surfaceRoadPromise) return surfaceRoadPromise;

  surfaceRoadPromise = fetchAsset('/generated/roads.geojson', {cache: 'force-cache'})
    .then((response) => {
      if (!response.ok) throw new Error(`Surface roads unavailable: ${response.status}`);
      return response.json();
    })
    .then((payload) => {
      const features = Array.isArray(payload?.features) ? payload.features : [];
      const roads: SurfaceRoad[] = [];

      for (const feature of features) {
        if (feature?.geometry?.type !== 'LineString') continue;
        const coordinates = (feature.geometry.coordinates ?? [])
          .map((point: any) => [Number(point?.[0]), Number(point?.[1])] as [number, number])
          .filter(([lon, lat]: [number, number]) => Number.isFinite(lon) && Number.isFinite(lat));
        if (coordinates.length < 2) continue;

        roads.push({coordinates, highway: String(feature?.properties?.highway ?? 'unclassified')});
      }

      return roads;
    })
    .catch(() => {
      // This layer is optional, but a failed request should be retryable on revisit.
      surfaceRoadPromise = null;
      return [];
    });

  return surfaceRoadPromise;
}

/** Drape an open line of lon/lat onto the terrain. */
function drapeLine(
  coordinates: Array<[number, number]>,
  resources: TangaTerrainResources | null,
  lift: number,
  maxStepM = ROAD_DRAPE_STEP_M
): THREE.Vector3[] {
  // OSM vertices can be hundreds of metres apart on straight stretches, so a
  // line that only samples height at its vertices cuts across valleys and
  // hangs in the air. Subdivide so every step re-samples the ground.
  const flat = coordinates.map(([lon, lat]) => localPoint(lon, lat, 0));
  const points: THREE.Vector3[] = [];
  const at = (x: number, z: number) => new THREE.Vector3(x, terrainSurfaceY(resources, x, -z, lift), z);
  flat.forEach((point, index) => {
    if (index === 0) { points.push(at(point.x, point.z)); return; }
    const previous = flat[index - 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(point.x - previous.x, point.z - previous.z) / maxStepM));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      points.push(at(previous.x + (point.x - previous.x) * t, previous.z + (point.z - previous.z) * t));
    }
  });
  return points;
}

async function readDrillIntervals(path: string, cache: RequestCache) {
  try {
    return await (await fetchAsset(path, {cache})).json();
  } catch {
    // A transfer can fail after it has returned a successful status.
    const response = await fetch('/api/assets' + path + '?delivery=decoded-v2', {cache: 'reload'});
    if (!response.ok) throw new Error('Interval delivery failed');
    return response.json();
  }
}

let retryDrillAssets = false;
function loadDrillholes() {
  if (!drillPromise) {
    const cache = retryDrillAssets ? 'reload' : 'force-cache';
    retryDrillAssets = false;
    let lithologyRequestFailed = false;
    drillPromise = Promise.all([
      readDrillIntervals('/assay_data.geojson', cache).catch(() => {
        throw new Error('The assay intervals could not be loaded. Retry to show the drill traces.');
      }),
      readDrillIntervals('/lithology_data.geojson', cache).catch(() => {
        lithologyRequestFailed = true;
        return null;
      }),
    ]).then(([assayPayload, lithologyPayload]) => {
      const lithologyFeatures = Array.isArray(lithologyPayload?.features) ? lithologyPayload.features : [];
      const lithologyByInterval = new Map<string, string>();
      lithologyFeatures.forEach((feature: any) => {
        const props = feature.properties ?? {};
        lithologyByInterval.set(drillKey(props), String(props.lithology ?? 'UNKNOWN'));
      });

      const features = Array.isArray(assayPayload?.features) ? assayPayload.features : null;
      if (!features?.length) throw new Error('Drillhole assay data is missing or empty');
      return features.map((feature: any) => {
        const coords = feature.geometry?.coordinates ?? [];
        const props = feature.properties ?? {};
        return {
          from: coords[0],
          to: coords[1],
          carbon: Number(props.graphitic_carbon ?? 0),
          holeId: String(props.hole_id ?? 'Unknown hole'),
          depthFrom: Number(props.depth_from ?? 0),
          depthTo: Number(props.depth_to ?? 0),
          lithology: lithologyByInterval.get(drillKey(props)) ?? 'UNKNOWN',
        };
      }).filter((segment: DrillSegment) => Array.isArray(segment.from) && Array.isArray(segment.to));
    }).then((segments) => {
      // Assay intervals can still render without optional lithology; release the
      // resolved cache so a later revisit retries the failed enrichment request.
      if (lithologyRequestFailed) drillPromise = null;
      return segments;
    }).catch((error) => {
      // Keep the shared in-flight request deduplicated, but allow a later chapter
      // revisit to retry after a transient failure rather than reusing a rejection.
      drillPromise = null;
      retryDrillAssets = true;
      throw error;
    });
  }
  return drillPromise;
}

function drillholeCount(segments: DrillSegment[]) {
  return new Set(segments.map((segment) => segment.holeId)).size;
}

function sampleSegmentsAcrossHoles(segments: DrillSegment[], maxSegments: number) {
  const byHole = new Map<string, DrillSegment[]>();
  segments.forEach((segment) => {
    byHole.set(segment.holeId, [...(byHole.get(segment.holeId) ?? []), segment]);
  });

  const holeGroups = Array.from(byHole.values()).map((group) => group
    .slice()
    .sort((a, b) => a.depthFrom - b.depthFrom));
  const perHole = Math.max(1, Math.floor(maxSegments / Math.max(1, holeGroups.length)));
  const sampled: DrillSegment[] = [];

  holeGroups.forEach((group) => {
    const count = Math.min(group.length, perHole);
    if (count <= 1) {
      sampled.push(group[0]);
      return;
    }

    const seen = new Set<number>();
    for (let index = 0; index < count; index += 1) {
      const sourceIndex = Math.round(index * (group.length - 1) / (count - 1));
      if (seen.has(sourceIndex)) continue;
      seen.add(sourceIndex);
      sampled.push(group[sourceIndex]);
    }
  });

  return sampled;
}

function drillSegmentsForMode(segments: DrillSegment[], mode: GeologyMode) {
  if (mode === 'drillholes') {
    return segments.length <= 5600 ? segments : sampleSegmentsAcrossHoles(segments, 5600);
  }
  if (mode === 'metallurgy') {
    return sampleSegmentsAcrossHoles(segments, 3200);
  }
  if (mode === 'subsurface') {
    // The geology chapter is a mapped-surface → interpretation sequence.
    // Drillhole collars and traces belong to the dedicated drilling chapter;
    // rendering them here obscures the lithology surface and implies a
    // surface-to-depth correlation that the source data does not establish.
    return [];
  }
  return sampleSegmentsAcrossHoles(segments, 1800);
}


function addResourceGhost(stage: THREE.Group, mode: GeologyMode) {
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    transparent: true,
    opacity: mode === 'resource' ? 0.22 : 0.34,
    depthWrite: false,
  });

  [0, 1, 2].forEach((index) => {
    const halo = new THREE.Mesh(new THREE.TorusGeometry(1110 + index * 120, 2.4, 8, 144), ringMaterial.clone());
    halo.rotation.x = Math.PI / 2;
    halo.scale.set(0.42 + index * 0.025, 1, 1.76 - index * 0.08);
    halo.position.set(0, SURFACE_Y + 20 + index * 7, 0);
    stage.add(halo);
  });
}

function surfaceRise(x: number, y: number) {
  return (
    Math.sin(x * 0.0038 + y * 0.0014) * 36 +
    Math.cos(y * 0.0032) * 22 +
    Math.sin((x + y) * 0.0022) * 16
  );
}

function surfaceColorAt(x: number, y: number, rise: number, mode: GeologyMode) {
  const heightT = clamp((rise + 78) / 156, 0, 1);
  const texture = (
    Math.sin(x * 0.007) +
    Math.cos(y * 0.006) +
    Math.sin((x - y) * 0.004) +
    Math.sin((x + y) * 0.013) * 0.34
  ) / 3.34;
  const low = new THREE.Color(mode === 'resource' || mode === 'metallurgy' ? '#3e382d' : '#4a4538');
  const mid = new THREE.Color(mode === 'resource' || mode === 'metallurgy' ? '#9d8a69' : '#af9c78');
  const high = new THREE.Color(mode === 'resource' || mode === 'metallurgy' ? '#efe0c1' : '#f3e3bd');
  const color = low.clone().lerp(mid, clamp(heightT + texture * 0.18, 0, 1));
  color.lerp(high, clamp((heightT - 0.32) * 1.8, 0, 0.72));
  return color;
}

function terrainFootprintScore(x: number, y: number) {
  const bend = Math.sin(x * 0.00072) * 320 + Math.sin(x * 0.00152 + 1.35) * 112;
  const width = TERRAIN_PATCH_DEPTH * 0.43 + Math.cos(x * 0.0009) * 180 + Math.sin((x + y) * 0.00048) * 110;
  const length = TERRAIN_PATCH_WIDTH * 0.46 + Math.sin(y * 0.00078) * 220;
  const nx = x / length;
  const ny = (y - bend) / width;
  return nx * nx + ny * ny;
}

function createTerrainEdgeAlphaTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;

  const image = context.createImageData(size, size);
  for (let row = 0; row < size; row += 1) {
    const planeY = (row / (size - 1) - 0.5) * TERRAIN_PATCH_DEPTH;
    for (let column = 0; column < size; column += 1) {
      const x = (column / (size - 1) - 0.5) * TERRAIN_PATCH_WIDTH;
      const score = terrainFootprintScore(x, planeY);
      const ragged = (
        Math.sin(x * 0.006 + planeY * 0.002) +
        Math.cos(planeY * 0.005 - x * 0.0015) +
        Math.sin((x + planeY) * 0.0032)
      ) * 0.018;
      const edge = clamp((score + ragged - 0.74) / 0.28, 0, 1);
      const alpha = Math.round((1 - edge * edge * (3 - 2 * edge)) * 255);
      const offset = (row * size + column) * 4;
      image.data[offset] = 255;
      image.data[offset + 1] = 255;
      image.data[offset + 2] = 255;
      image.data[offset + 3] = alpha;
    }
  }

  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function createTerrainPatchGeometry(mode: GeologyMode) {
  const segmentsX = 176;
  const segmentsY = 140;
  const rowWidth = segmentsX + 1;
  const width = TERRAIN_PATCH_WIDTH;
  const depth = TERRAIN_PATCH_DEPTH;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let row = 0; row <= segmentsY; row += 1) {
    const planeY = (row / segmentsY - 0.5) * depth;
    for (let column = 0; column <= segmentsX; column += 1) {
      const x = (column / segmentsX - 0.5) * width;
      const rise = surfaceRise(x, planeY);
      const color = surfaceColorAt(x, planeY, rise, mode);
      positions.push(x, SURFACE_Y + rise, -planeY);
      colors.push(color.r, color.g, color.b);
      uvs.push(column / segmentsX, row / segmentsY);
    }
  }

  const vertexIndex = (column: number, row: number) => row * rowWidth + column;
  for (let row = 0; row < segmentsY; row += 1) {
    const cy = ((row + 0.5) / segmentsY - 0.5) * depth;
    for (let column = 0; column < segmentsX; column += 1) {
      const cx = ((column + 0.5) / segmentsX - 0.5) * width;
      const a = vertexIndex(column, row);
      const b = vertexIndex(column + 1, row);
      const c = vertexIndex(column + 1, row + 1);
      const d = vertexIndex(column, row + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const TERRAIN_SLOPE_RAMP = [
  {at: 0, color: new THREE.Color('#d5c7aa')},
  {at: 18, color: new THREE.Color('#a89c94')},
  {at: 35, color: new THREE.Color('#8e5739')},
  {at: 55, color: new THREE.Color('#c7551b')},
];

/** Quiet fill for the joint between elevation sources: shares the terrain's vertices, so it is a marked
 * seam rather than invented terrain, and it stops the background showing through as black gashes. */
function createTerrainSeamMesh(terrainGeometry: THREE.BufferGeometry) {
  const seamIndices = terrainGeometry.userData.seamIndices as number[] | undefined;
  if (!seamIndices?.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', terrainGeometry.getAttribute('position'));
  geometry.setIndex(seamIndices);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: TERRAIN_SEAM_COLOR, side: THREE.DoubleSide, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: 3,
  }));
  mesh.name = 'terrain-datum-seam';
  mesh.renderOrder = 19;
  mesh.userData.tooltipItems = [{title: 'Elevation source joint', rows: ['Survey and regional terrain meet here with no verified common vertical datum.', 'Shown as a neutral seam, not blended terrain.'], tone: '#8a8d86'}];
  return mesh;
}

function createTexturedTerrainPatchGeometry(resources: TangaTerrainResources, mode: GeologyMode, display: TerrainDisplay) {
  // Sample the source surface without projecting millions of vertices. This
  // caps the terrain at 404k triangles (previously 2.87m) across every chapter.
  const segmentsX = 384;
  const segmentsY = 526;
  const width = TERRAIN_PATCH_WIDTH;
  const depth = TERRAIN_PATCH_DEPTH;
  const rowWidth = segmentsX + 1;
  const vertexCount = rowWidth * (segmentsY + 1);
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = mode === 'topography' ? new Float32Array(vertexCount * 3) : null;
  const surveyedVertices = new Uint8Array(vertexCount);
  const indices = new Uint32Array(segmentsX * segmentsY * 6);
  const nearbyContextColor = new THREE.Color('#566451');
  const regionalContextColor = new THREE.Color('#737f83');
  const topographyEdgeColor = new THREE.Color(SKY_COLOR);
  let vertexCursor = 0;
  let indexCursor = 0;
  let omittedSourceSeamTriangles=0;
  // Seam triangles stay out of the terrain surface; they are drawn separately as a marked datum joint.
  const seamIndices: number[] = [];

  for (let row = 0; row <= segmentsY; row += 1) {
    const planeY = (row / segmentsY - 0.5) * depth;
    for (let column = 0; column <= segmentsX; column += 1) {
      const x = (column / segmentsX - 0.5) * width;
      const verticalScale = mode === 'topography' ? 1 : VERTICAL_EXAGGERATION;
      const sample = sampleTerrainAtLocal(resources, x, planeY, 0, verticalScale);
      const positionOffset = vertexCursor * 3;
      const uvOffset = vertexCursor * 2;
      positions[positionOffset] = x;
      positions[positionOffset + 1] = sample.y;
      positions[positionOffset + 2] = -planeY;
      surveyedVertices[vertexCursor] = sample.surveyed ? 1 : 0;
      uvs[uvOffset] = sample.u;
      uvs[uvOffset + 1] = sample.v;
      if (mode === 'topography') {
        const colorOffset = positionOffset;
        const colorTarget = colors!;
        if (!sample.surveyed) {
          // Three visual zones: the measured survey ramp, quiet nearby context,
          // then a cooler regional fade. These are display treatments, not
          // legal project boundaries or added geological interpretation.
          const distance = Math.hypot(x, planeY);
          const fade = clamp((distance - 1800) / 5700, 0, 1);
          // Dissolve the last stretch of the patch into the sky so its rectangular edge never reads as a slab.
          const edgeDistance = Math.min(width / 2 - Math.abs(x), depth / 2 - Math.abs(planeY));
          const edge = 1 - clamp(edgeDistance / TOPOGRAPHY_EDGE_FADE_M, 0, 1);
          const edgeBlend = edge * edge * (3 - 2 * edge);
          const contextR = nearbyContextColor.r + (regionalContextColor.r - nearbyContextColor.r) * fade;
          const contextG = nearbyContextColor.g + (regionalContextColor.g - nearbyContextColor.g) * fade;
          const contextB = nearbyContextColor.b + (regionalContextColor.b - nearbyContextColor.b) * fade;
          colorTarget[colorOffset] = contextR + (topographyEdgeColor.r - contextR) * edgeBlend;
          colorTarget[colorOffset + 1] = contextG + (topographyEdgeColor.g - contextG) * edgeBlend;
          colorTarget[colorOffset + 2] = contextB + (topographyEdgeColor.b - contextB) * edgeBlend;
        } else if (display === 'slope' && sample.slopeDegrees !== null && Number.isFinite(sample.slopeDegrees)) {
          const value = clamp(sample.slopeDegrees, 0, 55);
          let index = 0;
          while (index < TERRAIN_SLOPE_RAMP.length - 2 && value > TERRAIN_SLOPE_RAMP[index + 1].at) index += 1;
          const low = TERRAIN_SLOPE_RAMP[index];
          const high = TERRAIN_SLOPE_RAMP[index + 1];
          const t = clamp((value - low.at) / (high.at - low.at), 0, 1);
          colorTarget[colorOffset] = low.color.r + (high.color.r - low.color.r) * t;
          colorTarget[colorOffset + 1] = low.color.g + (high.color.g - low.color.g) * t;
          colorTarget[colorOffset + 2] = low.color.b + (high.color.b - low.color.b) * t;
        } else {
          const surveyRange = resources.meta.survey_surface?.elevation_range_m;
          const elevationMin = surveyRange?.[0] ?? resources.meta.elevation_m.min;
          const elevationMax = surveyRange?.[1] ?? resources.meta.elevation_m.max;
          const elevationRange = Math.max(1, elevationMax - elevationMin);
          const normalized = clamp((sample.elevation - elevationMin) / elevationRange, 0, 1);
          let rampIndex = 0;
          while (rampIndex < TOPOGRAPHY_ELEVATION_RAMP.length - 2 && normalized > TOPOGRAPHY_ELEVATION_RAMP[rampIndex + 1].at) rampIndex += 1;
          const lower = TOPOGRAPHY_ELEVATION_RAMP[rampIndex];
          const upper = TOPOGRAPHY_ELEVATION_RAMP[rampIndex + 1];
          const blend = clamp((normalized - lower.at) / (upper.at - lower.at), 0, 1);
          colorTarget[colorOffset] = lower.color.r + (upper.color.r - lower.color.r) * blend;
          colorTarget[colorOffset + 1] = lower.color.g + (upper.color.g - lower.color.g) * blend;
          colorTarget[colorOffset + 2] = lower.color.b + (upper.color.b - lower.color.b) * blend;
        }
      }
      vertexCursor += 1;
    }
  }

  const vertexIndex = (column: number, row: number) => row * (segmentsX + 1) + column;
  for (let row = 0; row < segmentsY; row += 1) {
    const cy = ((row + 0.5) / segmentsY - 0.5) * depth;
    for (let column = 0; column < segmentsX; column += 1) {
      const cx = ((column + 0.5) / segmentsX - 0.5) * width;
            const a = vertexIndex(column, row);
      const b = vertexIndex(column + 1, row);
      const c = vertexIndex(column + 1, row + 1);
      const d = vertexIndex(column, row + 1);
      // Different elevation sources have no verified common vertical datum.
      // Never invent a steep wall by bridging their coverage edge.
      if (surveyedVertices[a] === surveyedVertices[b] && surveyedVertices[b] === surveyedVertices[d]) {
        indices[indexCursor++] = a;
        indices[indexCursor++] = b;
        indices[indexCursor++] = d;
      } else { omittedSourceSeamTriangles++; seamIndices.push(a, b, d); }
      if (surveyedVertices[b] === surveyedVertices[c] && surveyedVertices[c] === surveyedVertices[d]) {
        indices[indexCursor++] = b;
        indices[indexCursor++] = c;
        indices[indexCursor++] = d;
      } else { omittedSourceSeamTriangles++; seamIndices.push(b, c, d); }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, indexCursor), 1));
  geometry.userData.omittedSourceSeamTriangles=omittedSourceSeamTriangles;
  geometry.userData.seamIndices=seamIndices;
  geometry.computeVertexNormals();
  return geometry;
}

function createSurveyCoverageOutline(resources: TangaTerrainResources) {
  if (!resources.surveyCoverageData || !resources.surveyHeightData) return null;
  const {minX, maxX, minY, maxY} = resources.meta.bounds_utm;
  const width = resources.meta.width;
  const height = resources.meta.height;
  const dx = (maxX - minX) / width;
  const dy = (maxY - minY) / height;
  const positions: number[] = [];
  const append = (row: number, column: number, xOffset: number, northOffset: number) => {
    const index = row * width + column;
    const east = minX + (column + xOffset) * dx;
    const north = maxY - (row + northOffset) * dy;
    const base = resources.surveyHeightData![index] - LOCAL_VERTICAL_DATUM + 9;
    positions.push(east - PROJECT_UTM_CENTER.easting, base, -(north - PROJECT_UTM_CENTER.northing));
  };
  const valid = (row: number, column: number) => (
    row >= 0 && row < height && column >= 0 && column < width
    && resources.surveyCoverageData![row * width + column] === 1
  );
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      if (!valid(row, column)) continue;
      if (!valid(row - 1, column)) { append(row, column, 0, 0); append(row, column, 1, 0); }
      if (!valid(row + 1, column)) { append(row, column, 0, 1); append(row, column, 1, 1); }
      if (!valid(row, column - 1)) { append(row, column, 0, 0); append(row, column, 0, 1); }
      if (!valid(row, column + 1)) { append(row, column, 1, 0); append(row, column, 1, 1); }
    }
  }
  if (!positions.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

function addSubsurfaceGlassWindow(stage: THREE.Group, mode: GeologyMode) {
  if (mode !== 'subsurface') return;

  const roofMaterial = new THREE.MeshBasicMaterial({
    color: 0xa7f3ff,
    transparent: true,
    opacity: 0.095,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const roof = new THREE.Mesh(new THREE.PlaneGeometry(3160, 3860, 1, 1), roofMaterial);
  roof.rotation.x = -Math.PI / 2;
  roof.position.y = SURFACE_Y + 34;
  roof.renderOrder = 3;
  stage.add(roof);

  const curtainMaterial = new THREE.MeshBasicMaterial({
    color: 0x7dd3fc,
    transparent: true,
    opacity: 0.065,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const curtainSpecs = [
    {size: [3160, 590], position: [0, -250, -1930], rotation: [0, 0, 0]},
    {size: [3160, 590], position: [0, -250, 1930], rotation: [0, 0, 0]},
    {size: [3860, 590], position: [-1580, -250, 0], rotation: [0, Math.PI / 2, 0]},
    {size: [3860, 590], position: [1580, -250, 0], rotation: [0, Math.PI / 2, 0]},
  ] as const;

  curtainSpecs.forEach((spec) => {
    const curtain = new THREE.Mesh(new THREE.PlaneGeometry(spec.size[0], spec.size[1]), curtainMaterial.clone());
    curtain.position.set(spec.position[0], spec.position[1], spec.position[2]);
    curtain.rotation.set(spec.rotation[0], spec.rotation[1], spec.rotation[2]);
    curtain.renderOrder = 2;
    stage.add(curtain);
  });

}

function makeDrillTubeMatrix(start: THREE.Vector3, end: THREE.Vector3, matrix: THREE.Matrix4, radius: number) {
  const direction = end.clone().sub(start);
  const length = Math.max(1, direction.length());
  const midpoint = start.clone().add(end).multiplyScalar(0.5);
  const quaternion = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.normalize()
  );
  matrix.compose(midpoint, quaternion, new THREE.Vector3(radius, length, radius));
}

function formatDepth(segment: DrillSegment) {
  return `${segment.depthFrom.toFixed(1)}-${segment.depthTo.toFixed(1)} m`;
}

function drillTooltip(segment: DrillSegment, title: string, tone: string, extraRows: string[] = []): DrillPickInfo {
  return {
    title,
    tone,
    rows: [
      `Hole ${segment.holeId}`,
      `Depth ${formatDepth(segment)}`,
      `TGC ${segment.carbon.toFixed(2)}%`,
      `Lithology ${lithologyLabel(segment.lithology)}`,
      ...extraRows,
    ],
  };
}

function blockTooltip(block: ResourceBlock): DrillPickInfo {
  const bin = tgcGradeBin(block.carbon);
  return {
    title: `${block.carbon.toFixed(2)}% TGC`,
    tone: bin.color,
    rows: [
      `${bin.label} grade`,
      `${block.classification} resource`,
      `${Math.round(block.dx)} × ${Math.round(block.dy)} × ${Math.round(block.dz)} m block`,
    ],
  };
}

function makeCollarLabelSprite(text: string, opacity: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 82;
  const context = canvas.getContext('2d');
  if (!context) return null;

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.font = '700 28px Inter, Arial, sans-serif';
  context.textBaseline = 'middle';
  const metrics = context.measureText(text);
  const panelWidth = Math.min(238, Math.max(94, metrics.width + 34));
  const x = (canvas.width - panelWidth) / 2;

  context.fillStyle = `rgba(8, 10, 14, ${0.32 * opacity})`;
  context.strokeStyle = `rgba(255, 255, 255, ${0.28 * opacity})`;
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(x, 18, panelWidth, 38, 8);
  context.fill();
  context.stroke();

  context.fillStyle = `rgba(255, 255, 255, ${0.86 * opacity})`;
  context.textAlign = 'center';
  context.fillText(text, canvas.width / 2, 37);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity,
    depthWrite: false,
    depthTest: true,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(panelWidth * 1.15, 42, 1);
  sprite.renderOrder = 14;
  return sprite;
}

function disposeObject(object: THREE.Object3D) {
  const disposedTextures = new Set<THREE.Texture>();
  const disposeMaterial = (material: THREE.Material | undefined) => {
    if (!material) return;
    // GLTF materials may own more than the common color/alpha maps. Dispose
    // every direct texture slot (including normal, roughness, emissive and
    // environment maps) once per scene teardown. Multiple materials can share
    // the same Texture instance, so avoid dispatching dispose repeatedly.
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
        disposedTextures.add(value);
        value.dispose();
      }
    }
    material.dispose();
  };
  object.traverse((child: any) => {
    child.geometry?.dispose?.();
    if (Array.isArray(child.material)) {
      child.material.forEach(disposeMaterial);
    } else {
      disposeMaterial(child.material);
    }
  });
}

export type WebGlRecoveryView = {
  mode: GeologyMode;
  position: [number, number, number];
  target: [number, number, number];
  up?: [number, number, number];
  surfaceOpacity?: number | null;
  sitePlanView?: boolean;
  pitBlockFocus?: 0 | 1 | null;
  miningBeat?: number;
  fov: number;
  geologyStage?: 'plan' | 'mapped-relief' | 'interpreted-depth';
};

// The scene remounts after WEBGL_lose_context is restored. Keep the payload in
// module memory as the primary handoff, with sessionStorage as a page-reload
// fallback for browsers that tear down the document while recovering graphics.
const webGlRecoveryViews = new Map<string, WebGlRecoveryView>();

export default function TangaThreeGeologyScene({
  visible,
  mode,
  resourceFocus,
  rotationKey,
  cameraDropKey,
  cameraCommand,
  recoveryView: parentRecoveryView,
  onRecoveryViewChange,
  assetQuality = 'preview',
  onLoadState,
  labelDensity = 'key',
  layerSettings = DEFAULT_LAYER_SETTINGS,
  onLayerOpacity,
  pitGradeFocus = null,
  pitBlocksFocus = false,
  opsBridge,
  terrainCompare = {enabled: false, split: 50},
  onTerrainCompareSplit,
  inspectionMode = false,
  cinematic = false,
  onCinemaHotspot,
  onRetry,
  selectedGeologyUnit = null,
  hiddenGeologyUnits = [],
  onSelectGeologyUnit,
  resourceToolsMount,
  terrainToolsMount,
  onGeologyLegendMount,
  onSiteFacilities,
  onAssayFacts,
  motionPaused: externalMotionPaused,
  onMotionPausedChange,
}: TangaThreeGeologySceneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const geologyRailBodyRef = useRef<HTMLDivElement | null>(null);
  const cameraMenuRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    const cameraMenu = cameraMenuRef.current;
    if (!cameraMenu) return;
    // Keep frequently used controls open on terrain/resource/site chapters.
    // Drillholes should lead with the selected-hole action; the camera and
    // opacity tools remain one click away so they do not compete with the
    // collar field and interval evidence on entry.
    const syncCameraMenu = () => {
      const desktop = window.matchMedia('(min-width: 1051px)').matches;
      cameraMenu.open = desktop && ['topography', 'resource', 'mine_planning'].includes(mode);
    };
    syncCameraMenu();
    window.addEventListener('resize', syncCameraMenu, {passive: true});
    return () => window.removeEventListener('resize', syncCameraMenu);
  }, [mode]);
  const [inspectionOpen, setInspectionOpen] = useState(false);
  const inspectionActiveRef=useRef(false);inspectionActiveRef.current=inspectionMode||inspectionOpen;
  useEffect(() => setInspectionOpen(false), [mode]);
  useEffect(() => { if (geologyRailBodyRef.current) geologyRailBodyRef.current.scrollTop=0; }, [inspectionOpen, inspectionMode]);
  const controlsRef = useRef<OrbitControls | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const gradeFocusMaterialsRef=useRef<THREE.Material[]>([]);
  // Terrain surface materials, shared with the legend cross-highlight so the
  // ground can fade back ("x-ray") and reveal the isolated subsurface grade.
  const terrainMaterialsRef = useRef<THREE.Material[]>([]);
  const rotationKeyRef = useRef(rotationKey);
  const cameraCommandRef = useRef<ThreeCameraCommand | null>(cameraCommand ?? null);
  const cameraCommandHandlerRef = useRef<((command: ThreeCameraCommand) => void) | null>(null);
  const selectedGeologyUnitRef = useRef(selectedGeologyUnit);
  selectedGeologyUnitRef.current = selectedGeologyUnit;
  const hiddenGeologyUnitsRef=useRef(hiddenGeologyUnits);
  hiddenGeologyUnitsRef.current=hiddenGeologyUnits;
  const onSelectGeologyUnitRef = useRef(onSelectGeologyUnit);
  onSelectGeologyUnitRef.current = onSelectGeologyUnit;
  const consumedCameraCommandIdRef = useRef(0);
  // VRIFY-style legend cross-highlight: hovering a TGC grade isolates that
  // grade in the model; clicking LOCKS the isolation so you can orbit with one
  // population shown. Hover previews over an active lock.
  const [hoveredGrade, setHoveredGrade] = useState<string | null>(null);
  const [lockedGrade, setLockedGrade] = useState<string | null>(null);
  const activeGrade = hoveredGrade ?? lockedGrade;
  const [status, setStatus] = useState('Preparing geology scene');
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;
  // Solid, depth-tested targets are the stable default. X-ray is an explicit
  // presenter choice because always-on-top categories can visually fight.
  const [targetXray, setTargetXray] = useState(false);
  const activePitBlockFocusRef = useRef<0 | 1 | null>(null);
  const pitGradeFocusRef = useRef<string | null>(pitGradeFocus);
  pitGradeFocusRef.current = pitGradeFocus;
  const [localMotionPaused, setLocalMotionPaused] = useState(false);
  const motionPaused = externalMotionPaused ?? localMotionPaused;
  const setMotionPaused = (update:boolean|((previous:boolean)=>boolean)) => {
    const next = typeof update === 'function' ? update(motionPaused) : update;
    setLocalMotionPaused(next);
    onMotionPausedChange?.(next);
  };
  const [sectionEnabled,setSectionEnabled]=useState(false);
  const [resourceSectionEnabled,setResourceSectionEnabled]=useState(false);
  const [crossSource,setCrossSource]=useState<SectionSource|null>(null);
  const crossViewRef=useRef<((section:SectionDefinition|null,flat:boolean,moveCamera?:boolean)=>void)|null>(null);
  const [sectionPosition,setSectionPosition]=useState(50);
  const [resourceSectionPosition,setResourceSectionPosition]=useState(50);
  const resourceSectionBoundsRef=useRef<[number,number]|null>(null);
  // Stage-local extent of the displayed resource blocks; frames the section shot on the cut face.
  const resourceBlockBoxRef=useRef<THREE.Box3|null>(null);
  const [hostOnly,setHostOnly]=useState(false);
  const [exploded,setExploded]=useState(false);
  const explodedRef=useRef(false);explodedRef.current=exploded;
  const revealCommand=useRef<((action:RevealAction)=>void)|null>(null);
  const [revealAction,setRevealAction]=useState<RevealAction>('none');
  const revealActionRef=useRef<RevealAction>(revealAction);
  revealActionRef.current=revealAction;
  const [spotlight,setSpotlight]=useState('');
  const spotlightRef=useRef('');spotlightRef.current=spotlight;
  const [journeyHoles,setJourneyHoles]=useState<string[]>([]),[journeyHole,setJourneyHole]=useState(''),[journeyReadout,setJourneyReadout]=useState('');
  const resetSurfaceRef=useRef<(()=>void)|null>(null);
  const [surfaceOpacity, setSurfaceOpacity] = useState<number|null>(()=>parentRecoveryView?.mode===mode&&'surfaceOpacity'in parentRecoveryView?parentRecoveryView.surfaceOpacity??null:null);
  const [authoredSurfaceOpacity,setAuthoredSurfaceOpacity]=useState(1);
  useEffect(()=>{if(surfaceOpacity===null)resetSurfaceRef.current?.();},[surfaceOpacity]);
  const surfaceOpacityRef=useRef<number|null>(null);surfaceOpacityRef.current=surfaceOpacity;
  const pitBlocksFocusRef=useRef(pitBlocksFocus);pitBlocksFocusRef.current=pitBlocksFocus;
  const opsBridgeRef=useRef(opsBridge);opsBridgeRef.current=opsBridge;
  useEffect(()=>{if(surfaceOpacityRef.current===null)resetSurfaceRef.current?.();},[pitBlocksFocus]);
  const [resourceCutoff, setResourceCutoff] = useState(3);
  const [resourceCutoffMax, setResourceCutoffMax] = useState(12);
  const [resourceCutoffSummary, setResourceCutoffSummary] = useState<ResourceCutoffSummary|null>(null);
  const resourceCutoffRef=useRef(resourceCutoff);resourceCutoffRef.current=resourceCutoff;
  const resourceCutoffMeshesRef=useRef<ResourceCutoffMeshGroup[]>([]);
  const resourceDrillRevealMeshesRef=useRef<ResourceDrillRevealMesh[]>([]);
  const resourceDrillRevealAnimationRef=useRef({active:false,elapsed:0});
  const resourceDrillRevealProgressRef=useRef(0);
  const resourceDrillRevealSegmentCountRef=useRef(0);
  const resourceDrillRevealCommandRef=useRef<(()=>void)|null>(null);
  resourceDrillRevealCommandRef.current=()=>{
    resourceDrillRevealAnimationRef.current={active:true,elapsed:0};
    resourceDrillRevealProgressRef.current=0;
    resourceDrillRevealMeshesRef.current.forEach(({mesh})=>{mesh.count=0;});
    hostRef.current?.setAttribute('data-resource-drill-reveal','0');
  };
  const applyResourceCutoffRef=useRef<((cutoff:number)=>void)|null>(null);
  applyResourceCutoffRef.current=(cutoff:number)=>{
    const groups=resourceCutoffMeshesRef.current;
    if(!groups.length)return;
    let visibleCells=0,availableCells=0,gradeSum=0;
    for(const group of groups){
      const grades=group.gradesDescending;
      let low=0,high=grades.length;
      while(low<high){
        const middle=(low+high)>>>1;
        if(grades[middle]>=cutoff)low=middle+1;else high=middle;
      }
      group.mesh.count=low;
      if(group.wireMesh)group.wireMesh.count=low;
      visibleCells+=low;
      availableCells+=grades.length;
      gradeSum+=group.prefixGradeSum[low]??0;
    }
    hostRef.current?.setAttribute('data-resource-cutoff',cutoff.toFixed(1));
    hostRef.current?.setAttribute('data-resource-cutoff-visible',String(visibleCells));
    setResourceCutoffSummary({visibleCells,availableCells,meanTgc:visibleCells?gradeSum/visibleCells:0});
  };
  useEffect(()=>{applyResourceCutoffRef.current?.(resourceCutoff);},[resourceCutoff]);
  useEffect(()=>{setSurfaceOpacity(null);},[mode]);
  const [terrainDisplay, setTerrainDisplay] = useState<TerrainDisplay>('elevation');
  const terrainDisplayRef = useRef(terrainDisplay);
  terrainDisplayRef.current = terrainDisplay;
  const updateTerrainDisplayRef = useRef<((display: TerrainDisplay) => void) | null>(null);
  useEffect(() => { updateTerrainDisplayRef.current?.(terrainDisplay); }, [terrainDisplay]);
  const [terrainProfile, setTerrainProfile] = useState<number[]>([]);
  const [terrainProfilePosition, setTerrainProfilePosition] = useState(50);
  const terrainProfilePositionRef = useRef(50);
  terrainProfilePositionRef.current = terrainProfilePosition;
  const [terrainProfileSweeping, setTerrainProfileSweeping] = useState(false);
  const terrainSweepProgressRef = useRef(0);
  const journeyCommand=useRef<((id:string|null, stopDepth?:number)=>void)|null>(null);
  const [plantCutaway,setPlantCutaway]=useState(false);
  const [plantProcess,setPlantProcess]=useState('all');
  const [mappedSurfaceStage,setMappedSurfaceStage]=useState(false);
  const detailOptions=useRef({sectionEnabled,sectionPosition,resourceSectionEnabled,resourceSectionPosition,hostOnly,plantCutaway,plantProcess});
  detailOptions.current={sectionEnabled,sectionPosition,resourceSectionEnabled,resourceSectionPosition,hostOnly,plantCutaway,plantProcess};
  const [haulCount, setHaulCount] = useState(0);
  const [haulStatus,setHaulStatus]=useState<'idle'|'loading'|'ready'|'failed'>('idle');
  const [targetCount, setTargetCount] = useState(0);
  const [targetDisplayCount, setTargetDisplayCount] = useState(0);
  const [pitBlocksStatus, setPitBlocksStatus] = useState<'loading' | 'ready' | 'error'>('ready');
  const pitBlockRetryRef = useRef<(() => void) | null>(null);
  const [mineOrientation,setMineOrientation]=useState<'oblique'|'plan'>('oblique');
  const updateMineOrientation=(orientation:'oblique'|'plan')=>{
    setMineOrientation(orientation);
    window.dispatchEvent(new CustomEvent('tanga:mine-orientation-change',{detail:orientation}));
  };
  useEffect(()=>{updateMineOrientation('oblique');},[mode]);
  const [evidenceHoleIds,setEvidenceHoleIds]=useState<string[]>([]);
  const [focusedSource,setFocusedSource]=useState<string|null>(null);
  const evidenceFocusRef=useRef<((holeId:string)=>void)|null>(null);
  const [miningBeat,setMiningBeat]=useState(3);
  const [mineSequence,setMineSequence]=useState(0);
  const [mineSequencePlaying, setMineSequencePlaying] = useState(false);
  const [mineSequenceActive,setMineSequenceActive]=useState(false);
  useEffect(()=>{setMineSequence(0);setMineSequenceActive(false);setMineSequencePlaying(false);},[mode]);
  useEffect(() => {
    if (!mineSequencePlaying || motionPaused) return;
    if (mineSequence >= 12) {
      setMineSequencePlaying(false);
      return;
    }
    const step = window.setInterval(() => {
      if (!document.hidden) setMineSequence(value => Math.min(12, value + 1));
    }, 1600);
    return () => window.clearInterval(step);
  }, [mineSequencePlaying, mineSequence, motionPaused]);
  const [storyPlaying,setStoryPlaying]=useState(false);
  const [storyReplay,setStoryReplay]=useState(0);
  const [evidenceVisible,setEvidenceVisible]=useState(true);
  const miningStoryOptions=useRef({beat:0,playing:true,replay:0,holes:true});
  miningStoryOptions.current={beat:miningBeat,playing:storyPlaying,replay:storyReplay,holes:evidenceVisible};
  const presentationOptions = useRef({targetXray:false,motionPaused:false,mineSequence:0,mineSequenceActive:false});
  presentationOptions.current={targetXray,motionPaused,mineSequence,mineSequenceActive};
  useEffect(() => {
    if (mode !== 'topography' || !terrainProfileSweeping) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) {
      setTerrainProfilePosition(100);
      setTerrainProfileSweeping(false);
      return;
    }

    let frame = 0;
    let previous = 0;
    let lastPaint = 0;
    const advance = (now: number) => {
      if (!previous) previous = now;
      const delta = Math.min(100, now - previous);
      previous = now;
      if (!document.hidden && !presentationOptions.current.motionPaused) {
        terrainSweepProgressRef.current = Math.min(1, terrainSweepProgressRef.current + delta / 7000);
        if (now - lastPaint >= 45 || terrainSweepProgressRef.current >= 1) {
          lastPaint = now;
          setTerrainProfilePosition(Math.round(terrainSweepProgressRef.current * 100));
        }
        if (terrainSweepProgressRef.current >= 1) {
          setTerrainProfileSweeping(false);
          return;
        }
      }
      frame = window.requestAnimationFrame(advance);
    };
    const finishForReducedMotion = () => {
      if (!reducedMotion.matches) return;
      setTerrainProfilePosition(100);
      setTerrainProfileSweeping(false);
    };
    reducedMotion.addEventListener('change', finishForReducedMotion);
    frame = window.requestAnimationFrame(advance);
    return () => {
      window.cancelAnimationFrame(frame);
      reducedMotion.removeEventListener('change', finishForReducedMotion);
    };
  }, [mode, motionPaused, terrainProfileSweeping]);
  const [sceneReady, setSceneReady] = useState(false);
  const [projectedFrame, setProjectedFrame] = useState<ProjectedCalloutFrame>({width: 0, height: 0, items: []});
  const [navInstrument, setNavInstrument] = useState<ThreeNavInstrument>(DEFAULT_NAV_INSTRUMENT);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltip | null>(null);
  const [selectedBlockTooltip, setSelectedBlockTooltip] = useState<HoverTooltip | null>(null);
  useEffect(() => {
    if (!selectedBlockTooltip) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedBlockTooltip(null);
    };
    window.addEventListener('keydown', dismissOnEscape);
    return () => window.removeEventListener('keydown', dismissOnEscape);
  }, [selectedBlockTooltip]);
  // Derived drill results, kept in state so the narration callouts and the
  // headline panel quote the same numbers the scene labels do.
  const [assayFacts, setAssayFacts] = useState<AssayFacts | null>(null);
  // Read inside the scene effect without making label density a dependency —
  // changing tiers must not tear down and rebuild the whole WebGL scene.
  // Presenter layer state. Kept in a ref so the scene effect never rebuilds
  // just because a slider moved, and applied through a stage ref instead.
  const layerSettingsRef = useRef<DeckLayerSettings>(layerSettings);
  const terrainCompareRef = useRef(terrainCompare);
  terrainCompareRef.current = terrainCompare;
  // True while the pointer or focus is on a Cinema hotspot; holds the camera drift still.
  const hotspotHoldRef = useRef(false);
  const cinematicRef = useRef(cinematic);
  cinematicRef.current = cinematic;
  const stageRef = useRef<THREE.Object3D | null>(null);
  useEffect(() => {
    layerSettingsRef.current = layerSettings;
    if (stageRef.current) applyDeckLayers(stageRef.current, layerSettings);
  }, [layerSettings]);

  const labelDensityRef = useRef<LabelDensity>(labelDensity);
  // Lets a density change re-place labels immediately rather than waiting for
  // the next animation frame, which matters when the render loop is idling on
  // a static camera (or throttled by the browser).
  const projectCalloutsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    labelDensityRef.current = labelDensity;
    projectCalloutsRef.current?.();
  }, [labelDensity]);
  // Same reason: a new callback identity from the parent must not remount the scene.
  const onAssayFactsRef = useRef(onAssayFacts);
  useEffect(() => {
    onAssayFactsRef.current = onAssayFacts;
  }, [onAssayFacts]);

  useEffect(() => {
    rotationKeyRef.current = rotationKey;
  }, [rotationKey]);

  useEffect(() => {
    cameraCommandRef.current = cameraCommand ?? null;
    if (!visible || !cameraCommand) return;
    cameraCommandHandlerRef.current?.(cameraCommand);
  }, [cameraCommand, visible]);

  useEffect(() => {
    if (!visible || !hostRef.current) return;

    resourceCutoffMeshesRef.current=[];
    resourceDrillRevealMeshesRef.current=[];
    resourceDrillRevealAnimationRef.current={active:false,elapsed:0};
    resourceDrillRevealProgressRef.current=0;
    resourceDrillRevealSegmentCountRef.current=0;
    resourceSectionBoundsRef.current=null;
    resourceBlockBoxRef.current=null;
    setResourceCutoffSummary(null);
    let cancelled = false;
    let siteSceneReady = false;
    let cancelTerrainUpgrade: (() => void) | null = null;
    consumedCameraCommandIdRef.current=0;
    const sceneStartedAt = performance.now();
    let sceneReadyAt: number | null = null;
    const publishLoadState = (sceneState: SceneLoadState, terrainState: SceneLoadState, quality: AssetQuality, message: string) => {
      if(sceneState==='ready'&&sceneReadyAt===null)sceneReadyAt=performance.now();
      setSceneReady(sceneState === 'ready');
      onLoadState?.({scene: sceneState, terrain: terrainState, quality, message, elapsedMs: Math.round((sceneReadyAt??performance.now()) - sceneStartedAt)});
    };
    // Readiness follows usable scene data, not the optional cinematic camera
    // move. The view can be interrupted immediately and a slow/suspended RAF
    // must never leave the presentation controls disabled.
    const reportLoadState = publishLoadState;

    reportLoadState('loading', 'loading', assetQuality, 'Drawing preview surface');
    evidenceFocusRef.current=null;
    crossViewRef.current=null;
    setCrossSource(null);
    setEvidenceHoleIds([]);
    setFocusedSource(null);
    setProjectedFrame({width: 0, height: 0, items: []});
    setNavInstrument(DEFAULT_NAV_INSTRUMENT);
    setHoverTooltip(null);
    setSelectedBlockTooltip(null);
    const host = hostRef.current;
    const lowPower = lowPowerPresentation();
    delete host.dataset.loadedDrillholes;
    delete host.dataset.loadedResourceCells;
    let resourceTargetGrade: number | undefined;
    setResourceCutoffMax(12);
    // This chapter is a dedicated product/evidence composition, not a second
    // mine viewer. Avoid loading and rendering an invisible industrial campus.
    if(['metallurgy'].includes(mode)){
      cameraCommandHandlerRef.current=null;
      setStatus('Metallurgy laboratory results ready');
      reportLoadState('ready','idle',assetQuality,'Eight composite results; IMO and AMC report basis');
      return;
    }
    const scene = new THREE.Scene();
    // A horizon, not a void. The reference decks put a flat, slightly warm sky
    // behind the ground so there is a visible horizon line — that line is what
    // makes "above ground" and "below ground" legible, and it is the thing that
    // makes a subsurface view read as a deposit rather than as floating shapes.
    // Left transparent (background = null) would show the page's black through,
    // which is what flattened the scene before.
    const subsurfaceStudio = ['drillholes','subsurface','resource'].includes(mode);
    // Host-rock chapter uses the graphite base (#0B0D10) like every other
    // evidence chapter; the mapped units drape on the terrain patch against it.
    const sceneSky = mode==='subsurface' ? 0x0b0d10 : subsurfaceStudio ? 0x3c4650 : SKY_COLOR;
    scene.background = new THREE.Color(sceneSky);
    // Fog tinted to the sky so distant ground fades into the horizon instead of
    // ending on a hard cut.
    const authoredFog = new THREE.Fog(sceneSky, 4600, 12000);
    scene.fog = authoredFog;

    const depthGridGroup = new THREE.Group();
    depthGridGroup.name = 'depth-grid';
    depthGridGroup.renderOrder = -100;
    scene.add(depthGridGroup);

    const addDepthGrid = () => {
      const gridColor = new THREE.Color('#8ea3c0');
      const axisColor = new THREE.Color('#f8fcff');
      const majorColor = new THREE.Color('#dfe9f6');
      const gridMaterial = new THREE.LineBasicMaterial({ color: gridColor, transparent: true, opacity: 0.14, depthWrite: false });
      const axisMaterial = new THREE.LineBasicMaterial({ color: axisColor, transparent: true, opacity: 0.96, depthWrite: false });
      const majorMaterial = new THREE.LineBasicMaterial({ color: majorColor, transparent: true, opacity: 0.76, depthWrite: false });

      const width = TERRAIN_PATCH_WIDTH;
      const depth = TERRAIN_PATCH_DEPTH;
      const xMin = -width / 2;
      const xMax = width / 2;
      const zMin = -depth / 2;
      const zMax = depth / 2;
      const yTop = SURFACE_Y - 160;
      const yBottom = SURFACE_Y - 420;
      const xTicks = [405.9, 406.0, 406.2, 406.4, 406.7];
      const zTicks = [7.5149, 7.5151];
      const yTicks = [0, -35, -74, -113, -152, -191, -230].map((v) => SURFACE_Y + v);
      const crossSteps = [0, 0.25, 0.5, 0.75, 1];
      const lineSteps = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];

      const addLine = (points: THREE.Vector3[], material: THREE.LineBasicMaterial, renderOrder = -2) => {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material.clone());
        line.renderOrder = renderOrder;
        depthGridGroup.add(line);
      };

      lineSteps.forEach((t) => {
        const x = xMin + (xMax - xMin) * t;
        addLine([new THREE.Vector3(x, yBottom, zMin), new THREE.Vector3(x, yBottom, zMax)], t === 0 || t === 1 ? majorMaterial : gridMaterial);
      });

      lineSteps.forEach((t) => {
        const z = zMin + (zMax - zMin) * t;
        addLine([new THREE.Vector3(xMin, yBottom, z), new THREE.Vector3(xMax, yBottom, z)], t === 0 || t === 1 ? majorMaterial : gridMaterial);
      });

      addLine([new THREE.Vector3(xMin, yBottom, zMin), new THREE.Vector3(xMax, yBottom, zMin)], axisMaterial, -1);
      addLine([new THREE.Vector3(xMax, yBottom, zMin), new THREE.Vector3(xMax, yBottom, zMax)], axisMaterial, -1);
      addLine([new THREE.Vector3(xMax, yBottom, zMax), new THREE.Vector3(xMin, yBottom, zMax)], axisMaterial, -1);
      addLine([new THREE.Vector3(xMin, yBottom, zMax), new THREE.Vector3(xMin, yBottom, zMin)], axisMaterial, -1);
      yTicks.forEach((y, index) => {
        const tickLength = index === 0 || index === yTicks.length - 1 || index === 3 ? 42 : 28;
        addLine([
          new THREE.Vector3(xMax, y, zMax),
          new THREE.Vector3(xMax + tickLength, y, zMax),
        ], index === 0 || index === yTicks.length - 1 || index === 3 ? majorMaterial : gridMaterial, -1);
      });

      const makeLabelTexture = (textValue: string, widthPx = 280, heightPx = 82, align: CanvasTextAlign = 'left') => {
        const canvas = document.createElement('canvas');
        canvas.width = widthPx;
        canvas.height = heightPx;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const pad = 7;
        const radius = 10;
        ctx.fillStyle = 'rgba(5, 8, 14, 0.36)';
        ctx.strokeStyle = 'rgba(233, 241, 252, 0.035)';
        ctx.lineWidth = 0.35;
        ctx.beginPath();
        ctx.moveTo(pad + radius, pad);
        ctx.arcTo(canvas.width - pad, pad, canvas.width - pad, canvas.height - pad, radius);
        ctx.arcTo(canvas.width - pad, canvas.height - pad, pad, canvas.height - pad, radius);
        ctx.arcTo(pad, canvas.height - pad, pad, pad, radius);
        ctx.arcTo(pad, pad, canvas.width - pad, pad, radius);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.font = '600 19px Inter, Arial, sans-serif';
        ctx.fillStyle = '#f6fbff';
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
        ctx.shadowBlur = 1;
        ctx.fillText(textValue, align === 'center' ? widthPx / 2 : pad + 8, heightPx / 2 + 1);
        const texture = new THREE.CanvasTexture(canvas);
        texture.needsUpdate = true;
        texture.anisotropy = 4;
        return texture;
      };
      const makeSprite = (textValue: string, position: THREE.Vector3, scale = 132, widthPx = 240, heightPx = 72, align: CanvasTextAlign = 'left') => {
        const texture = makeLabelTexture(textValue, widthPx, heightPx, align);
        if (!texture) return;
        const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false, opacity: 1 });
        const sprite = new THREE.Sprite(material);
        sprite.position.copy(position);
        sprite.scale.set(scale, scale * 0.30, 1);
        depthGridGroup.add(sprite);
      };
      makeSprite('EASTING', new THREE.Vector3(xMin + width * 0.018, yBottom - 20, zMin + depth * 0.03), 112, 196, 58, 'left');
      xTicks.forEach((tick, index) => {
        const pos = xMin + width * (0.08 + (0.72 * index) / (xTicks.length - 1));
        makeSprite(`${tick.toFixed(1)}k`, new THREE.Vector3(pos, yBottom - 10, zMin + depth * 0.01), 82, 108, 52, 'center');
      });
      makeSprite('NORTHING', new THREE.Vector3(xMax + 30, yBottom - 20, zMin + depth * 0.14), 112, 196, 58, 'left');
      zTicks.forEach((tick, index) => {
        const pos = zMin + depth * (0.23 + 0.24 * index);
        makeSprite(`${tick.toFixed(4)}M`, new THREE.Vector3(xMax + 30, yBottom - 10, pos), 82, 112, 52, 'center');
      });
      makeSprite('ELEVATION', new THREE.Vector3(xMax + 24, SURFACE_Y + 20, zMax), 112, 196, 58, 'left');
      makeSprite('0', new THREE.Vector3(xMax + 36, SURFACE_Y, zMax), 68, 68, 42, 'center');
      yTicks.forEach((y, index) => {
        const elevated = index === 0 || index === yTicks.length - 1 || index === 3;
        const label = `${Math.round(y - SURFACE_Y)}`;
        const posY = y - (index === 0 ? 2 : index === yTicks.length - 1 ? 1 : 0);
        makeSprite(label, new THREE.Vector3(xMax + 36, posY, zMax), elevated ? 74 : 66, 70, 42, 'center');
      });
    };
    // Depth grid intentionally not drawn. It boxed every 3D scene in measured
    // wireframe with elevation ticks, which read as a modelling viewport rather
    // than a presentation. The scale bar, compass and depth bracket carry the
    // same measurement information without wrapping the deposit in a cage.
    // ( is kept for now in case the measured view is wanted as an
    // explicit toggle later.)
    void addDepthGrid;

    const lowCamera = cameraDropKey > 0 || cameraCommandRef.current?.action === 'bottomView';
const cameraShot = cameraShotForMode(mode, lowCamera);
    let sitePlan: SitePlan | null = null;
    let sourcePitSurfaces:SourcePitSurface[]=[];
    let minePlanSourceBlocks:ResourceBlock[]=[];
    let processPlant: THREE.Group | null = null;
    let plantRoofMeshes: THREE.Mesh[] = [];
    let developmentInfrastructure: THREE.Group | null = null;
    let opsReplay: OpsReplay | null = null;
    // Set when the ops shot opened before the haul corridors existed; reframe once they do.
    let opsFramePending = false;
    let siteCampus:THREE.Group|null=null;
    let campusFacilities:CampusFacility[]=[];
    let mineCampusReady=false;
    if(mode==='mine_planning')onSiteFacilities?.([]);
    const developmentMarkers:{group:THREE.Group;offset:number;length:number}[]=[];
    let feedAnchor: THREE.Vector3 | null = null;
    let facilityFocused = false;
    let inspectedPit: 0 | 1 | null = null;
    let geologyPlan = false;
    let geologyOblique = false;
    let sitePlanView = false;
    let geologyDepthBlend = 1;
    let geologyBlendTime = 0;
    let geologyMapRevealStartedAt = -Infinity;
    let geologySurface:THREE.Group|null=null;
    let geologySurfaceOpacity=0;
    let geologySectionLocator:THREE.Group|null=null;
    const geologyPlanTarget=new THREE.Vector3();
    let geologyModelReady = false;
    const geologyPlanExtent = new THREE.Vector3(2500, 0, 5000);
    const planProjection = new THREE.OrthographicCamera();
    let processMarker: THREE.Mesh | null = null;
    let plantDetailKey='';
    let plantRoofProgress=0;
    const targetMeshes: THREE.InstancedMesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>[]=[];
    const pitSurfaces:THREE.Mesh[]=[];
    const pitRamps:THREE.Mesh[]=[];
    const sequenceOutlines:THREE.LineLoop[][]=[];
    const closureLakes:THREE.Mesh[]=[];
    const restorationColors: {attribute: THREE.BufferAttribute; rock: Float32Array; planted: Float32Array}[] = [];
    let lastRestoration = -1;
    const revealBlocks:THREE.InstancedMesh[]=[];
    const geologyMeshes:THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>[]=[];
    let separation=0;
    const sectionPlane=new THREE.Plane(new THREE.Vector3(0,0,1),0);
    const sectionPlanes=[sectionPlane];
    const haulTrucks:{mesh:THREE.Group;trail:THREE.InstancedMesh;points:THREE.Vector3[];length:number;offset:number;legDuration:number}[]=[];
    const haulRampPaths:(THREE.Vector3[]|null)[]=[];
    const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let motionTime=0,lastMotionElapsed=0;
    const evidenceGroup=new THREE.Group();evidenceGroup.name='Selected source drill traces';
    const evidenceLines:THREE.LineSegments[]=[];
    let storyMotionStart=0,consumedReplay=0,lastStoryBeat=-1;
    let calloutsForProjection = threeCallouts(mode, resourceFocus, null);
    let siteOverviewCallouts: ThreeCallout[] = [];
    const calloutAnchorOverrides = new Map<string, ThreeOwnerLocalAnchor>();
    const calloutObjects = new Map<string, THREE.Object3D>();
    const calloutOccluders: THREE.Object3D[] = [];
    const terrainSurfaceMaterials: THREE.Material[] = [];
    // Depth-only twins of the terrain; hidden while the surface is glass.
    const terrainOccluders: THREE.Mesh[] = [];
    // The terrain surfaces themselves, so the mine plan can carve a pit into
    // their height field rather than float a shell over unbroken ground.
    const terrainMeshes: THREE.Mesh[] = [];
    terrainMaterialsRef.current = terrainSurfaceMaterials;
    let surfaceCameraView: SurfaceCameraView = lowCamera ? 'bottom' : 'default';
    const applyTerrainSurfaceView = () => {
      const opacity = terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current);
      const isGlass = opacity < 1;
      setAuthoredSurfaceOpacity(opacity);
      terrainSurfaceMaterials.forEach((material) => {
        material.visible = true;
        material.opacity = opacity;
        material.transparent = isGlass;
        // Depth writing has to go with transparency: a see-through surface that
        // still writes depth occludes everything behind it, which is what made
        // the cutaway impossible even at low opacity.
        material.depthWrite = !isGlass;
        material.needsUpdate = true;
      });
      // The terrain also carries depth-only twins (colorWrite off, depthWrite
      // on) whose entire job is to hide what is underground. They have to step
      // aside for the cutaway, or the surface turns to glass and still occludes.
      terrainOccluders.forEach((occluder) => {
        // Opaque terrain already writes depth. A second depth-only pass is
        // redundant and can mask the contour surface after excavation.
        occluder.visible = false;
      });
    };
    resetSurfaceRef.current=applyTerrainSurfaceView;
    const registerTerrainSurfaceMaterial = (material: THREE.Material) => {
      terrainSurfaceMaterials.push(material);
      applyTerrainSurfaceView();
    };
    const recoveryViewKey = `tanga-webgl-recovery:${mode}`;
    let recoveryView: WebGlRecoveryView | null = parentRecoveryView?.mode === mode
      ? parentRecoveryView
      : webGlRecoveryViews.get(mode) ?? null;
    if (recoveryView) webGlRecoveryViews.delete(mode);
    try {
      const stored = sessionStorage.getItem(recoveryViewKey);
      if (!recoveryView && stored) {
        const candidate = JSON.parse(stored) as Partial<WebGlRecoveryView>;
        const validVector = (value?: number[]): value is [number, number, number] =>
          Array.isArray(value) && value.length === 3 && value.every((coordinate) => Number.isFinite(coordinate) && Math.abs(coordinate) <= 1e7);
        const distance = validVector(candidate.position) && validVector(candidate.target)
          ? Math.hypot(...candidate.position.map((coordinate, index) => coordinate - candidate.target![index]))
          : 0;
        const maxDistance = mode === 'subsurface' ? 34000 : 16000;
        if (validVector(candidate.position) && validVector(candidate.target) && distance >= 25 && distance <= maxDistance && Number.isFinite(candidate.fov) && candidate.fov! >= 10 && candidate.fov! <= 90) {
          recoveryView = {
            mode,
            position: candidate.position,
            target: candidate.target,
            ...(validVector(candidate.up)?{up:candidate.up}:{}),
            ...('surfaceOpacity' in candidate&&(candidate.surfaceOpacity===null||(typeof candidate.surfaceOpacity==='number'&&Number.isFinite(candidate.surfaceOpacity)&&candidate.surfaceOpacity>=0&&candidate.surfaceOpacity<=1))?{surfaceOpacity:candidate.surfaceOpacity}:{}),
            ...(typeof candidate.sitePlanView==='boolean'?{sitePlanView:candidate.sitePlanView}:{}),
            ...(mode === 'mine_planning' && (candidate.pitBlockFocus === 0 || candidate.pitBlockFocus === 1 || candidate.pitBlockFocus === null)
              ? {pitBlockFocus: candidate.pitBlockFocus} : {}),
            ...(mode === 'mine_planning' && typeof candidate.miningBeat === 'number' && [0, 1, 2, 3].includes(candidate.miningBeat)
              ? {miningBeat: candidate.miningBeat} : {}),
            fov: candidate.fov!,
            ...(mode==='subsurface'&&['plan','mapped-relief','interpreted-depth'].includes(candidate.geologyStage??'')?{geologyStage:candidate.geologyStage as 'plan'|'mapped-relief'|'interpreted-depth'}:{}),
          };
        }
      }
      if (stored) sessionStorage.removeItem(recoveryViewKey);
    } catch { /* Session storage is optional; retain the authored camera. */ }
    if(recoveryView&&'surfaceOpacity'in recoveryView)setSurfaceOpacity(recoveryView.surfaceOpacity??null);
    const camera = new THREE.PerspectiveCamera(42, host.clientWidth / host.clientHeight, 0.1, mode === 'subsurface' ? 65000 : 26000);
    camera.fov = recoveryView?.fov ?? cameraShot.fov;
    if(recoveryView?.up)camera.up.fromArray(recoveryView.up);
    camera.position.copy(recoveryView ? new THREE.Vector3(...recoveryView.position) : cameraShot.from);
    camera.updateProjectionMatrix();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: 'high-performance'});
    } catch {
      // Chrome can temporarily block new contexts after a GPU reset. Keep the
      // chapter and its source evidence available while graphics recover.
      const message = '3D graphics unavailable. Reload this tab if retry does not restore the scene.';
      setStatus(message);
      reportLoadState('error', 'degraded', assetQuality, message);
      disposeObject(scene);
      return;
    }
    const sceneMemoryDiagnostics = new URLSearchParams(window.location.search).get('scene-memory') === '1';
    let sceneGpuCaptured = false;
    if (sceneMemoryDiagnostics) {
      delete host.dataset.sceneGpuResources;
      delete host.dataset.sceneGpuResourcesAtUnmount;
    }
    const captureSceneGpuResources = (destination: 'live' | 'unmount') => {
      if (!sceneMemoryDiagnostics) return;
      const memory = renderer.info.memory;
      const meshTriangles: Array<{name: string; triangles: number; visible: boolean}> = [];
      if (destination === 'unmount' || !sceneGpuCaptured) {
        scene.traverse(object => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh || !mesh.geometry) return;
          const geometry = mesh.geometry;
          const count = geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0;
          if (count >= 3) meshTriangles.push({name: mesh.name || mesh.type, triangles: Math.floor(count / 3), visible: mesh.visible});
        });
        meshTriangles.sort((a, b) => b.triangles - a.triangles);
        sceneGpuCaptured = true;
      }
      const snapshot = JSON.stringify({
        geometries: memory.geometries,
        textures: memory.textures,
        programs: renderer.info.programs?.length ?? 0,
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        ...(meshTriangles.length ? {meshTriangles: meshTriangles.slice(0, 30)} : {}),
        contextLost: renderer.getContext().isContextLost(),
      });
      host.dataset[destination === 'live' ? 'sceneGpuResources' : 'sceneGpuResourcesAtUnmount'] = snapshot;
    };
    let wasContextLost = false;
    const onContextLost = (event: Event) => {
      event.preventDefault();
      wasContextLost = true;
      const recovery: WebGlRecoveryView = {
        mode,
        position: camera.position.toArray() as [number, number, number],
        target: controlsRef.current?.target.toArray() as [number, number, number] ?? DEFAULT_CAMERA_TARGET.toArray() as [number, number, number],
        up: camera.up.toArray() as [number, number, number],
        surfaceOpacity: surfaceOpacityRef.current,
        sitePlanView,
        ...(mode === 'mine_planning' ? {
          pitBlockFocus: activePitBlockFocusRef.current,
          miningBeat: Number(host.dataset.miningBeat ?? miningStoryOptions.current.beat),
        } : {}),
        fov: camera.fov,
        geologyStage: mode === 'subsurface'
          ? ['plan','mapped-relief','interpreted-depth'].includes(host.dataset.geologyStage ?? '')
            ? host.dataset.geologyStage as WebGlRecoveryView['geologyStage']
            : undefined
          : undefined,
      };
      webGlRecoveryViews.set(mode, recovery);
      onRecoveryViewChange?.(recovery);
      try {
        sessionStorage.setItem(recoveryViewKey, JSON.stringify(recovery));
      } catch { /* Camera recovery is best-effort if storage is disabled. */ }
      setStatus('WebGL context lost; the 3D scene is unavailable. Waiting for graphics recovery…');
      setSceneReady(false);
      onLoadState?.({scene: 'error', terrain: 'degraded', quality: assetQuality, message: 'WebGL context lost; retry the scene after graphics recover.'});
    };
    const onContextRestored = () => {
      if (!wasContextLost) return;
      setStatus('Graphics context restored; rebuilding the 3D scene…');
      window.setTimeout(() => onRetryRef.current?.(), 0);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);
    configurePresentationRenderer(renderer, mode);
    // After the chapter renderer defaults, so the post stack's tone mapping and exposure win.
    const postStack = createPostStack(renderer, scene, camera, resolvePostQuality(lowPower), mode === 'drillholes' ? {exposure: 1.25, bloomStrength: 0.7, bloomThreshold: 0.55} : mode === 'mine_planning' ? {haze: MINE_PLAN_HAZE} : {});
    host.dataset.postStack = postStack ? 'high' : 'basic';
    host.dataset.postExposure = String(renderer.toneMappingExposure);
    host.dataset.depthBuffer = 'adaptive-perspective';
    host.dataset.depthNear = camera.near.toFixed(1);
    renderer.shadowMap.enabled = mode === 'mine_planning';
    if(mode==='mine_planning'){renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true;}
    host.appendChild(renderer.domElement);

    // Keep thematic colors stable while presenters orbit. A room environment
    // map adds view-dependent reflections to standard materials, which makes
    // resource cells, pads and equipment appear to change color with the
    // camera. Fixed hemisphere/key/fill lights below retain form and shadows.
    scene.environment = null;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enableRotate = true;
    controls.enableZoom = true;
    controls.enablePan = true;
    controls.rotateSpeed = 0.86;
    controls.zoomSpeed = 1.3;
    controls.panSpeed = 0.85;
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0.04;
    controls.maxPolarAngle = Math.PI - 0.04;
    controls.target.copy(recoveryView ? new THREE.Vector3(...recoveryView.target) : DEFAULT_CAMERA_TARGET);
    controls.maxDistance = mode === 'subsurface' ? 34000 : 16000;
    controls.minDistance = 25;
    if(mode==='mine_planning'&&recoveryView?.sitePlanView){
      sitePlanView=true;
      controls.enableRotate=false;
      controls.minPolarAngle=0.04;
      controls.maxPolarAngle=Math.PI-0.04;
    }
    controls.update();
    controlsRef.current = controls;
    let userTookControl = Boolean(recoveryView);
    let interacting = false;
    let lastInteractionAt = -Infinity;
    const onControlStart = () => {
      interacting = true;
      lastInteractionAt = performance.now();
      userTookControl = true;
      cameraTween = null;
      rotationTween = null;
      verticalRotationTween = null;
      setStoryPlaying(false);
      setMotionPaused(true);
      window.dispatchEvent(new Event('tanga:manual-exploration'));
      renderer.domElement.classList.add('is-interacting');
    };
    const onControlEnd = () => {
      interacting = false;
      lastInteractionAt = performance.now();
      renderer.domElement.classList.remove('is-interacting');
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('end', onControlEnd);

    const clock = new THREE.Clock();
    type CameraTween = {
      start: number;
      duration: number;
      fromPosition: THREE.Vector3;
      toPosition: THREE.Vector3;
      fromTarget: THREE.Vector3;
      toTarget: THREE.Vector3;
      fromFov: number;
      toFov: number;
      flightPath?: THREE.QuadraticBezierCurve3;
    };
    type RotationTween = {
      start: number;
      duration: number;
      from: number;
      to: number;
    };
    let cameraTween: CameraTween | null = null;
    let rotationTween: RotationTween | null = null;
    let verticalRotationTween: RotationTween | null = null;
    let stageBaseRotation = rotationKeyRef.current * Math.PI / 2;
    let stageVerticalBaseRotation = 0;

    const leaveGeologyPlan = (quiet = false) => {
      if (!geologyPlan) return;
      geologyPlan = false; scene.fog = authoredFog; controls.enableRotate = true;
      setMappedSurfaceStage(false);
      controls.minPolarAngle = .04; controls.maxPolarAngle = Math.PI - .04;
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE; controls.touches.ONE = THREE.TOUCH.ROTATE;
      camera.updateProjectionMatrix();
      surfaceCameraView = 'default'; applyTerrainSurfaceView();
      host.dataset.geologyProjection = 'perspective';
      if (!quiet) window.dispatchEvent(new Event('tanga:geology-perspective'));
    };
    const scheduleCameraTween = (toPosition: THREE.Vector3, toTarget: THREE.Vector3, duration = 1.35, toFov = camera.fov, flyover = false) => {
      leaveGeologyPlan();
      userTookControl = true;
      if((mode==='subsurface'||mode==='resource')&&camera.aspect<1)toPosition=toTarget.clone().add(toPosition.clone().sub(toTarget).multiplyScalar(1.2/camera.aspect));
      if((mode==='subsurface'||mode==='resource'||(mode==='mine_planning'&&facilityFocused))&&camera.aspect<1){
        // Centre facility detail in the phone's free canvas above its inspector.
        const forward=toTarget.clone().sub(toPosition).normalize();
        const right=forward.clone().cross(camera.up).normalize();
        const screenUp=right.cross(forward).normalize();
        const shift=screenUp.multiplyScalar(-toPosition.distanceTo(toTarget)*Math.tan(THREE.MathUtils.degToRad(toFov/2))*.11);
        toPosition=toPosition.clone().add(shift);toTarget=toTarget.clone().add(shift);
      }
      const fromPosition = camera.position.clone();
      const travel = fromPosition.distanceTo(toPosition);
      const flightPath = flyover && travel > 80
        ? new THREE.QuadraticBezierCurve3(
          fromPosition,
          fromPosition.clone().lerp(toPosition, .5).setY(
            Math.max(fromPosition.y, toPosition.y) + Math.min(350, travel * .2)
          ),
          toPosition
        )
        : undefined;
      cameraTween = {
        start: clock.getElapsedTime(),
        duration,
        fromPosition,
        toPosition,
        fromTarget: controls.target.clone(),
        toTarget,
        fromFov: camera.fov,
        toFov,
        flightPath,
      };
    };

    const leaveMinePlanView = () => {
      if (mode !== 'mine_planning' || !sitePlanView) return;
      sitePlanView = false;
      updateMineOrientation('oblique');
      camera.up.set(0, 1, 0);
      controls.enableRotate = true;
      controls.minPolarAngle = 0;
      controls.maxPolarAngle = Math.PI - 0.04;
      controls.update();
    };

    let mappedReliefAnchor: THREE.Vector3 | null = null;
    // Frame both the crest and floor of a selected pit in the space between
    // the desktop rails. Keep that framing when the presenter opens Inspect.
    const fitPitDetail = (pit: SitePlan['pits'][number], centre: THREE.Vector3, position: THREE.Vector3, fov: number) => {
      const viewport = host.getBoundingClientRect();
      if (viewport.width < 1000) return;
      const deck = host.closest('.tanga-deck');
      const left = deck?.querySelector('.tanga-three__nav-cluster')?.getBoundingClientRect();
      const right = deck?.querySelector('.tanga-story-panel--concept')?.getBoundingClientRect();
      const margin = Math.max(
        left?.width ? left.right - viewport.left : 276,
        right?.width ? viewport.right - right.left : 364,
      ) + 16;
      const halfWidth = Math.max(viewport.width * 0.12, viewport.width / 2 - margin);
      const horizontalSlope = 2 * halfWidth / viewport.height * Math.tan(THREE.MathUtils.degToRad(fov / 2));
      const towardCamera = position.clone().sub(centre).normalize();
      const screenRight = camera.up.clone().cross(towardCamera).normalize();
      const relative = new THREE.Vector3();
      let distance = position.distanceTo(centre);
      for (const [x, z] of pit.ring) {
        for (const elevation of [pit.surface, pit.floor]) {
          stage.localToWorld(relative.set(x, elevation, z)).sub(centre);
          const width = Math.abs(relative.dot(screenRight));
          distance = Math.max(distance, relative.dot(towardCamera) + width / horizontalSlope);
        }
      }
      position.copy(centre).addScaledVector(towardCamera, distance);
    };

    const consumeCameraCommand = (command: ThreeCameraCommand) => {
      if (['geologyPlan','geologyTilt','geologyDepth'].includes(command.action) && mode === 'subsurface' && !geologyModelReady) return;
      if(mode==='mine_planning'&&!mineCampusReady&&['tailingsView','wasteView','campusView','plantDetail','siteServices','feedPoint','opsOverview','developmentOverview','sitePlan','siteOblique','northPit','southPit','revealPitBlocks'].includes(command.action))return;
      // Local inspection buttons use independent IDs; don't let them suppress
      // subsequent commands from the shared presentation toolbar.
      if(command===cameraCommandRef.current){
        if (command.id <= consumedCameraCommandIdRef.current) return;
        consumedCameraCommandIdRef.current = command.id;
      }

      if (reducedMotion.matches && (command.action === 'orbit360' || command.action === 'orbitVertical360')) {
        setStatus('360 degree spin skipped because reduced motion is enabled');
        return;
      }

      // Reset within geology must restore the currently authored composition.
      // The shared default camera is the interpreted-depth shot; applying it
      // from mapped relief silently hid the surface overlay while the story
      // still labelled the view as relief. Reuse the stage's own camera action.
      if(command.action==='resetView'&&mode==='subsurface'){
        const stage=host.dataset.geologyStage;
        const resetAction:ThreeCameraCommand['action']=detailOptions.current.sectionEnabled
          ?'revealSection'
          :stage==='plan'?'geologyPlan'
          :stage==='mapped-relief'?'geologyTilt'
          :'geologyDepth';
        consumeCameraCommand({id:Date.now()+1,action:resetAction});
        return;
      }
      if(command.action==='resetView'&&mode==='mine_planning'&&sitePlan?.pits.length){
        consumeCameraCommand({id:Date.now()+1,action:'siteOblique'});
        return;
      }

      if (command.action === 'geologyPlan' && mode === 'subsurface' && !cinematicRef.current) {
        geologyPlan = true; geologyOblique = false; geologyDepthBlend=0; scene.fog = null;
        setMappedSurfaceStage(true);
        // Reveal each source-map class in place over the terrain. This is a
        // short cartographic emphasis only: vertices and registration never
        // move, and the usual layer/selection controls remain authoritative.
        geologyMapRevealStartedAt=motionTime;
        cameraTween = null;
        userTookControl = true;
        controls.enableRotate = false; controls.minPolarAngle = 0; controls.maxPolarAngle = 0;
        controls.mouseButtons.LEFT = THREE.MOUSE.PAN; controls.touches.ONE = THREE.TOUCH.PAN;
        setSectionEnabled(false);
        explodedRef.current = false; setExploded(false); separation = 0;
        stageBaseRotation = 0; stageVerticalBaseRotation = 0;
        rotationTween = null; verticalRotationTween = null; stage.rotation.set(0, 0, 0);
        controls.target.copy(geologyPlanTarget);
        // This view is rendered with an orthographic projection below, so fit
        // the true mapped bounds with the standard half-span calculation. The
        // earlier perspective-derived divisor left the mapped footprint tiny
        // between the side HUDs. Keep the survey proportions intact with a
        // modest margin around the true mapped bounds.
        const desktop = host.clientWidth >= 1000;
        const framingMargin = desktop ? host.clientHeight / Math.max(240, host.clientHeight - 330) * 1.08 : 1.34;
        const halfHeight = Math.max(geologyPlanExtent.z / 2, geologyPlanExtent.x / (camera.aspect * 2)) * framingMargin;
        const distance = Math.min(controls.maxDistance, Math.max(1800, halfHeight / Math.tan(THREE.MathUtils.degToRad(42 / 2))));
        const target = geologyPlanTarget.clone();
        if (desktop) target.z -= halfHeight * .14;
        controls.target.copy(target);
        camera.position.copy(target).add(new THREE.Vector3(0, distance, .01));
        camera.fov = 42;
        controls.update();
        surfaceCameraView = 'top'; applyTerrainSurfaceView();
        host.dataset.geologyProjection = 'orthographic';
        host.dataset.geologyStage = 'plan';
        setStatus('Digitized rock polygons on terrain · north-up · approximate source-grid registration');
        return;
      }
      if ((command.action === 'geologyTilt' || (command.action === 'geologyPlan' && cinematicRef.current)) && mode === 'subsurface') {
        const rakingFromPlan = command.action === 'geologyPlan';
        const cinematicFrame = cinematicRef.current;
        // The orthographic plan and perspective overhead view have matching
        // spans. Tilt the mapped surface before showing a separate model.
        leaveGeologyPlan(true);
        geologyOblique = true; scene.fog = null;
        setMappedSurfaceStage(true);
        stageBaseRotation = 0; stageVerticalBaseRotation = 0; stage.rotation.set(0,0,0);
        setSectionEnabled(false);
        explodedRef.current=false;setExploded(false);separation=0;
        // Keep the complete map footprint in view as it tilts. The old relief
        // shot used the underground model's tighter bounds, cropping the map
        // and making the terrain read like a texture sheet.
        const reliefPitch = THREE.MathUtils.degToRad(camera.aspect < .85 ? 25 : cinematicFrame ? (rakingFromPlan ? 28 : 40) : 50);
        const reliefFov = THREE.MathUtils.degToRad(camera.fov);
        const mappedSpan = Math.max(geologyPlanExtent.z, geologyPlanExtent.x / Math.max(.5, camera.aspect));
        // Preserve the full map on desktop while keeping the terrain plate clear
        // of the persistent chapter title and bottom navigation. The panels
        // overlap less at wider screens, so retain the tighter existing frame
        // on narrow layouts until the separate device pass.
        const desktopReliefFrame = camera.aspect > 1.3;
        const reliefDistance = mappedSpan / (2 * Math.tan(reliefFov / 2)) * (desktopReliefFrame ? (cinematicFrame ? CINEMATIC_RELIEF_FRAME : 1.71) : 1.45);
        const reliefDirection = cameraShot.to.clone().sub(cameraShot.target);
        reliefDirection.y = 0;
        if (reliefDirection.lengthSq() < 1) reliefDirection.set(.7, 0, .85);
        reliefDirection.normalize();
        // Cinema aims at the terrain surface itself; the mapped bounds' centre can sit well below it.
        const reliefAnchor = cinematicFrame ? new THREE.Vector3(geologyPlanTarget.x, DEFAULT_CAMERA_TARGET.y, geologyPlanTarget.z) : (mappedReliefAnchor ?? geologyPlanTarget);
        const reliefPosition = reliefAnchor.clone()
          .addScaledVector(reliefDirection, reliefDistance * Math.cos(reliefPitch))
          .add(new THREE.Vector3(0, reliefDistance * Math.sin(reliefPitch), 0));
        const reliefTarget = reliefAnchor.clone();
        let safeAreaShift = 0;
        if (desktopReliefFrame && !mappedReliefAnchor) {
          const reliefForward = reliefTarget.clone().sub(reliefPosition).normalize();
          const reliefRight = reliefForward.clone().cross(camera.up).normalize();
          const reliefScreenUp = reliefRight.clone().cross(reliefForward).normalize();
          safeAreaShift = reliefDistance * (cinematicFrame ? CINEMATIC_RELIEF_SHIFT : .035);
          reliefPosition.addScaledVector(reliefScreenUp, -safeAreaShift);
          reliefTarget.addScaledVector(reliefScreenUp, -safeAreaShift);
        }
        host.dataset.geologyReliefCamera = JSON.stringify({aspect:Number(camera.aspect.toFixed(3)),pitchDeg:Number(THREE.MathUtils.radToDeg(reliefPitch).toFixed(1)),frameFactor:desktopReliefFrame?1.71:1.45,safeAreaShiftM:Number(safeAreaShift.toFixed(1)),target:reliefTarget.toArray().map(value=>Number(value.toFixed(1))),position:reliefPosition.toArray().map(value=>Number(value.toFixed(1)))});
        scheduleCameraTween(reliefPosition, reliefTarget, 2.8, cameraShot.fov);
        applyTerrainSurfaceView();
        host.dataset.geologyStage = 'mapped-relief';
        setStatus('Mapped rock polygons follow the unchanged terrain · drag to inspect relief');
        return;
      }
      if (command.action === 'geologyDepth' && mode === 'subsurface') {
        const retainFrame = geologyOblique;
        leaveGeologyPlan(true); geologyOblique = false;
        setMappedSurfaceStage(false);
        setAuthoredSurfaceOpacity(terrainOpacityForPresentation(mode,surfaceCameraView,geologyPlan||geologyOblique,pitBlocksFocusRef.current));
        if (retainFrame) cameraTween=null;
        setSectionEnabled(false);explodedRef.current=false;setExploded(false);separation=0;
        if (!retainFrame) scheduleCameraTween(cameraShot.to.clone(),cameraShot.target.clone(),2,cameraShot.fov);
        // Retain the oblique frame while the terrain roof and mapped colours
        // fade. The source model is never extruded, displaced or rescaled.
        host.dataset.geologyStage = 'interpreted-depth';
        setStatus('Same viewpoint · separate interpreted volumes · true vertical scale');
        return;
      }
      // Dolly and pan retain the measured plan. Authored 3D commands restore
      // perspective before the camera tilts; source geometry never changes.
      if (geologyPlan && command.action !== 'zoomIn' && command.action !== 'zoomOut') {
        leaveGeologyPlan();
      }
      if (!['zoomIn','zoomOut','orbit360','rotateDegrees'].includes(command.action)) {
        if (geologyOblique) {
          setMappedSurfaceStage(false);
          window.dispatchEvent(new Event('tanga:geology-perspective'));
        }
        geologyOblique = false;
      }
      const target = controls.target.clone();
      const direction = camera.position.clone().sub(target);
      if (direction.lengthSq() < 1) direction.copy(cameraShot.to).sub(cameraShot.target);
      const currentDistance = clamp(direction.length(), controls.minDistance, controls.maxDistance);
      const normalizedDirection = direction.normalize();

      if (command.action === 'sitePlan' && mode === 'mine_planning' && sitePlan?.pits.length) {
        facilityFocused=false;setStoryPlaying(false);calloutsForProjection=siteOverviewCallouts;
        sitePlanView=true;
        updateMineOrientation('plan');
        const bounds=new THREE.Box3();
        for(const pit of sitePlan.pits) for(const [x,z] of pit.ring) bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,pit.surface,z)));
        const includeLocal=(x:number,z:number,y=0)=>bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,y,z)));
        if(sitePlan.plant){const [x,z]=sitePlan.plant;for(const dx of [-300,300])for(const dz of [-300,300])includeLocal(x+dx,z+dz);}
        for(const facility of campusFacilities) for(const [x,z] of facility.footprint) includeLocal(x,z,facility.level);
        if(feedAnchor) bounds.expandByPoint(stage.localToWorld(feedAnchor.clone()));
        if(processPlant){stage.updateMatrixWorld(true);bounds.expandByObject(processPlant);}
        const centre=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
        const span=Math.max(size.x,size.z,700);
        centre.y+=60;
        stage.updateMatrixWorld(true);
        const north=new THREE.Vector3(0,0,-1).transformDirection(stage.matrixWorld);
        const planNormal=new THREE.Vector3(0,1,0).transformDirection(stage.matrixWorld);
        camera.up.copy(north);
        controls.enableRotate=false;controls.minPolarAngle=0;controls.maxPolarAngle=0;
        // The lower story cue covers the bottom edge of the 3D viewport. Bias
        // the plan target south so the lowland plant and service facilities sit
        // above that overlay without pushing the northern pit under the title.
        centre.addScaledVector(north,-span*.12);
        controls.target.copy(centre);
        // Leave a wider safe frame for the chapter title, side inspectors and
        // bottom story/pager overlays so the pits and lowland campus remain
        // visible together on compact desktop viewports.
        scheduleCameraTween(centre.clone().addScaledVector(planNormal,span*2.25),centre,1.65,40);
        setStatus('North-up mine overview · RF1 pit shells · source scale in metres');
        return;
      }

      const frameMineOverview = () => {
        if (!sitePlan?.pits.length) return false;
        stage.updateMatrixWorld(true);
        const bounds = new THREE.Box3();
        for (const pit of sitePlan.pits) {
          for (const [x,z] of pit.ring) bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,pit.surface,z)));
        }
        if (cinematicRef.current) {
          // Cinema: frame the two pits alone, low and oblique, so they fill about 55% of the width.
          const pitCentre = bounds.getCenter(new THREE.Vector3());
          const pitSize = bounds.getSize(new THREE.Vector3());
          const lowFov = 40;
          const lowTangent = Math.tan(THREE.MathUtils.degToRad(lowFov) / 2);
          const horizontalSpan = Math.hypot(pitSize.x, pitSize.z);
          const lowDistance = Math.max(120, horizontalSpan / (CINEMATIC_PIT_FILL * 2 * lowTangent * camera.aspect));
          const lowDirection = new THREE.Vector3(1, .34, .62).normalize();
          scheduleCameraTween(pitCentre.clone().addScaledVector(lowDirection, lowDistance), pitCentre, 1.5, lowFov);
          // Diagnostic: share of the frame the pit footprints span once the tween settles.
          const framedPits = sitePlan.pits;
          window.setTimeout(() => {
            const screenBox = new THREE.Box2();
            for (const pit of framedPits) for (const [x, z] of pit.ring) {
              const p = stage.localToWorld(new THREE.Vector3(x, pit.surface, z)).project(camera);
              screenBox.expandByPoint(new THREE.Vector2(p.x, p.y));
            }
            host.dataset.pitFrame = JSON.stringify({w: +((screenBox.max.x - screenBox.min.x) / 2).toFixed(2), h: +((screenBox.max.y - screenBox.min.y) / 2).toFixed(2)});
          }, 1800);
          return true;
        }
        if (processPlant) bounds.expandByObject(processPlant);
        if (feedAnchor) bounds.expandByPoint(stage.localToWorld(feedAnchor.clone()));
        const centre = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const verticalFov = THREE.MathUtils.degToRad(40);
        const fitTangent = Math.tan(verticalFov / 2) * Math.min(1, camera.aspect * .66);
        const distance = Math.max(900, size.length() * .66 / fitTangent);
        const direction = new THREE.Vector3(1, .86, .62).normalize();
        const position = centre.clone().addScaledVector(direction, distance);
        // Offset the whole composition left, away from the evidence panel.
        const right = new THREE.Vector3(direction.z, 0, -direction.x).normalize();
        const offset = right.multiplyScalar(distance * Math.tan(verticalFov / 2) * Math.min(camera.aspect,1.8) * .12);
        scheduleCameraTween(position.add(offset),centre.add(offset),1.5,40);
        return true;
      };

      if (command.action === 'siteOblique' && mode === 'mine_planning') {
        inspectedPit = null;
        sitePlanView=false;
        updateMineOrientation('oblique');
        camera.up.set(0,1,0);controls.enableRotate=true;controls.minPolarAngle=0;controls.maxPolarAngle=Math.PI-0.04;
        facilityFocused=false;calloutsForProjection=siteOverviewCallouts;
        setMiningBeat(3);
        if (!frameMineOverview()) scheduleCameraTween(cameraShot.to.clone(),cameraShot.target.clone(),1.5,cameraShot.fov);
        setStatus('Oblique site overview · terrain and proposed facilities');
        return;
      }

      if (command.action === 'resetView') {
        if (mode === 'resource') setResourceSectionEnabled(false);
        if (mode === 'drillholes') journeyCommand.current?.(null);
        if (mode === 'topography') setTerrainProfileSweeping(false);
        if(mode==='mine_planning')sitePlanView=false;
        if(mode==='mine_planning')updateMineOrientation('oblique');
        facilityFocused=false;
        if (mode === 'mine_planning') calloutsForProjection = siteOverviewCallouts;
        camera.up.set(0,1,0);controls.enableRotate=true;controls.minPolarAngle=0;controls.maxPolarAngle = Math.PI - 0.04;
        surfaceCameraView = 'default';
        applyTerrainSurfaceView();
        scheduleCameraTween(cameraShot.to.clone(), cameraShot.target.clone(), 1.45, cameraShot.fov);
        setStatus('Camera returned to the authored scene view');
        return;
      }

      if (command.action === 'terrainProfile' && mode === 'topography') {
        surfaceCameraView = 'default';
        applyTerrainSurfaceView();
        const profileTarget = new THREE.Vector3(360, -30, -300);
        const profilePosition = profileTarget.clone().add(new THREE.Vector3(4650, 2500, 4700));
        scheduleCameraTween(profilePosition, profileTarget, 2.2, 43);
        terrainSweepProgressRef.current = 0;
        setTerrainProfilePosition(0);
        setTerrainProfileSweeping(true);
        setStatus('Camera following the project terrain from a raking angle');
        return;
      }

      if (command.action === 'revealSection' || command.action === 'restoreSection') {
        const showSection = command.action === 'revealSection';
        if (mode === 'resource') setResourceSectionEnabled(showSection);
        else setSectionEnabled(showSection);
        const blockBox = resourceBlockBoxRef.current;
        if (showSection && mode === 'resource' && blockBox && !blockBox.isEmpty()) {
          // Face the cut: the section plane keeps z >= cutZ, so look from the removed side across the
          // full block width, slightly raised and off-axis so the cut face reads as a solid slice.
          const [minZ, maxZ] = resourceSectionBoundsRef.current ?? [blockBox.min.z, blockBox.max.z];
          const cutZ = maxZ - (maxZ - minZ) * detailOptions.current.resourceSectionPosition / 100;
          const size = blockBox.getSize(new THREE.Vector3());
          const faceWidth = Math.max(size.x, 200);
          const fovY = THREE.MathUtils.degToRad(SECTION_SHOT_FOV);
          const fovX = 2 * Math.atan(Math.tan(fovY / 2) * camera.aspect);
          const distance = (faceWidth / 2) / Math.tan(fovX / 2) * SECTION_SHOT_MARGIN;
          const localTarget = new THREE.Vector3((blockBox.min.x + blockBox.max.x) / 2, (blockBox.min.y + blockBox.max.y) / 2, cutZ);
          const localPosition = localTarget.clone().add(new THREE.Vector3(distance * .24, distance * .3, -distance * .92));
          stage.updateMatrixWorld(true);
          scheduleCameraTween(stage.localToWorld(localPosition), stage.localToWorld(localTarget), 1.45, SECTION_SHOT_FOV);
        } else if (showSection) {
          const sectionTarget = new THREE.Vector3(0, mode === 'resource' ? -160 : -80, -20);
          const sectionPosition = new THREE.Vector3(1380, mode === 'resource' ? 560 : 420, 420);
          scheduleCameraTween(sectionPosition, sectionTarget, 1.45, 44);
        }
        setStatus(showSection ? 'Section revealed at true model coordinates' : 'Section restored to the full interpretation');
        return;
      }

      if(command.action==='developmentOverview'){
        leaveMinePlanView();
        facilityFocused=false;
        setStoryPlaying(false);setMiningBeat(3);calloutsForProjection=siteOverviewCallouts;
        scheduleCameraTween(cameraShot.to.clone(),cameraShot.target.clone(),1.5,cameraShot.fov);
        setStatus('Development overview · pits, feed route and lowland campus');return;
      }
      if(command.action==='feedPoint'&&feedAnchor){
        leaveMinePlanView();
        facilityFocused=true;
        setStoryPlaying(false);setMiningBeat(3);
        const centre=stage.localToWorld(feedAnchor.clone());
        scheduleCameraTween(centre.clone().add(new THREE.Vector3(250,210,280)),centre,2.8,42,true);
        calloutsForProjection=siteOverviewCallouts.filter(item=>item.id==='development-feed').map(item=>({...item,occlusion:'xray' as const}));
        setStatus('Uphill feed station · conceptual route into processing');return;
      }
      if(command.action==='opsOverview'){
        leaveMinePlanView();
        facilityFocused=true;
        setStoryPlaying(false);setMiningBeat(3);
        // Frame the whole chain (pit → feed point → conveyor → plant, and pit → landform).
        const bounds=new THREE.Box3();
        const routes=opsReplay?.routeBounds();
        if(routes&&!routes.isEmpty())for(const corner of [routes.min,routes.max])bounds.expandByPoint(stage.localToWorld(corner.clone()));
        else if(feedAnchor)bounds.expandByPoint(stage.localToWorld(feedAnchor.clone()));
        opsFramePending=!routes||routes.isEmpty();
        if(bounds.isEmpty()){setStatus('Haul replay loading');return;}
        const centre=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
        const span=Math.max(size.x,size.z,420);
        // Look across the pits → plant axis so the long chain runs left-right on a wide screen.
        const axis=opsReplay?.chainAxis();
        let side=axis?new THREE.Vector3(-axis.y,0,axis.x):new THREE.Vector3(250,0,280).normalize();
        if(side.z<0)side=side.negate();
        const direction=new THREE.Vector3(side.x,1.05,side.z).normalize();
        const distance=span*1.55*Math.max(1,1.4/camera.aspect);
        // Nudge the target right so the chain sits left of the operations panel, and lift it clear of the title.
        const right=new THREE.Vector3().crossVectors(direction.clone().negate(),new THREE.Vector3(0,1,0)).normalize();
        const target=centre.clone().addScaledVector(right,span*.27);
        scheduleCameraTween(target.clone().addScaledVector(direction,distance),target,2.6,42,true);
        // The replay's own labels name each pit, road, the feed point and the plant, so no callouts compete with them.
        calloutsForProjection=[];
        setStatus('Mine transport chain · pits, trucks, feed point, conveyor and plant');return;
      }
      if(command.action==='tailingsView'||command.action==='wasteView'||command.action==='campusView'){
        const selected=campusFacilities.filter(f=>command.action==='wasteView'?f.id==='waste':command.action==='tailingsView'?f.id==='tailings':f.id!=='waste');
        if(!selected.length){setStatus('Facility withheld: no illustrative footprint passed the display checks');return;}
        leaveMinePlanView();
        facilityFocused=true;setStoryPlaying(false);setMiningBeat(3);
        const bounds=new THREE.Box3();for(const f of selected)for(const [x,z] of f.footprint)bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,f.level+8,z)));
        if(command.action==='campusView'&&processPlant)bounds.expandByObject(processPlant);
        const centre=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
        const span=Math.max(size.x,size.z,300);
        const offset=command.action==='campusView'?new THREE.Vector3(0,span*2.4,span*.12):new THREE.Vector3(span*.85,span*.8,span*.95);
        if(command.action==='tailingsView'||command.action==='wasteView')offset.multiplyScalar(1.35);
        offset.multiplyScalar(Math.max(1,.65/camera.aspect));
        scheduleCameraTween(centre.clone().add(offset),centre,2.8,42,true);
        calloutsForProjection=siteOverviewCallouts.filter(item=>item.id.startsWith('facility-')&&(command.action==='wasteView'?item.id==='facility-waste':command.action==='tailingsView'?item.id==='facility-tailings':item.id!=='facility-waste')||(command.action==='campusView'&&item.id==='development-plant')).map(item=>({...item,occlusion:'xray' as const}));
        setStatus(command.action==='tailingsView'?'Tailings and water concept detail':command.action==='wasteView'?'Waste-rock landform concept detail':'Lowland campus concept detail');
        return;
      }
      if(command.action==='siteServices'&&processPlant){
        leaveMinePlanView();
        facilityFocused=true;
        setStoryPlaying(false);setMiningBeat(3);
        const centre=processPlant.localToWorld(new THREE.Vector3(...(processPlant.userData.siteServices as [number,number,number])));
        scheduleCameraTween(centre.clone().add(new THREE.Vector3(160,130,190)),centre,2.5,42,true);
        calloutsForProjection=siteOverviewCallouts.filter(item=>item.id==='development-plant').map(item=>({...item,occlusion:'xray' as const}));
        setStatus('Site services · workshop, laboratory and water provision');return;
      }
      if(command.action==='plantDetail'&&processPlant){
        if(command.stage)setPlantProcess(command.stage);
        if(typeof command.roofOpen==='boolean')setPlantCutaway(command.roofOpen);
        const ensurePlantDetail=processPlant.userData.ensurePlantDetail as (()=>boolean)|undefined;
        const detailBuildStartedAt=performance.now();
        const plantDetailBuilt=ensurePlantDetail?.()??false;
        if(plantDetailBuilt){
          const knownRoofs=new Set(plantRoofMeshes);
          processPlant.traverse(object=>{
            if(object instanceof THREE.Mesh&&object.userData.plantRoof&&!knownRoofs.has(object)){
              object.userData.roofBaseY=object.position.y;
              object.userData.roofBaseZ=object.position.z;
              plantRoofMeshes.push(object);
            }
          });
          let manifest:Record<string,unknown>={};
          try{manifest=JSON.parse(host.dataset.plantDetail??'{}') as Record<string,unknown>;}catch{}
          host.dataset.plantDetail=JSON.stringify({...manifest,detailLoaded:true,detailBuildMs:Math.round(performance.now()-detailBuildStartedAt),detailSourceMeshes:processPlant.userData.detailMeshCount,detailDrawMeshes:processPlant.userData.batchedMeshCount});
        }
        leaveMinePlanView();
        facilityFocused=true;
        setStoryPlaying(false); setMiningBeat(3);
        const stages=processPlant.userData.processStages as Array<{id:string;label:string;detail:string;point:[number,number,number]}>;
        const selected=stages?.find(item=>item.id===command.stage);
        calloutsForProjection=(selected?[selected]:stages??[]).map(item=>({id:`plant-${item.id}`,label:({feed:'01 · Feed & crushing',milling:'02 · Milling',flotation:'03 · Flotation',thickening:'04 · Thickening',dewatering:'05 · Dewatering',product:'06 · Product handling'} as Record<string,string>)[item.id]??item.label,detail:item.detail,x:30,y:30,tone:'#dca06b',anchor:threeOwnerLocalAnchor(item.point,'process-plant'),kind:'story' as const,occlusion:'xray' as const}));
        for(const callout of calloutsForProjection)calloutObjects.set(callout.id,processPlant);
        const centre=processPlant.localToWorld(new THREE.Vector3(...(selected?.point??[0,20,0])));
        const position = centre.clone().add((selected
          ? new THREE.Vector3(84, 54, 108)
          : new THREE.Vector3(310, 200, 405)).multiplyScalar(Math.max(1, .85 / camera.aspect)));
        // Leave room for the right-hand evidence panel while keeping the
        // process area and camera aligned through the approach.
        if (camera.aspect >= 1.3) {
          const right = position.clone().sub(centre).cross(camera.up).negate().normalize();
          const shift = position.distanceTo(centre) * (selected ? .13 : .17);
          centre.addScaledVector(right, shift);
          position.addScaledVector(right, shift);
        }
        scheduleCameraTween(position, centre, selected ? 1.7 : 3.6, 42, true);
        setStatus(selected ? `${selected.label} · conceptual process area` : 'Processing plant flyover · conceptual facility');
        return;
      }
      if(command.action==='revealPitBlocks'&&mode==='mine_planning'){
        if(!sitePlan?.pits.length)return;
        leaveMinePlanView();
        facilityFocused=false;
        calloutsForProjection=[];
        setStoryPlaying(false);
        setMiningBeat(2);
        setMotionPaused(false);
        activePitBlockFocusRef.current = command.pitIndex === 0 || command.pitIndex === 1 ? command.pitIndex : null;
        // The terrain is already carved to the pit shell. Keep the entire
        // source-cell population inside that open excavation; a second plane
        // through the middle of the pit made the grade model read as a detached
        // slab. X-ray and the staged bench reveal remain separate controls.
        setTargetXray(false);
        revealCommand.current?.('none');
        pitBlockRetryRef.current?.();
        stage.updateMatrixWorld(true);
        if (inspectedPit !== null && inspectedPit === command.pitIndex) {
          setStatus('Resource cells revealed at the current inspection angle');
          return;
        }
        const orderedPits=[...sitePlan.pits].sort((a,b)=>a.centre[1]-b.centre[1]);
        const focusPit=activePitBlockFocusRef.current===null?null:orderedPits[activePitBlockFocusRef.current];
        const bounds=new THREE.Box3();
        for(const pit of focusPit?[focusPit]:orderedPits)for(const [x,z] of pit.ring){
          bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,pit.surface,z)));
          bounds.expandByPoint(stage.localToWorld(new THREE.Vector3(x,pit.floor,z)));
        }
        const centre=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
        const span=Math.max(size.x,size.z,focusPit?150:240);
        centre.y+=(size.y*.2);
        // Keep both source footprints in the overview from a high oblique
        // angle. The wide view leaves room for the story panel and shows the
        // continuous bench faces with the registered grade cells inside them.
        const offset=focusPit
          ? new THREE.Vector3(span*.88,span*.58,span*.22)
          : new THREE.Vector3(span*.55,span*1.2,span*.30);
        offset.multiplyScalar(Math.max(1,.72/camera.aspect));
        const position = centre.clone().add(offset);
        if (focusPit) fitPitDetail(focusPit, centre, position, 43);
        scheduleCameraTween(position,centre,1.8,43);
        setStatus('RF1 source ore cells shown within both continuous optimized pit surfaces');
        return;
      }
      if(command.action==='northPit'||command.action==='southPit'){
        leaveMinePlanView();
        facilityFocused=false;
        setStoryPlaying(false); setMiningBeat(2);
        calloutsForProjection = siteOverviewCallouts;
        const pits=[...(sitePlan?.pits??[])].sort((a,b)=>a.centre[1]-b.centre[1]);
        const pitIndex=command.action==='northPit'?0:1;
        const pit=pits[pitIndex];
        if(!pit){setStatus('Pit detail is not ready; return to the overview and retry');return;}
        // A named pit inspection is a complete action: reveal the cutaway and
        // isolate its resource cells as well as moving the camera. Requiring a
        // separate "both pits" action first made these detail controls appear
        // broken from the initial mine-planning view.
        inspectedPit = pitIndex;
        activePitBlockFocusRef.current=pitIndex;
        setTargetXray(false);
        revealCommand.current?.('none');
        pitBlockRetryRef.current?.();
        const bounds=new THREE.Box3();
        for(const [x,z] of pit.ring)bounds.expandByPoint(new THREE.Vector3(x,pit.surface-pit.depth*.45,z));
        const centre=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
        // Frame an individual excavation as a close, low-oblique cutaway. The
        // earlier distant camera made the source cells read as a grade patch
        // on the hillside; this angle exposes their cube faces against the
        // stepped benches while preserving the registered source elevations.
        const span=Math.max(size.x,size.z)*.84+110;
        // The pit centres are separated mostly along local Z. Approach each
        // named pit from its outside edge so the other shell does not fill the
        // foreground and hide the selected benches/ore cells in the detail
        // frame. The whole-site shot continues to show both pits together.
        const outsideZ=pitIndex===0?-1:1;
        const offset=new THREE.Vector3(span*.72,span*.58,outsideZ*span*.72).multiplyScalar(1.22);
        const position=centre.clone().add(offset);
        stage.localToWorld(centre);stage.localToWorld(position);
        fitPitDetail(pit, centre, position, 42);
        scheduleCameraTween(position,centre,2,42);
        setStatus(`${command.action==='northPit'?'North':'South'} pit · source ore blocks within the RF1 optimized shell`);
        return;
      }

      if (command.action === 'zoomIn' || command.action === 'zoomOut') {
        const nextDistance = command.action === 'zoomIn'
          ? clamp(currentDistance * 0.58, controls.minDistance, controls.maxDistance)
          : clamp(currentDistance * 1.45, controls.minDistance, controls.maxDistance);
        const nextTarget = target.clone();
        const nextPosition = nextTarget.clone().add(normalizedDirection.multiplyScalar(nextDistance));
        scheduleCameraTween(
          nextPosition,
          nextTarget,
          command.action === 'zoomIn' ? 1.05 : 1.18,
          clamp(camera.fov + (command.action === 'zoomIn' ? -3 : 4), 30, 54)
        );
        setStatus(command.action === 'zoomIn' ? 'Voice camera zoomed into the geology model' : 'Voice camera pulled back from the geology model');
        return;
      }

      if (command.action === 'bottomView') {
        controls.maxPolarAngle = Math.PI - 0.04;
        surfaceCameraView = 'bottom';
        applyTerrainSurfaceView();
        const bottomTarget = new THREE.Vector3(0, mode === 'resource' ? -260 : -250, -70);
        const bottomPosition = new THREE.Vector3(
          mode === 'drillholes' ? 420 : 880,
          mode === 'resource' ? -1080 : mode === 'drillholes' ? -1260 : -980,
          mode === 'drillholes' ? 1280 : 1540
        );
        scheduleCameraTween(bottomPosition, bottomTarget, 1.65, 47);
        setStatus('Voice camera moved below the surface');
        return;
      }

      if (command.action === 'tiltUp') {
        surfaceCameraView = 'top';
        applyTerrainSurfaceView();
        const topTarget = new THREE.Vector3(0, mode === 'resource' ? -80 : 0, -40);
        const topPosition = new THREE.Vector3(120, mode === 'resource' ? 2100 : 1700, 520);
        scheduleCameraTween(topPosition, topTarget, 1.45, 42);
        setStatus('Voice camera moved above the geology model');
        return;
      }

      if (command.action === 'projectAngle') {
        const verticalTarget = new THREE.Vector3(0, mode === 'resource' ? -160 : -80, -20);
        const verticalPosition = new THREE.Vector3(1380, mode === 'resource' ? 560 : 420, 420);
        scheduleCameraTween(verticalPosition, verticalTarget, 1.45, 44);
        setStatus('Voice camera rotated to a steep vertical angle');
        return;
      }

      if (command.action === 'orbitVertical360') {
        verticalRotationTween = {
          start: clock.getElapsedTime(),
          duration: 5.2,
          from: stageVerticalBaseRotation,
          to: stageVerticalBaseRotation + Math.PI * 2,
        };
        userTookControl = true;
        setStatus('Running vertical 360 degree geology spin');
        return;
      }

      const degrees = command.action === 'orbit360' ? 360 : command.degrees ?? 90;
      const radians = THREE.MathUtils.degToRad(degrees);
      rotationTween = {
        start: clock.getElapsedTime(),
        duration: command.action === 'orbit360' ? 5.2 : degrees === 180 ? 2.15 : 1.45,
        from: stageBaseRotation,
        to: stageBaseRotation + radians,
      };
      userTookControl = true;
      setStatus(command.action === 'orbit360' ? 'Running cinematic 360 degree geology spin' : `Rotating geology model ${degrees} degrees`);
    };

    const raycaster = new THREE.Raycaster();
    const calloutRaycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const pickables: THREE.Object3D[] = [];

    // Purpose-built light recipes keep terrain shape legible while keeping
    // geology and grade colours close to their source legend colours.
    const isTerrainView = mode === 'topography';
    const isModelView = mode === 'resource' || mode === 'subsurface';
    scene.add(new THREE.HemisphereLight(0xf3f7fa, isTerrainView ? 0x5b6253 : 0x303d47, isTerrainView ? 0.98 : isModelView ? 1.26 : 1.04));
    // Low raking key across the mapped ridges: the land stays dimensional
    // without suggesting a different sun position or changing elevation.
    const key = new THREE.DirectionalLight(isModelView ? 0xfffbf2 : PRESENTATION_SUN_COLOR, isTerrainView ? 1.7 : mode === 'mine_planning' ? 1.9 : 1.52);
    const [east, north, elevation] = PRESENTATION_SUN;
    key.position.set(east, elevation, -north).multiplyScalar(2400);
    key.castShadow = true;
    // Cool fill from opposite side — keeps shadowed slopes readable without
    // washing out the terrain. No shadow casting on the fill (perf + softness).
    const fill = new THREE.DirectionalLight(isModelView ? 0xd9e2e8 : isTerrainView ? 0xf4edda : 0xa8c5ff, isTerrainView ? 0.76 : mode === 'mine_planning' ? 0.72 : 0.7);
    fill.position.set(-1200, 900, -800);
    scene.add(fill);
    // Rim light behind + above — separates ridges from the dark background.
    const rimLight = new THREE.DirectionalLight(0xffffff, isTerrainView ? 0.3 : isModelView ? 0.6 : 0.5);
    rimLight.position.set(0, 1600, -2000);
    scene.add(rimLight);
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 200;
    key.shadow.camera.far = 8000;
    key.shadow.camera.left = -4200;
    key.shadow.camera.right = 4200;
    key.shadow.camera.top = 4200;
    key.shadow.camera.bottom = -4200;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 1.5;
    key.shadow.camera.updateProjectionMatrix();
    scene.add(key);
    if(mode==='mine_planning')scene.add(key.target);
    let lastMineShadowKey='';
    // Decorative colour accents. Both kept subtle so the overhead sun always
    // wins on the terrain *top*. Previously an amber PointLight sat BELOW the
    // surface (y=-220) at high intensity, lighting the underside brighter than
    // the top — which read as "brighter from the bottom, dull on top". The warm
    // underglow now only exists where there's a subsurface block model to reveal.
    const showsBlockModel =
      mode === 'subsurface' || mode === 'resource' || mode === 'mine_planning';
    if (showsBlockModel) {
      const teal = new THREE.PointLight(0x2dd4bf, 350, 5200);
      teal.position.set(-1200, 620, -900);
      scene.add(teal);
    }
    if (showsBlockModel) {
      // Gentle warm underglow to lift the voxel model off the dark backdrop —
      // dim enough that it never out-shines the key light on the surface above.
      const amber = new THREE.PointLight(0xfacc15, 300, 4200);
      amber.position.set(1400, -220, 1350);
      scene.add(amber);
    }

    const stage = new THREE.Group();
    const displayReveal=createSceneReveal(stage,revealBlocks,pitSurfaces);
    revealCommand.current=action=>{displayReveal.start(action);revealActionRef.current=action;setRevealAction(action);};
    const drillCoverage = new THREE.Group();
    if (mode === 'drillholes') stage.add(drillCoverage);
    const drillStage = mode === 'drillholes' ? drillCoverage : stage;
    const drillCutPlane = new THREE.Plane();
    const drillCutPlanes = [drillCutPlane];
    const setDrillCutaway = (enabled: boolean) => {
      drillCoverage.visible = !enabled;
      for (const mesh of [...terrainMeshes, ...terrainOccluders]) {
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          material.clippingPlanes = enabled ? drillCutPlanes : null;
        }
      }
      if (enabled) host.dataset.drillCutaway = 'open';
      else delete host.dataset.drillCutaway;
    };
    let journeyUpdate:((time:number)=>void)|null=null;
    groupRef.current = stage;
    stageRef.current = stage;
    scene.add(stage);

    // The ground reference grid that used to sit under the block model is gone.
    // Its job — "anchor the model in space so the subsurface reads as a real 3D
    // model rather than floating voxels" — is now done by the terrain itself:
    // there is a horizon, an opaque ground the pit is carved into, and a depth
    // bracket giving the vertical scale. A wireframe floor on top of all that
    // reads as CAD scaffolding and undercuts the realism it was compensating for.

    cameraCommandHandlerRef.current = consumeCameraCommand;
    const pendingCameraCommand = cameraCommandRef.current;
    if (pendingCameraCommand && !recoveryView) consumeCameraCommand(pendingCameraCommand);

    const terrainLayer = new THREE.Group();
    terrainLayer.name = 'terrain-surface-layer';
    tagDeckLayer(terrainLayer, 'terrain');
    stage.add(terrainLayer);

    const addProceduralTerrain = () => {
      const terrainGeometry = createTerrainPatchGeometry(mode);
      const edgeAlphaMap = createTerrainEdgeAlphaTexture();
      const terrain = new THREE.Mesh(
        terrainGeometry,
        new THREE.MeshLambertMaterial({
          // Warm mineral brown rather than the old near-white cream. The
          // reference decks keep the ground low-chroma so the orebody's
          // saturated grades are the only vivid thing on screen; a pale
          // surface competes with the data and washes the whole frame out.
          color: mode==='subsurface' ? 0x52616a : TERRAIN_GROUND_COLOR,
          transparent: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) < 1,
          opacity: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current),
          alphaTest: 0,
          side: THREE.DoubleSide,
          vertexColors: true,
          // Barely-there warm bounce. The old dark-green emissive at 0.18 was
          // lifting the whole surface toward white under the environment map.
          emissive: new THREE.Color('#241a12'),
          emissiveIntensity: 0.06,
          depthWrite: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) >= 1,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: 2,
        })
      );
      const terrainMaterial = terrain.material as THREE.MeshLambertMaterial;
      registerTerrainSurfaceMaterial(terrainMaterial);
      terrain.receiveShadow = true;
      terrain.renderOrder = 20;
      terrainLayer.add(terrain);
      const terrainOccluder = new THREE.Mesh(
        terrainGeometry.clone(),
        new THREE.MeshBasicMaterial({ color: 0x000000, depthWrite: true, depthTest: true, colorWrite: false, side: THREE.DoubleSide })
      );
      terrainOccluder.renderOrder = 21;
      terrainMeshes.push(terrain);
      terrainOccluders.push(terrainOccluder);
      terrainLayer.add(terrainOccluder);
      applyTerrainSurfaceView();
    };
    let terrainResources: TangaTerrainResources | null = null;
    const prepareMineTerrain = (original: THREE.BufferGeometry) => {
      const originalIndex = original.getIndex();
      if (!sitePlan || !originalIndex) return null;
      const sourceCutRings=mode==='mine_planning'?sourcePitSurfaces.flatMap(sourcePitSurfaceCutRings):[];
      const usesSourceMask=sourceCutRings.length>0;
      const cut = cutPitTerrain(original, usesSourceMask?sourceCutRings:sitePlan.pits.map(pit => pit.ring));
      if (!usesSourceMask&&!cut.rims.every(rim => rim.length >= 3)) {
        cut.geometry.dispose();
        return null;
      }
      setPitTerrainComparison(cut.geometry, originalIndex);
      host.dataset.pitCarvedTriangles = String(cut.changedTriangles);
      host.dataset.pitRimVertices = usesSourceMask?`source-mask/${sourceCutRings.length} runs`:cut.rims.map(rim => rim.length).join(',');
      return cut;
    };
    let surveyProfile: TerrainProfilePoint[] = [];
    let terrainProfileMarker: THREE.Mesh | null = null;

    const applyTexturedTerrain = async (quality: AssetQuality) => {
      try {
        reportLoadState('loading', 'loading', quality, `Loading ${quality} terrain`);
        // Elevation is the scene's spatial source of truth; aerial imagery is
        // a visual refinement. Do not make a slow 6 MB imagery transfer hold
        // the measured terrain mesh, pits, or plant behind a loading screen.
        // Resolve the raster first, draw a neutral terrain surface, and drape
        // the imagery onto that same mesh when it arrives.
        host.dataset.terrainTextureState = mode === 'topography' ? 'not-used' : 'loading';
        const texturePromise: Promise<THREE.Texture | null> = mode === 'topography'
          ? Promise.resolve(null)
          : loadTerrainTexture().then(texture => texture, () => {
            if (!cancelled) host.dataset.terrainTextureState = 'unavailable';
            return null;
          });
        const resources = await loadTangaTerrainResources();
        if (cancelled) return null;
        terrainResources = resources;
        if (mode === 'topography' && (!resources.surveyHeightData || !resources.surveyCoverageData)) {
          surveyProfile = [];
          setTerrainProfile([]);
        }
        if (mode === 'topography' && resources.surveyHeightData && resources.surveyCoverageData) {
          const {minX, maxX, minY, maxY} = resources.meta.bounds_utm;
          const width = resources.meta.width;
          let bestRow = -1;
          let bestStart = 0;
          let bestEnd = -1;
          for (let row = 0; row < resources.meta.height; row += 1) {
            let runStart = -1;
            for (let column = 0; column <= width; column += 1) {
              const valid = column < width && resources.surveyCoverageData[row * width + column] === 1;
              if (valid && runStart < 0) runStart = column;
              if (!valid && runStart >= 0) {
                const end = column - 1;
                if (end - runStart > bestEnd - bestStart) {
                  bestRow = row;
                  bestStart = runStart;
                  bestEnd = end;
                }
                runStart = -1;
              }
            }
          }
          if (bestRow >= 0 && bestEnd > bestStart) {
            surveyProfile = Array.from({length: 101}, (_unused, index) => {
              const column = Math.round(bestStart + (bestEnd - bestStart) * index / 100);
              const cell = bestRow * width + column;
              const easting = minX + (column + 0.5) / width * (maxX - minX);
              const northing = maxY - (bestRow + 0.5) / resources.meta.height * (maxY - minY);
              return {x: easting - PROJECT_UTM_CENTER.easting, north: northing - PROJECT_UTM_CENTER.northing, elevation: resources.surveyHeightData![cell]};
            });
            setTerrainProfile(surveyProfile.map((point) => point.elevation));
            setTerrainProfilePosition(50);
          } else {
            setTerrainProfile([]);
          }
        }
        const geometryStartedAt = performance.now();
        let terrainGeometry = createTexturedTerrainPatchGeometry(resources, mode, terrainDisplayRef.current);
        if (mode === 'mine_planning' && sitePlan && pitSurfaces.length) {
          const cut = prepareMineTerrain(terrainGeometry);
          if (!cut) {
            terrainGeometry.dispose();
            throw new Error('Replacement terrain does not cover both pit rims');
          }
          // The cut keeps original vertex indices (new rim vertices are appended), so the seam fill
          // carries over, minus any seam triangle near a pit so it can never cover a pit opening.
          const pitBoxes = (sourcePitSurfaces.length ? sourcePitSurfaces.flatMap(sourcePitSurfaceCutRings) : sitePlan.pits.map(pit => pit.ring))
            .map(ring => ({minX: Math.min(...ring.map(p => p[0])), maxX: Math.max(...ring.map(p => p[0])), minZ: Math.min(...ring.map(p => p[1])), maxZ: Math.max(...ring.map(p => p[1]))}));
          const sourcePosition = terrainGeometry.getAttribute('position');
          const sourceSeams = (terrainGeometry.userData.seamIndices as number[] | undefined) ?? [];
          const keptSeams: number[] = [];
          for (let i = 0; i < sourceSeams.length; i += 3) {
            const tri = sourceSeams.slice(i, i + 3);
            const cx = tri.reduce((sum, v) => sum + sourcePosition.getX(v), 0) / 3;
            const cz = tri.reduce((sum, v) => sum + sourcePosition.getZ(v), 0) / 3;
            if (!pitBoxes.some(box => cx >= box.minX - PIT_SEAM_CLEARANCE_M && cx <= box.maxX + PIT_SEAM_CLEARANCE_M && cz >= box.minZ - PIT_SEAM_CLEARANCE_M && cz <= box.maxZ + PIT_SEAM_CLEARANCE_M)) keptSeams.push(...tri);
          }
          terrainGeometry.dispose();
          terrainGeometry = cut.geometry;
          terrainGeometry.userData.seamIndices = keptSeams;
          for (const owner of [processPlant, developmentInfrastructure]) {
            const pad = owner?.userData.conceptPad as ConceptPad | undefined;
            if (pad) gradeConceptPad(terrainGeometry, pad);
          }
          const height = (x: number, z: number) => terrainSurfaceY(resources, x, -z);
          const orderedSources=[...sourcePitSurfaces].sort((a,b)=>(a.z0+(a.height-1)*a.dz/2)-(b.z0+(b.height-1)*b.dz/2));
          sitePlan.pits.forEach((pit, i) => {
            const replacement = buildMinePlanningPitSurface(pit,mode==='mine_planning'?orderedSources[i]:undefined,height,cut.rims[i]);
            pitSurfaces[i].geometry.dispose();
            pitSurfaces[i].geometry = replacement.geometry;
            pitSurfaces[i].name = replacement.name;
            pitSurfaces[i].userData = {...pitSurfaces[i].userData,...replacement.userData};
            replacement.material.dispose();
          });
          if(mode==='mine_planning'){
            host.dataset.minePitRenderedSurfaces=JSON.stringify(pitSurfaces.map(mesh=>({name:mesh.name,sourceRaster:mesh.userData.sourcePitRaster===true,support:mesh.userData.sourcePitSupport??null})));
          }
        }
        disposeObject(terrainLayer);
        terrainLayer.clear();
        terrainMeshes.length = 0;
        terrainOccluders.length = 0;
        terrainSurfaceMaterials.length = 0;
        host.dataset.terrainBuildMs = String(Math.round(performance.now() - geometryStartedAt));
        host.dataset.terrainTriangles = String((terrainGeometry.index?.count ?? 0) / 3);
        host.dataset.terrainGrid = `${resources.meta.context_grid?.width}×${resources.meta.context_grid?.height}`;
        host.dataset.surveyReady = String(Boolean(resources.surveyHeightData && resources.surveyCoverageData));
        const isSatelliteTerrain = mode !== 'topography';
        const satelliteTerrainMaterial = isSatelliteTerrain
          ? new THREE.MeshBasicMaterial({
            // This is the immediate, textured-terrain fallback. Its palette
            // remains subdued while preserving the relief until imagery lands.
            map: null,
            color: mode === 'subsurface' ? 0x52616a : 0x9a8267,
            colorWrite: true,
            toneMapped: false,
            transparent: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) < 1,
            opacity: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current),
            alphaTest: 0,
            side: THREE.DoubleSide,
            forceSinglePass: true,
            depthWrite: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) >= 1,
            depthTest: true,
            polygonOffset: true,
            polygonOffsetFactor: 2,
          })
          : null;
        if (satelliteTerrainMaterial) {
          // Lift dark satellite midtones in linear color space. This keeps the
          // basemap legible like a mapping surface without a canvas CSS filter
          // that also changes the grade palette and HUD compositing.
          satelliteTerrainMaterial.onBeforeCompile = shader => {
            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <color_fragment>',
              '#include <color_fragment>\ndiffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(0.94));'
            );
          };
          satelliteTerrainMaterial.customProgramCacheKey = () => 'tanga-satellite-terrain-midtones-v1';
        }
        const texturedTerrain = new THREE.Mesh(
          terrainGeometry,
          satelliteTerrainMaterial ?? new THREE.MeshLambertMaterial({
            map: null,
            color: 0xffffff,
            transparent: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) < 1,
            opacity: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current),
            emissive: new THREE.Color('#000000'),
            emissiveIntensity: 0,
            alphaTest: 0,
            side: THREE.DoubleSide,
            forceSinglePass: true,
            vertexColors: mode === 'topography',
            dithering: true,
            depthWrite: terrainOpacityForPresentation(mode, surfaceCameraView, geologyPlan || geologyOblique, pitBlocksFocusRef.current) >= 1,
            depthTest: true,
            polygonOffset: true,
            polygonOffsetFactor: 2,
          })
        );
        const texturedMaterial = texturedTerrain.material;
        if (mode === 'topography') texturedMaterial.userData.terrainHorizon = true;
        registerTerrainSurfaceMaterial(texturedMaterial);
        texturedTerrain.receiveShadow = true;
        texturedTerrain.renderOrder = 20;
        terrainLayer.add(texturedTerrain);
        let terrainSeam = createTerrainSeamMesh(terrainGeometry);
        if (terrainSeam) { tagDeckLayer(terrainSeam, 'terrain'); terrainLayer.add(terrainSeam); }
        if (satelliteTerrainMaterial) {
          void texturePromise.then(sourceTexture => {
            if (cancelled || !sourceTexture) return;
            const terrainTexture = sourceTexture.clone();
            terrainTexture.colorSpace = THREE.SRGBColorSpace;
            terrainTexture.wrapS = THREE.ClampToEdgeWrapping;
            terrainTexture.wrapT = THREE.ClampToEdgeWrapping;
            terrainTexture.generateMipmaps = true;
            terrainTexture.minFilter = THREE.LinearMipmapLinearFilter;
            terrainTexture.magFilter = THREE.LinearFilter;
            terrainTexture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy?.() ?? 8, 16);
            terrainTexture.needsUpdate = true;
            satelliteTerrainMaterial.map = terrainTexture;
            satelliteTerrainMaterial.color.set(0xffffff);
            satelliteTerrainMaterial.needsUpdate = true;
            host.dataset.terrainTextureState = 'ready';
            host.dataset.terrainTextureReadyAt = String(Math.round(performance.now()));
          });
        }
        if (mode === 'topography') {
          const updateDisplay = async (display: TerrainDisplay) => {
            if (display === 'slope' && !resources.surveySlopeData) {
              const response = await fetchAsset('/survey_slope_hires.bin?v=registered-grid-v2', {cache: 'force-cache'});
              const buffer = await response.arrayBuffer();
              if (buffer.byteLength !== resources.meta.width * resources.meta.height * 4) throw new Error('Slope grid dimensions do not match the terrain');
              resources.surveySlopeData = new Float32Array(buffer);
            }
            if (cancelled || display !== terrainDisplayRef.current) return;
            const next = createTexturedTerrainPatchGeometry(resources, mode, display);
            const previous = texturedTerrain.geometry;
            texturedTerrain.geometry = next;
            previous.dispose();
            if (terrainSeam) {
              terrainLayer.remove(terrainSeam);
              terrainSeam.geometry.dispose();
              (terrainSeam.material as THREE.Material).dispose();
            }
            terrainSeam = createTerrainSeamMesh(next);
            if (terrainSeam) { tagDeckLayer(terrainSeam, 'terrain'); terrainLayer.add(terrainSeam); }
            host.dataset.terrainDisplay = display;
          };
          updateTerrainDisplayRef.current = display => void updateDisplay(display).catch(error => {
            if (!cancelled) setStatus(error instanceof Error ? error.message : 'Terrain display unavailable');
          });
          host.dataset.terrainDisplay = 'elevation';
          if (terrainDisplayRef.current === 'slope') updateTerrainDisplayRef.current('slope');
        }
        if (mode === 'topography') {
          const coverageGeometry = createSurveyCoverageOutline(resources);
          if (coverageGeometry) {
            const coverageEdge = new THREE.LineSegments(
              coverageGeometry,
              new THREE.LineBasicMaterial({color: '#c7551b', transparent: true, opacity: 0.82, depthTest: false, toneMapped: false})
            );
            coverageEdge.name = 'survey-coverage-outline';
            coverageEdge.renderOrder = 41;
            tagDeckLayer(coverageEdge, 'terrain');
            terrainLayer.add(coverageEdge);
          }
        }
        if (mode === 'topography' && surveyProfile.length > 1) {
          const profileLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(surveyProfile.map(point =>
              new THREE.Vector3(point.x, point.elevation - LOCAL_VERTICAL_DATUM + 12, -point.north)
            )),
            new THREE.LineBasicMaterial({color: '#a7e0d3', depthTest: false, depthWrite: false})
          );
          profileLine.renderOrder = 41;
          terrainLayer.add(profileLine);
          for (const point of [surveyProfile[0], surveyProfile[surveyProfile.length - 1]]) {
            const endpoint = new THREE.Mesh(
              new THREE.SphereGeometry(12, 12, 8),
              new THREE.MeshBasicMaterial({color: '#a7e0d3', depthTest: false, depthWrite: false})
            );
            endpoint.position.set(point.x, point.elevation - LOCAL_VERTICAL_DATUM + 12, -point.north);
            endpoint.renderOrder = 41;
            terrainLayer.add(endpoint);
          }
          terrainProfileMarker = new THREE.Mesh(
            new THREE.SphereGeometry(22, 16, 12),
            new THREE.MeshBasicMaterial({color: '#c7551b', depthTest: false, toneMapped: false})
          );
          terrainProfileMarker.renderOrder = 42;
          terrainLayer.add(terrainProfileMarker);
        }
        terrainMeshes.push(texturedTerrain);
        if (host.dataset.drillCutaway === 'open') setDrillCutaway(true);
        applyTerrainSurfaceView();
        stabilizeSceneMaterialAppearance(scene);
        reportLoadState('loading', 'ready', quality, `${quality} terrain ready`);
        return resources;
      } catch (error) {
        // Do not put accurate drill traces over a fabricated or mismatched
        // surface. The caller displays a recoverable load error instead.
        throw error;
      }
    };

    if (mode === 'resource') {
      addResourceGhost(stage, mode);
    }

    const revealItems: SceneRevealItem[] = [];
    let metallurgyRevealQueued = false;
    const registerReveal = (
      object: THREE.Object3D,
      delay: number,
      duration = 1.1,
      scaleFrom = 0.94,
      yOffset = 0
    ) => {
      // Fade registered objects in place. Scaling or lifting drill/model
      // geometry breaks its agreement with the survey during the reveal.
      scaleFrom = 1;
      yOffset = 0;
      const materialStates = materialsForObject(object).map((material) => {
        const opacity = typeof material.opacity === 'number' ? material.opacity : 1;
        material.userData.deckBaseOpacity ??= opacity;
        material.transparent = true;
        material.opacity = 0;
        material.needsUpdate = true;
        return {material, opacity};
      });

      if (!materialStates.length) return;

      const baseScale = object.scale.clone();
      const basePosition = object.position.clone();
      object.scale.copy(baseScale).multiplyScalar(scaleFrom);
      object.position.y = basePosition.y + yOffset;
      revealItems.push({
        object,
        materialStates,
        baseScale,
        basePosition,
        scaleFrom,
        yOffset,
        startTime: motionTime,
        delay,
        duration,
      });
    };

    const build = async () => {
      // Download independent geology inputs while terrain initialises. Capture
      // failures immediately so an early rejection cannot become unhandled.
      const earlyGeology=mode==='subsurface'?fetchAsset('/geologicalModel.glb',{cache:'force-cache'}).catch(()=>null):null;
      // Keep the opening measured-terrain chapter free of drillhole geometry
      // and avoid loading assay data before the drilling chapter introduces it.
      const earlyDrills=mode==='topography'?Promise.resolve({data:[] as DrillSegment[],error:null}):loadDrillholes().then(data=>({data,error:null}),error=>({data:null,error}));
      setStatus('Drawing preview terrain surface');
      const resources = await applyTexturedTerrain(assetQuality);
      if (cancelled) return;

      // Keep the licence ring available to mine-planning calculations below,
      // but omit its graphic from the geology evidence scene. The mapped rock
      // polygons and interpreted geology should be the only outlined subjects
      // there; the extra gold perimeter competes with their contacts. Likewise,
      // omit contextual road vectors from geology so their pale linework is not
      // mistaken for geological contacts or a licence boundary.
      const [licenceRing, surfaceRoads] = await Promise.all([
        loadLicenceBoundary(),
        mode === 'subsurface' ? Promise.resolve([] as SurfaceRoad[]) : loadSurfaceRoads(),
        // Fleet and plant equipment swap in when their Blender models load.
        mode === 'subsurface' ? Promise.resolve() : loadBlenderModels(),
      ]);
      if (cancelled) return;

      if (surfaceRoads.length > 0) {
        const roadGroup = new THREE.Group();
        roadGroup.name = 'surface-roads';

        for (const road of surfaceRoads) {
          // Tertiary roads are the through-routes and carry the eye; tracks and
          // service ways sit back so they add texture without competing with
          // the licence outline or the data.
          const isThrough = road.highway === 'tertiary';
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(drapeLine(road.coordinates, terrainResources, ROAD_DRAPE_LIFT_M)),
            new THREE.LineBasicMaterial({
              color: isThrough ? 0xf5ead7 : 0xb9ab95,
              transparent: true,
              opacity: isThrough ? 0.5 : 0.28,
              depthWrite: false,
              fog: true,
            })
          );
          line.renderOrder = 22;
          roadGroup.add(line);
        }

        tagDeckLayer(roadGroup, 'context');
        stage.add(roadGroup);
        registerReveal(roadGroup, 0.3, 1.2, 0.98);
      }

      if (mode === 'topography') {
        // Choose surveyed cells from the actual elevation surface. A ridge
        // label cannot be attached to an invented, fixed-height coordinate.
        const surveyed = resources?.surveyHeightData;
        const coverage = resources?.surveyCoverageData;
        if (resources && surveyed && coverage) {
          let high = -1, middle = -1;
          for (let i = 0; i < surveyed.length; i++) if (coverage[i]) {
            if (high < 0 || surveyed[i] > surveyed[high]) high = i;
            if (middle < 0 || Math.abs(surveyed[i] - 700) < Math.abs(surveyed[middle] - 700)) middle = i;
          }
          for (const [id, index] of [['terrain-ridges', high], ['terrain-drainage', middle]] as const) {
            if (index < 0) continue;
            const {bounds_utm: bounds, width, height} = resources.meta;
            const x = bounds.minX + ((index % width) + .5) / width * (bounds.maxX - bounds.minX) - PROJECT_UTM_CENTER.easting;
            const north = bounds.maxY - (Math.floor(index / width) + .5) / height * (bounds.maxY - bounds.minY) - PROJECT_UTM_CENTER.northing;
            calloutAnchorOverrides.set(id, threeOwnerLocalAnchor([x, terrainSurfaceY(resources, x, north), -north]));
          }
        }
        stabilizeSceneMaterialAppearance(scene);
        setStatus('Measured survey terrain ready');
        reportLoadState('ready', 'ready', resources?.quality ?? assetQuality, 'Measured survey terrain ready');
        return;
      }
      setStatus(mode === 'resource' ? `Loading ${resourceFocusLabel(resourceFocus).toLowerCase()} resource blocks` : mode === 'mine_planning' ? 'Loading pit shell and resource blocks' : mode === 'metallurgy' ? 'Loading drillhole intervals for metallurgy reveal' : 'Loading drillhole traces');
      reportLoadState('loading', resources ? 'ready' : 'degraded', resources?.quality ?? assetQuality, 'Loading drillholes and resource data');
      // Mine Planning can show its terrain, pit shells and site context without
      // waiting for the large source block GeoJSON. Start that transfer in
      // parallel, but let the authored site scene become interactive first.
      if (mode === 'mine_planning') {
        setPitBlocksStatus('loading');
      }
      const [drillholes, blocks] = await Promise.all([
        earlyDrills.then(result => {
          if (result.error) throw result.error;
          return result.data!;
        }),
        // Resource needs its full population for the chapter. Mine Planning
        // loads it alongside site construction but does not await it here.
        mode === 'resource' ? loadBlocks() : Promise.resolve([]),
      ]);
      if (cancelled) return;

      if (mode === 'mine_planning' || mode === 'metallurgy' || mode === 'subsurface') {
        const boundary: Point2[] = (licenceRing?.[0] ?? []).map(([lon, lat]) => {const p = localPoint(lon, lat, 700); return [p.x, p.z];});
        const referenceResponse=await fetchAsset('/generated/orewaste-reference.json?v=rf1-continuous-benches-20261031',{cache:'force-cache'});
        if(!referenceResponse.ok)throw new Error('Ore/waste scenario reference unavailable');
        const reference=await referenceResponse.json() as {blocks:number[][];provenance:{sourceTimestamp:string;sourceFile?:string};pitSurfaces?:{design?:SourcePitBenchDesign;components:Array<{x0:number;y0:number;dx:number;dy:number;width:number;height:number;support:number;topography:number[][];pitElevation:number[][];benchIndex:number[][];mask:number[][]}>}};
        if(cancelled)return;
        const sourceComponents=reference.pitSurfaces?.components??[];
        sourcePitSurfaces=sourceComponents.map((source,index)=>{
          const x0=source.x0+source.dx/2-PROJECT_UTM_CENTER.easting;
          const z0=PROJECT_UTM_CENTER.northing-(source.y0+source.dy/2);
          return {
            id:index===0?'north':'south',x0,z0,dx:source.dx,dz:-source.dy,width:source.width,height:source.height,support:source.support,
            // The RF1 pit and topography grids share a datum, but that datum is
            // offset from the displayed DTM/DEM by up to 150 m. Preserve the
            // source pit depth and register it below rendered ground; raw RLs
            // placed parts of the bench surface above the displayed terrain.
            pitElevation:source.pitElevation.map((column,i)=>column.map((rl,j)=>{
              const x=x0+i*source.dx,z=z0-j*source.dy,sourceGround=source.topography[i]?.[j];
              return terrainSurfaceY(terrainResources,x,-z)+(rl-sourceGround)*VERTICAL_EXAGGERATION;
            })),
            topography:source.topography.map(column=>column.map(rl=>(rl-LOCAL_VERTICAL_DATUM)*VERTICAL_EXAGGERATION)),
            benchDesign:reference.pitSurfaces?.design,benchIndex:source.benchIndex,mask:source.mask,
          };
        });
        if(sourcePitSurfaces.length!==2)throw new Error('Two RF1 optimized pit surfaces are required for Mine Planning');
        if(mode==='mine_planning')minePlanSourceBlocks=reference.blocks.map(([lon,lat,elevation,dx,dy,dz,carbon])=>{
          const p=localPoint(lon,lat,elevation);
          const sourcePit=sourcePitSurfaces.find(surface=>sourcePitElevationAt(surface,p.x,p.z)!==null);
          const sourceGround=sourcePit?sourcePitTopographyAt(sourcePit,p.x,p.z):null;
          if(sourceGround!==null){
            // Register the block's source RL by its depth below the RF1 source
            // topography. The block model uses the same shifted vertical datum
            // as the pit shell, so raw RLs made ore cells float above the DTM.
            p.y=terrainSurfaceY(terrainResources,p.x,-p.z)+(p.y-sourceGround)*VERTICAL_EXAGGERATION;
          }
          return {x:p.x,y:p.y,z:p.z,dx,dy,dz,carbon,classification:'RF1 optimized-shell ore'};
        });
        const pitRegistrationSamples:number[]=[];let pitSourceFloorAboveTerrain=0;
        for(const pit of sourcePitSurfaces)for(let i=0;i<pit.width;i++)for(let j=0;j<pit.height;j++)if(pit.mask[i]?.[j]){
          const x=pit.x0+i*pit.dx,z=pit.z0+j*pit.dz,displayed=terrainSurfaceY(terrainResources,x,-z);
          const sourceTop=pit.topography[i]?.[j],pitFloor=pit.pitElevation[i]?.[j];
          if(Number.isFinite(sourceTop))pitRegistrationSamples.push(sourceTop!-displayed);
          if(Number.isFinite(pitFloor)&&pitFloor!>displayed)pitSourceFloorAboveTerrain++;
        }
        host.dataset.pitSourceFloorAboveTerrain=String(pitSourceFloorAboveTerrain);
        if(pitRegistrationSamples.length){
          const sorted=[...pitRegistrationSamples].sort((a,b)=>a-b);
          host.dataset.pitTerrainRegistrationM=JSON.stringify({count:sorted.length,min:Number(sorted[0].toFixed(1)),median:Number(sorted[Math.floor(sorted.length*.5)].toFixed(1)),p95:Number(sorted[Math.floor(sorted.length*.95)].toFixed(1)),max:Number(sorted.at(-1)!.toFixed(1))});
        }
        sitePlan = planSiteFromPitSurfaces(sourcePitSurfaces,(x,z)=>terrainSurfaceY(terrainResources,x,-z),boundary);
        if(mode==='mine_planning'){
          sitePlan.plant=[DEVELOPMENT_SITE.dischargeUtm[0]-PROJECT_UTM_CENTER.easting,PROJECT_UTM_CENTER.northing-DEVELOPMENT_SITE.dischargeUtm[1]];
          sitePlan.audit=sitePlan.audit.filter(item=>!item.startsWith('Plant footprint')&&!item.startsWith('No admissible plant'));
          sitePlan.audit.push('Lowland candidate 2 from PaulSam Figure 3.3; approximate map-grid registration, outside the provisional mine boundary', '250 × 250 m land allowance from Table 5.3; internal facility layout illustrative');
        }
        sitePlan.audit.push(`RF 1 optimized pit surfaces · ${reference.provenance.sourceFile??'source block model'} · ${reference.provenance.sourceTimestamp}`);
        host.dataset.siteAudit = JSON.stringify(sitePlan.audit);
        host.dataset.sitePlan = JSON.stringify(sitePlan);
      }
      const shownDrillholes = drillSegmentsForMode(drillholes, mode);
      host.dataset.drillSegmentsRendered = String(shownDrillholes.length);
      host.dataset.drillEvidenceVisible = String(shownDrillholes.length > 0);
      const resourceDrillOrder=mode==='resource'
        ? [...shownDrillholes].sort((a,b)=>a.holeId.localeCompare(b.holeId)||a.depthFrom-b.depthFrom||a.depthTo-b.depthTo)
        : shownDrillholes;
      const resourceDrillRanks=new Map<DrillSegment,number>();
      if(mode==='resource'){
        resourceDrillRevealSegmentCountRef.current=resourceDrillOrder.length;
        resourceDrillOrder.forEach((segment,index)=>resourceDrillRanks.set(segment,index));
      }
      if (mode === 'subsurface') {
        const response = await earlyGeology;
        // The public asset request may be shared with a later chapter visit.
        // Leave that download alone, but don't buffer or parse its GLB after
        // this scene has been superseded.
        if (cancelled) return;
        if (!response?.ok) throw new Error('Interpreted geology model unavailable');
        const geologyBuffer = await response.arrayBuffer();
        if (cancelled) return;
        const gltf = await new GLTFLoader().parseAsync(geologyBuffer, '');
        if (cancelled) {disposeObject(gltf.scene); return;}
        let unitCount = 0;
        const modelBounds = new THREE.Box3();
        // Reuse the exact CRS converter instead of rebuilding it for every vertex.
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse(object => {
          if (!(object instanceof THREE.Mesh)) return;
          const geometry = object.geometry.clone();
          // Source POSITION axes are easting/elevation/negative northing.
          // Do not apply the export's presentation-only 90 degree node rotation.
          const positions = geometry.getAttribute('position');
          for (let i = 0; i < positions.count; i++) {
            // Blender export axes: UTM easting, elevation, negative northing.
            positions.setXYZ(i,positions.getX(i)-PROJECT_UTM_CENTER.easting,(positions.getY(i)-LOCAL_VERTICAL_DATUM)*VERTICAL_EXAGGERATION,positions.getZ(i)+PROJECT_UTM_CENTER.northing);
          }
          geometry.computeVertexNormals(); geometry.computeBoundingSphere(); geometry.computeBoundingBox();
          const isHost = object.name.includes('GRSC');
          const unit=modelRockUnit(object.name);
          // These colors carry the legend meaning. Keep them independent of
          // orbit angle; the surrounding terrain and geometry still provide
          // depth cues without shifting the mapped category hue.
          const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
            color:unit.color,
            transparent:true, opacity:1, depthWrite:true, side:THREE.DoubleSide,
            forceSinglePass:true, toneMapped:false,
          }));
          mesh.name = object.name;
          mesh.userData.tooltipItems=[{title:unit.label,rows:[unit.basis,'Interpreted contact geometry, not observed everywhere.'],tone:unit.color}];
          pickables.push(mesh);
          geologyMeshes.push(mesh);
          modelBounds.expandByObject(mesh);
          tagDeckLayer(mesh, 'blocks'); stage.add(mesh); unitCount++;
          if (isHost) {
            const vertex = geometry.index?.getX(Math.floor(geometry.index.count / 2)) ?? Math.floor(positions.count / 2);
            const cutawayAnchor = new THREE.Vector3().fromBufferAttribute(positions, vertex);
            calloutObjects.set('cutaway', mesh);
            calloutsForProjection = calloutsForProjection.map(callout => callout.id === 'cutaway'
              ? {...callout, anchor: threeOwnerLocalAnchor(cutawayAnchor, 'interpreted-unit')}
              : callout);
          }
        });
        host.dataset.geologyUnits = String(unitCount);
        host.dataset.geologyBounds = JSON.stringify({min:modelBounds.min.toArray(), max:modelBounds.max.toArray()});
        const centre = modelBounds.getCenter(new THREE.Vector3());
        const extent = modelBounds.getSize(new THREE.Vector3());
        geologyPlanExtent.copy(extent);
        geologyPlanTarget.copy(centre);
        try {
          const response=await fetch('/generated/geology-surface-polygons.json');
          if(response.ok){
            const data=await response.json() as GeologySurfaceData;
            if(cancelled)return;
            const geologyHeight=(x:number,z:number)=>terrainSurfaceY(terrainResources,x,-z);
            let rasterLayers:GeologyRasterLayer[]=[];
            const layerResponse=await fetch('/generated/geology-lithology/layers.json',{cache:'force-cache'});
            if(layerResponse.ok){
              const collection=await layerResponse.json() as {layers?:GeologyRasterLayer[];crs?:string};
              if(collection.crs==='EPSG:32737'&&Array.isArray(collection.layers))rasterLayers=collection.layers;
            }
            const rasterMeshes:THREE.Mesh[]=[];
            const rasterBounds=new THREE.Box3();
            const rasterUnits=new Set<string>();
            const textureLoader=new THREE.TextureLoader();
            const terrainGeometry=terrainMeshes[0]?.geometry;
            if(terrainGeometry){
              const loaded=await Promise.all(rasterLayers.map(async layer=>{
                try{return {layer,texture:await textureLoader.loadAsync(layer.url)};}
                catch{return null;}
              }));
              if(cancelled){loaded.forEach(item=>item?.texture.dispose());return;}
              for(const item of loaded){
                if(!item)continue;
                const surface=buildGeologyRasterSurface(item.layer,item.texture,terrainGeometry,PROJECT_UTM_CENTER);
                if(surface.bounds.isEmpty()){item.texture.dispose();surface.mesh.geometry.dispose();surface.mesh.material.dispose();continue;}
                rasterBounds.union(surface.bounds);
                rasterMeshes.push(surface.mesh);
                rasterUnits.add(item.layer.unit);
              }
            }
            const retainedFeatures=data.features.filter(feature=>feature.properties.unit==='Soil cover'||!rasterUnits.has(feature.properties.unit));
            const mapped=buildGeologySurface({...data,features:retainedFeatures},PROJECT_UTM_CENTER,geologyHeight,{width:TERRAIN_PATCH_WIDTH,depth:TERRAIN_PATCH_DEPTH,surveyed:(x,z)=>Boolean(sampleTerrainAtLocal(terrainResources!,x,-z).surveyed)});
            mapped.bounds.union(rasterBounds);
            rasterMeshes.forEach(mesh=>mapped.group.add(mesh));
            const referenceGrid=buildGeologyReferenceGrid(mapped.bounds,PROJECT_UTM_CENTER,geologyHeight);
            if(referenceGrid)mapped.group.add(referenceGrid);
            geologySurface=mapped.group;tagDeckLayer(geologySurface,'context');stage.add(geologySurface);
            // The camera command can finish while the polygon asset is still
            // loading. Start the reveal when the registered surface actually
            // enters the scene so every class is visible in sequence.
            if(mode==='subsurface')geologyMapRevealStartedAt=motionTime;
            geologySurface.children.forEach(mesh=>{
              // Texture masks have transparent pixels across the terrain-wide
              // UV mesh; keep them out of ray-picking so empty areas do not
              // report a false lithology or intercept clicks on the deposit.
              if(!mesh.userData.geologyRasterLayer)pickables.push(mesh);
            });
            if(!mapped.bounds.isEmpty()) {mapped.bounds.getCenter(geologyPlanTarget);mapped.bounds.getSize(geologyPlanExtent);}
            host.dataset.geologySurfaceUnits=String(rasterUnits.size+retainedFeatures.length);
            host.dataset.geologySurfaceBasis=rasterUnits.size
              ? `${rasterUnits.size} georeferenced lithology rasters (EPSG:32737) plus soil-cover map; approximate source registration`
              : 'Digitized project map; approximate printed-grid registration';
            host.dataset.geologyReferenceGrid=referenceGrid?'EPSG:32737 · 1 km spacing · approximate registration':'unavailable';
          }
        } catch {host.dataset.geologySurfaceBasis='Map overlay unavailable; existing model retained';}
        if (!Number.isFinite(extent.length()) || Math.abs(centre.x) > 10000 || Math.abs(centre.z) > 10000) {
          throw new Error('Geological registration failed: model bounds outside local project coordinates');
        }
        const span = Math.max(extent.x, extent.z);
        cameraShot.target.copy(centre);
        cameraShot.to.copy(centre).add(new THREE.Vector3(span*.7, span*.32, span*.85));
        cameraShot.from.copy(centre).add(new THREE.Vector3(-span*.65, span*.45, span*.8));
        cameraShot.mid.copy(cameraShot.from).lerp(cameraShot.to, .5);
        cameraShot.targetMid.copy(centre);
        cameraShot.drift.set(8, 3, 8);
        const crossHeight=(x:number,z:number)=>terrainSurfaceY(terrainResources,x,-z);
        const crossBoundary:Point2[]=(licenceRing?.[0]??[]).map(([lon,lat])=>{const p=localPoint(lon,lat,700);return [p.x,p.z];});
        setCrossSource({units:geologyMeshes.map(mesh=>({name:mesh.name,color:`#${mesh.material.color.getHexString()}`,geometry:mesh.geometry})),drills:drillholes.map(d=>({...d,from:drillPointFromCoords(d.from).toArray() as [number,number,number],to:drillPointFromCoords(d.to).toArray() as [number,number,number]})),blocks,pits:sitePlan?.pits??[],boundary:crossBoundary,height:crossHeight});
        const locator=new THREE.Group();locator.name='Active cross-section locator';geologySectionLocator=locator;stage.add(locator);
        crossViewRef.current=(definition,flat,moveCamera=true)=>{
          if(cancelled)return;
          explodedRef.current=false;setExploded(false);separation=0;geologyMeshes.forEach(mesh=>mesh.position.y=0);
          setSectionEnabled(false);
          for(const child of [...locator.children]){locator.remove(child);disposeObject(child);}
          if(!definition)return;
          const length=definition.max-definition.min,steps=Math.ceil(length/10);
          const points=Array.from({length:steps+1},(_,i)=>{const [x,z]=sectionWorld(definition,definition.min+length*i/steps);return new THREE.Vector3(x,crossHeight(x,z)+4,z);});
          const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0x65e8df,depthTest:false}));line.renderOrder=70;locator.add(line);
          const a=points[0],b=points[points.length-1],bottom=centre.y-350;
          const curtain=new THREE.BufferGeometry().setFromPoints([a,b,new THREE.Vector3(b.x,bottom,b.z),a,new THREE.Vector3(b.x,bottom,b.z),new THREE.Vector3(a.x,bottom,a.z)]);
          const planeMesh=new THREE.Mesh(curtain,new THREE.MeshBasicMaterial({color:0x65e8df,transparent:true,opacity:.12,side:THREE.DoubleSide,depthWrite:false}));locator.add(planeMesh);
          const endpointGeometry=new THREE.SphereGeometry(9,12,8),endpointMaterial=new THREE.MeshBasicMaterial({color:0xf5e2b9,depthTest:false});
          for(const point of [points[0],points[points.length-1]]){const marker=new THREE.Mesh(endpointGeometry,endpointMaterial);marker.position.copy(point);marker.renderOrder=71;locator.add(marker);}
          calloutsForProjection=definition.ends.map((end,i)=>({id:`section-end-${i}`,label:end,detail:'Section endpoint',x:28,y:30,tone:'#65e8df',anchor:threeOwnerLocalAnchor(i?points[points.length-1]:points[0]),side:i?'left' as const:'right' as const,kind:'story' as const}));
          const [x,z]=sectionWorld(definition,(definition.min+definition.max)/2);
          stage.updateMatrixWorld(true);
          const target=stage.localToWorld(new THREE.Vector3(x,flat?centre.y:crossHeight(x,z),z));
          const normal=new THREE.Vector3(-definition.along[1],flat?0:.8,definition.along[0]).normalize().transformDirection(stage.matrixWorld);
          if(moveCamera)scheduleCameraTween(target.clone().addScaledVector(normal,Math.max(1100,length*1.7)),target,1.2,42);
          host.dataset.crossLocator=definition.id;
          host.dataset.crossEndpoints=JSON.stringify([sectionWorld(definition,definition.min),sectionWorld(definition,definition.max)]);
        };
        disposeObject(gltf.scene);
      }
      const shownHoleCount = drillholeCount(shownDrillholes);
      host.dataset.loadedDrillholes = String(shownHoleCount);
      const drillSurfaceOffsets = drillSurfaceOffsetByHole(shownDrillholes, terrainResources, mode === 'drillholes' ? DRILLHOLE_DEPTH_SCALE : 1);
      host.dataset.drillDepthScale = String(mode === 'drillholes' ? DRILLHOLE_DEPTH_SCALE : 1);
      if(mode==='drillholes'){
        const ids=[...new Set(shownDrillholes.map(d=>d.holeId))].sort();setJourneyHoles(ids);setJourneyHole(ids.find(id=>id==='TGDD1009')??ids[0]??'');setJourneyReadout('Choose a hole, then play its recorded intervals.');
        const marker=new THREE.Mesh(new THREE.SphereGeometry(7,16,10),new THREE.MeshBasicMaterial({color:0xffe7a0,depthTest:false}));marker.renderOrder=100;marker.visible=false;stage.add(marker);
        const intervalsByHole = new Map<string, DrillSegment[]>();
        for (const interval of drillholes) {
          const intervals = intervalsByHole.get(interval.holeId);
          if (intervals) intervals.push(interval);
          else intervalsByHole.set(interval.holeId, [interval]);
        }
        const trace = new THREE.InstancedMesh(
          new THREE.CylinderGeometry(1, 1, 1, 8),
          new THREE.MeshBasicMaterial({depthTest:false, depthWrite:false, toneMapped:false}),
          Math.max(1, ...Array.from(intervalsByHole.values(), intervals => intervals.length))
        );
        const traceMatrix = new THREE.Matrix4();
        trace.count = 0;
        trace.frustumCulled = false;
        trace.renderOrder = 99;
        trace.visible = false;
        stage.add(trace);
        const collarMarker = new THREE.Mesh(
          new THREE.RingGeometry(4, 6, 24),
          new THREE.MeshBasicMaterial({color: 0x9ff5de, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide})
        );
        collarMarker.rotation.x = -Math.PI / 2;
        collarMarker.renderOrder = 101;
        collarMarker.visible = false;
        stage.add(collarMarker);
        journeyCommand.current=(id, stopDepth)=>{
          journeyUpdate=null;marker.visible=false;trace.visible=false;collarMarker.visible=false;
          setDrillCutaway(false);
          if(!id){setJourneyReadout('Drillhole journey stopped. Source data unchanged.');return;}
          const intervals = intervalsByHole.get(id)?.slice().sort((a,b) => a.depthFrom-b.depthFrom);
          if (!intervals?.length) return;
          setJourneyHole(id);
          const points = intervals.flatMap(interval => [
            registeredDrillPoint(interval,'from',terrainResources,drillSurfaceOffsets),
            registeredDrillPoint(interval,'to',terrainResources,drillSurfaceOffsets),
          ]);
          trace.count = intervals.length;
          intervals.forEach((interval, index) => {
            makeDrillTubeMatrix(points[index * 2], points[index * 2 + 1], traceMatrix, 1.6);
            trace.setMatrixAt(index, traceMatrix);
            trace.setColorAt(index, new THREE.Color(assayIntervalBin(interval.carbon)?.color ?? '#96a9ae'));
          });
          trace.instanceMatrix.needsUpdate = true;
          if (trace.instanceColor) trace.instanceColor.needsUpdate = true;
          trace.visible = true;
          const bounds=new THREE.Box3().setFromPoints(points),centre=bounds.getCenter(new THREE.Vector3());stage.updateMatrixWorld(true);const target=stage.localToWorld(centre);const distance=Math.max(215,bounds.getSize(new THREE.Vector3()).length()*2.5);
          const collarPoint = collarSurfacePoint(intervals[0], terrainResources, 3);
          const collar = stage.localToWorld(collarPoint.clone());
          collarMarker.position.copy(collarPoint);
          collarMarker.visible = true;
          const cutView = new THREE.Vector3(.52, 0, 1).normalize();
          const cutNormal = cutView.clone().negate();
          // Keep the surveyed trace and remove only the terrain on the near side.
          const nearEdge = Math.max(...points.map(point => stage.localToWorld(point.clone()).dot(cutView)));
          const targetInterval = stopDepth === undefined ? undefined : intervals.find(segment =>
            stopDepth >= segment.depthFrom && stopDepth <= segment.depthTo
          );
          const sectionTarget = targetInterval && stopDepth !== undefined
            ? stage.localToWorld(registeredDrillPoint(targetInterval, 'from', terrainResources, drillSurfaceOffsets)
              .lerp(registeredDrillPoint(targetInterval, 'to', terrainResources, drillSurfaceOffsets),
                (stopDepth - targetInterval.depthFrom) / Math.max(.001, targetInterval.depthTo - targetInterval.depthFrom)))
            : target.clone().lerp(collar, .18);
          const inspectionDistance = targetInterval ? 110 : distance;
          if (!reducedMotion.matches) {
            scheduleCameraTween(collar.clone().add(new THREE.Vector3(120,90,180)),collar,1.2,42);
          }
          const from=intervals[0].depthFrom,to=stopDepth ?? Math.max(...intervals.map(d=>d.depthTo)),started=motionTime;
          const featured = intervals.reduce((best, interval) => interval.carbon > best.carbon ? interval : best);
          let tick=-1,openedTrace=false;
          journeyUpdate=time=>{
            const progress=reducedMotion.matches?1:Math.min(1,(time-started)/12),depth=reducedMotion.matches ? (stopDepth ?? (featured.depthFrom + featured.depthTo) / 2) : from+(to-from)*progress;
            if(progress>=.2&&!openedTrace){
              openedTrace=true;
              drillCutPlane.set(cutNormal, nearEdge + 8);
              setDrillCutaway(true);
              const eye = sectionTarget.clone().addScaledVector(cutView, inspectionDistance);
              eye.y += inspectionDistance * .13;
              scheduleCameraTween(eye, sectionTarget, 1.35, 42);
            }
            const sample=intervals.find(d=>depth>=d.depthFrom&&depth<=d.depthTo);marker.visible=Boolean(sample);
            if(sample){const fraction=(depth-sample.depthFrom)/Math.max(.001,sample.depthTo-sample.depthFrom);marker.position.copy(registeredDrillPoint(sample,'from',terrainResources,drillSurfaceOffsets)).lerp(registeredDrillPoint(sample,'to',terrainResources,drillSurfaceOffsets),fraction);}
            const next=Math.floor((time-started)*5);if(next!==tick){tick=next;setJourneyReadout(`${id} · ${depth.toFixed(1)} m${progress===1?' · complete':''} · ${sample?`${sample.lithology||'Lithology not supplied'} · ${Number.isFinite(sample.carbon)?sample.carbon.toFixed(2)+'% TGC':'Assay unavailable'}`:'No recorded interval here'}`);}
            if(progress>=1)journeyUpdate=null;
          };
        };
      }

      // Composite intercepts from the FULL assay table, never from
      // `shownDrillholes` — that set is subsampled for draw performance, and
      // compositing a sampled hole would report a grade over a length that
      // was never continuously assayed.
      const assayFacts = assayFactsFromSegments(drillholes);
      setAssayFacts(assayFacts);
      onAssayFactsRef.current?.(assayFacts);

      // Rebuild the narration now that real numbers are available, and anchor
      // one intercept label per hole to the middle of its own ore run.
      const visibleHoles = new Set(shownDrillholes.map((segment) => segment.holeId));
      const anchorableFacts: AssayFacts | null = assayFacts
        ? {...assayFacts, ranked: assayFacts.ranked.filter((i) => visibleHoles.has(i.holeId))}
        : null;

      const segmentsByHole = new Map<string, DrillSegment[]>();
      shownDrillholes.forEach((segment) => {
        segmentsByHole.set(segment.holeId, [...(segmentsByHole.get(segment.holeId) ?? []), segment]);
      });

      // Build the full label set once; the density tier is applied per frame
      // in `projectCallouts`, so switching tiers never rebuilds the scene.
      // The best hole is skipped here because the story callout already
      // quotes it — two identical labels would just cost space.
      const storyCallouts = threeCallouts(mode, resourceFocus, assayFacts);
      const anchoredInterceptLabels = interceptCallouts(
        mode === 'drillholes' || mode === 'resource' ? anchorableFacts : null,
        INTERCEPT_LABEL_BUDGET.all,
        assayFacts?.best?.holeId ?? null
      )
        .filter(({callout, intercept}) => {
          // Anchor the label at the middle of the hole's own ore run, so the
          // leader line lands on the geometry the numbers describe.
          const midDepth = (intercept.fromM + intercept.toM) / 2;
          const holeSegments = segmentsByHole.get(intercept.holeId) ?? [];
          const host = holeSegments.find(
            (segment) => segment.depthFrom <= midDepth && segment.depthTo >= midDepth
          );
          if (!host) return false;

          const start = registeredDrillPoint(host, 'from', terrainResources, drillSurfaceOffsets);
          const end = registeredDrillPoint(host, 'to', terrainResources, drillSurfaceOffsets);
          const fraction = clamp((midDepth - host.depthFrom) / Math.max(.001, host.depthTo - host.depthFrom), 0, 1);
          calloutAnchorOverrides.set(callout.id, threeOwnerLocalAnchor(start.clone().lerp(end, fraction)));
          return true;
        })
        .map(({callout}) => callout);

      calloutsForProjection = [...storyCallouts, ...anchoredInterceptLabels];
      if (shownDrillholes.length) {
        const bestIntercept = assayFacts?.best;
        const midDepth = bestIntercept ? (bestIntercept.fromM + bestIntercept.toM) / 2 : null;
        const matchingBest = bestIntercept && midDepth !== null ? drillholes.find(segment => segment.holeId === bestIntercept.holeId && segment.depthFrom <= midDepth && segment.depthTo >= midDepth) : null;
        const highCarbonSegment = matchingBest ?? shownDrillholes.reduce((best, segment) => (
          segment.carbon > best.carbon ? segment : best
        ), shownDrillholes[0]);
        const highStart = registeredDrillPoint(highCarbonSegment, 'from', terrainResources, drillSurfaceOffsets);
        const highEnd = registeredDrillPoint(highCarbonSegment, 'to', terrainResources, drillSurfaceOffsets);
        const fraction = matchingBest && midDepth !== null ? clamp((midDepth - matchingBest.depthFrom) / Math.max(.001, matchingBest.depthTo - matchingBest.depthFrom), 0, 1) : .5;
        const assayAnchor = highStart.clone().lerp(highEnd, fraction);
        if (mode === 'drillholes' && !lowPower) {
          const halo = createSignalGlow(1, 0x79efe2, 54);
          // Halo marks the registered intercept, rather than introducing a collar post.
          halo.positions.setXYZ(0, assayAnchor.x, assayAnchor.y, assayAnchor.z);
          halo.positions.needsUpdate = true;
          tagDeckLayer(halo.points, 'drilling');
          drillStage.add(halo.points);
        }
        if (!bestIntercept || matchingBest) calloutAnchorOverrides.set('assays', threeOwnerLocalAnchor(assayAnchor));
        calloutAnchorOverrides.set('volume', threeOwnerLocalAnchor(assayAnchor.clone()));
      }
      const tubeGeometry = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
      const traceMaterial = new THREE.MeshBasicMaterial({
        color: 0x050505,
        transparent: true,
        opacity: mode === 'resource' ? 0.36 : 0.92,
        depthWrite: false,
        // Keep the measured paths in the terrain's depth order. The opaque
        // surface remains a Google-Earth-like map, with a small translucency
        // so the subsurface drilling pattern still reads beneath it.
        depthTest: true,
      });
      const traceMesh = new THREE.InstancedMesh(
        tubeGeometry,
        traceMaterial,
        shownDrillholes.length
      );
      const tubeMatrix = new THREE.Matrix4();
      resourceDrillOrder.forEach((segment, index) => {
        const start = registeredDrillPoint(segment, 'from', terrainResources, drillSurfaceOffsets);
        const end = registeredDrillPoint(segment, 'to', terrainResources, drillSurfaceOffsets);
        makeDrillTubeMatrix(start, end, tubeMatrix, mode === 'resource' ? 1.85 : mode === 'drillholes' ? 6 : 2.15);
        traceMesh.setMatrixAt(index, tubeMatrix);
      });
      if(mode==='resource')traceMesh.count=0;
      traceMesh.instanceMatrix.needsUpdate = true;
      traceMesh.renderOrder = 2;
      traceMesh.userData.tooltipItems = shownDrillholes.map((segment) => drillTooltip(segment, 'Drill trace', '#f8fafc'));
      tagDeckLayer(traceMesh, 'drilling');
      drillStage.add(traceMesh);
      if(mode==='resource')resourceDrillRevealMeshesRef.current.push({mesh:traceMesh,revealRanks:resourceDrillOrder.map((_,index)=>index)});
      registerReveal(traceMesh, mode === 'metallurgy' ? 0.32 : 0.18, 1.05, 0.98);
      pickables.push(traceMesh);

      const lithologySource = shownDrillholes
        .filter((segment, index) => mode !== 'resource' && mode !== 'drillholes' && (segment.lithology === 'GRSC' || segment.carbon >= 2.5 || index % 4 === 0))
        .slice(0, mode === 'drillholes' ? 2300 : mode === 'metallurgy' ? 1200 : 1550);
      const lithologyGroups = new Map<string, DrillSegment[]>();
      lithologySource.forEach((segment) => {
        const key = LITHOLOGY_PRIORITY.includes(segment.lithology) ? segment.lithology : 'UNKNOWN';
        const group = lithologyGroups.get(key);
        if (group) group.push(segment);
        else lithologyGroups.set(key, [segment]);
      });
      Array.from(lithologyGroups.entries()).forEach(([lithology, segments]) => {
        const baseColor = new THREE.Color(lithology==='UNKNOWN'?'#9da9ae':modelRockUnit(lithology).color);
        // Lithology colors are categorical evidence. Lighting-dependent
        // shading made the same legend hue vary as users orbited the scene.
        const material = new THREE.MeshBasicMaterial({
          color: baseColor,
          transparent: true,
          opacity: lithology === 'GRSC' ? 0.3 : 0.2,
          depthWrite: false,
        });
        const mesh = new THREE.InstancedMesh(tubeGeometry, material, segments.length);
        mesh.name = `lithology-${lithology}`;
        mesh.renderOrder = 4;
        segments.forEach((segment, index) => {
          const start = registeredDrillPoint(segment, 'from', terrainResources, drillSurfaceOffsets);
          const end = registeredDrillPoint(segment, 'to', terrainResources, drillSurfaceOffsets);
          makeDrillTubeMatrix(start, end, tubeMatrix, lithology === 'GRSC' ? 5.6 : 4.6);
          mesh.setMatrixAt(index, tubeMatrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.userData.tooltipItems = segments.map((segment) => drillTooltip(segment, lithologyLabel(segment.lithology), baseColor.getStyle()));
        tagDeckLayer(mesh, 'drilling');
        drillStage.add(mesh);
        registerReveal(mesh, mode === 'metallurgy' ? 0.78 : 0.48, 1.15, 0.96);
        pickables.push(mesh);
      });

      const assayCandidates = shownDrillholes.filter((segment) => segment.carbon >= 1);
      const assayLimit = mode === 'drillholes' ? 2400 : mode === 'metallurgy' ? 1500 : mode === 'resource' ? 1480 : 1320;
      const assaySource = assayCandidates.length <= assayLimit
        ? assayCandidates
        : sampleSegmentsAcrossHoles(assayCandidates, assayLimit);
      ASSAY_INTERVAL_BINS.forEach((bin) => {
        const segments = assaySource.filter((segment) => assayIntervalBin(segment.carbon)?.key === bin.key)
          .sort((a,b)=>(resourceDrillRanks.get(a)??0)-(resourceDrillRanks.get(b)??0));
        if (!segments.length) return;
        const color = new THREE.Color(bin.color);
        const mesh = new THREE.InstancedMesh(
          tubeGeometry,
          // Grade is encoded by color, so keep assay colors stable as the
          // viewer orbits around the drill traces.
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: mode === 'resource' ? 0.62 : 0.9,
            depthWrite: false,
          }),
          segments.length
        );
        mesh.name = `assay-${bin.key}`;
        mesh.renderOrder = 6;
        segments.forEach((segment, index) => {
          const start = registeredDrillPoint(segment, 'from', terrainResources, drillSurfaceOffsets);
          const end = registeredDrillPoint(segment, 'to', terrainResources, drillSurfaceOffsets);
          const radius = (bin.key === 'very-high' ? 8.8 : bin.key === 'high' ? 7.4 : bin.key === 'medium' ? 6.1 : 4.8) * (mode === 'drillholes' ? 2.2 : 1);
          makeDrillTubeMatrix(start, end, tubeMatrix, radius);
          mesh.setMatrixAt(index, tubeMatrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if(mode==='resource'){
          mesh.count=0;
          resourceDrillRevealMeshesRef.current.push({mesh,revealRanks:segments.map(segment=>resourceDrillRanks.get(segment)??0)});
        }
        mesh.userData.tooltipItems = segments.map((segment) => drillTooltip(segment, bin.label, bin.color, [bin.detail]));
        tagDeckLayer(mesh, 'drilling');
        drillStage.add(mesh);
        registerReveal(mesh, mode === 'metallurgy' ? 1.05 : 0.74, 1.22, 0.94);
        pickables.push(mesh);
      });

      const collarByHole = new Map<string, DrillSegment>();
      shownDrillholes.forEach((segment) => {
        const current = collarByHole.get(segment.holeId);
        if (!current || segment.depthFrom < current.depthFrom) collarByHole.set(segment.holeId, segment);
      });
      const collarSegments = Array.from(collarByHole.values())
        .sort((a,b)=>a.holeId.localeCompare(b.holeId)||a.depthFrom-b.depthFrom)
        .slice(0, mode === 'resource' ? 120 : 220);
      const residuals = collarSegments.filter(segment => segment.depthFrom === 0).map(segment => {
        const point = drillPointFromCoords(segment.from);
        return point.y - terrainSurfaceY(terrainResources, point.x, -point.z);
      });
      host.dataset.drillSurfaceResidual = JSON.stringify({count: residuals.length, min: Math.min(...residuals), max: Math.max(...residuals)});
      const collarAnchorSegment = collarSegments[Math.floor(collarSegments.length * 0.46)] ?? collarSegments[0];
      if (collarAnchorSegment) {
        calloutAnchorOverrides.set('collars', threeOwnerLocalAnchor(collarSurfacePoint(collarAnchorSegment, terrainResources, 18)));
      }
      const subsurfaceView = mode === 'subsurface';
      // On the drilling slide collars use vermilion markers. In the 3D geology
      // view, use a low-profile indigo surface marker. Keep it distinct from
      // the pale-grey Graphitic Schist without obscuring the interpreted model.
      const collarRadius = subsurfaceView ? 48 : mode === 'drillholes' ? 6.2 : mode === 'resource' ? 3.4 : 4.6;
      const collarHeight = subsurfaceView ? 18 : 0;
      const collarLift = subsurfaceView ? collarHeight / 2 : mode === 'resource' ? 10 : DRILL_COLLAR_SURFACE_LIFT;
      const collarGeometry = subsurfaceView
        ? new THREE.CylinderGeometry(collarRadius, collarRadius, collarHeight, 20)
        : new THREE.SphereGeometry(collarRadius, 16, 12);
      const collarMaterial = new THREE.MeshBasicMaterial({
        color: subsurfaceView ? 0x180b65 : mode === 'drillholes' ? 0xff542e : 0xe8e2d6,
        toneMapped: false,
        transparent: mode === 'resource',
        opacity: mode === 'resource' ? 0.5 : 1,
      });
      const collars = new THREE.InstancedMesh(collarGeometry, collarMaterial, collarSegments.length);
      collars.castShadow = !subsurfaceView;
      collars.receiveShadow = true;
      const collarMatrix = new THREE.Matrix4();
      collarSegments.forEach((segment, index) => {
        const point = collarSurfacePoint(segment, terrainResources, subsurfaceView ? 1 : collarLift);
        if (subsurfaceView) point.y += collarLift;
        collarMatrix.makeTranslation(point.x, point.y, point.z);
        collars.setMatrixAt(index, collarMatrix);
      });
      collars.instanceMatrix.needsUpdate = true;
      if(mode==='resource'){
        collars.count=0;
        resourceDrillRevealMeshesRef.current.push({mesh:collars,revealRanks:collarSegments.map(segment=>resourceDrillRanks.get(segment)??0)});
      }
      collars.renderOrder = 8;
      collars.userData.isDrillCollar = true;
      collars.userData.tooltipItems = collarSegments.map((segment) => ({
        title: segment.holeId,
        tone: subsurfaceView ? '#180b65' : mode === 'drillholes' ? '#ff704f' : '#eaffff',
        rows: [
          'Surface drill collar',
          `First logged interval ${formatDepth(segment)}`,
          `Lithology ${lithologyLabel(segment.lithology)}`,
        ],
      }));
      tagDeckLayer(collars, 'drilling');
      drillStage.add(collars);
      registerReveal(collars, 0.08, 0.9, 0.72, 18);
      pickables.push(collars);

      if (!subsurfaceView) {
        const drillingSlide = mode === 'drillholes';
        const collarRingGeometry = new THREE.TorusGeometry(
          drillingSlide ? 14 : mode === 'resource' ? 8.5 : 12.5,
          drillingSlide ? 1.55 : mode === 'resource' ? 1.1 : 1.35,
          8,
          28
        );
        const collarRingMaterial = new THREE.MeshBasicMaterial({
          color: drillingSlide ? 0x172127 : 0xffffff,
          toneMapped: false,
          transparent: !drillingSlide,
          opacity: mode === 'resource' ? 0.34 : 0.78,
          depthWrite: false,
        });
        const collarRings = new THREE.InstancedMesh(collarRingGeometry, collarRingMaterial, collarSegments.length);
        const ringDummy = new THREE.Object3D();
        collarSegments.forEach((segment, index) => {
          const point = collarSurfacePoint(segment, terrainResources, drillingSlide ? 7 : mode === 'resource' ? 8 : 11);
          ringDummy.position.copy(point);
          ringDummy.rotation.set(Math.PI / 2, 0, 0);
          ringDummy.updateMatrix();
          collarRings.setMatrixAt(index, ringDummy.matrix);
        });
        collarRings.instanceMatrix.needsUpdate = true;
        collarRings.renderOrder = 7;
        tagDeckLayer(collarRings, 'drilling');
        drillStage.add(collarRings);
        registerReveal(collarRings, 0.2, 0.95, 0.74, 15);

        if (drillingSlide) {
          // A restrained warm inner ring completes a high-contrast survey
          // target without turning every collar into a large glowing marker.
          const innerGeometry = new THREE.TorusGeometry(9.5, 0.9, 8, 24);
          const innerMaterial = new THREE.MeshBasicMaterial({
            color: 0xff8a58,
            toneMapped: false,
            depthWrite: false,
          });
          const innerRings = new THREE.InstancedMesh(innerGeometry, innerMaterial, collarSegments.length);
          collarSegments.forEach((segment, index) => {
            const point = collarSurfacePoint(segment, terrainResources, 9.5);
            ringDummy.position.copy(point);
            ringDummy.rotation.set(Math.PI / 2, 0, 0);
            ringDummy.updateMatrix();
            innerRings.setMatrixAt(index, ringDummy.matrix);
          });
          innerRings.instanceMatrix.needsUpdate = true;
          innerRings.renderOrder = 8;
          tagDeckLayer(innerRings, 'drilling');
          drillStage.add(innerRings);
          registerReveal(innerRings, 0.2, 0.95, 0.74, 15);
        }

        const collarLeaderMaterial = new THREE.LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: mode === 'resource' ? 0.18 : 0.3,
          depthWrite: false,
        });
        // These float a bare hole id on a tall leader above every collar. On the
        // scenes that now carry anchored intercept labels, they say strictly
        // less than those labels do — an id with no grade — while adding 28-42
        // competing marks that the DOM declutter pass cannot even see, because
        // they are drawn in WebGL. The data labels win; these stand down.
        // Zero everywhere: on the drilling and resource scenes the anchored
        // intercept labels say strictly more, and on the metallurgy and
        // mine-plan scenes a floating hole id is not what the slide is about.
        const collarLabelLimit = 0;
        const collarLabelSegments = collarSegments.slice(0, collarLabelLimit);
        collarLabelSegments.forEach((segment, index) => {
          const point = collarSurfacePoint(segment, terrainResources, 15);
          const labelY = point.y + 118 + (index % 4) * 18;

          const leader = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(point.x, point.y + 4, point.z),
              new THREE.Vector3(point.x, labelY - 18, point.z),
            ]),
            collarLeaderMaterial.clone()
          );
          leader.renderOrder = 13;
          tagDeckLayer(leader, 'drilling');
          stage.add(leader);

          const sprite = makeCollarLabelSprite(segment.holeId, mode === 'resource' ? 0.42 : 0.62);
          if (sprite) {
            sprite.position.set(point.x, labelY, point.z);
            tagDeckLayer(sprite, 'drilling');
            stage.add(sprite);
          }
        });
      }

      if (mode === 'metallurgy') {
        // One departure per composite, from the strongest hole available, so
        // each arc leaves real drilled ground rather than an arbitrary point.
        // Eight travelling samples instead of ninety: the slide is making a
        // point about provenance, not throughput, and ninety particles read as
        // weather.
        // The lab itself: a small plant standing on the ground, not a ring in
        // mid-air. Built first so the sample arcs can terminate on its roof.
        // `labAnchor` is a local clone — the module constant stays untouched so
        // repeated scene rebuilds do not walk the lab up into the sky.
        if (!sitePlan?.plant) throw new Error('No contained conceptual plant site available');
        const [plantX, plantZ] = sitePlan.plant;
        const labPlant = buildConcentrator();
        const labGround = placeConcentrator(labPlant, plantX, plantZ, (x,z) => terrainSurfaceY(terrainResources,x,-z));
        tagDeckLayer(labPlant, 'context');
        stage.add(labPlant);
        registerReveal(labPlant, 0.2, 1.3, 1);
        const labAnchor = new THREE.Vector3(plantX, labGround + 30, plantZ);
        cameraShot.target.copy(labAnchor);
        cameraShot.from.copy(labAnchor).add(new THREE.Vector3(650, 500, 800));
        cameraShot.to.copy(labAnchor).add(new THREE.Vector3(620, 510, 710));
        cameraShot.mid.copy(cameraShot.from).lerp(cameraShot.to, .5);
        cameraShot.targetMid.copy(labAnchor);
        cameraShot.drift.set(2, 1, 2);

        // Connect the illustrated unit operations without implying plant throughput.
        processPlant = labPlant;
        processMarker = new THREE.Mesh(new THREE.SphereGeometry(2.5, 12, 8), new THREE.MeshBasicMaterial({color: 0xefb980}));
        labPlant.add(processMarker);
        calloutsForProjection = [
          {id: 'feed', label: '01 · Feed preparation', detail: 'ROM → crushing → milling', x: 25, y: 30, tone: '#c7551b', anchor: threeOwnerLocalAnchor([plantX-80, labGround+30, plantZ-16]), side: 'left', kind: 'story'},
          {id: 'product', label: '02 · Concentration', detail: 'Flotation → thickening → dewatering', x: 70, y: 40, tone: '#7ca6ad', anchor: threeOwnerLocalAnchor([plantX+70, labGround+30, plantZ+10]), side: 'right', kind: 'story'},
        ];
        setStatus('Illustrative concentrator flow ready');
      }

      if (mode === 'resource' || mode === 'mine_planning') {
        // Mining targets are a display selection, never an ore-reserve estimate.
        const activeFocus: ResourceFocus = mode === 'mine_planning' ? 'All' : resourceFocus;
        const selected = blocks.filter((block) => blockMatchesFocus(block, activeFocus));
        // Instancing retains every selected source cell; sparse decimation made
        // the deposit look like isolated specks despite its continuous extent.
        const sampled = selected;
        host.dataset.blockCoverage = JSON.stringify({selected:selected.length,rendered:mode==='resource'?sampled.length:0,total:blocks.length});
        if(mode==='resource'&&sampled.length){
          let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
          for(const b of sampled){
            minX=Math.min(minX,b.x-b.dx/2);maxX=Math.max(maxX,b.x+b.dx/2);
            minY=Math.min(minY,b.y-b.dz/2);maxY=Math.max(maxY,b.y+b.dz/2);
            minZ=Math.min(minZ,b.z-b.dy/2);maxZ=Math.max(maxZ,b.z+b.dy/2);
          }
          resourceSectionBoundsRef.current=[minZ,maxZ];
          resourceBlockBoxRef.current=new THREE.Box3(new THREE.Vector3(minX,minY,minZ),new THREE.Vector3(maxX,maxY,maxZ));
          const sizeX=maxX-minX,sizeZ=maxZ-minZ,distance=Math.max(sizeX,sizeZ)*1.5+200;
          cameraShot.target.set((minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2);
          cameraShot.to.copy(cameraShot.target).add(new THREE.Vector3(distance*.85,distance*.55,distance*.12));
          cameraShot.from.copy(cameraShot.to).multiplyScalar(1.1);
          cameraShot.mid.copy(cameraShot.from).lerp(cameraShot.to,.5);
          cameraShot.targetMid.copy(cameraShot.target);
        }
        const voxelScale = 1;
        if (sampled.length) {
          const representative = sampled[Math.floor(sampled.length / 2)];
          const blockAnchor = new THREE.Vector3(representative.x, representative.y, representative.z);
          const gradeAnchorBlock = sampled.reduce((best, block) => block.carbon > best.carbon ? block : best, sampled[0]);
          if (mode === 'resource') {
            resourceTargetGrade = gradeAnchorBlock.carbon;
            const maximum = Math.max(12, (Math.floor(gradeAnchorBlock.carbon * 10) + 1) / 10);
            setResourceCutoffMax(maximum);
            setResourceCutoff(current => Math.min(current, maximum));
          }
          if (mode === 'resource') calloutsForProjection = calloutsForProjection.map(callout => callout.id === 'grade'
            ? {...callout, label: `${gradeAnchorBlock.carbon.toFixed(2)}% TGC`, detail: 'Highest grade in the loaded model selection', tone: '#8bf4e8'}
            : callout.id === 'blocks' ? {...callout, detail: `${sampled.length.toLocaleString()} displayed source cells`} : callout);
          calloutAnchorOverrides.set('blocks', threeOwnerLocalAnchor(blockAnchor));
          calloutAnchorOverrides.set('grade', threeOwnerLocalAnchor(new THREE.Vector3(
            gradeAnchorBlock.x,
            resourceBlockCenterY(gradeAnchorBlock, voxelScale, terrainResources),
            gradeAnchorBlock.z
          )));
        }

        const blockGeometry = createResourceCellGeometry();
        const solidByGrade = new Map<string, ResourceBlock[]>();
        sampled.forEach((block) => {
          const bin = tgcGradeBin(block.carbon);
          const bucket=solidByGrade.get(bin.key)??[];bucket.push(block);solidByGrade.set(bin.key,bucket);
        });

        TGC_GRADE_BINS.forEach((bin, binIndex) => {
          const gradeBlocks = solidByGrade.get(bin.key) ?? [];
          if (!gradeBlocks.length || mode === 'mine_planning') return;

          // Keep instances ordered by their actual block-model TGC. The
          // InstancedMesh draw count can then act as a live grade threshold
          // without rebuilding 150k transforms while the slider moves.
          gradeBlocks.sort((a,b)=>b.carbon-a.carbon);
          const prefixGradeSum=new Float64Array(gradeBlocks.length+1);
          gradeBlocks.forEach((block,index)=>{prefixGradeSum[index+1]=prefixGradeSum[index]+block.carbon;});

          const blockColor = new THREE.Color(bin.color);
          // Grade is evidence. Keep each reported class at its exact palette
          // colour: blending each of 155k cells with terrain behind it makes
          // the same block read as a different shade as the camera reveals a
          // different mix of near and far faces.
          const blockMaterial = new THREE.MeshBasicMaterial({
            color: blockColor,
            transparent: false,
            opacity: 1,
            depthWrite: true,
            depthTest: true,
            toneMapped: false,
          });
          const mesh = new THREE.InstancedMesh(blockGeometry, blockMaterial, gradeBlocks.length);
          mesh.name = `resource-grade-${bin.key}`;
          mesh.renderOrder = 8 + binIndex * 0.02;
          mesh.castShadow = true;
          mesh.receiveShadow = true;

          const wireMaterial = new THREE.MeshBasicMaterial({
            color: 0x040608,
            transparent: true,
            opacity: bin.key === 'trace' ? 0.16 : 0.24,
            wireframe: true,
            // The wire overlay shares the block faces exactly. Offset it
            // slightly toward the camera to prevent depth-buffer shimmer as
            // OrbitControls changes the view angle and zoom.
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
            fog: false,
            depthWrite: false,
            depthTest: true,
          });
          const wireMesh = new THREE.InstancedMesh(blockGeometry, wireMaterial, gradeBlocks.length);
          wireMesh.name = `resource-grade-${bin.key}-wire`;
          wireMesh.renderOrder = 12 + binIndex * 0.02;

          const dummy = new THREE.Object3D();
          gradeBlocks.forEach((block, index) => {
            dummy.position.set(block.x, resourceBlockCenterY(block, voxelScale, terrainResources), block.z);
            dummy.scale.set(block.dx * voxelScale, block.dz * voxelScale, block.dy * voxelScale);
            dummy.updateMatrix();
            mesh.setMatrixAt(index, dummy.matrix);
            wireMesh.setMatrixAt(index, dummy.matrix);
          });
          mesh.instanceMatrix.needsUpdate = true;
          wireMesh.instanceMatrix.needsUpdate = true;
          // Keep original cells for picking, but build the tooltip only when
          // the viewer selects one. Prebuilding objects for 155k instances
          // delays the ready frame and duplicates strings needlessly.
          mesh.userData.resourceBlockSources = gradeBlocks;
          tagDeckLayer(mesh, 'blocks');
          stage.add(mesh);
          tagDeckLayer(wireMesh, 'blocks');
          revealBlocks.push(mesh);
          if(sampled.length<=20000)revealBlocks.push(wireMesh);
          if(sampled.length<=20000)stage.add(wireMesh);
          registerReveal(mesh, 0.46 + binIndex * 0.16, 1.24, 0.68, -76 + binIndex * 6);
          if(sampled.length<=20000)registerReveal(wireMesh, 0.62 + binIndex * 0.16, 1.16, 0.68, -76 + binIndex * 6);
          else {wireMesh.dispose();wireMaterial.dispose();}
          pickables.push(mesh);
          if(mode==='resource')resourceCutoffMeshesRef.current.push({
            mesh,
            wireMesh:sampled.length<=20000?wireMesh:null,
            gradesDescending:gradeBlocks.map(block=>block.carbon),
            prefixGradeSum,
          });
        });

        if(mode==='resource'){
          host.dataset.loadedResourceCells = String(sampled.length);
          applyResourceCutoffRef.current?.(resourceCutoffRef.current);
          resourceDrillRevealCommandRef.current?.();
        }

        if (mode === 'resource' && activeFocus === 'HighFlake' && sampled.length) {
          const flakeGeometry = new THREE.CircleGeometry(44, 6);
          const flakeMaterial = new THREE.MeshBasicMaterial({
            color: 0xfef3c7,
            transparent: true,
            opacity: 0.62,
            depthWrite: false,
            depthTest: false,
            side: THREE.DoubleSide,
          });
          const flakeCount = Math.min(180, sampled.length);
          const flakes = new THREE.InstancedMesh(flakeGeometry, flakeMaterial, flakeCount);
          flakes.renderOrder = 12;
          const flakeDummy = new THREE.Object3D();
          const flakeVoxelScale = 1.82;
          for (let index = 0; index < flakeCount; index += 1) {
            const block = sampled[Math.floor(index * sampled.length / flakeCount)];
            const surfaceY = terrainSurfaceY(terrainResources, block.x, -block.z);
            const blockY = resourceBlockCenterY(block, flakeVoxelScale, terrainResources);
            flakeDummy.position.set(block.x, Math.min(blockY + block.dz * 1.7 + 18, surfaceY - 12), block.z);
            flakeDummy.rotation.set(Math.PI / 2 + Math.sin(index) * 0.18, index * 0.47, Math.cos(index * 0.7) * 0.12);
            const scale = 0.65 + (index % 5) * 0.08;
            flakeDummy.scale.setScalar(scale);
            flakeDummy.updateMatrix();
            flakes.setMatrixAt(index, flakeDummy.matrix);
          }
          tagDeckLayer(flakes, 'blocks');
          stage.add(flakes);
          registerReveal(flakes, 1.28, 1.1, 0.62, 26);
        }

        // Original coordinates and hard containment; this is not an economic design.
        if (mode === 'mine_planning' && sitePlan) {
          const minePlan=sitePlan;
          const localIntervals=drillholes.map(s=>({...s,from:drillPointFromCoords(s.from).toArray() as [number,number,number],to:drillPointFromCoords(s.to).toArray() as [number,number,number]}));
          const ids=selectPitEvidenceHoles(localIntervals,sitePlan.pits);
          setEvidenceHoleIds(ids);host.dataset.evidenceHoles=ids.join(',');
          evidenceFocusRef.current=(holeId)=>{
            const intervals=localIntervals.filter(s=>s.holeId===holeId);
            if(!intervals.length)return;
            setFocusedSource(`${holeId} · ${Math.min(...intervals.map(s=>s.depthFrom)).toFixed(1)}–${Math.max(...intervals.map(s=>s.depthTo)).toFixed(1)} m logged intervals`);
            const bounds=new THREE.Box3().setFromPoints(intervals.flatMap(s=>[new THREE.Vector3(...s.from),new THREE.Vector3(...s.to)]));
            const centre=bounds.getCenter(new THREE.Vector3()),span=Math.max(160,bounds.getSize(new THREE.Vector3()).length()*1.8);
            const position=centre.clone().add(new THREE.Vector3(span,.7*span,.65*span));
            stage.localToWorld(centre);stage.localToWorld(position);scheduleCameraTween(position,centre,1.5,42);
            setStatus(`Source drill intervals · ${holeId}`);
          };
          const lineMaterial=new THREE.LineBasicMaterial({color:0xffffff,vertexColors:true,transparent:true,opacity:.95,depthTest:false,depthWrite:false});
          for(const id of ids){
            const intervals=localIntervals.filter(s=>s.holeId===id).sort((a,b)=>a.depthFrom-b.depthFrom);
            const geometry=new THREE.BufferGeometry().setFromPoints(intervals.flatMap(s=>[new THREE.Vector3(...s.from),new THREE.Vector3(...s.to)]));
            geometry.setAttribute('color',new THREE.Float32BufferAttribute(intervals.flatMap(s=>{const c=new THREE.Color(s.carbon>=5?0xffb65e:s.carbon>=4.5?0x67b8ba:0xe7f8ff);return [c.r,c.g,c.b,c.r,c.g,c.b];}),3));
            const line=new THREE.LineSegments(geometry,lineMaterial);line.name=id;line.renderOrder=60;evidenceGroup.add(line);evidenceLines.push(line);
            const collar=new THREE.Mesh(new THREE.SphereGeometry(2.5,8,6),new THREE.MeshBasicMaterial({color:0xf4e3be,depthTest:false,depthWrite:false}));
            collar.position.set(...intervals[0].from);collar.renderOrder=61;evidenceGroup.add(collar);
          }
          tagDeckLayer(evidenceGroup,'context');stage.add(evidenceGroup);
          storyMotionStart=motionTime;
          const buildPitBlockTargets=async(sourceBlocks:ResourceBlock[])=>{
            const targetBuildStartedAt=performance.now();
            const orderedPits=[...minePlan.pits].sort((a,b)=>a.centre[1]-b.centre[1]);
            const orderedSources=[...sourcePitSurfaces].sort((a,b)=>a.z0-b.z0);
            const pitShapes=orderedPits.map((pit,index)=>preparePitCutawayShape(pit,orderedSources[index]));
            const pitHeightCaches=orderedPits.map(()=>new Map<string,number|null>());
            const terrainHeightCache=new Map<string,number>();
            const gradeCounts:Record<string,number>={low:0,medium:0,high:0,'very-high':0};
            const gradeTargets=orderedPits.map(()=>new Map<string,ResourceBlock[]>([['low',[]],['medium',[]],['high',[]],['very-high',[]]]));
            let targetsCount=0;
            // The source block model can contain more than 150,000 cells. Keep
            // the exact footprint, bench-height and terrain checks, but yield
            // between short slices so orbit, zoom and retry controls keep
            // responding while the pit cutaway is prepared.
            let cursor=0;
            while(cursor<sourceBlocks.length){
              const sliceStartedAt=performance.now();
              while(cursor<sourceBlocks.length&&performance.now()-sliceStartedAt<8){
                const block=sourceBlocks[cursor++];
                if(block.carbon<3)continue;
                for(let pitIndex=0;pitIndex<orderedPits.length;pitIndex++){
                  if(!resourceBlockFitsPitCutaway(block,pitShapes[pitIndex],terrainResources,pitHeightCaches[pitIndex],terrainHeightCache))continue;
                  const gradeKey=block.carbon>=8?'very-high':block.carbon>=6?'high':block.carbon>=4.5?'medium':'low';
                  gradeCounts[gradeKey]=(gradeCounts[gradeKey]??0)+1;
                  gradeTargets[pitIndex].get(gradeKey)!.push(block);
                  targetsCount++;
                  break;
                }
              }
              if(cancelled)return;
              if(cursor<sourceBlocks.length)await new Promise<void>(resolve=>{
                if(document.visibilityState==='hidden')window.setTimeout(resolve,100);
                else{
                  const schedulerApi=(window as Window&{scheduler?:{yield?:()=>Promise<void>}}).scheduler;
                  if(schedulerApi?.yield)void schedulerApi.yield().then(resolve,resolve);
                  else window.setTimeout(resolve,0);
                }
              });
            }
            // Draw every selected source cell in the pit shell. A sparse display
            // sample left visible gaps and read as a grade carpet over the terrain.
            const displayedByPit=gradeTargets;
            setTargetCount(targetsCount);
            setTargetDisplayCount(targetsCount);
            host.dataset.miningTargets=String(targetsCount);
            host.dataset.miningTargetsDisplayed=String(targetsCount);
            const pitGradeBands=TGC_GRADE_BINS.filter(bin=>bin.key==='low'||bin.key==='medium'||bin.key==='high'||bin.key==='very-high');
            host.dataset.miningGradeCounts=JSON.stringify(gradeCounts);
            displayedByPit.forEach((pitBlocks,pitIndex)=>{
              for(const [bandIndex,band] of pitGradeBands.entries()){
                const subset=pitBlocks.get(band.key)??[];
                if(!subset.length)continue;
                // Match Resource's source-cell appearance: a solid, exact grade
                // colour on every cube face. The previous vertex tint darkened
                // different faces, so adjacent cells no longer read as the same
                // grade palette when compared with the Resource chapter.
                const material=new THREE.MeshBasicMaterial({color:band.color,vertexColors:false,transparent:false,opacity:1,depthTest:true,depthWrite:true,toneMapped:false});
                const mesh=new THREE.InstancedMesh(createResourceCellGeometry(),material,subset.length);
                mesh.name=`${pitIndex===0?'North':'South'} pit · ${band.range} model cells`;
                mesh.userData.pitIndex=pitIndex;
                mesh.userData.gradeBand=band.key;
                // Keep each instanced cell tied to its own source record so
                // hover/click inspection reports this block's grade,
                // classification and dimensions instead of only the batch.
                mesh.userData.resourceBlockSources=subset;
                mesh.renderOrder=40+bandIndex*.01;
                mesh.visible=false;
                mesh.userData.tooltipItems=[{title:mesh.name,rows:['RF1 source ore cells positioned inside the matching optimized pit surface.','Displayed grade threshold is not an economic cutoff or reserve.'],tone:band.color}];
                const matrices=mesh.instanceMatrix.array;
                subset.forEach((b,i)=>{
                  const offset=i*16;
                  matrices[offset]=b.dx;
                  matrices[offset+5]=b.dz;
                  matrices[offset+10]=b.dy;
                  matrices[offset+12]=b.x;
                  matrices[offset+13]=b.y;
                  matrices[offset+14]=b.z;
                  matrices[offset+15]=1;
                });
                mesh.instanceMatrix.needsUpdate=true;
                tagDeckLayer(mesh,'blocks');
                stage.add(mesh);
                targetMeshes.push(mesh);
                revealBlocks.push(mesh);
                pickables.push(mesh);

                // Resource uses a fine dark edge pass so adjacent grade cells
                // stay individually legible at presentation distance. Apply the
                // same treatment to the exact same pit source-cell transforms.
                const outlineMaterial=new THREE.MeshBasicMaterial({
                  color:0x071116,
                  wireframe:true,
                  transparent:true,
                  opacity:.24,
                  depthTest:true,
                  depthWrite:false,
                  polygonOffset:true,
                  polygonOffsetFactor:-2,
                  polygonOffsetUnits:-2,
                  fog:false,
                });
                const outline=new THREE.InstancedMesh(createResourceCellGeometry(),outlineMaterial,subset.length);
                outline.name=`${mesh.name} · cell edges`;
                outline.userData.pitIndex=pitIndex;
                outline.userData.gradeBand=band.key;
                outline.userData.pitBlockOutline=true;
                outline.renderOrder=mesh.renderOrder+0.01;
                outline.instanceMatrix.array.set(mesh.instanceMatrix.array);
                outline.instanceMatrix.needsUpdate=true;
                tagDeckLayer(outline,'blocks');
                stage.add(outline);
                targetMeshes.push(outline);
              }
            });
            if(cancelled)return;
            host.dataset.mineTargetBuildMs=String(Math.round(performance.now()-targetBuildStartedAt));
            host.dataset.miningBlockParser='rf1-optimized-shell';
            if(blockParserTiming){
              host.dataset.mineBlockJsonParseMs=String(Math.round(blockParserTiming.parseMs));
              host.dataset.mineBlockProjectionMs=String(Math.round(blockParserTiming.projectionMs));
              host.dataset.mineBlockFeatureCount=String(blockParserTiming.sourceFeatures);
            }
            host.dataset.miningBlocksState='ready';
            setPitBlocksStatus('ready');
            return true;
          };
          let mineBlockBuildPromise:Promise<boolean|undefined>|null=null;
          const scheduleMinePlanBlockBuild=(sourceBlocks:ResourceBlock[])=>{
            if(cancelled||mineBlockBuildPromise||!sourceBlocks.length)return;
            host.dataset.miningBlocksState='filtering';
            host.dataset.mineTargetFilterTotal=String(sourceBlocks.length);
            host.dataset.mineTargetFilterProgress='0';
            setPitBlocksStatus('loading');
            const buildPromise=buildPitBlockTargets(sourceBlocks);
            mineBlockBuildPromise=buildPromise;
            void buildPromise.then(built=>{
              if(!built||cancelled)return;
              if(revealActionRef.current==='pitcut'||revealActionRef.current==='benches')revealCommand.current?.(revealActionRef.current);
              pitBlockRetryRef.current=null;
              setStatus('RF1 source ore blocks registered inside both optimized pit shells');
              if(siteSceneReady)reportLoadState('ready',resources?'ready':'degraded',resources?.quality??assetQuality,`${host.dataset.miningTargetsDisplayed??0} source ore blocks registered in Mine Planning`);
            }).catch(error=>{
              if(cancelled)return;
              console.warn('Mine-plan pit surfaces remain available; source ore cells could not be prepared.',error);
              host.dataset.miningBlocksState='error';
              setPitBlocksStatus('error');
              setStatus('RF1 pit surfaces ready · source ore cells unavailable; choose Inspect to retry');
              if(siteSceneReady)reportLoadState('ready','degraded',resources?.quality??assetQuality,'Mine-plan site ready · source block model unavailable');
            }).finally(()=>{
              if(mineBlockBuildPromise===buildPromise)mineBlockBuildPromise=null;
            });
          };
          pitBlockRetryRef.current=()=>{
            if(host.dataset.miningBlocksState==='error')scheduleMinePlanBlockBuild(minePlanSourceBlocks);
          };
          if(blocks.length){
            buildPitBlockTargets(blocks);
          }else if(minePlanSourceBlocks.length){
            scheduleMinePlanBlockBuild(minePlanSourceBlocks);
          }
          const sourceTerrain = terrainMeshes[0]?.geometry;
          const cut = sourceTerrain ? prepareMineTerrain(sourceTerrain) : null;
          if (cut) {
            terrainMeshes[0].geometry = cut.geometry;
            sourceTerrain.dispose();
            for (const occluder of terrainOccluders) {
              occluder.geometry.dispose();
              occluder.geometry = cut.geometry;
            }
          }
          sitePlan.audit.push('Haul-road geometry omitted: the supplied optimized shell does not include an engineered ramp alignment or checked gradient');
          const orderedSourcePitSurfaces=[...sourcePitSurfaces].sort((a,b)=>(a.z0+(a.height-1)*a.dz/2)-(b.z0+(b.height-1)*b.dz/2));
          if(mode==='mine_planning'){
            host.dataset.minePitSurfaceSource=cut?'RF1 slope-controlled bench concept':'RF1 slope-controlled bench concept · terrain unavailable';
            host.dataset.minePitSurfaceSupports=JSON.stringify(orderedSourcePitSurfaces.map(surface=>({id:surface.id,support:surface.support,width:surface.width,height:surface.height})));
          }
          for (const [index,pit] of sitePlan.pits.entries()) {
            const height=(x:number,z:number)=>terrainSurfaceY(terrainResources,x,-z);
            const sourceSurface=mode==='mine_planning'?orderedSourcePitSurfaces[index]:undefined;
            const mesh=buildMinePlanningPitSurface(pit,sourceSurface,height,cut?.rims[index]);
            tagDeckLayer(mesh, 'context');
            stage.add(mesh);
            pitSurfaces.push(mesh);
            if(mode==='mine_planning'){
              // The nested contours are a presentation-only sequence cue.
              // They are explicitly not year-specific shells or a mine plan.
              const rings:THREE.LineLoop[]=[];
              for(const [ringIndex,scale] of [.58,.78,.94].entries()){
                const points=pit.ring.map(([x,z])=>{const px=pit.centre[0]+(x-pit.centre[0])*scale,pz=pit.centre[1]+(z-pit.centre[1])*scale;return new THREE.Vector3(px,height(px,pz)+.6+ringIndex*.25,pz);});
                const line=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:ringIndex===2?0xe5b277:0xc78a58,transparent:true,opacity:0,depthTest:true}));
                line.name=`Illustrative pit sequence outline ${ringIndex+1} · not a staged shell`;line.visible=false;stage.add(line);rings.push(line);
              }
              sequenceOutlines.push(rings);
              const shape=new THREE.Shape();
              const compactRing=pit.ring.map(([x,z])=>[pit.centre[0]+(x-pit.centre[0])*.56,-(pit.centre[1]+(z-pit.centre[1])*.56)] as const);
              compactRing.forEach(([x,y],pointIndex)=>pointIndex===0?shape.moveTo(x,y):shape.lineTo(x,y));shape.closePath();
              const lake=new THREE.Mesh(new THREE.ShapeGeometry(shape),new THREE.MeshPhysicalMaterial({color:0x66bfc3,emissive:0x123f45,emissiveIntensity:.22,roughness:.22,metalness:.12,transparent:true,opacity:0,depthWrite:false,side:THREE.DoubleSide}));
              const positions = mesh.geometry.getAttribute('position');
              const floor = positions.getY(positions.count - 1);
              lake.geometry.rotateX(-Math.PI / 2);
              lake.userData.floor = floor;
              lake.name = 'Illustrative closure water inside the displayed pit';
              lake.visible = false;
              stage.add(lake);
              closureLakes.push(lake);

              const attribute = mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
              const rock = new Float32Array(attribute.array);
              const planted = new Float32Array(rock.length);
              const green = new THREE.Color(0x68834c);
              const normals = mesh.geometry.getAttribute('normal');
              for (let vertex = 0; vertex < positions.count; vertex++) {
                const index = vertex * 3;
                const slope = Math.abs(normals.getY(vertex));
                const patch = .5 + .5 * Math.sin(positions.getX(vertex) * .028 + positions.getZ(vertex) * .016);
                const coverage = THREE.MathUtils.smoothstep(slope, .55, .95) * (.28 + patch * .59);
                planted[index] = THREE.MathUtils.lerp(rock[index], green.r, coverage);
                planted[index + 1] = THREE.MathUtils.lerp(rock[index + 1], green.g, coverage);
                planted[index + 2] = THREE.MathUtils.lerp(rock[index + 2], green.b, coverage);
              }
              restorationColors.push({attribute, rock, planted});
              lastRestoration = -1;
            }
            // No source ramp alignment is supplied. Do not draw a synthetic
            // spiral or attach a truck path to an invented pit access road.
            haulRampPaths.push(null);
          }
          if(mode==='mine_planning'){
            host.dataset.minePitRenderedSurfaces=JSON.stringify(pitSurfaces.map(mesh=>({name:mesh.name,sourceRaster:mesh.userData.sourcePitRaster===true,support:mesh.userData.sourcePitSupport??null})));
          }
          if (sitePlan.plant) {
            const plant = buildConcentrator({deferPlantDetail:true});
            const [x, z] = sitePlan.plant;
            const level=placeConcentrator(plant,x,z,(px,pz)=>terrainSurfaceY(terrainResources,px,-pz),{width:250,depth:250});
            host.dataset.sitePlantFoundationContactAudit=JSON.stringify(plant.userData.plantFoundationContactAudit??null);
            host.dataset.sitePlantServiceRoadContactAudit=JSON.stringify(plant.userData.plantServiceRoadContactRuntimeAudit??null);
            for(const geometry of new Set([...terrainMeshes,...terrainOccluders].map(mesh => mesh.geometry)))gradeConceptPad(geometry,plant.userData.conceptPad as ConceptPad);
            tagDeckLayer(plant, 'context');
            stage.add(plant);
            processPlant=plant;
            plantRoofMeshes=[];
            plant.traverse(object=>{if(object instanceof THREE.Mesh&&object.userData.plantRoof){object.userData.roofBaseY=object.position.y;object.userData.roofBaseZ=object.position.z;plantRoofMeshes.push(object);}});
            const mappedFeed:Point2=[DEVELOPMENT_SITE.feedUtm[0]-PROJECT_UTM_CENTER.easting,PROJECT_UTM_CENTER.northing-DEVELOPMENT_SITE.feedUtm[1]];
            const apron=proposeFeedApron(mappedFeed,[x,z],sitePlan.pits,(px,pz)=>terrainSurfaceY(terrainResources,px,-pz));
            if(!apron)throw new Error('No conflict-free feed apron near the mapped candidate; do not render a facility over a pit');
            const feed=apron.point;
            const siteHeight=(px:number,pz:number)=>conceptPadHeight(plant.userData.conceptPad as ConceptPad,px,pz,terrainSurfaceY(terrainResources,px,-pz));
            // PaulSam describes an approximately 2 km mine-to-feed access road,
            // but does not supply a georeferenced mine endpoint or road centerline.
            // Connect the conceptual pit-ramp exit to its approximate mapped feed
            // point with a terrain-screened display corridor, and label that
            // generated alignment as illustrative rather than report-mapped.
            let haulRoute:THREE.Vector3[]|null=null;
            const haulRouteAttempts:string[]=[];
            const plannedPits=sitePlan.pits;
            const activePitIndex=plannedPits.length?plannedPits.reduce((best,pit,index)=>Math.hypot(pit.centre[0]-feed[0],pit.centre[1]-feed[1])<Math.hypot(plannedPits[best].centre[0]-feed[0],plannedPits[best].centre[1]-feed[1])?index:best,0):-1;
            const activePit=activePitIndex>=0?plannedPits[activePitIndex]:undefined,activeRampPath=activePitIndex>=0?haulRampPaths[activePitIndex]:undefined;
            if(activeRampPath&&activePit){
              const rim=activeRampPath[activeRampPath.length-1];
              const radial=new THREE.Vector2(rim.x-activePit.centre[0],rim.z-activePit.centre[1]).normalize();
              // The route planner requires a clear road-width start outside the
              // candidate shell. Step out from the conceptual ramp mouth until
              // its corridor no longer overlaps the pit envelope.
              for(let offset=20;offset<=320&&!haulRoute;offset+=20){
                const start:Point2=[rim.x+radial.x*offset,rim.z+radial.y*offset];
                const planned=await planHaulRoute(start,feed,[],sitePlan.pits,siteHeight,reason=>haulRouteAttempts.push(`${offset} m: ${reason}`),()=>cancelled);
                if(planned&&planned.length>1)haulRoute=[...activeRampPath.map(point=>point.clone()),...planned.slice(1)];
              }
            }
            if(haulRoute){
              const road=buildHaulRoad(haulRoute.slice(Math.max(0,(activeRampPath?.length??1)-1)));
              road.name='Illustrative pit-to-feed road corridor · generated, not surveyed';
              tagDeckLayer(road,'context');stage.add(road);
              host.dataset.haulRouteStatus='generated conceptual corridor from candidate pit to approximate mapped feed point';
            }else{
              haulRoute=activeRampPath?.map(point=>point.clone())??null;
              host.dataset.haulRouteStatus='no terrain-screened pit-to-feed corridor; internal conceptual ramp only';
            }
            if(haulRoute&&haulRoute.length>1){
              const truck=buildHaulTruck();
              truck.name=host.dataset.haulRouteStatus.startsWith('generated')?'Illustrative truck · generated conceptual pit-to-feed corridor':'Illustrative truck · conceptual internal pit ramp only';
              truck.scale.setScalar(1.25);truck.position.copy(haulRoute[0]);
              truck.traverse(object=>{if(object instanceof THREE.Mesh)object.castShadow=true;});stage.add(truck);
              const trail=new THREE.InstancedMesh(new THREE.SphereGeometry(.8,8,6),new THREE.MeshBasicMaterial({color:0xffcf86,toneMapped:false}),8);
              trail.name='Illustrative moving truck light trail';trail.instanceMatrix.setUsage(THREE.DynamicDrawUsage);trail.frustumCulled=false;stage.add(trail);
              let length=0;for(let i=1;i<haulRoute.length;i++)length+=haulRoute[i].distanceTo(haulRoute[i-1]);
              haulTrucks.push({mesh:truck,trail,points:haulRoute,length,offset:0,legDuration:36});
            }
            setHaulCount(haulTrucks.length);setHaulStatus('ready');
            host.dataset.haulTrucks=String(haulTrucks.length);
            host.dataset.haulRoutes=JSON.stringify([{kind:host.dataset.haulRouteStatus,connectsToFeed:Boolean(host.dataset.haulRouteStatus.startsWith('generated')),engineeringStatus:'illustrative generated centerline; not a surveyed report alignment, approved road design or operating speed'}]);
            host.dataset.haulRouteAttempts=JSON.stringify(haulRouteAttempts);
            developmentInfrastructure=buildDevelopmentInfrastructure(feed,[x,z],siteHeight,level);
            const conveyorSupports=developmentInfrastructure.userData.conveyorSupports as {x:number;z:number;groundY:number;topY:number;height:number}[]|undefined;
            if(conveyorSupports?.length){
              const heights=conveyorSupports.map(support=>support.height);
              host.dataset.conveyorSupportAudit=JSON.stringify({count:conveyorSupports.length,minimumClearanceM:Number(Math.min(...heights).toFixed(2)),maximumClearanceM:Number(Math.max(...heights).toFixed(2)),footingsSampledIndividually:true});
            }
            const feedPad=developmentInfrastructure.userData.conceptPad as ConceptPad|undefined;
            if(feedPad)for(const geometry of new Set([...terrainMeshes,...terrainOccluders].map(mesh => mesh.geometry)))gradeConceptPad(geometry,feedPad);
            tagDeckLayer(developmentInfrastructure,'context');stage.add(developmentInfrastructure);
            feedAnchor=new THREE.Vector3(...(developmentInfrastructure.userData.feedAnchor as [number,number,number]));
            const transferPath=developmentInfrastructure.userData.flow as THREE.Vector3[];
            const transferLength=transferPath.slice(1).reduce((sum,point,index)=>sum+point.distanceTo(transferPath[index]),0);
            const oreGeometry=new THREE.IcosahedronGeometry(1.35,0);
            const oreMaterial=new THREE.MeshStandardMaterial({color:0x49443a,roughness:.96,metalness:0});
            for(let index=0;index<3;index++){
              const group=new THREE.Group();group.name=`Concept conveyor material cue ${index+1}`;
              for(const [xOffset,zOffset,scale] of [[-.7,-1.4,.8],[.55,0,1],[0,1.25,.72]] as const){
                const parcel=new THREE.Mesh(oreGeometry,oreMaterial);parcel.scale.set(scale,scale*.65,scale*.85);parcel.position.set(xOffset,1.4,zOffset);parcel.castShadow=true;group.add(parcel);
              }
              group.visible=false;developmentInfrastructure.add(group);
              developmentMarkers.push({group,offset:index/3,length:transferLength});
            }
            host.dataset.conveyorTransfer='report-traced concept path · display pacing only';
            host.dataset.developmentReference=JSON.stringify({site:2,mappedFeedUtm:DEVELOPMENT_SITE.feedUtm,proposedFeedUtm:[Math.round(feed[0]+PROJECT_UTM_CENTER.easting),Math.round(PROJECT_UTM_CENTER.northing-feed[1])],feedOffsetM:Math.round(apron.offsetM),plantUtm:DEVELOPMENT_SITE.dischargeUtm,registration:'Approximate map tracing; feed apron offset clear of concept pits · EPSG:32737',reportedLengthM:2150,source:DEVELOPMENT_SOURCE});
            sitePlan.audit.push(`Proposed feed apron shifted ${Math.round(apron.offsetM)} m from the old map marker to clear current conceptual pits; corridor screened against pit envelopes only`);
            host.dataset.siteAudit=JSON.stringify(sitePlan.audit);
            host.dataset.plantDetail = JSON.stringify({sourceMeshes:plant.userData.detailMeshCount,drawMeshes:plant.userData.batchedMeshCount,stages:plant.userData.processStages.length,detailLoaded:Boolean(plant.userData.plantDetailLoaded)});
            if(terrainResources){
              const utm=terrainResources.meta.bounds_utm;
              const campus=buildMineSiteCampus({plant:[x,z],plantLevel:level,feed,pits:sitePlan.pits,boundary:(licenceRing?.[0]??[]).map(([lon,lat])=>{const p=localPoint(lon,lat,700);return [p.x,p.z] as Point2;}),
                bounds:{minX:utm.minX-PROJECT_UTM_CENTER.easting,maxX:utm.maxX-PROJECT_UTM_CENTER.easting,minZ:PROJECT_UTM_CENTER.northing-utm.maxY,maxZ:PROJECT_UTM_CENTER.northing-utm.minY},
                height:siteHeight,surveyed:(px,pz)=>Boolean(sampleTerrainAtLocal(terrainResources!,px,-pz).surveyed)});
              siteCampus=campus.root;campusFacilities=campus.facilities;host.dataset.siteAccessRoads=String(campus.root.userData.accessRoadCount??0);host.dataset.accessRoadDrapeAudit=JSON.stringify(campus.root.userData.accessRoadDrapeAudit);host.dataset.siteDrainageSwales=String(campus.root.userData.swaleCount??0);host.dataset.siteSwaleDrapeAudit=JSON.stringify(campus.root.userData.swaleDrapeAudit);tagDeckLayer(siteCampus,'context');stage.add(siteCampus);
              host.dataset.siteFacilityToeGroundContactAudit=JSON.stringify(campus.root.userData.facilityToeGroundContactAudit);
              siteCampus.traverse(object=>{if(object instanceof THREE.Mesh){
                if(!object.userData.tooltipItems)object.userData.tooltipItems=[{title:'Illustrative site service detail',rows:['Parked equipment and concept pipes; no validated route, operating schedule or utility connection.'],tone:'#c9ad7d'}];
                pickables.push(object);
              }});
              host.dataset.siteFacilities=JSON.stringify(campus.facilities.map(f=>({...f,utm:[f.point[0]+PROJECT_UTM_CENTER.easting,PROJECT_UTM_CENTER.northing-f.point[1]]})));
              host.dataset.siteFacilityOmissions=JSON.stringify(campus.omissions);
              onSiteFacilities?.(campus.facilities.map(f=>f.id));
              sitePlan.audit.push('Waste / tailings / water footprints are illustrative display placements, not sourced facility designs; no capacity or siting suitability established','Roadside swale cues are display-only; no stormwater alignment, hydraulic design, flow direction or discharge point is sourced',...campus.omissions,...(campus.root.userData.swaleOmissions as string[]??[]));
              host.dataset.siteAudit=JSON.stringify(sitePlan.audit);
            }

            // "Run a day at the pits": display-only replay on the generated corridors above.
            // The waste corridor is planned after the scene is ready so it never delays first paint.
            host.dataset.opsGate=JSON.stringify({bridge:Boolean(opsBridgeRef.current),pits:plannedPits.length});
            try{
            if(opsBridgeRef.current&&plannedPits.length){
              const generatedOre=host.dataset.haulRouteStatus?.startsWith('generated')&&haulRoute&&haulRoute.length>1?haulRoute.map(point=>point.clone()):null;
              const wasteFacility=campusFacilities.find(f=>f.id==='waste');
              const orePit=plannedPits[Math.max(0,activePitIndex)];
              const wastePit=plannedPits.find((_,index)=>index!==activePitIndex)??orePit;
              const feedTarget:Point2=[feed[0],feed[1]];
              const opsStage=stage,opsHeight=siteHeight;
              // Walk from the pit centre toward the target until clear of the pit ring.
              const pitExit=(pit:typeof orePit,target:Point2):Point2=>{
                const dir=new THREE.Vector2(target[0]-pit.centre[0],target[1]-pit.centre[1]);
                if(dir.lengthSq()<1)dir.set(1,0);dir.normalize();
                let at:Point2=[pit.centre[0],pit.centre[1]];
                for(let step=0;step<600&&inside(at,pit.ring);step++)at=[at[0]+dir.x*10,at[1]+dir.y*10];
                return [at[0]+dir.x*30,at[1]+dir.y*30];
              };
              // Straight terrain-draped corridors: instant and deterministic (the route planner can take minutes).
              const corridor=async(from:Point2,to:Point2)=>drapedLine(from,to,opsHeight);
              // Rendered ground height from the drawn terrain and pit shells (lowest hit = pit floor, not pre-mine ground).
              const groundRay=new THREE.Raycaster();
              const groundAt=(x:number,z:number)=>{
                groundRay.set(opsStage.localToWorld(new THREE.Vector3(x,20000,z)),new THREE.Vector3(0,-1,0));
                // The terrain has holes where the pits are; the pit shells fill them.
                const hits=groundRay.intersectObjects([...terrainMeshes,...pitSurfaces],false);
                if(!hits.length)return opsHeight(x,z);
                const lowest=hits.reduce((a,b)=>(b.point.y<a.point.y?b:a));
                return opsStage.worldToLocal(lowest.point.clone()).y;
              };
              // In-pit ramp from a dig point on the pit floor up to the road start, so trucks load inside the pit.
              const intoPit=(pit:typeof orePit,exit:Point2):THREE.Vector3[]=>{
                // Dig point: deep inside the pit (far from the crest, where benches bottom out) yet close to
                // this road's exit. Elongated, curved pits can have their centroid outside the outline.
                const xs=pit.ring.map(p=>p[0]),zs=pit.ring.map(p=>p[1]);
                const crestDistance=(p:Point2)=>{let best=Infinity;pit.ring.forEach((a,i)=>{const b=pit.ring[(i+1)%pit.ring.length],dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz||1)));best=Math.min(best,Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dz));});return best;};
                let dig:Point2|null=null,digScore=-Infinity;
                for(let x=Math.min(...xs);x<=Math.max(...xs);x+=25)for(let z=Math.min(...zs);z<=Math.max(...zs);z+=25){
                  const p:Point2=[x,z];
                  if(!inside(p,pit.ring))continue;
                  const score=crestDistance(p)-.25*Math.hypot(p[0]-exit[0],p[1]-exit[1]);
                  if(score>digScore){dig=p;digScore=score;}
                }
                if(!dig)return [];
                const digY=groundAt(dig[0],dig[1]);
                const exitY=groundAt(exit[0],exit[1]);
                const length=Math.hypot(exit[0]-dig[0],exit[1]-dig[1]);
                const steps=Math.max(2,Math.ceil(length/8));
                const ramp:THREE.Vector3[]=[];
                for(let i=0;i<=steps;i++){
                  const f=i/steps,x=dig[0]+(exit[0]-dig[0])*f,z=dig[1]+(exit[1]-dig[1])*f;
                  // A steady grade from floor to rim, never below the carved benches.
                  ramp.push(new THREE.Vector3(x,Math.max(digY+(exitY-digY)*f,groundAt(x,z)),z));
                }
                return ramp;
              };
              const rampAudit:Record<string,{rampM:number;descentM:number;digBelowGroundM:number}>={};
              const haulRoad=async(pit:typeof orePit,target:Point2,id:string)=>{
                const exit=pitExit(pit,target);
                const ramp=intoPit(pit,exit);
                if(ramp.length)rampAudit[id]={rampM:Math.round(ramp.slice(1).reduce((sum,point,index)=>sum+point.distanceTo(ramp[index]),0)),descentM:Math.round(ramp[ramp.length-1].y-ramp[0].y),digBelowGroundM:Math.round(opsHeight(ramp[0].x,ramp[0].z)-ramp[0].y)};
                host.dataset.opsRamps=JSON.stringify(rampAudit);
                const road=await corridor(exit,target);
                return ramp.length?[...ramp,...road.slice(1)]:road;
              };
              host.dataset.opsReplay='building';
              void (async()=>{
                try{
                  const oreRoute=generatedOre??await haulRoad(orePit,feedTarget,'ore');
                  let wasteRoute:THREE.Vector3[]|null=null;
                  if(wasteFacility&&wasteFacility.footprint.length){
                    const n=wasteFacility.footprint.length;
                    const target:Point2=[wasteFacility.footprint.reduce((sum,[px])=>sum+px,0)/n,wasteFacility.footprint.reduce((sum,[,pz])=>sum+pz,0)/n];
                    wasteRoute=await haulRoad(wastePit,target,'waste');
                  }
                  if(cancelled)return;
                  // Feed point → processing plant belt, in the replay's (stage) space, so the full ore chain is shown.
                  let conveyorPath:THREE.Vector3[]|undefined;
                  const infrastructure=developmentInfrastructure;
                  if(infrastructure&&Array.isArray(infrastructure.userData.flow)){
                    infrastructure.updateMatrixWorld(true);
                    conveyorPath=(infrastructure.userData.flow as THREE.Vector3[]).map(point=>opsStage.worldToLocal(infrastructure.localToWorld(point.clone())));
                  }
                  // Same naming rule as the pit callouts: the more northerly pit (smaller local z) is the North pit.
                  const pitName=(pit:typeof orePit)=>plannedPits.every(other=>other===pit||pit.centre[1]<=other.centre[1])?'North pit':'South pit';
                  const replay=new OpsReplay({oreHaul:oreRoute,wasteHaul:wasteRoute??undefined},{},conveyorPath,{oreHaul:pitName(orePit),wasteHaul:pitName(wastePit)});
                  opsStage.add(replay.root);
                  opsReplay=replay;
                  const shared=opsBridgeRef.current;
                  if(shared){shared.routeLengthM={...replay.routeLengthM};shared.routesReady=true;}
                  if(opsFramePending&&shared?.active)consumeCameraCommand({id:Date.now(),action:'opsOverview'});
                  host.dataset.opsReplay=`ready · ore ${Math.round(replay.routeLengthM.oreHaul??0)} m · waste ${Math.round(replay.routeLengthM.wasteHaul??0)} m · illustrative corridors`;
                }catch(error){host.dataset.opsReplay=`unavailable: ${error instanceof Error?error.message:String(error)}`;}
              })();
            }
            }catch(error){host.dataset.opsReplay=`setup failed: ${error instanceof Error?error.message:String(error)}`;}
            processMarker=new THREE.Mesh(new THREE.SphereGeometry(2,8,6),new THREE.MeshBasicMaterial({color:0xffb760}));plant.add(processMarker);
            // PaulSam separates mine-to-feed haulage from the downhill conveyor.
            // The road is a separate generated display corridor, not a reported
            // alignment. The conveyor remains tied to its approximate report map.
            // Ground-level receiving apron and internal pit ramps remain conceptual.
          }else{
            setHaulCount(0);setHaulStatus('ready');
            host.dataset.haulRouteStatus='no processing candidate; no pit-to-feed display route';
            host.dataset.haulTrucks='0';
            host.dataset.haulRoutes=JSON.stringify([{kind:host.dataset.haulRouteStatus,connectsToFeed:false,engineeringStatus:'not available'}]);
          }
          const pit = sitePlan.pits[0];
          lastMotionElapsed=clock.getElapsedTime();
          if (pit) {
            const bounds=new THREE.Box3();
            for(const p of sitePlan.pits)for(const [x,z] of p.ring)bounds.expandByPoint(new THREE.Vector3(x,p.surface-p.depth*.25,z));
            if(sitePlan.plant){const [x,z]=sitePlan.plant;const y=processPlant?.position.y??0;for(const sign of [-1,1])bounds.expandByPoint(new THREE.Vector3(x+sign*125,y,z+sign*125));}
            if(processPlant)bounds.expandByObject(processPlant);
            for(const f of campusFacilities)for(const [x,z] of f.footprint)bounds.expandByPoint(new THREE.Vector3(x,f.level,z));
            // Frame from the final complete footprint. Previously distance was
            // calculated before tailings, water and waste facilities were added,
            // leaving the lowland campus at the bottom edge of the overview.
            const size=bounds.getSize(new THREE.Vector3()),distance=Math.max(size.x,size.z)*1.5+500;
            bounds.getCenter(cameraShot.target);
            cameraShot.to.copy(cameraShot.target).add(new THREE.Vector3(distance*.8, distance*.85, distance*.18));
            cameraShot.from.copy(cameraShot.target).add(new THREE.Vector3(-distance, distance, distance*1.3));
            cameraShot.mid.copy(cameraShot.from).lerp(cameraShot.to, .5);
            cameraShot.targetMid.copy(cameraShot.target);
            cameraShot.drift.set(8, 3, 8);
            calloutsForProjection = [...sitePlan.pits].sort((a,b)=>a.centre[1]-b.centre[1]).map((p,i)=>({id:`pit-${i}`,label:i===0?'North pit · RF1 shell':'South pit · RF1 shell',detail:`${p.support.toLocaleString()} source bench cells · conceptual study`,x:28,y:30,tone:'#d46d37',anchor:threeOwnerLocalAnchor([p.centre[0],p.surface,p.centre[1]]),side:'right' as const,kind:'story' as const,occlusion:'scene' as const}));
            if(feedAnchor&&sitePlan.plant&&processPlant){
              calloutsForProjection.push({id:'development-feed',label:'Proposed feed apron',detail:'Near PaulSam candidate 2 · offset clear of concept pits',x:28,y:30,tone:'#a4c6ce',anchor:threeOwnerLocalAnchor(feedAnchor),kind:'story',occlusion:'scene'});
              const plantBounds=new THREE.Box3().setFromObject(processPlant);
              const plantTop=stage.worldToLocal(new THREE.Vector3((plantBounds.min.x+plantBounds.max.x)/2,plantBounds.max.y+12,(plantBounds.min.z+plantBounds.max.z)/2));
              calloutsForProjection.push({id:'development-plant',label:'Processing candidate',detail:'Option 2 · 250 × 250 m land allowance',x:28,y:30,tone:'#dca06b',anchor:threeOwnerLocalAnchor(plantTop),kind:'story',occlusion:'scene'});
            }
            for(const f of campusFacilities)calloutsForProjection.push({id:`facility-${f.id}`,label:({tailings:'Tailings cell',water:'Reclaim pond','raw-water':'Raw-water pond',waste:'Waste rock'}[f.id]),detail:'Illustrative placement',x:28,y:30,tone:f.id==='waste'?'#c4ad86':'#8eb9bd',anchor:threeOwnerLocalAnchor(f.anchor),kind:'story',occlusion:'scene'});
            siteOverviewCallouts = calloutsForProjection;
            // Site labels disappear when a nearer solid feature blocks the
            // world anchor. Exclude instanced grade blocks: they are not
            // architectural occluders and are costly to ray-test individually.
            calloutOccluders.length=0;
            stage.traverse(object=>{
              if(!(object instanceof THREE.Mesh)||object instanceof THREE.InstancedMesh)return;
              if(terrainMeshes.includes(object)||terrainOccluders.includes(object))return;
              const materials=Array.isArray(object.material)?object.material:[object.material];
              if(materials.some(material=>material.visible&&material.depthWrite&&material.opacity>.65))calloutOccluders.push(object);
            });
            host.dataset.calloutOccluders=String(calloutOccluders.length);
          }
        }

        stabilizeSceneMaterialAppearance(scene);
        const mineBlocksState=host.dataset.miningBlocksState;
        const mineBlocksMessage=mineBlocksState==='error'
          ? 'Mine-plan site ready · source block model unavailable'
          : mineBlocksState==='ready'
            ? `${Number(host.dataset.miningTargetsDisplayed??0).toLocaleString()} source block cells available in Mine Planning`
            : 'Mine-plan site ready · loading source block cells';
        setStatus(mode === 'mine_planning'
          ? mineBlocksState==='error'
            ? 'RF1 pit surfaces ready · source ore cells unavailable; choose Inspect to retry'
            : `${sitePlan?.pits.length ?? 0} RF1 optimized pit surfaces · conceptual planning model`
          : `${shownHoleCount} drillholes support ${sampled.length} ${resourceFocusLabel(activeFocus).toLowerCase()} blocks`);
        siteSceneReady=true;
        reportLoadState('ready', resources ? 'ready' : 'degraded', resources?.quality ?? assetQuality, mode==='mine_planning'?mineBlocksMessage:`${shownHoleCount} drillholes / ${sampled.length} blocks ready`);
      } else {
        stabilizeSceneMaterialAppearance(scene);
        setStatus(mode === 'metallurgy'
          ? 'Illustrative concentrator ready · testwork is separate evidence'
          : `${shownHoleCount} drillholes / ${shownDrillholes.length} intervals in Three.js`);
        reportLoadState('ready', resources ? 'ready' : 'degraded', resources?.quality ?? assetQuality, `${shownHoleCount} drillholes ready`);
      }

      if(mode==='mine_planning')stage.traverse(object=>{
        if(!(object instanceof THREE.Mesh)||pickables.includes(object))return;
        let parent:THREE.Object3D|null=object,plantPart=false;
        while(parent){if(parent.name==='conceptual-concentrator')plantPart=true;parent=parent.parent;}
        const pit=object.name==='Terraced conceptual excavation'||typeof object.userData.sourcePitSupport==='number';
        const ramp=object.name.startsWith('Illustrative internal pit access ramp');
        const target=object.name.startsWith('Target blocks');
        if(!plantPart&&!pit&&!ramp&&!target)return;
        object.userData.tooltipItems=[{title:object.name||(plantPart?'Processing plant equipment':'Mining concept'),rows:[target?'Above-threshold model cells explain the target; not ore reserves.':ramp?'Display-only circulation path inside the candidate shell; not a designed haul road or checked gradient.':pit?'Conceptual benched pit envelope; not an optimised or engineered excavation.':'Illustrative concentrator equipment; dimensions and capacity are conceptual.'],tone:'#dfa066'}];
        pickables.push(object);
      });
      if(mode==='mine_planning'){
        mineCampusReady=true;
        const pending=cameraCommandRef.current;
        if(pending&&!recoveryView&&['tailingsView','wasteView','campusView','plantDetail','siteServices','feedPoint','opsOverview','developmentOverview','sitePlan','siteOblique','northPit','southPit','revealPitBlocks'].includes(pending.action))consumeCameraCommand(pending);
        else if (!pending && !recoveryView && !userTookControl) consumeCameraCommand({id: -1, action: 'siteOblique'});
        if(recoveryView){
          const {pitBlockFocus, miningBeat: recoveredBeat} = recoveryView;
          if (pitBlockFocus !== undefined) activePitBlockFocusRef.current = pitBlockFocus;
          if (recoveredBeat !== undefined) {
            miningStoryOptions.current.beat = recoveredBeat;
            setMiningBeat(recoveredBeat);
          }
          // Mine-plan site construction can schedule view transitions while its
          // terrain and facilities are rebuilding. Reapply the captured pose
          // once those objects are ready, so recovery wins over stale commands.
          if(recoveryView.sitePlanView)updateMineOrientation('plan');
          cameraTween=null;
          camera.position.set(...recoveryView.position);
          controls.target.set(...recoveryView.target);
          camera.fov=recoveryView.fov;
          camera.updateProjectionMatrix();
          controls.update();
        }
      }
      if (mode === 'subsurface') {
        geologyModelReady = true;
        if (recoveryView) {
          const action: ThreeCameraCommand['action'] = recoveryView.geologyStage === 'plan'
            ? 'geologyPlan'
            : recoveryView.geologyStage === 'mapped-relief'
              ? 'geologyTilt'
              : 'geologyDepth';
          // Rebuild the saved geology stage after its geometry and layer state
          // exist, then restore the exact pre-loss camera. Stage actions can
          // author a transition camera, which must not replace the saved view.
          consumeCameraCommand({id: -1, action});
          cameraTween = null;
          camera.position.set(...recoveryView.position);
          controls.target.set(...recoveryView.target);
          camera.fov = recoveryView.fov;
          camera.updateProjectionMatrix();
          controls.update();
        } else if (cameraCommandRef.current && ['geologyPlan','geologyTilt','geologyDepth'].includes(cameraCommandRef.current.action)) {
          consumeCameraCommand(cameraCommandRef.current);
        }
      }
      // Keep the deck-owned recovery payload until the rebuilt scene and its
      // restored authored state have reached the ready sequence. If renderer
      // creation fails again, an in-place retry still receives the same view.
      if (recoveryView) onRecoveryViewChange?.(null);
      // Do not replace an authored scene command with the generic first-load
      // camera; a presentation shot must retain its own target and framing.
      if ((mode === 'mine_planning' || mode === 'metallurgy' || mode === 'subsurface' || mode === 'resource') && !userTookControl && !geologyPlan && !facilityFocused) {
        scheduleCameraTween(cameraShot.to.clone(), cameraShot.target.clone(), 2.2, cameraShot.fov);
      }
        const shouldUpgradeTerrain = !cancelled && (resources?.quality ?? assetQuality) === 'preview';
      if (shouldUpgradeTerrain) {
        const upgrade = async () => {
          if (cancelled) return;
          try {
            const upgradedResources = await applyTexturedTerrain('standard');
            if (cancelled || !upgradedResources) return;
            reportLoadState('ready', 'ready', 'standard', 'Standard terrain upgraded');
          } catch {
            if (cancelled) return;
            const retainedSurface = terrainMeshes.length > 0;
            const message = retainedSurface
              ? 'Higher-detail terrain unavailable; the current scene remains available.'
              : 'Higher-detail terrain upgrade failed; retry this scene to restore the surface.';
            setStatus(message);
            reportLoadState(retainedSurface ? 'ready' : 'error', retainedSurface ? 'degraded' : 'error', assetQuality, message);
          }
        };

        const requestIdle = window.requestIdleCallback;
        if (typeof requestIdle === 'function') {
          const idleId = requestIdle.call(window, () => void upgrade(), {timeout: 5000});
          cancelTerrainUpgrade = () => window.cancelIdleCallback?.(idleId);
        } else {
          const timer = globalThis.setTimeout(() => void upgrade(), 1800);
          cancelTerrainUpgrade = () => globalThis.clearTimeout(timer);
        }
      }
    };

    void build().catch((error) => {
      if (!cancelled) {
        const message = error instanceof Error ? error.message : 'Could not load geology scene';
        setStatus(message);
        reportLoadState('error', terrainResources ? 'ready' : 'error', assetQuality, message);
      }
    });

    let lastPickAt = -Infinity;
    let pickTimer: ReturnType<typeof setTimeout> | undefined;
    let selectionPointer: {x:number;y:number}|null = null;
    const pickAtPointer = (event: PointerEvent, select = false) => {
      if (!hostRef.current || !pickables.length) return;
      if (event.buttons || interacting || (!select && performance.now() - lastInteractionAt < 180)) {
        setHoverTooltip(null);
        return;
      }
      const now = performance.now();
      // Hover picking is throttled, but an intentional click/tap must never
      // be swallowed by a hover that landed just before pointer-up.
      if (!select && now - lastPickAt < 100) return;
      lastPickAt = now;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, geologyPlan ? planProjection : camera);
      const visiblePickables=pickables.filter(object=>{for(let p:THREE.Object3D|null=object;p;p=p.parent)if(!p.visible)return false;return true;});
      const hits=raycaster.intersectObjects(visiblePickables, false).filter(hit=>{
        const material=(hit.object as THREE.Mesh).material;
        const materials=Array.isArray(material)?material:[material];
        return !materials.every(m=>m&&m.opacity<.02)&&!materials.some(m=>m?.clippingPlanes?.some(p=>p.distanceToPoint(hit.point)<0));
      });
      const tooltipForHit=(hit:typeof hits[number])=>{
        const resourceBlocks=hit.object.userData?.resourceBlockSources as ResourceBlock[]|undefined;
        const resourceBlock=resourceBlocks?.[hit.instanceId??0];
        if(resourceBlock)return blockTooltip(resourceBlock);
        const items=hit.object.userData?.tooltipItems as DrillPickInfo[]|undefined;
        return items?.[hit.instanceId??0]??(items?.length===1?items[0]:undefined);
      };
      // Ignore outline segments with no inspector payload. For coplanar
      // surface polygons, prefer an intersected rock outcrop over the broad
      // Soil cover base so map clicks identify the visible specific unit.
      const candidates=hits.filter(hit=>Boolean(tooltipForHit(hit)));
      const surfaceHits=candidates.filter(hit=>geologySurface?.children.includes(hit.object));
      const firstSurfaceHit=surfaceHits[0];
      const rockHit=firstSurfaceHit?.object.userData.geologicUnit==='Soil cover'
        ?surfaceHits.filter(hit=>Number(hit.object.userData.surfacePickPriority)>0&&Math.abs(hit.distance-firstSurfaceHit.distance)<=.75)
          .sort((a,b)=>a.distance-b.distance)[0]
        :undefined;
      const hit=rockHit??candidates[0];
      const tooltip=hit?tooltipForHit(hit):undefined;

      if (!hit || !tooltip) {
        renderer.domElement.classList.remove('is-picking');
        setHoverTooltip(null);
        if (select && mode === 'mine_planning') setSelectedBlockTooltip(null);
        return;
      }

      renderer.domElement.classList.add('is-picking');
      if (select && mode === 'drillholes' && hit.object.userData.isDrillCollar) {
        setJourneyHole(tooltip.title);
        setMotionPaused(false);
        journeyCommand.current?.(tooltip.title);
        window.dispatchEvent(new Event('tanga:manual-exploration'));
      }
      if (select && mode === 'subsurface' && geologySurface?.children.includes(hit.object) && tooltip) {
        mappedReliefAnchor = hit.point.clone();
        onSelectGeologyUnitRef.current?.(tooltip);
        window.dispatchEvent(new Event('tanga:manual-exploration'));
      }
      if (select && mode === 'resource') {
        const resourceBlocks=hit.object.userData?.resourceBlockSources as ResourceBlock[]|undefined;
        const resourceBlock=resourceBlocks?.[hit.instanceId??0];
        if(resourceBlock){
          const gradeKey=tgcGradeBin(resourceBlock.carbon).key;
          setLockedGrade(current=>current===gradeKey?null:gradeKey);
          window.dispatchEvent(new Event('tanga:manual-exploration'));
        }
      }
      const nextTooltip = {
        x: clamp(event.clientX - rect.left + 16, 14, rect.width - 276),
        y: clamp(event.clientY - rect.top + 16, 76, rect.height - 156),
        title: tooltip.title,
        rows: tooltip.rows,
        tone: tooltip.tone,
      };
      setHoverTooltip(nextTooltip);
      if (select && mode === 'mine_planning') {
        const resourceBlocks=hit.object.userData?.resourceBlockSources as ResourceBlock[]|undefined;
        setSelectedBlockTooltip(resourceBlocks?.[hit.instanceId??0] ? nextTooltip : null);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      clearTimeout(pickTimer);
      if (event.buttons || interacting) {
        if (selectionPointer && Math.hypot(event.clientX - selectionPointer.x, event.clientY - selectionPointer.y) >= 5) {
          setSelectedBlockTooltip(null);
        }
        setHoverTooltip(null);
        return;
      }
      // Only intersect the dense geology/instanced drills once the pointer
      // settles. Continuous mouse movement must stay available to navigation.
      pickTimer = setTimeout(() => pickAtPointer(event), 120);
    };

    const onPointerLeave = (event: PointerEvent) => {
      clearTimeout(pickTimer);
      selectionPointer = null;
      if (event.buttons && mode === 'mine_planning') setSelectedBlockTooltip(null);
      renderer.domElement.classList.remove('is-picking', 'is-interacting');
      setHoverTooltip(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      selectionPointer = event.button === 0 ? {x:event.clientX,y:event.clientY} : null;
    };
    const onPointerUp = (event: PointerEvent) => {
      const start=selectionPointer;selectionPointer=null;
      if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)<5){
        // OrbitControls handles pointer-up on the same canvas and may still
        // report an active gesture during this listener. Pick after it ends.
        const selectionEvent={clientX:event.clientX,clientY:event.clientY,buttons:0} as PointerEvent;
        window.setTimeout(()=>{if(!cancelled)pickAtPointer(selectionEvent,true);},0);
      }
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // Direct ACES render: preserve readable colours without a second scene
    // pass plus full-screen bloom on every drag/zoom frame.

    const resize = () => {
      if (!hostRef.current) return;
      const w = hostRef.current.clientWidth;
      const h = hostRef.current.clientHeight;
      if (!w || !h) return;
      camera.aspect = w / h;
      if(mode==='metallurgy')camera.setViewOffset(w,h,Math.min(200,w*.16),0,w,h);
      camera.updateProjectionMatrix();
      const renderScale = sizePresentationRenderer(renderer, w, h, window.devicePixelRatio || 1, lowPower ? 1 : 1.25);
      postStack?.setSize(w, h, renderScale);
      host.dataset.renderScale = renderScale.toFixed(2);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let frame = 0;
    let lastControlsElapsed=0;
    let lastProjectionTick = -1;
    let lastFrameAt = performance.now();
    const ease = cameraEase;
    const onVisibilityChange=()=>{
      lastMotionElapsed=clock.getElapsedTime();
      lastFrameAt=performance.now();
      // Scene animations are also presenter-triggered in Explore mode; only an
      // explicit pause, reduced-motion preference or hidden tab stops them.
      const paused=presentationOptions.current.motionPaused||reducedMotion.matches||document.hidden;
      host.dataset.haulMotion=paused?'paused':'playing';
    };
    document.addEventListener('visibilitychange',onVisibilityChange);
    const cameraPath = new THREE.CatmullRomCurve3([cameraShot.from, cameraShot.mid, cameraShot.to], false, 'catmullrom', 0.32);
    const targetPath = new THREE.CatmullRomCurve3([DEFAULT_CAMERA_TARGET.clone(), cameraShot.targetMid, cameraShot.target], false, 'catmullrom', 0.32);
    // Cinema chapter 06 hotspots: the largest mapped rock units, each anchored at a point inside the unit.
    // Units are georeferenced raster masks on one shared draped grid, so the anchor comes from the mask:
    // the opaque pixel nearest the opaque-pixel mean, mapped through UV to the nearest grid vertex.
    const CINEMA_GEOLOGY_UNIT_LIMIT = 4;
    const CINEMA_MASK_SAMPLE_PX = 160;
    let cinemaGeologyAnchors: ThreeCallout[] | null = null;
    const maskAnchor = (mesh: THREE.Mesh) => {
      const image = (mesh.material as THREE.MeshBasicMaterial).map?.image as CanvasImageSource & {width?: number; height?: number} | undefined;
      if (!image?.width || !image.height) return null;
      const w = CINEMA_MASK_SAMPLE_PX, h = Math.max(1, Math.round(CINEMA_MASK_SAMPLE_PX * image.height / image.width));
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      const context = canvas.getContext('2d', {willReadFrequently: true});
      if (!context) return null;
      context.drawImage(image, 0, 0, w, h);
      let data: Uint8ClampedArray;
      try { data = context.getImageData(0, 0, w, h).data; } catch { return null; }
      let sumX = 0, sumY = 0, area = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 60) { sumX += x; sumY += y; area++; }
      if (!area) return null;
      const meanX = sumX / area, meanY = sumY / area;
      let bestX = 0, bestY = 0, bestDistance = Infinity;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] <= 60) continue;
        const distance = (x - meanX) ** 2 + (y - meanY) ** 2;
        if (distance < bestDistance) { bestDistance = distance; bestX = x; bestY = y; }
      }
      const u = (bestX + .5) / w, v = 1 - (bestY + .5) / h;
      const uvs = mesh.geometry.getAttribute('uv'), positions = mesh.geometry.getAttribute('position');
      if (!uvs || !positions) return null;
      let vertex = 0, vertexDistance = Infinity;
      for (let i = 0; i < uvs.count; i++) {
        const distance = (uvs.getX(i) - u) ** 2 + (uvs.getY(i) - v) ** 2;
        if (distance < vertexDistance) { vertexDistance = distance; vertex = i; }
      }
      return {area, point: mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(positions, vertex))};
    };
    const cinemaGeologyHotspots = (): ThreeCallout[] => {
      if (cinemaGeologyAnchors) return cinemaGeologyAnchors;
      if (!geologySurface || !geologySurface.children.length) return [];
      stage.updateMatrixWorld(true);
      const units: Array<{unit: string; area: number; point: THREE.Vector3}> = [];
      for (const object of geologySurface.children) {
        if (!(object instanceof THREE.Mesh) || !object.userData.geologyRasterLayer) continue;
        const unit = String(object.userData.geologicUnit ?? '');
        if (!unit || unit === 'Soil cover') continue;
        const anchor = maskAnchor(object);
        if (!anchor) return []; // mask still loading; retry on a later projection
        units.push({unit, ...anchor});
      }
      if (!units.length) return [];
      cinemaGeologyAnchors = units.sort((x, y) => y.area - x.area).slice(0, CINEMA_GEOLOGY_UNIT_LIMIT).map(({unit, point}) => {
        const tone = MAPPED_SURFACE_UNITS.find(entry => entry.label === unit)?.color ?? '#d8d8e1';
        return {id: `unit-${unit}`, label: unit, detail: 'Mapped surface unit · approximate map registration', x: 50, y: 50, tone,
          anchor: threeOwnerLocalAnchor(stage.worldToLocal(point)), side: 'right' as const, kind: 'story' as const, occlusion: 'scene' as const} as ThreeCallout;
      });
      return cinemaGeologyAnchors;
    };
    const projectCallouts = () => {
      if (!hostRef.current || cancelled) return;
      const width = hostRef.current.clientWidth;
      const height = hostRef.current.clientHeight;
      if (!width || !height) return;

      stage.updateMatrixWorld(true);

      const density = labelDensityRef.current;
      // Cinema, chapter 06: the draped geology map gets rock-unit hotspots instead of the (hidden) 3D labels.
      const cinemaGeologyUnits = cinematicRef.current && mode === 'subsurface' && (geologyPlan || geologyOblique) ? cinemaGeologyHotspots() : [];
      const projectionSource = cinemaGeologyUnits.length ? cinemaGeologyUnits : calloutsForProjection;
      if (density === 'off' || (!cinemaGeologyUnits.length && (geologyPlan || geologyOblique)) || (mode==='mine_planning'&&!layerSettingsRef.current.context.visible)) {
        setProjectedFrame({width, height, items: []});
        return;
      }

      // Project every anchor first, then let the declutter pass decide which
      // labels actually fit. Anchoring alone is what makes the reference decks
      // read well; placing without collision checks is what makes their
      // busiest slides unreadable.
      // Trim to the tier's budget before placing, so the declutter pass is not
      // spending space on labels we would immediately discard.
      const interceptBudget = INTERCEPT_LABEL_BUDGET[density] ?? 0;
      let interceptsTaken = 0;
      let keyLabelsTaken = 0;
      const visible = projectionSource.filter((callout) => {
        if (mode === 'resource' && callout.id === 'grade') {
          const blocks = layerSettingsRef.current.blocks;
          if (resourceTargetGrade === undefined || resourceCutoffRef.current > resourceTargetGrade || !blocks.visible || blocks.opacity <= .01) return false;
        }
        if(callout.id.startsWith('section-end-')&&!inspectionActiveRef.current&&!detailOptions.current.sectionEnabled)return false;
        // In key mode, story labels explain the model; detailed intercepts
        // remain available in the explicit All labels tier.
        if(density==='key'&&mode==='mine_planning'&&!facilityFocused){
          if(!['pit-0','pit-1','development-feed','development-plant'].includes(callout.id))return false;
        }
        if(density==='key'&&mode==='drillholes'){
          return host.dataset.drillCutaway !== 'open' && callout.id === 'collars';
        }
        if(density==='key'&&mode==='resource'){
          if(callout.kind==='intercept'||keyLabelsTaken>=2)return false;
          keyLabelsTaken++;return true;
        }
        if(density==='key'&&callout.id.startsWith('plant-')) {
          // A selected process gets its own annotation even when it is not one
          // of the three overview waypoints. In the whole-campus view, retain
          // only the feed / testwork / product markers as a compact sequence.
          const selectedProcess=detailOptions.current.plantProcess;
          if(selectedProcess!=='all')return callout.id===`plant-${selectedProcess}`;
          if(!['plant-feed','plant-flotation','plant-product'].includes(callout.id))return false;
          if(keyLabelsTaken>=3)return false;
          keyLabelsTaken++;return true;
        }
        if (callout.kind !== 'intercept') return true;
        if (interceptsTaken >= interceptBudget) return false;
        interceptsTaken += 1;
        return true;
      });

      const candidates: LabelCandidate[] = [];
      const byId = new Map<string, {callout: ThreeCallout; anchorPixelX: number; anchorPixelY: number}>();
      const activeOccluders=calloutOccluders.filter(object=>{
        let parent:THREE.Object3D|null=object;
        while(parent){if(!parent.visible)return false;parent=parent.parent;}
        const materials=Array.isArray((object as THREE.Mesh).material)?(object as THREE.Mesh).material as THREE.Material[]:[(object as THREE.Mesh).material as THREE.Material];
        return materials.some(material=>material.visible&&material.depthWrite&&material.opacity>.65);
      });
      const cameraWorld=camera.getWorldPosition(new THREE.Vector3());
      const cameraForward=camera.getWorldDirection(new THREE.Vector3());

      visible.forEach((callout) => {
        const anchor = calloutAnchorOverrides.get(callout.id) ?? callout.anchor;
        if (!anchor) return;
        let owner:THREE.Object3D|null=anchor.owner==='scene-stage'?stage:calloutObjects.get(callout.id)??null;
        if (!owner) return;
        while(owner){if(!owner.visible)return;owner=owner.parent;}
        const anchorOwner=anchor.owner==='scene-stage'?stage:calloutObjects.get(callout.id);
        if(!anchorOwner)return;
        const anchorWorld = new THREE.Vector3(...anchor.coordinates);
        anchorOwner.localToWorld(anchorWorld);
        if (mode === 'resource' && callout.id === 'grade' && renderer.clippingPlanes.some(plane => plane.distanceToPoint(anchorWorld) < 0)) return;
        // A point behind a perspective camera can still project to an in-range
        // depth value with inverted screen coordinates. Reject it in world
        // space before NDC clipping so labels never jump across the canvas.
        if(anchorWorld.clone().sub(cameraWorld).dot(cameraForward)<=0)return;
        const projected = anchorWorld.project(camera);
        const rawAnchorX = (projected.x * 0.5 + 0.5) * width;
        const rawAnchorY = (-projected.y * 0.5 + 0.5) * height;
        if (
          !Number.isFinite(rawAnchorX) ||
          !Number.isFinite(rawAnchorY) ||
          projected.z < -1 ||
          projected.z > 1 ||
          rawAnchorX < 0 ||
          rawAnchorX > width ||
          rawAnchorY < 0 ||
          rawAnchorY > height
        ) {
          return;
        }
        // Ordinary scene labels stay tied to visible geometry. Detail views
        // that deliberately name equipment through a roof mark those labels
        // `xray`; focus state alone does not disable occlusion for every label.
        // Cinema hotspots mark a feature even from a low raking camera that puts it just behind a rim.
        const cinemaHotspot=cinematicRef.current;
        if(!cinemaHotspot&&callout.occlusion==='scene'&&activeOccluders.length){
          // Cast only to a point just short of the feature. The small tolerance
          // keeps a label attached to its own surface while hiding it behind a
          // nearer ridge, pit wall, or building during orbit and zoom.
          const toAnchor=anchorWorld.clone().sub(cameraWorld);
          const anchorDistance=toAnchor.length();
          const tolerance=Math.max(8,anchorDistance*.002);
          if(anchorDistance>tolerance){
            calloutRaycaster.set(cameraWorld,toAnchor.normalize());
            calloutRaycaster.near=.1;
            calloutRaycaster.far=anchorDistance-tolerance;
            if(calloutRaycaster.intersectObjects(activeOccluders,false).length)return;
          }
        }
        if(!cinemaHotspot&&callout.occlusion==='scene'&&terrainResources&&layerSettingsRef.current.terrain.visible&&terrainSurfaceMaterials.some(material=>material.visible&&material.opacity>.65)){
          // Terrain is checked against the same registered elevation samples
          // used to build the visible surface. This avoids triangle-scanning a
          // 512² mesh on every camera update while keeping ridge occlusion live.
          const cameraLocal=stage.worldToLocal(cameraWorld.clone());
          const anchorLocal=stage.worldToLocal(anchorWorld.clone());
          const distance=Math.hypot(anchorLocal.x-cameraLocal.x,anchorLocal.z-cameraLocal.z);
          const steps=Math.min(96,Math.max(4,Math.ceil(distance/55)));
          for(let i=2;i<steps-1;i++){
            const t=i/steps;
            const x=THREE.MathUtils.lerp(cameraLocal.x,anchorLocal.x,t);
            const z=THREE.MathUtils.lerp(cameraLocal.z,anchorLocal.z,t);
            const lineY=THREE.MathUtils.lerp(cameraLocal.y,anchorLocal.y,t);
            if(lineY<terrainSurfaceY(terrainResources,x,-z)-2)return;
          }
        }

        const anchorPixelX = rawAnchorX;
        const anchorPixelY = rawAnchorY;
        const isIntercept = callout.kind === 'intercept';
        const compactMineTag = mode === 'mine_planning' && density === 'key';
        const compactPlantTag = compactMineTag && callout.id.startsWith('plant-') && detailOptions.current.plantProcess === 'all';
        const indexedMineTag = compactMineTag && MINE_SITE_CALLOUT_INDEX[callout.id] !== undefined;
        const projectedCallout = compactPlantTag ? {...callout, compact: true, plantTag: true} : compactMineTag ? {...callout, compact: true} : callout;
        const size = isIntercept ? INTERCEPT_LABEL_SIZE : compactPlantTag ? {width: 152, height: 34} : indexedMineTag ? {width: 144, height: 40} : compactMineTag ? {width: 188, height: 72} : STORY_LABEL_SIZE;

        byId.set(callout.id, {callout: projectedCallout, anchorPixelX, anchorPixelY});
        candidates.push({
          id: callout.id,
          anchorPx: {x: anchorPixelX, y: anchorPixelY},
          width: size.width,
          height: size.height,
          // Story narration outranks every derived label, so the authored
          // point of the slide is never crowded out by a drill result.
          priority: isIntercept ? (callout.priority ?? 0) : 10_000,
        });
      });

      // The canvas host can be wider than the window, so placing against its
      // own size alone would push labels past the right edge of the screen.
      // Confine them to the part of the host the viewer can actually see.
      const stageBounds = visibleStage(hostRef.current, width, height);

      const keepOutRects=chromeKeepOutRects(hostRef.current,width,height);
      const lockedGrade = mode === 'resource' ? byId.get('grade') : undefined;
      if (lockedGrade) {
        keepOutRects.push({x: lockedGrade.anchorPixelX - 14, y: lockedGrade.anchorPixelY - 14, width: 28, height: 28});
      }
      if(mode==='mine_planning'&&facilityFocused&&processPlant&&density==='key'){
        // Keep the actual process equipment readable. Leaders retain their
        // projected anchors while boxes fan onto the surrounding free space.
        const areas=processPlant.userData.processStages as Array<{point:[number,number,number]}>|undefined;
        const pixels=(areas??[]).map(area=>processPlant!.localToWorld(new THREE.Vector3(...area.point)).project(camera)).filter(p=>p.z>=-1&&p.z<=1);
        if(pixels.length){
          const xs=pixels.map(p=>(p.x*.5+.5)*width),ys=pixels.map(p=>(-.5*p.y+.5)*height);
          keepOutRects.push({x:Math.min(...xs)-55,y:Math.min(...ys)-45,width:Math.max(...xs)-Math.min(...xs)+110,height:Math.max(...ys)-Math.min(...ys)+90});
        }
      }
      const {placed} = placeLabels(candidates, stageBounds, {
        padding: 10,
        keepOutRects,
        offsetDistances:mode==='mine_planning'&&facilityFocused?[90,160,240,340,460,600]:undefined,
      });

      const items: ProjectedThreeCallout[] = [];

      for (const label of placed) {
        const entry = byId.get(label.id);
        if (!entry) continue;

        items.push({
          ...entry.callout,
          side: label.side,
          anchorPixelX: entry.anchorPixelX,
          anchorPixelY: entry.anchorPixelY,
          boxPixelX: label.boxPx.x,
          boxPixelY: label.boxPx.y,
        });
      }

      setProjectedFrame({width, height, items});
    };
    const projectToScreen = (point: THREE.Vector3, width: number, height: number) => {
      const cameraWorld=camera.getWorldPosition(new THREE.Vector3());
      const cameraForward=camera.getWorldDirection(new THREE.Vector3());
      if(point.clone().sub(cameraWorld).dot(cameraForward)<=0)return null;
      const projected = point.clone().project(camera);
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y) || !Number.isFinite(projected.z)) return null;
      if (projected.z < -1 || projected.z > 1) return null;
      return {
        x: (projected.x * 0.5 + 0.5) * width,
        y: (-projected.y * 0.5 + 0.5) * height,
      };
    };
    const updateNavInstruments = () => {
      if (!hostRef.current || cancelled) return;
      const width = hostRef.current.clientWidth;
      const height = hostRef.current.clientHeight;
      if (!width || !height) return;

      stage.updateMatrixWorld(true);
      const baseWorld = controls.target.clone();
      const sampleMeters = Math.max(1, Math.min(20, camera.position.distanceTo(controls.target) * .01));
      const northDirection = new THREE.Vector3(0, 0, -1).transformDirection(stage.matrixWorld);
      const groundNormal = new THREE.Vector3(0, 1, 0).transformDirection(stage.matrixWorld);
      const screenRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).projectOnPlane(groundNormal).normalize();
      const northWorld = baseWorld.clone().addScaledVector(northDirection, sampleMeters);
      const eastWorld = baseWorld.clone().addScaledVector(screenRight, sampleMeters);

      const baseScreen = projectToScreen(baseWorld, width, height);
      const northScreen = projectToScreen(northWorld, width, height);
      const eastScreen = projectToScreen(eastWorld, width, height);
      let northAngleDeg = 0;

      if (baseScreen && northScreen) {
        northAngleDeg = normalizeDegrees(
          THREE.MathUtils.radToDeg(Math.atan2(northScreen.x - baseScreen.x, baseScreen.y - northScreen.y))
        );
      } else {
        const viewDirection = controls.target.clone().sub(camera.position);
        northAngleDeg = normalizeDegrees(THREE.MathUtils.radToDeg(Math.atan2(viewDirection.x, -viewDirection.z)));
      }
      if(mode==='mine_planning'&&sitePlanView) northAngleDeg=0;

      let scaleLabel = DEFAULT_NAV_INSTRUMENT.scaleLabel;
      let scaleWidth = DEFAULT_NAV_INSTRUMENT.scaleWidth;
      let scaleDetail = DEFAULT_NAV_INSTRUMENT.scaleDetail;

      if (baseScreen && eastScreen) {
        const samplePixels = Math.hypot(eastScreen.x - baseScreen.x, eastScreen.y - baseScreen.y);
        const pixelsPerMeter = samplePixels / sampleMeters;
        if (Number.isFinite(pixelsPerMeter) && pixelsPerMeter > 0.0001) {
          const targetMeters = 118 / pixelsPerMeter;
          const niceMeters = NICE_SCALE_METERS.reduce((best, value) => (
            Math.abs(value - targetMeters) < Math.abs(best - targetMeters) ? value : best
          ), NICE_SCALE_METERS[0]);
          scaleLabel = formatScaleMeters(niceMeters);
          scaleWidth = niceMeters * pixelsPerMeter;
          scaleDetail = 'local scale at camera focus';
        }
      }

      setNavInstrument((current) => {
        const next = {
          northAngleDeg: Math.round(northAngleDeg),
          scaleLabel,
          scaleWidth: Math.round(scaleWidth),
          scaleDetail,
        };
        if (
          Math.abs(current.northAngleDeg - next.northAngleDeg) < 1 &&
          Math.abs(current.scaleWidth - next.scaleWidth) < 2 &&
          current.scaleLabel === next.scaleLabel &&
          current.scaleDetail === next.scaleDetail
        ) {
          return current;
        }
        return next;
      });
    };
    // Objects are tagged as they are built, so apply the current layer state
    // once construction is done — a scene rebuilt mid-presentation must come
    // back with whatever the presenter had switched off.
    applyDeckLayers(stage, layerSettingsRef.current);
    // This first pass protects anything already present; build() reapplies the
    // rule after its asynchronously loaded scene objects have been added.
    stabilizeSceneMaterialAppearance(scene);
    projectCalloutsRef.current = projectCallouts;
    projectCallouts();
    updateNavInstruments();

    // Cinema camera drift: a slow, render-only orbit and push-in once a shot has landed.
    // Applied after controls.update() and undone after rendering, so OrbitControls state never drifts.
    const CINEMA_DRIFT_YAW = THREE.MathUtils.degToRad(4);
    const CINEMA_DRIFT_PUSH = .035;
    const CINEMA_DRIFT_IDLE_MS = 6000;
    const driftUp = new THREE.Vector3(0, 1, 0), driftOffset = new THREE.Vector3(), driftRestore = new THREE.Vector3();
    let driftWeight = 0, driftTime = 0, lastDriftElapsed = 0;
    const animate = () => {
      if (cancelled) return;
      if(document.hidden){lastMotionElapsed=clock.getElapsedTime();lastFrameAt=performance.now();host.dataset.haulMotion='paused';frame=requestAnimationFrame(animate);return;}
      const elapsed = clock.getElapsedTime();
      // Measure frame time for diagnostics, but never change render quality
      // based on camera movement or frame time.
      const frameNow=performance.now(),frameMs=frameNow-lastFrameAt;lastFrameAt=frameNow;
      const detail=detailOptions.current;
      if(mode==='subsurface'){
        stage.updateMatrixWorld(true);
        sectionPlane.set(new THREE.Vector3(0,0,1),2900-detail.sectionPosition*55).applyMatrix4(stage.matrixWorld);
        renderer.clippingPlanes=detail.sectionEnabled?sectionPlanes:[];
        host.dataset.section=detail.sectionEnabled?String(detail.sectionPosition):'off';
        const separate=explodedRef.current&&!detail.sectionEnabled;
        if(detail.sectionEnabled)separation=0;
        if(reducedMotion.matches)separation=separate?1:0;
        else if(!presentationOptions.current.motionPaused&&!document.hidden)separation+=(Number(separate)-separation)*.065;
        if(Math.abs(separation-Number(separate))<.001)separation=Number(separate);
        geologyMeshes.forEach((mesh,i)=>{mesh.visible=layerSettingsRef.current.blocks.visible&&(!detail.hostOnly||mesh.name.includes('GRSC'));mesh.position.y=separation*i*85;});
        host.dataset.geologySeparation=separation.toFixed(3);
      }else if(mode==='resource'){
        stage.updateMatrixWorld(true);
        const bounds=resourceSectionBoundsRef.current;
        const fraction=detail.resourceSectionPosition/100;
        const cutZ=bounds?bounds[1]-(bounds[1]-bounds[0])*fraction:0;
        // Clip terrain and model with the same world-space plane so the sweep
        // reads as one section through the supplied resource scene.
        sectionPlane.set(new THREE.Vector3(0,0,1),-cutZ).applyMatrix4(stage.matrixWorld);
        renderer.clippingPlanes=detail.resourceSectionEnabled?sectionPlanes:[];
        host.dataset.section=detail.resourceSectionEnabled?String(detail.resourceSectionPosition):'off';
      }else{
        renderer.clippingPlanes=[];
        delete host.dataset.section;
      }
      const plantMotionDelta=Math.min(.1,Math.max(0,elapsed-lastMotionElapsed));
      const targetRoofProgress=detail.plantCutaway?1:0;
      const plantMotionPaused=presentationOptions.current.motionPaused||document.hidden;
      if(reducedMotion.matches)plantRoofProgress=targetRoofProgress;
      else if(!plantMotionPaused)plantRoofProgress=THREE.MathUtils.damp(plantRoofProgress,targetRoofProgress,5,plantMotionDelta);
      if(processPlant&&plantDetailKey!==`${detail.plantCutaway}:${detail.plantProcess}`){
        plantDetailKey=`${detail.plantCutaway}:${detail.plantProcess}`;
        const processNames:Record<string,RegExp>={
          liberate:/Milling|Crushing|Feed|ROM|hopper/i,
          separate:/Flotation/i,
          thickening:/Thickener|Reclaim|water/i,
          dewater:/Dewatering|Filter|product|Packaged/i,
          feed:/Milling|Crushing|Feed|ROM|hopper/i,
          milling:/Milling|Cyclone/i,
          flotation:/Flotation/i,
          product:/Product|Filter|Packaged|Silo/i,
        };
        processPlant.traverse(object=>{
          if(!(object instanceof THREE.Mesh))return;
          const material=object.material;
          if(material instanceof THREE.MeshStandardMaterial){
            if(!object.userData.detailMaterial){object.material=material.clone();object.userData.detailMaterial=true;}
            const own=object.material as THREE.MeshStandardMaterial;
            own.emissive.setHex(processNames[detail.plantProcess]?.test(object.name)?0x9b4317:0x000000);
            own.emissiveIntensity=.6;
          }
        });
        host.dataset.plantProcess=detail.plantProcess;
      }
      plantRoofMeshes.forEach(roof=>{
        const open=detail.plantCutaway&&plantRoofMatchesFocus(detail.plantProcess,roof.userData.plantStage)?plantRoofProgress:0;
        const slideSign=Number(roof.userData.roofSlideSign??0);
        roof.position.y=Number(roof.userData.roofBaseY??roof.position.y)+Math.abs(slideSign)*4*open;
        roof.position.z=Number(roof.userData.roofBaseZ??roof.position.z)+slideSign*22*open;
        if(!roof.userData.roofMaterialClones){
          const materials=Array.isArray(roof.material)?roof.material:[roof.material];
          roof.userData.roofBaseOpacities=materials.map(material=>material.opacity);
          // The process-focus pass already gives standard meshes their own
          // material. Reuse that copy so the animated opacity does not replace
          // and leak a second clone every time a roof first opens.
          if(!roof.userData.detailMaterial){
            const clones=materials.map(material=>material.clone());
            roof.material=Array.isArray(roof.material)?clones:clones[0];
          }
          roof.userData.roofMaterialClones=true;
        }
        const materials=Array.isArray(roof.material)?roof.material:[roof.material];
        const baseOpacities=roof.userData.roofBaseOpacities as number[];
        materials.forEach((material,index)=>{
          material.opacity=THREE.MathUtils.lerp(baseOpacities[index]??1,slideSign===0?.14:.35,open);
          const transparent=material.opacity<.999;
          if(material.transparent!==transparent){material.transparent=transparent;material.needsUpdate=true;}
          material.depthWrite=material.opacity>.55;
        });
      });
      host.dataset.plantCutaway=String(plantRoofProgress>.98);
      host.dataset.plantCutawayProgress=plantRoofProgress.toFixed(3);
      host.dataset.plantRoofMotion=reducedMotion.matches?'reduced':plantMotionPaused?'paused':'animated';
      // Keep the shared animation clock running for explicit scene reveals in
      // both Story and Explore modes; this clock also drives the mine sequence
      // and the recorded drillhole journey.
      const paused=presentationOptions.current.motionPaused||reducedMotion.matches||document.hidden;
      displayReveal.update(paused?0:elapsed-lastMotionElapsed,reducedMotion.matches);
      renderer.localClippingEnabled=true;
      if(!paused)motionTime+=Math.min(.5,elapsed-lastMotionElapsed);
      const drillReveal=resourceDrillRevealAnimationRef.current;
      if(mode==='resource'&&drillReveal.active){
        if(!paused)drillReveal.elapsed+=Math.max(0,elapsed-lastMotionElapsed);
        const progress=reducedMotion.matches?1:Math.min(1,drillReveal.elapsed/3.6);
        const revealedSegments=Math.floor(resourceDrillRevealSegmentCountRef.current*progress);
        resourceDrillRevealMeshesRef.current.forEach(({mesh,revealRanks})=>{
          let low=0,high=revealRanks.length;
          while(low<high){const middle=(low+high)>>>1;if(revealRanks[middle]<revealedSegments)low=middle+1;else high=middle;}
          mesh.count=low;
        });
        resourceDrillRevealProgressRef.current=progress;
        host.dataset.resourceDrillReveal=progress.toFixed(2);
        if(progress>=1)drillReveal.active=false;
      }
      journeyUpdate?.(motionTime);
      lastMotionElapsed=elapsed;
      host.dataset.haulMotion=paused?'paused':'playing';
      const story=miningStoryOptions.current;
      if(story.replay!==consumedReplay){consumedReplay=story.replay;storyMotionStart=motionTime;lastStoryBeat=-1;}
      const storyAge=Math.max(0,motionTime-storyMotionStart);
      const beat=story.playing?(reducedMotion.matches?3:Math.min(3,Math.floor(storyAge/4))):story.beat;
      // Open the terrain and reveal its continuous pit faces as one scene
      // state. Cutting the terrain before the pit opacity fade completed left
      // a visible void around the benches during the mine-planning transition.
      const mineSequenceProgress=THREE.MathUtils.clamp(presentationOptions.current.mineSequence/12,0,1);
      const mineSequenceDriven=presentationOptions.current.mineSequenceActive;
      const pitConceptVisible = mode === 'mine_planning'
        && (mineSequenceDriven ? mineSequenceProgress>=.12 : beat >= 2 || terrainCompareRef.current.enabled)
        && layerSettingsRef.current.context.visible
        && layerSettingsRef.current.context.opacity > .001;
      if(mode==='mine_planning'){
        for(const mesh of [...terrainMeshes,...terrainOccluders])showConceptTerrain(mesh.geometry,pitConceptVisible);
        host.dataset.pitTerrainCutActive=String(pitConceptVisible);
        if(beat!==lastStoryBeat){lastStoryBeat=beat;setMiningBeat(beat);}
        host.dataset.miningBeat=String(beat);
        evidenceGroup.visible=(!facilityFocused||beat<3)&&story.holes&&layerSettingsRef.current.context.visible;
        evidenceLines.forEach(line=>{const count=line.geometry.getAttribute('position').count;line.geometry.setDrawRange(0,beat===0&&story.playing&&!reducedMotion.matches?Math.floor(Math.min(1,storyAge/2.5)*count/2)*2:count);});
        const showOperations=mineSequenceDriven?mineSequenceProgress>=.5:beat>=3;
        if(processPlant)processPlant.visible=showOperations&&layerSettingsRef.current.context.visible;
        if(developmentInfrastructure)developmentInfrastructure.visible=showOperations&&layerSettingsRef.current.context.visible;
        if(siteCampus)siteCampus.visible=showOperations&&layerSettingsRef.current.context.visible;
        const restoration = mineSequenceDriven ? THREE.MathUtils.smoothstep(mineSequenceProgress, .75, 1) : 0;
        sequenceOutlines.forEach(rings=>rings.forEach((ring,index)=>{
          const reveal=mineSequenceDriven?THREE.MathUtils.clamp((mineSequenceProgress-(.18+index*.1))/.13,0,1):0;
          const material=ring.material as THREE.LineBasicMaterial;
          material.opacity=reveal*.74*(1-restoration);
          ring.visible=material.opacity>.01&&layerSettingsRef.current.context.visible;
        }));
        if (restoration !== lastRestoration) {
          for (const {attribute, rock, planted} of restorationColors) {
            for (let i = 0; i < rock.length; i++) attribute.array[i] = THREE.MathUtils.lerp(rock[i], planted[i], restoration);
            attribute.needsUpdate = true;
          }
          lastRestoration = restoration;
        }
        closureLakes.forEach(lake=>{
          const reveal = restoration;
          lake.position.y = lake.userData.floor + reveal * 14;
          const material=lake.material as THREE.MeshPhysicalMaterial;material.opacity=reveal*.78;lake.visible=reveal>.01&&layerSettingsRef.current.context.visible;
        });
      }
      for(const item of haulTrucks){
        item.mesh.visible=(mineSequenceDriven?mineSequenceProgress>=.62:beat>=2)&&layerSettingsRef.current.context.visible&&!opsBridgeRef.current?.active;
        item.trail.visible=item.mesh.visible;
        const sequenceSpeed=mineSequenceDriven?THREE.MathUtils.lerp(1.45,.72,mineSequenceProgress):1;
        const phase=(motionTime/(item.legDuration/sequenceSpeed)+item.offset)%2,returning=phase>1;
        const routeDistance=(returning?2-phase:phase)*item.length;
        const at=routePosition(item.points,routeDistance);
        item.mesh.position.copy(at.position);item.mesh.rotation.y=Math.atan2(at.direction.x,at.direction.z)+(returning?Math.PI:0);
        for(let particle=0;particle<item.trail.count;particle++){
          const trailDistance=(routeDistance+(returning?1:-1)*item.length*.004*particle+item.length)%item.length;
          const trailPosition=routePosition(item.points,trailDistance).position.clone().add(new THREE.Vector3(0,1.8,0));
          const trailScale=THREE.MathUtils.lerp(.58,.12,particle/Math.max(1,item.trail.count-1));
          item.trail.setMatrixAt(particle,new THREE.Matrix4().compose(trailPosition,new THREE.Quaternion(),new THREE.Vector3(trailScale,trailScale,trailScale)));
        }
        item.trail.instanceMatrix.needsUpdate=true;
      }
      host.dataset.truckVisible=String(Boolean(haulTrucks[0]?.mesh.visible));
      setWaterTime(clock.getElapsedTime());
      if(opsReplay&&opsBridgeRef.current)opsReplay.update(opsBridgeRef.current,0);
      // Show grade cells only during the pit-concept beat. Site overview and
      // processing shots use the same camera/story state for their own work;
      // carrying the blocks into those views makes the opening site read as a
      // grade carpet. The dedicated pit shot keeps source cells in context.
      targetMeshes.forEach(mesh=>{
        const showSequenceBlocks=mineSequenceDriven&&mineSequenceProgress>=.25&&mineSequenceProgress<.75;
        const showPitBlocks=(mineSequenceDriven?showSequenceBlocks:beat===2)&&layerSettingsRef.current.blocks.visible&&(activePitBlockFocusRef.current===null||mesh.userData.pitIndex===activePitBlockFocusRef.current)&&(!pitGradeFocusRef.current||mesh.userData.gradeBand===pitGradeFocusRef.current);
        mesh.visible=showPitBlocks;
        mesh.material.depthTest=!presentationOptions.current.targetXray;
        const storyReveal=story.playing&&beat===2&&!reducedMotion.matches?Math.min(1,Math.max(0,(storyAge-8)/1.2)):1;
        const opacity=layerSettingsRef.current.blocks.opacity*storyReveal*(mesh.userData.pitBlockOutline ? .24 : 1),transparent=opacity<.999;
        if(mesh.material.transparent!==transparent){mesh.material.transparent=transparent;mesh.material.needsUpdate=true;}
        mesh.material.opacity=opacity;
        mesh.material.depthWrite=!presentationOptions.current.targetXray&&!transparent;
      });
      host.dataset.mineTargetBlocksVisible=String(targetMeshes.some(mesh=>mesh.visible));
      if (mode === 'mine_planning') {
        const northVisible = targetMeshes.some(mesh => mesh.visible && mesh.userData.pitIndex === 0);
        const southVisible = targetMeshes.some(mesh => mesh.visible && mesh.userData.pitIndex === 1);
        host.dataset.mineVisibleBlockPits = northVisible ? (southVisible ? 'north,south' : 'north') : (southVisible ? 'south' : '');
      }
      pitSurfaces.forEach(mesh=>{mesh.visible=pitConceptVisible;const m=mesh.material as THREE.Material&{opacity:number;transparent:boolean;depthWrite:boolean};const sequenceFade=mineSequenceDriven?THREE.MathUtils.clamp((mineSequenceProgress-.08)/.28,0,1):1;const opacity=layerSettingsRef.current.context.opacity*sequenceFade,transparent=opacity<.999;if(m.transparent!==transparent){m.transparent=transparent;m.needsUpdate=true;}m.opacity=opacity;m.depthWrite=!transparent;});
      pitRamps.forEach(mesh=>{mesh.visible=pitConceptVisible;const m=mesh.material as THREE.Material&{opacity:number;transparent:boolean;depthWrite:boolean};const opacity=layerSettingsRef.current.context.opacity,transparent=opacity<.999;if(m.transparent!==transparent){m.transparent=transparent;m.needsUpdate=true;}m.opacity=opacity;m.depthWrite=!transparent;});
      if (processPlant && processMarker) {
        const points = processPlant.userData.flow as THREE.Vector3[];
        const phase = (motionTime / 3) % (points.length - 1), index = Math.floor(phase);
        processMarker.position.lerpVectors(points[index], points[index+1], phase-index);
      }
      if(developmentInfrastructure&&developmentMarkers.length){
        const points=developmentInfrastructure.userData.flow as THREE.Vector3[];
        for(const item of developmentMarkers){
          const phase=(motionTime/SITE_TRANSFER_LOOP_SECONDS+item.offset)%1;
          const at=routePosition(points,phase*item.length);
          item.group.position.copy(at.position).add(new THREE.Vector3(0,1.2,0));
          item.group.rotation.y=Math.atan2(at.direction.x,at.direction.z);
          item.group.visible=(mineSequenceDriven ? mineSequenceProgress >= .5 && mineSequenceProgress < .75 : beat >= 3) && layerSettingsRef.current.context.visible;
        }
      }
      const flyProgress = reducedMotion.matches?1:ease(Math.min(1, elapsed / cameraShot.flySeconds));
      if (cameraTween) {
        const tweenProgress = reducedMotion.matches ? 1 : ease(Math.min(1, (elapsed - cameraTween.start) / cameraTween.duration));
        if (cameraTween.flightPath) cameraTween.flightPath.getPoint(tweenProgress, camera.position);
        else camera.position.lerpVectors(cameraTween.fromPosition, cameraTween.toPosition, tweenProgress);
        controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, tweenProgress);
        camera.fov = THREE.MathUtils.lerp(cameraTween.fromFov, cameraTween.toFov, tweenProgress);
        camera.updateProjectionMatrix();
        if (tweenProgress >= 1) cameraTween = null;
      } else if (!userTookControl) {
        camera.position.copy(cameraPath.getPoint(flyProgress));
        controls.target.copy(targetPath.getPoint(flyProgress));
        const settle = ease(Math.max(0, Math.min(1, (elapsed - cameraShot.flySeconds * 0.72) / 2.6)));
        if (settle > 0 && flyProgress < 1 && !reducedMotion.matches && !paused) {
          camera.position.x += Math.sin(elapsed * 0.16) * cameraShot.drift.x * settle;
          camera.position.y += Math.sin(elapsed * 0.11 + 0.8) * cameraShot.drift.y * settle;
          camera.position.z += Math.cos(elapsed * 0.14) * cameraShot.drift.z * settle;
          controls.target.x += Math.sin(elapsed * 0.12 + 1.4) * 18 * settle;
          controls.target.z += Math.cos(elapsed * 0.1) * 16 * settle;
        }
      }
      controls.dampingFactor=1-Math.exp(-Math.min(.2,Math.max(0,elapsed-lastControlsElapsed))*5);
      lastControlsElapsed=elapsed;
      controls.update();
      const driftDt=Math.min(.1,Math.max(0,elapsed-lastDriftElapsed));lastDriftElapsed=elapsed;
      const driftWanted=cinematicRef.current&&!cameraTween&&!interacting&&!reducedMotion.matches
        &&(userTookControl?performance.now()-lastInteractionAt>CINEMA_DRIFT_IDLE_MS:flyProgress>=1)
        &&!presentationOptions.current.motionPaused&&!(mode==='mine_planning'&&terrainCompareRef.current.enabled);
      // Ease in slowly when a shot settles; ease out fast when the presenter takes over.
      driftWeight+=((driftWanted?1:0)-driftWeight)*Math.min(1,driftDt*(driftWanted?.5:4));
      // Hovering a hotspot freezes the drift where it is, so the hotspot stays under the pointer.
      if(driftWanted&&!hotspotHoldRef.current)driftTime+=driftDt;
      const drifting=driftWeight>.001;
      if(drifting){
        driftRestore.copy(camera.position);
        driftOffset.copy(camera.position).sub(controls.target).applyAxisAngle(driftUp,Math.sin(driftTime*.07)*CINEMA_DRIFT_YAW*driftWeight);
        driftOffset.multiplyScalar(1-CINEMA_DRIFT_PUSH*driftWeight*(.5-.5*Math.cos(driftTime*.05)));
        camera.position.copy(controls.target).add(driftOffset);
        camera.lookAt(controls.target);
      }
      host.dataset.cinemaDrift=driftWeight.toFixed(2);
      // The scene covers a regional terrain extent but also has centimetre
      // grade transitions and sub-metre pads. Keep the perspective depth
      // range tight around the current camera distance so those surfaces do
      // not trade depth (the apparent color flicker reported during orbit).
      // Adapting the near plane avoids the fragment-shader cost of a log depth
      // buffer while staying clear of the scene at the minimum 25 m orbit.
      const depthDistance = camera.position.distanceTo(controls.target);
      const adaptiveNear = THREE.MathUtils.clamp(depthDistance / 160, 0.1, 100);
      if (Math.abs(camera.near - adaptiveNear) >= 0.5) {
        camera.near = adaptiveNear;
        camera.updateProjectionMatrix();
        host.dataset.depthNear = camera.near.toFixed(1);
      }
      const driftYaw = 0; // Hold the registered scene after its authored move.
      let rotationTweenActive = false;
      if (rotationTween) {
        rotationTweenActive = true;
        const tweenProgress = reducedMotion.matches ? 1 : ease(Math.min(1, (elapsed - rotationTween.start) / rotationTween.duration));
        stageBaseRotation = THREE.MathUtils.lerp(rotationTween.from, rotationTween.to, tweenProgress);
        if (tweenProgress >= 1) rotationTween = null;
      }
      let verticalRotationTweenActive = false;
      if (verticalRotationTween) {
        verticalRotationTweenActive = true;
        const tweenProgress = reducedMotion.matches ? 1 : ease(Math.min(1, (elapsed - verticalRotationTween.start) / verticalRotationTween.duration));
        stageVerticalBaseRotation = THREE.MathUtils.lerp(verticalRotationTween.from, verticalRotationTween.to, tweenProgress);
        if (tweenProgress >= 1) {
          verticalRotationTween = null;
          verticalRotationTweenActive = false;
          stageVerticalBaseRotation = 0;
          stage.rotation.x = 0;
        }
      }
      const targetRotation = stageBaseRotation + driftYaw;
      if (rotationTweenActive || reducedMotion.matches) {
        stage.rotation.y = targetRotation;
      } else {
        stage.rotation.y += (targetRotation - stage.rotation.y) * 0.028;
      }
      if (verticalRotationTweenActive || reducedMotion.matches) {
        stage.rotation.x = stageVerticalBaseRotation;
      } else {
        stage.rotation.x += (0 - stage.rotation.x) * 0.04;
      }
      if (
        mode === 'metallurgy' &&
        !lowCamera &&
        !metallurgyRevealQueued && sitePlan?.plant &&
        !userTookControl &&
        elapsed > cameraShot.flySeconds * 0.72
      ) {
        metallurgyRevealQueued = true;
        scheduleCameraTween(
          cameraShot.to.clone(),
          cameraShot.target.clone(),
          2.35,
          34
        );
      }
      revealItems.forEach((item) => {
        // Keep authored model reveals on the same presentation clock as
        // geology, resource and mine-site motion. This lets Pause and
        // prefers-reduced-motion govern every chapter consistently, while
        // starting the sequence when its geometry is actually registered.
        const progress = reducedMotion.matches ? 1 : clamp((motionTime - item.startTime - item.delay) / item.duration, 0, 1);
        const eased = ease(progress);
        const layerId = item.object.userData?.deckLayer as DeckLayerId | undefined;
        const layerState = layerId ? layerSettingsRef.current[layerId] : undefined;
        const layerVisible = layerState ? layerState.visible : true;
        const layerOpacity = layerState ? layerState.opacity : 1;
        item.object.visible = layerVisible && progress > 0.001;
        item.object.scale.copy(item.baseScale).multiplyScalar(THREE.MathUtils.lerp(item.scaleFrom, 1, eased));
        item.object.position.copy(item.basePosition);
        item.object.position.y += item.yOffset * (1 - eased);
        item.materialStates.forEach(({material, opacity}) => {
          material.userData.revealProgress = eased;
          material.opacity = opacity * eased * layerOpacity;
        });
      });
      // Travel follows validated piecewise-linear rim routes; no spline overshoot.
      // Fade grade focus while preserving a faint full-model context.
      for(const material of gradeFocusMaterialsRef.current){
          if(material?.userData.highlightTarget===undefined)continue;
          const old=material.userData.highlightOpacity??material.opacity;
          const next=reducedMotion.matches?material.userData.highlightTarget:THREE.MathUtils.lerp(old,material.userData.highlightTarget,.12);
          const layer=material.userData.highlightLayer as DeckLayerId | undefined;
          material.userData.highlightOpacity=next;
          material.opacity=next*(layer?layerSettingsRef.current[layer].opacity:1)*(material.userData.revealProgress??1);
      }
      const geologyBlendAlpha=1-Math.exp(-Math.max(0,elapsed-geologyBlendTime)*3.6);
      geologyBlendTime=elapsed;
      if(geologySurface){
        const goal=(geologyPlan||geologyOblique)?(surfaceOpacityRef.current??GEOLOGY_SURFACE_DEFAULT_OPACITY):0;
        geologySurfaceOpacity=reducedMotion.matches?goal:THREE.MathUtils.lerp(geologySurfaceOpacity,goal,geologyBlendAlpha);
        geologySurface.visible=geologySurfaceOpacity>.005&&layerSettingsRef.current.geology.visible;
        const hiddenUnits=new Set(hiddenGeologyUnitsRef.current);
        const geologyMapRevealAge=Math.max(0,motionTime-geologyMapRevealStartedAt);
        let geologyMapRevealProgress=1;
        geologySurface.children.forEach(object=>{
          const unitName=String(object.userData.geologicUnit??object.name.replace(/ · (?:mapped boundary|boundary keyline)$/,''));
          const visible=!hiddenUnits.has(unitName);
          object.visible=visible;
          const unitIndex=Math.max(0,MAPPED_SURFACE_UNITS.findIndex(unit=>unit.label===unitName));
          const revealProgress=geologyMapRevealStartedAt===-Infinity||reducedMotion.matches?1:THREE.MathUtils.smoothstep(geologyMapRevealAge-unitIndex*0.17,0,0.38);
          geologyMapRevealProgress=Math.min(geologyMapRevealProgress,revealProgress);
          const selectionOpacity=selectedGeologyUnitRef.current&&unitName!==selectedGeologyUnitRef.current ? .28 : 1;
          const classOpacity=Number(object.userData.surfaceOpacityScale??1)*revealProgress;
          if(object instanceof THREE.Mesh)object.material.opacity=geologySurfaceOpacity*layerSettingsRef.current.geology.opacity*selectionOpacity*classOpacity;
          else if(object instanceof THREE.LineSegments&&object.material instanceof THREE.LineBasicMaterial)object.material.opacity=.34*geologySurfaceOpacity*layerSettingsRef.current.geology.opacity*selectionOpacity*classOpacity;
        });
        host.dataset.geologyMapRevealProgress=geologyMapRevealProgress.toFixed(2);
      }
      const mappedSurface = geologyPlan || geologyOblique;
      geologyDepthBlend = reducedMotion.matches ? (mappedSurface ? 0 : 1) : THREE.MathUtils.lerp(geologyDepthBlend,mappedSurface ? 0 : 1,geologyBlendAlpha);
      if(geologySectionLocator)geologySectionLocator.visible=!mappedSurface&&(inspectionActiveRef.current||detail.sectionEnabled);
      {
        // Camera orbit, pan and zoom must never change surface palette or
        // opacity. Keep the terrain at the chapter's authored opacity; the
        // mapped-to-depth transition and explicit opacity/preset controls are
        // the only intentional ways to change it.
        const authoredOpacity = (geologyPlan || geologyOblique)
          ? .92
          : terrainOpacityForView(mode, mode === 'subsurface' ? surfaceCameraView : 'default');
        host.dataset.cameraOpacityPolicy = 'chapter fixed · explicit controls only';
        const geologyOpacity = mode === 'subsurface'
          ? THREE.MathUtils.lerp(.92, authoredOpacity, geologyDepthBlend)
          : authoredOpacity;
        const opacity = geologyOpacity * layerSettingsRef.current.terrain.opacity;
        const transparent = opacity < .999;
        for (const material of terrainSurfaceMaterials) {
          const surfaceMaterial = material as THREE.Material & {opacity?: number; transparent?: boolean; depthWrite?: boolean};
          surfaceMaterial.opacity = opacity;
          surfaceMaterial.depthWrite = !transparent;
          if (surfaceMaterial.transparent !== transparent) {
            surfaceMaterial.transparent = transparent;
            surfaceMaterial.needsUpdate = true;
          }
        }
      }
      if(mode==='subsurface') {
        // A selected surface map unit must not imply a volumetric correlation.
        // Only the independent model spotlight can emphasize a depth body until
        // a source-verified surface-to-depth crosswalk is available.
        for(const mesh of geologyMeshes){mesh.visible=geologyDepthBlend>.005&&layerSettingsRef.current.blocks.visible&&(!detail.hostOnly||mesh.name.includes('GRSC'));const selected=spotlightRef.current;const active=Boolean(selected)&&selected===mesh.name;const hasSelection=Boolean(selected);mesh.material.opacity=geologyDepthBlend*(mesh.name.includes('SOIL')?.1:1)*layerSettingsRef.current.blocks.opacity*(hasSelection&&!active?.12:1);mesh.material.depthWrite=mesh.material.opacity>.98;}
      }

      if (geologyPlan) {
        // Use a real parallel projection while retaining OrbitControls' existing
        // dolly/pan distances. Its perspective pan span equals this ortho span.
        const halfHeight = camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        planProjection.left = -halfHeight * camera.aspect; planProjection.right = halfHeight * camera.aspect;
        planProjection.top = halfHeight; planProjection.bottom = -halfHeight;
        planProjection.near = camera.near; planProjection.far = camera.far;
        planProjection.updateProjectionMatrix();
        planProjection.matrixWorld.copy(camera.matrixWorld);
        planProjection.matrixWorldInverse.copy(camera.matrixWorldInverse);
        camera.projectionMatrix.copy(planProjection.projectionMatrix);
        camera.projectionMatrixInverse.copy(planProjection.projectionMatrixInverse);
      }
      const projectionTick = Math.floor(elapsed * (interacting || cameraTween || (!userTookControl && flyProgress < 1) || performance.now() - lastInteractionAt < 500 ? 30 : 10));
      if (projectionTick !== lastProjectionTick) {
        lastProjectionTick = projectionTick;
        captureSceneGpuResources('live');
        if(haulTrucks[0])host.dataset.truckPosition=haulTrucks[0].mesh.position.toArray().map(v=>v.toFixed(2)).join(',');
        if(developmentMarkers[0])host.dataset.conveyorMaterialPosition=developmentMarkers[0].group.position.toArray().map(v=>v.toFixed(2)).join(',');
        host.dataset.cameraMoving = String(Boolean(cameraTween) || (!userTookControl && flyProgress < 1));
        host.dataset.cameraDistance = String(Math.round(camera.position.distanceTo(controls.target)));
        if (mode === 'subsurface') {
          host.dataset.geologyDepthOpacity=geologyDepthBlend.toFixed(3);
          host.dataset.geologySurfaceOpacity=geologySurfaceOpacity.toFixed(3);
        }
        host.dataset.frameMs = frameMs.toFixed(1);
        host.dataset.cameraPosition = camera.position.toArray().map(value => value.toFixed(1)).join(',');
        host.dataset.cameraTarget = controls.target.toArray().map(value => value.toFixed(1)).join(',');
        projectCallouts();
        updateNavInstruments();
      }
      if (terrainProfileMarker && surveyProfile.length > 1) {
        const profilePoint = surveyProfile[Math.round((terrainProfilePositionRef.current / 100) * (surveyProfile.length - 1))];
        terrainProfileMarker.position.set(
          profilePoint.x,
          (profilePoint.elevation - LOCAL_VERTICAL_DATUM) + 14,
          -profilePoint.north
        );
      }
      if(mode==='mine_planning'){
        // Keep illumination and the shadow frustum fixed in site coordinates.
        // Following the orbit target or rescaling the shadow camera with zoom
        // made terrain, pads and facilities change brightness during camera
        // movement, which read as material flicker.
        key.target.position.set(0,0,0);
        const sunAngle=mineSequenceDriven?(mineSequenceProgress-.5)*1.02:0;
        key.position.set(Math.sin(sunAngle)*1250,1800+Math.sin(mineSequenceProgress*Math.PI)*260,Math.cos(sunAngle)*1250);
        key.shadow.normalBias=.45;
        const shadowKey=[stage.rotation.x.toFixed(3),stage.rotation.y.toFixed(3),stage.children.length,beat,mineSequenceDriven?mineSequenceProgress.toFixed(2):'static',facilityFocused,plantDetailKey,processPlant?.visible,siteCampus?.visible,pitSurfaces[0]?.visible,pitRamps[0]?.visible].join(':');
        if(shadowKey!==lastMineShadowKey){lastMineShadowKey=shadowKey;renderer.shadowMap.needsUpdate=true;}
        host.dataset.mineLighting='fixed site sun · camera independent';

      }
      // Apply the absolute surface control after authored views and layer fades.
      for(const material of terrainSurfaceMaterials){
        const opacity=surfaceOpacityRef.current;
        if(opacity!==null){
          const transparent=opacity<.999;
          if(material.transparent!==transparent){material.transparent=transparent;material.needsUpdate=true;}
          material.opacity=opacity;material.depthWrite=!transparent;
        }
      }
      if(terrainSurfaceMaterials[0])host.dataset.surfaceOpacity=terrainSurfaceMaterials[0].opacity.toFixed(3);
      if (!wasContextLost && mode === 'mine_planning' && terrainCompareRef.current.enabled && terrainMeshes.some(mesh => mesh.geometry.userData.sourcePositions && mesh.geometry.userData.conceptPositions)) {
        const split = THREE.MathUtils.clamp(terrainCompareRef.current.split, 8, 92) / 100;
        const conceptSurfaceVisible = pitConceptVisible;
        const width = renderer.domElement.width;
        const height = renderer.domElement.height;
        const splitX = Math.round(width * split);
        const conceptVisibility = new Map<THREE.Object3D, boolean>();
        stage.traverse(object => {
          if (object.userData.deckLayer === 'context') {
            conceptVisibility.set(object, object.visible);
            object.visible = false;
          }
        });
        for (const mesh of [...terrainMeshes,...terrainOccluders]) showConceptTerrain(mesh.geometry, false);
        renderer.setScissorTest(false);
        renderer.clear(true, true, true);
        renderer.setScissorTest(true);
        renderer.setScissor(0, 0, splitX, height);
        renderer.render(scene, camera);
        conceptVisibility.forEach((visible, object) => { object.visible = visible; });
        for (const mesh of [...terrainMeshes,...terrainOccluders]) showConceptTerrain(mesh.geometry, conceptSurfaceVisible);
        renderer.setScissor(splitX, 0, width - splitX, height);
        renderer.render(scene, camera);
        renderer.setScissorTest(false);
        for (const mesh of [...terrainMeshes,...terrainOccluders]) showConceptTerrain(mesh.geometry, conceptSurfaceVisible);
      } else if (!wasContextLost) { if (postStack) postStack.render(clock.getElapsedTime()); else renderer.render(scene,camera); }
      if(drifting){camera.position.copy(driftRestore);camera.lookAt(controls.target);}
      frame = requestAnimationFrame(animate);
    };
    animate();

    return () => {
      cancelled = true;
      opsReplay?.dispose();
      if(opsBridgeRef.current){opsBridgeRef.current.routesReady=false;opsBridgeRef.current.routeLengthM={};}
      pitBlockRetryRef.current=null;
      cancelTerrainUpgrade?.();
      cancelTerrainUpgrade = null;
      updateTerrainDisplayRef.current = null;
      gradeFocusMaterialsRef.current=[];
      displayReveal.reset();revealCommand.current=null;
      journeyCommand.current=null;journeyUpdate=null;
      // Drop the projection hook before teardown so a density change cannot
      // reach into a scene whose renderer is already disposed.
      projectCalloutsRef.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange',onVisibilityChange);
      captureSceneGpuResources('unmount');
      clearTimeout(pickTimer);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('end', onControlEnd);
      controls.dispose();
      if (!wasContextLost && !renderer.getContext().isContextLost()) {
        disposeObject(scene);
        key.shadow.map?.dispose();
        key.shadow.mapPass?.dispose();
        postStack?.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
      }
      // A lost WebGL context has already invalidated its GPU handles. Calling
      // dispose() after a restore event makes Three.js delete those stale
      // handles from the replacement context, producing INVALID_OPERATION
      // warnings. The browser frees the lost context's GPU resources itself.
      renderer.domElement.remove();
      controlsRef.current = null;
      groupRef.current = null;
      if (cameraCommandHandlerRef.current === consumeCameraCommand) {
        cameraCommandHandlerRef.current = null;
      }
    };
  }, [assetQuality, cameraDropKey, mode, onLoadState, resourceFocus, visible]);

  // Apply the legend cross-highlight: fade every grade block that isn't the
  // hovered TGC grade back, so the hovered population stands alone in the model.
  // The animate loop renders continuously, so opacity changes show immediately.
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const DIM = 0.045;
    gradeFocusMaterialsRef.current=[];
    group.traverse((obj) => {
      const name = (obj as THREE.Object3D).name || '';
      // Grade blocks AND drillhole assay intervals share the grade keys, so both
      // isolate on hover — whichever the current camera can see reacts.
      if (!name.startsWith('resource-grade-') && !name.startsWith('assay-')) return;
      const mesh = obj as THREE.Mesh;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const key = name.replace('resource-grade-', '').replace('assay-', '').replace('-wire', '');
      materials.forEach((raw) => {
        const material = raw as THREE.Material & {opacity: number};
        if (material.userData.baseOpacity === undefined) material.userData.baseOpacity = material.userData.deckBaseOpacity??material.opacity;
        material.userData.highlightLayer=obj.userData.deckLayer;
        const base = material.userData.baseOpacity as number;
        material.transparent = true;
        material.userData.highlightTarget = !activeGrade || key === activeGrade ? base : Math.min(base, DIM);
        gradeFocusMaterialsRef.current.push(material);
      });
    });

    // "X-ray": fade the ground back while a grade is isolated so the subsurface
    // population actually reads, then restore the surface exactly as it was.
    terrainMaterialsRef.current.forEach((material) => {
      if (material.userData.baseTerrain === undefined) {
        material.userData.baseTerrain = {opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite};
      }
      const base = material.userData.baseTerrain as {opacity: number; transparent: boolean; depthWrite: boolean};
      if (activeGrade) {
        // Ghost, don't erase: keep enough surface for spatial context while the
        // subsurface population reads through it.
        material.transparent = true;
        material.opacity = 0.24;
        material.depthWrite = false;
      } else {
        material.transparent = base.transparent;
        material.opacity = base.opacity;
        material.depthWrite = base.depthWrite;
      }
      material.needsUpdate = true;
    });
  }, [activeGrade, sceneReady]);

  // Clear any isolation when the scene changes, so a lock never leaks between scenes.
  useEffect(() => {
    setHoveredGrade(null);
    setLockedGrade(null);
  }, [mode, resourceFocus]);

  const callouts = threeCallouts(mode, resourceFocus, assayFacts);
  const legendItems = drillholeLegend(mode);
  const compassBearing = navInstrument.northAngleDeg;
  const hasProjectedCallouts = projectedFrame.width > 0 && projectedFrame.items.length > 0;
  const projectedCallouts = hasProjectedCallouts ? projectedFrame.items : [];
  const terrainProfileMin = terrainProfile.length ? Math.min(...terrainProfile) : 0;
  const terrainProfileMax = terrainProfile.length ? Math.max(...terrainProfile) : 0;
  const terrainProfileRange = Math.max(1, terrainProfileMax - terrainProfileMin);
  const terrainProfilePath = terrainProfile.map((value, index) => {
    const x = 10 + index * 2.2;
    const y = 52 - ((value - terrainProfileMin) / terrainProfileRange) * 38;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const selectedProfileElevation = terrainProfile.length
    ? terrainProfile[Math.round((terrainProfilePosition / 100) * (terrainProfile.length - 1))]
    : null;
  const minimalViewerChrome = mode === 'drillholes' || mode === 'resource' || mode === 'topography';
  const sceneHeading = mode === 'topography'
    ? 'Measured terrain relief'
    : mode === 'resource'
    ? `${resourceFocusLabel(resourceFocus)} resource model`
    : mode === 'metallurgy'
      ? 'Metallurgy reveal'
      : mode === 'subsurface'
        ? 'Subsurface cutaway'
        : mode === 'mine_planning'
          ? 'Mine plan'
          : 'Drillhole volume';

  const surfaceControl = <div className="tanga-surface-control" onKeyDown={event=>event.stopPropagation()}>
        <label htmlFor="tanga-surface-opacity">Surface opacity <output>{surfaceOpacity===null?`Auto · ${Math.round(authoredSurfaceOpacity*100)}%`:`${Math.round(surfaceOpacity*100)}%`}</output></label>
        <input id="tanga-surface-opacity" aria-label="Surface opacity" type="range" min="0" max="100" step="1" value={Math.round((surfaceOpacity??authoredSurfaceOpacity)*100)} onChange={event=>{setSurfaceOpacity(Number(event.target.value)/100);window.dispatchEvent(new Event('tanga:manual-exploration'));}}/>
        <div><span>Transparent</span><button type="button" onClick={()=>setSurfaceOpacity(null)} title="Restore the authored surface opacity for this view">Auto</button><span>Opaque</span></div>
      </div>;
  const geologyInspection = <section className="tanga-geology-section" aria-label="Geology section controls">
        <small>READ THE DEPOSIT</small><h2>Surface → host rock → sampling</h2>
        <button aria-pressed={sectionEnabled} onClick={()=>{setExploded(false);setSectionEnabled(v=>!v);}}>{sectionEnabled?'Restore whole geology':'Open geology cutaway'}</button>
        <button aria-pressed={exploded} onClick={()=>{setMotionPaused(false);setSectionEnabled(false);setHostOnly(false);setExploded(v=>!v);}}>{exploded?'Reassemble registered geology':'Separate rock units'}</button>
        {exploded&&<p role="status">Illustrative exploded view: units displaced vertically for inspection, not their true positions or stratigraphic order. Reassemble before interpreting contacts.</p>}
        <button aria-pressed={motionPaused} onClick={()=>setMotionPaused(v=>!v)}>{motionPaused?'Play scene motion':'Pause scene motion'}</button>
        <label>East–west section · north–south position<input aria-label="East–west section position along north–south axis" type="range" min="0" max="100" value={sectionPosition} disabled={!sectionEnabled} onChange={e=>setSectionPosition(Number(e.target.value))}/></label>
        <p className="tanga-geology-section__basis">1× vertical scale. The cut passes through the interpreted model only; surface polygons are not projected to depth.</p>
        <button aria-pressed={hostOnly} onClick={()=>setHostOnly(v=>!v)}>{hostOnly?'Show all rock units':'Isolate GRSC host unit'}</button>
        <label>Evidence spotlight<select aria-label="Geology spotlight unit" value={spotlight} onChange={e=>{setSpotlight(e.target.value);setHostOnly(false);}}><option value="">All units · no spotlight</option>{crossSource?.units.map(unit=><option key={unit.name} value={unit.name}>{unit.name.replace(/_/g,' ')}</option>)}</select></label>
        <p>Pale grey: graphitic schist. Rock colours follow the map where names correspond. Unspecified schist and soil use neutral colours. Interpreted contacts are not observed everywhere.</p>
        <small>The moving section clips the registered model and scene together. Open surfaces are unfilled; not a new geological interpretation. Use Layers to compare terrain and drilling.</small>
      </section>;

  const resourceTools = (
        <details className="tanga-three__grade-legend" aria-label="TGC grade legend" onToggle={event=>{if(event.currentTarget.open){event.currentTarget.scrollTop=0;const tools=event.currentTarget.closest('.tanga-three')?.querySelector<HTMLDetailsElement>('.tanga-three-animation-tools');if(tools?.open)tools.open=false;}}}>
          <summary>Grade filter · cutaway</summary>
          {projectedCallouts.find(callout=>callout.id==='grade') && <p className="tanga-resource-max">Highest displayed model grade · {projectedCallouts.find(callout=>callout.id==='grade')?.label}</p>}
          <div className="tanga-three__grade-head">
            <span>TGC Grade</span>
            <strong>{resourceFocusLabel(resourceFocus)} view</strong>
          </div>
          <div className="tanga-three__resource-threshold">
            <label htmlFor="tanga-resource-threshold"><span>Show blocks ≥</span><output>{resourceCutoff.toFixed(1)}% TGC</output></label>
            <input id="tanga-resource-threshold" aria-label="Resource block display threshold in percent TGC" type="range" min="0" max={resourceCutoffMax} step="0.1" value={resourceCutoff} onChange={event=>{setResourceCutoff(Number(event.target.value));window.dispatchEvent(new Event('tanga:manual-exploration'));}}/>
            <div className="tanga-three__resource-threshold-stats" aria-live="polite">
              <span>{resourceCutoffSummary?`${resourceCutoffSummary.visibleCells.toLocaleString()} / ${resourceCutoffSummary.availableCells.toLocaleString()} cells`:sceneReady?'Preparing model counts':'Loading source cells'}</span>
              {resourceCutoffSummary?.visibleCells?<strong>{resourceCutoffSummary.meanTgc.toFixed(2)}% mean cell TGC</strong>:null}
            </div>
            <button className="tanga-three__resource-basis" type="button" onClick={()=>{setResourceCutoff(3);window.dispatchEvent(new Event('tanga:manual-exploration'));}}>Use 3% MRE cut-off</button>
            <small>Source-cell view filter only. It does not recalculate reported tonnes, grade or contained graphite, and is not an economic cutoff.</small>
          </div>
          <div className="tanga-three__resource-section">
            <button type="button" aria-pressed={resourceSectionEnabled} disabled={!sceneReady} onClick={()=>{setExploded(false);setResourceSectionEnabled(value=>!value);window.dispatchEvent(new Event('tanga:manual-exploration'));}}>{resourceSectionEnabled?'Close model cutaway':'Open model cutaway'}</button>
            <label htmlFor="tanga-resource-section-position"><span>Section sweep</span><output>{resourceSectionPosition}%</output></label>
            <input id="tanga-resource-section-position" aria-label="Sweep the resource model cutaway" type="range" min="0" max="100" step="1" value={resourceSectionPosition} disabled={!resourceSectionEnabled} onChange={event=>setResourceSectionPosition(Number(event.target.value))}/>
            {resourceSectionEnabled && <div className="tanga-section-locator" aria-label={`Section position ${resourceSectionPosition}% along the sweep`}>
              <div className="tanga-section-locator__extent" aria-hidden="true"><i style={{left: `${resourceSectionPosition}%`}}/></div>
              <span>Schematic section position · {resourceSectionPosition}%</span>
            </div>}
            <small>Clips the displayed model and terrain together; it is not a new geological interpretation.</small>
          </div>
          <div className="tanga-three__grade-ramp" aria-hidden="true" />
          <ol className="tanga-three__grade-list">
            {TGC_GRADE_BINS.map((bin) => (
              <li
                key={bin.label}
                role="button"
                tabIndex={0}
                className={classNames(
                  'tanga-three__grade-item',
                  activeGrade === bin.key && 'is-hovered',
                  lockedGrade === bin.key && 'is-locked',
                  activeGrade && activeGrade !== bin.key && 'is-dim'
                )}
                title="Click to lock this grade"
                aria-pressed={lockedGrade === bin.key}
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.click();
                }}
                onPointerEnter={() => setHoveredGrade(bin.key)}
                onPointerLeave={() => setHoveredGrade((current) => (current === bin.key ? null : current))}
                onClick={() => setLockedGrade((current) => (current === bin.key ? null : bin.key))}
              >
                <i style={{backgroundColor: bin.color, boxShadow: `0 0 20px ${bin.color}`}} />
                <span>
                  <strong>{bin.label}</strong>
                  <small>{bin.range} - {bin.detail}</small>
                </span>
              </li>
            ))}
          </ol>
        </details>
  );

  const terrainTools = (
          <div className="tanga-three__terrain-tools" aria-label="Survey terrain tools">
            <div className="tanga-three__terrain-tools-head">
              <span>Survey surface · August 2025</span>
              <small>DTM source 0.66 m · display mesh ≈20 m · 1× vertical</small>
            </div>
            <div className="tanga-three__terrain-switch" role="group" aria-label="Terrain display">
              <button type="button" aria-pressed={terrainDisplay === 'elevation'} onClick={() => setTerrainDisplay('elevation')}>Elevation</button>
              <button type="button" aria-pressed={terrainDisplay === 'slope'} onClick={() => setTerrainDisplay('slope')}>Derived slope</button>
            </div>
            {surfaceControl}
            {terrainProfile.length > 1 ? (
              <>
          <button type="button" disabled={!sceneReady || !terrainProfile.length} aria-pressed={terrainProfileSweeping} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            if (terrainProfileSweeping) {
              setTerrainProfileSweeping(false);
              return;
            }
            terrainSweepProgressRef.current = 0;
            setTerrainProfilePosition(0);
            setMotionPaused(false);
            setTerrainProfileSweeping(true);
          }}>{terrainProfileSweeping ? 'Stop profile sweep' : 'Trace A–B'}</button>
                <svg className="tanga-three__terrain-profile" viewBox="0 0 240 64" role="img" aria-label="Terrain elevation profile across a valid surveyed east-west transect">
                  <path d="M8 54H232" />
                  <text x="8" y="63" className="tanga-profile-endpoint">A</text>
                  <text x="224" y="63" className="tanga-profile-endpoint">B</text>
                  <polyline points={terrainProfilePath} />
                  <line x1={10 + terrainProfilePosition * 2.2} y1="8" x2={10 + terrainProfilePosition * 2.2} y2="56" />
                  <circle cx={10 + terrainProfilePosition * 2.2} cy={52 - (((selectedProfileElevation ?? terrainProfileMin) - terrainProfileMin) / terrainProfileRange) * 38} r="3" />
                </svg>
                <label className="tanga-three__terrain-profile-control">
                  <span>A · West → B · East</span>
                  <strong>{selectedProfileElevation?.toFixed(0)} m</strong>
                  <input aria-label="Terrain profile cursor" type="range" min="0" max="100" value={terrainProfilePosition} onChange={(event) => {setTerrainProfileSweeping(false);setTerrainProfilePosition(Number(event.target.value));}} />
                </label>
                <small className="tanga-three__terrain-provenance">Survey DTM covers 17% of this tile; the rest uses regional DEM. Cursor follows the surveyed profile. Vertical datum is unstated; the survey/context join is left unbridged.</small>
              </>
            ) : (
              <p className="tanga-three__terrain-provenance">Survey surface is unavailable. Showing the regional elevation layer; retry after the terrain assets load.</p>
            )}
          </div>
  );

  return (
    <>
    <section className={classNames('tanga-three', visible && 'is-visible', `is-${mode}`, (inspectionMode || inspectionOpen) && 'is-inspecting')} aria-hidden={!visible}>
      <div ref={hostRef} className="tanga-three__canvas" data-status={status} data-ready={sceneReady} />
      {mode === 'mine_planning' && terrainCompare.enabled && <div className="tanga-three__comparison-wipe" style={{left:`${THREE.MathUtils.clamp(terrainCompare.split,8,92)}%`}} title="Drag to compare original terrain and concept site" onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);const rect=hostRef.current?.getBoundingClientRect();if(rect?.width)onTerrainCompareSplit?.(THREE.MathUtils.clamp((event.clientX-rect.left)/rect.width*100,8,92));}} onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const rect=hostRef.current?.getBoundingClientRect();if(rect?.width)onTerrainCompareSplit?.(THREE.MathUtils.clamp((event.clientX-rect.left)/rect.width*100,8,92));}} aria-hidden="true"><span>ORIGINAL TERRAIN</span><i/><span>CONCEPT SITE</span></div>}

      {visible && !sceneReady && <p role="status" className="tanga-three__loading">{status || 'Preparing scene data…'}</p>}
      {!minimalViewerChrome && (
        <>
          {/* Scene title removed. It rendered bottom-centre, directly under
              the pager (z-index 7 against the pager's 14), so it was 96%
              occluded — and it repeated what the pager already states: the
              pager reads "METALLURGY 08 / 10" beside a title reading
              "Metallurgy reveal". */}
          <div className="tanga-three__story-strip" aria-label="3D geology scene sequence">
            {THREE_STORY_FLOW.map((step, index) => (
              <span
                key={step.mode}
                className={classNames(
                  step.mode === mode && 'is-active',
                  THREE_STORY_FLOW.findIndex((item) => item.mode === mode) > index && 'is-complete'
                )}
              >
                <i>{String(index + 1).padStart(2, '0')}</i>
                <strong>{step.label}</strong>
                <small>{step.detail}</small>
              </span>
            ))}
          </div>
          <div className="tanga-three__hud">
            <span>Interactive 3D model</span>
            <strong>{sceneHeading}</strong>
            <small>{status}</small>
          </div>
        </>
      )}
      {/* The drillhole and resource scenes drop the decorative title and story
          strip, but they keep this layer: its labels now quote real intercepts
          rather than describing the rendering, which is the reason the layer
          was worth hiding on these scenes before. Density is governed by
          `labelDensity` — at the "off" tier the projection yields no items. */}
      {visible && hasProjectedCallouts && !(mode==='mine_planning'&&miningBeat===0&&focusedSource) && (
        <section className="tanga-three__callout-layer" aria-label="Geology callouts">
          {hasProjectedCallouts && (
            <svg className="tanga-three__leader-svg" viewBox={`0 0 ${projectedFrame.width} ${projectedFrame.height}`} aria-hidden="true">
              {projectedCallouts.map((callout) => (
                <g key={`leader-${callout.id}`} data-callout-id={callout.id} data-anchor-space={callout.anchor.space} data-anchor-owner={callout.anchor.owner}>
                  {!(mode==='resource'&&['grade','blocks'].includes(callout.id)) && <line
                    x1={callout.anchorPixelX}
                    y1={callout.anchorPixelY}
                    x2={callout.boxPixelX}
                    y2={callout.boxPixelY}
                    style={{color: callout.tone, stroke: callout.tone}}
                  />}
                  <circle
                    cx={callout.anchorPixelX}
                    cy={callout.anchorPixelY}
                    r="3.5"
                    style={{color: callout.tone, fill: callout.tone, stroke: '#ffffff'}}
                  />
                  {mode === 'resource' && callout.id === 'grade' && <>
                    <circle className="tanga-resource-lock__ring" cx={callout.anchorPixelX} cy={callout.anchorPixelY} r="9"/>
                    <circle className="tanga-resource-lock__pulse" cx={callout.anchorPixelX} cy={callout.anchorPixelY} r="12"/>
                  </>}
                </g>
              ))}
            </svg>
          )}
          {(hasProjectedCallouts ? projectedCallouts : callouts).filter(callout=>mode!=='resource'||cinematic||!['grade','blocks'].includes(callout.id)).map((callout) => (
            <div
              key={callout.id}
              data-callout-id={callout.id}
              data-anchor-space={callout.anchor.space}
              data-anchor-owner={callout.anchor.owner}
              className={classNames(
                'tanga-three__callout',
                `is-${callout.side ?? 'right'}`,
                callout.kind === 'intercept' && 'tanga-three__callout--intercept',
                callout.compact && 'tanga-three__callout--compact',
                callout.plantTag && 'tanga-three__callout--plant-tag',
                mode === 'mine_planning' && callout.compact && MINE_SITE_CALLOUT_INDEX[callout.id] && 'tanga-three__callout--site-tag'
              )}
              role={onCinemaHotspot ? 'button' : 'note'}
              tabIndex={onCinemaHotspot ? 0 : undefined}
              onPointerEnter={onCinemaHotspot ? () => { hotspotHoldRef.current = true; } : undefined}
              onPointerLeave={onCinemaHotspot ? () => { hotspotHoldRef.current = false; } : undefined}
              onFocus={onCinemaHotspot ? () => { hotspotHoldRef.current = true; } : undefined}
              onBlur={onCinemaHotspot ? () => { hotspotHoldRef.current = false; } : undefined}
              onClick={onCinemaHotspot ? () => onCinemaHotspot(callout.id) : undefined}
              onKeyDown={onCinemaHotspot ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onCinemaHotspot(callout.id); } } : undefined}
              aria-label={onCinemaHotspot ? `${callout.label}. ${callout.detail}. Open in Inspect` : `${callout.label}. ${callout.detail}`}
              style={{
                '--callout-x': hasProjectedCallouts ? `${(callout as ProjectedThreeCallout).boxPixelX}px` : `${callout.x}%`,
                '--callout-y': hasProjectedCallouts ? `${(callout as ProjectedThreeCallout).boxPixelY}px` : `${callout.y}%`,
                '--callout-tone': callout.tone,
              } as any}
            >
              <span data-site-index={mode === 'mine_planning' ? MINE_SITE_CALLOUT_INDEX[callout.id] : undefined}>{mode==='mine_planning'&&callout.compact&&MINE_SITE_CALLOUT_SHORT_LABEL[callout.id] ? MINE_SITE_CALLOUT_SHORT_LABEL[callout.id] : mode==='mine_planning'&&miningBeat<2&&callout.id.startsWith('pit-') ? `${callout.id==='pit-0'?'North':'South'} · ${miningBeat===0?'sampling context':'grade targets'}` : callout.label}</span>
              {!callout.id.startsWith('section-end-')&&<strong>{mode==='mine_planning'&&miningBeat<2&&callout.id.startsWith('pit-') ? miningBeat===0?'Selected source traces · inspect the hole IDs':'≥3% TGC display selection · not reserves' : callout.detail}</strong>}
            </div>
          ))}
        </section>
      )}
      {(hoverTooltip ?? selectedBlockTooltip) && (
        <div
          className="tanga-three__tooltip"
          style={{
            '--tooltip-x': `${(hoverTooltip ?? selectedBlockTooltip)!.x}px`,
            '--tooltip-y': `${(hoverTooltip ?? selectedBlockTooltip)!.y}px`,
            '--tooltip-tone': `${(hoverTooltip ?? selectedBlockTooltip)!.tone}`,
          } as any}
          role={selectedBlockTooltip && !hoverTooltip ? 'status' : 'tooltip'}
          aria-label={selectedBlockTooltip && !hoverTooltip ? 'Selected 3D resource block' : '3D data tooltip'}
          data-selected={selectedBlockTooltip && !hoverTooltip ? 'true' : undefined}
        >
          <strong>{(hoverTooltip ?? selectedBlockTooltip)!.title}</strong>
          {(hoverTooltip ?? selectedBlockTooltip)!.rows.map((row) => (
            <span key={row}>{row}</span>
          ))}
          {selectedBlockTooltip && !hoverTooltip && <small className="tanga-three__tooltip-hint">Selected · Escape to clear</small>}
        </div>
      )}
      <section className={classNames('tanga-three__nav-cluster', legendItems.length === 0 && 'is-scale-only')} aria-label="Geology legend compass and scale">
        <div className="tanga-three__instrument-row">
          {/* The same compass and scale the map scenes use, rather than a second
              design. The old 3D pair diverged three ways: a different rose,
              degrees written "72 deg" instead of "72°", and — the real defect —
              the ring and the needle were both rotated by +bearing, so the needle
              never moved relative to the N/E/S/W letters and always pointed at N
              whatever the camera did. The map compass also rotates by -bearing, so
              north pointed opposite ways between 2D and 3D slides. Sharing the
              markup makes both correct by construction. */}
          <div className="tanga-deck__compass tanga-compass" aria-label={`Bearing ${Math.round(compassBearing)} degrees`}>
            <div className="tanga-compass__rose" style={{transform: `rotate(${-compassBearing}deg)`}}>
              <i className="tanga-compass__arrow" />
              <span className="tanga-compass__n">N</span>
            </div>
            <small className="tanga-compass__deg">{Math.round(compassBearing)}°</small>
          </div>
          <div className="tanga-deck__scale" aria-label="Local geology scale">
            <div>
              <span style={{width: `${navInstrument.scaleWidth}px`}} />
              <em>{navInstrument.scaleLabel}</em>
            </div>
            <small>{navInstrument.scaleDetail}</small>
          </div>
        </div>
        {mode==='subsurface'&&mappedSurfaceStage&&<div className="tanga-three__grid-reference" role="note" aria-label="Geology map grid: UTM zone 37 south, 1 kilometre reference, approximate registration">
          <span aria-hidden="true">▦</span><strong>UTM 37S</strong><span>1 km grid</span><small>Approximate map registration</small>
        </div>}
        <details ref={cameraMenuRef} className="tanga-camera-menu" onKeyDown={event=>event.stopPropagation()}>
          <summary>{mode === 'topography' ? 'Camera' : 'Camera & surface'}</summary>
          {mode !== 'topography' && surfaceControl}
        <div className="tanga-three__camera-tools" role="group" aria-label="3D camera controls">
          <button type="button" disabled={!sceneReady} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            cameraCommandHandlerRef.current?.({id: Date.now(), action: mode === 'topography' ? 'terrainProfile' : 'bottomView'});
          }}>{mode === 'topography' ? 'Oblique view' : 'Below ground'}</button>
          <button type="button" disabled={!sceneReady} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            cameraCommandHandlerRef.current?.({id: Date.now(), action: 'resetView'});
          }}>Reset view</button>
          {mode === 'subsurface' && !mappedSurfaceStage && <button type="button" disabled={!sceneReady} aria-pressed={exploded} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            setMotionPaused(false);
            setSectionEnabled(false);
            setHostOnly(false);
            setExploded(value => !value);
          }}>{exploded ? 'Reassemble rock units' : 'Animate rock separation'}</button>}
          {mode === 'resource' && <button type="button" disabled={!sceneReady} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            setMotionPaused(false);
            revealCommand.current?.('resource');
          }}>Replay block assembly</button>}
          <small>{mode === 'subsurface' ? 'Plan: drag to pan · 3D: drag to orbit' : 'Drag to orbit · Shift + drag to pan · scroll to zoom'}</small>
          {!inspectionMode && ['topography','subsurface','mine_planning'].includes(mode) && <button className="tanga-three__inspect-toggle" type="button" aria-label={mode==='subsurface'?(inspectionOpen?'Close inspection tools':'Inspection tools'):undefined} title={mode==='subsurface'?'Geology inspection tools':undefined} aria-expanded={inspectionOpen} onClick={() => setInspectionOpen(open => !open)}>{mode==='subsurface'?(inspectionOpen?'Close tools':'Inspect'):(inspectionOpen ? 'Close inspection tools' : mode==='mine_planning' ? 'Mine sequence & tools' : 'Inspection tools')}</button>}
        </div>
        </details>
        {onLayerOpacity && mode !== 'metallurgy' && <TangaTransparency layers={layerSettings} onOpacity={onLayerOpacity} variant="inspect"/>}
        {mode==='drillholes' && <div className="tanga-drill-journey-primary">
          <button type="button" disabled={!sceneReady || !journeyHole} onClick={() => {
            window.dispatchEvent(new Event('tanga:manual-exploration'));
            setMotionPaused(false);
            journeyCommand.current?.(journeyHole, journeyHole==='TGDD1009' ? (18.25 + 18.38) / 2 : undefined);
          }}>{journeyHole ? `Follow ${journeyHole}` : 'Follow recorded hole'}</button>
          {journeyReadout.includes(' m') && <output className="tanga-drill-interval-readout" aria-live="off">{journeyReadout}</output>}
        </div>}
        {mode==='resource'&&<details className="tanga-three-animation-tools" onToggle={event=>{if(event.currentTarget.open){const legend=event.currentTarget.closest('.tanga-three')?.querySelector<HTMLDetailsElement>('.tanga-three__grade-legend');if(legend?.open)legend.open=false;}}}><summary>Resource reveal</summary><button onClick={()=>{setMotionPaused(false);resourceDrillRevealCommandRef.current?.();}}>Replay source drillhole reveal</button><small>Actual assay intervals shown by hole ID and downhole depth for presentation; this is not drilling chronology.</small><button onClick={()=>{setMotionPaused(false);revealCommand.current?.('resource');}}>Replay block assembly</button><button onClick={()=>revealCommand.current?.('none')}>Restore all displayed blocks</button><button aria-pressed={motionPaused} onClick={()=>setMotionPaused(v=>!v)}>{motionPaused?'Play scene motion':'Pause scene motion'}</button><small>Spatial display reveal only; not geological formation or the estimation process.</small></details>}
        {legendItems.length > 0 && (
          <>
          {mode==='drillholes'&&<details className="tanga-three-animation-tools"><summary>Choose a drillhole</summary><label>Recorded hole<select aria-label="Drillhole journey source" value={journeyHole} onChange={e=>{setJourneyHole(e.target.value);journeyCommand.current?.(null);}}>{journeyHoles.map(id=><option key={id}>{id}</option>)}</select></label><button onClick={()=>journeyCommand.current?.(null)}>Stop journey</button><button aria-pressed={motionPaused} onClick={()=>setMotionPaused(v=>!v)}>{motionPaused?'Play scene motion':'Pause scene motion'}</button><p role="status">{journeyReadout}</p><small>The display cuts away foreground terrain. The trace follows recorded intervals, with gaps left unfilled.</small></details>}
          <div className="tanga-three__drill-legend" aria-label="Drillhole legend">
            <div className="tanga-three__drill-legend-head">
              <span>{mode === 'topography' ? 'Surface Legend' : 'Drillhole Legend'}</span>
              <strong>{mode === 'topography' ? 'Terrain context' : mode === 'metallurgy' ? 'Metallurgy support' : mode === 'subsurface' ? 'Subsurface traces' : 'Assay intervals'}</strong>
            </div>
            {mode === 'drillholes' && (
              <div className="tanga-three__assay-ramp" aria-hidden="true">
                <span>1%</span>
                <i />
                <span>8%+ TGC</span>
              </div>
            )}
            <ol>
              {legendItems.map((item) => (
                <li
                  key={`${item.label}-${item.detail}`}
                  className={classNames(
                    item.binKey && 'tanga-three__grade-item',
                    item.binKey && activeGrade === item.binKey && 'is-hovered',
                    item.binKey && lockedGrade === item.binKey && 'is-locked',
                    item.binKey && activeGrade && activeGrade !== item.binKey && 'is-dim'
                  )}
                  title={item.binKey ? 'Click to lock this grade' : undefined}
                  onPointerEnter={item.binKey ? () => setHoveredGrade(item.binKey!) : undefined}
                  onPointerLeave={item.binKey ? () => setHoveredGrade((current) => (current === item.binKey ? null : current)) : undefined}
                  onClick={item.binKey ? () => setLockedGrade((current) => (current === item.binKey ? null : item.binKey!)) : undefined}
                >
                  <i style={{backgroundColor: item.tone, boxShadow: `0 0 18px ${item.tone}`}} />
                  <span>
                    <strong>{item.label}</strong>
                    <small>{item.detail}</small>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          </>
        )}
        {mode==='subsurface' && <div className="tanga-geology-rail-body" ref={geologyRailBodyRef}>
          <div className="tanga-geology-legend-slot" hidden={inspectionMode||inspectionOpen} ref={onGeologyLegendMount}/>
          {(inspectionMode||inspectionOpen)&&geologyInspection}
        </div>}
        {mode === 'topography' && (terrainToolsMount ? createPortal(terrainTools, terrainToolsMount) : terrainTools)}
      </section>
      {mode === 'mine_planning' && <section className="tanga-mine-story" aria-label="Mining targets and animation">
        <h2>{mineSequenceActive?'Mine-site concept sequence':miningBeat>=3?'Processing & site services':miningBeat===2?'Resource blocks inside pits':'Why these pits?'}</h2>
        <div className="tanga-mine-sequence">
          <div className="tanga-mine-sequence__heading"><span>Illustrative development sequence</span><strong>{String(mineSequence).padStart(2,'0')}</strong></div>
          <input aria-label="Illustrative mine-site development sequence" type="range" min="0" max="12" step="1" disabled={!sceneReady} value={mineSequence} onChange={event=>{setMineSequence(Number(event.target.value));setMineSequenceActive(true);setMineSequencePlaying(false);setStoryPlaying(false);window.dispatchEvent(new Event('tanga:manual-exploration'));}} />
          <div className="tanga-mine-story__steps" role="group" aria-label="Concept sequence stages">
            {['Terrain', 'Excavation', 'Transfer', 'Closure'].map((label, index) => (
              <button key={label} disabled={!sceneReady} aria-pressed={mineSequenceActive && Math.min(3, Math.floor(mineSequence / 3)) === index} onClick={() => {
                setMineSequence(index === 3 ? 12 : index * 3);
                setMineSequenceActive(true);
                setMineSequencePlaying(false);
                setStoryPlaying(false);
                setMotionPaused(false);
                window.dispatchEvent(new Event('tanga:manual-exploration'));
              }}>{label}</button>
            ))}
          </div>
          <p>{[
            'Start with the terrain that sets the levels for the pits and lowland site.',
            'Inspect the North and South RF1 shells with source grade cells inside both.',
            'Follow the PaulSam conveyor concept from the uphill feed point to the lowland plant.',
            'Explore possible bench revegetation and water in the pit floor.',
          ][Math.min(3, Math.floor(mineSequence / 3))]}</p>
          <small>Illustrative sequence. Excavation extents follow RF1. Transfer and closure are study concepts.</small>
          <button disabled={!sceneReady} onClick={() => {
            if (mineSequencePlaying && !motionPaused) {
              setMineSequencePlaying(false);
              return;
            }
            if (!mineSequenceActive || mineSequence >= 12) setMineSequence(0);
            if (!mineSequenceActive || mineSequence >= 12) cameraCommandHandlerRef.current?.({id:Date.now(), action:'resetView'});
            setMineSequenceActive(true);
            setMineSequencePlaying(true);
            setStoryPlaying(false);
            setMotionPaused(false);
            window.dispatchEvent(new Event('tanga:manual-exploration'));
          }}>{mineSequencePlaying && !motionPaused ? 'Pause sequence' : 'Play concept sequence'}</button>
          {mineSequenceActive && <button onClick={() => {
            setMineSequenceActive(false);
            setMineSequencePlaying(false);
            setMineSequence(0);
            cameraCommandHandlerRef.current?.({id:Date.now(), action:'resetView'});
          }}>Return to site overview</button>}
        </div>
        {(mineSequenceActive ? mineSequence>=3&&mineSequence<9 : miningBeat===2)&&<>
          <div className="tanga-mine-story__pit-block-action">
            <button aria-pressed={revealAction==='benches'} disabled={!sceneReady} onClick={()=>cameraCommandHandlerRef.current?.({id:Date.now(),action:'revealPitBlocks'})}>{revealAction==='benches'?'Replay staged bench reveal':'Focus resource blocks inside pits'}</button>
            <small>{pitBlocksStatus==='loading'?'Loading source block cells; the site and pit cutaway remain interactive.':pitBlocksStatus==='error'?'Source block model unavailable. The RF1 shell surfaces remain viewable.':`${targetDisplayCount.toLocaleString()} grade-selected source blocks inside the RF1 optimized pit shells. Source positions, dimensions and grades are retained.`}</small>
          </div>
          <div className="tanga-mine-story__key" aria-label="Resource block grade bands">{TGC_GRADE_BINS.filter(bin=>bin.key==='low'||bin.key==='medium'||bin.key==='high'||bin.key==='very-high').map(bin=><span key={bin.key}><i style={{background:bin.color}}/>{bin.key==='low'?'3–<4.5% TGC':bin.key==='medium'?'4.5–<6% TGC':bin.key==='high'?'6–<8% TGC':'≥8% TGC'}</span>)}</div>
          <small>{pitBlocksStatus==='ready'?`${targetCount.toLocaleString()} source cells at ≥3% TGC. Display threshold, not an economic cutoff or reserve.`:'Display threshold, not an economic cutoff or reserve.'}</small>
          <button aria-pressed={targetXray} onClick={()=>setTargetXray(v=>!v)}>{targetXray?'X-ray targets on · turn off':'Enable X-ray inspection'}</button>
        </>}
        <div className="tanga-mine-story__orientation" role="group" aria-label="Site orientation">
          <button aria-pressed={mineOrientation==='plan'} disabled={!sceneReady} onClick={()=>cameraCommandHandlerRef.current?.({id:Date.now(),action:'sitePlan'})}>North-up plan</button>
          <button aria-pressed={mineOrientation==='oblique'} disabled={!sceneReady} onClick={()=>cameraCommandHandlerRef.current?.({id:Date.now(),action:'siteOblique'})}>Oblique view</button>
        </div>
        <div className="tanga-mine-story__steps" aria-label="Mining camera presets">
          {(['northPit','southPit','resetView'] as const).map((action,index)=><button key={action} disabled={!sceneReady} onClick={()=>{setStoryPlaying(false);setMiningBeat(index===2?3:2);setFocusedSource(null);cameraCommandHandlerRef.current?.({id:Date.now(),action});}}>{['North pit','South pit','Whole site'][index]}</button>)}
        </div>
        <div className="tanga-mine-story__steps" aria-label="Mine-site animation controls">
          <button onClick={()=>{window.dispatchEvent(new Event('tanga:manual-exploration'));setMineSequenceActive(false);setMineSequencePlaying(false);setMineSequence(0);setFocusedSource(null);setMotionPaused(false);setStoryPlaying(true);setStoryReplay(v=>v+1);cameraCommandHandlerRef.current?.({id:Date.now(),action:'resetView'});}}>Play evidence → concept sequence</button>
          <button aria-pressed={motionPaused} onClick={()=>setMotionPaused(v=>!v)}>{motionPaused?'Play scene motion':'Pause scene motion'}</button>
        </div>
        {miningBeat<3&&<>
        {focusedSource&&miningBeat<2&&<p aria-live="polite">{focusedSource}<br/><small>Trace colour: white context, teal ≥4.5%, copper ≥5% TGC.</small></p>}
        <div className="tanga-mine-story__steps" aria-label="Evidence to concept sequence">
          {['01 · Drill evidence','02 · Grade targets','03 · Pit concept','04 · Processing'].map((label,index)=><button key={label} aria-pressed={miningBeat===index} onClick={()=>{setStoryPlaying(false);setMiningBeat(index);}}>{label}</button>)}
        </div>
        {miningBeat===0&&<>
        <button aria-pressed={evidenceVisible} onClick={()=>setEvidenceVisible(v=>!v)}>{evidenceVisible?'Hide evidence holes':'Show evidence holes'}</button>
        <details><summary>{evidenceHoleIds.length} selected drillholes · inspect source</summary><div className="tanga-mine-story__steps">{evidenceHoleIds.map(id=><button key={id} onClick={()=>{setEvidenceVisible(true);setStoryPlaying(false);setMiningBeat(0);evidenceFocusRef.current?.(id);}}>{id}</button>)}</div><small>Actual source interval coordinates. Spatially distributed collars within the crest footprints; not chosen by highest grade. These show nearby sampling, not verified hole-to-block provenance. No surface snapping; markers locate the first available interval. Use the camera reset to return to both pits.</small></details>
        </>}
        <p>{['Start with sampling: inspect eight spatially selected source drillholes.','Locate grade-selected cells from the source block model; display bands are not economic cutoffs.','Reveal the conceptual benches around the selected blocks. This is not an optimised reserve shell.','Bring the processing complex into the site story; material flow remains illustrative.'][miningBeat]}</p>
        </>}
        <details><summary>Explore processing equipment</summary>
          <button onClick={()=>{setPlantCutaway(true);setPlantProcess('all');setStoryPlaying(false);setMiningBeat(3);cameraCommandHandlerRef.current?.({id:Date.now(),action:'plantDetail'});}}>Inspect whole processing plant</button>
          <div className="tanga-mine-story__steps">{[['feed','ROM & crushing'],['milling','Milling & cyclones'],['flotation','Flotation cells'],['thickening','Thickener & water'],['dewatering','Filter press & dryer'],['product','Product silos']].map(([id,label])=><button key={id} onClick={()=>{setPlantCutaway(true);setPlantProcess(id);setStoryPlaying(false);setMiningBeat(3);cameraCommandHandlerRef.current?.({id:Date.now(),action:'plantDetail',stage:id});}}>{label}</button>)}</div>
          <button aria-pressed={plantCutaway} onClick={()=>{const open=!plantCutaway;setPlantCutaway(open);setStoryPlaying(false);setMiningBeat(3);cameraCommandHandlerRef.current?.({id:Date.now(),action:'plantDetail',stage:PLANT_CAMERA_STAGE_FOR_FOCUS[plantProcess]});}}>{plantCutaway?(plantProcess==='all'?'Close plant roofs':'Close selected roof'):(plantProcess==='all'?'Open plant roofs':'Open selected roof')}</button>
          <label>Process focus<select aria-label="Plant process focus" value={plantProcess} onChange={e=>{const focus=e.target.value;setPlantProcess(focus);setPlantCutaway(focus!=='all');setStoryPlaying(false);setMiningBeat(3);cameraCommandHandlerRef.current?.({id:Date.now(),action:'plantDetail',stage:PLANT_CAMERA_STAGE_FOR_FOCUS[focus]});}}><option value="all">Whole campus</option><option value="feed">ROM & crushing</option><option value="milling">Milling & cyclones</option><option value="flotation">Flotation cells</option><option value="thickening">Thickener & water</option><option value="dewatering">Filter press & dryer</option><option value="product">Product silos</option></select></label>
          <small>Six connected process areas in site coordinates. Illustrative equipment and cut/fill pad; earthworks, slopes and the plant arrangement require engineering.</small>
        </details>
        <small>{haulStatus==='loading'?'Preparing a conceptual pit-to-feed vehicle cue':haulCount ? `${haulCount} illustrative truck follows a generated route from the candidate pit toward the approximate mapped feed point. PaulSam estimates about 2 km mine-to-feed; the report does not georeference the road centerline, so this displayed route is not that measured alignment.` : 'No terrain-screened pit-to-feed route is available; the conceptual pit ramp remains visible without a moving truck.'}<br/>The separate conveyor cue follows the report-traced alignment; motion is presentation pacing, not throughput, operating speed or schedule.<br/>Roadside swale cues are illustrative only; no stormwater alignment, hydraulic design, flow direction or discharge point is sourced.</small>
        <details><summary>Pit inspection animations</summary><button disabled={!sceneReady} onClick={()=>{setStoryPlaying(false);setMiningBeat(2);setMotionPaused(false);setTargetXray(false);revealCommand.current?.('benches');}}>Reveal benches in steps</button><button onClick={()=>{setTargetXray(false);revealCommand.current?.('none');}}>Restore whole pits</button><small>{revealAction==='pitcut'?'Grade-selected blocks are visible through the pit cutaway; their source positions and display thresholds are unchanged.':'Illustrative pit and block-model view; benches are not an optimised reserve shell.'}</small></details>
        <details><summary>Reserve &amp; finance basis</summary><p>No verified ore-reserve estimate or financial model is connected to these envelopes. No production rate, recovery, NPV or full-extraction claim is implied.</p></details>
      </section>}
      {mode==='subsurface'&&crossSource&&<GeologyCrossSections source={crossSource} loadSectionBlocks={loadBlocks} onView={(section,flat,move)=>crossViewRef.current?.(section,flat,move)}/>}
      {mode === 'metallurgy' && <MetallurgyVisualStory paused={motionPaused} onToggle={()=>setMotionPaused(v=>!v)}/>}
      {mode === 'resource' && (resourceToolsMount ? createPortal(resourceTools, resourceToolsMount) : resourceTools)}
    </section>
    {visible && /failed|unavailable|exceeded|could not|no contained/i.test(status) && typeof document !== 'undefined' && createPortal(
      <div role="alert" className="tanga-three__load-error"><span>{status}</span><button type="button" onClick={onRetry}>{mode === 'drillholes' ? 'Retry drilling data' : 'Retry this scene'}</button></div>,
      document.body
    )}
    </>
  );
}
