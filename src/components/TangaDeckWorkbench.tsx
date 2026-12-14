'use client';

import {FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import dynamic from 'next/dynamic';
import {DeckGL} from '@deck.gl/react';
import {BitmapLayer, ColumnLayer, GeoJsonLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer} from '@deck.gl/layers';
import {FlyToInterpolator, LightingEffect, AmbientLight, DirectionalLight} from '@deck.gl/core';
import {PRESENTATION_SUN as SUN_DIR} from '@/lib/deck/presentation-light';
import {WebMercatorViewport} from '@math.gl/web-mercator';
import {ArrowDown, ArrowUp, Box, Copy, Eye, EyeOff, Layers, ChevronLeft, ChevronRight, FlaskConical, HelpCircle, Info, ListOrdered, Maximize2, MessageSquare, Mic, Minimize2, Mountain, NotebookText, Pause, Play, RotateCw, Route, Ship, Square, Sun, TrainFront, X, Zap, ZoomIn, ZoomOut} from 'lucide-react';
import {setWorkerUrl} from 'maplibre-gl';
import {Map, type MapRef} from 'react-map-gl/maplibre';
import {TANGA_INSERT_PROJECT, graphitePeerRows, type GraphitePeerProject} from '@/data/graphitePeerProjects';
import proj4 from 'proj4';
import {assetUrl} from '@/lib/asset-url';
import {formatIntercept, interceptTone} from '@/lib/assay/intercepts';
import {placeLabels, type Rect} from '@/lib/labels/declutter';
import {loadHiresDem, type HiresDem} from '@/lib/terrain/hires-dem';
import {
  FALLBACK_RELIEF,
  formatReliefWindow,
  loadProjectRelief,
  reliefSourceLabel,
  type ReliefStats,
} from '@/lib/terrain/relief';
import TangaStoryVideoHero from './TangaStoryVideoHero';
import DeckHoverGuide from './DeckHoverGuide';
import EvidenceReplay from './EvidenceReplay';
import TangaInfoSlide, {type InfoSlideId} from './TangaInfoSlide';
import {TangaChapterStoryPanel, TangaEvidenceDrawer, TangaMilestoneStage} from './TangaStoryPanels';
import TangaPeerBenchmark from './TangaPeerBenchmark';
import TangaStoryCue from './TangaStoryCue';
import TangaCinematicChrome from './TangaCinematicChrome';
import TangaCinemaLayer from './TangaCinemaLayer';
import type {CinemaFilm} from './TangaFilmOverlay';
import TangaScrubber from './TangaScrubber';
import TangaHexWipe from './TangaHexWipe';
import {toggleAmbientSound} from '@/lib/deck/ambient-sound';
import {REMOTE_CHANNEL, isRemoteCommand} from '@/lib/deck/remote-channel';
import TangaFlakeFlight from './TangaFlakeFlight';
import TangaGeologyMapStage, {type GeologyUnitSelection} from './TangaGeologyMapStage';
import {DEVELOPMENT_SITE, type DevelopmentView} from '@/data/tanga-development';
import {TANGA_STORY, EXECUTIVE_STORY_SECONDS} from '@/data/tanga-story';
import {type TangaChapterId, WORK_MILESTONES} from '@/data/tanga-evidence';
import {DECK_LAYERS, DEFAULT_LAYER_SETTINGS, type DeckLayerId, type DeckLayerSettings} from '@/lib/deck/layers';
import {MAPPED_SURFACE_UNITS} from '@/lib/deck/geology-palette';
import {presentationBuild} from '@/lib/presentation-build';
import {createOpsBridge, type OpsBridge} from '@/lib/deck/mine-ops-replay';
import {TangaMineOpsPanel} from './TangaMineOpsPanel';
import {
  DECK_PRELOAD_ASSETS,
  DECK_PRELOAD_ASSET_LABELS,
  prepareDeckAssets,
  preloadDeckAssets,
  type DeckAssetPreparationItem,
  type DeckPreloadStage,
} from '@/lib/preload-deck-assets';
import {
  type CameraAction,
  type CommandIntent,
  type ResourceFocus,
  type RouteTarget,
  type WorkbenchMode,
  commandWantsTangaRanking,
  repairVoiceCommand,
  ruleIntent,
  stripWakePhrase,
} from '@/lib/tanga-voice-command';
import {DRILLHOLE_DEPTH_SCALE} from '@/lib/deck/drill-display';

// MapLibre GL JS v6 ships its worker as an ESM asset. Give Turbopack the
// emitted same-origin URL explicitly so production and Worker builds do not
// fall back to the missing implicit worker path.
setWorkerUrl(new URL('maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).toString());

// Named loader so we can prefetch the (525 KB) Three.js chunk in the background
// while the user is still on the early map scenes — the first 3D scene then
// renders instantly instead of downloading on arrival.
const loadThreeSceneModule = () => import('./TangaThreeGeologyScene');

// Type-only, so importing these does not pull the Three.js chunk into the
// initial bundle and undo the dynamic split above.
type LabelDensity = import('./TangaThreeGeologyScene').LabelDensity;
type SceneAssayFacts = import('./TangaThreeGeologyScene').AssayFacts;
type ThreeSceneRecoveryView = import('./TangaThreeGeologyScene').WebGlRecoveryView;

/** Scenes where the drilling is on screen, so an intercept panel makes sense. */
const INTERCEPT_PANEL_MODES = new Set<WorkbenchMode>(['drillholes', 'subsurface', 'resource']);

/** Scenes looking at the subsurface, where a depth bracket is meaningful. */
const DEPTH_BRACKET_MODES = new Set<WorkbenchMode>(['subsurface', 'resource', 'mine_planning']);

/** Button and tooltip copy for each annotation-density tier. */
const LABEL_DENSITY_COPY: Record<LabelDensity, {label: string; title: string}> = {
  key: {label: 'Key labels', title: 'Key labels — story callouts + strongest intercept'},
  all: {label: 'All data labels', title: 'All data labels — every strong intercept that fits'},
  off: {label: 'Labels off', title: 'Labels off — clean stage'},
};
const TangaThreeGeologyScene = dynamic(loadThreeSceneModule, {
  ssr: false,
  loading: () => (
    <section className="tanga-three tanga-three--loading is-visible" aria-label="Loading 3D scene">
      <div className="tanga-three__loader tanga-three__loader--branded">
        <div className="tanga-three__loader-spinner" aria-hidden="true"><i /><i /><i /></div>
        <strong>Rendering the deposit in 3D</strong>
        <small>Building terrain, drillholes and the resource model&hellip;</small>
      </div>
    </section>
  ),
});

declare global {
  interface Window {
    SpeechRecognition?: any;
    webkitSpeechRecognition?: any;
  }
}

type VoiceState = 'idle' | 'permission-needed' | 'listening' | 'executing' | 'blocked';
type StoryHeroState = 'playing' | 'complete' | 'dismissed' | 'error';
type SceneLoadState = 'idle' | 'loading' | 'ready' | 'degraded' | 'error';
type AssetQuality = 'preview' | 'standard' | 'high';
type GraphitePeerProjectRow = ReturnType<typeof graphitePeerRows>[number];

type ThreeCameraAction = 'geologyPlan' | 'geologyTilt' | 'geologyDepth' | 'resetView' | 'terrainProfile' | 'developmentOverview' | 'sitePlan' | 'siteOblique' | 'feedPoint' | 'opsOverview' | 'siteServices' | 'tailingsView' | 'wasteView' | 'campusView' | 'plantDetail' | 'northPit' | 'southPit' | 'revealPitBlocks' | 'zoomIn' | 'zoomOut' | 'tiltUp' | 'projectAngle' | 'revealSection' | 'restoreSection' | 'bottomView' | 'rotateDegrees' | 'orbit360' | 'orbitVertical360';

const DEVELOPMENT_CAMERAS:Record<DevelopmentView,ThreeCameraAction>={overview:'developmentOverview',feed:'feedPoint',plant:'plantDetail',services:'siteServices',tailings:'tailingsView',waste:'wasteView',campus:'campusView'};

type ThreeCameraCommand = {
  id: number;
  action: ThreeCameraAction;
  degrees?: 90 | 180 | 360;
  pitIndex?: number;
  stage?: string;
  roofOpen?: boolean;
};

type ThreeLoadReport = {
  scene: SceneLoadState;
  terrain: SceneLoadState;
  quality: AssetQuality;
  message: string;
  elapsedMs?: number;
};

type LoadStage = {
  id: string;
  label: string;
  state: SceneLoadState;
  detail: string;
};

type FallbackPreflightResult = {
  mode: WorkbenchMode;
  kind: '3D' | 'Map';
  ok: boolean;
  status: number | null;
  contentType: string;
  dimensions: string;
};

type ReadinessAsset = {label:string;path:string;required:boolean};
type AssetReadinessResult = {mode:WorkbenchMode;checkedAt:string;items:Array<ReadinessAsset&{status:number|null;contentType:string;bytes:number|null;ok:boolean}>};
type AllChapterAssetReadinessResult = {checkedAt:string;chapters:Array<{mode:WorkbenchMode;items:Array<ReadinessAsset&{status:number|null;contentType:string;bytes:number|null;ok:boolean}>}>};
type DeckPreparationState = {running:boolean;cancelling:boolean;startedAt:string;completedAt:string|null;items:Record<string,DeckAssetPreparationItem>};

const TERRAIN_READINESS_ASSETS:ReadinessAsset[]=[
  {label:'Terrain metadata',path:'/terrain_hires_meta.json?v=registered-grid-v2',required:true},
  {label:'Terrain elevation grid',path:'/terrain_context_512.bin?v=registered-grid-v2',required:true},
  {label:'Survey elevation grid',path:'/survey_height_hires.bin?v=registered-grid-v2',required:true},
  {label:'Survey coverage mask',path:'/survey_coverage_hires.bin?v=registered-grid-v2',required:true},
];
const TERRAIN_TEXTURE_READINESS_ASSET:ReadinessAsset={label:'Survey terrain imagery',path:'/terrain_texture_hires.jpg?v=survey-2026-10-21',required:true};
const ASSAY_READINESS_ASSET:ReadinessAsset={label:'Assay intervals',path:'/assay_data.geojson',required:true};
const LITHOLOGY_READINESS_ASSET:ReadinessAsset={label:'Lithology intervals',path:'/lithology_data.geojson',required:false};
const CHAPTER_READINESS_ASSETS:Partial<Record<WorkbenchMode,ReadinessAsset[]>>={
  project:[
    {label:'Project boundary',path:'/generated/boundaries.geojson',required:true},
    {label:'Surface roads',path:'/generated/roads.geojson',required:true},
    {label:'Settlement labels',path:'/generated/labels.geojson',required:true},
    {label:'Vegetation context',path:'/generated/trees.geojson',required:true},
  ],
  topography:[...TERRAIN_READINESS_ASSETS],
  drillholes:[...TERRAIN_READINESS_ASSETS,TERRAIN_TEXTURE_READINESS_ASSET,ASSAY_READINESS_ASSET,LITHOLOGY_READINESS_ASSET],
  subsurface:[...TERRAIN_READINESS_ASSETS,TERRAIN_TEXTURE_READINESS_ASSET,{label:'Interpreted geology model',path:'/geologicalModel.glb',required:true},ASSAY_READINESS_ASSET,LITHOLOGY_READINESS_ASSET],
  resource:[...TERRAIN_READINESS_ASSETS,TERRAIN_TEXTURE_READINESS_ASSET,ASSAY_READINESS_ASSET,LITHOLOGY_READINESS_ASSET,{label:'Reported resource block model',path:'/resource_blocks_v1.bin',required:true}],
  mine_planning:[...TERRAIN_READINESS_ASSETS,TERRAIN_TEXTURE_READINESS_ASSET,{label:'Reported resource block model',path:'/resource_blocks_v1.bin',required:true},ASSAY_READINESS_ASSET,LITHOLOGY_READINESS_ASSET],
  metallurgy:[...TERRAIN_READINESS_ASSETS,TERRAIN_TEXTURE_READINESS_ASSET,ASSAY_READINESS_ASSET,LITHOLOGY_READINESS_ASSET],
};

function chapterReadinessText(stages?: LoadStage[]) {
  if (!stages) return 'Not visited';
  if (stages.some(stage => stage.state === 'error')) return 'Issue';
  if (stages.some(stage => stage.state === 'loading')) return 'Loading';
  if (stages.some(stage => stage.state === 'degraded')) return 'Fallback';
  return stages.some(stage => stage.state === 'ready') ? 'Ready' : 'Standby';
}

function chapterReadinessDetail(stages?: LoadStage[]) {
  if (!stages) return 'Not checked in this session';
  return stages.map(stage => `${stage.label}: ${sceneStateText(stage.state)}`).join(' · ');
}

function preparationSize(bytes:number){
  if(bytes<=0)return '0 B';
  if(bytes<1_000_000)return `${Math.max(1,Math.round(bytes/1000))} KB`;
  return `${(bytes/1_000_000).toFixed(1)} MB`;
}

const CHAPTER_READINESS_STORAGE_KEY='tanga:chapter-readiness:v1';
function readChapterReadiness(raw:string|null):Partial<Record<WorkbenchMode,LoadStage[]>>{
  if(!raw)return {};
  try{
    const parsed=JSON.parse(raw) as Record<string,unknown>;
    const validModes=new Set(STORY_STEPS.map(step=>step.mode));
    const validStates=new Set<SceneLoadState>(['idle','loading','ready','degraded','error']);
    const result:Partial<Record<WorkbenchMode,LoadStage[]>>={};
    for(const [mode,value] of Object.entries(parsed)){
      if(!validModes.has(mode as WorkbenchMode)||!Array.isArray(value))continue;
      const stages=value.filter((item):item is LoadStage=>Boolean(item&&typeof item==='object'
        &&typeof (item as LoadStage).id==='string'
        &&typeof (item as LoadStage).label==='string'
        &&validStates.has((item as LoadStage).state)
        &&typeof (item as LoadStage).detail==='string'));
      if(stages.length===4)result[mode as WorkbenchMode]=stages;
    }
    return result;
  }catch{return {};}
}

type DeckViewState = {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch: number;
  bearing: number;
  transitionDuration?: number;
  transitionInterpolator?: unknown;
  transitionEasing?: (t: number) => number;
};

// Cinematic ease-in-out cubic — camera flights glide in and settle out (a calm,
// geolibre-style move) instead of a linear snap.
const cinematicEase = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const CINEMATIC_FLY = () => new FlyToInterpolator({curve: 1.55});
const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const mapFlightDuration = (duration: number) => prefersReducedMotion() ? 0 : duration;

type GeoJsonFeature = {
  type: 'Feature';
  geometry: {
    type: string;
    coordinates: any;
  };
  properties?: Record<string, any>;
};

type RoadPath = {
  path: Array<[number, number, number]>;
  highway: string;
  name: string;
};

type LegendItem = {
  label: string;
  detail: string;
  tone: string;
};

type SlideFact = {
  label: string;
  value: string;
};

type PromptChip = {
  label: string;
  command: string;
  tone: string;
};

type RouteInfo = {
  target: RouteTarget;
  targetLabel: string;
  path: Array<[number, number, number]>;
  distanceMeters: number;
  durationSeconds: number;
  source: 'osrm' | 'fallback';
};

type StoryStep = {
  mode: WorkbenchMode;
  act: string;
  label: string;
  command: string;
  tone: string;
};

type StoryShot = {
  id: string;
  label: string;
  detail: string;
  view?: DeckViewState;
  threeAction?: ThreeCameraAction;
};

type SceneTransitionState = {
  active: boolean;
  key: number;
  target: 'map' | 'model';
  fromMode: WorkbenchMode;
  toMode: WorkbenchMode;
  direction: 'forward' | 'back' | 'jump';
  // Semantic travel: descending into the 3D model, pulling back out to the map,
  // or moving sideways between two scenes of the same kind.
  travel: 'dive' | 'surface' | 'lateral';
  label: string;
  detail: string;
};

type SceneCallout = {
  id: string;
  label: string;
  detail: string;
  boxX: number;
  boxY: number;
  tone: string;
  anchor?: {
    /** Geographic source coordinates projected by the active MapLibre view. */
    space: 'EPSG:4326';
    lon: number;
    lat: number;
    elevationOffset?: number;
  };
  side?: 'left' | 'right' | 'top' | 'bottom';
  offset?: {x: number; y: number};
};

function wgs84Anchor(point: {lon: number; lat: number}, elevationOffset?: number): NonNullable<SceneCallout['anchor']> {
  return {space: 'EPSG:4326', ...point, ...(elevationOffset === undefined ? {} : {elevationOffset})};
}

type ProjectedSceneCallout = SceneCallout & {
  boxPixelX: number;
  boxPixelY: number;
  anchorPixelX: number | null;
  anchorPixelY: number | null;
};

type RouteProfile = {
  points: string;
  minElevation: number;
  maxElevation: number;
  distanceLabel: string;
  durationLabel: string;
  targetLabel: string;
  source: 'osrm' | 'fallback';
};

const PROJECT_CENTER = {lon: 38.785, lat: -4.813};
const PROJECT_PORT_DISTANCE = '72 km';
const TOPO_BOUNDS: [number, number, number, number] = [38.72, -5.12, 39.17, -4.72];
const TOPO_VERTICAL_EXAGGERATION = 4.65;
const DEFAULT_MODE: WorkbenchMode = 'project';
const METERS_PER_DEGREE_LAT = 110_540;
const METERS_PER_DEGREE_LON = 111_320 * Math.cos((PROJECT_CENTER.lat * Math.PI) / 180);

const ROUTE_TARGETS: Record<RouteTarget, {label: string; lon: number; lat: number; kind: string}> = {
  port: {label: 'Tanga Port', lon: 39.105, lat: -5.064, kind: 'port'},
  power: {label: 'Hale Hydroelectric Power Station', lon: 38.6145868, lat: -5.2980925, kind: 'power'},
  rail: {label: 'Tanga rail terminal', lon: 39.101, lat: -5.073, kind: 'rail'},
};

const POWER_GRID_NODES = [
  {
    id: 'hale-hydro',
    name: 'Hale Hydroelectric Power Station',
    shortName: 'Hale',
    lon: 38.6145868,
    lat: -5.2980925,
    distanceKm: 57.1,
    type: 'Hydro / grid node',
    detail: 'Real OSM location',
  },
  {
    id: 'new-pangani-falls',
    name: 'New Pangani Falls Hydroelectric Power Station',
    shortName: 'New Pangani Falls',
    lon: 38.6592532,
    lat: -5.349903,
    distanceKm: 61.3,
    type: 'Hydro / grid node',
    detail: 'Real OSM location',
  },
];

// Semantic 3-category site palette (was 5+ arbitrary hues — teal/yellow/slate/
// sky/red — which read as random coloured boxes on the imagery). Now:
//   INFRA    cool cyan-slate — built infrastructure (plant, crusher, admin…)
//   WATER    muted blue      — water management
//   MATERIAL muted amber     — ore / product stockpiles (the "value")
const MINE_INFRA_COLOR: [number, number, number, number] = [128, 196, 214, 168];
const MINE_WATER_COLOR: [number, number, number, number] = [70, 158, 210, 132];
const MINE_MATERIAL_COLOR: [number, number, number, number] = [226, 168, 82, 170];

const HYPOTHETICAL_MINE_FACILITIES = [
  {id: 'process-plant', name: 'Hypothetical processing plant', east: 0, north: 0, width: 260, depth: 126, height: 36, bearing: -18, color: MINE_INFRA_COLOR, detail: 'Low-relief DEM plant pad'},
  {id: 'crusher', name: 'Primary crusher', east: -310, north: 115, width: 145, depth: 82, height: 26, bearing: -18, color: MINE_INFRA_COLOR, detail: 'Concept ROM front end'},
  {id: 'workshop', name: 'Workshop and stores', east: 210, north: -240, width: 190, depth: 92, height: 18, bearing: 12, color: MINE_INFRA_COLOR, detail: 'Concept maintenance area'},
  {id: 'admin', name: 'Admin / gatehouse', east: 330, north: 130, width: 86, depth: 54, height: 12, bearing: 10, color: MINE_INFRA_COLOR, detail: 'Concept site office'},
  {id: 'substation', name: 'Mine substation', east: -190, north: -260, width: 104, depth: 72, height: 16, bearing: 4, color: MINE_INFRA_COLOR, detail: 'Concept grid tie-in'},
  {id: 'water-pond', name: 'Water pond', east: -470, north: -285, width: 260, depth: 156, height: 3, bearing: 18, color: MINE_WATER_COLOR, detail: 'Concept water management'},
];

const HYPOTHETICAL_MINE_POINTS = [
  {id: 'rom-pad', name: 'ROM stockpile', east: -540, north: 210, radius: 92, height: 30, color: MINE_MATERIAL_COLOR, detail: 'Concept ore stockpile'},
  {id: 'product-stockpile', name: 'Product stockpile', east: 270, north: -60, radius: 76, height: 22, color: MINE_MATERIAL_COLOR, detail: 'Concept concentrate loadout'},
  {id: 'process-tanks', name: 'Process tanks', east: 50, north: 140, radius: 34, height: 42, color: MINE_INFRA_COLOR, detail: 'Concept reagent/water tanks'},
];

const MODE_LABELS: Record<WorkbenchMode, string> = {
  work_completed: 'Work completed',
  ranking: 'Graphite peers',
  tanzania: 'Tanzania context',
  project: 'Project focus',
  topography: 'Topography',
  accessibility: 'Accessibility',
  drillholes: 'Drillholes',
  subsurface: 'Subsurface',
  resource: 'Resource model',
  mine_planning: 'Mine plan',
  metallurgy: 'Metallurgy',
  comparison: 'Next decisions',
};

const SLIDE_FACTS: Record<WorkbenchMode, SlideFact[]> = {
  work_completed: [{label: 'Evidence', value: 'Survey · drilling · MRE · testwork'}],
  ranking: [
    {label: 'Basis', value: 'Reported contained graphite'},
    {label: 'Peer set', value: 'Selected 2023 benchmark'},
    {label: 'Tanga slot', value: '#5 after Indicated MRE'},
  ],
  tanzania: [
    {label: 'Region', value: 'Tanga, NE Tanzania'},
    {label: 'District', value: 'Mkinga'},
    {label: 'Coast link', value: '72 km to Tanga Port'},
  ],
  // This scene answers "what ground do we control", so it states tenure, not
  // tonnage. The resource figures live on the resource scene, where the block
  // model is on screen to back them up; repeating them here made the licence
  // slide read as a second resource slide with a map behind it.
  project: [
    {label: 'Setting', value: 'Maramba · Mkinga · Tanga'},
    {label: 'Survey', value: 'August 2025'},
    {label: 'Boundary', value: 'Provisional display outline'},
  ],
  topography: [
    {label: 'Survey', value: 'August 2025 aerial DTM'},
    {label: 'Source spacing', value: '0.66 m'},
    {label: 'Presentation mesh', value: '≈7.4 m · 1× vertical'},
  ],
  accessibility: [
    {label: 'Hale hydro', value: '57.1 km direct'},
    {label: 'New Pangani', value: '61.3 km direct'},
    {label: 'Plant pad', value: 'Low DEM relief'},
  ],
  drillholes: [
    {label: 'Campaign', value: '2022-2025 drilling'},
    {label: 'Composite', value: '2 m intervals'},
    {label: 'QAQC', value: 'MRE-ready dataset'},
  ],
  subsurface: [
    {label: 'Host rock', value: 'Graphitic schist'},
    {label: 'Estimate', value: 'Ordinary kriging'},
    {label: 'Domains', value: 'Oxide/transition/fresh'},
  ],
  resource: [
    {label: 'Total', value: '183 Mt @ 4.86% TGC'},
    {label: 'Indicated', value: '148 Mt @ 4.94% TGC'},
    {label: 'Inferred', value: '35 Mt @ 4.52% TGC'},
  ],
  mine_planning: [
    {label: 'Design', value: 'Conceptual only'},
    {label: 'Footprints', value: 'Containment checked'},
    {label: 'Licence', value: 'Provisional boundary'},
  ],
  metallurgy: [
    {label: 'Concentrate', value: '>97% TC · all 8 composites'},
    {label: 'Optimisation tests', value: '93.0% oxide · 94.4% fresh'},
    {label: 'Variation', value: 'TDM004: 75.8% recovery'},
  ],
  comparison: [
    {label: 'Peer slot', value: '#5 in selected set'},
    {label: 'Metallurgy', value: '>97% TC concentrate'},
    {label: 'Logistics', value: 'Port / power / rail context'},
  ],
};

type DataTableRow = {group?: string; cells?: string[]; emphasis?: boolean};

type ModeDataTable = {
  title: string;
  source: string;
  columns: string[];
  rows: DataTableRow[];
};

// Sourced from the AMC "Tanga Graphite Mineral Resource Estimate" (19 Dec 2025):
// Table I (Mineral Resource >3% TGC) and Table II (flake size / TC grade).
const MODE_DATA_TABLES: Partial<Record<WorkbenchMode, ModeDataTable>> = {
  topography: {
    title: 'Surveyed Terrain',
    source: 'August 2025 aerial DTM · EPSG:32737 · elevation datum not stated',
    columns: ['Metric', 'Value', ''],
    rows: [
      {cells: ['Minimum elevation', '365 m', '']},
      {cells: ['Maximum elevation', '914 m', '']},
      {cells: ['Relief range', '549 m', ''], emphasis: true},
      {cells: ['Survey source grid', '0.66 m', '']},
      {cells: ['Valid survey cells', '17% of scene tile', '']},
      {cells: ['Scene mesh spacing', '≈7.4 m', '']},
      {cells: ['Vertical display', '1:1', '']},
    ],
  },
  accessibility: {
    title: 'Infrastructure Access',
    source: 'Project-to-port distance supplied for the project; mapped road route is shown separately',
    columns: ['Destination', 'Distance', ''],
    rows: [
      {cells: ['Tanga Port', PROJECT_PORT_DISTANCE, ''], emphasis: true},
      {cells: ['Hale hydro station', '57 km', '']},
      {cells: ['New Pangani Falls', '61 km', '']},
      {cells: ['Tanga rail terminal', 'coastal link', '']},
      {cells: ['Grid power', 'hydro nodes < 62 km', '']},
    ],
  },
  resource: {
    title: 'Mineral Resource Estimate',
    source: 'JORC 2012 · >3% TGC cut-off · AMC · Nov 2025',
    columns: ['Class', 'Mt', 'TGC %'],
    rows: [
      {cells: ['Indicated', '148', '4.94']},
      {cells: ['Inferred', '35', '4.52']},
      {cells: ['Total', '183', '4.86'], emphasis: true},
    ],
  },
  drillholes: {
    title: 'Diamond Drilling',
    source: 'AMC MRE §3.2 · 2024-25 campaign · Geofields Tanzania',
    columns: ['Metric', 'Value', ''],
    rows: [
      {cells: ['Holes', '100', '']},
      {cells: ['Metres drilled', '≈10 km', '']},
      {cells: ['TGC assays', '3,728', '']},
      {cells: ['Core diameter', 'HQ / NQ', ''], emphasis: true},
    ],
  },
  mine_planning: {
    title: 'Conceptual site layout',
    source: 'Original block coordinates + provisional project boundary',
    columns: ['Constraint', 'Assumption', ''],
    rows: [
      {cells: ['Screening threshold', '3% TGC (not economic)', '']},
      {cells: ['Vertical levels', '10 m conceptual', '']},
      {cells: ['Batter / berm', '70° / 6.36 m concept', '']},
      {cells: ['Plant campus', '960 × 672 m', 'Conceptual']},
      {cells: ['Planning margin', '20 m around plant', '']},
      {cells: ['Containment', 'Full footprints tested', '']},
      {cells: ['Licence', 'Legal boundary unconfirmed', ''], emphasis: true},
      {cells: ['Design status', 'Not optimised / not a reserve', '']},
    ],
  },
  metallurgy: {
    title: 'Flotation Concentrate',
    source: 'IMO Final Report Rev. 0, Table 2 · AMC MRE, Table II',
    columns: ['Metric', 'Result', ''],
    rows: [
      {cells: ['Final cleaner concentrate', '>97% TC · all 8', '']},
      {cells: ['TDM006 · oxide optimisation', '98.4% TC · 93.0% recovery', '']},
      {cells: ['TDM001 · fresh optimisation', '98.6% TC · 94.4% recovery', '']},
      {cells: ['TDM004 · recovery outlier', '75.8% · 1.83% carbonate', ''], emphasis: true},
      {cells: ['Fresh · TDM001–005', '34.6–65.2% +150 µm', '']},
      {cells: ['Oxide · TDM006–007', '57.1–67.2% +150 µm', '']},
      {cells: ['TDM008 · kaolinised*', '72.7% +150 µm', '']},
      {cells: ['*IMO: Fresh / Kaolin; AMC: oxide / kaolinised.', '', '']},
    ],
  },
};

const CHAPTER_GUIDANCE: Record<WorkbenchMode, {focus: string; bridge: string}> = {
  work_completed: {focus: 'Inspect the four dated evidence milestones.', bridge: 'Read the surveyed landscape before going underground.'},
  ranking: {focus: 'Start with the published ten-project benchmark, then introduce the reported Tanga MRE. Tanga places fifth within this dated comparison set by contained graphite; this is not a current census of every deposit.', bridge: 'Explore how a mine concept could fit the ground.'},
  tanzania: {focus: 'Orient the audience from country to coast to project. Allow the camera to settle before introducing the next scale.', bridge: 'With the location established, review the dated work behind the project.'},
  project: {focus: 'Trace the existing project boundary. It is the unchanged presentation constraint, not a newly verified legal survey.', bridge: 'First, place Tanga within Tanzania and the coastal region.'},
  topography: {focus: 'Read ridges, slopes and valleys from an oblique view. Distinguish observed relief from engineering assumptions about access and drainage.', bridge: 'Now follow the drillholes that sample beneath this measured surface.'},
  subsurface: {focus: 'Follow the TGF002 sample crosswalk through petrography, drillhole and assay records. Explain that interpreted contacts extend between observations.', bridge: 'Use this geological framework to read the reported estimate and grade distribution.'},
  drillholes: {focus: 'Show the recorded drill traces and the source core example. Separate sampled evidence from the spaces between holes.', bridge: 'The holes provide observations for the geological interpretation.'},
  resource: {focus: 'Rotate the registered grade blocks and explain the legend. A 3% display threshold is not an economic cutoff; the visual model alone does not establish reserves.', bridge: 'Next, put the reported estimate in context using a consistent graphite measure.'},
  mine_planning: {focus: 'Separate the conceptual pits from the uphill feed station and lowland processing candidate traced from PaulSam’s June 2023 map. The report uses candidate 2 as a planning assumption; facilities and conveyor supports remain illustrative.', bridge: 'Next, examine the laboratory testwork behind the processing questions.'},
  metallurgy: {focus: 'Distinguish concentrate carbon, graphite recovery and flake-size distribution. Follow the illustrative liberation, flotation, dewatering and characterisation sequence; deck summaries remain pending laboratory-report verification.', bridge: 'Producing a concentrate is one step; connecting the site to logistics is the next.'},
  accessibility: {focus: 'Move from the site to transport connections. Show the geographic relationship without implying that access, capacity or development permissions are secured.', bridge: 'Bring the evidence and remaining development decisions back into one closing view.'},
  comparison: {focus: 'Close on the evidence gaps that matter: dataset reconciliation, study confidence and development constraints. Invite discussion around those next decisions.', bridge: 'Open Sources & basis or switch to Explore for detailed inspection.'},
};

const COVER_COAST_VIEW: DeckViewState = {
  longitude: 35.9, latitude: -6.1, zoom: 2.75, pitch: 27, bearing: -8,
};

const VIEW_STATES: Record<WorkbenchMode, DeckViewState> = {
  work_completed: {longitude: 38, latitude: -6.4, zoom: 1.75, pitch: 0, bearing: 0},
  ranking: {longitude: 30, latitude: 12, zoom: 1.55, pitch: 0, bearing: 0},
  tanzania: {longitude: 37.8, latitude: -5.85, zoom: 4.85, pitch: 0, bearing: 0},
  // Keep the full tall boundary inside the map's safe rectangle above the
  // chapter navigator and to the left of the evidence card. The next authored
  // shot intentionally returns to the closer tested-ground composition.
  project: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 11.65, pitch: 34, bearing: 18},
  topography: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.4, pitch: 54, bearing: 26},
  // Framed on the story: project (38.79,-4.81) -> Tanga Port (39.105,-5.064).
  // The old 8.3 zoom sat NW of the corridor and left it as a small cluster in a
  // frame of irrelevant inland Tanzania.
  accessibility: {longitude: 38.95, latitude: -4.98, zoom: 9.65, pitch: 19, bearing: -8},
  drillholes: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.35, pitch: 62, bearing: 24},
  subsurface: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.55, pitch: 74, bearing: 38},
  resource: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.45, pitch: 68, bearing: 38},
  mine_planning: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.5, pitch: 70, bearing: 40},
  metallurgy: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 13.4, pitch: 66, bearing: 42},
  comparison: {longitude: PROJECT_CENTER.lon, latitude: PROJECT_CENTER.lat, zoom: 11.5, pitch: 43, bearing: -8},
};

const COMMON_PROMPTS: PromptChip[] = [
  {label: 'Next slide', command: 'next slide', tone: '#a89c94'},
  {label: 'Previous slide', command: 'previous slide', tone: '#a89c94'},
  {label: 'Slide 2', command: 'slide no 2', tone: '#a89c94'},
  {label: 'Slide 7', command: 'slide no 7', tone: '#c7551b'},
  {label: 'Slide 9', command: 'slide no 9', tone: '#b9954b'},
  {label: 'Top 10 projects', command: 'show top 10 graphite projects', tone: '#a89c94'},
  {label: 'Peer compare', command: 'compare Tanga with peers', tone: '#b9954b'},
  {label: 'Project area', command: 'show project area', tone: '#c7551b'},
  {label: 'Resource', command: 'show resource model', tone: '#c7551b'},
  {label: 'High TGC', command: 'zoom to high grade graphite based on TGC', tone: '#c7551b'},
  {label: 'Low TGC', command: 'show me low TGC zones', tone: '#a89c94'},
  {label: 'Low uncertainty', command: 'show low uncertainty indicated blocks', tone: '#41200e'},
  {label: 'High flake', command: 'show higher flake region based on metallurgy', tone: '#41200e'},
  {label: 'Port route', command: 'show road route to Tanga port', tone: '#c7551b'},
  {label: 'Power grid', command: 'show power grid and route to Hale power station', tone: '#41200e'},
  {label: 'Rail route', command: 'show route to train station', tone: '#41200e'},
  {label: 'Topography', command: 'show topography of the area', tone: '#a89c94'},
  {label: 'Drillholes', command: 'show me the drillholes', tone: '#c7551b'},
  {label: 'Lithology', command: 'show lithology and assay drillholes', tone: '#41200e'},
  {label: 'Metallurgy', command: 'show metallurgy', tone: '#c7551b'},
  {label: 'Camera down', command: 'move camera down', tone: '#666666'},
  {label: 'Camera top', command: 'camera at top', tone: '#666666'},
  {label: 'Rotate 90', command: 'rotate 90 degree', tone: '#c7551b'},
  {label: 'Rotate 180', command: 'rotate 180 degree', tone: '#c7551b'},
  {label: 'Rotate 360', command: 'rotate 360 degree', tone: '#c7551b'},
];

const DEFAULT_THREE_LOAD_REPORT: ThreeLoadReport = {
  scene: 'idle',
  terrain: 'idle',
  quality: 'preview',
  message: '3D loads on demand',
};

const DEFAULT_RECENT_COMMANDS: PromptChip[] = [
  {label: 'Topography', command: 'show topography of the area', tone: '#a89c94'},
  {label: 'Project area', command: 'show project area', tone: '#c7551b'},
  {label: 'Port route', command: 'show road route to Tanga port', tone: '#c7551b'},
  {label: 'High TGC', command: 'zoom to high grade graphite based on TGC', tone: '#c7551b'},
  {label: 'Rotate 360', command: 'rotate 360 degree', tone: '#c7551b'},
];

// Animated count-up for headline figures. Parses a leading prefix (e.g. "US$"),
// a number, and a suffix (e.g. " Bn"); animates the number 0 → target on mount.
// Respects prefers-reduced-motion.
//
// The animation is driven by requestAnimationFrame, which browsers throttle or
// suspend for background and offscreen tabs. Without a guarantee that it
// finishes, a throttled frame loop leaves a *wrong* number on screen wearing
// the authority of a data panel — observed showing "≈6 km" for a distance
// whose route geometry was about 76 km. Every exit path below therefore ends on the
// true value: a settle timer that fires regardless of frame delivery, a
// visibility handler for a tab coming back to the foreground, and cleanup on
// unmount. The animation is decoration; the number is not.
const COUNT_UP_PATTERN = /^([^\d.-]*)(-?[\d,]*\.?\d+)(.*)$/;

function CountUp({value, duration = 1100}: {value: string; duration?: number}) {
  const initial = value.match(COUNT_UP_PATTERN);
  const [display, setDisplay] = useState(initial ? `${initial[1]}0${initial[3]}` : value);
  useEffect(() => {
    // Matched inside the effect, not outside it. `String.match` returns a new
    // array on every render, so passing it as a dependency re-ran this effect
    // continuously — tearing down the animation and the settle timer before
    // either could finish. That is why the closing slide's headline figures sat
    // frozen at "1 Mt" and "#0" instead of "183 Mt" and "#5": the count never
    // got a chance to converge. Deps are now only the values that matter.
    const match = value.match(COUNT_UP_PATTERN);
    if (!match) { setDisplay(value); return; }
    const prefix = match[1];
    const target = parseFloat(match[2].replace(/,/g, ''));
    const suffix = match[3];
    const decimals = (match[2].split('.')[1] ?? '').length;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !Number.isFinite(target)) { setDisplay(value); return; }

    let raf = 0;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(raf);
      setDisplay(value);
    };

    const start = performance.now();
    const tick = (now: number) => {
      if (settled) return;
      const t = Math.min(1, (now - start) / duration);
      if (t >= 1) { settle(); return; }
      const eased = 1 - Math.pow(1 - t, 3);
      const current = target * eased;
      const formatted = decimals > 0
        ? current.toFixed(decimals)
        : Math.round(current).toLocaleString();
      setDisplay(`${prefix}${formatted}${suffix}`);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Backstop: timers keep running when frames do not. The slack lets a
    // healthy animation finish on its own so this never truncates it.
    const settleTimer = window.setTimeout(settle, duration + 400);
    // A tab returning to the foreground should show the number immediately
    // rather than resuming a stale roll from wherever it froze.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') settle();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settleTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [value, duration]);
  return <>{display}</>;
}

function commandHistoryChip(command: string, intent?: CommandIntent | null): PromptChip {
  const normalized = command.trim().toLowerCase();
  const known = COMMON_PROMPTS.find((prompt) => (
    prompt.command.toLowerCase() === normalized ||
    prompt.label.toLowerCase() === normalized ||
    normalized.includes(prompt.label.toLowerCase())
  ));
  if (known) return {...known, command};

  if (intent?.resourceFocus) {
    return {label: resourceFocusLabel(intent.resourceFocus), command, tone: '#c7551b'};
  }
  if (intent?.mode === 'accessibility' && intent.routeTarget) {
    const tones: Record<RouteTarget, string> = {port: '#c7551b', power: '#41200e', rail: '#41200e'};
    return {label: `${ROUTE_TARGETS[intent.routeTarget].label}`, command, tone: tones[intent.routeTarget]};
  }
  if (intent?.mode) {
    return {label: MODE_LABELS[intent.mode], command, tone: intent.mode === 'resource' ? '#c7551b' : '#a89c94'};
  }
  if (intent?.navigation) {
    const label = intent.navigation === 'next'
      ? 'Next slide'
      : intent.navigation === 'previous'
        ? 'Previous slide'
        : `Slide ${intent.slideNumber ?? ''}`.trim();
    return {label, command, tone: '#a89c94'};
  }
  if (intent?.cameraAction) {
    return {label: intentRunLabel(intent), command, tone: '#c7551b'};
  }

  const label = command.split(/\s+/).slice(0, 3).join(' ') || 'Command';
  return {label, command, tone: '#a89c94'};
}

function sceneStateText(state: SceneLoadState) {
  const labels: Record<SceneLoadState, string> = {
    idle: 'Standby',
    loading: 'Loading',
    ready: 'Ready',
    degraded: 'Fallback',
    error: 'Issue',
  };
  return labels[state];
}

const MODE_PROMPT_HINTS: Record<WorkbenchMode, string[]> = {
  work_completed: ['work', 'timeline', 'survey', 'drilling', 'MRE'],
  ranking: ['top', 'projects', 'resource', 'project'],
  tanzania: ['project', 'topography', 'route'],
  project: ['topography', 'route', 'power', 'rail', 'drillholes'],
  topography: ['topography', 'route', 'power', 'project', 'drillholes'],
  accessibility: ['route', 'port', 'power', 'rail'],
  drillholes: ['drillholes', 'lithology', 'assay', 'resource', 'camera', 'down', 'below'],
  subsurface: ['camera', 'down', 'top', 'below', 'above', 'rotate', 'resource', 'drillholes'],
  resource: ['camera', 'down', 'top', 'resource', 'tgc', 'uncertainty', 'flake', 'below', 'rotate', 'zoom'],
  mine_planning: ['mine', 'plan', 'pit', 'price', 'economic', 'shell', 'ore', 'waste'],
  metallurgy: ['metallurgy', 'flake', 'resource', 'drillholes'],
  comparison: ['compare', 'peer', 'metallurgy', 'resource', 'position'],
};

// Info interstitials shown just BEFORE entering a scene — placed where they add
// narrative value from the viewer's side: the resource numbers before the 3D
// resource model, the metallurgy testwork before the metallurgy reveal, and the
// battery-anode value story before the closing peer comparison.
const INFO_BEFORE: Partial<Record<WorkbenchMode, InfoSlideId>> = {};

// Modes rendered by the Three engine; every other mode is the map engine.
const THREE_ENGINE_MODES: ReadonlyArray<WorkbenchMode> = ['topography', 'drillholes', 'subsurface', 'resource', 'mine_planning'];
const HEX_WIPE_MS = 900;
const crossesEngines = (from: WorkbenchMode, to: WorkbenchMode) => THREE_ENGINE_MODES.includes(from) !== THREE_ENGINE_MODES.includes(to);

const STORY_STEPS: StoryStep[] = [
  {mode: 'project', act: '01', label: 'Meet Tanga', command: 'show project area', tone: '#c7551b'},
  {mode: 'tanzania', act: '02', label: 'Place it on the map', command: 'show Tanzania overview', tone: '#a89c94'},
  {mode: 'work_completed', act: '03', label: 'Work completed', command: 'show project work timeline', tone: '#a89c94'},
  {mode: 'topography', act: '04', label: 'Read the landscape', command: 'show topography of the area', tone: '#a89c94'},
  {mode: 'drillholes', act: '05', label: 'Follow a recorded hole', command: 'show me the drillholes', tone: '#c7551b'},
  {mode: 'subsurface', act: '06', label: 'Reveal the host rock', command: 'show subsurface', tone: '#c7551b'},
  {mode: 'resource', act: '07', label: 'Understand the model', command: 'show resource model', tone: '#c7551b'},
  {mode: 'ranking', act: '08', label: 'The global peer field', command: 'show graphite ranking', tone: '#a89c94'},
  {mode: 'mine_planning', act: '09', label: 'Fit a concept to ground', command: 'show mine plan', tone: '#c7551b'},
  {mode: 'metallurgy', act: '10', label: 'Examine the testwork', command: 'show metallurgy', tone: '#41200e'},
  {mode: 'accessibility', act: '11', label: 'Connect to the port', command: 'show road route to Tanga port', tone: '#c7551b'},
  {mode: 'comparison', act: '12', label: 'Evidence to decisions', command: 'show next decisions', tone: '#b9954b'},
];

// Cinema hotspot id -> authored Inspect shot it should open on.
const CINEMA_HOTSPOT_SHOTS: Partial<Record<WorkbenchMode, Record<string, string>>> = {
  mine_planning: {'pit-0': 'north-pit', 'pit-1': 'south-pit', 'development-feed': 'feed', 'development-plant': 'plant'},
};

type StoryWaypoint = {id: string; label: string; entryMode: WorkbenchMode; modes: ReadonlyArray<WorkbenchMode>};
const STORY_WAYPOINTS: ReadonlyArray<StoryWaypoint> = [
  {id: 'place', label: 'Place & scale', entryMode: 'project', modes: ['project', 'tanzania', 'work_completed', 'topography']},
  {id: 'geology', label: 'Geology', entryMode: 'subsurface', modes: ['subsurface']},
  {id: 'drilling', label: 'Drilling', entryMode: 'drillholes', modes: ['drillholes']},
  {id: 'resource', label: 'Resource & peers', entryMode: 'resource', modes: ['resource', 'ranking']},
  {id: 'metallurgy', label: 'Metallurgy', entryMode: 'metallurgy', modes: ['metallurgy']},
  {id: 'mine-planning', label: 'Mine planning', entryMode: 'mine_planning', modes: ['mine_planning']},
  {id: 'decisions', label: 'Close & decisions', entryMode: 'comparison', modes: ['accessibility', 'comparison']},
];
function storyWaypointIndexForMode(mode: WorkbenchMode) {
  const index = STORY_WAYPOINTS.findIndex(waypoint => waypoint.modes.includes(mode));
  return Math.max(0, index);
}

// The guided route covers the complete evidence-to-decisions narrative.
const EXECUTIVE_ROUTE: WorkbenchMode[] = STORY_STEPS.map(step => step.mode);
// A short investor route through eight already authored, evidence-backed views.
// It includes the development chapters as well as the evidence behind them.
const EXECUTIVE_HIGHLIGHTS = [
  {mode:'project', shot:'licence'},
  {mode:'drillholes', shot:'intercepts'},
  {mode:'subsurface', shot:'framework'},
  {mode:'resource', shot:'resource'},
  {mode:'ranking', shot:'tanga-enters'},
  {mode:'mine_planning', shot:'shell'},
  {mode:'metallurgy', shot:'samples'},
  {mode:'comparison', shot:'decisions'},
] as const satisfies ReadonlyArray<{mode:WorkbenchMode; shot:string}>;
const EXECUTIVE_HIGHLIGHTS_SECONDS = 120;

// Authored camera beats. A scene is the narrative chapter; a shot is a
// deliberate camera/evidence composition inside that chapter. Advancing a
// shot keeps the current map/Three.js scene mounted and preserves layer state.
const STORY_SHOTS: Record<WorkbenchMode, StoryShot[]> = {
  work_completed: [
    {id: 'drilling', label: 'Diamond drilling', detail: 'The sampled observations', view: VIEW_STATES.work_completed},
    {id: 'survey', label: 'Aerial survey', detail: 'A spatial reference for the project', view: VIEW_STATES.work_completed},
    {id: 'resource', label: 'Reported estimate', detail: 'The published scale and grade basis', view: VIEW_STATES.work_completed},
    {id: 'testwork', label: 'Flotation testwork', detail: 'Laboratory response across composites', view: VIEW_STATES.work_completed},
  ],
  ranking: [
    {id: 'baseline', label: 'Ten reported projects', detail: 'Start with the published contained-graphite benchmark', view: VIEW_STATES.ranking},
    {id: 'tanga-enters', label: 'Fifth in the historical comparison', detail: 'Compare the 2025 Tanga Indicated estimate with the ten published 2023 benchmark values', view: VIEW_STATES.ranking},
  ],
  tanzania: [
    {id: 'country', label: 'Country overview', detail: 'Place the project within Tanzania and the East African coast', view: VIEW_STATES.tanzania},
    {id: 'tanga', label: 'Tanga region', detail: 'Locate the project inland from the Indian Ocean coast', view: {...VIEW_STATES.tanzania, longitude: 38.2, latitude: -5.4, zoom: 6.15, pitch: 42, bearing: -15}},
  ],
  project: [
    {id: 'licence', label: 'Project overview', detail: 'Frame the provisional project boundary', view: VIEW_STATES.project},
    {id: 'tested-ground', label: 'Project terrain', detail: 'Close on the ridge and provisional project boundary', view: {...VIEW_STATES.project, zoom: 13.35, pitch: 54, bearing: 28}},
  ],
  topography: [
    {id: 'relief', label: 'Surveyed land', detail: 'Establish the full measured surface at true vertical scale', threeAction: 'resetView'},
    {id: 'raking-light', label: 'Ridge profile', detail: 'Read a cross-ridge profile in raking light', threeAction: 'terrainProfile'},
  ],
  accessibility: [
    {id: 'corridor', label: 'Access corridor', detail: 'Project-to-port infrastructure context', view: VIEW_STATES.accessibility},
    {id: 'coastal-link', label: 'Coastal link', detail: 'Approach Tanga Port. The project states 72 km. The mapped road has a separate measured distance.', view: {...VIEW_STATES.accessibility, longitude: 39.02, latitude: -5.02, zoom: 10.3, pitch: 52, bearing: -20}},
  ],
  drillholes: [
    {id: 'coverage', label: 'Coverage', detail: 'Full drill pattern along strike', threeAction: 'resetView'},
    {id: 'section', label: 'Section angle', detail: 'Expose depth and drilling geometry', threeAction: 'projectAngle'},
    {id: 'intercepts', label: 'Assay detail', detail: 'Read the recorded intervals by TGC grade', threeAction: 'zoomIn'},
  ],
  subsurface: [
    {id: 'plan', label: 'Mapped surface', detail: 'Read the mapped rock units draped over the 3D terrain in a north-up view', threeAction: 'geologyPlan'},
    {id: 'relief', label: 'Mapped terrain in relief', detail: 'Tilt the mapped surface while keeping rock polygons attached to the ground', threeAction: 'geologyTilt'},
    {id: 'framework', label: 'Interpreted depth', detail: 'Hold the viewpoint and reveal the separate geological model', threeAction: 'geologyDepth'},
    {id: 'section', label: 'Interpreted host', detail: 'Open a reversible section to read interpreted contacts', threeAction: 'revealSection'},
  ],
  resource: [
    {id: 'resource', label: 'Model overview', detail: 'Hold on the reported model and its source legend', threeAction: 'resetView'},
    {id: 'grade', label: 'Model detail', detail: 'Compare estimated blocks with the drill traces that inform the model', threeAction: 'zoomIn'},
    {id: 'section', label: 'Model section', detail: 'Open a vertical slice through the source blocks and terrain', threeAction: 'revealSection'},
  ],
  metallurgy: [
    {id: 'samples', label: 'Connected processing plant', detail: 'Start above the conceptual facility that receives material from the pits'},
    {id: 'flotation', label: 'Inside flotation', detail: 'Open the roof to see how flotation separates graphite from the waste stream'},
    {id: 'testwork', label: 'Laboratory testwork', detail: 'Read concentrate carbon, recovery and flake size as separate results'},
  ],
  mine_planning: [
    {id: 'shell', label: 'Mine-plan overview', detail: 'Read the proposed site in its natural terrain setting', threeAction: 'siteOblique'},
    {id: 'pit-blocks', label: 'Resource blocks in the pits', detail: 'Compare the source grade model inside both conceptual pit cutaways', threeAction: 'revealPitBlocks'},
    {id: 'north-pit', label: 'North pit', detail: 'Inspect the northern conceptual excavation', threeAction: 'northPit'},
    {id: 'south-pit', label: 'South pit', detail: 'Inspect the southern conceptual excavation', threeAction: 'southPit'},
    {id: 'waste',label: 'Waste-rock landform',detail:'Read illustrative benches and working areas',threeAction:'wasteView'},
    {id: 'feed', label: 'Uphill feed station', detail: 'Follow the report’s feed-in point and downhill conveyor', threeAction: 'feedPoint'},
    {id: 'plant', label: 'Lowland processing', detail: 'Inspect the PaulSam planning candidate and illustrative concentrator', threeAction: 'plantDetail'},
    {id: 'services', label: 'Site services', detail: 'Workshop, laboratory, offices and site-water provision', threeAction: 'siteServices'},
    {id:'tailings',label:'Tailings and water',detail:'Distinguish the illustrative tailings cell and separate ponds',threeAction:'tailingsView'},
    {id:'campus',label:'Lowland site from above',detail:'Read the relationships across the conceptual campus',threeAction:'campusView'},
    {id:'ops-sim',label:'Run a day at the pits',detail:'Watch an assumed truck fleet haul ore to the feed point and waste to the landform for one simulated day. Change the fleet to see where queues form.',threeAction:'opsOverview'},
  ],
  comparison: [
    {id: 'site', label: 'Return to the surveyed ridge', detail: 'Return to the landscape where the project story began.', view: VIEW_STATES.comparison},
    {id: 'port-link', label: 'Project to Tanga Port', detail: 'The 72 km project-to-port connection is shown as an illustrative arc.', view: {longitude: (PROJECT_CENTER.lon + ROUTE_TARGETS.port.lon) / 2, latitude: (PROJECT_CENTER.lat + ROUTE_TARGETS.port.lat) / 2, zoom: 8.2, pitch: 30, bearing: -8}},
    {id: 'decisions', label: 'Next study decisions', detail: 'Revisit drill coverage, flotation testwork or the proposed site layout.', view: VIEW_STATES.tanzania},
  ],
};

const MINE_TOUR_DWELL: Readonly<Record<string, number>> = {shell: 10, 'pit-blocks': 12, feed: 13, plant: 10};
const CLOSING_QUESTIONS = [
  {mode: 'resource', shot: 'section', label: 'How was the resource estimated?'},
  {mode: 'metallurgy', shot: 'testwork', label: 'What did flotation testing show?'},
  {mode: 'mine_planning', shot: 'shell', label: 'What remains conceptual?'},
] as const;

// ── Three-act story structure — gives the deck a narrative arc so every
// scene visibly advances toward the investment case. ─────────────────────
type StoryAct = {id: string; label: string; theme: string; numeral: string; thesis: string};
const STORY_ACTS: StoryAct[] = [
  {id: 'opportunity', label: 'Place & scale', theme: '#8fb4d6', numeral: 'I', thesis: 'Locate Tanga within Tanzania and its coastal setting.'},
  {id: 'asset', label: 'The evidence', theme: '#d96a2a', numeral: 'II', thesis: 'Follow survey, drilling and geology into the estimate, then compare its reported scale.'},
  {id: 'value', label: 'The next stage', theme: '#e0a94f', numeral: 'III', thesis: 'Connect the concept, testwork and infrastructure to the next study decisions.'},
];
const SCRUBBER_ACTS = STORY_ACTS.map(({id, label, numeral}) => ({id, label, numeral}));
const MODE_ACT: Record<WorkbenchMode, string> = {
  work_completed: 'asset',
  ranking: 'asset',
  tanzania: 'opportunity',
  project: 'opportunity',
  topography: 'asset',
  accessibility: 'value',
  drillholes: 'asset',
  subsurface: 'asset',
  resource: 'asset',
  metallurgy: 'value',
  mine_planning: 'value',
  comparison: 'value',
};
const SCRUBBER_STEPS = STORY_STEPS.map(step => ({label: step.label, actId: MODE_ACT[step.mode]}));
function actIndexForMode(mode: WorkbenchMode) {
  return Math.max(0, STORY_ACTS.findIndex((a) => a.id === MODE_ACT[mode]));
}

// Investor "why this matters" — plain-English context surfaced by the Ctrl+I
// inspector so a non-technical viewer instantly grasps the value of each scene.
const MODE_INVESTOR_ANGLE: Record<WorkbenchMode, {headline: string; points: string[]}> = {
  work_completed: {headline: 'Work behind the estimate', points: ['Survey, drilling, estimation and testwork are separately dated source milestones']},
  ranking: {
    headline: 'Where Tanga sits in the selected peer field',
    points: ['Bars compare reported contained graphite values in Mt', 'Tanga enters at #5 in this selected dated set using its Indicated contained graphite', 'Estimate dates and reported categories vary, so the set is not a like-for-like current census'],
  },
  tanzania: {
    headline: 'Locate the project in Tanzania',
    points: ['Country, regional and project-scale views establish location', 'The coastal corridor provides geographic context', 'Nearby projects do not validate this deposit or establish development permissions'],
  },
  project: {
    headline: 'Establish the project footprint',
    points: ['Displayed polygon is a provisional project boundary', 'Authoritative licence geometry is required before legal containment can be confirmed', 'Terrain and access constrain conceptual facility placement'],
  },
  topography: {
    headline: 'Terrain frames the design questions',
    points: ['Relief informs possible excavation and facility locations', 'Use the loaded terrain to inspect slopes and elevation', 'Drainage, access and construction costs require dedicated studies'],
  },
  accessibility: {
    headline: 'Connect the site to regional infrastructure',
    points: ['Routes show geographic relationships to transport destinations', 'Mapped power and rail features are context, not secured connections', 'Access, capacity and development costs need verification'],
  },
  drillholes: {
    headline: 'Drilling tests the interpretation',
    points: ['Use the active legend to interpret assay colours', 'Select intervals to examine sampled evidence', 'Coverage and QA/QC must be reviewed alongside the geological interpretation'],
  },
  subsurface: {
    headline: 'A geological framework to test',
    points: ['Seven interpreted units are spatially registered to the project', 'Named model units use the corresponding source-map rock colours', 'Contacts, continuity and model provenance need geological approval'],
  },
  resource: {
    headline: 'The block model — the core of the value',
    points: ['Each block coloured by TGC grade', 'Ordinary kriging, lithology-domained', '183 Mt @ 4.86% TGC, JORC 2012 compliant'],
  },
  metallurgy: {
    headline: 'Testwork informs the processing concept',
    points: ['The evidence panel reports existing deck summaries for tested composites', 'Flakes and process movement are illustrative, not laboratory imagery or operating performance', 'Product qualification, flowsheet design and market terms require further work'],
  },
  mine_planning: {
    headline: 'A block-informed mining concept',
    points: ['North and south envelopes adapt the RF 1 sample footprint', 'Crests and plant pad are screened against the unchanged provisional boundary', 'Concepts do not establish full extraction; engineering and economics require validation'],
  },
  comparison: {
    headline: 'Evidence, interpretation and next decisions',
    points: ['Review the source basis and date of each comparison', 'Keep testwork outcomes distinct from product qualification', 'Next steps: validate assumptions, develop designs and assess logistics'],
  },
};

function storyStepDefaults(mode: WorkbenchMode): {routeTarget?: RouteTarget; resourceFocus?: ResourceFocus} {
  if (mode === 'accessibility') return {routeTarget: 'port'};
  if (mode === 'resource') return {resourceFocus: 'All'};
  return {};
}

function storyIndexForMode(mode: WorkbenchMode) {
  const index = STORY_STEPS.findIndex((step) => step.mode === mode);
  return index >= 0 ? index : 0;
}

function storyStepForMode(mode: WorkbenchMode) {
  return STORY_STEPS[storyIndexForMode(mode)] ?? STORY_STEPS[0];
}

// Optional pre-rendered films, offered from Cinema. Illustrative renders of the conceptual campus, never site footage.
const CINEMA_FILMS: Partial<Record<WorkbenchMode, CinemaFilm>> = {
  mine_planning: {src: '/film/plant-flythrough.mp4', label: 'Conceptual campus · fly-over', caption: 'Illustrative render of the conceptual processing campus · not site footage'},
  metallurgy: {src: '/film/plant-flythrough.mp4', label: 'Conceptual campus · fly-over', caption: 'Illustrative render of the conceptual processing campus · not site footage'},
};

// Scenes rendered by the Three.js model rather than the deck/map.
const MODEL_MODES = new Set<WorkbenchMode>(['drillholes', 'subsurface', 'resource', 'mine_planning', 'metallurgy']);
const STATIC_SCENE_FALLBACKS: Partial<Record<WorkbenchMode, {src: string; alt: string; note: string}>> = {
  topography: {
    src: '/presentation-assets/tanga-fallback-topography.jpg',
    alt: 'Static view of the measured Tanga survey terrain and project boundary.',
    note: 'Measured survey terrain · saved scene view',
  },
  drillholes: {
    src: '/presentation-assets/tanga-fallback-drillholes.jpg',
    alt: 'Static view of the Tanga project terrain with recorded drillhole collar markers.',
    note: 'Recorded drillhole scene · saved view',
  },
  subsurface: {
    src: '/presentation-assets/tanga-fallback-subsurface.jpg',
    alt: 'Static view of the interpreted Tanga geological model beneath the mapped surface.',
    note: 'Interpreted geology · saved scene view',
  },
  resource: {
    src: '/presentation-assets/tanga-fallback-resource.jpg',
    alt: 'Static view of displayed Tanga resource model blocks on the project terrain.',
    note: 'Displayed resource model · saved scene view',
  },
  mine_planning: {
    src: '/presentation-assets/tanga-fallback-mine-planning.jpg?v=2026-10-24-1',
    alt: 'Tanga terrain with two conceptual pit envelopes and proposed facility pads; no resource blocks are draped over the surface.',
    note: 'Mine-plan terrain preview · saved scene view',
  },
};

// A small, local reference image keeps map chapters presentable when the
// shared MapLibre/DeckGL WebGL context is unavailable. These are source
// illustrations, not cached map tiles; live labels and geometry return with
// the renderer.
const STATIC_MAP_FALLBACKS: Partial<Record<WorkbenchMode, {src: string; alt: string; note: string; fit?: 'cover' | 'contain'}>> = {
  project: {
    src: '/presentation-assets/tanga-survey-figure-3-aerial.jpg',
    alt: 'Survey aerial photograph looking across Tanga hills toward more open lowlands.',
    note: 'Survey report · Figure 3 · lower aerial photograph · live map unavailable',
    fit: 'cover',
  },
  tanzania: {
    src: '/presentation-assets/mre-regional-geology.jpg',
    alt: 'Regional geology map locating the Tanga Graphite Project in Tanzania.',
    note: 'Regional report map · live map unavailable',
    fit: 'contain',
  },
  work_completed: {
    src: '/presentation-assets/metallurgy-samples.jpg',
    alt: 'Photograph of Tanga project drill core used in completed study work.',
    note: 'Project evidence reference · live map unavailable',
    fit: 'cover',
  },
  ranking: {
    src: '/presentation-assets/world-map-fallback.jpg',
    alt: 'Static global reference map behind the dated graphite peer comparison.',
    note: 'Global locator reference · live map unavailable',
    fit: 'cover',
  },
  accessibility: {
    src: '/presentation-assets/paulsam-conveyor-sites.jpg',
    alt: 'PaulSam planning map showing the project boundary and report-drawn feed and conveyor context.',
    note: 'PaulSam planning map · live map unavailable',
    fit: 'contain',
  },
  comparison: {
    src: '/presentation-assets/world-map-fallback.jpg',
    alt: 'Static global reference map behind the evidence and next-decisions chapter.',
    note: 'Global locator reference · live map unavailable',
    fit: 'cover',
  },
};

// The chapter index uses evidence images and saved scene stills already shipped
// with the deck. Loading these as ordinary images avoids mounting hidden maps
// or WebGL renderers just to populate navigation thumbnails.
const SCENE_INDEX_META: Record<WorkbenchMode, {question: string; thumbnail?: string; alt?: string}> = {
  project: {question: 'Where is the project footprint?', thumbnail: '/presentation-assets/tanga-survey-figure-3-aerial.jpg', alt: 'Survey aerial of Tanga hills and lower lowlands'},
  tanzania: {question: 'Where does Tanga sit in the region?', thumbnail: '/presentation-assets/mre-regional-geology.jpg', alt: 'Regional geology map from the resource report'},
  work_completed: {question: 'What work supports the current interpretation?', thumbnail: '/presentation-assets/metallurgy-samples.jpg', alt: 'Photographs of project testwork samples'},
  topography: {question: 'What does the measured landscape show?', thumbnail: STATIC_SCENE_FALLBACKS.topography!.src, alt: STATIC_SCENE_FALLBACKS.topography!.alt},
  drillholes: {question: 'Where is the recorded drilling evidence?', thumbnail: STATIC_SCENE_FALLBACKS.drillholes!.src, alt: STATIC_SCENE_FALLBACKS.drillholes!.alt},
  subsurface: {question: 'How do mapped rocks relate to the interpretation?', thumbnail: '/geology_map.jpg', alt: 'Original Tanga geological map sheet'},
  resource: {question: 'What does the reported block model show?', thumbnail: STATIC_SCENE_FALLBACKS.resource!.src, alt: STATIC_SCENE_FALLBACKS.resource!.alt},
  ranking: {question: 'How does the dated peer set compare?'},
  mine_planning: {question: 'How could the proposed facilities connect?', thumbnail: STATIC_SCENE_FALLBACKS.mine_planning!.src, alt: STATIC_SCENE_FALLBACKS.mine_planning!.alt},
  metallurgy: {question: 'What did the reported testwork measure?', thumbnail: '/presentation-assets/metallurgy-report-page.png', alt: 'Metallurgy report results page'},
  accessibility: {question: 'What infrastructure links need study?', thumbnail: '/presentation-assets/paulsam-conveyor-sites.jpg', alt: 'Planning report view of conveyor and site candidates'},
  comparison: {question: 'Review the evidence for the next study'},
};


function storyTravel(fromMode: WorkbenchMode, toMode: WorkbenchMode): SceneTransitionState['travel'] {
  const fromModel = MODEL_MODES.has(fromMode);
  const toModel = MODEL_MODES.has(toMode);
  if (!fromModel && toModel) return 'dive';
  if (fromModel && !toModel) return 'surface';
  return 'lateral';
}

function storyTransitionDirection(fromMode: WorkbenchMode, toMode: WorkbenchMode): SceneTransitionState['direction'] {
  const fromIndex = storyIndexForMode(fromMode);
  const toIndex = storyIndexForMode(toMode);
  if (Math.abs(toIndex - fromIndex) > 1) return 'jump';
  if (toIndex > fromIndex) return 'forward';
  if (toIndex < fromIndex) return 'back';
  return 'jump';
}

const PEER_COMPARISON_PROJECTS = new Set(['Tanga Graphite', 'Mahenge', 'Siviour', 'Epanko', 'Bunyu']);

const PEER_COMPARISON_METRICS = [
  {
    label: 'Peer position',
    value: '#5',
    detail: `In this selected set · ${TANGA_INSERT_PROJECT.containedGraphiteMt.toFixed(2)} Mt Indicated contained graphite`,
  },
  {
    label: 'Resource scale',
    value: '183 Mt',
    detail: 'Total MRE at 4.86% TGC with 148 Mt Indicated',
  },
  {
    label: 'Testwork',
    value: '>97% TC',
    detail: 'Reported purity and recovery figures; source report cross-check pending',
  },
  {
    label: 'Project setting',
    value: 'NE Tanzania',
    detail: 'Mapped access relationships; utility and capacity assumptions remain unverified',
  },
];

function peerComparisonNote(project: string) {
  if (project === 'Tanga Graphite') return 'Reported Indicated MRE; testwork figures require source-report cross-check';
  if (project === 'Mahenge') return 'Public Tanzanian peer; estimate basis and effective date may differ';
  if (project === 'Siviour') return 'Public development peer; estimate basis and effective date may differ';
  if (project === 'Epanko') return 'Public Tanzanian peer; estimate basis and effective date may differ';
  if (project === 'Bunyu') return 'Public Tanzanian peer; estimate basis and effective date may differ';
  return 'Selected public peer; estimate basis and effective date may differ';
}

// Shared atmospheric horizon haze (geolibre look). MapLibre's sky spec blends a
// deep upper sky → a lit horizon band → a hazy fog layer near the ground, so
// distant terrain recedes into atmosphere instead of ending on a hard edge.
// Tuned cool-blue with a touch of warmth to sit under the golden-hour sun rig.
// (Older maplibre versions simply ignore the keys they don't know — harmless.)
const SKY_HAZE = {
  'sky-color': '#0a1a2e',
  'sky-horizon-blend': 0.55,
  'horizon-color': '#2a4256',
  'horizon-fog-blend': 0.6,
  'fog-color': '#5d7182',
  'fog-ground-blend': 0.78,
};

// Warm, low golden-hour map light shared by every style, matched to the deck.gl
// sun rig so maplibre's own 3D shading and the deck overlay agree.
const MAP_LIGHT = {anchor: 'map' as const, color: '#ffe8c8', intensity: 0.4, position: [1.35, 135, 60] as [number, number, number]};

const BASE_MAP_STYLE = {
  version: 8,
  projection: {type: 'globe'},
  sources: {
    satellite: {
      type: 'raster',
      tiles: [
        'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Esri World Imagery',
    },
  },
  layers: [
    {
      id: 'earth-background',
      type: 'background',
      paint: {
        'background-color': '#06111d',
      },
    },
    {
      id: 'earth-satellite',
      type: 'raster',
      source: 'satellite',
      paint: {
        'raster-brightness-min': 0,
        'raster-brightness-max': 0.92,
        'raster-contrast': 0.12,
        'raster-saturation': 0.08,
      },
    },
  ],
  sky: {
    ...SKY_HAZE,
    'atmosphere-blend': [
      'interpolate',
      ['linear'],
      ['zoom'],
      0,
      1,
      5,
      1,
      8,
      0,
    ],
  },
  light: MAP_LIGHT,
};

// Sentinel-2 cloudless (EOX) — free, uniform, cloud-free 10 m mosaic (CC-BY-4.0,
// attribution required). Used only on the WIDE scenes (country / closing) where a
// clean uniform planet reads better than patchy sub-metre tiles; the zoomed-in
// project scenes keep Esri (sub-metre) for detail.
const SENTINEL_MAP_STYLE = {
  version: 8,
  projection: {type: 'globe'},
  sources: {
    ...BASE_MAP_STYLE.sources,
    s2cloudless: {
      type: 'raster',
      tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/{z}/{y}/{x}.jpg'],
      tileSize: 256,
      maxzoom: 15,
      attribution: 'Sentinel-2 cloudless (s2maps.eu) by EOX IT Services GmbH',
    },
  },
  layers: [
    ...BASE_MAP_STYLE.layers,
    {
      id: 's2-imagery',
      type: 'raster',
      source: 's2cloudless',
      paint: {
        'raster-brightness-min': 0,
        'raster-brightness-max': 0.98,
        'raster-contrast': 0.1,
        'raster-saturation': 0.1,
      },
    },
  ],
  sky: {
    ...SKY_HAZE,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 8, 0],
  },
  light: MAP_LIGHT,
};

const ACCESS_MAP_STYLE = {
  ...BASE_MAP_STYLE,
  layers: BASE_MAP_STYLE.layers.map(layer => layer.type === 'raster'
    ? {...layer, paint: {...layer.paint, 'raster-brightness-min': .18, 'raster-saturation': -.48, 'raster-contrast': -.08}}
    : layer),
};

const PEER_MAP_STYLE = {
  version: 8,
  projection: {type: 'globe'},
  sources: {
    countryBase: {
      // Sentinel-2 cloudless satellite mosaic — turns the intro globe into a
      // real lit planet (geolibre / Google-Earth look) instead of a muddy
      // desaturated street basemap. Crisp continents make the peer dots pop.
      type: 'raster',
      tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/{z}/{y}/{x}.jpg'],
      tileSize: 256,
      maxzoom: 15,
      attribution: 'Sentinel-2 cloudless (s2maps.eu) by EOX IT Services GmbH',
    },
  },
  layers: [
    {
      id: 'peer-map-background',
      type: 'background',
      paint: {
        // Deep space navy (geolibre-style) so the globe's atmosphere rim reads
        // as a lit planet in space, not a disc on black. The starfield overlay
        // adds stars on top of this.
        'background-color': '#050a14',
      },
    },
    {
      id: 'peer-country-map',
      type: 'raster',
      source: 'countryBase',
      paint: {
        'raster-brightness-min': 0.12,
        'raster-brightness-max': 0.8,
        'raster-contrast': -0.12,
        'raster-saturation': -0.72,
      },
    },
  ],
  sky: {
    ...SKY_HAZE,
    'atmosphere-blend': 0.2,
  },
  light: {
    anchor: 'map',
    color: '#f5f1eb',
    intensity: 0.34,
    position: [1.25, 90, 68],
  },
};

function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ');
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function peerProjectKey(project: Pick<GraphitePeerProject, 'project' | 'country'>) {
  return `${project.project}::${project.country}`;
}

function peerMarkerRadius(project: GraphitePeerProject, selected: boolean) {
  const scaled = clamp(58_000 + project.containedGraphiteMt * 2_150, 74_000, 160_000);
  const tangaBoost = project.isTanga ? 1.18 : 1;
  return scaled * tangaBoost * (selected ? 1.28 : 1);
}

function peerPopupRows(project: GraphitePeerProjectRow) {
  return [
    ['Owner', project.owner ?? project.company],
    ['Listed', project.listing ?? 'Not in peer summary'],
    ['TGC', project.tgcGrade ?? 'Not in peer summary'],
    ['Flake distribution', project.flakeDistribution ?? 'Not cleanly disclosed in peer summary'],
    ['Total resource', project.totalResource ?? project.resource],
    ['Reported contained graphite', project.reportedContainedBasis ?? project.resource],
    ['Metallurgy', project.metallurgy ?? 'Not in peer summary'],
    ['Source basis', project.sourceLabel],
  ];
}

function reliefHeightAt(lon: number, lat: number) {
  const [minLon, minLat, maxLon, maxLat] = TOPO_BOUNDS;
  const u = clamp((lon - minLon) / (maxLon - minLon), 0, 1);
  const v = clamp((lat - minLat) / (maxLat - minLat), 0, 1);
  const ridge =
    Math.sin(u * Math.PI * 5.2 + 0.8) * 42 +
    Math.cos(v * Math.PI * 4.4) * 34 +
    Math.sin((u + v) * Math.PI * 7.5) * 18;
  const shoulder = Math.exp(-((u - 0.54) ** 2 / 0.08 + (v - 0.43) ** 2 / 0.12)) * 160;
  const valley = Math.exp(-((u - 0.23) ** 2 / 0.018 + (v - 0.72) ** 2 / 0.05)) * -72;

  return (ridge + shoulder + valley) * TOPO_VERTICAL_EXAGGERATION;
}

function deckHeightAt(lon: number, lat: number) {
  const [minLon, minLat, maxLon, maxLat] = TOPO_BOUNDS;
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return 0;
  return reliefHeightAt(lon, lat);
}

// Desaturated, luminance-led elevation ramp. The old saturated teal/green stops
// laid a murky colour film over the satellite imagery and fought the analytical
// hillshade; this reads as elevation *shading* — cool deep valleys through
// neutral mid-slopes to warm ivory ridges — and lets the imagery and relief
// carry the detail underneath.
const TERRAIN_HYPSO_STOPS: Array<[number, [number, number, number]]> = [
  [32, [72, 92, 112]],    // valleys — cool grey-blue
  [200, [104, 120, 128]], // lowland
  [340, [140, 146, 142]], // neutral mid-slope
  [500, [180, 172, 156]], // warm stone
  [680, [214, 200, 176]], // light ridge
  [900, [244, 236, 220]], // crest — ivory
];
// The tint is a *shading* layer, not a paint layer — keep it light enough that
// the satellite imagery and the hillshade below stay legible.
const TERRAIN_TINT_ALPHA = 104;

// ── Golden-hour sun rig (geolibre / VRIFY look) ──────────────────────────────
// A single warm, low-angle key light. Azimuth is measured clockwise from north
// (315° = light from the NW, the classic cartographic hillshade convention so
// relief reads correctly to the eye); altitude is the sun's height above the
// horizon (low = long, dramatic shading). These drive BOTH the analytical
// hillshade baked into the terrain colours below AND the deck.gl LightingEffect
// that lights the extruded props, so the whole scene shares one light source.
// Vertical exaggeration applied to the DEM gradient *for shading only* — the
// real relief here is gentle, so without this the hillshade would be a flat
// wash. It sculpts the slopes without touching the actual cell geometry.
const RELIEF_SHADE_EXAG = 4.2;
// Warm key / cool sky-fill tints (0–1 multipliers per channel). Lit slopes pick
// up golden-hour amber; shadowed slopes fall into a cool blue ambient — the
// single biggest "cinematic" lever.
const SUN_WARM_TINT = [1.06, 1.0, 0.9];
const SKY_COOL_TINT = [0.9, 0.96, 1.08];

// deck.gl lighting rig matching the sun above: a warm golden-hour key light
// (direction = the ray FROM the sun toward the ground = -SUN_DIR) over a cool
// sky-blue ambient fill. This lights the extruded props (buildings, mine
// facilities, columns) so they share the terrain's single light source. No
// shadow pass — the terrain is a flat depth-test-off surface that could not
// receive shadows anyway, and the analytical hillshade already carries relief.
const TANGA_LIGHTING = new LightingEffect({
  ambient: new AmbientLight({color: [176, 202, 230], intensity: 0.95}),
  sun: new DirectionalLight({
    color: [255, 241, 216],
    intensity: 1.15,
    direction: [-SUN_DIR[0], -SUN_DIR[1], -SUN_DIR[2]],
  }),
  fill: new DirectionalLight({
    color: [150, 190, 230],
    intensity: 0.4,
    direction: [SUN_DIR[0], SUN_DIR[1], -0.5],
  }),
});

// Analytical hillshade for one DEM cell from its four corner elevations.
// Returns a shade factor in ~[ambient, 1]: 1 = fully lit slope facing the sun,
// ambient = slope in shadow. dxMeters/dyMeters are the cell's ground size.
function cellHillshade(
  sw: number, se: number, ne: number, nw: number,
  dxMeters: number, dyMeters: number
): number {
  const dzdx = (((se - sw) + (ne - nw)) / (2 * dxMeters)) * RELIEF_SHADE_EXAG;
  const dzdy = (((nw - sw) + (ne - se)) / (2 * dyMeters)) * RELIEF_SHADE_EXAG;
  // Surface normal = normalize(-dzdx, -dzdy, 1)
  const len = Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1) || 1;
  const nx = -dzdx / len;
  const ny = -dzdy / len;
  const nz = 1 / len;
  const dot = nx * SUN_DIR[0] + ny * SUN_DIR[1] + nz * SUN_DIR[2];
  // Ambient floor so shadowed faces stay readable, then a soft-ish knee.
  return clamp(0.55 + 0.62 * dot, 0.42, 1.18);
}

// Apply a hillshade factor to an RGB colour, blending in a warm (lit) or cool
// (shadowed) tint so the terrain reads as lit by a golden-hour sun.
function shadeTerrainColor(
  rgb: [number, number, number],
  shade: number
): [number, number, number] {
  const warm = shade >= 1 ? (shade - 1) : 0;          // extra light → warm
  const cool = shade < 0.85 ? (0.85 - shade) : 0;     // in shadow → cool
  return [
    clamp(rgb[0] * shade * (1 + warm * (SUN_WARM_TINT[0] - 1) + cool * (SKY_COOL_TINT[0] - 1)), 0, 255),
    clamp(rgb[1] * shade * (1 + warm * (SUN_WARM_TINT[1] - 1) + cool * (SKY_COOL_TINT[1] - 1)), 0, 255),
    clamp(rgb[2] * shade * (1 + warm * (SUN_WARM_TINT[2] - 1) + cool * (SKY_COOL_TINT[2] - 1)), 0, 255),
  ].map(Math.round) as [number, number, number];
}

function terrainColor(elevation: number): [number, number, number, number] {
  // Smooth continuous hypsometric tint (interpolated, not banded) so the DEM
  // reads as a real elevation surface rather than 5 flat colour steps.
  const first = TERRAIN_HYPSO_STOPS[0];
  const last = TERRAIN_HYPSO_STOPS[TERRAIN_HYPSO_STOPS.length - 1];
  const e = clamp(elevation, first[0], last[0]);
  for (let i = 0; i < TERRAIN_HYPSO_STOPS.length - 1; i += 1) {
    const [e0, c0] = TERRAIN_HYPSO_STOPS[i];
    const [e1, c1] = TERRAIN_HYPSO_STOPS[i + 1];
    if (e <= e1) {
      const t = (e - e0) / (e1 - e0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
        TERRAIN_TINT_ALPHA,
      ];
    }
  }
  return [last[1][0], last[1][1], last[1][2], TERRAIN_TINT_ALPHA];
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

function shortResourceFocusLabel(focus: ResourceFocus) {
  const labels: Record<ResourceFocus, string> = {
    Indicated: 'Indicated',
    Inferred: 'Inferred',
    All: 'All',
    HighTGC: 'High TGC',
    LowTGC: 'Low TGC',
    LowUncertainty: 'Low risk',
    HighFlake: 'Flake',
  };
  return labels[focus];
}

function intentRunLabel(intent: CommandIntent) {
  if (intent.navigation === 'next') return 'next slide';
  if (intent.navigation === 'previous') return 'previous slide';
  if (intent.navigation === 'slide' && intent.slideNumber) return `slide ${intent.slideNumber}`;
  if (intent.resourceFocus) return `${resourceFocusLabel(intent.resourceFocus)} resource`;
  if (intent.cameraAction === 'orbit360') return '360 degree geology spin';
  if (intent.cameraAction === 'orbitVertical360') return 'vertical 360 degree geology spin';
  if (intent.cameraAction === 'rotateDegrees') return `rotate ${intent.degrees ?? 90} degrees`;
  if (intent.cameraAction === 'bottomView') return 'bottom geology view';
  if (intent.cameraAction === 'zoomIn') return 'zoom in';
  if (intent.cameraAction === 'zoomOut') return 'zoom out';
  if (intent.mode) return MODE_LABELS[intent.mode];
  return 'camera command';
}

function modeSummary(mode: WorkbenchMode, routeTarget: RouteTarget, focus: ResourceFocus, tangaInserted: boolean) {
  if (mode === 'ranking') {
    return tangaInserted
      ? 'Tanga is inserted into the peer field after the resource reveal, using its Indicated contained-graphite figure.'
      : 'A published 2023 selected-project benchmark sets the graphite context before the Tanga resource is revealed.';
  }
  if (mode === 'tanzania') return 'Tanga is highlighted inside Tanzania with a project marker.';
  if (mode === 'project') return 'Raised terrain, roads, villages, vegetation, and licence limits are active around the project.';
  if (mode === 'topography') return 'Hillshade, relief mesh, and surface context are pushed into an oblique 3D view.';
  if (mode === 'accessibility') return `Elevated road context, Hale and New Pangani Falls grid nodes, concept mine infrastructure, and route to ${ROUTE_TARGETS[routeTarget].label}.`;
  if (mode === 'drillholes') return 'Assay traces are drawn over the project surface.';
  if (mode === 'subsurface') return 'The surface is opened as a cutaway view with drillholes below.';
  if (mode === 'mine_planning') return 'A conceptual layout derived from original model coordinates, screened against a provisional boundary. Pit geometry, plant siting and costs require engineering validation.';
  if (mode === 'metallurgy') return 'An animated product illustration separates concentrate carbon, recovery and coarse-flake results from the mining concept.';
  if (mode === 'comparison') return 'Tanga is benchmarked against public graphite peers using contained graphite, MRE confidence, metallurgy, and logistics context.';
  if (focus === 'HighTGC') return 'High-grade graphite blocks are isolated using the TGC proxy in the resource model.';
  if (focus === 'LowTGC') return 'Lower-TGC blocks are isolated to show dilution and weaker graphite zones.';
  if (focus === 'LowUncertainty') return 'Lower-uncertainty blocks are shown using Indicated classification as the confidence proxy.';
  if (focus === 'HighFlake') return 'High-flake target zones use metallurgy context and high-TGC Indicated blocks as a spatial proxy.';
  return `${resourceFocusLabel(focus)} resource blocks are isolated from the block model.`;
}

function modeHeadline(mode: WorkbenchMode, focus: ResourceFocus, tangaInserted: boolean) {
  if (mode === 'tanzania') return 'Place it on the map';
  if (mode === 'topography') return 'Read the landscape';
  if (mode === 'drillholes') return 'Drillholes';
  if (mode === 'accessibility') return 'Connect to the port';
  if (mode === 'ranking') return tangaInserted ? 'Tanga Joins The Field' : 'Graphite Peer Field';
  if (mode === 'resource') return `${resourceFocusLabel(focus)} Blocks`;
  if (mode === 'subsurface') return 'Inside Earth';
  if (mode === 'mine_planning') return 'Conceptual Mine Layout';
  if (mode === 'metallurgy') return 'Metallurgy Reveal';
  if (mode === 'comparison') return 'Peer Comparison';
  return 'Tanga, Tanzania';
}

function factsForMode(mode: WorkbenchMode, focus: ResourceFocus) {
  if (mode !== 'resource') return SLIDE_FACTS[mode];

  if (focus === 'HighTGC') {
    return [
      {label: 'Filter', value: '>7% TGC proxy'},
      {label: 'Use', value: 'High-grade spotlight'},
      {label: 'View', value: 'Resource blocks'},
    ];
  }
  if (focus === 'LowTGC') {
    return [
      {label: 'Filter', value: '<3% TGC proxy'},
      {label: 'Use', value: 'Dilution review'},
      {label: 'View', value: 'Low-carbon blocks'},
    ];
  }
  if (focus === 'LowUncertainty') {
    return [
      {label: 'Proxy', value: 'Indicated blocks'},
      {label: 'Use', value: 'Low uncertainty'},
      {label: 'Risk', value: 'Higher confidence'},
    ];
  }
  if (focus === 'HighFlake') {
    return [
      {label: 'Proxy', value: 'High TGC + Indicated'},
      {label: 'Metallurgy', value: '>97% TC conc.'},
      {label: 'Use', value: 'Flake target review'},
    ];
  }

  return SLIDE_FACTS.resource;
}

function legendForMode(mode: WorkbenchMode, routeTarget: RouteTarget, focus: ResourceFocus): LegendItem[] {
  if (mode === 'ranking') {
    return [
      {label: 'Peer projects', detail: 'Reported contained-graphite values', tone: '#a89c94'},
      {label: 'Tanzania peers', detail: 'Mahenge, Epanko, Bunyu', tone: '#c7551b'},
      {label: 'Tanga insert', detail: 'After resource reveal', tone: '#41200e'},
    ];
  }
  if (mode === 'comparison') {
    return [
      {label: 'Tanga', detail: '#5 in selected peer set', tone: '#c7551b'},
      {label: 'Tanzania peers', detail: 'Mahenge, Epanko, Bunyu', tone: '#b9954b'},
      {label: 'Metallurgy', detail: '>97% TC and 93-94% recovery', tone: '#f5f1eb'},
    ];
  }
  if (mode === 'project') {
    return [
      {label: 'Raised DEM', detail: 'Exaggerated project relief', tone: '#a89c94'},
      {label: 'Roads', detail: 'Local access network', tone: '#f8fafc'},
      {label: 'Vegetation', detail: 'Woodland samples', tone: '#4ade80'},
      {label: 'Villages', detail: 'Settlement beacons', tone: '#c7551b'},
    ];
  }
  if (mode === 'topography') {
    return [
      {label: 'DEM relief', detail: 'Raised local mesh context', tone: '#a89c94'},
      {label: 'Hillshade', detail: 'Terrain light/shadow', tone: '#c7551b'},
      {label: 'Vegetation', detail: 'Raised canopy markers', tone: '#4ade80'},
      {label: 'Project AOI', detail: 'Extruded boundary', tone: '#c7551b'},
    ];
  }
  if (mode === 'accessibility') {
    return [
      {label: 'Access route', detail: ROUTE_TARGETS[routeTarget].label, tone: routeTarget === 'rail' ? '#41200e' : '#c7551b'},
      {label: 'Power grid', detail: 'Hale + New Pangani Falls', tone: '#41200e'},
      {label: 'Concept plant', detail: 'Hypothetical 3D mine layout', tone: '#c7551b'},
      {label: 'Major roads', detail: 'Elevated network', tone: '#f8fafc'},
    ];
  }
  if (mode === 'drillholes') {
    return [
      {label: 'High grade', detail: '≥8% TGC intercept', tone: '#ef4444'},
      {label: 'Medium grade', detail: '4-8% TGC', tone: '#facc15'},
      {label: 'Low grade', detail: '<4% TGC', tone: '#2dd4bf'},
      {label: 'Collar', detail: 'Hole start on surface', tone: '#ffffff'},
    ];
  }
  if (mode === 'subsurface') {
    return [
      {label: 'Cutaway', detail: 'Terrain opened for view', tone: '#e2e8f0'},
      {label: 'Drillholes below', detail: 'Assay traces through geology', tone: '#2dd4bf'},
    ];
  }
  if (mode === 'resource') {
    if (focus === 'HighTGC') {
      return [
        {label: 'Very high grade', detail: '>=8% TGC blocks', tone: '#ef4444'},
        {label: 'High grade', detail: '6-8% TGC blocks', tone: '#f97316'},
        {label: 'Model shell', detail: 'Resource envelope', tone: '#facc15'},
      ];
    }
    if (focus === 'LowTGC') {
      return [
        {label: 'Low grade', detail: '1-4% TGC blocks', tone: '#2dd4bf'},
        {label: 'Trace grade', detail: '<1% TGC / dilution', tone: '#7dd3fc'},
        {label: 'Drillhole context', detail: 'Assay traces', tone: '#facc15'},
      ];
    }
    if (focus === 'LowUncertainty') {
      return [
        {label: 'Indicated blocks', detail: 'Lower uncertainty proxy', tone: '#2dd4bf'},
        {label: 'Grade color', detail: 'Every block still by TGC', tone: '#facc15'},
        {label: 'Drillhole density', detail: 'Support context', tone: '#7dd3fc'},
      ];
    }
    if (focus === 'HighFlake') {
      return [
        {label: 'Flake proxy', detail: 'High-TGC Indicated blocks', tone: '#fef3c7'},
        {label: 'Very high grade', detail: '>=8% TGC blocks', tone: '#ef4444'},
        {label: 'High grade', detail: '6-8% TGC blocks', tone: '#f97316'},
      ];
    }
    return [
      {label: 'Very high grade', detail: '>=8% TGC blocks', tone: '#ef4444'},
      {label: 'Medium grade', detail: '4-6% TGC blocks', tone: '#facc15'},
      {label: 'Low grade', detail: '1-4% TGC blocks', tone: '#2dd4bf'},
    ];
  }
  if (mode === 'mine_planning') {
    return [
      {label: 'Candidate excavations', detail: 'Block-informed geometry', tone: '#c7551b'},
      {label: 'Plant', detail: 'Illustrative concentrator', tone: '#facc15'},
      {label: 'Boundary', detail: 'Provisional; legal check pending', tone: '#2dd4bf'},
    ];
  }
  if (mode === 'metallurgy') {
    return [
      {label: 'Purity', detail: '>97% TC concentrate', tone: '#2dd4bf'},
      {label: 'TDM008', detail: '72.7% mass above 150 µm · AMC Table II', tone: '#facc15'},
      {label: 'Recovery', detail: '75.8–95.2% across composites · IMO Table 2', tone: '#ef4444'},
    ];
  }
  return [
    {label: 'Tanga area', detail: 'Regional boundary', tone: '#a89c94'},
    {label: 'Project AOI', detail: 'License boundary', tone: '#c7551b'},
    {label: 'Project marker', detail: 'Sakariya focus', tone: '#41200e'},
  ];
}

function niceScale(viewState: DeckViewState, threeVisible: boolean) {
  if (threeVisible) {
    return {label: '500 m', width: 118, detail: 'local geology scale'};
  }

  const latitude = viewState.latitude * Math.PI / 180;
  const metersPerPixel = 156543.03392 * Math.cos(latitude) / 2 ** viewState.zoom;
  const targetMeters = Math.max(1, metersPerPixel * 132);
  const magnitude = 10 ** Math.floor(Math.log10(targetMeters));
  const niceMeters = [1, 2, 5, 10]
    .map((factor) => factor * magnitude)
    .reduce((best, value) => (value <= targetMeters ? value : best), magnitude);
  const width = Math.max(74, Math.min(176, niceMeters / metersPerPixel));
  const label = niceMeters >= 1000 ? `${Number((niceMeters / 1000).toFixed(1))} km` : `${Math.round(niceMeters)} m`;
  return {label, width, detail: 'screen scale'};
}

function formatDistance(meters: number) {
  if (!Number.isFinite(meters) || meters <= 0) return 'route pending';
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters > 50_000 ? 0 : 1)} km` : `${Math.round(meters)} m`;
}

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'time pending';
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}

function haversineMeters(a: [number, number], b: [number, number]) {
  const radius = 6_371_000;
  const lat1 = a[1] * Math.PI / 180;
  const lat2 = b[1] * Math.PI / 180;
  const deltaLat = (b[1] - a[1]) * Math.PI / 180;
  const deltaLon = (b[0] - a[0]) * Math.PI / 180;
  const value =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function pathDistanceMeters(path: Array<[number, number, number]>) {
  return path.reduce((total, point, index) => {
    if (index === 0) return total;
    return total + haversineMeters([path[index - 1][0], path[index - 1][1]], [point[0], point[1]]);
  }, 0);
}

function powerGridDistanceSummary() {
  return POWER_GRID_NODES.map((node) => `${node.shortName} ${node.distanceKm.toFixed(1)} km direct`).join(' / ');
}

function routeSummary(routeInfo: RouteInfo | null, routeLoading: boolean, target: RouteTarget) {
  if (routeLoading) return `Finding road route to ${ROUTE_TARGETS[target].label}`;
  if (!routeInfo || routeInfo.target !== target) return `Route to ${ROUTE_TARGETS[target].label} pending`;
  if (target === 'power') {
    return `${ROUTE_TARGETS[target].label}: ${formatDistance(routeInfo.distanceMeters)} / ${formatDuration(routeInfo.durationSeconds)}; ${powerGridDistanceSummary()}`;
  }
  return `${ROUTE_TARGETS[target].label}: ${formatDistance(routeInfo.distanceMeters)} / ${formatDuration(routeInfo.durationSeconds)}`;
}

function routeElevationProfile(path: Array<[number, number, number]>, routeInfo: RouteInfo | null, target: RouteTarget): RouteProfile {
  let cumulativeDistance = 0;
  const distances = path.map((point, index) => {
    if (index > 0) {
      const previous = path[index - 1];
      cumulativeDistance += haversineMeters([previous[0], previous[1]], [point[0], point[1]]);
    }
    return cumulativeDistance;
  });
  const fallbackDistance = pathDistanceMeters(path);
  const totalDistance = routeInfo?.target === target ? routeInfo.distanceMeters : fallbackDistance;
  const durationSeconds = routeInfo?.target === target ? routeInfo.durationSeconds : fallbackDistance / 10.5;
  const elevations = path.map((point) => clamp(point[2] - 56, 0, 420));
  const minElevation = Math.floor(Math.min(...elevations, 0));
  const maxElevation = Math.ceil(Math.max(...elevations, 1));
  const elevationSpan = Math.max(1, maxElevation - minElevation);
  const safeDistance = Math.max(1, distances[distances.length - 1] ?? totalDistance);
  const width = 222;
  const height = 58;
  const points = path.map((_point, index) => {
    const x = 4 + (distances[index] / safeDistance) * width;
    const y = 4 + (1 - (elevations[index] - minElevation) / elevationSpan) * height;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return {
    points,
    minElevation,
    maxElevation,
    distanceLabel: formatDistance(totalDistance),
    durationLabel: formatDuration(durationSeconds),
    targetLabel: ROUTE_TARGETS[target].label,
    source: routeInfo?.target === target ? routeInfo.source : 'fallback',
  };
}

function sceneCalloutsForMode(
  mode: WorkbenchMode,
  routeTarget: RouteTarget,
  focus: ResourceFocus,
  routeProfile: RouteProfile,
  relief: ReliefStats
): SceneCallout[] {
  if (mode === 'tanzania') {
    return [
      // Keep the country scene focused on one project locator. The peer chapter
      // owns the deposit comparison; this map introduces the district and the
      // report-stated port connection without repeating a resource headline.
      {id: 'project', label: 'Tanga · Mkinga District', detail: '72 km to Tanga Port · PaulSam, June 2023', boxX: 55, boxY: 56, tone: '#c7551b', anchor: wgs84Anchor(PROJECT_CENTER, 90000), offset: {x: 88, y: -96}},
    ];
  }
  if (mode === 'project') {
    // One bold callout only — the licence. (Was 2; the village-context box added
    // noise and repeated what the map already shows.)
    return [
    ];
  }
  if (mode === 'topography') {
    // One callout — the relief story. (The AOI outline is already drawn + labelled.)
    //
    // Reads the measured tile relief, NOT `routeProfile`: that profile samples
    // `reliefHeightAt`, which synthesises relief from noise for the 2D map and
    // then clamps it to 0..420, so its "range" was the clamp, not the ground.
    return [
      {id: 'relief', label: 'Survey elevation range', detail: `${formatReliefWindow(relief)} across valid survey coverage`, boxX: 50, boxY: 33, tone: '#a89c94', anchor: wgs84Anchor(PROJECT_CENTER, 130)},
    ];
  }
  if (mode === 'accessibility') {
    const targetTone = routeTarget === 'power' ? '#facc15' : routeTarget === 'rail' ? '#a855f7' : '#5eead4';
    // Two callouts — the route and the grid. (Dropped the redundant "Tanga
    // project" origin box; the project is obvious as the route's start.)
    return [
      // Anchored on the middle of the corridor rather than its destination.
      // The destination is where the port and rail pins already sit, so a
      // callout anchored there landed on top of both of them.
      {id: 'route', label: 'SELECTED ROUTE', detail: `${routeProfile.source === 'osrm' ? 'Mapped road network' : 'Indicative mapped path'} · ${routeProfile.targetLabel}`, boxX: 38, boxY: 43, tone: targetTone, anchor: wgs84Anchor(routeCorridorMidpoint(routeTarget), 420)},
      ...POWER_GRID_NODES.map((node, index) => ({id: `power-${node.id}`, label: node.shortName, detail: `${node.distanceKm.toFixed(1)} km direct · hydro / grid node`, boxX: 66, boxY: 38 + index * 22, tone: '#a89c94', anchor: wgs84Anchor(node)})),
    ];
  }
  if (mode === 'ranking') {
    return [
      {id: 'peer', label: 'Global peer field', detail: 'Selected 10-project benchmark before Tanga reveal', boxX: 45, boxY: 35, tone: '#a89c94'},
    ];
  }
  if (mode === 'comparison') {
    return [
      {id: 'comparison', label: 'Tanga Graphite Project', detail: 'Project location · Tanzania', boxX: 45, boxY: 38, tone: '#c7551b', anchor: wgs84Anchor(PROJECT_CENTER), offset: {x: 104, y: -88}},
    ];
  }
  if (mode === 'resource') {
    return [
      {id: 'focus', label: `${resourceFocusLabel(focus)} filter`, detail: 'Voice command isolates only the requested block population', boxX: 60, boxY: 36, tone: '#ef4444'},
    ];
  }
  return [];
}

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function colorForCarbon(value: unknown): [number, number, number, number] {
  const carbon = Number(value);
  if (!Number.isFinite(carbon)) return [148, 163, 184, 210];
  if (carbon >= 8) return [239, 68, 68, 230];
  if (carbon >= 4) return [250, 204, 21, 230];
  if (carbon >= 1) return [45, 212, 191, 220];
  return [125, 211, 252, 190];
}

/**
 * Waypoint roughly halfway along each corridor — the same bend `routePath`
 * uses. Callouts describing a route anchor here rather than at its
 * destination, where the port and rail pins already sit.
 */
const ROUTE_MIDPOINTS: Record<RouteTarget, {lon: number; lat: number}> = {
  port: {lon: 38.93, lat: -4.94},
  rail: {lon: 38.94, lat: -4.96},
  power: {lon: 38.71, lat: -5.05},
};

function routeCorridorMidpoint(target: RouteTarget) {
  return ROUTE_MIDPOINTS[target];
}

function routePath(target: RouteTarget, heightAt: (lon: number, lat: number) => number) {
  const destination = ROUTE_TARGETS[target];
  const mid: [number, number] = target === 'port' ? [38.93, -4.94] : target === 'rail' ? [38.94, -4.96] : [38.71, -5.05];
  return [[PROJECT_CENTER.lon, PROJECT_CENTER.lat], mid, [destination.lon, destination.lat]]
    .map(([lon, lat]) => [lon, lat, heightAt(lon, lat) + 52] as [number, number, number]);
}

function offsetCoordinate(eastMeters: number, northMeters: number): [number, number] {
  return [
    PROJECT_CENTER.lon + eastMeters / METERS_PER_DEGREE_LON,
    PROJECT_CENTER.lat + northMeters / METERS_PER_DEGREE_LAT,
  ];
}

let lowReliefPlantPadCache: {
  east: number;
  north: number;
  lon: number;
  lat: number;
  elevation: number;
  slope: number;
} | null = null;

function lowReliefPlantPad() {
  if (lowReliefPlantPadCache) return lowReliefPlantPadCache;

  let best = {
    east: 2200,
    north: -500,
    elevation: Infinity,
    slope: Infinity,
    score: Infinity,
  };

  for (let east = -2200; east <= 2200; east += 100) {
    for (let north = -1800; north <= 1000; north += 100) {
      const distance = Math.hypot(east, north);
      if (distance < 650 || distance > 2400) continue;

      const [lon, lat] = offsetCoordinate(east, north);
      const elevation = deckHeightAt(lon, lat);
      const sample = 160;
      const slope = [
        offsetCoordinate(east + sample, north),
        offsetCoordinate(east - sample, north),
        offsetCoordinate(east, north + sample),
        offsetCoordinate(east, north - sample),
      ].map(([sampleLon, sampleLat]) => Math.abs(deckHeightAt(sampleLon, sampleLat) - elevation))
        .reduce((total, value) => total + value, 0) / 4;
      const nearPenalty = Math.max(0, 1200 - distance) * 0.025;
      const score = elevation + slope * 7 + nearPenalty;

      if (score < best.score) {
        best = {east, north, elevation, slope, score};
      }
    }
  }

  const [lon, lat] = offsetCoordinate(best.east, best.north);
  lowReliefPlantPadCache = {
    east: best.east,
    north: best.north,
    lon,
    lat,
    elevation: best.elevation,
    slope: best.slope,
  };
  return lowReliefPlantPadCache;
}

function minePadDetail() {
  const pad = lowReliefPlantPad();
  return `DEM low-relief pad, relative elevation ${pad.elevation.toFixed(0)}, slope ${pad.slope.toFixed(1)}`;
}

function locateMineItem<T extends {east: number; north: number; detail: string; id: string}>(item: T) {
  const pad = lowReliefPlantPad();
  const east = pad.east + item.east;
  const north = pad.north + item.north;
  const [lon, lat] = offsetCoordinate(east, north);
  return {
    ...item,
    east,
    north,
    lon,
    lat,
    padElevation: pad.elevation,
    padSlope: pad.slope,
    detail: item.id === 'process-plant' ? minePadDetail() : item.detail,
  };
}

export type ReliefRaster = {
  image: HTMLCanvasElement;
  /** [west, south, east, north] in degrees. */
  bounds: [number, number, number, number];
};

/**
 * Hillshade raster for the topography scene, rendered from the hi-res DEM.
 *
 * Drawn as a single image rather than a polygon mesh. The previous version of
 * this laid down thousands of flat-shaded quads, which read as a visible grid
 * however fine the cells got — the same failure the old procedural version had,
 * just at a smaller pitch. A raster is what a GIS would use for relief: it
 * stays smooth at any zoom and costs one draw call.
 *
 * Shading is a standard surface-normal hillshade from a north-west sun, tinted
 * by elevation, so ridges and drainage read the way they do on a topo sheet.
 */
function buildHillshadeRaster(dem: HiresDem): ReliefRaster | null {
  if (typeof document === 'undefined') return null;

  const SIZE = 512;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext('2d');
  if (!context) return null;

  const [westLon, southLat] = proj4('EPSG:32737', 'WGS84', [dem.minX, dem.minY]) as [number, number];
  const [eastLon, northLat] = proj4('EPSG:32737', 'WGS84', [dem.maxX, dem.maxY]) as [number, number];

  const image = context.createImageData(SIZE, SIZE);
  const span = Math.max(1, dem.maxElevation - dem.minElevation);
  // Ground distance between samples, for a slope that is not exaggerated.
  const metresPerStep = (dem.maxX - dem.minX) / SIZE;
  // Sun from the north-west, the cartographic convention.
  const sun = {x: -0.6, y: 0.6, z: 0.53};

  for (let row = 0; row < SIZE; row += 1) {
    const lat = northLat - ((row + 0.5) / SIZE) * (northLat - southLat);
    for (let column = 0; column < SIZE; column += 1) {
      const lon = westLon + ((column + 0.5) / SIZE) * (eastLon - westLon);
      const index = (row * SIZE + column) * 4;

      const here = dem.sample(lon, lat);
      if (here === null) {
        image.data[index + 3] = 0;
        continue;
      }

      // Central differences give the surface normal.
      const stepLon = (eastLon - westLon) / SIZE;
      const stepLat = (northLat - southLat) / SIZE;
      const east = dem.sample(lon + stepLon, lat) ?? here;
      const west = dem.sample(lon - stepLon, lat) ?? here;
      const north = dem.sample(lon, lat + stepLat) ?? here;
      const south = dem.sample(lon, lat - stepLat) ?? here;

      const dzdx = (east - west) / (2 * metresPerStep);
      const dzdy = (north - south) / (2 * metresPerStep);
      const length = Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const light = clamp(((-dzdx * sun.x - dzdy * sun.y + sun.z) / length + 0.15) / 1.1, 0, 1);

      const tint = terrainColor(here);
      // Keep the shading gentle: this is context under the licence outline, not
      // the subject of the frame.
      const shade = 0.55 + light * 0.62;

      image.data[index] = Math.min(255, Math.round(tint[0] * shade));
      image.data[index + 1] = Math.min(255, Math.round(tint[1] * shade));
      image.data[index + 2] = Math.min(255, Math.round(tint[2] * shade));

      // Feather the rectangle so the raster dissolves into the imagery around
      // it rather than ending on a hard tile edge.
      const edgeU = Math.min(column, SIZE - 1 - column) / (SIZE * 0.5);
      const edgeV = Math.min(row, SIZE - 1 - row) / (SIZE * 0.5);
      image.data[index + 3] = Math.round(170 * clamp(Math.min(edgeU, edgeV) * 3.6, 0, 1));
    }
  }

  context.putImageData(image, 0, 0);
  return {image: canvas, bounds: [westLon, southLat, eastLon, northLat]};
}

function locatedMineFacilities() {
  return HYPOTHETICAL_MINE_FACILITIES.map(locateMineItem);
}

function locatedMinePoints() {
  return HYPOTHETICAL_MINE_POINTS.map(locateMineItem);
}

function rotatedFootprint(eastMeters: number, northMeters: number, widthMeters: number, depthMeters: number, bearingDegrees: number) {
  const angle = bearingDegrees * Math.PI / 180;
  const corners = [
    [-widthMeters / 2, -depthMeters / 2],
    [widthMeters / 2, -depthMeters / 2],
    [widthMeters / 2, depthMeters / 2],
    [-widthMeters / 2, depthMeters / 2],
  ];
  const coordinates = corners.map(([east, north]) => {
    const rotatedEast = eastMeters + east * Math.cos(angle) - north * Math.sin(angle);
    const rotatedNorth = northMeters + east * Math.sin(angle) + north * Math.cos(angle);
    return offsetCoordinate(rotatedEast, rotatedNorth);
  });
  coordinates.push(coordinates[0]);
  return [coordinates];
}

function mineFacilityCollection(facilities = locatedMineFacilities()) {
  return {
    type: 'FeatureCollection',
    features: facilities.map((facility) => ({
      type: 'Feature',
      properties: facility,
      geometry: {
        type: 'Polygon',
        coordinates: rotatedFootprint(facility.east, facility.north, facility.width, facility.depth, facility.bearing),
      },
    })),
  };
}

function minePointPosition(point: ReturnType<typeof locatedMinePoints>[number], heightAt: (lon: number, lat: number) => number): [number, number, number] {
  return [point.lon, point.lat, heightAt(point.lon, point.lat) + 28];
}

function mineConveyorPaths(heightAt: (lon: number, lat: number) => number) {
  const pad = lowReliefPlantPad();
  const makePoint = (east: number, north: number, lift = 44) => {
    const [lon, lat] = offsetCoordinate(pad.east + east, pad.north + north);
    return [lon, lat, heightAt(lon, lat) + lift] as [number, number, number];
  };

  return [
    {
      name: 'ROM to crusher conveyor',
      detail: 'Concept material flow',
      path: [makePoint(-990, -190), makePoint(-900, -232, 54), makePoint(-835, -275)],
    },
    {
      name: 'Crusher to process plant conveyor',
      detail: 'Concept material flow',
      path: [makePoint(-835, -275), makePoint(-680, -318, 60), makePoint(-520, -380)],
    },
    {
      name: 'Process plant to product stockpile',
      detail: 'Concept concentrate flow',
      path: [makePoint(-520, -380), makePoint(-385, -404, 54), makePoint(-260, -430)],
    },
  ];
}

function powerGridCorridors(heightAt: (lon: number, lat: number) => number) {
  const point = (lon: number, lat: number, lift = 125) => [lon, lat, heightAt(lon, lat) + lift] as [number, number, number];
  const hale = POWER_GRID_NODES[0];
  const pangani = POWER_GRID_NODES[1];

  return [
    {
      name: 'Indicative project grid spur',
      detail: 'Concept line from project toward Hale grid node',
      path: [
        point(PROJECT_CENTER.lon, PROJECT_CENTER.lat, 145),
        point(38.735, -4.96, 156),
        point(38.675, -5.13, 150),
        point(hale.lon, hale.lat, 142),
      ],
    },
    {
      name: 'Hale - New Pangani Falls link',
      detail: 'Regional hydro grid context',
      path: [
        point(hale.lon, hale.lat, 150),
        point(38.636, -5.326, 154),
        point(pangani.lon, pangani.lat, 150),
      ],
    },
  ];
}

function isProjectLayer(feature: any) {
  return feature.properties?.layer === 'Merged license boundary' || feature.properties?.layer === 'Project boundary';
}

function featurePoint(
  feature: GeoJsonFeature,
  elevationOffset = 0,
  heightAt: (lon: number, lat: number) => number = deckHeightAt
): [number, number, number] {
  const coordinates = feature.geometry?.coordinates ?? [PROJECT_CENTER.lon, PROJECT_CENTER.lat];
  const lon = Number(coordinates[0]);
  const lat = Number(coordinates[1]);
  const safeLon = Number.isFinite(lon) ? lon : PROJECT_CENTER.lon;
  const safeLat = Number.isFinite(lat) ? lat : PROJECT_CENTER.lat;
  return [
    safeLon,
    safeLat,
    heightAt(safeLon, safeLat) + elevationOffset,
  ];
}

// ── Presentation utilities ───────────────────────────────────────────
// Consistent number formatting so "183 Mt" / "4.86% TGC" never appear as
// "183.0 Mt" or "4.86000%" anywhere in the deck.
function fmtMt(mt: number) {
  return (mt >= 100 ? mt.toFixed(0) : mt.toFixed(1)) + ' Mt';
}
function fmtPct(pct: number, digits = 2) {
  return pct.toFixed(digits) + '%';
}
function fmtElapsed(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function encodeLayerSettings(settings: DeckLayerSettings) {
  return DECK_LAYERS.map(({id}) => `${id}:${settings[id].visible ? 1 : 0}:${Math.round(clamp(settings[id].opacity,0,1)*100)}`).join(',');
}
function decodeLayerSettings(value: string | null, drillingVisible: boolean): DeckLayerSettings | null {
  if (!value) return null;
  const parsed: Partial<DeckLayerSettings> = {};
  for (const entry of value.split(',')) {
    const [rawId, rawVisible, rawOpacity, extra] = entry.split(':');
    if (extra !== undefined || !DECK_LAYERS.some(({id}) => id === rawId) || !['0','1'].includes(rawVisible)) return null;
    const opacity = Number(rawOpacity);
    if (!Number.isInteger(opacity) || opacity < 0 || opacity > 100) return null;
    parsed[rawId as DeckLayerId] = {visible: rawVisible === '1', opacity: opacity / 100};
  }
  // The `geology` layer was added after v1 links shipped. Keep valid earlier
  // links usable by filling that one new setting from the safe default.
  if (DECK_LAYERS.some(({id}) => id !== 'geology' && !parsed[id])) return null;
  return {...DEFAULT_LAYER_SETTINGS, ...parsed, drilling: parsed.drilling ?? {...DEFAULT_LAYER_SETTINGS.drilling, visible:drillingVisible}};
}
function layerSettingsAreModified(settings: DeckLayerSettings, drillingVisible: boolean) {
  return DECK_LAYERS.some(({id}) => settings[id].visible !== (id === 'drilling' ? drillingVisible : true) || settings[id].opacity < 1);
}

// URL hash <-> scene id (deep-linkable slides, refresh-safe)
const SCENE_HASH_KEY = 'tanga:lastScene';
function readHashScene(): string | null {
  if (typeof window === 'undefined') return null;
  const h = window.location.hash.replace(/^#/, '');
  return h || null;
}
function writeHashScene(mode: string, viewId?: string, peerKey?: string, featureId?: string, layers?: DeckLayerSettings, hiddenUnits?: string[]) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.hash = mode;
  if (viewId) url.searchParams.set('view', viewId);
  else url.searchParams.delete('view');
  if (peerKey) url.searchParams.set('peer', peerKey);
  else url.searchParams.delete('peer');
  if (featureId) url.searchParams.set('feature', featureId);
  else url.searchParams.delete('feature');
  if (layers) url.searchParams.set('layers', encodeLayerSettings(layers));
  else url.searchParams.delete('layers');
  const units=hiddenUnits?.length?hiddenUnits.join('|'):undefined;
  if (units) url.searchParams.set('units',units);
  else url.searchParams.delete('units');
  if (viewId || peerKey || featureId || layers || units) url.searchParams.set('v','1');
  else url.searchParams.delete('v');
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (`${window.location.pathname}${window.location.search}${window.location.hash}` === next) return;
  history.replaceState(null, '', next);
  try { window.localStorage?.setItem(SCENE_HASH_KEY, mode); } catch {}
}
function readStoredScene(): string | null {
  if (typeof window === 'undefined') return null;
  try { return window.localStorage?.getItem(SCENE_HASH_KEY); } catch { return null; }
}

function roadImportance(highway: string) {
  if (highway === 'primary' || highway === 'secondary' || highway === 'tertiary') return 3;
  if (highway === 'unclassified' || highway === 'residential') return 2;
  return 1;
}

function featureToRoadPaths(feature: GeoJsonFeature, heightAt: (lon: number, lat: number) => number): RoadPath[] {
  const highway = String(feature.properties?.highway ?? 'track');
  const name = String(feature.properties?.name ?? highway);
  const makePath = (line: any[]) => line
    .map((coord) => {
      const lon = Number(coord?.[0]);
      const lat = Number(coord?.[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      return [lon, lat, heightAt(lon, lat) + 18 + roadImportance(highway) * 7] as [number, number, number];
    })
    .filter(Boolean) as Array<[number, number, number]>;

  if (feature.geometry?.type === 'LineString') {
    const path = makePath(feature.geometry.coordinates ?? []);
    return path.length > 1 ? [{path, highway, name}] : [];
  }

  if (feature.geometry?.type === 'MultiLineString') {
    return (feature.geometry.coordinates ?? [])
      .map((line: any[]) => makePath(line))
      .filter((path: Array<[number, number, number]>) => path.length > 1)
      .map((path: Array<[number, number, number]>) => ({path, highway, name}));
  }

  return [];
}

function treeHeight(feature: GeoJsonFeature) {
  const id = Number(feature.properties?.osm_id ?? 1);
  return 28 + (Math.abs(id) % 6) * 7;
}

function buildingHeight(feature: any) {
  const explicit = Number(feature.properties?.height);
  if (Number.isFinite(explicit) && explicit > 0) return clamp(explicit, 4, 48);
  const levels = Number(feature.properties?.levels);
  if (Number.isFinite(levels) && levels > 0) return clamp(levels * 3.4, 4, 42);
  return feature.properties?.building === 'school' ? 11 : 7;
}

export default function TangaDeckWorkbench() {
  const [activeMode, setActiveMode] = useState<WorkbenchMode>(DEFAULT_MODE);
  const [isExploreMode, setExploreMode] = useState(false);
  const [isInspectMode, setIsInspectMode] = useState(false);
  const toggleInspectMode = useCallback(() => setIsInspectMode(prev => !prev), []);
  const [isBookendOpen, setIsBookendOpen] = useState(false);
  const closeBookend = useCallback(() => setIsBookendOpen(false), []);
  const [activeShotIndex, setActiveShotIndex] = useState(0);
  const [layerSettings, setLayerSettings] = useState<DeckLayerSettings>(DEFAULT_LAYER_SETTINGS);
  const restoredLayerSettingsRef = useRef<WorkbenchMode|null>(null);
  const [geologySectionShown, setGeologySectionShown] = useState(false);
  const [selectedGeologyUnit, setSelectedGeologyUnit] = useState<GeologyUnitSelection|null>(null);
  const [utilitiesVisible,setUtilitiesVisible] = useState(false);
  const [resourceToolsMount,setResourceToolsMount] = useState<HTMLDivElement|null>(null);
  const [terrainToolsMount, setTerrainToolsMount] = useState<HTMLDivElement|null>(null);
  const [geologyLegendMount, setGeologyLegendMount] = useState<HTMLDivElement|null>(null);
  const [hiddenGeologyUnits,setHiddenGeologyUnits]=useState<string[]>([]);
  const [availableMineFacilities,setAvailableMineFacilities]=useState<string[]>([]);
  const [selectedMilestoneId, setSelectedMilestoneId] = useState('drilling');
  const [routeTarget, setRouteTarget] = useState<RouteTarget>('port');
  const [resourceFocus, setResourceFocus] = useState<ResourceFocus>('Indicated');
  const [viewState, setViewState] = useState<DeckViewState>(VIEW_STATES[DEFAULT_MODE]);
  // Timestamp of the last user camera gesture (or scene change) — the idle
  // slow-orbit only kicks in once the camera has been still for a beat.
  const lastCameraInteractRef = useRef<number>(0);
  // When a programmatic fly-to is running, deck animates it internally. Writing
  // its interpolated view state back to us (without the transition props) would
  // CANCEL the flight — which silently killed every camera move in production
  // builds. We record when the flight should end and ignore deck's echo until
  // then, unless the user grabs the camera.
  const flightUntilRef = useRef<number>(0);
  const [commandText, setCommandText] = useState('');
  const [statusText, setStatusText] = useState('Peer ranking ready');
  const [pipeline, setPipeline] = useState('Text/voice -> intent -> map action');
  const [labels, setLabels] = useState<GeoJsonFeature[]>([]);
  const [villages, setVillages] = useState<GeoJsonFeature[]>([]);
  const [vegetation, setVegetation] = useState<GeoJsonFeature[]>([]);
  const [roadFeatures, setRoadFeatures] = useState<GeoJsonFeature[]>([]);
  const [boundaryAnchor, setBoundaryAnchor] = useState<{lon: number; lat: number} | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/generated/merged-license-boundary.geojson').then(response => response.json()).then(payload => {
      const feature=payload.features?.find((candidate: any) => isProjectLayer(candidate));
      const coordinates=feature?.geometry?.coordinates;
      const ring=feature?.geometry?.type==='MultiPolygon'?coordinates?.[0]?.[0]:coordinates?.[0];
      if (!cancelled && Array.isArray(ring) && ring.length) {
        const point = ring[Math.floor(ring.length / 4)];
        if (Number.isFinite(point?.[0]) && Number.isFinite(point?.[1])) setBoundaryAnchor({lon: point[0], lat: point[1]});
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [routeInfo, setRouteInfo] = useState<RouteInfo | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [mapLoadState, setMapLoadState] = useState<SceneLoadState>('loading');
  // Probe once on mount: DeckGL's luma device creation rejects asynchronously
  // when the browser has no GPU, which no React handler can catch.
  const [webglAvailable, setWebglAvailable] = useState(true);
  useEffect(() => {
    const disableWebgl = () => {
      setWebglAvailable(false);
      setMapLoadState('error');
      console.info('[Tanga telemetry] WebGL unavailable in this browser; showing static chapter references');
    };
    // A bare probe can succeed while luma's richer context request still
    // fails, so also absorb that specific async rejection.
    const onRejection = (event: PromiseRejectionEvent) => {
      if (!/failed to create webgl context/i.test(String((event.reason as Error)?.message ?? event.reason))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      disableWebgl();
    };
    window.addEventListener('unhandledrejection', onRejection, true);
    let ok = false;
    try {
      const probe = document.createElement('canvas');
      const gl = (probe.getContext('webgl2') || probe.getContext('webgl')) as WebGLRenderingContext | null;
      ok = Boolean(gl);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { ok = false; }
    if (!ok) disableWebgl();
    return () => window.removeEventListener('unhandledrejection', onRejection, true);
  }, []);
  const [mapFirstIdleMs,setMapFirstIdleMs]=useState<number|null>(null);
  // Bumped when the MapLibre instance becomes available, so memos that project
  // through it recompute once it exists.
  // The MapLibre instance itself, held in state rather than only in a ref.
  // Memos that project lon/lat through the map must recompute when it becomes
  // available, and assigning a ref does not trigger a render — which is why
  // the globe's peer labels stayed empty until an unrelated camera nudge.
  const [mapInstance, setMapInstance] = useState<MapRef['getMap'] extends () => infer M ? M | null : null>(null);
  // Bumped as the MapLibre camera moves. Labels that project through the map
  // have to follow its camera, not React's `viewState`: during a fly-to the two
  // are not in step, so without this the peer labels sit in the wrong place for
  // the whole flight and only snap correct on the next unrelated re-render.
  const [mapCameraTick, setMapCameraTick] = useState(0);
  // Relief cells for the topography scene, sampled from the real DEM.
  const [reliefRaster, setReliefRaster] = useState<ReliefRaster | null>(null);
  const [contextLoadState, setContextLoadState] = useState<SceneLoadState>('idle');
  const [routeLoadState, setRouteLoadState] = useState<SceneLoadState>('idle');
  const [threeLoadReport, setThreeLoadReport] = useState<ThreeLoadReport>(DEFAULT_THREE_LOAD_REPORT);
  const [recentCommands, setRecentCommands] = useState<PromptChip[]>(DEFAULT_RECENT_COMMANDS);
  const [commandTimingText, setCommandTimingText] = useState('No command run yet');
  const [llmStatus, setLlmStatus] = useState<'checking' | 'online' | 'fallback'>('fallback');
  const [isListening, setIsListening] = useState(false);
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceEngine, setVoiceEngine] = useState<'none' | 'browser' | 'recorder'>('none');
  const [voiceDebug, setVoiceDebug] = useState('Voice diagnostics idle');
  const [storyHeroState, setStoryHeroState] = useState<StoryHeroState>('playing');
  const [contextReady, setContextReady] = useState(false);
  const [resourceHasBeenShown, setResourceHasBeenShown] = useState(false);
  const [threeSceneRequested, setThreeSceneRequested] = useState(false);
  const [threeSceneRevision, setThreeSceneRevision] = useState(0);
  const [threeSceneRecoveryView, setThreeSceneRecoveryView] = useState<ThreeSceneRecoveryView | null>(null);
  const [shareStatus, setShareStatus] = useState('');
  const [fallbackPreflight, setFallbackPreflight] = useState<FallbackPreflightResult[] | null>(null);
  const [fallbackPreflightRunning, setFallbackPreflightRunning] = useState(false);
  const [assetReadiness, setAssetReadiness] = useState<AssetReadinessResult | null>(null);
  const [assetReadinessRunning, setAssetReadinessRunning] = useState(false);
  const [allChapterAssetReadiness, setAllChapterAssetReadiness] = useState<AllChapterAssetReadinessResult | null>(null);
  const [allChapterAssetReadinessRunning, setAllChapterAssetReadinessRunning] = useState(false);
  const [deckPreparation,setDeckPreparation]=useState<DeckPreparationState|null>(null);
  const deckPreparationAbortRef=useRef<AbortController|null>(null);
  const [chapterReadiness, setChapterReadiness] = useState<Partial<Record<WorkbenchMode, LoadStage[]>>>({});
  const [chapterReadinessLoaded,setChapterReadinessLoaded]=useState(false);
  const chapterReadinessHydratedRef=useRef(false);
  const [threeCameraCommand, setThreeCameraCommand] = useState<ThreeCameraCommand | null>(null);
  const [pitBlockFocusIndex,setPitBlockFocusIndex]=useState<number|null>(null);
  const [pitGradeFocus,setPitGradeFocus]=useState<string|null>(null);
  const threeCameraSequenceRef=useRef(0);
  const [selectedPeerProject, setSelectedPeerProject] = useState<GraphitePeerProjectRow | null>(null);
  const [stageSize, setStageSize] = useState({width: 1600, height: 950});
  const [sceneTransition, setSceneTransition] = useState<SceneTransitionState>({
    active: false,
    key: 0,
    target: 'map',
    fromMode: DEFAULT_MODE,
    toMode: DEFAULT_MODE,
    direction: 'jump',
    travel: 'lateral',
    label: MODE_LABELS[DEFAULT_MODE],
    detail: 'Presentation scene ready',
  });
  const stageRef = useRef<HTMLElement | null>(null);
  const deckStageRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapRef | null>(null);
  const previousModeRef = useRef<WorkbenchMode>(DEFAULT_MODE);
  const sceneTransitionKeyRef = useRef(0);
  const contextLoadRef = useRef<Promise<void> | null>(null);
  const appStartedAtRef = useRef(typeof performance !== 'undefined' ? performance.now() : 0);
  const firstCommandLoggedRef = useRef(false);
  const uiInteractionUntilRef = useRef(0);
  const recognitionRef = useRef<any | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const autoListenRef = useRef(false);
  const voiceSessionRef = useRef(0);
  const voiceRestartTimerRef = useRef<number | null>(null);
  const browserSpeechWatchdogRef = useRef<number | null>(null);
  const browserSpeechErrorCountRef = useRef(0);
  const lastVoiceTranscriptAtRef = useRef(0);
  const runVoiceTranscriptRef = useRef<(raw: string) => void>(() => undefined);

  const dismissStoryHero = useCallback(() => {
    setStoryHeroState((current) => current === 'playing' || current === 'error' ? 'dismissed' : current);
  }, []);

  const completeStoryHero = useCallback(() => {
    setStoryHeroState((current) => current === 'playing' || current === 'error' ? 'complete' : current);
  }, []);

  const loadContextData = useCallback(() => {
    if (contextLoadRef.current) return contextLoadRef.current;

    contextLoadRef.current = (async () => {
      const startedAt = performance.now();
      setContextLoadState('loading');
      const [labelResult, treeResult, roadResult] = await Promise.allSettled([
        fetch('/generated/labels.geojson').then((response) => response.json()),
        fetch('/generated/trees.geojson').then((response) => response.json()),
        fetch('/generated/roads.geojson').then((response) => response.json()),
      ]);

      if (labelResult.status === 'fulfilled') {
        const features = (labelResult.value.features ?? []) as GeoJsonFeature[];
        setLabels(features.filter((feature) => Number(feature.properties?.priority ?? 0) >= 8));
        setVillages(features.filter((feature) => {
          const featureClass = String(feature.properties?.class ?? '');
          const kind = String(feature.properties?.kind ?? '');
          return featureClass === 'village' || kind === 'place';
        }));
      }

      if (treeResult.status === 'fulfilled') {
        setVegetation(((treeResult.value.features ?? []) as GeoJsonFeature[])
          .filter((feature) => feature.geometry?.type === 'Point'));
      }

      if (roadResult.status === 'fulfilled') {
        setRoadFeatures((roadResult.value.features ?? []) as GeoJsonFeature[]);
      }

      const fulfilledCount = [labelResult, treeResult, roadResult].filter((result) => result.status === 'fulfilled').length;
      setContextReady(fulfilledCount > 0);
      setContextLoadState(fulfilledCount === 3 ? 'ready' : fulfilledCount > 0 ? 'degraded' : 'error');
      console.info(`[Tanga telemetry] local context ${fulfilledCount === 3 ? 'ready' : 'fallback'} in ${Math.round(performance.now() - startedAt)}ms`);
    })().catch(() => {
      setLabels([]);
      setVillages([]);
      setVegetation([]);
      setRoadFeatures([]);
      setContextReady(false);
      setContextLoadState('degraded');
      contextLoadRef.current = null;
    });

    return contextLoadRef.current;
  }, []);

  const heightAt = useCallback((lon: number, lat: number) => deckHeightAt(lon, lat), []);
  const roadPaths = useMemo(() => roadFeatures.flatMap((feature) => featureToRoadPaths(feature, heightAt)), [heightAt, roadFeatures]);
  const activeRoutePath = useMemo(
    () => routeInfo?.target === routeTarget ? routeInfo.path : routePath(routeTarget, heightAt),
    [heightAt, routeInfo, routeTarget]
  );
  const routeProfile = useMemo(
    () => routeElevationProfile(activeRoutePath, routeInfo, routeTarget),
    [activeRoutePath, routeInfo, routeTarget]
  );
  const tangaRankingInserted = activeMode === 'ranking' ? activeShotIndex > 0 : resourceHasBeenShown;
  const graphiteRows = useMemo(() => graphitePeerRows(tangaRankingInserted), [tangaRankingInserted]);
  const selectedTangaPredecessor = selectedPeerProject?.isTanga
    ? graphiteRows.find((project) => project.displayRank === selectedPeerProject.displayRank - 1) ?? null
    : null;
  const maxContainedGraphite = useMemo(
    () => graphiteRows.reduce((max, p) => Math.max(max, p.containedGraphiteMt || 0), 0) || 1,
    [graphiteRows],
  );
  const selectedPeerKey = selectedPeerProject ? peerProjectKey(selectedPeerProject) : '';
  // Hovering a ranking row lights up that project on the globe, and vice versa,
  // so the table and the map read as one picture rather than two panels that
  // happen to share a slide.
  const [hoveredPeerKey, setHoveredPeerKey] = useState('');
  const activePeerKey = hoveredPeerKey || selectedPeerKey;
  const comparisonRows = useMemo(() => (
    graphitePeerRows(true)
      .filter((project) => PEER_COMPARISON_PROJECTS.has(project.project))
      .sort((left, right) => left.displayRank - right.displayRank)
  ), []);

  useEffect(() => {
    if (activeMode !== 'ranking') {
      setStoryHeroState((current) => current === 'playing' || current === 'error' ? 'dismissed' : current);
      setSelectedPeerProject(null);
      return;
    }

    setSelectedPeerProject((current) => {
      if (!current) return null;
      return graphiteRows.find((project) => peerProjectKey(project) === peerProjectKey(current)) ?? null;
    });
  }, [activeMode, graphiteRows]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;

    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize((current) => {
          const nextWidth = Math.round(rect.width);
          const nextHeight = Math.round(rect.height);
          return current.width === nextWidth && current.height === nextHeight
            ? current
            : {width: nextWidth, height: nextHeight};
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const loadRoadRoute = useCallback(async (target: RouteTarget) => {
    const startedAt = performance.now();
    setRouteLoading(true);
    setRouteLoadState('loading');
    setStatusText(`Finding road route to ${ROUTE_TARGETS[target].label}`);
    setPipeline('Route request -> road geometry -> elevated route');

    try {
      const response = await fetch(`/api/road-route?target=${target}`, {cache: 'no-store'});
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error ?? 'Route request failed');

      const coordinates = Array.isArray(payload?.geometry?.coordinates) ? payload.geometry.coordinates : [];
      const path = coordinates
        .map((coord: any) => {
          const lon = Number(coord?.[0]);
          const lat = Number(coord?.[1]);
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
          return [lon, lat, heightAt(lon, lat) + 62] as [number, number, number];
        })
        .filter(Boolean) as Array<[number, number, number]>;

      if (path.length < 2) throw new Error('Route geometry was empty');

      const nextRoute: RouteInfo = {
        target,
        targetLabel: String(payload.targetLabel ?? ROUTE_TARGETS[target].label),
        path,
        distanceMeters: Number(payload.distanceMeters ?? pathDistanceMeters(path)),
        durationSeconds: Number(payload.durationSeconds ?? pathDistanceMeters(path) / 10.5),
        source: payload.source === 'fallback' ? 'fallback' : 'osrm',
      };
      setRouteInfo(nextRoute);
      setRouteLoadState(nextRoute.source === 'fallback' ? 'degraded' : 'ready');
      setPipeline(nextRoute.source === 'fallback' ? 'Route fallback -> local estimated path' : 'OSRM route -> elevated project path');
      setStatusText(`${nextRoute.source === 'fallback' ? 'Fallback route shown' : nextRoute.targetLabel}: ${formatDistance(nextRoute.distanceMeters)} / ${formatDuration(nextRoute.durationSeconds)}`);
      console.info(`[Tanga telemetry] ${nextRoute.source} route to ${target} ready in ${Math.round(performance.now() - startedAt)}ms`);
    } catch (error) {
      const fallbackPath = routePath(target, heightAt);
      const distanceMeters = pathDistanceMeters(fallbackPath);
      const fallbackRoute: RouteInfo = {
        target,
        targetLabel: ROUTE_TARGETS[target].label,
        path: fallbackPath,
        distanceMeters,
        durationSeconds: distanceMeters / 10.5,
        source: 'fallback',
      };
      setRouteInfo(fallbackRoute);
      setRouteLoadState('degraded');
      setPipeline('Route service fallback -> local estimated path');
      setStatusText(`Fallback route shown: ${formatDistance(distanceMeters)} / ${formatDuration(fallbackRoute.durationSeconds)}`);
      console.info(`[Tanga telemetry] fallback route to ${target} ready in ${Math.round(performance.now() - startedAt)}ms`, error);
    } finally {
      setRouteLoading(false);
    }
  }, [heightAt]);

  const flyTo = useCallback((mode: WorkbenchMode, bearingOverride?: number) => {
    const target = VIEW_STATES[mode];
    flightUntilRef.current = performance.now() + 2400 + 120;
    setViewState({
      ...target,
      ...(mode==='ranking'&&window.innerWidth<760?{zoom:.72}:{}),
      bearing: bearingOverride ?? target.bearing,
      transitionDuration: mapFlightDuration(2400),
      transitionInterpolator: CINEMATIC_FLY(),
      transitionEasing: cinematicEase,
    });
  }, []);

  // Latest mode for activateMode without widening its dependencies.
  const activeModeRef = useRef(activeMode);
  activeModeRef.current = activeMode;

  const activateMode = useCallback(async (
    mode: WorkbenchMode,
    overrides: {routeTarget?: RouteTarget; resourceFocus?: ResourceFocus; bearing?: number} = {}
  ) => {
    const nextResourceFocus = overrides.resourceFocus ?? resourceFocus;
    // The Three scene only reloads when its mode or resource focus changes. Re-activating the chapter
    // already on screen must not reset the load report, or nothing ever reports ready again and the
    // static fallback still covers the live scene.
    const sceneReloads = mode !== activeModeRef.current || nextResourceFocus !== resourceFocus;

    if (mode !== 'ranking') {
      setStoryHeroState((current) => current === 'playing' || current === 'error' ? 'dismissed' : current);
    }
    if (overrides.routeTarget) setRouteTarget(overrides.routeTarget);
    if (overrides.resourceFocus) setResourceFocus(overrides.resourceFocus);
    setActiveShotIndex(0);
    setThreeCameraCommand(null);
    if (mode === 'topography' && sceneReloads) {
      setThreeLoadReport({...DEFAULT_THREE_LOAD_REPORT, scene: 'loading', terrain: 'loading', message: 'Loading measured terrain'});
      setStatusText('Three.js loading measured terrain');
    }
    if (mode === 'subsurface') setThreeCameraCommand({id:++threeCameraSequenceRef.current,action:'geologyPlan'});
    else if (mode === 'mine_planning') setThreeCameraCommand({id:++threeCameraSequenceRef.current,action:'siteOblique'});
    setActiveMode(mode);
    setStatusText(`Mode: ${MODE_LABELS[mode]}`);
    flyTo(mode, overrides.bearing);

    if (mode === 'resource') {
      setResourceHasBeenShown(true);
      if (sceneReloads) setThreeLoadReport({...DEFAULT_THREE_LOAD_REPORT, scene: 'loading', terrain: 'loading', message: `Loading ${resourceFocusLabel(nextResourceFocus).toLowerCase()} resource blocks`});
      setStatusText(`Three.js loading ${resourceFocusLabel(nextResourceFocus).toLowerCase()} resource blocks`);
    }
    if ((mode === 'drillholes' || mode === 'subsurface') && sceneReloads) {
      setThreeLoadReport({...DEFAULT_THREE_LOAD_REPORT, scene: 'loading', terrain: 'loading', message: 'Loading drillhole volume'});
      setStatusText('Three.js loading drillhole volume');
    }
    if (mode === 'metallurgy') {
      setResourceHasBeenShown(true);
      if (sceneReloads) setThreeLoadReport({...DEFAULT_THREE_LOAD_REPORT, scene: 'loading', terrain: 'loading', message: 'Loading metallurgy reveal'});
      setStatusText('Animating metallurgy from drillholes to concentrate results');
    }
    if (mode === 'comparison') {
      setResourceHasBeenShown(true);
      setStatusText('Peer comparison ready');
    }
  }, [flyTo, resourceFocus]);

  useEffect(() => {
    if (activeMode !== 'accessibility') return;
    void loadRoadRoute(routeTarget);
  }, [activeMode, loadRoadRoute, routeTarget]);

  const isThreeMode = useCallback((mode: WorkbenchMode | null = activeMode) => (
    mode === 'drillholes' || mode === 'subsurface' || mode === 'resource' || mode === 'mine_planning' || mode === 'metallurgy'
  ), [activeMode]);

  const issueThreeCameraCommand = useCallback((action: ThreeCameraCommand['action'], degrees?: 90 | 180 | 360, pitIndex?: number, detail?: Pick<ThreeCameraCommand, 'stage' | 'roofOpen'>) => {
    setThreeSceneRequested(true);
    setPitBlockFocusIndex(action==='revealPitBlocks'?(pitIndex??null):null);
    setThreeCameraCommand({id:++threeCameraSequenceRef.current,action,degrees,pitIndex,...detail});
  }, []);

  const rotateNinety = useCallback(() => {
    if (isThreeMode()) {
      issueThreeCameraCommand('rotateDegrees', 90);
      setStatusText('Rotated geology scene 90 degrees');
      return;
    }

    const nextBearing = (viewState.bearing + 90) % 360;
    flightUntilRef.current = performance.now() + 1500 + 120;
    setViewState({
      ...viewState,
      bearing: nextBearing,
      transitionDuration: mapFlightDuration(1500),
      transitionInterpolator: CINEMATIC_FLY(),
      transitionEasing: cinematicEase,
    });
    setStatusText(`Rotated view to ${Math.round(nextBearing)} degrees`);
  }, [isThreeMode, issueThreeCameraCommand, viewState]);

  const applyCameraAction = useCallback((action?: CameraAction | null, degrees?: 90 | 180 | 360) => {
    if (!action) return;

    if (action === 'resetGlobe') {
      setActiveShotIndex(0);
      setActiveMode('tanzania');
      flyTo('tanzania');
      setStatusText('Globe view restored');
      return;
    }

    if (isThreeMode() && (
      action === 'zoomIn' ||
      action === 'zoomOut' ||
      action === 'tiltUp' ||
      action === 'projectAngle' ||
      action === 'bottomView' ||
      action === 'rotateDegrees' ||
      action === 'orbit360'
    )) {
      issueThreeCameraCommand(action, degrees);
      const threeLabels: Partial<Record<CameraAction, string>> = {
        zoomIn: 'Zoomed into geology scene',
        zoomOut: 'Pulled back from geology scene',
        tiltUp: 'Showing geology scene from above',
        projectAngle: 'Rotating geology scene to vertical angle',
        bottomView: 'Showing geology scene from below',
        rotateDegrees: `Rotating geology scene ${degrees ?? 90} degrees`,
        orbit360: 'Running 360 degree geology spin',
      };
      setStatusText(threeLabels[action] ?? 'Updated geology camera');
      return;
    }

    flightUntilRef.current = performance.now() + 1500 + 120;
    setViewState((current) => {
      const next: DeckViewState = {
        ...current,
        transitionDuration: mapFlightDuration(1500),
        transitionInterpolator: CINEMATIC_FLY(),
        transitionEasing: cinematicEase,
      };

      if (action === 'zoomIn') next.zoom = clamp(current.zoom + 1.15, 2.2, 15.2);
      if (action === 'zoomOut') next.zoom = clamp(current.zoom - 1.15, 2.2, 15.2);
      if (action === 'tiltUp') next.pitch = clamp(current.pitch - 16, 0, 78);
      if (action === 'tiltDown' || action === 'projectAngle') next.pitch = clamp(current.pitch + 16, 0, 78);
      if (action === 'rotateLeft') next.bearing = (current.bearing - 45 + 360) % 360;
      if (action === 'rotateRight') next.bearing = (current.bearing + 45) % 360;
      if (action === 'bottomView') {
        next.pitch = 78;
        next.zoom = clamp(current.zoom + 0.35, 2.2, 15.2);
      }
      if (action === 'rotateDegrees') next.bearing = current.bearing + (degrees ?? 90);
      if (action === 'orbit360') next.bearing = current.bearing + 359;
      if (action === 'orbitVertical360') {
        next.pitch = current.pitch > 52 ? 10 : 78;
        next.bearing = current.bearing + 359;
      }

      return next;
    });

    const actionLabels: Record<CameraAction, string> = {
      zoomIn: 'Zoomed in',
      zoomOut: 'Pulled back',
      tiltUp: 'Raised camera angle',
      tiltDown: 'Lowered camera angle',
      rotateLeft: 'Rotated camera left',
      rotateRight: 'Rotated camera right',
      resetGlobe: 'Globe view restored',
      projectAngle: 'Changed to project angle',
      bottomView: 'Showing view from below',
      rotateDegrees: `Rotated ${degrees ?? 90} degrees`,
      orbit360: 'Running 360 degree spin',
      orbitVertical360: 'Running vertical 360 degree spin',
    };
    setStatusText(actionLabels[action]);
  }, [flyTo, isThreeMode, issueThreeCameraCommand]);

  const executeIntent = useCallback((intent: CommandIntent | null) => {
    if (!intent) {
      setStatusText('Command not mapped yet');
      return;
    }
    if (intent.navigation) {
      const currentIndex = Math.max(0, STORY_STEPS.findIndex((step) => step.mode === activeMode));
      const targetIndex = intent.navigation === 'slide' && intent.slideNumber
        ? clamp(intent.slideNumber - 1, 0, STORY_STEPS.length - 1)
        : intent.navigation === 'next'
          ? clamp(currentIndex + 1, 0, STORY_STEPS.length - 1)
          : clamp(currentIndex - 1, 0, STORY_STEPS.length - 1);
      const targetStep = STORY_STEPS[targetIndex];
      const defaults = storyStepDefaults(targetStep.mode);
      setPipeline(`${intent.navigation === 'slide' ? `Slide ${targetIndex + 1}` : intent.navigation} -> ${MODE_LABELS[targetStep.mode]}`);
      setStatusText(`${targetStep.act}: ${targetStep.label}`);
      void activateMode(targetStep.mode, {
        routeTarget: intent.routeTarget ?? defaults.routeTarget,
        resourceFocus: intent.resourceFocus ?? defaults.resourceFocus,
      });
      return;
    }
    const targetIsThree = isThreeMode(intent.mode ?? activeMode);
    setPipeline(`${intent.source ?? 'rules'} intent -> ${targetIsThree ? '3D geology' : 'map/globe'} scene`);
    const degrees = intent.degrees;
    const cameraAction = intent.cameraAction === 'tiltDown' && targetIsThree ? 'bottomView' : intent.cameraAction;
    if (intent.rotate90 && !intent.cameraAction) {
      rotateNinety();
      return;
    }
    if (intent.mode) {
      void activateMode(intent.mode, {
        routeTarget: intent.routeTarget,
        resourceFocus: intent.resourceFocus,
      });
    }
    if (
      (cameraAction === 'bottomView' || cameraAction === 'tiltUp') &&
      !targetIsThree &&
      !intent.mode
    ) {
      setStatusText('Camera top/below commands work in Three.js views. Show resource or drillholes first.');
      return;
    }
    if (targetIsThree && (
      cameraAction === 'rotateDegrees' ||
      cameraAction === 'orbit360' ||
      cameraAction === 'orbitVertical360' ||
      cameraAction === 'tiltUp' ||
      cameraAction === 'projectAngle' ||
      cameraAction === 'bottomView' ||
      cameraAction === 'zoomIn' ||
      cameraAction === 'zoomOut'
    )) {
      issueThreeCameraCommand(cameraAction, degrees);
      return;
    }
    if (cameraAction) {
      applyCameraAction(cameraAction, degrees);
    }
    if (!intent.mode && !cameraAction) {
      setStatusText('Command not mapped yet');
    }
  }, [activateMode, activeMode, applyCameraAction, isThreeMode, issueThreeCameraCommand, rotateNinety]);

  const recordCommand = useCallback((command: string, intent?: CommandIntent | null) => {
    const trimmed = command.trim();
    if (!trimmed) return;
    const chip = commandHistoryChip(trimmed, intent);
    setRecentCommands((current) => [
      chip,
      ...current.filter((prompt) => prompt.command.toLowerCase() !== chip.command.toLowerCase()),
    ].slice(0, 5));
  }, []);

  const runCommand = useCallback(async (raw: string) => {
    const startedAt = performance.now();
    const rawCommand = raw.trim();
    const repair = repairVoiceCommand(rawCommand);
    const command = repair.command || rawCommand;
    if (!command) return;
    dismissStoryHero();
    const commandTextLower = command.toLowerCase();
    const displayCommand = repair.changed ? `${rawCommand} -> ${command}` : command;
    const deterministicIntent = ruleIntent(command);
    const localLlmCommandsEnabled = process.env.NEXT_PUBLIC_TANGA_LOCAL_LLM_COMMANDS === 'true';
    setVoiceState('executing');
    setCommandText(command);
    setPipeline('Transcript -> command rules -> scene action');
    setStatusText(repair.changed ? `Interpreting: ${displayCommand}` : `Heard: ${command}`);
    if (commandWantsTangaRanking(commandTextLower)) {
      setResourceHasBeenShown(true);
    }

    if (!localLlmCommandsEnabled || (deterministicIntent.confidence ?? 0) >= 0.65) {
      setLlmStatus('fallback');
      setPipeline('Command rules -> scene action');
      setStatusText(`Running: ${intentRunLabel(deterministicIntent)}`);
      recordCommand(command, deterministicIntent);
      executeIntent(deterministicIntent);
      const elapsed = Math.round(performance.now() - startedAt);
      setCommandTimingText(`Last command ${elapsed} ms`);
      if (!firstCommandLoggedRef.current) {
        firstCommandLoggedRef.current = true;
        console.info(`[Tanga telemetry] first command response in ${elapsed}ms`, {command, intent: deterministicIntent});
      } else {
        console.info(`[Tanga telemetry] command response in ${elapsed}ms`, {command, intent: deterministicIntent});
      }
      setVoiceState(autoListenRef.current ? 'listening' : 'idle');
      return;
    }

    try {
      const response = await fetch('/api/command-intent', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({command}),
      });
      if (response.ok) {
        const payload = await response.json();
        setLlmStatus(payload.llmAvailable ? 'online' : 'fallback');
        setPipeline(`${payload.llmAvailable ? 'Local LLM' : 'Context rules'} -> scene action`);
        const intent = payload.intent as CommandIntent;
        setStatusText(`Running: ${intentRunLabel(intent)}`);
        recordCommand(command, intent);
        executeIntent(intent);
        const elapsed = Math.round(performance.now() - startedAt);
        setCommandTimingText(`Last command ${elapsed} ms`);
        if (!firstCommandLoggedRef.current) {
          firstCommandLoggedRef.current = true;
          console.info(`[Tanga telemetry] first command response in ${elapsed}ms`, {command, intent});
        } else {
          console.info(`[Tanga telemetry] command response in ${elapsed}ms`, {command, intent});
        }
        setVoiceState(autoListenRef.current ? 'listening' : 'idle');
        return;
      }
    } catch {
      // Fall through to deterministic command parsing when the optional local LLM is offline.
    }

    setLlmStatus('fallback');
    const fallbackIntent = deterministicIntent;
    setStatusText(`Running: ${intentRunLabel(fallbackIntent)}`);
    recordCommand(command, fallbackIntent);
    executeIntent(fallbackIntent);
    const elapsed = Math.round(performance.now() - startedAt);
    setCommandTimingText(`Last command ${elapsed} ms`);
    if (!firstCommandLoggedRef.current) {
      firstCommandLoggedRef.current = true;
      console.info(`[Tanga telemetry] first command response in ${elapsed}ms`, {command, intent: fallbackIntent});
    } else {
      console.info(`[Tanga telemetry] command response in ${elapsed}ms`, {command, intent: fallbackIntent});
    }
    setVoiceState(autoListenRef.current ? 'listening' : 'idle');
  }, [dismissStoryHero, executeIntent, recordCommand]);

  const updateVoiceDebug = useCallback((message: string) => {
    setVoiceDebug(message);
    console.info(`[Tanga voice] ${message}`);
  }, []);

  const handleVoiceTranscript = useCallback((raw: string) => {
    const transcript = raw.trim();
    if (!transcript) return;
    updateVoiceDebug(`final transcript: ${transcript}`);

    const wakeCommand = stripWakePhrase(transcript);
    const heardCommand = wakeCommand.matched ? wakeCommand.command : transcript;
    if (!heardCommand) {
      setVoiceState('listening');
      setCommandText(transcript);
      setPipeline('Voice command -> waiting for command');
      setStatusText('Say a command like show resource');
      return;
    }

    setVoiceState('executing');
    setStatusText(`Heard: ${heardCommand}`);
    setPipeline('Voice command -> context repair -> scene action');
    void runCommand(heardCommand);
  }, [runCommand, updateVoiceDebug]);

  useEffect(() => {
    runVoiceTranscriptRef.current = handleVoiceTranscript;
  }, [handleVoiceTranscript]);

  const handleSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.currentTarget.querySelector<HTMLInputElement>('input')?.blur();
    const wakeCommand = stripWakePhrase(commandText);
    void runCommand(wakeCommand.matched && wakeCommand.command ? wakeCommand.command : commandText);
  }, [commandText, runCommand]);

  const runPrompt = useCallback((command: string) => {
    dismissStoryHero();
    setCommandText(command);
    void runCommand(command);
  }, [dismissStoryHero, runCommand]);

  const prepareVoiceSession = useCallback(() => {
    voiceSessionRef.current += 1;

    if (voiceRestartTimerRef.current) {
      window.clearTimeout(voiceRestartTimerRef.current);
      voiceRestartTimerRef.current = null;
    }
    if (browserSpeechWatchdogRef.current) {
      window.clearTimeout(browserSpeechWatchdogRef.current);
      browserSpeechWatchdogRef.current = null;
    }

    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onend = null;
      recognition.onerror = null;
      recognition.onresult = null;
      try {
        recognition.stop?.();
      } catch {
        // Browser speech can throw if stop is called while it is already inactive.
      }
    }


    browserSpeechErrorCountRef.current = 0;
    lastVoiceTranscriptAtRef.current = 0;

    return voiceSessionRef.current;
  }, []);

  const releaseMicStream = useCallback(() => {
    const stream = micStreamRef.current;
    micStreamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
  }, []);

  const stopVoiceSession = useCallback((nextStatus?: string) => {
    autoListenRef.current = false;
    prepareVoiceSession();
    releaseMicStream();
    setIsListening(false);
    setWakeEnabled(false);
    setVoiceEngine('none');
    setVoiceState('idle');
    if (nextStatus) {
      setPipeline('Voice paused -> typed command available');
      setStatusText(nextStatus);
    }
  }, [prepareVoiceSession, releaseMicStream]);

  const requestMicrophoneAccess = useCallback(async () => {
    if (micStreamRef.current?.active) {
      updateVoiceDebug('microphone stream already active');
      return true;
    }
    if (!window.isSecureContext) {
      setVoiceState('blocked');
      setPipeline('Voice control blocked -> secure context required');
      setStatusText('Microphone needs localhost or HTTPS');
      return false;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceState('blocked');
      setPipeline('Voice control blocked -> microphone API unavailable');
      setStatusText('Browser microphone API is not available');
      return false;
    }

    setVoiceState('permission-needed');
    setPipeline('Microphone permission -> voice transcription -> scene action');
    setStatusText('Allow microphone access to start voice control');
    updateVoiceDebug('requesting microphone permission');

    try {
      micStreamRef.current = await new Promise<MediaStream>((resolve, reject) => {
        let settled = false;
        const timeout = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('Microphone permission prompt did not complete. Click Allow, then try Enable mic again.'));
        }, 20000);

        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }).then((stream) => {
          if (settled) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          settled = true;
          window.clearTimeout(timeout);
          updateVoiceDebug(`microphone permission granted: ${stream.getAudioTracks().length} audio track(s)`);
          resolve(stream);
        }).catch((error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          reject(error);
        });
      });
      return true;
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      setVoiceState('blocked');
      setWakeEnabled(false);
      autoListenRef.current = false;
      setPipeline('Voice control blocked -> microphone permission needed');
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setStatusText('No microphone was found');
      } else if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setStatusText('Microphone permission blocked. Allow mic access, then click Enable mic.');
      } else {
        setStatusText(error instanceof Error ? error.message : 'Microphone could not start');
      }
      updateVoiceDebug(`microphone request failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    }
  }, [updateVoiceDebug]);


  const startBrowserWakeListener = useCallback(async () => {
    const sessionId = prepareVoiceSession();
    autoListenRef.current = true;
    setWakeEnabled(true);
    setVoiceState('permission-needed');
    setPipeline('Voice command -> browser speech -> scene action');
    setStatusText('Click to enable microphone');

    const hasMicrophone = await requestMicrophoneAccess();
    if (voiceSessionRef.current !== sessionId || !autoListenRef.current || !hasMicrophone) return;

    const SpeechRecognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setPipeline('Browser speech unavailable');
      setStatusText('Browser speech recognition is unavailable in this browser. Use Chrome and allow microphone access.');
      setVoiceState('blocked');
      autoListenRef.current = false;
      setWakeEnabled(false);
      releaseMicStream();
      return;
    }

    const startRecognition = () => {
      if (voiceSessionRef.current !== sessionId) return;
      if (!autoListenRef.current) return;

      const recognition = new SpeechRecognition();
      setVoiceEngine('browser');
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.maxAlternatives = 3;
      setIsListening(true);
      setVoiceState('listening');
      setStatusText('Listening for commands');
      updateVoiceDebug('browser speech recognition starting');
      recognition.onaudiostart = () => {
        setIsListening(true);
        setVoiceState('listening');
        setStatusText('Listening for commands');
        updateVoiceDebug('browser audio capture started');
      };
      recognition.onstart = () => {
        setIsListening(true);
        setVoiceState('listening');
        setPipeline('Voice command -> browser speech -> scene action');
        setStatusText('Listening for commands');
        updateVoiceDebug('browser speech recognizer started');
      };
      recognition.onspeechstart = () => {
        setIsListening(true);
        setStatusText('Speech detected');
        updateVoiceDebug('speech detected: waiting for transcript');
      };
      recognition.onspeechend = () => {
        if (autoListenRef.current) setStatusText('Listening for commands');
      };
      recognition.onnomatch = () => {
        if (autoListenRef.current) {
          setVoiceState('listening');
          setStatusText('Listening for commands');
        }
      };
      recognition.onresult = (event: any) => {
        const finalTranscripts: string[] = [];
        const interimTranscripts: string[] = [];
        for (let index = event.resultIndex ?? 0; index < event.results.length; index += 1) {
          const result = event.results?.[index];
          const transcript = String(result?.[0]?.transcript ?? '').trim();
          if (!transcript) continue;
          if (result?.isFinal) finalTranscripts.push(transcript);
          else interimTranscripts.push(transcript);
        }
        const finalTranscript = finalTranscripts.join(' ').trim();
        const interimTranscript = interimTranscripts.join(' ').trim();
        if (interimTranscript) {
          setCommandText(interimTranscript);
          setStatusText(`Hearing: ${interimTranscript}`);
          updateVoiceDebug(`interim transcript: ${interimTranscript}`);
        }
        if (finalTranscript) {
          browserSpeechErrorCountRef.current = 0;
          lastVoiceTranscriptAtRef.current = Date.now();
          setCommandText(finalTranscript);
          setStatusText(`Heard: ${finalTranscript}`);
          updateVoiceDebug(`browser final transcript: ${finalTranscript}`);
          runVoiceTranscriptRef.current(finalTranscript);
        }
      };
      recognition.onerror = (event: any) => {
        const error = String(event?.error ?? '');
        updateVoiceDebug(`browser speech error: ${error || 'unknown'}`);
        setIsListening(false);
        if (error === 'not-allowed' || error === 'service-not-allowed') {
          autoListenRef.current = false;
          setWakeEnabled(false);
          setVoiceState('blocked');
          setPipeline('Voice control blocked -> microphone permission needed');
          setStatusText('Microphone permission blocked. Allow mic access, then click Enable mic.');
          releaseMicStream();
          return;
        }
        if (error === 'audio-capture') {
          autoListenRef.current = false;
          setWakeEnabled(false);
          setVoiceState('blocked');
          setPipeline('Voice control blocked -> microphone unavailable');
          setStatusText('No microphone audio was captured');
          releaseMicStream();
          return;
        }
        if (autoListenRef.current) {
          if (error && error !== 'no-speech' && error !== 'aborted') {
            browserSpeechErrorCountRef.current += 1;
          }
          if (browserSpeechErrorCountRef.current >= 2 || error === 'network') {
            setPipeline('Browser speech recognition retrying');
            setStatusText('Browser speech had trouble; still listening without local Whisper');
            browserSpeechErrorCountRef.current = 0;
          }
          setVoiceState('listening');
          setStatusText('Listening for commands');
        }
      };
      recognition.onend = () => {
        setIsListening(false);
        if (autoListenRef.current && voiceSessionRef.current === sessionId) {
          setVoiceState('listening');
          setStatusText('Listening for commands');
          voiceRestartTimerRef.current = window.setTimeout(startRecognition, 350);
        }
      };
      recognitionRef.current = recognition;
      try {
        recognition.start();
        if (browserSpeechWatchdogRef.current) window.clearTimeout(browserSpeechWatchdogRef.current);
        browserSpeechWatchdogRef.current = window.setTimeout(() => {
          if (voiceSessionRef.current !== sessionId || !autoListenRef.current) return;
          if (lastVoiceTranscriptAtRef.current > 0) return;
          setPipeline('Browser speech listening');
          setStatusText('Listening for commands. Speak a command near the microphone.');
          updateVoiceDebug('browser speech still listening; no transcript yet');
        }, 12000);
      } catch (error) {
        setPipeline('Browser speech could not start');
        setStatusText(error instanceof Error ? `Browser speech failed: ${error.message}` : 'Browser speech failed. Use Chrome and allow microphone access.');
        setVoiceState('blocked');
        autoListenRef.current = false;
        setWakeEnabled(false);
        releaseMicStream();
      }
    };

    startRecognition();
  }, [prepareVoiceSession, releaseMicStream, requestMicrophoneAccess, updateVoiceDebug]);

  const startAlwaysListening = useCallback(() => {
    void startBrowserWakeListener();
  }, [startBrowserWakeListener]);

  const toggleVoice = useCallback(async () => {
    if (wakeEnabled) {
      stopVoiceSession('Voice control paused');
      return;
    }

    startAlwaysListening();
  }, [startAlwaysListening, stopVoiceSession, wakeEnabled]);

  useEffect(() => {
    let cancelled = false;
    setVoiceState('permission-needed');
    setStatusText('Click to enable microphone');

    const startIfPermissionAlreadyGranted = async () => {
      try {
        const permission = await navigator.permissions?.query?.({name: 'microphone' as PermissionName});
        if (!permission || cancelled) return;
        if (permission.state === 'granted' && !autoListenRef.current) {
          startAlwaysListening();
        } else if (permission.state === 'denied') {
          setVoiceState('blocked');
          setStatusText('Microphone permission blocked. Allow mic access, then click Enable mic.');
        }
        permission.onchange = () => {
          if (cancelled) return;
          if (permission.state === 'granted' && !autoListenRef.current) startAlwaysListening();
          if (permission.state === 'denied') {
            stopVoiceSession('Microphone permission blocked. Allow mic access, then click Enable mic.');
            setVoiceState('blocked');
          }
        };
      } catch {
        // Some browsers do not expose microphone permission state until the user clicks.
      }
    };

    void startIfPermissionAlreadyGranted();

    return () => {
      cancelled = true;
      autoListenRef.current = false;
      prepareVoiceSession();
      releaseMicStream();
    };
  }, [prepareVoiceSession, releaseMicStream, startAlwaysListening, stopVoiceSession]);

  useEffect(() => {
    return () => {
      autoListenRef.current = false;
      prepareVoiceSession();
      releaseMicStream();
    };
  }, [prepareVoiceSession, releaseMicStream]);

  const threeVisible = activeMode === 'topography' || activeMode === 'drillholes' || activeMode === 'subsurface' || activeMode === 'resource' || activeMode === 'mine_planning' || activeMode === 'metallurgy';
  // The MapLibre stage remains mounted for shared geospatial overlays, but it
  // is not the active viewer while a Three.js chapter owns the canvas.
  const mapStageState: SceneLoadState = threeVisible ? 'idle' : mapLoadState;
  const localContextMode = activeMode === 'project' || activeMode === 'topography' || activeMode === 'accessibility';
  // Native MapLibre terrain and external DEM hillshade tiles make this globe path
  // slower and have triggered terrain-depth shader errors, so relief is carried by
  // the DeckGL elevated project mesh over a lightweight globe basemap.
  const mapStyle = useMemo(() => {
    if (activeMode === 'ranking') return PEER_MAP_STYLE;
    if (activeMode === 'accessibility') return ACCESS_MAP_STYLE;
    // Wide regional / closing views get the clean uniform Sentinel-2 mosaic;
    // the zoomed-in project scenes keep Esri sub-metre imagery.
    if (activeMode === 'tanzania' || activeMode === 'comparison') return SENTINEL_MAP_STYLE;
    return BASE_MAP_STYLE;
  }, [activeMode]);
  const disableNativeTerrain = useCallback((event: any) => {
    const map = event?.target;
    if (!map?.setTerrain) return;

    try {
      if (!map.getTerrain || map.getTerrain()) map.setTerrain(null);
    } catch {
      // Cached MapLibre instances can retain native terrain between dev reloads.
    }
  }, []);
  const handleMapLoad = useCallback((event: any) => {
    disableNativeTerrain(event);
    setMapLoadState('ready');
    // Force one recompute of anything that projects through the map instance.
    // `mapRef` is a ref, so a memo that read it while it was still null would
    // otherwise keep serving that empty result until some unrelated dependency
    // happened to change — which is why the globe's peer labels only appeared
    // after the first camera nudge.
    setMapInstance(event?.target ?? null);
    console.info(`[Tanga telemetry] map ready in ${Math.round(performance.now() - appStartedAtRef.current)}ms`);
    const markFirstIdle=()=>setMapFirstIdleMs(Math.round(performance.now()-appStartedAtRef.current));
    if(typeof event?.target?.once==='function')event.target.once('idle',markFirstIdle);
    else requestAnimationFrame(()=>requestAnimationFrame(markFirstIdle));
  }, [disableNativeTerrain]);
  // The deck stage is mounted behind the intro gate and the cover, so the map
  // initialises into a container with no measurable size. MapLibre then falls
  // back to its 300x150 default backing store and, because nothing ever calls
  // resize(), keeps it — the basemap and every deck.gl layer were being drawn
  // at 300px and stretched across the full stage. That is what made the 2D
  // terrain look soft and washed out; it was upscaled roughly five times.
  //
  // Watching the container rather than the window also covers the fullscreen
  // toggle and the panel reflows, which resize the stage without a window event.
  useEffect(() => {
    const stage = deckStageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;

    let frame = 0;
    const resizeMap = () => {
      cancelAnimationFrame(frame);
      // Wait a frame so the observer reads the settled size, not a mid-layout one.
      frame = requestAnimationFrame(() => {
        const {width, height} = stage.getBoundingClientRect();
        if (width < 1 || height < 1) return;
        try {
          // deck.gl sizes the container that MapLibre lives inside, so it has
          // to be told first — resizing the map alone cannot escape a 300px
          // deck viewport. Both libraries listen for a window resize, which is
          // the one nudge that reaches deck's internal viewport and the map.
          window.dispatchEvent(new Event('resize'));
          mapRef.current?.resize();
        } catch {
          // A map torn down between the frame request and this callback.
        }
      });
    };

    const observer = new ResizeObserver(resizeMap);
    observer.observe(stage);
    resizeMap();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [mapLoadState]);

  // Adopt the MapLibre instance as soon as it can project, by watching the ref
  // rather than waiting on `onLoad`. That event is not dependable here — it
  // does not fire on a warm reload where the style is already cached, and the
  // basemap can take a very long time to come up on a cold one. Polling a ref
  // twice a second costs nothing and survives both cases; it stops as soon as
  // the instance is adopted.
  useEffect(() => {
    if (mapInstance) return;

    const adopt = () => {
      const candidate = (mapRef.current as any)?.getMap?.() ?? (mapRef.current as any);
      if (candidate && typeof candidate.project === 'function') {
        setMapInstance(candidate);
        return true;
      }
      return false;
    };

    if (adopt()) return;
    const timer = window.setInterval(() => {
      if (adopt()) window.clearInterval(timer);
    }, 400);

    return () => window.clearInterval(timer);
  }, [mapInstance]);

  // The MapLibre React `onLoad` callback can be skipped when a warm or reused
  // map already has its style in memory. The instance-adoption path above is
  // deliberately independent of that callback, so use the adopted map's own
  // lifecycle as a second readiness signal instead of leaving map chapters in
  // the indefinite “preparing” state.
  useEffect(() => {
    const map = mapInstance as any;
    if (!map?.once) return;

    let active = true;
    const markReady = () => {
      if (!active) return;
      disableNativeTerrain({target: map});
      setMapLoadState('ready');
    };
    const markFirstIdle = () => {
      if (!active) return;
      setMapLoadState(current => current === 'loading' ? 'ready' : current);
      setMapFirstIdleMs(current => current ?? Math.round(performance.now() - appStartedAtRef.current));
    };
    const styleIsReady = () => {
      try {
        // MapLibre can expose its Map object before the style has been
        // installed. Calling isStyleLoaded() in that window emits a warning
        // on every direct Three.js chapter entry. getStyle() is safe before
        // style initialization and lets the load event remain the readiness
        // signal until the actual style is available.
        if (typeof map.getStyle === 'function' && !map.getStyle()) return false;
        return typeof map.isStyleLoaded === 'function'
          ? map.isStyleLoaded()
          : typeof map.loaded === 'function' && map.loaded();
      } catch {
        return false;
      }
    };

    if (styleIsReady()) markReady();
    else map.once('load', markReady);
    map.once('idle', markFirstIdle);

    return () => {
      active = false;
      map.off?.('load', markReady);
      map.off?.('idle', markFirstIdle);
    };
  }, [mapInstance, disableNativeTerrain]);

  // Sampled once the topography scene is reached. Without it that slide has
  // no relief at all — which is its entire subject.
  useEffect(() => {
    if (activeMode !== 'topography' || reliefRaster || threeVisible) return;

    let cancelled = false;
    loadHiresDem().then((dem) => {
      if (cancelled || !dem) return;
      setReliefRaster(buildHillshadeRaster(dem));
    });

    return () => {
      cancelled = true;
    };
  }, [activeMode, reliefRaster, threeVisible]);

  // Follow the map camera while it moves, coalesced to one update per frame so
  // a fly-to does not push a state change per event.
  useEffect(() => {
    const map = mapInstance as any;
    if (!map?.on) return;

    let frame = 0;
    let pending = false;
    const onMove = () => {
      if (pending) return;
      pending = true;
      frame = requestAnimationFrame(() => {
        pending = false;
        setMapCameraTick((tick) => tick + 1);
      });
    };

    map.on('move', onMove);
    map.on('moveend', onMove);

    return () => {
      cancelAnimationFrame(frame);
      map.off?.('move', onMove);
      map.off?.('moveend', onMove);
    };
  }, [mapInstance]);

  const handleMapError = useCallback((event?: any) => {
    if (threeVisible) return;
    const message = String(event?.error?.message ?? event?.error ?? '');
    const fatal = !mapInstance || /webgl|context.{0,12}lost|failed to initialize/i.test(message);
    setMapLoadState(fatal ? 'error' : 'degraded');
    console.info(`[Tanga telemetry] map entered ${fatal ? 'fallback' : 'degraded'} state; evidence and chapter controls remain available`);
  }, [mapInstance, threeVisible]);

  useEffect(() => {
    if (!mapInstance) return;
    const map = mapInstance as any;
    const onContextLost = () => {
      if (threeVisible) return;
      setMapLoadState('error');
      console.info('[Tanga telemetry] map WebGL context lost; showing the chapter reference still');
    };
    const onContextRestored = () => {
      if (threeVisible) return;
      setMapLoadState('ready');
      console.info('[Tanga telemetry] map WebGL context restored; returning to the live map');
    };
    map.on('webglcontextlost', onContextLost);
    map.on('webglcontextrestored', onContextRestored);
    return () => {
      map.off?.('webglcontextlost', onContextLost);
      map.off?.('webglcontextrestored', onContextRestored);
    };
  }, [mapInstance, threeVisible]);
  const markUiInteraction = useCallback(() => {
    uiInteractionUntilRef.current = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 450;
  }, []);
  const selectPeerProject = useCallback((project: GraphitePeerProjectRow) => {
    setSelectedPeerProject(project);
    setStatusText(`#${project.displayRank} ${project.project} selected`);
    setPipeline('Peer marker -> globe fly-to -> investor detail popup');

    // Fly the globe to the project the viewer just picked. Selecting a row used
    // to change only the popup, which left the reader to find the matching dot
    // themselves — the table and the map stayed two separate things.
    if (!Number.isFinite(project.lon) || !Number.isFinite(project.lat)) return;
    const DURATION = 1600;
    flightUntilRef.current = performance.now() + DURATION + 120;
    setViewState((current) => ({
      ...current,
      longitude: project.lon,
      latitude: project.lat,
      // Close enough to place the project in its country, far enough that the
      // peer field around it stays in frame — this scene is a comparison, so
      // diving to project scale would lose the point of the slide.
      zoom: activeMode === 'ranking' ? (window.innerWidth<760?.72:1.55) : Math.max(current.zoom, 3.4),
      transitionDuration: mapFlightDuration(DURATION),
      transitionInterpolator: CINEMATIC_FLY(),
      transitionEasing: cinematicEase,
    }));
  }, [activeMode]);
  const handleDeckClick = useCallback((info: any) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now < uiInteractionUntilRef.current) return false;

    const layerId = String(info?.layer?.id ?? '');
    if (activeMode === 'ranking' && info?.object && layerId.includes('graphite-peer')) {
      selectPeerProject(info.object as GraphitePeerProjectRow);
      return true;
    }

    if (activeMode === 'ranking' && selectedPeerProject) {
      setSelectedPeerProject(null);
    }
    return false;
  }, [activeMode, selectPeerProject, selectedPeerProject]);
  const handleThreeLoadState = useCallback((report: ThreeLoadReport) => {
    setThreeLoadReport(report);
    if (report.scene === 'ready' || report.scene === 'degraded' || report.scene === 'error') {
      console.info(`[Tanga telemetry] Three.js ${report.scene} in ${report.elapsedMs ?? 0}ms`, report);
    }
  }, []);

  useEffect(() => {
    if (localContextMode) void loadContextData();
  }, [loadContextData, localContextMode]);

  useEffect(() => {
    if (threeVisible) setThreeSceneRequested(true);
  }, [threeVisible]);

  const llmLabel = llmStatus === 'online' ? 'Local LLM online' : llmStatus === 'fallback' ? 'Command rules active' : 'LLM checking';

  const voiceStatusCopy = useMemo(() => {
    if (voiceState === 'permission-needed') {
      return {
        kicker: 'Microphone',
        message: statusText || 'Click to enable microphone',
        detail: statusText === 'Allow microphone access to start voice control'
          ? 'Use the browser permission prompt'
          : 'Then speak any presentation command',
      };
    }
    if (voiceState === 'listening') {
      const engineDetail = voiceEngine === 'recorder'
        ? 'Fast command recognition active'
        : voiceEngine === 'browser'
          ? 'Browser speech active'
          : 'Say: show resource, zoom in, rotate 360';
      return {
        kicker: isListening ? 'Voice live' : 'Voice ready',
        message: statusText || 'Listening for commands',
        detail: engineDetail,
      };
    }
    if (voiceState === 'executing') {
      return {
        kicker: 'Command running',
        message: statusText,
        detail: pipeline,
      };
    }
    if (voiceState === 'blocked') {
      return {
        kicker: 'Microphone blocked',
        message: statusText || 'Click to enable microphone',
        detail: 'Typed commands still work',
      };
    }
    return {
      kicker: llmLabel,
      message: wakeEnabled ? 'Listening for commands' : 'Click to enable microphone',
      detail: wakeEnabled ? 'Say any command directly' : pipeline,
    };
  }, [isListening, llmLabel, pipeline, statusText, voiceEngine, voiceState, wakeEnabled]);

  const voiceButtonLabel = wakeEnabled ? 'Pause mic' : 'Enable mic';

  useEffect(() => {
    const previousMode = previousModeRef.current;
    if (previousMode === activeMode) return;

    const nextKey = sceneTransitionKeyRef.current + 1;
    sceneTransitionKeyRef.current = nextKey;
    const targetStep = storyStepForMode(activeMode);
    setSceneTransition({
      active: true,
      key: nextKey,
      target: threeVisible ? 'model' : 'map',
      fromMode: previousMode,
      toMode: activeMode,
      direction: storyTransitionDirection(previousMode, activeMode),
      travel: storyTravel(previousMode, activeMode),
      label: `${targetStep.act} / ${targetStep.label}`,
      detail: modeSummary(activeMode, routeTarget, resourceFocus, resourceHasBeenShown),
    });
    previousModeRef.current = activeMode;

    const timeout = window.setTimeout(() => {
      setSceneTransition((current) => current.key === nextKey ? {...current, active: false} : current);
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : crossesEngines(previousMode, activeMode) ? HEX_WIPE_MS : 650);

    return () => window.clearTimeout(timeout);
  }, [activeMode, resourceFocus, resourceHasBeenShown, routeTarget, threeVisible]);

  // Warm only the immediate next evidence scene while the presenter is in its
  // preceding chapter. This keeps the opening project view lightweight and
  // avoids competing with the intro for bandwidth or downloading skipped data.
  const nextPreloadStage: DeckPreloadStage | null = activeMode === 'work_completed'
    ? 'topography'
    : activeMode === 'topography'
      ? 'drillholes'
      : activeMode === 'drillholes'
        ? 'subsurface'
        : activeMode === 'subsurface'
          ? 'resource'
          : null;
  // Prioritize the current chapter's first useful 3D frame. Assay/lithology
  // payloads are sizable and can compete with measured-terrain startup when
  // a viewer opens Topography directly; they still warm during that chapter
  // as soon as its scene has settled.
  const nextPreloadSceneReady = activeMode !== 'topography' || threeLoadReport.scene === 'ready';
  useEffect(() => {
    if (!nextPreloadStage || !nextPreloadSceneReady) return;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    let cancelled = false;
    const controller = new AbortController();
    const start = () => { if (!cancelled) void preloadDeckAssets(nextPreloadStage,controller.signal); };
    const browserWindow = window as Window & typeof globalThis & {
      requestIdleCallback?: (callback: () => void, options?: {timeout?: number}) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (browserWindow.requestIdleCallback) {
      idleHandle = browserWindow.requestIdleCallback(start, {timeout: 1500});
    } else {
      timerHandle = window.setTimeout(start, 350);
    }
    return () => {
      cancelled = true;
      if (idleHandle !== null) browserWindow.cancelIdleCallback?.(idleHandle);
      if (timerHandle !== null) window.clearTimeout(timerHandle);
      // Give the destination chapter a short mount window to subscribe to an
      // in-flight preload before releasing its final consumer. If no scene
      // joins during the handoff, the controller still cancels the request.
      window.setTimeout(() => controller.abort(), 900);
    };
  }, [nextPreloadSceneReady, nextPreloadStage]);

  const layers = useMemo(() => {
    const showGraphitePeers = activeMode === 'comparison' && isExploreMode;
    const showLocalContext = localContextMode;
    const showRoads = showLocalContext && contextReady && roadFeatures.length > 0;
    const showRoute = activeMode === 'accessibility';
    const showDrillholes = false;
    const showCutaway = false;
    // Concept mine buildings are no longer drawn on the project scene. That
    // slide answers 'what ground do we control', and a hypothetical plant and
    // stockpile sitting inside the licence outline both crowded it and invited
    // the question of whether any of it is approved. Slide 9 now tells the mine
    // plan story properly, with a carved pit and a sited plant.
    const showMineInfrastructure = activeMode === 'accessibility';
    const showDetailedLocalContext = activeMode === 'topography';
    // Power grid belongs to the access/infrastructure story only. It used to
    // also render on the project-focus scene, where the bright yellow corridor
    // beam dominated a slide that's about the licence area, not power.
    const showPowerGrid = activeMode === 'accessibility' && utilitiesVisible;
    const showVillageLabels = activeMode === 'project';
    const mineFacilities = showMineInfrastructure ? locatedMineFacilities() : [];
    const minePoints = showMineInfrastructure ? locatedMinePoints() : [];
    const mineLabels = activeMode === 'project'
      ? []
      : [
        ...mineFacilities.filter((item) => item.id === 'process-plant' || item.id === 'substation' || item.id === 'water-pond'),
        ...minePoints.filter((item) => item.id === 'rom-pad' || item.id === 'product-stockpile'),
      ];
    const mineConveyors = showMineInfrastructure ? mineConveyorPaths(heightAt) : [];
    const gridCorridors = showPowerGrid ? powerGridCorridors(heightAt) : [];
    const visibleVegetation = showDetailedLocalContext
      ? vegetation.slice(0, 160)
      : [];
    const visibleRoadPaths = showRoads
      ? roadPaths
        .slice()
        .sort((left, right) => roadImportance(right.highway) - roadImportance(left.highway))
        .slice(0, activeMode === 'accessibility' ? 180 : activeMode === 'topography' ? 120 : 80)
      : [];
    const visibleRoadFeatures = showRoads
      ? roadFeatures
        .slice()
        .sort((left, right) => roadImportance(String(right.properties?.highway ?? '')) - roadImportance(String(left.properties?.highway ?? '')))
        .slice(0, activeMode === 'accessibility' ? 180 : activeMode === 'topography' ? 120 : 80)
      : [];

    return [
      // Real relief, on the one scene whose subject it is. The old version of
      // this layer covered three scenes with a 22x16 mesh of ~2 km quads —
      // visible as a coarse tiled grid — coloured from `reliefHeightAt`, which
      // synthesises elevation from noise. This samples the actual project DEM
      // at 96x96 (~75 m cells), fine enough to read as shading rather than
      // tiling, and it is only drawn on the topography scene: on the licence
      // and access scenes the satellite imagery carries the landform better
      // than a translucent overlay does.
      // Tanzania, highlighted on the country scene. Built the way the reference
      // deck makes its orebody read: one saturated shape against an otherwise
      // desaturated surround, with a clean bright edge — rather than a label
      // asserting a highlight that was never drawn, which is what this scene
      // had before. Three passes, matching the licence boundary's treatment:
      // a soft halo, a solid edge, then a low-alpha fill so the imagery and the
      // peer projects inside it stay readable.
      activeMode === 'tanzania' && new GeoJsonLayer<any>({
        id: 'tanzania-highlight-halo',
        data: '/tanzania.geojson',
        stroked: true,
        filled: false,
        getLineColor: [199, 85, 27, 60],
        getLineWidth: 9,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 6,
        parameters: {depthTest: false} as any,
      }),
      activeMode === 'tanzania' && new GeoJsonLayer<any>({
        id: 'tanzania-highlight-fill',
        data: '/tanzania.geojson',
        stroked: true,
        filled: true,
        getFillColor: [199, 85, 27, 34],
        getLineColor: [244, 186, 122, 235],
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1.4,
        parameters: {depthTest: false} as any,
      }),
      activeMode === 'topography' && reliefRaster && new BitmapLayer({
        id: 'local-dem-relief-surface',
        image: reliefRaster.image,
        bounds: reliefRaster.bounds,
        opacity: 1,
        parameters: {depthTest: false} as any,
      }),
      // Keep the merged boundary on the project-introduction map only. Geology,
      // drilling and other Three.js chapters stay focused on their evidence.
      //
      // Layer 1: wide diffused halo (soft brand glow bleeds around the polygon)
      activeMode === 'project' && new GeoJsonLayer<any>({
        id: 'project-boundary-halo-wide',
        data: '/generated/merged-license-boundary.geojson',
        pickable: false,
        filled: false,
        stroked: true,
        getLineColor: (feature) => isProjectLayer(feature) ? [255, 168, 96, activeMode === 'project' ? 45 : 28] : [0, 0, 0, 0],
        getLineWidth: (feature) => isProjectLayer(feature) ? 14 : 0,
        lineWidthUnits: 'pixels' as any,
        lineWidthMinPixels: 0,
        lineWidthMaxPixels: 22,
        parameters: {depthTest: false} as any,
      }),
      // Layer 2: mid halo
      activeMode === 'project' && new GeoJsonLayer<any>({
        id: 'project-boundary-halo',
        data: '/generated/merged-license-boundary.geojson',
        pickable: false,
        filled: false,
        stroked: true,
        getLineColor: (feature) => isProjectLayer(feature) ? [255, 195, 138, activeMode === 'project' ? 100 : 72] : [0, 0, 0, 0],
        getLineWidth: (feature) => isProjectLayer(feature) ? 6 : 0,
        lineWidthUnits: 'pixels' as any,
        lineWidthMinPixels: 0,
        lineWidthMaxPixels: 10,
        parameters: {depthTest: false} as any,
      }),
      // Layer 3: crisp bright core + subtle brand-tinted fill so the shape
      // reads as a real license polygon, not just an outline. Higher fill
      // opacity on the active mode so the deck knows this is THE tenement.
      activeMode === 'project' && new GeoJsonLayer<any>({
        id: 'boundaries',
        data: '/generated/merged-license-boundary.geojson',
        pickable: true,
        filled: true,
        stroked: true,
        extruded: false,
        // The licence is THE asset — give it a clearly-highlighted warm fill and
        // a crisp bright core outline so it reads as the hero of the slide, not
        // a faint thin line lost on the terrain.
        getFillColor: (feature) => isProjectLayer(feature)
          ? [240, 152, 72, activeMode === 'project' ? 58 : 40]
          : [250, 204, 21, 8],
        getLineColor: (feature) => isProjectLayer(feature) ? [255, 244, 224, 255] : [255, 236, 179, 220],
        getLineWidth: (feature) => isProjectLayer(feature) ? 4.6 : 2,
        lineWidthUnits: 'pixels' as any,
        lineWidthMinPixels: 3,
        lineWidthMaxPixels: 7,
        parameters: {depthTest: false} as any,
      }),
      // Layer 4: the area label — "Provisional project boundary" at the polygon
      // centroid. Only shown when we're actively looking at the license.
      // Replaced by the pinned map-label overlay (fixed screen slot + pointer).
      false && new TextLayer({
        id: 'project-boundary-label',
        data: [{position: [PROJECT_CENTER.lon, PROJECT_CENTER.lat + 0.006, heightAt(PROJECT_CENTER.lon, PROJECT_CENTER.lat) + 260], text: 'PROVISIONAL BOUNDARY'}],
        getPosition: (d: any) => d.position,
        getText: (d: any) => d.text,
        getSize: 12,
        sizeUnits: 'pixels' as any,
        getColor: [255, 232, 200, 235],
        fontFamily: 'Poppins, sans-serif',
        fontWeight: 700,
        characterSet: 'auto' as any,
        getTextAnchor: 'middle' as any,
        getAlignmentBaseline: 'center' as any,
        background: true,
        backgroundPadding: [10, 5],
        getBackgroundColor: [8, 16, 24, 210],
        getBorderColor: [217, 106, 42, 200],
        getBorderWidth: 1,
        parameters: {depthTest: false} as any,
      }),
      // Removed the teal/gold "project-focus-halo" circle — the glowing license
      // boundary already marks the project area; the circle read as clutter.
      // Removed the synthetic "fast-relief-ridges" — 3 hardcoded floating
      // lines (blue/yellow/blue) that represented no real feature and read as
      // random cross-lines over the terrain.
      showDetailedLocalContext && new GeoJsonLayer<any>({
        id: 'local-buildings',
        data: '/generated/buildings.geojson',
        pickable: true,
        filled: true,
        stroked: false,
        extruded: true,
        wireframe: false,
        getElevation: buildingHeight,
        getFillColor: [188, 206, 222, activeMode === 'topography' ? 132 : 106],
        getLineColor: [255, 255, 255, 100],
        material: {
          ambient: 0.24,
          diffuse: 0.6,
          shininess: 18,
          specularColor: [180, 210, 220],
        },
      }),
      showMineInfrastructure && new GeoJsonLayer<any>({
        id: 'hypothetical-mine-facilities',
        data: mineFacilityCollection(mineFacilities) as any,
        pickable: true,
        filled: true,
        stroked: true,
        extruded: true,
        wireframe: false,
        getElevation: (feature: any) => Number(feature.properties?.height ?? 12),
        getFillColor: (feature: any) => feature.properties?.color ?? MINE_INFRA_COLOR,
        getLineColor: [226, 240, 250, 90],
        getLineWidth: 1.5,
        lineWidthMinPixels: 1,
        material: {
          ambient: 0.32,
          diffuse: 0.56,
          shininess: 38,
          specularColor: [230, 245, 255],
        },
        parameters: {depthTest: false} as any,
      }),
      showMineInfrastructure && new ColumnLayer<any>({
        id: 'hypothetical-mine-assets',
        data: minePoints,
        diskResolution: 18,
        radiusUnits: 'meters',
        radius: 72,
        extruded: true,
        elevationScale: 1,
        getPosition: (item) => minePointPosition(item, heightAt),
        getElevation: (item) => item.height,
        getFillColor: (item) => item.color,
        pickable: true,
        material: {
          ambient: 0.34,
          diffuse: 0.58,
          shininess: 34,
          specularColor: [255, 255, 220],
        },
        parameters: {depthTest: false} as any,
      }),
      showMineInfrastructure && new PathLayer({
        id: 'hypothetical-mine-conveyors',
        data: mineConveyors,
        getPath: (item: any) => item.path,
        getColor: [250, 204, 21, 220],
        getWidth: 34,
        widthUnits: 'meters',
        widthMinPixels: 2,
        jointRounded: true,
        capRounded: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      false && new TextLayer<any>({
        id: 'hypothetical-mine-labels',
        data: mineLabels,
        getPosition: (item) => [item.lon, item.lat, heightAt(item.lon, item.lat) + 95],
        getText: (item) => item.name,
        getSize: activeMode === 'project' ? 11 : 12,
        getColor: [255, 255, 255, 232],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        background: true,
        getBackgroundColor: [3, 8, 16, 186],
        backgroundPadding: activeMode === 'project' ? [6, 3] : [7, 4],
        parameters: {depthTest: false} as any,
      }),
      showDetailedLocalContext && new ColumnLayer<GeoJsonFeature>({
        id: 'vegetation-columns',
        data: visibleVegetation,
        diskResolution: 9,
        radius: activeMode === 'topography' ? 34 : 28,
        radiusUnits: 'meters',
        extruded: true,
        elevationScale: activeMode === 'topography' ? 1.28 : 1,
        getPosition: (feature) => featurePoint(feature, 8, heightAt),
        getElevation: treeHeight,
        getFillColor: (feature) => String(feature.properties?.kind ?? '').includes('centroid')
          ? [64, 190, 118, 92]
          : [40, 150, 92, 64],
        pickable: true,
        material: {
          ambient: 0.36,
          diffuse: 0.64,
          shininess: 10,
          specularColor: [65, 110, 82],
        },
      }),
      showPowerGrid && new PathLayer({
        id: 'power-grid-corridors',
        data: gridCorridors,
        getPath: (item: any) => item.path,
        // Softer, thinner amber corridor — reads as a power line, not a beam.
        getColor: [245, 197, 66, 176],
        getWidth: 52,
        widthUnits: 'meters',
        widthMinPixels: 2,
        jointRounded: true,
        capRounded: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      showPowerGrid && new ColumnLayer<any>({
        id: 'power-grid-nodes',
        data: POWER_GRID_NODES,
        diskResolution: 24,
        radius: activeMode === 'accessibility' ? 980 : 620,
        radiusUnits: 'meters',
        extruded: true,
        elevationScale: 1,
        getPosition: (node) => [node.lon, node.lat, heightAt(node.lon, node.lat) + 80],
        getElevation: activeMode === 'accessibility' ? 980 : 620,
        getFillColor: [250, 204, 21, 186],
        pickable: true,
        material: {
          ambient: 0.42,
          diffuse: 0.5,
          shininess: 44,
          specularColor: [255, 250, 210],
        },
        parameters: {depthTest: false} as any,
      }),
      showPowerGrid && new ScatterplotLayer<any>({
        id: 'power-grid-rings',
        data: POWER_GRID_NODES,
        getPosition: (node) => [node.lon, node.lat, heightAt(node.lon, node.lat) + 100],
        getRadius: activeMode === 'accessibility' ? 3200 : 2100,
        radiusUnits: 'meters',
        getFillColor: [250, 204, 21, 34],
        getLineColor: [250, 204, 21, 232],
        lineWidthMinPixels: 2,
        stroked: true,
        filled: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      false && new TextLayer<any>({
        id: 'power-grid-labels',
        data: POWER_GRID_NODES,
        getPosition: (node) => [node.lon, node.lat, heightAt(node.lon, node.lat) + (activeMode === 'accessibility' ? 1220 : 820)],
        getText: (node) => `${node.shortName}\n${node.distanceKm.toFixed(1)} km from project`,
        getSize: activeMode === 'accessibility' ? 14 : 12,
        getColor: [255, 255, 255, 238],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        getPixelOffset: (node) => node.id === 'hale-hydro' ? [-84, -20] : [88, 34],
        billboard: true,
        background: true,
        getBackgroundColor: [5, 10, 15, 184],
        backgroundPadding: [8, 5],
        parameters: {depthTest: false} as any,
      }),
      // Location markers only on the country/regional views where a point is
      // needed to find Tanga. On the local project scenes the glowing licence
      // boundary + text label mark it — no circle (per design request).
      (activeMode === 'tanzania' || activeMode === 'accessibility') && new ScatterplotLayer({
        id: 'project-marker-halo',
        data: [{position: [PROJECT_CENTER.lon, PROJECT_CENTER.lat, heightAt(PROJECT_CENTER.lon, PROJECT_CENTER.lat) + 86], label: 'Tanga project'}],
        getPosition: (item: any) => item.position,
        getRadius: activeMode === 'tanzania' ? 34000 : 2200,
        radiusUnits: 'meters',
        getFillColor: [217, 106, 42, 42],
        getLineColor: [255, 206, 138, 210],
        lineWidthMinPixels: 1.5,
        stroked: true,
        filled: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      (activeMode === 'tanzania' || activeMode === 'accessibility') && new ScatterplotLayer({
        id: 'project-marker-core',
        data: [{position: [PROJECT_CENTER.lon, PROJECT_CENTER.lat, heightAt(PROJECT_CENTER.lon, PROJECT_CENTER.lat) + 96], label: 'Tanga project'}],
        getPosition: (item: any) => item.position,
        getRadius: activeMode === 'tanzania' ? 9000 : 420,
        radiusUnits: 'meters',
        getFillColor: [255, 255, 255, 245],
        getLineColor: [217, 106, 42, 250],
        lineWidthMinPixels: 2.5,
        stroked: true,
        filled: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      // Only where a point label is genuinely needed to locate Tanga (country /
      // regional views). On the local project & topography scenes the licence
      // badge + glowing boundary already mark it, so the extra label just
      // overlapped the badge — dropped there.
      false && new TextLayer<any>({
        id: 'project-marker-label',
        data: [{lon: PROJECT_CENTER.lon, lat: PROJECT_CENTER.lat, z: heightAt(PROJECT_CENTER.lon, PROJECT_CENTER.lat) + (activeMode === 'tanzania' ? 112000 : 620), label: 'Tanga project'}],
        getPosition: (item) => [item.lon, item.lat, item.z],
        getText: (item) => item.label,
        getSize: activeMode === 'tanzania' ? 15 : 12,
        getColor: [255, 255, 255, 245],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        getPixelOffset: [0, -20],
        billboard: true,
        background: true,
        getBackgroundColor: [5, 8, 12, 192],
        backgroundPadding: [8, 5],
        parameters: {depthTest: false} as any,
      }),
      showGraphitePeers && new ScatterplotLayer<any>({
        id: 'graphite-peer-markers',
        data: graphiteRows,
        getPosition: (project) => [project.lon, project.lat, 0],
        radiusMinPixels: 7, radiusMaxPixels: 15,
        getRadius: (project) => peerMarkerRadius(project, peerProjectKey(project) === activePeerKey),
        radiusUnits: 'meters',
        getFillColor: (project) => {
          const selected = peerProjectKey(project) === activePeerKey;
          if (selected) return [217, 107, 43, 245];
          if (project.isTanga) return [217, 107, 43, 236];
          if (project.country === 'Tanzania') return [185, 149, 75, 222];
          return [245, 241, 235, 185];
        },
        getLineColor: (project) => peerProjectKey(project) === activePeerKey
          ? [255, 255, 255, 255]
          : project.isTanga
            ? [255, 236, 204, 245]
            : [11, 11, 11, 220],
        getLineWidth: (project) => peerProjectKey(project) === activePeerKey ? 5 : 2,
        lineWidthMinPixels: 1.5,
        stroked: true,
        filled: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      showGraphitePeers && tangaRankingInserted && new TextLayer<any>({
        id: 'graphite-peer-labels',
        data: graphiteRows.filter((project) => project.isTanga),
        getPosition: (project) => [project.lon, project.lat, project.isTanga ? 180000 : 125000],
        getText: (project) => project.isTanga ? 'Tanga insert' : project.project,
        getSize: (project) => project.isTanga ? 15 : 12,
        getColor: [255, 255, 255, 232],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        background: true,
        getBackgroundColor: [3, 8, 16, 190],
        backgroundPadding: [8, 5],
        parameters: {depthTest: false} as any,
      }),
      showRoads && new GeoJsonLayer<any>({
        id: 'road-underlay',
        data: visibleRoadFeatures as any,
        stroked: true,
        filled: false,
        getLineColor: (feature: any) => {
          const highway = String(feature.properties?.highway ?? '');
          return roadImportance(highway) >= 3 ? [6, 12, 18, 190] : [6, 12, 18, 135];
        },
        getLineWidth: (feature: any) => {
          const highway = String(feature.properties?.highway ?? '');
          return roadImportance(highway) >= 3 ? 9 : 5;
        },
        lineWidthMinPixels: 1.5,
      }),
      showRoads && new PathLayer<RoadPath>({
        id: 'road-ribbons',
        data: visibleRoadPaths,
        getPath: (item) => item.path,
        getColor: (item) => roadImportance(item.highway) >= 3 ? [255, 255, 255, 230] : [148, 163, 184, 178],
        getWidth: (item) => roadImportance(item.highway) >= 3 ? 38 : 24,
        widthUnits: 'meters',
        widthMinPixels: 2,
        jointRounded: true,
        capRounded: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      showDetailedLocalContext && new ColumnLayer<GeoJsonFeature>({
        id: 'village-beacons',
        data: villages,
        diskResolution: 18,
        radius: 118,
        radiusUnits: 'meters',
        extruded: true,
        elevationScale: 1,
        getPosition: (feature) => featurePoint(feature, 24, heightAt),
        getElevation: 120,
        getFillColor: [224, 198, 150, 96],
        pickable: true,
        material: {
          ambient: 0.42,
          diffuse: 0.5,
          shininess: 26,
          specularColor: [255, 240, 180],
        },
      }),
      showDetailedLocalContext && new ScatterplotLayer<GeoJsonFeature>({
        id: 'village-rings',
        data: villages,
        getPosition: (feature) => featurePoint(feature, 32, heightAt),
        getRadius: 260,
        radiusUnits: 'meters',
        getFillColor: [228, 204, 150, 20],
        getLineColor: [232, 208, 150, 120],
        lineWidthMinPixels: 1,
        stroked: true,
        filled: true,
        pickable: true,
        parameters: {depthTest: false} as any,
      }),
      false && new TextLayer<GeoJsonFeature>({
        id: 'village-labels',
        data: villages.length ? villages : labels,
        getPosition: (feature) => featurePoint(feature, 70, heightAt),
        getText: (feature) => String(feature.properties?.name ?? ''),
        // Subtle supporting labels — smaller, lighter box — so they give
        // geographic context without competing with the licence hero.
        getSize: (feature) => String(feature.properties?.class ?? '') === 'village' ? 12 : 11,
        getColor: [231, 240, 250, 224],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        background: true,
        getBackgroundColor: [6, 11, 17, 120],
        backgroundPadding: [5, 3],
        parameters: {depthTest: false} as any,
      }),
      showRoute && new PathLayer({
        id: 'access-route-shadow',
        data: [{
          path: activeRoutePath,
          target: routeTarget,
          distanceMeters: routeInfo?.target === routeTarget ? routeInfo.distanceMeters : pathDistanceMeters(activeRoutePath),
          durationSeconds: routeInfo?.target === routeTarget ? routeInfo.durationSeconds : pathDistanceMeters(activeRoutePath) / 10.5,
          source: routeInfo?.target === routeTarget ? routeInfo.source : 'fallback',
          name: ROUTE_TARGETS[routeTarget].label,
        }],
        getPath: (item: any) => item.path,
        getColor: [0, 0, 0, 158],
        getWidth: 430,
        widthUnits: 'meters',
        widthMinPixels: 7,
        jointRounded: true,
        capRounded: true,
        parameters: {depthTest: false} as any,
      }),
      showRoute && new PathLayer({
        id: 'access-route',
        data: [{
          path: activeRoutePath,
          target: routeTarget,
          distanceMeters: routeInfo?.target === routeTarget ? routeInfo.distanceMeters : pathDistanceMeters(activeRoutePath),
          durationSeconds: routeInfo?.target === routeTarget ? routeInfo.durationSeconds : pathDistanceMeters(activeRoutePath) / 10.5,
          source: routeInfo?.target === routeTarget ? routeInfo.source : 'fallback',
          name: ROUTE_TARGETS[routeTarget].label,
        }],
        getPath: (item: any) => item.path,
        getColor: routeTarget === 'power' ? [250, 204, 21, 245] : routeTarget === 'rail' ? [168, 85, 247, 245] : [94, 234, 212, 250],
        getWidth: 260,
        widthUnits: 'meters',
        widthMinPixels: 6,
        jointRounded: true,
        capRounded: true,
        parameters: {depthTest: false} as any,
      }),
      false && new TextLayer<any>({
        id: 'access-route-labels',
        data: [
          {
            lon: PROJECT_CENTER.lon,
            lat: PROJECT_CENTER.lat,
            z: heightAt(PROJECT_CENTER.lon, PROJECT_CENTER.lat) + 420,
            label: 'Tanga project',
          },
          {
            lon: ROUTE_TARGETS[routeTarget].lon,
            lat: ROUTE_TARGETS[routeTarget].lat,
            z: heightAt(ROUTE_TARGETS[routeTarget].lon, ROUTE_TARGETS[routeTarget].lat) + 500,
            label: `${ROUTE_TARGETS[routeTarget].label}\n${routeProfile.distanceLabel} / ${routeProfile.durationLabel}`,
          },
        ],
        getPosition: (item) => [item.lon, item.lat, item.z],
        getText: (item) => item.label,
        getSize: 15,
        getColor: [255, 255, 255, 238],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        background: true,
        getBackgroundColor: [3, 8, 16, 192],
        backgroundPadding: [9, 5],
        parameters: {depthTest: false} as any,
      }),
      showRoute && new ScatterplotLayer({
        id: 'route-endpoint',
        data: [{position: [ROUTE_TARGETS[routeTarget].lon, ROUTE_TARGETS[routeTarget].lat, heightAt(ROUTE_TARGETS[routeTarget].lon, ROUTE_TARGETS[routeTarget].lat) + 70]}],
        getPosition: (item: any) => item.position,
        // Target ring rather than a solid disc, so the port coastline still reads beneath it.
        getRadius: 1500,
        radiusUnits: 'meters',
        getFillColor: routeTarget === 'power' ? [250, 204, 21, 60] : routeTarget === 'rail' ? [168, 85, 247, 60] : [94, 234, 212, 60],
        getLineColor: routeTarget === 'power' ? [250, 204, 21, 245] : routeTarget === 'rail' ? [196, 150, 255, 245] : [94, 234, 212, 250],
        lineWidthMinPixels: 2.5,
        stroked: true,
        parameters: {depthTest: false} as any,
      }),
      // Rail corridor and terminal, always drawn. Both the route line and the
      // endpoint marker key off the *active* route target, so with the deck on
      // its default port view the railway had no dot and no connection — one of
      // the three infrastructure legs this slide claims was simply not on the
      // map. Drawn thinner and dimmer than the live route so it reads as
      // standing context rather than competing with the selected corridor.
      showRoute && routeTarget !== 'rail' && new PathLayer({
        id: 'rail-corridor',
        data: [{path: routePath('rail', heightAt)}],
        getPath: (item: any) => item.path,
        getColor: [168, 85, 247, 140],
        getWidth: 150,
        widthUnits: 'meters',
        widthMinPixels: 3,
        jointRounded: true,
        capRounded: true,
        parameters: {depthTest: false} as any,
      }),
      showRoute && routeTarget !== 'rail' && new ScatterplotLayer({
        id: 'rail-endpoint',
        data: [{position: [ROUTE_TARGETS.rail.lon, ROUTE_TARGETS.rail.lat, heightAt(ROUTE_TARGETS.rail.lon, ROUTE_TARGETS.rail.lat) + 70]}],
        getPosition: (item: any) => item.position,
        getRadius: 1100,
        radiusUnits: 'meters',
        getFillColor: [168, 85, 247, 60],
        getLineColor: [196, 150, 255, 225],
        lineWidthMinPixels: 2,
        stroked: true,
        parameters: {depthTest: false} as any,
      }),
      showCutaway && new GeoJsonLayer<any>({
        id: 'cutaway-window',
        data: {
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [[
                [PROJECT_CENTER.lon - 0.022, PROJECT_CENTER.lat - 0.028],
                [PROJECT_CENTER.lon + 0.022, PROJECT_CENTER.lat - 0.028],
                [PROJECT_CENTER.lon + 0.022, PROJECT_CENTER.lat + 0.028],
                [PROJECT_CENTER.lon - 0.022, PROJECT_CENTER.lat + 0.028],
                [PROJECT_CENTER.lon - 0.022, PROJECT_CENTER.lat - 0.028],
              ]],
            },
          }],
        },
        filled: true,
        stroked: true,
        getFillColor: [2, 6, 23, 148],
        getLineColor: [255, 255, 255, 185],
        getLineWidth: 3,
        lineWidthMinPixels: 2,
      }),
      showDrillholes && new GeoJsonLayer<any>({
        id: 'drillholes',
        data: '/assay_data.geojson',
        stroked: true,
        filled: false,
        getLineColor: (feature: any) => colorForCarbon(feature.properties?.graphitic_carbon),
        getLineWidth: 4,
        lineWidthMinPixels: 2,
      }),
    ].filter(Boolean) as any[];
  }, [activeMode, activeRoutePath, contextReady, graphiteRows, heightAt, isExploreMode, labels, localContextMode, roadFeatures, roadPaths, routeInfo, routeProfile.distanceLabel, routeProfile.durationLabel, routeTarget, activePeerKey, reliefRaster, tangaRankingInserted, utilitiesVisible, vegetation, villages]);

  const currentSummary = activeMode === 'work_completed'
    ? 'Survey, drilling, resource estimation and testwork are separate milestones in the evidence base.'
    : activeMode === 'comparison' && !isExploreMode
      ? 'A closing view of the evidence assembled and the decisions that would strengthen the next study stage.'
      : modeSummary(activeMode, routeTarget, resourceFocus, tangaRankingInserted);
  const selectedWorkMilestone = WORK_MILESTONES.find(item => item.id === selectedMilestoneId) ?? WORK_MILESTONES[0];
  const currentHeadline = activeMode === 'work_completed'
    ? isInspectMode ? 'Work completed' : selectedWorkMilestone.title
    : activeMode === 'comparison' && !isExploreMode
      ? 'Evidence to decisions'
      : modeHeadline(activeMode, resourceFocus, tangaRankingInserted);
  const currentFacts = activeMode === 'work_completed'
    ? [{label: 'Drilling', value: '100 diamond holes'}, {label: 'Terrain', value: '2025 aerial survey'}, {label: 'Studies', value: 'MRE + testwork'}]
    : activeMode === 'comparison' && !isExploreMode
      ? [{label: 'Assembled', value: 'Field evidence'}, {label: 'Interpret', value: 'Geology + model'}, {label: 'Next', value: 'Validation'}]
      : factsForMode(activeMode, resourceFocus);
  const shortlistedPrompts = useMemo(() => {
    const query = commandText.trim().toLowerCase();
    const tokens = query.split(/\s+/).filter(Boolean);
    const hints = MODE_PROMPT_HINTS[activeMode] ?? [];

    const scored = COMMON_PROMPTS.map((prompt, index) => {
      const haystack = `${prompt.label} ${prompt.command}`.toLowerCase();
      let score = 0;

      if (tokens.length > 0) {
        const tokenHits = tokens.filter((token) => haystack.includes(token)).length;
        if (tokenHits === 0) return null;
        score += tokenHits * 10;
        if (haystack.includes(query)) score += 8;
      } else {
        score += hints.filter((hint) => haystack.includes(hint)).length * 4;
        if (activeMode === 'resource' && haystack.includes(resourceFocus.toLowerCase())) score += 6;
        if (activeMode === 'accessibility' && haystack.includes(routeTarget)) score += 6;
      }

      return {prompt, score: score - index * 0.02};
    }).filter((item): item is {prompt: PromptChip; score: number} => Boolean(item));

    const sorted = scored.sort((a, b) => b.score - a.score).map((item) => item.prompt);
    return (sorted.length > 0 ? sorted : COMMON_PROMPTS).slice(0, 6);
  }, [activeMode, commandText, resourceFocus, routeTarget]);
  const commandPalettePrompts = useMemo(() => {
    const tokens = commandText.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return shortlistedPrompts;
    return shortlistedPrompts.filter(prompt => {
      const haystack = `${prompt.label} ${prompt.command}`.toLowerCase();
      return tokens.every(token => haystack.includes(token));
    });
  }, [commandText, shortlistedPrompts]);
  const threeMode = (threeVisible ? activeMode : 'drillholes') as 'topography' | 'drillholes' | 'subsurface' | 'resource' | 'mine_planning' | 'metallurgy';
  const storyHeroVisible = false;
  const legendItems = legendForMode(activeMode, routeTarget, resourceFocus);
  const scale = niceScale(viewState, threeVisible);
  const compassBearing = viewState.bearing;
  const terrainStatus = threeVisible
    ? activeMode === 'topography' ? 'Three.js terrain' : 'Three.js geology'
    : activeMode === 'ranking'
      ? 'Peer globe active'
      : activeMode === 'comparison'
        ? 'Peer comparison active'
        : activeMode === 'project'
          ? 'Fast project view'
        : 'Globe imagery active';
  const routeReadout = routeSummary(routeInfo, routeLoading, routeTarget);
  const assetQuality: AssetQuality = 'preview';
  const voiceStageState: SceneLoadState = voiceState === 'blocked'
    ? 'degraded'
    : voiceState === 'executing'
      ? 'loading'
      : wakeEnabled || isListening
        ? 'ready'
        : voiceState === 'permission-needed'
          ? 'idle'
          : 'idle';
  const terrainStageState: SceneLoadState = threeVisible
    ? threeLoadReport.terrain
    : localContextMode
      ? contextLoadState
      : mapLoadState === 'ready'
        ? 'ready'
        : mapLoadState;
  const terrainStageDetail = threeVisible
    ? `${threeLoadReport.quality} terrain`
    : localContextMode
      ? (contextLoadState === 'idle' ? 'Loads with local scene' : 'DeckGL relief and context')
      : 'Globe imagery and overlays';
  const loadStages = useMemo<LoadStage[]>(() => {
    const routeDetail = threeVisible
      ? 'Map view inactive in this 3D chapter'
      : activeMode === 'accessibility'
      ? routeLoadState === 'loading'
        ? 'Route lookup running'
        : routeInfo?.source === 'fallback'
          ? 'Local route fallback'
          : routeInfo?.source === 'osrm'
            ? 'Road route ready'
            : 'Route on demand'
      : mapStageState === 'ready'
        ? terrainStatus
        : 'Starting globe';

    return [
      {
        id: 'map',
        label: 'Map',
        state: mapStageState,
        detail: routeDetail,
      },
      {
        id: 'three',
        label: '3D',
        state: threeSceneRequested ? threeLoadReport.scene : 'idle',
        detail: threeSceneRequested
          ? `${threeLoadReport.message}${typeof threeLoadReport.elapsedMs === 'number' ? ` / ${threeLoadReport.elapsedMs} ms` : ''}`
          : 'Loads only when requested',
      },
      {
        id: 'terrain',
        label: 'Terrain',
        state: terrainStageState,
        detail: terrainStageDetail,
      },
      {
        id: 'voice',
        label: 'Voice',
        state: voiceStageState,
        detail: commandTimingText,
      },
    ];
  }, [
    activeMode,
    commandTimingText,
    mapLoadState,
    routeInfo?.source,
    routeLoadState,
    terrainStageDetail,
    terrainStageState,
    terrainStatus,
    threeLoadReport,
    threeSceneRequested,
    voiceStageState,
  ]);
  const currentLoaderIssue = loadStages.some(stage => stage.state === 'error' || stage.state === 'degraded');
  const currentLoaderPending = loadStages.some(stage => stage.state === 'loading');
  useEffect(() => {
    try{setChapterReadiness(readChapterReadiness(window.sessionStorage.getItem(CHAPTER_READINESS_STORAGE_KEY)));}
    catch{setChapterReadiness({});}
    finally{chapterReadinessHydratedRef.current=true;setChapterReadinessLoaded(true);}
  },[]);
  useEffect(() => {
    if(!chapterReadinessLoaded)return;
    try{window.sessionStorage.setItem(CHAPTER_READINESS_STORAGE_KEY,JSON.stringify(chapterReadiness));}catch{}
  },[chapterReadiness,chapterReadinessLoaded]);
  useEffect(() => {
    const timer=window.setTimeout(() => {
      if (!chapterReadinessHydratedRef.current || readHashScene() !== activeMode || loadStages.every(stage => stage.state === 'idle')) return;
      setChapterReadiness(current => {
        const previous = current[activeMode];
        const unchanged = previous?.length === loadStages.length && previous.every((stage, index) => {
          const next = loadStages[index];
          return stage.id === next.id && stage.state === next.state && stage.detail === next.detail;
        });
        return unchanged ? current : {...current, [activeMode]: loadStages};
      });
    },0);
    return () => window.clearTimeout(timer);
  }, [activeMode, loadStages]);
  // Measured relief for the project tile. Both the topography panel and the
  // terrain callout read from this, so the deck can only ever state one
  // elevation range — previously they disagreed by a factor of two.
  const [relief, setRelief] = useState<ReliefStats>(FALLBACK_RELIEF);
  useEffect(() => {
    let cancelled = false;
    loadProjectRelief()
      .then((stats) => {
        if (!cancelled) setRelief(stats);
      })
      .catch(() => {
        // loadProjectRelief already falls back; nothing further to do.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sceneCallouts = threeVisible || (!isExploreMode && (activeMode === 'ranking' || (activeMode === 'comparison' && activeShotIndex === 1)))
    ? []
    : sceneCalloutsForMode(activeMode, routeTarget, resourceFocus, routeProfile, relief).flatMap(callout => {
      if (callout.id === 'aoi') return boundaryAnchor ? [{...callout, anchor: wgs84Anchor(boundaryAnchor)}] : [];
      if (callout.id === 'route' && activeRoutePath.length) {
        const half = pathDistanceMeters(activeRoutePath) / 2;
        let distance = 0, point = activeRoutePath[0];
        for (let index = 1; index < activeRoutePath.length; index++) {
          distance += haversineMeters([activeRoutePath[index - 1][0], activeRoutePath[index - 1][1]], [activeRoutePath[index][0], activeRoutePath[index][1]]);
          point = activeRoutePath[index];
          if (distance >= half) break;
        }
        return [{...callout, anchor: wgs84Anchor({lon: point[0], lat: point[1]})}];
      }
      return [callout];
    });
  const projectMapAnchor = useCallback((lon: number, lat: number) => {
    if (!mapInstance) return null;
    const centre = mapInstance.getCenter();
    const radians = Math.PI / 180;
    const cosine = Math.sin(lat * radians) * Math.sin(centre.lat * radians)
      + Math.cos(lat * radians) * Math.cos(centre.lat * radians) * Math.cos((lon - centre.lng) * radians);
    if (cosine <= 0) return null;
    const point = mapInstance.project([lon, lat]);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > stageSize.width || point.y < 0 || point.y > stageSize.height) return null;
    return point;
  }, [mapInstance, mapCameraTick, stageSize.width, stageSize.height]);
  const projectedSceneCallouts = useMemo<ProjectedSceneCallout[]>(() => {
    const projected = sceneCallouts.map((callout) => {
      const boxPixelX = stageSize.width * callout.boxX / 100;
      const boxPixelY = stageSize.height * callout.boxY / 100;
      let anchorPixelX: number | null = null;
      let anchorPixelY: number | null = null;

      if (callout.anchor) {
        try {
          // Cap the elevation used for projection. Some callouts carry huge
          // elevationOffsets (up to 160 km) which, on a pitched map, throw the
          // projected anchor far from the actual location — so the leader line
          // pointed at empty map. Clamp to a small lift so it sits on the zone.
          const projected = projectMapAnchor(callout.anchor.lon, callout.anchor.lat);
          if (projected) {
            anchorPixelX = projected.x;
            anchorPixelY = projected.y;
          }
        } catch {
          anchorPixelX = null;
          anchorPixelY = null;
        }
      }

      return {
        ...callout,
        boxPixelX,
        boxPixelY,
        anchorPixelX,
        anchorPixelY,
      };
    }).filter(callout => !callout.anchor || callout.anchorPixelX !== null);

    const anchored = projected.filter((callout) => callout.anchor && callout.anchorPixelX !== null && callout.anchorPixelY !== null);
    if (!anchored.length) return projected;

    // Map callout leaders follow WGS84 anchors as the viewer pans and zooms.
    // Place each box beside its current anchor, avoiding live UI panels, so a
    // fixed percentage slot cannot leave a long leader across the map.
    const mapBounds = mapInstance?.getContainer().getBoundingClientRect();
    const keepOutRects: Rect[] = [];
    if (mapBounds && typeof document !== 'undefined') {
      const panelSelector = [
        '.tanga-deck__chapter-title', '.tanga-deck__explore-toggle', '.tanga-deck__data-panel',
        '.tanga-deck__layers', '.tanga-story-panel', '.tanga-geology-surface-legend',
        '.tanga-deck__pager', '.tanga-evidence-sequence', '.tanga-deck__planning-note', '.tanga-story-cue',
        '.tanga-deck__route-profile',
      ].join(',');
      document.querySelectorAll<HTMLElement>(panelSelector).forEach((element) => {
        if (element.closest('.tanga-deck') !== stageRef.current) return;
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        const x = rect.left - mapBounds.left, y = rect.top - mapBounds.top;
        const left = Math.max(0, x), top = Math.max(0, y);
        const right = Math.min(stageSize.width, x + rect.width), bottom = Math.min(stageSize.height, y + rect.height);
        if (right > left && bottom > top) keepOutRects.push({x:left,y:top,width:right-left,height:bottom-top});
      });
    }
    // Keep a predictable safe frame even during the short interval before the
    // overlay panels have mounted or returned measurable bounds.
    keepOutRects.push(
      {x:0,y:0,width:stageSize.width,height:145},
      {x:0,y:stageSize.height-180,width:stageSize.width,height:180},
    );
    const primaryIds = new Set(['project','aoi','relief','route','comparison']);
    const candidates = anchored.map((callout, index) => ({
      id: callout.id,
      anchorPx: {x:callout.anchorPixelX!,y:callout.anchorPixelY!},
      width:224,
      height:94,
      priority: primaryIds.has(callout.id) ? 1000 : callout.id.startsWith('power-') ? 600-index : 400-index,
      preferredSide: activeMode === 'tanzania' && callout.id === 'project' ? 'top' as const : undefined,
    }));
    const placements = placeLabels(candidates, stageSize, {
      padding:12,
      maxVisible:4,
      keepOutRects,
      offsetDistances:[18,36,58,88,124,164],
    }).placed;
    const placementById = new globalThis.Map(placements.map((placement) => [placement.id, placement]));
    return projected.flatMap((callout) => {
      if (!callout.anchor) return [callout];
      const placement = placementById.get(callout.id);
      if (!placement) return [];
      return [{...callout,boxPixelX:placement.boxPx.x,boxPixelY:placement.boxPx.y,side:placement.side}];
    });
  }, [mapInstance, projectMapAnchor, sceneCallouts, stageSize.height, stageSize.width, viewState.bearing, viewState.latitude, viewState.longitude, viewState.pitch, viewState.zoom]);

  // ── Pinned map labels ──────────────────────────────────────────────────────
  // The map's place labels (licence, marker, mine facilities, villages, power,
  // route) used to be geo-anchored deck.gl TextLayers, so they swam across the
  // screen on every zoom/pan. Instead we pin each label to a FIXED screen slot
  // (its position projected at the scene's canonical view) and draw a pointer
  // line to the live-projected anchor — so the text holds still and only the
  // pointer tracks the location. Same idea as the titled callouts.
  const mapLabelSources = useMemo(() => {
    const out: Array<{id: string; text: string; lon: number; lat: number; z: number; tone: string}> = [];
    const push = (id: string, text: string, lon: number, lat: number, lift: number, tone: string) => {
      if (!text) return;
      out.push({id, text, lon, lat, z: heightAt(lon, lat) + lift, tone});
    };
    if (activeMode === 'project' || activeMode === 'topography') {
      if (boundaryAnchor) push('lbl-license', 'PROVISIONAL BOUNDARY', boundaryAnchor.lon, boundaryAnchor.lat, 0, '#f0b64a');
    }
    if (activeMode === 'project') {
      // Processing plant and product stockpile pins are gone from this scene:
      // they are concept mine facilities, and this slide is about the licence.
      // Villages stay — they are real, and the land setting is part of what
      // "what we control" has to answer honestly.
      (villages.length ? villages : labels).slice(0, 6).forEach((feature, idx) => {
        const name = String(feature.properties?.name ?? '');
        const point = featurePoint(feature, 70, heightAt);
        if (name) out.push({id: `village-${idx}`, text: name, lon: point[0], lat: point[1], z: point[2], tone: '#a7c0d8'});
      });
    }
    if (activeMode === 'tanzania') {
      push('lbl-tanga-port', 'Tanga Port', ROUTE_TARGETS.port.lon, ROUTE_TARGETS.port.lat, 320, '#a7e0d3');
      push('lbl-indian-ocean', 'Indian Ocean', 40.65, -5.45, 0, '#a7c0d8');
    }
    if (activeMode === 'accessibility') {
      // Only the two ends of the corridor. The power nodes are already covered by
      // the "Hale + New Pangani" callout AND the panel rows — pinning them too
      // put six labels inside a ~200px cluster.
      push('lbl-marker', 'Tanga project', PROJECT_CENTER.lon, PROJECT_CENTER.lat, 320, '#c7551b');
      const target = ROUTE_TARGETS[routeTarget];
      // Label only: the route callout already states the distance and drive
      // time, so repeating it on the pin was duplication in a tight cluster.
      push('route-target', target.label, target.lon, target.lat, 300, '#5eead4');

      // The rail terminal is pinned whatever the active route is. It used to
      // appear only when someone switched the route toggle to rail, so on the
      // default port view the railway — one of the three infrastructure legs
      // this slide exists to prove — was simply absent from the map.
      if (routeTarget !== 'rail') {
        const rail = ROUTE_TARGETS.rail;
        push('rail-terminal', rail.label, rail.lon, rail.lat, 280, '#a855f7');
      }
    }
    return out;
  }, [activeMode, heightAt, villages, labels, routeTarget, routeProfile.distanceLabel, boundaryAnchor]);

  /**
   * Peer-project labels drawn on the globe for the ranking scene.
   *
   * These project through MapLibre rather than a WebMercatorViewport: the
   * ranking scene renders with MapLibre's globe projection, where mercator
   * maths puts a label in the wrong place — badly so away from the view
   * centre. `map.project` is the only projection that agrees with what is
   * actually on screen.
   *
   * Only the near face of the globe is labelled. A point more than ~78 degrees
   * of arc from the view centre is round the back, and MapLibre will still
   * hand back screen coordinates for it, so it has to be culled by geometry
   * rather than trusted.
   */
  const peerGlobeLabels = useMemo(() => {
    // Keep peer markers on the dedicated ranking chapter. The Tanzania view
    // has one project locator and the port context; repeating peer labels there
    // competed with the location story and duplicated the later comparison.
    if (activeMode !== 'ranking') return [];
    if (stageSize.width === 0) return [];
    const map = mapInstance;
    if (!map) return [];

    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const actualCentre=map.getCenter();
    const centreLon = actualCentre.lng;
    const centreLat = actualCentre.lat;

    /** Great-circle separation from the view centre, in degrees. */
    const arcFromCentre = (lon: number, lat: number) => {
      const dLon = toRad(lon - centreLon);
      const cosArc =
        Math.sin(toRad(lat)) * Math.sin(toRad(centreLat)) +
        Math.cos(toRad(lat)) * Math.cos(toRad(centreLat)) * Math.cos(dLon);
      return (Math.acos(clamp(cosArc, -1, 1)) * 180) / Math.PI;
    };

    const positioned = graphiteRows
      .filter((project) => Number.isFinite(project.lon) && Number.isFinite(project.lat))
      .filter((project) => arcFromCentre(project.lon, project.lat) < 78)
      // Every near-side project is selectable; label placement declutters the
      // tight East African group without moving its geographic anchors.
      .slice()
      .sort((a,b)=>b.containedGraphiteMt-a.containedGraphiteMt)
      .map((project) => {
        let point: {x: number; y: number} | null = null;
        try {
          point = map.project([project.lon, project.lat] as any);
        } catch {
          point = null;
        }
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > stageSize.width || point.y < 0 || point.y > stageSize.height) return null;

        const key = peerProjectKey(project);
        return {
          key,
          project,
          isTanga: Boolean(project.isTanga),
          active: key === activePeerKey,
          text: `#${project.displayRank} ${project.project.split(' / ')[0]}`,
          anchorPixelX: point.x,
          anchorPixelY: point.y,
          boxPixelX: point.x,
          boxPixelY: point.y,
        };
      })
      .filter((label): label is NonNullable<typeof label> => label !== null);

    // Offset each chip from its own anchor rather than clamping everything to
    // one column. Clamping to a fixed right edge stacked all seven labels at
    // the same x, which turned them into a second ranking list that pointed at
    // nothing — the failure this slide already had, reintroduced in label form.
    // Chips on the right of the globe hang to the left so they stay clear of
    // the ranking panel; chips on the left hang right.
    const safeL = 108;
    // The ranking panel starts at about 0.65 of the stage width, so 0.60 keeps
    // even the widest chip clear of it.
    const safeR = stageSize.width * 0.60;
    const safeT = 118;
    const safeB = stageSize.height - 120;
    positioned.forEach((label) => {
      const hangLeft = label.anchorPixelX > stageSize.width * 0.34;
      label.boxPixelX = clamp(label.anchorPixelX + (hangLeft ? -34 : 34), safeL, safeR);
      label.boxPixelY = clamp(label.anchorPixelY - 12, safeT, safeB);
    });

    // Same greedy vertical de-collision the pinned map labels use: sort down
    // the stage, push each chip below any neighbour it would otherwise touch.
    // Must exceed the rendered label height (34px), or stacked chips always
    // clip: at 26 every adjacent pair overlapped by 8px.
    const MIN_GAP = 40;
    const X_PROX = 190;
    const placed: typeof positioned = [];
    positioned
      .slice()
      .sort((a, b) => a.boxPixelY - b.boxPixelY)
      .forEach((label) => {
        let y = label.boxPixelY;
        placed.forEach((other) => {
          if (Math.abs(other.boxPixelX - label.boxPixelX) < X_PROX && Math.abs(other.boxPixelY - y) < MIN_GAP) {
            y = other.boxPixelY + MIN_GAP;
          }
        });
        label.boxPixelY = clamp(y, safeT, safeB);
        placed.push(label);
      });

    // Nearby deposits share almost the same globe pixel. Fan the numbered
    // hit targets apart and retain a fine leader to each true projected point.
    const fan = placeLabels(placed.map((label,index)=>({id:String(index),anchorPx:{x:label.anchorPixelX,y:label.anchorPixelY},width:28,height:28,priority:label.active?1000:label.isTanga?900:100-label.project.displayRank})),stageSize,{padding:5,offsetDistances:[0,32,54,78,108,138],keepOutRects:[{x:0,y:0,width:stageSize.width,height:160},{x:0,y:stageSize.height-95,width:stageSize.width,height:95},...(activeMode==='ranking'&&stageSize.width>760?[{x:0,y:160,width:265,height:stageSize.height-160},{x:stageSize.width-Math.max(330,stageSize.width*.29),y:160,width:Math.max(330,stageSize.width*.29),height:stageSize.height-160}]:[])]});
    return fan.placed.map(pin=>({...placed[Number(pin.id)],pinPixelX:pin.boxPx.x,pinPixelY:pin.boxPx.y}));
    // `mapLoadState` is a dependency because `mapRef` is not reactive: without
    // it this memo would evaluate once while the map was still null and never
    // recompute, leaving the globe permanently unlabelled.
  }, [activeMode, isExploreMode, graphiteRows, stageSize.width, stageSize.height, viewState, activePeerKey, mapInstance, mapCameraTick]);

  const pinnedMapLabels = useMemo(() => {
    if (!mapLabelSources.length || stageSize.width === 0) return [];
    const canon = (VIEW_STATES as any)[activeMode] ?? viewState;
    const canonVp = new WebMercatorViewport({
      width: stageSize.width, height: stageSize.height,
      longitude: canon.longitude, latitude: canon.latitude, zoom: canon.zoom, pitch: canon.pitch, bearing: canon.bearing,
    });
    const positioned = mapLabelSources.map((source) => {
      let boxPixelX = stageSize.width / 2;
      let boxPixelY = stageSize.height / 2;
      try {
        const p = canonVp.project([source.lon, source.lat, source.z]);
        if (Number.isFinite(p[0]) && Number.isFinite(p[1])) {
          boxPixelX = clamp(p[0], 96, stageSize.width - 96);
          boxPixelY = clamp(p[1], 96, stageSize.height - 60);
        }
      } catch { /* keep centre fallback */ }
      let anchorPixelX: number | null = null;
      let anchorPixelY: number | null = null;
      try {
        const p = projectMapAnchor(source.lon, source.lat);
        if (p) {
          anchorPixelX = p.x;
          anchorPixelY = p.y;
        }
      } catch { /* no pointer */ }
      return {...source, boxPixelX, boxPixelY, anchorPixelX, anchorPixelY};
    }).filter(label => label.anchorPixelX !== null);

    // Keep chips clear of the chrome: the top bar / act ribbon, the bottom pager,
    // and the docked right-hand data panel — so no label is hidden behind a panel.
    const W = stageSize.width;
    const H = stageSize.height;
    // Most map chapters have a docked right-hand inspector, so keep their chips
    // on the left. Regional setting has no inspector; let the port label sit
    // beside its actual coast anchor instead of forcing a long leader across
    // the map. Left edge stays off the logo in either composition.
    const safeL = W * 0.05;
    const safeR = activeMode === 'tanzania' ? W - 110 : W * 0.6;
    const safeT = 104;       // below the top bar + act ribbon
    const safeB = H - 104;   // above the pager
    positioned.forEach((label) => {
      label.boxPixelX = clamp(label.boxPixelX, safeL, safeR);
      label.boxPixelY = clamp(label.boxPixelY, safeT, safeB);
    });
    // Greedy vertical de-collision: chips near each other in X are pushed apart
    // in Y so two labels never overlap. Process top-to-bottom, only push down.
    const MIN_GAP = 28;
    const X_PROX = 150;
    const placed: typeof positioned = [];
    positioned.slice().sort((a, b) => a.boxPixelY - b.boxPixelY).forEach((label) => {
      let y = label.boxPixelY;
      placed.forEach((other) => {
        if (Math.abs(other.boxPixelX - label.boxPixelX) < X_PROX && Math.abs(other.boxPixelY - y) < MIN_GAP) {
          y = other.boxPixelY + MIN_GAP;
        }
      });
      label.boxPixelY = clamp(y, safeT, safeB);
      placed.push(label);
    });
    return positioned;
  }, [mapLabelSources, projectMapAnchor, activeMode, stageSize.width, stageSize.height, viewState.longitude, viewState.latitude, viewState.zoom, viewState.pitch, viewState.bearing]);

  const safeMapChrome = useMemo(() => {
    const width = stageSize.width, height = stageSize.height;
    const keepOutRects: Rect[] = [
      {x:0,y:0,width,height:150},
      {x:0,y:height-112,width,height:112},
      ...(activeMode === 'tanzania' ? [] : [{x:width-(activeMode === 'ranking' ? 470 : 320),y:140,width:activeMode === 'ranking' ? 470 : 320,height:height-140}]),
      ...projectedSceneCallouts.map(c => ({x:c.boxPixelX-112,y:c.boxPixelY-48,width:224,height:96})),
    ];
    if (activeMode === 'accessibility') keepOutRects.push({x:16,y:height-270,width:300,height:170});
    function pack<T extends {boxPixelX:number;boxPixelY:number}>(labels:T[]) {
      const result = placeLabels(labels.map((label,index) => ({id:String(index),anchorPx:{x:label.boxPixelX,y:label.boxPixelY},width:240,height:40,priority:labels.length-index})), {width, height}, {keepOutRects,offsetDistances:[0,60,110,170,230],padding:8});
      return result.placed.map(p => {
        keepOutRects.push({x:p.boxPx.x-120,y:p.boxPx.y-20,width:240,height:40});
        return {...labels[Number(p.id)],boxPixelX:p.boxPx.x,boxPixelY:p.boxPx.y};
      });
    }
    return {peers:pack(peerGlobeLabels.filter(label=>activeMode==='tanzania'||label.active||label.isTanga)),places:pack(pinnedMapLabels)};
  }, [peerGlobeLabels,pinnedMapLabels,projectedSceneCallouts,stageSize.width,stageSize.height,activeMode]);

  const activeStoryIndex = Math.max(0, STORY_STEPS.findIndex((step) => step.mode === activeMode));
  const activeWaypointIndex = storyWaypointIndexForMode(activeMode);
  useEffect(() => {
    const restoreDepth = () => {if(activeMode === 'subsurface') setActiveShotIndex(index => index === 0 || index === 1 ? 2 : index);};
    window.addEventListener('tanga:geology-perspective', restoreDepth);
    return () => window.removeEventListener('tanga:geology-perspective', restoreDepth);
  }, [activeMode]);
  const activeShots = STORY_SHOTS[activeMode] ?? [];
  const activeChapterTourName = activeMode === 'mine_planning' ? 'Mine-site flyover' : null;
  const activeShot = activeShots[Math.min(activeShotIndex, Math.max(0, activeShots.length - 1))];
  const opsBridgeRef = useRef<OpsBridge>(null as unknown as OpsBridge);
  if (!opsBridgeRef.current) opsBridgeRef.current = createOpsBridge();
  const opsSimSlide = activeMode === 'mine_planning' && activeShot?.id === 'ops-sim';
  const isFirstStory = activeStoryIndex <= 0 && activeShotIndex <= 0;
  const isLastStory = activeStoryIndex >= STORY_STEPS.length - 1 && activeShotIndex >= activeShots.length - 1;

  // Prefetch the Three.js scene chunk before the first 3D scene. An unbounded
  // idle callback can starve while the map is streaming tiles, leaving a large
  // scene import to start at the same time as the first 3D chapter. The timeout
  // preserves idle-first scheduling but guarantees the download gets underway.
  useEffect(() => {
    if (threeSceneRequested || activeStoryIndex < 2) return;
    const w = window as unknown as {requestIdleCallback?: (cb: () => void, options?: {timeout: number}) => number; cancelIdleCallback?: (id: number) => void};
    let idle: number | undefined;
    let timer: number | undefined;
    const warm = () => { void loadThreeSceneModule(); };
    if (w.requestIdleCallback) idle = w.requestIdleCallback(warm, {timeout: 1200});
    else timer = window.setTimeout(warm, 500);
    return () => {
      if (idle !== undefined && w.cancelIdleCallback) w.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeStoryIndex, threeSceneRequested]);
  const activeDataTable = useMemo(() => {
    const table = MODE_DATA_TABLES[activeMode];
    if (!table || activeMode !== 'topography') return table;

    // Substitute the measured values for the hardcoded ones.
    return {
      ...table,
      source: reliefSourceLabel(relief),
      rows: table.rows.map((row) => {
        const metric = row.cells?.[0];
        if (metric === 'Maximum elevation') return {...row, cells: [metric, `${relief.maxM} m`, '']};
        if (metric === 'Minimum elevation') return {...row, cells: [metric, `${relief.minM} m`, '']};
        if (metric === 'Relief range') return {...row, cells: [metric, `${relief.rangeM} m`, '']};
        if (metric === 'Survey source grid') return {...row, cells: [metric, '0.66 m source spacing', '']};
        if (metric === 'Valid survey cells') return {...row, cells: [metric, `${relief.surveyCoveragePercent}% of scene tile`, '']};
        if (metric === 'Scene mesh spacing') return {...row, cells: [metric, '≈7.4 m resampled grid', '']};
        return row;
      }),
    };
  }, [activeMode, relief]);
  const isClosingScene = activeStoryIndex === STORY_STEPS.length - 1;
  // The cover establishes the coastline before the camera approaches the project.
  const [coverDismissed, setCoverDismissed] = useState(false);
  useEffect(() => {
    const enter = () => {
      setCoverDismissed(true);
      // The cover camera is supplied as a temporary viewState override. When
      // the intro finishes, explicitly fly to the first authored project shot
      // so a cold entry cannot leave the boundary title over a continent view.
      if (activeStoryIndex === 0) flyTo('project');
    };
    if (document.querySelector('.tanga-intro-app[data-intro-complete="true"]')) enter();
    window.addEventListener('tanga:intro-complete', enter);
    return () => window.removeEventListener('tanga:intro-complete', enter);
  }, [activeStoryIndex, flyTo]);
  const [actCard, setActCard] = useState<StoryAct | null>(null);
  const beginProjectStory = useCallback(() => {
    setCoverDismissed(true);
    flyTo('project');
  }, [flyTo]);
  const showCover = activeStoryIndex === 0 && !coverDismissed && storyHeroState !== 'complete' && storyHeroState !== 'dismissed';
  const isCoverScene = showCover;
  const isCinemaMode = !isInspectMode && !isExploreMode && !isCoverScene && !storyHeroVisible;
  const closingArcScreen = useMemo(() => {
    if (activeMode !== 'comparison' || isExploreMode || isCoverScene) return null;
    const map = mapInstance;
    if (!map) return null;
    const rect = map.getContainer().getBoundingClientRect();
    const start = map.project([PROJECT_CENTER.lon, PROJECT_CENTER.lat]);
    const finish = map.project([ROUTE_TARGETS.port.lon, ROUTE_TARGETS.port.lat]);
    const x1=rect.left+start.x,y1=rect.top+start.y,x2=rect.left+finish.x,y2=rect.top+finish.y;
    const bend = Math.min(110, Math.hypot(x2 - x1, y2 - y1) * .45);
    return {path:`M ${x1} ${y1} Q ${(x1+x2)/2} ${Math.min(y1,y2)-bend} ${x2} ${y2}`,x1,y1,x2,y2};
  }, [activeMode, isExploreMode, isCoverScene, mapInstance, mapCameraTick, stageSize.width, stageSize.height]);
  // Scenes without a source-data table still get a panel — key insight chips
  // from SLIDE_FACTS — so the top-left zone is never awkwardly empty.
  const insightFacts = !activeDataTable ? (SLIDE_FACTS[activeMode] ?? []) : [];
  const nextStep = STORY_STEPS[activeStoryIndex + 1];

  // Elapsed timer for the presenter, starts on mount, resets when notes reopen.
  const [elapsedMs, setElapsedMs] = useState(0);
  const timerStartRef = useRef<number>(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setElapsedMs(Date.now() - timerStartRef.current), 1000);
    return () => window.clearInterval(id);
  }, []);

  // ── URL deep-link ─────────────────────────────────────────────────────
  // On mount: jump to the scene named in the #hash, if any. A bare URL (no
  // hash) always starts from the beginning — we intentionally do NOT silently
  // resume the last-seen scene from localStorage, which surprised the user.
  const restoredRef = useRef(false);

  const goToStoryIndex = useCallback((index: number, source: 'story' | 'link' = 'story') => {
    setExploreMode(false);
    setShowCoach(false);
    try { window.localStorage?.setItem('tanga:coachSeen', '1'); } catch { /* ignore */ }
    const clamped = clamp(index, 0, STORY_STEPS.length - 1);
    const targetStep = STORY_STEPS[clamped];
    const targetAct = MODE_ACT[targetStep.mode];
    const crossesAct = source === 'story' && !isExploreMode && targetAct !== MODE_ACT[activeMode];
    setActCard(crossesAct && !prefersReducedMotion() ? STORY_ACTS.find(act => act.id === targetAct) ?? null : null);
    if (targetStep.mode === 'work_completed' && source === 'story') setSelectedMilestoneId('drilling');
    const defaults = storyStepDefaults(targetStep.mode);
    setActiveShotIndex(0);
    setGeologySectionShown(false);
    setStatusText(`${targetStep.act}: ${targetStep.label}`);
    void activateMode(targetStep.mode, {
      routeTarget: defaults.routeTarget,
      resourceFocus: defaults.resourceFocus,
    });
  }, [activateMode, activeMode, isExploreMode]);

  const applyStoryShot = useCallback((mode: WorkbenchMode, requestedIndex: number) => {
    const shots = STORY_SHOTS[mode];
    const nextIndex = clamp(requestedIndex, 0, Math.max(0, shots.length - 1));
    const shot = shots[nextIndex];
    if (mode === 'work_completed') setSelectedMilestoneId(shot.id);
    setActiveShotIndex(nextIndex);
    if (shot.threeAction === 'revealSection') setGeologySectionShown(true);
    if (shot.threeAction === 'resetView' || shot.threeAction === 'restoreSection') setGeologySectionShown(false);
    setStatusText(`${MODE_LABELS[mode]} · ${shot.label}`);

    if (shot.view) {
      flightUntilRef.current = performance.now() + 2220;
      setViewState({
        ...shot.view,
        ...(mode==='ranking'&&window.innerWidth<760?{zoom:.72}:{}),
        transitionDuration: mapFlightDuration(2100),
        transitionInterpolator: CINEMATIC_FLY(),
        transitionEasing: cinematicEase,
      });
    } else if (shot.threeAction) {
      issueThreeCameraCommand(shot.threeAction);
    }
  }, [issueThreeCameraCommand]);

  const previousCinemaModeRef = useRef(isCinemaMode);
  useEffect(() => {
    const changed = previousCinemaModeRef.current !== isCinemaMode;
    previousCinemaModeRef.current = isCinemaMode;
    const needsPanelFraming = activeMode === 'mine_planning' && activeShots[activeShotIndex]?.id === 'shell';
    if (changed && needsPanelFraming) applyStoryShot(activeMode, activeShotIndex);
  }, [activeMode, activeShotIndex, activeShots, applyStoryShot, isCinemaMode]);

  // Chapter and authored-shot links remain compatible with the existing #chapter URLs.
  // Unknown chapter, view and peer identifiers safely fall back to the chapter default.
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const requestedMode = readHashScene();
    const targetIndex = STORY_STEPS.findIndex((step) => step.mode === requestedMode);
    const targetMode = targetIndex >= 0 ? STORY_STEPS[targetIndex].mode : null;
    if (targetIndex >= 0 && targetIndex !== activeStoryIndex) goToStoryIndex(targetIndex, 'link');
    if (targetMode) {
      const supportsVersionOneState = params.get('v') === '1';
      const shotId = params.get('view');
      const shotIndex = supportsVersionOneState && shotId ? STORY_SHOTS[targetMode].findIndex((shot) => shot.id === shotId) : -1;
      if (shotIndex >= 0) applyStoryShot(targetMode, shotIndex);
      else if (targetIndex === activeStoryIndex) applyStoryShot(targetMode, 0);
      if (supportsVersionOneState && targetMode === 'ranking') {
        const peerKey = params.get('peer');
        const peer = peerKey ? graphitePeerRows(true).find((row) => peerProjectKey(row) === peerKey) : null;
        if (peer) selectPeerProject(peer);
      }
      if (supportsVersionOneState && targetMode === 'subsurface') {
        const featureId = params.get('feature');
        const unit = MAPPED_SURFACE_UNITS.find((candidate) => candidate.label === featureId);
        const hiddenUnits=(params.get('units')??'').split('|').filter(label=>MAPPED_SURFACE_UNITS.some(candidate=>candidate.label===label));
        if (unit&&!hiddenUnits.includes(unit.label)) setSelectedGeologyUnit({title:unit.label,rows:['Digitized project-map polygon.','Approximate printed-grid registration; not a surveyed contact.'],tone:unit.color});
        else if(unit)setSelectedGeologyUnit(null);
        setHiddenGeologyUnits(hiddenUnits);
      }
      if (supportsVersionOneState) {
        const sharedLayers = decodeLayerSettings(params.get('layers'), targetMode !== 'mine_planning' && targetMode !== 'metallurgy');
        if (sharedLayers) {restoredLayerSettingsRef.current=targetMode;setLayerSettings(sharedLayers);}
      }
    }
  // Intentionally run once — restore is a one-shot on mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // `history.replaceState` keeps the current story hash in sync but does not
  // emit hashchange. Links pasted/clicked while the deck is already open do
  // emit it, so restore those URLs explicitly instead of leaving the old scene
  // on screen beneath a new address-bar hash.
  useEffect(() => {
    const restoreHashScene = () => {
      const params = new URLSearchParams(window.location.search);
      const requestedMode = readHashScene();
      const targetIndex = STORY_STEPS.findIndex((step) => step.mode === requestedMode);
      if (targetIndex < 0) return;
      const targetMode = STORY_STEPS[targetIndex].mode;
      setActCard(null);
      if (targetIndex !== activeStoryIndex) goToStoryIndex(targetIndex, 'link');

      const supportsVersionOneState = params.get('v') === '1';
      const shotId = params.get('view');
      const shotIndex = supportsVersionOneState && shotId
        ? STORY_SHOTS[targetMode].findIndex((shot) => shot.id === shotId)
        : -1;
      if (shotIndex >= 0) applyStoryShot(targetMode, shotIndex);
      if (supportsVersionOneState && targetMode === 'ranking') {
        const peerKey = params.get('peer');
        const peer = peerKey ? graphitePeerRows(true).find((row) => peerProjectKey(row) === peerKey) : null;
        if (peer) selectPeerProject(peer);
      }
      if (supportsVersionOneState && targetMode === 'subsurface') {
        const featureId = params.get('feature');
        const unit = MAPPED_SURFACE_UNITS.find((candidate) => candidate.label === featureId);
        if (unit) setSelectedGeologyUnit({title:unit.label,rows:['Digitized project-map polygon.','Approximate printed-grid registration; not a surveyed contact.'],tone:unit.color});
      }
      if (supportsVersionOneState) {
        const sharedLayers = decodeLayerSettings(params.get('layers'), targetMode !== 'mine_planning' && targetMode !== 'metallurgy');
        if (sharedLayers) {restoredLayerSettingsRef.current=targetMode;setLayerSettings(sharedLayers);}
      }
    };
    window.addEventListener('hashchange', restoreHashScene);
    return () => window.removeEventListener('hashchange', restoreHashScene);
  }, [activeStoryIndex, applyStoryShot, goToStoryIndex, selectPeerProject]);
  const activeShareViewId = activeShots[activeShotIndex]?.id;
  const activeSharedFeature = activeMode === 'subsurface' ? selectedGeologyUnit?.title : undefined;
  const sharedLayers = layerSettingsAreModified(layerSettings, activeMode !== 'mine_planning' && activeMode !== 'metallurgy') ? layerSettings : undefined;
  useEffect(() => { writeHashScene(activeMode, activeShotIndex > 0 ? activeShareViewId : undefined, activeMode === 'ranking' ? selectedPeerKey : undefined, activeSharedFeature, sharedLayers, activeMode==='subsurface'?hiddenGeologyUnits:undefined); }, [activeMode, activeShareViewId, activeShotIndex, selectedPeerKey, activeSharedFeature, sharedLayers, hiddenGeologyUnits]);
  const copyCurrentView = useCallback(async () => {
    const url = new URL(window.location.href);
    url.hash = activeMode;
    if (activeShotIndex > 0 && activeShareViewId) url.searchParams.set('view', activeShareViewId);
    else url.searchParams.delete('view');
    if (activeMode === 'ranking' && selectedPeerKey) url.searchParams.set('peer', selectedPeerKey);
    else url.searchParams.delete('peer');
    if (activeMode === 'subsurface' && selectedGeologyUnit) url.searchParams.set('feature', selectedGeologyUnit.title);
    else url.searchParams.delete('feature');
    if (sharedLayers) url.searchParams.set('layers', encodeLayerSettings(sharedLayers));
    else url.searchParams.delete('layers');
    if (activeMode==='subsurface'&&hiddenGeologyUnits.length) url.searchParams.set('units',hiddenGeologyUnits.join('|'));
    else url.searchParams.delete('units');
    if (url.searchParams.has('view') || url.searchParams.has('peer') || url.searchParams.has('feature') || url.searchParams.has('layers') || url.searchParams.has('units')) url.searchParams.set('v','1');
    else url.searchParams.delete('v');
    try {
      await navigator.clipboard.writeText(url.toString());
      setShareStatus('View link copied');
    } catch {
      setShareStatus('Copy unavailable. Copy the address bar link.');
    }
    window.setTimeout(() => setShareStatus(''), 3200);
  }, [activeMode, activeShareViewId, activeShotIndex, selectedPeerKey, selectedGeologyUnit, sharedLayers, hiddenGeologyUnits]);
  const runFallbackPreflight = useCallback(async () => {
    if (fallbackPreflightRunning) return;
    setFallbackPreflightRunning(true);
    const entries = [
      ...(Object.keys(STATIC_SCENE_FALLBACKS) as WorkbenchMode[]).flatMap(mode => {
        const fallback = STATIC_SCENE_FALLBACKS[mode];
        return fallback ? [[mode, '3D' as const, fallback] as const] : [];
      }),
      ...(Object.keys(STATIC_MAP_FALLBACKS) as WorkbenchMode[]).flatMap(mode => {
        const fallback = STATIC_MAP_FALLBACKS[mode];
        return fallback ? [[mode, 'Map' as const, fallback] as const] : [];
      }),
    ];
    const results = await Promise.all(entries.map(async ([mode, kind, fallback]) => {
      try {
        const response = await fetch(assetUrl(fallback.src), {method:'HEAD', cache:'no-store'});
        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok || !contentType.startsWith('image/')) {
          return {mode, kind, ok:false, status:response.status, contentType, dimensions:''};
        }
        const dimensions = await new Promise<string>((resolve, reject) => {
          const image = new Image();
          image.onload = () => image.naturalWidth > 0 && image.naturalHeight > 0
            ? resolve(`${image.naturalWidth} × ${image.naturalHeight}`)
            : reject(new Error('Image decoded without dimensions'));
          image.onerror = () => reject(new Error('Image could not be decoded'));
          image.src = assetUrl(fallback.src);
        });
        return {mode, kind, ok:true, status:response.status, contentType, dimensions};
      } catch {
        return {mode, kind, ok:false, status:null, contentType:'', dimensions:''};
      }
    }));
    setFallbackPreflight(results);
    setFallbackPreflightRunning(false);
  }, [fallbackPreflightRunning]);
  const runChapterAssetPreflight = useCallback(async () => {
    const assets=CHAPTER_READINESS_ASSETS[activeMode];
    if(!assets?.length||assetReadinessRunning)return;
    setAssetReadinessRunning(true);
    const items=await Promise.all(assets.map(async asset=>{
      let timer:number|undefined;
      try{
        const controller=new AbortController();
        timer=window.setTimeout(()=>controller.abort(),10000);
        const response=await fetch(assetUrl(asset.path),{method:'HEAD',cache:'no-store',signal:controller.signal});
        const contentLength=response.headers.get('content-length');
        return {...asset,status:response.status,contentType:response.headers.get('content-type')??'',bytes:contentLength?Number(contentLength):null,ok:response.ok};
      }catch{
        return {...asset,status:null,contentType:'',bytes:null,ok:false};
      }finally{
        if(timer!==undefined)window.clearTimeout(timer);
      }
    }));
    setAssetReadiness({mode:activeMode,checkedAt:new Date().toISOString(),items});
    setAssetReadinessRunning(false);
  },[activeMode,assetReadinessRunning]);
  const runAllChapterAssetPreflight = useCallback(async () => {
    if(allChapterAssetReadinessRunning)return;
    setAllChapterAssetReadinessRunning(true);
    const chapterAssets=STORY_STEPS.map(step=>({mode:step.mode,assets:CHAPTER_READINESS_ASSETS[step.mode]??[]}));
    const uniqueAssets=new globalThis.Map<string,ReadinessAsset>();
    chapterAssets.forEach(({assets})=>assets.forEach(asset=>{
      const current=uniqueAssets.get(asset.path);
      uniqueAssets.set(asset.path,current?{...current,required:current.required||asset.required}:asset);
    }));
    const checkedAssets=await Promise.all([...uniqueAssets.values()].map(async asset=>{
      let timer:number|undefined;
      try{
        const controller=new AbortController();
        timer=window.setTimeout(()=>controller.abort(),10000);
        const response=await fetch(assetUrl(asset.path),{method:'HEAD',cache:'no-store',signal:controller.signal});
        const contentLength=response.headers.get('content-length');
        return {path:asset.path,status:response.status,contentType:response.headers.get('content-type')??'',bytes:contentLength?Number(contentLength):null,ok:response.ok};
      }catch{
        return {path:asset.path,status:null,contentType:'',bytes:null,ok:false};
      }finally{
        if(timer!==undefined)window.clearTimeout(timer);
      }
    }));
    const resultsByPath=new globalThis.Map(checkedAssets.map(result=>[result.path,result]));
    const chapters=chapterAssets.map(({mode,assets})=>({mode,items:assets.map(asset=>({...asset,...resultsByPath.get(asset.path)!}))}));
    setAllChapterAssetReadiness({checkedAt:new Date().toISOString(),chapters});
    setAllChapterAssetReadinessRunning(false);
  },[allChapterAssetReadinessRunning]);

  const prepareAllDeckAssets = useCallback(async () => {
    if(deckPreparation?.running)return;
    const controller=new AbortController();
    deckPreparationAbortRef.current=controller;
    const startedAt=new Date().toISOString();
    const initialItems=Object.entries(DECK_PRELOAD_ASSETS).flatMap(([stage,stagePaths])=>
      stagePaths.map(path=>[path,{stage:stage as DeckPreloadStage,path,status:'not-prepared',bytes:0} satisfies DeckAssetPreparationItem] as const)
    );
    setDeckPreparation({
      running:true,
      cancelling:false,
      startedAt,
      completedAt:null,
      items:Object.fromEntries(initialItems),
    });
    try{
      await prepareDeckAssets(item=>{
        setDeckPreparation(current=>current?{...current,items:{...current.items,[item.path]:item}}:current);
      },controller.signal);
    }finally{
      if(deckPreparationAbortRef.current===controller)deckPreparationAbortRef.current=null;
      setDeckPreparation(current=>current?{...current,running:false,cancelling:false,completedAt:new Date().toISOString()}:current);
    }
  },[deckPreparation?.running]);

  const cancelDeckAssetPreparation=useCallback(()=>{
    if(!deckPreparationAbortRef.current)return;
    setDeckPreparation(current=>current?{...current,cancelling:true}:current);
    deckPreparationAbortRef.current.abort();
  },[]);

  useEffect(()=>()=>deckPreparationAbortRef.current?.abort(),[]);

  const toggleMappedGeologyUnit=useCallback((label:string)=>{
    const hiding=!hiddenGeologyUnits.includes(label);
    setHiddenGeologyUnits(current=>current.includes(label)?current.filter(unit=>unit!==label):[...current,label]);
    if(hiding&&selectedGeologyUnit?.title===label)setSelectedGeologyUnit(null);
  },[hiddenGeologyUnits,selectedGeologyUnit]);

  const toggleGeologySection = useCallback(() => {
    const action: ThreeCameraAction = geologySectionShown ? 'restoreSection' : 'revealSection';
    issueThreeCameraCommand(action);
    setGeologySectionShown((shown) => !shown);
  }, [geologySectionShown, issueThreeCameraCommand]);

  const [isExecutiveTour, setIsExecutiveTour] = useState(false);
  // Cinema hotspot click: open Inspect on this chapter, flying to the matching authored shot when one exists.
  const openCinemaHotspot = useCallback((id?: string) => {
    setIsAutoplay(false);
    setIsExecutiveTour(false);
    setIsInspectMode(true);
    // Chapter 06 rock-unit hotspots land in Inspect with that unit isolated on the map.
    const unit = activeMode === 'subsurface' && id?.startsWith('unit-') ? MAPPED_SURFACE_UNITS.find(entry => entry.label === id.slice(5)) : undefined;
    if (unit) setSelectedGeologyUnit({title: unit.label, rows: ['Digitized project-map polygon.', 'Approximate printed-grid registration; not a surveyed contact.'], tone: unit.color});
    const shotId = id ? CINEMA_HOTSPOT_SHOTS[activeMode]?.[id] : undefined;
    const index = shotId ? STORY_SHOTS[activeMode].findIndex(shot => shot.id === shotId) : -1;
    if (index >= 0) applyStoryShot(activeMode, index);
  }, [activeMode, applyStoryShot]);
  const [isHighlightsTour, setIsHighlightsTour] = useState(false);
  const [isKioskMode, setIsKioskMode] = useState(false);
  const [isKioskExploring, setIsKioskExploring] = useState(false);
  const kioskModeRef = useRef(false);
  const kioskIdleTimerRef = useRef<number | null>(null);
  const kioskLoopTimerRef = useRef<number | null>(null);
  const cancelKioskLoop = useCallback(() => {
    if (kioskLoopTimerRef.current !== null) window.clearTimeout(kioskLoopTimerRef.current);
    kioskLoopTimerRef.current = null;
  }, []);
  // Manual interruption leaves the presenter in ordinary chapter playback.
  // Gate the route mode on the active executive tour so a stale highlight flag
  // cannot make a later Play action jump to a different chapter.
  const isExecutiveHighlightsActive = isExecutiveTour && isHighlightsTour;
  const [highlightStopIndex, setHighlightStopIndex] = useState(0);

  const handleExecutiveAdvance = useCallback(() => {
    if (isExecutiveHighlightsActive) {
      const nextIndex = highlightStopIndex + 1;
      const nextStop = EXECUTIVE_HIGHLIGHTS[nextIndex];
      if (!nextStop) {
        if (kioskModeRef.current) {
          const firstStop = EXECUTIVE_HIGHLIGHTS[0];
          const firstIndex = STORY_STEPS.findIndex((step) => step.mode === firstStop.mode);
          cancelKioskLoop();
          kioskLoopTimerRef.current = window.setTimeout(() => {
            kioskLoopTimerRef.current = null;
            if (!kioskModeRef.current) return;
            setIsAutoplay(false);
            setIsExecutiveTour(true);
            setIsHighlightsTour(true);
            setHighlightStopIndex(0);
            setPendingInfo(null);
            goToStoryIndex(firstIndex);
            window.setTimeout(() => {if(kioskModeRef.current)setIsAutoplay(true);}, 0);
          }, 700);
          return;
        }
        setIsAutoplay(false);
        setIsExecutiveTour(false);
        setIsHighlightsTour(false);
        return;
      }
      setHighlightStopIndex(nextIndex);
      const nextStoryIndex = STORY_STEPS.findIndex((step) => step.mode === nextStop.mode);
      goToStoryIndex(nextStoryIndex);
      return;
    }
    const nextShot = activeShots.findIndex((shot, index) =>
      index > activeShotIndex && (activeMode !== 'mine_planning' || shot.id in MINE_TOUR_DWELL),
    );
    if (nextShot >= 0) {
      applyStoryShot(activeMode, nextShot);
      return;
    }
    const routeIndex = EXECUTIVE_ROUTE.indexOf(activeMode);
    const nextMode = EXECUTIVE_ROUTE[routeIndex + 1];
    if (!nextMode) {
      setIsAutoplay(false);
      setIsExecutiveTour(false);
      return;
    }
    const nextIndex = STORY_STEPS.findIndex((step) => step.mode === nextMode);
    goToStoryIndex(nextIndex);
  }, [activeMode, activeShotIndex, activeShots, applyStoryShot, cancelKioskLoop, goToStoryIndex, highlightStopIndex, isExecutiveHighlightsActive]);

  const startExecutiveTour = useCallback(() => {
    const firstIndex = STORY_STEPS.findIndex((step) => step.mode === EXECUTIVE_ROUTE[0]);
    setIsAutoplay(false);
    setIsHighlightsTour(false);
    setIsExecutiveTour(true);
    setPendingInfo(null);
    goToStoryIndex(firstIndex);
    window.setTimeout(() => setIsAutoplay(true), 0);
  }, [goToStoryIndex]);

  const startExecutiveHighlights = useCallback(() => {
    const firstStop = EXECUTIVE_HIGHLIGHTS[0];
    const firstIndex = STORY_STEPS.findIndex((step) => step.mode === firstStop.mode);
    setIsAutoplay(false);
    setIsExecutiveTour(true);
    setIsHighlightsTour(true);
    setHighlightStopIndex(0);
    setPendingInfo(null);
    goToStoryIndex(firstIndex);
    window.setTimeout(() => setIsAutoplay(true), 0);
  }, [goToStoryIndex]);

  const exitKioskMode = useCallback(() => {
    kioskModeRef.current = false;
    cancelKioskLoop();
    if (kioskIdleTimerRef.current !== null) window.clearTimeout(kioskIdleTimerRef.current);
    kioskIdleTimerRef.current = null;
    setIsKioskMode(false);
    setIsKioskExploring(false);
    setIsAutoplay(false);
    setIsExecutiveTour(false);
    setIsHighlightsTour(false);
  }, [cancelKioskLoop]);

  const enterKioskMode = useCallback(() => {
    kioskModeRef.current = true;
    setIsKioskMode(true);
    setIsKioskExploring(false);
    startExecutiveHighlights();
  }, [startExecutiveHighlights]);

  const markKioskInteraction = useCallback(() => {
    if (!kioskModeRef.current) return;
    cancelKioskLoop();
    setIsKioskExploring(true);
    setIsAutoplay(false);
    setIsExecutiveTour(false);
    setIsHighlightsTour(false);
    if (kioskIdleTimerRef.current !== null) window.clearTimeout(kioskIdleTimerRef.current);
    kioskIdleTimerRef.current = window.setTimeout(() => {
      kioskIdleTimerRef.current = null;
      if (!kioskModeRef.current) return;
      setIsKioskExploring(false);
      startExecutiveHighlights();
    }, 60_000);
  }, [cancelKioskLoop, startExecutiveHighlights]);

  useEffect(() => {
    if (!isKioskMode) return;
    const onActivity = () => markKioskInteraction();
    window.addEventListener('pointerdown', onActivity, true);
    window.addEventListener('keydown', onActivity, true);
    window.addEventListener('wheel', onActivity, {capture: true, passive: true});
    window.addEventListener('touchstart', onActivity, {capture: true, passive: true});
    return () => {
      window.removeEventListener('pointerdown', onActivity, true);
      window.removeEventListener('keydown', onActivity, true);
      window.removeEventListener('wheel', onActivity, true);
      window.removeEventListener('touchstart', onActivity, true);
    };
  }, [isKioskMode, markKioskInteraction]);

  useEffect(() => () => {
    if (kioskIdleTimerRef.current !== null) window.clearTimeout(kioskIdleTimerRef.current);
    cancelKioskLoop();
  }, [cancelKioskLoop]);

  useEffect(() => {
    if (!isExecutiveHighlightsActive) return;
    const stop = EXECUTIVE_HIGHLIGHTS[highlightStopIndex];
    if (!stop || activeMode !== stop.mode) return;
    const shotIndex = STORY_SHOTS[stop.mode].findIndex((shot) => shot.id === stop.shot);
    if (shotIndex >= 0 && activeShotIndex !== shotIndex) applyStoryShot(stop.mode, shotIndex);
  }, [activeMode, activeShotIndex, applyStoryShot, highlightStopIndex, isExecutiveHighlightsActive]);

  // ── Presenter control layer ────────────────────────────────────────────
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isBlackout, setIsBlackout] = useState(false);
  const [brightRoom, setBrightRoom] = useState(false);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const commandPaletteInputRef = useRef<HTMLInputElement | null>(null);
  const commandPaletteReturnFocusRef = useRef<HTMLElement | null>(null);
  const commandPaletteWasOpenRef = useRef(false);
  const [isDisclaimerOpen, setIsDisclaimerOpen] = useState(false);
  const [isAutoplay, setIsAutoplay] = useState(false);
  const [sceneMotionPaused, setSceneMotionPaused] = useState(false);
  useEffect(() => { setSceneMotionPaused(false); }, [activeMode, activeShotIndex]);
  useEffect(()=>{const stop=()=>{setIsAutoplay(false);setIsExecutiveTour(false);setIsHighlightsTour(false);};window.addEventListener('tanga:manual-exploration',stop);return()=>window.removeEventListener('tanga:manual-exploration',stop);},[]);
  useEffect(() => {
    const pauseInBackground = () => {
      if (document.hidden) {
        setIsAutoplay(false);
        if (kioskIdleTimerRef.current !== null) window.clearTimeout(kioskIdleTimerRef.current);
        kioskIdleTimerRef.current = null;
        return;
      }
      if (kioskModeRef.current) markKioskInteraction();
    };
    document.addEventListener('visibilitychange', pauseInBackground);
    return () => document.removeEventListener('visibilitychange', pauseInBackground);
  }, [markKioskInteraction]);
  // Chapter budgets are shared across authored shots, not repeated per shot.
  const [autoplaySec, setAutoplaySec] = useState<60 | 90 | 120>(90);
  const nextChapterMode = STORY_STEPS[activeStoryIndex + 1]?.mode;
  const transitionCardCount = nextChapterMode && INFO_BEFORE[nextChapterMode] ? 1 : 0;
  const shotDwellSec = isExecutiveHighlightsActive
    ? EXECUTIVE_HIGHLIGHTS_SECONDS / EXECUTIVE_HIGHLIGHTS.length
    : isExecutiveTour && activeMode === 'mine_planning'
      ? MINE_TOUR_DWELL[activeShot?.id ?? ''] ?? 10
      : (isExecutiveTour ? TANGA_STORY[activeMode].seconds : autoplaySec) / Math.max(1, activeShots.length + (isExecutiveTour ? 0 : transitionCardCount));
  const [isAutoplayMenuOpen, setIsAutoplayMenuOpen] = useState(false);
  useEffect(() => {
    if (!isCommandPaletteOpen) {
      if (commandPaletteWasOpenRef.current) {
        commandPaletteWasOpenRef.current = false;
        commandPaletteReturnFocusRef.current?.focus();
        commandPaletteReturnFocusRef.current = null;
      }
      return;
    }
    commandPaletteWasOpenRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      commandPaletteInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isCommandPaletteOpen]);
  // Annotation density, cycled with Ctrl+A:
  //   key → authored scene callouts plus the strongest anchored drill intercept
  //   all → the dense data-label view, for detailed questions
  //   off → a clean stage for photography/screenshotting
  // Three tiers rather than a boolean, because the useful density for a
  // presenter mid-narration and for someone interrogating the drilling are
  // not the same, and one label set cannot serve both.
  const [labelDensity, setLabelDensity] = useState<LabelDensity>('key');
  // Presenter layer controls, in the spirit of a GIS layers panel: in Q&A the
  // ask is usually "drop the blocks and show me just the holes", and changing
  // scene is too blunt an answer.
  const [surfaceConceptView, setSurfaceConceptView] = useState(false);
  const [surfaceCompareSplit, setSurfaceCompareSplit] = useState(50);
  const toggleSurfaceConceptView = useCallback(() => {
    setSurfaceConceptView((current) => !current);
  }, []);
  // Preserve the story reveal: establish place and relief before introducing
  // drill evidence. Keep traces available through geology/resource chapters,
  // then hide them again when the story moves into conceptual operations.
  const defaultDrillingVisible = activeMode === 'drillholes' || activeMode === 'subsurface' || activeMode === 'resource';
  useEffect(() => {
    if (activeMode !== 'mine_planning' && surfaceConceptView) {
      setSurfaceConceptView(false);
    }
  }, [activeMode, surfaceConceptView]);
  useEffect(() => {
    if (restoredLayerSettingsRef.current) {
      if (restoredLayerSettingsRef.current === activeMode) restoredLayerSettingsRef.current = null;
      return;
    }
    setLayerSettings(current => ({...current, drilling: {...current.drilling, visible: defaultDrillingVisible}}));
  }, [activeMode, defaultDrillingVisible]);
  const [isLayersOpen, setLayersOpen] = useState(false);
  const [layerQuery, setLayerQuery] = useState('');
  // Slide index. The reference deck keeps a permanent thumbnail rail down the
  // left; this stage is far more panel-heavy than theirs, so the same job is
  // done by an overlay that costs no width until it is asked for.
  const [isIndexOpen, setIndexOpen] = useState(false);
  const sceneIndexDialogRef = useRef<HTMLElement | null>(null);
  const sceneIndexTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sceneIndexWasOpenRef = useRef(false);
  useEffect(() => {
    if (!isIndexOpen) {
      if (sceneIndexWasOpenRef.current) sceneIndexTriggerRef.current?.focus();
      sceneIndexWasOpenRef.current = false;
      return;
    }
    sceneIndexWasOpenRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      sceneIndexDialogRef.current?.querySelector<HTMLButtonElement>('.tanga-deck__index > header button')?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isIndexOpen]);
  const toggleIndex = useCallback(() => setIndexOpen((open) => !open), []);
  const setLayerVisible = useCallback((id: DeckLayerId, visible: boolean) => {
    setLayerSettings((current) => ({...current, [id]: {...current[id], visible}}));
  }, []);
  const setLayerOpacity = useCallback((id: DeckLayerId, opacity: number) => {
    setLayerSettings((current) => ({...current, [id]: {...current[id], opacity}}));
  }, []);
  const resetLayers = useCallback(() => setLayerSettings({...DEFAULT_LAYER_SETTINGS, drilling: {...DEFAULT_LAYER_SETTINGS.drilling, visible: defaultDrillingVisible}}), [defaultDrillingVisible]);
  const filteredDeckLayers = useMemo(() => {
    const query = layerQuery.trim().toLowerCase();
    if (!query) return DECK_LAYERS;
    return DECK_LAYERS.filter((layer) => `${layer.label} ${layer.detail}`.toLowerCase().includes(query));
  }, [layerQuery]);
  // Drives the toolbar dot, so a presenter can see at a glance that something
  // is dialled down before they wonder why the scene looks wrong.
  const layersModified = DECK_LAYERS.some(({id}) => layerSettings[id].visible !== (id === 'drilling' ? defaultDrillingVisible : true) || layerSettings[id].opacity < 1);
  const annotationsOn = labelDensity !== 'off';
  const cycleAnnotations = useCallback(() => {
    setLabelDensity((prev) => (prev === 'key' ? 'all' : prev === 'all' ? 'off' : 'key'));
  }, []);
  useEffect(() => {
    if (!threeVisible) setLayersOpen(false);
  }, [threeVisible]);
  // Derived drill results lifted out of the 3D scene so the deck chrome can
  // quote the same numbers the in-scene labels do.
  const [assayFacts, setAssayFacts] = useState<SceneAssayFacts | null>(null);
  // Top three drill results, shown only where the drilling is actually on
  // screen and only while labels are on, so the panel never contradicts a
  // deliberately clean stage.
  const headlineIntercepts = useMemo(() => {
    if (!assayFacts || labelDensity === 'off') return [];
    if (!INTERCEPT_PANEL_MODES.has(activeMode)) return [];
    return assayFacts.ranked.slice(0, 3);
  }, [assayFacts, labelDensity, activeMode]);

  // Depth extent of the drilled ore, for the vertical scale bracket on the
  // subsurface scenes.
  const depthBracket = useMemo(() => {
    if (!assayFacts || !DEPTH_BRACKET_MODES.has(activeMode)) return null;
    const depth = assayFacts.deepestOreM;
    if (!Number.isFinite(depth) || depth <= 0) return null;
    return {
      label: depth >= 1000 ? `${(depth / 1000).toFixed(1)} km` : `${Math.round(depth)} m`,
      detail: 'ore drilled to',
    } as const;
  }, [assayFacts, activeMode]);
  // Investor inspector — plain-English "why this matters" overlay (Ctrl+I).
  const [isInspectorOpen, setIsInspectorOpen] = useState(false);
  const toggleInspector = useCallback(() => setIsInspectorOpen((prev) => {
    const opening = !prev;
    if (opening) {
      setLayersOpen(false);
      setIsNotesOpen(false);
      setIsShortcutsOpen(false);
      setIsAutoplayMenuOpen(false);
      setIndexOpen(false);
    }
    return opening;
  }), []);
  const toggleLayers = useCallback(() => setLayersOpen((open) => {
    if(activeMode==='metallurgy')return false;
    const opening = !open;
    if (opening) {
      setExploreMode(true);
      setIsInspectorOpen(false);
      setIsNotesOpen(false);
      setIsShortcutsOpen(false);
      setIsAutoplayMenuOpen(false);
      setIndexOpen(false);
    }
    return opening;
  }), [activeMode]);
  // First-run coach marks — a one-time hint so a cold viewer knows the deck is
  // interactive. Dismisses on first navigation and never returns.
  const [showCoach, setShowCoach] = useState(false);
  useEffect(() => {
    try {
      if (!window.localStorage?.getItem('tanga:coachSeen')) {
        const t = window.setTimeout(() => setShowCoach(true), 1400);
        return () => window.clearTimeout(t);
      }
    } catch { /* ignore */ }
  }, []);
  const dismissCoach = useCallback(() => {
    setShowCoach(false);
    try { window.localStorage?.setItem('tanga:coachSeen', '1'); } catch { /* ignore */ }
  }, []);

  // Pending info interstitial (a card shown between two scenes). While set, the
  // scene index does NOT change — one more forward press clears it and advances.
  const [pendingInfo, setPendingInfo] = useState<InfoSlideId | null>(null);

  const handlePrevStory = useCallback(() => {
    // Back out of an info card without leaving the current scene.
    if (pendingInfo) { setPendingInfo(null); return; }
    if (activeShotIndex > 0) { applyStoryShot(activeMode, activeShotIndex - 1); return; }
    goToStoryIndex(activeStoryIndex - 1);
  }, [goToStoryIndex, activeStoryIndex, pendingInfo, activeShotIndex, activeMode, applyStoryShot]);

  const handleNextStory = useCallback(() => {
    if (pendingInfo) { setPendingInfo(null); goToStoryIndex(activeStoryIndex + 1); return; }
    if (activeShotIndex < activeShots.length - 1) { applyStoryShot(activeMode, activeShotIndex + 1); return; }
    const nextMode = STORY_STEPS[activeStoryIndex + 1]?.mode;
    const info = nextMode ? INFO_BEFORE[nextMode] : undefined;
    if (info) { setPendingInfo(info); return; }
    if (!nextMode) { setIsBookendOpen(true); return; }
    goToStoryIndex(activeStoryIndex + 1);
  }, [goToStoryIndex, activeStoryIndex, pendingInfo, activeShotIndex, activeShots.length, activeMode, applyStoryShot]);

  // Explicit manual actions from the presenter — pause autoplay so nothing
  // auto-advances after they take the wheel.
  const handleManualPrev = useCallback(() => { setIsAutoplay(false); setIsExecutiveTour(false); handlePrevStory(); }, [handlePrevStory]);
  const handleManualNext = useCallback(() => { setIsAutoplay(false); setIsExecutiveTour(false); handleNextStory(); }, [handleNextStory]);

  // Back to Cinema from any Inspect state, including chapter inspection (Explore). Leaving Explore reapplies the
  // authored shot, exactly as the evidence drawer's "Return to story" does.
  const returnToCinema = useCallback(() => {
    setIsInspectMode(false);
    if (isExploreMode) {
      setExploreMode(false); setLayersOpen(false);
      setIsAutoplay(false); setIsExecutiveTour(false);
      if (activeMode !== 'subsurface') applyStoryShot(activeMode, activeShotIndex);
    }
  }, [isExploreMode, applyStoryShot, activeMode, activeShotIndex]);
  // The I shortcut: Cinema <-> Inspect, and out of chapter inspection.
  const inspectShortcut = useCallback(() => { if (isExploreMode) returnToCinema(); else toggleInspectMode(); }, [isExploreMode, returnToCinema, toggleInspectMode]);

  const toggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    } else {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  }, []);

  // Keep fullscreen state truthful whether toggled by us, by F11, or by Esc.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  // Live-pitch safety: entering fullscreen force-disarms the always-on wake
  // listener so the room's conversation can't trigger a scene jump.
  useEffect(() => {
    if (isFullscreen && wakeEnabled) setWakeEnabled(false);
  }, [isFullscreen, wakeEnabled]);

  // Let the closing shot hold for its allocated time before stopping.
  useEffect(() => {
    if (!isAutoplay || (threeVisible && threeLoadReport.scene !== 'ready')) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      if (isExecutiveTour) { handleExecutiveAdvance(); return; }
      if (isLastStory) setIsAutoplay(false);
      else handleNextStory();
    }, shotDwellSec * 1000);
    return () => window.clearTimeout(timer);
  }, [isAutoplay, isExecutiveTour, isLastStory, handleNextStory, handleExecutiveAdvance, activeStoryIndex, activeShotIndex, shotDwellSec, threeVisible, threeLoadReport.scene]);

  // Brief establishing orbit after fly-in, then hold for the presenter.
  // User camera interaction cancels it for the rest of this scene visit.
  // Off for reduced-motion, the cover, the globe overview, and 3D scenes.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    if (threeVisible || isCoverScene) return;
    const ORBIT_MODES = new Set<WorkbenchMode>(['project', 'topography', 'accessibility', 'mine_planning', 'drillholes', 'resource', 'metallurgy']);
    if (!ORBIT_MODES.has(activeMode)) return;

    const SETTLE_MS = 3600;   // clear the fly-in (≤2.4s) + a beat before orbiting
    const SPEED = 1.5;        // Brief establishing move, then hold.
    const start=performance.now();
    lastCameraInteractRef.current = start;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if(document.hidden||now-start>6600||lastCameraInteractRef.current>start){cancelAnimationFrame(raf);return;}
      if (now - lastCameraInteractRef.current < SETTLE_MS) return;
      setViewState((cur) => {
        // Strip any leftover flyTo props so the bearing nudge applies instantly
        // (no per-frame transition) — the SETTLE window already cleared the fly-in.
        const {transitionInterpolator, transitionEasing, transitionDuration, ...rest} = cur as any;
        return {...rest, bearing: (((rest.bearing ?? 0) + SPEED * dt) % 360)};
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [activeMode, threeVisible, isCoverScene]);

  // Keep the cue brief and let presenter input dismiss it immediately.
  useEffect(() => {
    if (!actCard) return;
    const dismiss = () => setActCard(null);
    const timer = window.setTimeout(dismiss, 1500);
    window.addEventListener('keydown', dismiss);
    window.addEventListener('pointerdown', dismiss);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', dismiss);
      window.removeEventListener('pointerdown', dismiss);
    };
  }, [actCard]);

  const toggleAutoplay = useCallback(() => setIsAutoplay((prev) => !prev), []);
  const toggleBlackout = useCallback(() => setIsBlackout((prev) => !prev), []);
  const toggleNotes = useCallback(() => setIsNotesOpen((prev) => {
    const opening = !prev;
    if (opening) {
      setLayersOpen(false);
      setIsInspectorOpen(false);
      setIsShortcutsOpen(false);
      setIsAutoplayMenuOpen(false);
      setIndexOpen(false);
    }
    return opening;
  }), []);
  const toggleShortcuts = useCallback(() => setIsShortcutsOpen((prev) => !prev), []);

  // Extended keyboard map — familiar to anyone who's used Keynote/PowerPoint.
  //   ← / → · PageUp / PageDown  → prev / next scene
  //   Home / End                 → first / last
  //   1..9                       → jump to scene N
  //   F                          → fullscreen
  //   B or .                     → blackout
  //   S                          → speaker notes
  //   P or Space                 → play/pause autoplay
  //   ? or /                     → shortcut sheet
  //   Esc                        → close open panels; second Esc exits fullscreen
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key;
      if (key === 'Escape' && isCommandPaletteOpen) {
        event.preventDefault();
        setIsCommandPaletteOpen(false);
        return;
      }
      if (key === 'Escape' && isKioskMode) {
        event.preventDefault();
        exitKioskMode();
        return;
      }
      if (key === 'Escape') {
        if (isBlackout) { event.preventDefault(); setIsBlackout(false); return; }
        if (isIndexOpen) { event.preventDefault(); setIndexOpen(false); return; }
        if (isDisclaimerOpen) { event.preventDefault(); setIsDisclaimerOpen(false); return; }
        if (isShortcutsOpen) { event.preventDefault(); setIsShortcutsOpen(false); return; }
        if (isNotesOpen) { event.preventDefault(); setIsNotesOpen(false); return; }
        if (isLayersOpen) { event.preventDefault(); setLayersOpen(false); return; }
        if (isInspectorOpen) { event.preventDefault(); toggleInspector(); return; }
      }
      if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!isCommandPaletteOpen) {
          commandPaletteReturnFocusRef.current = document.activeElement as HTMLElement | null;
          setCommandText('');
        }
        setIsCommandPaletteOpen(true);
        return;
      }
      const target = event.target as HTMLElement | null;
      // Native form/disclosure controls own arrows and Space while focused.
      // In particular, sample selectors must not advance the presentation.
      if (target && (target.closest('input,textarea,select,button,summary,[role="slider"]') || target.isContentEditable)) return;
      // Ctrl/Cmd + A → toggle annotations (like VRIFY). Everything else with
      // a modifier goes to the browser so we don't fight shortcuts.
      if ((event.ctrlKey || event.metaKey) && (event.key === 'a' || event.key === 'A')) {
        event.preventDefault();
        cycleAnnotations();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === 'i' || event.key === 'I')) {
        event.preventDefault();
        toggleInspector();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      // Navigation
      if (key === 'ArrowRight' || key === 'PageDown') {
        event.preventDefault();
        if (activeStoryIndex === 0 && !coverDismissed) { beginProjectStory(); return; }
        handleManualNext();
        return;
      }
      if (key === 'ArrowLeft' || key === 'PageUp')    { event.preventDefault(); handleManualPrev(); return; }
      if (key === 'Home') { event.preventDefault(); goToStoryIndex(0); return; }
      if (key === 'End')  { event.preventDefault(); goToStoryIndex(STORY_STEPS.length - 1); return; }
      if (/^[1-9]$/.test(key)) {
        const target = Number(key) - 1;
        if (target < STORY_STEPS.length) { event.preventDefault(); goToStoryIndex(target); return; }
      }

      // Presenter modes
      if (key === 'i' || key === 'I') { event.preventDefault(); inspectShortcut(); return; }
      if (key === 'm' || key === 'M') { event.preventDefault(); toggleAmbientSound(); return; }
      if (key === 'f' || key === 'F') { event.preventDefault(); toggleFullscreen(); return; }
      if (key === 'b' || key === 'B' || key === '.') { event.preventDefault(); toggleBlackout(); return; }
      if (key === 's' || key === 'S') { event.preventDefault(); toggleNotes(); return; }
      if (key === 'l' || key === 'L') { event.preventDefault(); toggleLayers(); return; }
      if (key === 'g' || key === 'G') { event.preventDefault(); toggleIndex(); return; }
      if (key === 'p' || key === 'P' || key === ' ') {
        event.preventDefault();
        if (!isKioskMode) toggleAutoplay();
        return;
      }
      if (key === '?' || key === '/') { event.preventDefault(); toggleShortcuts(); return; }

    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleManualNext, handleManualPrev, goToStoryIndex, toggleFullscreen, toggleBlackout, toggleNotes, toggleAutoplay, toggleShortcuts, cycleAnnotations, toggleInspector, inspectShortcut, toggleLayers, toggleIndex, isIndexOpen, isShortcutsOpen, isNotesOpen, isBlackout, isDisclaimerOpen, isCommandPaletteOpen, isLayersOpen, isInspectorOpen, isKioskMode, exitKioskMode, activeStoryIndex, coverDismissed, beginProjectStory]);

  // Presenter remote (second window, same browser): commands in, chapter state out.
  const remoteApiRef = useRef({next: handleManualNext, prev: handleManualPrev, goto: goToStoryIndex, inspect: inspectShortcut});
  remoteApiRef.current = {next: handleManualNext, prev: handleManualPrev, goto: goToStoryIndex, inspect: inspectShortcut};
  const remoteChannelRef = useRef<BroadcastChannel | null>(null);
  const remoteStateRef = useRef<(() => void) | null>(null);
  remoteStateRef.current = () => remoteChannelRef.current?.postMessage({
    type: 'state', index: activeStoryIndex, total: STORY_STEPS.length,
    label: STORY_STEPS[activeStoryIndex]?.label ?? '', act: STORY_ACTS[actIndexForMode(activeMode)]?.numeral ?? '',
  });
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(REMOTE_CHANNEL);
    remoteChannelRef.current = channel;
    channel.onmessage = event => {
      if (!isRemoteCommand(event.data)) return;
      const command = event.data;
      if (command.type === 'next') remoteApiRef.current.next();
      else if (command.type === 'prev') remoteApiRef.current.prev();
      else if (command.type === 'goto') remoteApiRef.current.goto(Math.max(0, Math.min(STORY_STEPS.length - 1, command.index)));
      else if (command.type === 'inspect') remoteApiRef.current.inspect();
      else remoteStateRef.current?.();
    };
    return () => { channel.close(); remoteChannelRef.current = null; };
  }, []);
  useEffect(() => { remoteStateRef.current?.(); }, [activeStoryIndex, activeMode]);


  const getTooltip = useCallback(({object, layer}: any) => {
    if (!object) return null;

    const props = object.properties ?? object;
    const layerId = String(layer?.id ?? '');
    let title = String(props.name ?? props.label ?? props.layer ?? props.highway ?? 'Map feature');
    const rows: string[] = [];

    if (layerId === 'access-route') {
      title = String(props.name ?? ROUTE_TARGETS[routeTarget].label);
      rows.push(`${formatDistance(Number(props.distanceMeters))} by road`);
      rows.push(`${formatDuration(Number(props.durationSeconds))} estimated drive`);
      rows.push(props.source === 'osrm' ? 'OSRM road geometry' : 'Fallback route');
    } else if (layerId.includes('graphite-peer')) {
      title = `#${props.displayRank ?? props.baselineRank} ${props.project ?? 'Graphite project'}`;
      rows.push(`${props.country ?? 'Unknown'} - ${props.owner ?? props.company ?? 'Operator'}`);
      rows.push(`Listed: ${props.listing ?? 'Not in peer summary'}`);
      rows.push(`Reported contained graphite: ${props.reportedContainedBasis ?? props.resource ?? 'Basis not in selected benchmark summary'}`);
      if (props.tgcGrade) rows.push(`TGC: ${props.tgcGrade}`);
      if (props.flakeDistribution) rows.push(`Flake: ${props.flakeDistribution}`);
      rows.push(String(props.sourceLabel ?? 'Peer project source'));
    } else if (layerId.includes('road')) {
      rows.push(`Road class: ${props.highway ?? 'track'}`);
    } else if (layerId.includes('village')) {
      rows.push('Village / settlement context');
    } else if (layerId.includes('power-grid')) {
      rows.push(String(props.type ?? props.detail ?? 'Power grid corridor'));
      if (Number.isFinite(Number(props.distanceKm))) {
        rows.push(`${Number(props.distanceKm).toFixed(1)} km straight-line from project`);
      }
      if (props.detail) rows.push(String(props.detail));
    } else if (layerId.includes('hypothetical-mine')) {
      rows.push(String(props.detail ?? 'Conceptual mining infrastructure'));
      rows.push('Hypothetical layout for presentation only');
    } else if (layerId === 'boundaries') {
      rows.push(String(props.layer ?? 'Project boundary'));
    } else if (layerId === 'vegetation-columns') {
      rows.push('Vegetation sample from local OSM extract');
    }

    return {
      html: [
        `<strong>${escapeHtml(title)}</strong>`,
        ...rows.map((row) => `<span>${escapeHtml(row)}</span>`),
      ].join(''),
      style: {
        background: 'rgba(2, 1, 0, 0.92)',
        border: '1px solid rgba(217, 107, 43, 0.34)',
        borderRadius: '10px',
        boxShadow: '0 18px 42px rgba(0,0,0,0.38)',
        color: '#f5f1eb',
        fontFamily: 'Poppins, Inter, sans-serif',
        fontSize: '12px',
        lineHeight: '1.35',
        maxWidth: '320px',
        padding: '10px 12px',
      },
    };
  }, [routeTarget]);

  return (
    <main
      ref={stageRef}
      className={classNames(
        'tanga-deck',
        !isExploreMode && 'tanga-deck--present',
        threeVisible && 'tanga-deck--three-active',
        sceneTransition.active && 'tanga-deck--transitioning',
        storyHeroVisible && 'tanga-deck--story-hero-active',
        activeMode === 'ranking' && isExploreMode && 'tanga-deck--ranking',
        activeMode === 'comparison' && isExploreMode && 'tanga-deck--comparison',
        activeMode === 'work_completed' && 'tanga-deck--work-completed-story',
        activeMode === 'comparison' && !isExploreMode && 'tanga-deck--decision-story',
        isKioskMode && 'tanga-deck--kiosk',
        isLayersOpen && 'tanga-deck--layers-open',
        isNotesOpen && 'tanga-deck--notes-open',
        isInspectorOpen && 'tanga-deck--inspector-open',
        isCoverScene && 'tanga-deck--cover',
        isCinemaMode && 'tanga-deck--cinema',
        isAutoplay && 'tanga-deck--autoplay',
        brightRoom && 'tanga-deck--bright-room'
      )}
      data-act={MODE_ACT[activeMode]}
      data-mode={activeMode}
      data-kiosk={isKioskMode ? 'true' : undefined}
      data-kiosk-exploring={isKioskExploring || undefined}
      data-map-state={mapStageState}
      data-map-first-idle-ms={threeVisible ? undefined : mapFirstIdleMs ?? undefined}
      data-story-shot={activeShot?.id}
      data-three-state={threeLoadReport.scene}
      data-three-load-ms={threeLoadReport.elapsedMs ?? undefined}
      onWheelCapture={() => { setIsAutoplay(false); setIsExecutiveTour(false); }}
      onPointerDownCapture={event => {
        const target = event.target as Element;
        // Playback controls handle their own state. Cancelling here would run
        // before the button's click and discard the guided route on Pause.
        if (!target.closest('.tanga-deck__autoplay-group')) {
          setIsAutoplay(false);
          setIsExecutiveTour(false);
        }
        if (!target.closest('.tanga-presentation-tools')) {
          const tools = stageRef.current?.querySelector<HTMLDetailsElement>('.tanga-presentation-tools[open]');
          if (tools) tools.open = false;
        }
      }}
      data-testid="tanga-deck-workbench"
    >
      {((activeMode === 'project' && activeShotIndex === 0 && isCinemaMode) || (activeMode === 'comparison' && activeShotIndex !== 1)) && !isExploreMode && !isCoverScene && !storyHeroVisible && <img className="tanga-closing-photo" src="/presentation-assets/tanga-survey-figure-3-aerial.jpg" alt="Survey aerial looking from Tanga hills toward more open lowlands"/>}
      {!isCoverScene && !storyHeroVisible && <TangaScrubber steps={SCRUBBER_STEPS} acts={SCRUBBER_ACTS} active={activeStoryIndex} onSelect={index => { setIsAutoplay(false); goToStoryIndex(index); }}/>}
      {isCinemaMode && <TangaCinemaLayer
        mode={activeMode}
        shot={activeShot?.id}
        step={activeStoryIndex}
        total={STORY_STEPS.length}
        onInspect={toggleInspectMode}
        layers={threeVisible ? layerSettings : undefined}
        onLayerOpacity={setLayerOpacity}
        onBookend={activeMode === 'comparison' && isLastStory ? () => setIsBookendOpen(true) : undefined}
        heroNote={activeMode === 'work_completed'
          ? `${selectedWorkMilestone.date} · ${selectedWorkMilestone.source}`
          : activeMode === 'project' && activeShotIndex === 0
            ? 'Sakariya Mines and Minerals · Survey aerial'
          : activeMode === 'accessibility' && routeTarget === 'port'
            ? `Mapped road ${routeProfile.distanceLabel} · ${routeProfile.source === 'osrm' ? 'road geometry' : 'indicative route'}`
            : activeMode === 'drillholes'
              ? `Drillholes shown at ${DRILLHOLE_DEPTH_SCALE}× vertical scale`
              : undefined}
        chapter={STORY_STEPS[activeStoryIndex]}
        film={CINEMA_FILMS[activeMode]}
        onAct={activeMode === 'comparison' ? actIndex => { const index = STORY_STEPS.findIndex(step => MODE_ACT[step.mode] === STORY_ACTS[actIndex]?.id); if (index >= 0) { setIsAutoplay(false); goToStoryIndex(index); } } : undefined}
        next={activeShotIndex < activeShots.length - 1
          ? {
              act: `${String(activeShotIndex + 2).padStart(2, '0')} / ${String(activeShots.length).padStart(2, '0')}`,
              label: activeShots[activeShotIndex + 1]?.label ?? 'Next view',
              onGo: handleManualNext,
            }
          : activeStoryIndex < STORY_STEPS.length - 1
            ? {...STORY_STEPS[activeStoryIndex + 1], onGo: handleManualNext}
            : undefined}
      />}
      {!isCoverScene && !storyHeroVisible && <TangaCinematicChrome key={`chrome-${activeMode}`} root={stageRef} mode={activeMode} view={`${activeMode}/${activeShotIndex}`}/>}
      <DeckHoverGuide mode={activeMode}/>
      <EvidenceReplay mode={activeMode} ready={threeLoadReport.scene==='ready'} navigate={mode=>{setIsAutoplay(false);void activateMode(mode);}}/>
      <div ref={deckStageRef} className="tanga-deck__deck-stage" aria-hidden={threeVisible}>
        {webglAvailable && <DeckGL
          // DeckGL can mount while the intro/layout gate is still settling and
          // retain its 300×150 fallback viewport even after the host fills the
          // screen. Feed its measured stage dimensions so the child Map view,
          // basemap tiles, and deck layers share the real presentation size.
          width={stageSize.width || '100%'}
          height={stageSize.height || '100%'}
          viewState={(isCoverScene ? COVER_COAST_VIEW : viewState) as any}
          controller={!threeVisible}
          layers={threeVisible ? [] : layers}
          effects={threeVisible ? [] : [TANGA_LIGHTING]}
          useDevicePixels={1}
          onError={(error: Error) => handleMapError({error: error?.message ? error : new Error('webgl unavailable')})}
          onViewStateChange={({viewState: nextViewState, interactionState}: any) => {
            const userGesture = Boolean(
              interactionState
              && (interactionState.isDragging || interactionState.isPanning || interactionState.isZooming || interactionState.isRotating)
            );
            // A real user gesture cancels the establishing orbit and always
            // wins over an in-flight camera move.
            if (userGesture) {
              setIsAutoplay(false);
              lastCameraInteractRef.current = performance.now();
              flightUntilRef.current = 0;
              setViewState(nextViewState as DeckViewState);
              return;
            }
            // Otherwise this is deck echoing its own interpolated fly-to. Writing
            // it back strips the transition props and CANCELS the flight (this
            // silently broke every camera move in production builds), so ignore
            // it until the flight window closes.
            if (interactionState?.inTransition || performance.now() < flightUntilRef.current) return;
            setViewState(nextViewState as DeckViewState);
          }}
          onClick={handleDeckClick}
          getTooltip={getTooltip}
        >
          <Map
            ref={mapRef}
            mapStyle={mapStyle as any}
            attributionControl={false}
            maxPitch={85}
            onLoad={handleMapLoad}
            onError={handleMapError}
            onStyleData={disableNativeTerrain}
            renderWorldCopies={false}
          />
        </DeckGL>}
      </div>

      {threeSceneRequested && (
        <TangaThreeGeologyScene
          key={`${threeMode}:${threeSceneRevision}`}
          visible={threeVisible}
          mode={threeMode}
          metallurgyShot={activeMode === 'metallurgy' ? activeShot?.id : undefined}
          resourceFocus={resourceFocus}
          rotationKey={0}
          cameraDropKey={0}
          cameraCommand={threeCameraCommand}
          recoveryView={threeSceneRecoveryView}
          onRecoveryViewChange={setThreeSceneRecoveryView}
          assetQuality={assetQuality}
          onLoadState={handleThreeLoadState}
          onRetry={() => { setThreeCameraCommand(null); setThreeLoadReport(DEFAULT_THREE_LOAD_REPORT); setThreeSceneRevision((revision) => revision + 1); }}
          selectedGeologyUnit={selectedGeologyUnit?.title}
          hiddenGeologyUnits={hiddenGeologyUnits}
          onSelectGeologyUnit={setSelectedGeologyUnit}
          resourceToolsMount={resourceToolsMount}
          terrainToolsMount={terrainToolsMount}
          onGeologyLegendMount={setGeologyLegendMount}
          labelDensity={labelDensity}
          layerSettings={layerSettings}
          onLayerOpacity={setLayerOpacity}
          pitGradeFocus={pitGradeFocus}
          pitBlocksFocus={activeMode==='mine_planning'&&['pit-blocks','north-pit','south-pit'].includes(activeShot?.id??'')}
          opsBridge={opsBridgeRef.current}
          terrainCompare={{enabled: surfaceConceptView, split: surfaceCompareSplit}}
          onTerrainCompareSplit={setSurfaceCompareSplit}
          inspectionMode={isExploreMode}
          cinematic={isCinemaMode}
          onCinemaHotspot={isCinemaMode ? openCinemaHotspot : undefined}
          onInspectEvidence={()=>{setIsAutoplay(false);setIsExecutiveTour(false);}}
          onSiteFacilities={setAvailableMineFacilities}
          onAssayFacts={setAssayFacts}
          motionPaused={sceneMotionPaused}
          onMotionPausedChange={setSceneMotionPaused}
        />
      )}

      {threeVisible && !(activeMode === 'drillholes' && threeLoadReport.terrain === 'ready' && !isCinemaMode) && (threeLoadReport.scene === 'loading' || threeLoadReport.scene === 'error') && STATIC_SCENE_FALLBACKS[activeMode] && (
        <figure className={`tanga-deck__static-scene-fallback${threeLoadReport.scene === 'loading' ? ' is-loading' : ''}`} aria-label={`${MODE_LABELS[activeMode]} static scene preview`} aria-live="polite">
          <img src={STATIC_SCENE_FALLBACKS[activeMode]!.src} alt={STATIC_SCENE_FALLBACKS[activeMode]!.alt} />
          <figcaption>
            {STATIC_SCENE_FALLBACKS[activeMode]!.note}
            <span aria-hidden="true">·</span>
            {threeLoadReport.scene === 'loading'
              ? threeLoadReport.message || 'Preparing interactive 3D'
              : '3D unavailable'}
          </figcaption>
        </figure>
      )}

      {!threeVisible && !isCoverScene && mapLoadState !== 'ready' && activeMode !== 'work_completed' && STATIC_MAP_FALLBACKS[activeMode] && (
        <figure className={`tanga-deck__static-map-fallback is-${STATIC_MAP_FALLBACKS[activeMode]!.fit ?? 'contain'}`} aria-label={`${MODE_LABELS[activeMode]} static map reference`} aria-live="polite">
          <img src={STATIC_MAP_FALLBACKS[activeMode]!.src} alt={STATIC_MAP_FALLBACKS[activeMode]!.alt} />
          <figcaption>{STATIC_MAP_FALLBACKS[activeMode]!.note} <span>·</span> {mapLoadState === 'error' ? 'The interactive map is retrying' : 'Preparing the interactive map'}</figcaption>
        </figure>
      )}

      <div className="tanga-deck__shade" />

      {isKioskMode && (
        <aside className="tanga-kiosk-cue" aria-label="Exhibition mode">
          <div className="tanga-kiosk-cue__message" role="status">
            <strong>{isKioskExploring ? 'Explore freely' : 'Touch or click to explore'}</strong>
            <small>{isKioskExploring ? 'The story restarts after 60 seconds without interaction.' : 'Guided project tour playing'}</small>
          </div>
          <button type="button" onClick={exitKioskMode} aria-keyshortcuts="Escape">Exit booth</button>
        </aside>
      )}

      {/* HUD command-center frame: viewport-corner reticles + edge vignette.
          Pure decoration, non-interactive. Styled in hud.css (Phase 3). */}
      {/* Geolibre-style starfield behind the globe (CSS-gated to the globe
          overview scenes; screen-blended so it only shows in the dark space). */}
      <div className="tanga-starfield" aria-hidden="true" />

      {/* Geospatial locator instrument (geolibre-style): a stylised globe with a
          pulsing Tanga marker + live lat/lon/zoom readout. Map scenes only. */}
      {!threeVisible && !isCoverScene && (
        <div className="tanga-deck__locator">
          <svg className="tanga-deck__locator-globe" viewBox="0 0 60 60" aria-hidden="true">
            <defs>
              <radialGradient id="loc-ocean" cx="38%" cy="34%" r="75%">
                <stop offset="0" stopColor="#17364e" /><stop offset="1" stopColor="#071320" />
              </radialGradient>
            </defs>
            <circle cx="30" cy="30" r="26" fill="url(#loc-ocean)" stroke="rgba(94,234,212,.4)" strokeWidth="1" />
            <ellipse cx="30" cy="30" rx="26" ry="10" fill="none" stroke="rgba(148,197,255,.18)" strokeWidth=".6" />
            <ellipse cx="30" cy="30" rx="26" ry="19" fill="none" stroke="rgba(148,197,255,.12)" strokeWidth=".6" />
            <ellipse cx="30" cy="30" rx="10" ry="26" fill="none" stroke="rgba(148,197,255,.13)" strokeWidth=".6" />
            <line x1="4" y1="30" x2="56" y2="30" stroke="rgba(148,197,255,.15)" strokeWidth=".6" />
            <circle className="tanga-deck__locator-pulse" cx="38" cy="34" r="3" fill="rgba(94,234,212,.55)" />
            <circle cx="38" cy="34" r="2" fill="#5eead4" stroke="#ffffff" strokeWidth=".7" />
          </svg>
          <div className="tanga-deck__locator-readout" aria-label="Map position">
            <span>{Math.abs(viewState.latitude).toFixed(2)}°{viewState.latitude >= 0 ? 'N' : 'S'}</span>
            <span>{Math.abs(viewState.longitude).toFixed(2)}°{viewState.longitude >= 0 ? 'E' : 'W'}</span>
            <span>Z{viewState.zoom.toFixed(1)}</span>
          </div>
        </div>
      )}

      <div className="hud-frame" aria-hidden="true" />

      {/* Info interstitial — an editorial data card shown between scenes. */}
      {pendingInfo && (
        <TangaInfoSlide key={pendingInfo} id={pendingInfo} onContinue={handleManualNext} />
      )}

      {/* Subtle scene-change flash — keyed to activeMode so it re-mounts and
          fades out each transition, giving every scene a clean "arrival". */}
      <div key={`flash-${activeMode}`} className="tanga-deck__scene-flash" aria-hidden="true" />

      <TangaStoryVideoHero
        visible={storyHeroVisible}
        videoSrc="/api/assets/media/tanga-google-earth-intro-corrected-preview.mp4?v=story-hero-opt-1080-20260819"
        posterSrc={`${assetUrl('/media/tanga-first-slide-story-poster.jpg')}?v=story-hero-20260625`}
        onComplete={completeStoryHero}
        onShowRanking={dismissStoryHero}
        onSkip={dismissStoryHero}
        onError={() => setStoryHeroState('error')}
      />

      {sceneTransition.active && crossesEngines(sceneTransition.fromMode, sceneTransition.toMode) && <TangaHexWipe wipeKey={sceneTransition.key} durationMs={HEX_WIPE_MS}/>}
      {isBookendOpen && <TangaFlakeFlight direction="close" durationMs={6000} onDone={closeBookend}/>}
      {sceneTransition.active && (
        <div
          key={sceneTransition.key}
          className={classNames(
            'tanga-deck__portal-transition',
            sceneTransition.target === 'model' ? 'is-model' : 'is-map',
            `is-${sceneTransition.direction}`,
            `is-travel-${sceneTransition.travel}`
          )}
          aria-hidden="true"
        >
          <span />
          <i />
          <em />
          <div className="tanga-deck__portal-copy">
            <small>{sceneTransition.direction === 'forward' ? 'Next scene' : sceneTransition.direction === 'back' ? 'Previous scene' : 'Scene jump'}</small>
            <strong>{sceneTransition.label}</strong>
            <p>{sceneTransition.detail}</p>
          </div>
        </div>
      )}

      {annotationsOn && !threeVisible && !showCover && projectedSceneCallouts.length > 0 && !(activeMode === 'ranking' && selectedPeerProject) && (
        <section className="tanga-deck__callout-layer" aria-label="Scene callouts">
          <svg className="tanga-deck__leader-svg" viewBox={`0 0 ${stageSize.width} ${stageSize.height}`} aria-hidden="true">
            {projectedSceneCallouts.map((callout) => callout.anchorPixelX !== null && callout.anchorPixelY !== null && (
              <g key={`leader-${callout.id}`} data-callout-id={callout.id} data-anchor-space={callout.anchor?.space ?? 'screen'}>
                <line
                  data-callout-leader={callout.id}
                  x1={callout.anchorPixelX}
                  y1={callout.anchorPixelY}
                  x2={callout.boxPixelX}
                  y2={callout.boxPixelY}
                  style={{color: callout.tone, stroke: callout.tone}}
                />
                <circle
                  data-callout-anchor={callout.id}
                  cx={callout.anchorPixelX}
                  cy={callout.anchorPixelY}
                  r="4"
                  style={{color: callout.tone, fill: callout.tone, stroke: '#ffffff'}}
                />
              </g>
            ))}
          </svg>
          {projectedSceneCallouts.map((callout, index) => (
            <div
              key={callout.id}
              data-callout-id={callout.id}
              data-anchor-space={callout.anchor?.space ?? 'screen'}
              className={classNames('tanga-deck__callout', `is-${callout.side ?? 'right'}`)}
              style={{
                '--callout-x': `${callout.boxPixelX}px`,
                '--callout-y': `${callout.boxPixelY}px`,
                '--callout-tone': callout.tone,
                '--reveal-i': index,
              } as any}
            >
              <span>{callout.label}</span>
              <strong>{callout.detail}</strong>
            </div>
          ))}
        </section>
      )}

      {/* Peer projects labelled on the globe, cross-highlighted with the
          ranking table. Without these the slide asserted a "global peer field"
          beside a globe showing nothing but unlabelled dots. */}
      {annotationsOn && !threeVisible && !showCover && peerGlobeLabels.length > 0 && (
        <section className="tanga-deck__peer-labels" aria-label="Peer projects on the globe">
          {peerGlobeLabels.map(label=><button key={`peer-pin-${label.key}`} type="button" className={`tanga-peer-pin ${label.isTanga?'is-tanga':''} ${label.active?'is-active':''}`} style={{left:label.pinPixelX,top:label.pinPixelY}} aria-label={`Select ${label.project.project} deposit`} title={`#${label.project.displayRank} ${label.project.project} · ${label.project.country}`} aria-pressed={label.active} onPointerDown={markUiInteraction} onClick={event=>{event.stopPropagation();selectPeerProject(label.project);}}>{label.project.displayRank}</button>)}
          <svg className="tanga-deck__leader-svg tanga-deck__leader-svg--pin" viewBox={`0 0 ${stageSize.width} ${stageSize.height}`} aria-hidden="true">
            {peerGlobeLabels.map(label=><g key={`peer-anchor-${label.key}`}><line x1={label.anchorPixelX} y1={label.anchorPixelY} x2={label.pinPixelX} y2={label.pinPixelY} stroke={label.isTanga?'#edb27a':'#b1c2c9'} strokeWidth="1" opacity=".75"/><circle cx={label.anchorPixelX} cy={label.anchorPixelY} r="2" fill={label.isTanga?'#edb27a':'#e4e9e8'}/></g>)}
            {safeMapChrome.peers.map((label) => (
              <g key={`peer-leader-${label.key}`}>
                <line
                  x1={label.anchorPixelX}
                  y1={label.anchorPixelY}
                  x2={label.boxPixelX}
                  y2={label.boxPixelY}
                  style={{stroke: label.isTanga ? '#f0b64a' : '#8fb4d6', opacity: label.active ? 0.95 : 0.4}}
                />
                <circle
                  cx={label.anchorPixelX}
                  cy={label.anchorPixelY}
                  r={label.isTanga || label.active ? 4.5 : 3}
                  style={{fill: label.isTanga ? '#f0b64a' : '#8fb4d6', stroke: '#ffffff', opacity: label.active ? 1 : 0.75}}
                />
              </g>
            ))}
          </svg>
          {safeMapChrome.peers.map((label, index) => (
            <button
              type="button"
              key={label.key}
              className={classNames(
                'tanga-deck__pin-label',
                'tanga-deck__peer-label',
                label.isTanga && 'is-tanga',
                label.active && 'is-active'
              )}
              style={{
                '--pin-x': `${label.boxPixelX}px`,
                '--pin-y': `${label.boxPixelY}px`,
                '--pin-tone': label.isTanga ? '#f0b64a' : '#8fb4d6',
                '--reveal-i': index,
              } as any}
              title={`Fly to ${label.project.project}`}
              onPointerDown={markUiInteraction}
              onPointerEnter={() => setHoveredPeerKey(label.key)}
              onPointerLeave={() => setHoveredPeerKey('')}
              onFocus={() => setHoveredPeerKey(label.key)}
              onBlur={() => setHoveredPeerKey('')}
              onClick={(event) => {
                event.stopPropagation();
                selectPeerProject(label.project);
              }}
            >
              {label.text}
            </button>
          ))}
        </section>
      )}

      {annotationsOn && !threeVisible && !showCover && safeMapChrome.places.length > 0 && (
        <section className="tanga-deck__map-labels" aria-label="Map place labels">
          <svg className="tanga-deck__leader-svg tanga-deck__leader-svg--pin" viewBox={`0 0 ${stageSize.width} ${stageSize.height}`} aria-hidden="true">
            {safeMapChrome.places.map((label) => label.anchorPixelX !== null && label.anchorPixelY !== null && (
              <g key={`pin-leader-${label.id}`}>
                <line x1={label.anchorPixelX} y1={label.anchorPixelY} x2={label.boxPixelX} y2={label.boxPixelY} style={{color: label.tone, stroke: label.tone}} />
                <circle cx={label.anchorPixelX} cy={label.anchorPixelY} r="3" style={{color: label.tone, fill: label.tone, stroke: '#ffffff'}} />
              </g>
            ))}
          </svg>
          {safeMapChrome.places.map((label, index) => (
            <div
              key={label.id}
              className="tanga-deck__pin-label"
              onClick={isCinemaMode ? () => openCinemaHotspot() : undefined}
              style={{'--pin-x': `${label.boxPixelX}px`, '--pin-y': `${label.boxPixelY}px`, '--pin-tone': label.tone, '--reveal-i': index} as any}
            >
              {label.text}
            </div>
          ))}
        </section>
      )}

      {/* Headline drill results. The single most persuasive fact in the
          project is an 84m intercept at ~8% TGC starting near surface, and it
          had no home in the deck before this. Shown only on the scenes where
          the drilling itself is on screen, so it reads as a caption on the
          geometry rather than a permanent scoreboard. */}
      {headlineIntercepts.length > 0 && (
        <section className="tanga-deck__intercepts" aria-label="Headline drill intercepts">
          <div className="tanga-deck__intercepts-head">
            <span>Best intercepts</span>
            <strong>
              {assayFacts?.interceptCount} above {assayFacts?.cutoffLabel} · {assayFacts?.holeCount} holes
            </strong>
          </div>
          <ol>
            {headlineIntercepts.map((intercept) => {
              const {headline, sub} = formatIntercept(intercept);
              return (
                <li key={`${intercept.holeId}-${intercept.fromM}`}>
                  <i style={{backgroundColor: interceptTone(intercept.gradePct)}} aria-hidden="true" />
                  <span>
                    <strong>{headline}</strong>
                    <small>{sub}</small>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Vertical depth bracket. A horizontal scale bar says nothing about how
          deep the system goes, which is the first thing anyone asks of a
          subsurface view. Reads the deepest reportable intercept, so it
          describes the ore rather than the arbitrary extent of the model box.
          Deliberately a sibling of the geo-overlay, not a child: that overlay
          is faded out on the 3D scenes, which are exactly the scenes where
          this bracket has to be readable. */}
      {depthBracket && (
        <div
          className="tanga-deck__depth-scale"
          aria-label={`Ore drilled to ${depthBracket.label} below collar`}
        >
          <i aria-hidden="true" />
          <span>
            <em>{depthBracket.label}</em>
            <small>{depthBracket.detail}</small>
          </span>
        </div>
      )}

      <section className="tanga-deck__geo-overlay" aria-label="Map legend compass and scale">
        <div className="tanga-deck__compass tanga-compass" aria-label={`Bearing ${Math.round(compassBearing)} degrees`}>
          <div className="tanga-compass__rose" style={{transform: `rotate(${-compassBearing}deg)`}}>
            <i className="tanga-compass__arrow" />
            <span className="tanga-compass__n">N</span>
          </div>
          <small className="tanga-compass__deg">{Math.round(compassBearing)}°</small>
        </div>

        <div className="tanga-deck__legend">
          <div className="tanga-deck__legend-head">
            <span>Data Legend</span>
            <strong>{MODE_LABELS[activeMode]}</strong>
          </div>
          <ol>
            {legendItems.map((item) => (
              <li key={`${item.label}-${item.detail}`}>
                <i style={{backgroundColor: item.tone, boxShadow: `0 0 18px ${item.tone}`}} />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                </span>
              </li>
            ))}
          </ol>
        </div>

        <div className="tanga-deck__scale">
          <div>
            <span style={{width: `${scale.width}px`}} />
            <em>{scale.label}</em>
          </div>
          <small>{scale.detail}</small>
        </div>

      </section>

      {/* Story-rail removed — the pager scene-dots + labels below now cover
          navigation. Kept the STORY_STEPS constant in place; it drives the
          pager, keyboard shortcuts, autoplay, and speaker notes. */}

      {activeDataTable && (
        <aside key={`data-${activeMode}`} className={classNames('tanga-deck__data-panel', `is-${activeMode}`)} aria-label={activeDataTable.title}>
          <div className="tanga-deck__data-panel-head">
            <span className="tanga-deck__data-panel-eyebrow">Source data</span>
            <strong className="tanga-deck__data-panel-title">{activeDataTable.title}</strong>
            <small className="tanga-deck__data-panel-source">{activeDataTable.source}</small>
          </div>
          <table className="tanga-deck__data-table">
            <thead>
              <tr>
                {activeDataTable.columns.map((col, index) => (
                  <th key={col} className={index === 0 ? 'is-label' : 'is-num'}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(() => {
                // Compute max of the second column (numeric) for the inline bar chart.
                const numericMax = activeDataTable.rows.reduce((max, row) => {
                  if (row.group || !row.cells) return max;
                  const n = parseFloat(row.cells[1] ?? '');
                  return Number.isFinite(n) && n > max ? n : max;
                }, 0);
                return activeDataTable.rows.map((row, index) => {
                  if (row.group) {
                    return (
                      <tr key={`group-${index}`} className="is-group">
                        <td colSpan={activeDataTable.columns.length}>{row.group}</td>
                      </tr>
                    );
                  }
                  const n = parseFloat(row.cells?.[1] ?? '');
                  const barPct = numericMax > 0 && Number.isFinite(n) ? Math.round((n / numericMax) * 100) : 0;
                  return (
                    <tr
                      key={`row-${index}`}
                      className={row.emphasis ? 'is-emphasis' : undefined}
                      style={{'--bar': barPct} as any}
                    >
                      {row.cells?.map((cell, cellIndex) => (
                        <td key={cellIndex} className={cellIndex === 0 ? 'is-label' : 'is-num'}>
                          {cellIndex > 0 && /\d/.test(cell) ? <CountUp value={cell} duration={900} /> : cell}
                        </td>
                      ))}
                    </tr>
                  );
                });
              })()}
            </tbody>
          </table>
        </aside>
      )}

      {/* Key-insight chips for scenes without a source-data table — keeps the
          top-left zone purposeful across the whole deck. */}
      {!activeDataTable && insightFacts.length > 0 && !isCoverScene && !isClosingScene && (
        <aside key={`insight-${activeMode}`} className="tanga-deck__insight-panel" aria-label="Key facts">
          <span className="tanga-deck__insight-eyebrow">{STORY_STEPS[activeStoryIndex]?.label ?? MODE_LABELS[activeMode]}</span>
          <ul className="tanga-deck__insight-list">
            {insightFacts.map((fact) => (
              <li key={`${fact.label}-${fact.value}`}>
                <span className="tanga-deck__insight-label">{fact.label}</span>
                <strong className="tanga-deck__insight-value">{fact.value}</strong>
              </li>
            ))}
          </ul>
        </aside>
      )}

      {/* First-run coach marks — one-time interactive hint. */}
      {showCoach && !showCover && !isAutoplayMenuOpen && !isNotesOpen && !isLayersOpen && !isAutoplay && (
        <button type="button" className="tanga-deck__coach" onClick={dismissCoach} aria-label="Dismiss navigation hint">
          <span className="tanga-deck__coach-keys">
            <kbd>&larr;</kbd><kbd>&rarr;</kbd>
          </span>
          <span className="tanga-deck__coach-copy">
            <strong>This deck is interactive</strong>
            <small>Use the arrow keys or the bar below to move through the story. Press <kbd>?</kbd> for all shortcuts.</small>
          </span>
          <span className="tanga-deck__coach-dismiss">Got it</span>
        </button>
      )}

      {/* Guided narration caption — during autoplay the deck reads itself
          like a self-running pitch (great for a lobby / booth screen). */}
      {isAutoplay && !isCoverScene && (!isClosingScene || isExecutiveTour) && (
        <div className="tanga-deck__narration" role="status" aria-live="polite">
          <span className="tanga-deck__narration-eyebrow">{isExecutiveTour ? `${isExecutiveHighlightsActive ? `Executive highlights ${highlightStopIndex + 1}/${EXECUTIVE_HIGHLIGHTS.length}` : 'Full story'} · ${STORY_STEPS[activeStoryIndex]?.label ?? MODE_LABELS[activeMode]}` : STORY_STEPS[activeStoryIndex]?.label ?? MODE_LABELS[activeMode]}</span>
          <p key={activeMode}>{CHAPTER_GUIDANCE[activeMode].bridge}</p>
        </div>
      )}

      {/* Investor inspector (Ctrl+I) — plain-English "why this matters". */}
      {isInspectorOpen && !isCoverScene && (
        <aside className="tanga-deck__inspector" aria-label="Why this matters">
          <div className="tanga-deck__inspector-head">
            <span>Why this matters</span>
            <button type="button" onClick={toggleInspector} aria-label="Close inspector"><X size={14} strokeWidth={2.2} /></button>
          </div>
          <strong className="tanga-deck__inspector-headline">{MODE_INVESTOR_ANGLE[activeMode].headline}</strong>
          <ul className="tanga-deck__inspector-points">
            {MODE_INVESTOR_ANGLE[activeMode].points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </aside>
      )}

      {/* Cover card — animated brand intro on the first scene. */}
      {isCoverScene && (
        <div className="tanga-deck__cover" role="dialog" aria-label="Presentation cover">
          <img className="tanga-opening-photo" src="/presentation-assets/tanga-survey-figure-3-aerial.jpg" alt="Survey aerial looking from Tanga hills toward more open lowlands" fetchPriority="high"/>
          <div className="tanga-deck__cover-inner">
            <span className="tanga-deck__cover-eyebrow">Sakariya Mines &amp; Minerals · Investor Presentation</span>
            <h1 className="tanga-deck__cover-title">Tanga Graphite</h1>
            <p className="tanga-deck__cover-sub">Explore the Tanga project through its surveyed terrain, drilling, geological interpretation, reported resource, testwork and the questions that shape the next study stage.</p>
            <button type="button" className="tanga-deck__cover-cta" onClick={beginProjectStory}>
              Locate the project <ChevronRight size={18} strokeWidth={2.4} />
            </button>
            <span className="tanga-deck__cover-hint">Press &rarr; or click to begin</span>
          </div>
        </div>
      )}

      {actCard && (
        <section
          className="tanga-deck__act-card"
          style={{'--act-theme': actCard.theme} as any}
          role="status"
          aria-live="polite"
          aria-label={`Act ${actCard.numeral}: ${actCard.label}`}
        >
          <div className="tanga-deck__act-card-inner">
            <strong className="tanga-deck__act-card-label">{actCard.label}</strong>
            <p className="tanga-deck__act-card-thesis">{actCard.thesis}</p>
          </div>
        </section>
      )}

      {isNotesOpen && (
        <aside className="tanga-deck__notes" role="complementary" aria-label="Speaker notes">
          <div className="tanga-deck__notes-head">
            <span className="tanga-deck__notes-eyebrow">
              Presenter · Scene {activeStoryIndex + 1}/{STORY_STEPS.length}
              <em className="tanga-deck__notes-timer" title="Elapsed since deck opened">{fmtElapsed(elapsedMs)}</em>
            </span>
            <strong className="tanga-deck__notes-title">{STORY_STEPS[activeStoryIndex]?.label}</strong>
            <small className="tanga-deck__notes-beat">{autoplaySec}s chapter budget · orient → evidence → transition</small>
          </div>
          <p className="tanga-deck__notes-script">{CHAPTER_GUIDANCE[activeMode].focus}</p>
          {CHAPTER_GUIDANCE[activeMode].bridge && (
            <div className="tanga-deck__notes-block">
              <span className="tanga-deck__notes-label">Bridge to the next chapter</span>
              <p>{CHAPTER_GUIDANCE[activeMode].bridge}</p>
            </div>
          )}
          {nextStep && (
            <div className="tanga-deck__notes-next">
              <span className="tanga-deck__notes-label">Next up</span>
              <strong>{nextStep.label}</strong>
              <small>{CHAPTER_GUIDANCE[nextStep.mode].focus}</small>
            </div>
          )}
          <button
            type="button"
            className="tanga-deck__notes-close"
            onClick={toggleNotes}
            aria-label="Close speaker notes"
          >
            <X size={16} strokeWidth={2.2} />
          </button>
        </aside>
      )}

      {!isCoverScene && !isClosingScene && (
        <header key={`heading-${activeMode}`} className="tanga-deck__chapter-title">
          <small>CHAPTER {String(activeStoryIndex + 1).padStart(2, '0')}</small>
          <h1>{STORY_STEPS[activeStoryIndex]?.label}</h1>
          {!isExploreMode && !['work_completed','ranking','metallurgy','subsurface'].includes(activeMode) && <p className="tanga-shot-caption">{activeShot?.detail}</p>}
          {(activeMode === 'mine_planning' || activeMode === 'metallurgy') && <span className="tanga-concept-caption">Conceptual study</span>}
        </header>
      )}
      {(activeMode === 'mine_planning' || activeMode === 'metallurgy') && (
        <p className="tanga-deck__planning-note">Conceptual study visual · not an engineered or permitted design</p>
      )}
      <nav className="tanga-deck__pager" aria-label="Deck navigation">
        <span className="tanga-deck__pager-divider" aria-hidden="true" />
        <div className="tanga-deck__autoplay-group">
          <details className="tanga-tour-picker" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary>Tours</summary>
            <div className="tanga-tour-picker__options" onClick={event => {
              if (!(event.target as Element).closest('button')) return;
              const menu = event.currentTarget.closest('details');
              if (menu) {
                menu.open = false;
                menu.querySelector('summary')?.focus();
              }
            }}>
              <button
                type="button"
                className={classNames('tanga-deck__executive-tour', 'tanga-deck__executive-tour--kiosk', isKioskMode && 'is-active')}
                onClick={isKioskMode ? exitKioskMode : enterKioskMode}
                aria-label={isKioskMode ? 'Exit booth presentation mode' : 'Start booth presentation mode'}
                title={isKioskMode ? 'Exit booth mode · Escape' : 'Loop the authored investor highlights; interaction pauses for exploration'}
              >
                {isKioskMode ? 'Exit booth' : 'Booth mode'}
              </button>
              <button type="button" className="tanga-deck__executive-tour" onClick={startExecutiveTour} aria-label="Start the complete guided project story" title={`Full guided story · ${Math.floor(EXECUTIVE_STORY_SECONDS / 60)} min ${EXECUTIVE_STORY_SECONDS % 60} sec · 12 chapters`}>Full story · {Math.floor(EXECUTIVE_STORY_SECONDS / 60)}m {EXECUTIVE_STORY_SECONDS % 60}s</button>
              <button type="button" className="tanga-deck__executive-tour tanga-deck__executive-tour--highlights" onClick={startExecutiveHighlights} aria-label="Start the eight scene executive highlights" title="Eight authored investor views, including mine planning and metallurgy · about 2 minutes after scenes load">Highlights · 2m</button>
            </div>
          </details>
          <button
            type="button"
            className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool tanga-deck__pager-play', activeChapterTourName && !isExecutiveTour && 'tanga-deck__pager-play--named', isAutoplay && 'is-active', isAutoplay && 'is-ticking')}
            style={{'--autoplay-dwell': `${shotDwellSec}s`} as any}
            key={`play-${activeStoryIndex}-${activeShotIndex}-${pendingInfo}-${autoplaySec}`}
            onClick={toggleAutoplay}
            aria-label={isExecutiveTour ? (isAutoplay ? `Pause ${isExecutiveHighlightsActive ? 'executive highlights' : 'full guided story'}` : `Resume ${isExecutiveHighlightsActive ? 'executive highlights' : 'full guided story'}`) : (isAutoplay ? `Pause ${activeChapterTourName ?? 'current chapter playback'}` : `Play ${activeChapterTourName ?? 'current chapter views'}`)}
            aria-pressed={isAutoplay}
            title={isAutoplay ? `Pause ${isExecutiveHighlightsActive ? 'executive highlights' : isExecutiveTour ? 'full story' : activeChapterTourName ?? 'chapter playback'}  (P)` : `${isExecutiveHighlightsActive ? 'Resume executive highlights' : isExecutiveTour ? 'Resume full story' : `Play ${activeChapterTourName ?? 'chapter views'}`}  (P)`}
          >
            {isAutoplay ? <Pause size={16} strokeWidth={2.4} /> : <Play size={16} strokeWidth={2.4} />}
            {!isExecutiveTour && activeChapterTourName && <span className="tanga-deck__pager-play-label">{isAutoplay ? 'Pause' : 'Play'} {activeChapterTourName}</span>}
          </button>
          <button
            type="button"
            className="tanga-deck__pager-btn tanga-deck__pager-speed"
            disabled={isExecutiveTour}
            onClick={() => setIsAutoplayMenuOpen((prev) => !prev)}
            aria-label={isExecutiveHighlightsActive ? `Executive highlights: ${EXECUTIVE_HIGHLIGHTS_SECONDS} seconds total` : `Advanced chapter playback timing: ${isExecutiveTour ? TANGA_STORY[activeMode].seconds : autoplaySec} seconds`}
            aria-haspopup="menu"
            aria-expanded={isAutoplayMenuOpen}
            title={isExecutiveHighlightsActive ? 'Executive highlights use eight 15-second authored holds; scene loading can extend total time' : isExecutiveTour ? 'Full story uses authored chapter timings' : `Advanced chapter autoplay timing · ${autoplaySec}s per chapter — click to change`}
          >
            {isExecutiveHighlightsActive ? `${EXECUTIVE_HIGHLIGHTS_SECONDS}s` : `${isExecutiveTour ? TANGA_STORY[activeMode].seconds : autoplaySec}s`}
          </button>
          {isAutoplayMenuOpen && (
            <div className="tanga-deck__speed-menu" role="menu">
              <div className="tanga-deck__speed-menu-heading" role="presentation">
                <strong>Advanced timing</strong>
                <span>Chapter playback only. The full story uses authored timings.</span>
              </div>
              {([60, 90, 120] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  role="menuitemradio"
                  aria-checked={autoplaySec === sec}
                  className={classNames(autoplaySec === sec && 'is-active')}
                  onClick={() => { setAutoplaySec(sec); setIsAutoplayMenuOpen(false); }}
                >
                  {sec}s / chapter · {STORY_STEPS.length * sec / 60} min
                </button>
              ))}
            </div>
          )}
        </div>
        <details key={activeMode} className="tanga-presentation-tools" onClick={event=>{const target=event.target as Element;if(target.closest('button')&&!target.closest('.tanga-presentation-tools__readiness'))event.currentTarget.open=false;}} onKeyDown={event=>{event.stopPropagation();if(event.key==='Escape')event.currentTarget.open=false;}}>
          <summary aria-label="Presentation tools" title="Presentation tools"><Layers size={16}/><span>Tools</span></summary>
          <div className="tanga-presentation-tools__grid">
        <section className="tanga-tour-mobile" aria-label="Guided presentation">
          <button type="button" onClick={startExecutiveTour}>
            <strong>Start full guided story</strong>
            <span>{Math.floor(EXECUTIVE_STORY_SECONDS / 60)}m {EXECUTIVE_STORY_SECONDS % 60}s · 12 chapters</span>
          </button>
          <button type="button" onClick={startExecutiveHighlights}>
            <strong>Start executive highlights</strong>
            <span>Six authored views · about 90 seconds after scenes load</span>
          </button>
          <label>
            <span>Advanced chapter timing</span>
            <select value={autoplaySec} onChange={(event) => setAutoplaySec(Number(event.target.value) as 60 | 90 | 120)} aria-label="Chapter autoplay duration">
              <option value={60}>60 seconds per chapter</option>
              <option value={90}>90 seconds per chapter</option>
              <option value={120}>120 seconds per chapter</option>
            </select>
          </label>
          <p>Timing applies to chapter playback. The full story follows authored timings.</p>
        </section>
        <button type="button" className="tanga-deck__pager-btn tanga-deck__pager-btn--tool" onClick={copyCurrentView} aria-label="Copy link to this view" title="Copy a link to this chapter and authored view"><Copy size={16} strokeWidth={2.2}/></button>
        <details className="tanga-presentation-tools__readiness">
          <summary><strong>Presenter readiness</strong><span>Current view and fallback check</span></summary>
          <div className="tanga-presentation-tools__readiness-body">
            <p>This reports loader states for the current view. Open other chapters once to check their data; this does not certify offline map coverage.</p>
            <div className={`tanga-presentation-tools__readiness-summary${currentLoaderIssue?' is-issue':currentLoaderPending?' is-pending':' is-clear'}`}>
              <strong>{currentLoaderIssue?'Current view needs attention':currentLoaderPending?'Current view is still loading':'No active loader errors for this view'}</strong>
              <span>{MODE_LABELS[activeMode]} · build {presentationBuild.revision} · {presentationBuild.target}</span>
            </div>
            <ul className="tanga-presentation-tools__readiness-stages" aria-label="Current view loader states">
              {loadStages.map(stage=><li key={stage.id} className={`is-${stage.state}`}><span><i aria-hidden="true"/>{stage.label}</span><strong>{sceneStateText(stage.state)}</strong><small>{stage.detail}</small></li>)}
            </ul>
            <section className="tanga-presentation-tools__asset-check" aria-label="Required chapter data files">
              <div className="tanga-presentation-tools__asset-check-head">
                <div><strong>Chapter data files</strong><span>Same-origin availability for {MODE_LABELS[activeMode]}.</span></div>
                {Boolean(CHAPTER_READINESS_ASSETS[activeMode]?.length)&&<button type="button" onClick={runChapterAssetPreflight} disabled={assetReadinessRunning}>
                  <RotateCw size={13} aria-hidden="true" className={assetReadinessRunning?'is-spinning':''}/>
                  {assetReadinessRunning?'Checking…':'Check files'}
                </button>}
              </div>
              {CHAPTER_READINESS_ASSETS[activeMode]?.length ? <>
                <ul className="tanga-presentation-tools__asset-results" aria-live="polite">
                  {CHAPTER_READINESS_ASSETS[activeMode]!.map(asset=>{
                    const result=assetReadiness?.mode===activeMode?assetReadiness.items.find(item=>item.path===asset.path):undefined;
                    const state=!result?'not-checked':result.ok?'available':asset.required?'missing':'optional-missing';
                    const size=result?.bytes==null?'':result.bytes<1_000_000?` · ${Math.max(1,Math.round(result.bytes/1000))} KB`:` · ${(result.bytes/1_000_000).toFixed(1)} MB`;
                    const detail=!result?'Not checked':result.ok?`HTTP ${result.status}${size}`:result.status?`HTTP ${result.status}`:'Request failed';
                    return <li key={asset.path} className={`is-${state}`}><span>{asset.label}{!asset.required&&<small> · supporting</small>}</span><strong>{detail}</strong></li>;
                  })}
                </ul>
                {assetReadiness?.mode===activeMode&&<p className={`tanga-presentation-tools__asset-summary${assetReadiness.items.some(item=>item.required&&!item.ok)?' is-issue':''}`}>{assetReadiness.items.filter(item=>item.required&&item.ok).length} / {assetReadiness.items.filter(item=>item.required).length} required files available{assetReadiness.items.some(item=>item.required&&!item.ok)?' · missing files need attention':''}. Checked {new Date(assetReadiness.checkedAt).toLocaleTimeString()}.</p>}
                <p>HEAD requests check availability and headers only; model data is not downloaded or decoded. Supporting files can be absent without blocking the chapter. Live map tiles are not included.</p>
              </> : <p>This chapter has no registered standalone model-file check. Its map tiles load for the current extent, and chapter content may load on demand.</p>}
            </section>
            <details className="tanga-presentation-tools__chapter-coverage">
              <summary><strong>Chapter coverage</strong><span>{Object.keys(chapterReadiness).length} / {STORY_STEPS.length} visited</span></summary>
              <button type="button" className="tanga-presentation-tools__chapter-reset" onClick={()=>setChapterReadiness({})}>Clear session checks</button>
              <ol aria-label="Observed chapter loader states">
                {STORY_STEPS.map(step=>{
                  const stages=chapterReadiness[step.mode];
                  const state=chapterReadinessText(stages);
                  return <li key={step.mode} className={`is-${state.toLowerCase().replace(/\s+/g,'-')}`}>
                    <span>{step.act} · {MODE_LABELS[step.mode]}</span><strong>{state}</strong>
                    <small>{chapterReadinessDetail(stages)}</small>
                  </li>;
                })}
              </ol>
              <p>States are collected as you visit chapters in this session. Ready means the observed loaders reported no failure; assets that remain on demand may still be in standby.</p>
              <section className="tanga-presentation-tools__all-asset-check" aria-label="All chapter asset availability">
                <div className="tanga-presentation-tools__asset-check-head">
                  <div><strong>All chapter files</strong><span>Same-origin files registered for all 12 chapters.</span></div>
                  <button type="button" onClick={runAllChapterAssetPreflight} disabled={allChapterAssetReadinessRunning}>
                    <RotateCw size={13} aria-hidden="true" className={allChapterAssetReadinessRunning?'is-spinning':''}/>
                    {allChapterAssetReadinessRunning?'Checking…':'Check all files'}
                  </button>
                </div>
                {allChapterAssetReadiness&&<>
                  {(()=>{
                    const items=allChapterAssetReadiness.chapters.flatMap(chapter=>chapter.items);
                    const required=items.filter(item=>item.required);
                    const available=required.filter(item=>item.ok).length;
                    const missing=required.length-available;
                    return <p className={`tanga-presentation-tools__asset-summary${missing?' is-issue':''}`} aria-live="polite">{available} / {required.length} required files available across {allChapterAssetReadiness.chapters.length} chapters{missing?` · ${missing} missing`:''}. Checked {new Date(allChapterAssetReadiness.checkedAt).toLocaleTimeString()}.</p>;
                  })()}
                  <div className="tanga-presentation-tools__asset-chapters" aria-live="polite">
                    {allChapterAssetReadiness.chapters.map(chapter=>{
                      const required=chapter.items.filter(item=>item.required);
                      const available=required.filter(item=>item.ok).length;
                      const status=chapter.items.length?`${available}/${required.length} required`:'No standalone files';
                      return <details key={chapter.mode}>
                        <summary><strong>{MODE_LABELS[chapter.mode]}</strong><span>{status}</span></summary>
                        {chapter.items.length?<ul className="tanga-presentation-tools__asset-results">
                          {chapter.items.map(asset=>{
                            const state=asset.ok?'is-available':asset.required?'is-missing':'is-optional-missing';
                            const size=asset.bytes==null?'':asset.bytes<1_000_000?` · ${Math.max(1,Math.round(asset.bytes/1000))} KB`:` · ${(asset.bytes/1_000_000).toFixed(1)} MB`;
                            const detail=asset.ok?`HTTP ${asset.status}${size}`:asset.status?`HTTP ${asset.status}`:'Request failed';
                            return <li key={asset.path} className={state}><span>{asset.label}{!asset.required&&<small> · supporting</small>}</span><strong>{detail}</strong></li>;
                          })}
                        </ul>:<p>No standalone files are registered for this chapter. Live map tiles and on-demand services are outside this file check.</p>}
                      </details>;
                    })}
                  </div>
                  <p>Checks availability and headers only; no files are downloaded or decoded. Live map tiles, voice services and full offline coverage are not certified.</p>
                </>}
              </section>
            </details>
            <section className="tanga-presentation-tools__all-asset-check" aria-label="Prepare 3D presentation data">
              <div className="tanga-presentation-tools__asset-check-head">
                <div><strong>Prepare 3D sequence data</strong><span>{Object.values(DECK_PRELOAD_ASSETS).flat().length} source files · four scene stages</span></div>
                {deckPreparation?.running
                  ? <button type="button" onClick={cancelDeckAssetPreparation}>Cancel preparation</button>
                  : <button type="button" onClick={prepareAllDeckAssets}>
                    <RotateCw size={13} aria-hidden="true"/>
                    {deckPreparation?.completedAt?'Prepare again':'Prepare assets'}
                  </button>}
              </div>
              <p>Fetches the registered 3D scene data into the app’s 24-hour best-effort browser cache when storage permits; this may use up to about 119 MB. Browser storage may evict files. Live map tiles, voice services and full offline use are not included.</p>
              {deckPreparation&&(()=>{
                const items=Object.values(deckPreparation.items);
                const cached=items.filter(item=>item.status==='cached').length;
                const loaded=items.filter(item=>item.status==='loaded-not-cached').length;
                const failed=items.filter(item=>item.status==='failed'&&item.path!=='/lithology_data.geojson').length;
                const optionalMissing=items.filter(item=>item.status==='failed'&&item.path==='/lithology_data.geojson').length;
                const active=items.find(item=>item.status==='preparing');
                const bytes=items.reduce((sum,item)=>sum+item.bytes,0);
                const countLabel=deckPreparation.running
                  ? `${items.filter(item=>['cached','loaded-not-cached','failed'].includes(item.status)).length} / ${items.length} files processed`
                  : deckPreparation.completedAt
                    ? `${cached} cached${loaded?` · ${loaded} fetched but not retained`:''}${failed?` · ${failed} required failed`:''}${optionalMissing?' · optional lithology unavailable':''}`
                    : 'Not prepared in this session';
                return <>
                  <p className={`tanga-presentation-tools__asset-summary${failed?' is-issue':''}`} aria-live="polite">
                    {countLabel} · {preparationSize(bytes)} read{active?` · ${DECK_PRELOAD_ASSET_LABELS[active.path]??active.path}`:''}{deckPreparation.cancelling?' · cancelling after the current request':''}
                  </p>
                  <ul className="tanga-presentation-tools__asset-results" aria-live="polite">
                    {Object.entries(DECK_PRELOAD_ASSETS).flatMap(([stage,paths])=>paths.map(path=>{
                      const item=deckPreparation.items[path];
                      const optional=path==='/lithology_data.geojson';
                      const state=item.status==='cached'?'available':item.status==='loaded-not-cached'?'loaded':item.status==='failed'?(optional?'optional-missing':'missing'):item.status==='preparing'?'preparing':item.status==='cancelled'?'cancelled':'not-checked';
                      const status=item.status==='cached'?`Cached · ${preparationSize(item.bytes)}`:item.status==='loaded-not-cached'?`Fetched · ${preparationSize(item.bytes)}`:item.status==='preparing'?`Fetching · ${preparationSize(item.bytes)}`:item.status==='failed'?`Failed · ${item.error??'request error'}`:item.status==='cancelled'?'Cancelled':item.status==='not-prepared'?'Not prepared':'Not started';
                      return <li key={`${stage}-${path}`} className={`is-${state}`}><span>{DECK_PRELOAD_ASSET_LABELS[path]??path}<small> · {MODE_LABELS[stage as WorkbenchMode]??stage}</small></span><strong>{status}</strong></li>;
                    }))}
                  </ul>
                </>;
              })()}
            </section>
            <section className="tanga-presentation-tools__fallback-check" aria-label="Saved scene and map fallback image check">
              <div><strong>Saved scene and map fallback images</strong><span>Five 3D stills and six map references for renderer recovery.</span></div>
              <button type="button" onClick={runFallbackPreflight} disabled={fallbackPreflightRunning}>
                <RotateCw size={13} aria-hidden="true" className={fallbackPreflightRunning?'is-spinning':''}/>
                {fallbackPreflightRunning?'Checking images…':'Check 11 images'}
              </button>
            </section>
            {fallbackPreflight && <ul className="tanga-presentation-tools__fallback-results" aria-live="polite">
              {fallbackPreflight.map(result=><li key={`${result.kind}-${result.mode}`} className={result.ok?'is-ready':'is-missing'}><span>{MODE_LABELS[result.mode]} · {result.kind}</span><strong>{result.ok?`Decoded · ${result.dimensions}`:result.status?`Missing · HTTP ${result.status}`:'Unavailable'}</strong></li>)}
            </ul>}
            <p className="tanga-presentation-tools__readiness-note">A valid still keeps the chapter usable during scene loading or renderer recovery. Map references do not replace live tiles or georeferenced overlays.</p>
          </div>
        </details>
        {threeVisible && activeMode !== 'metallurgy' && (
          <button
            type="button"
            className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool', (isLayersOpen || layersModified) && 'is-active')}
            onClick={toggleLayers}
            aria-label={isLayersOpen ? 'Hide layer controls' : 'Show layer controls'}
            aria-pressed={isLayersOpen}
            title="Layers  (L)"
          >
            <Layers size={16} strokeWidth={2.2} />
            {layersModified && <i className="tanga-deck__tool-dot" aria-hidden="true" />}
          </button>
        )}
        {threeVisible && activeMode !== 'metallurgy' && (
          <button
            type="button"
            className="tanga-deck__pager-btn tanga-deck__pager-btn--tool"
            onClick={() => { setIsAutoplay(false); applyStoryShot(activeMode, 0); }}
            aria-label="Return to authored camera view"
            title="Reset camera to authored view"
          >
            <Box size={16} strokeWidth={2.2} />
          </button>
        )}
        {activeMode!=='metallurgy'&&<button
          type="button"
          className={classNames(
            'tanga-deck__pager-btn tanga-deck__pager-btn--tool',
            annotationsOn && 'is-active',
            labelDensity === 'all' && 'is-dense'
          )}
          onClick={cycleAnnotations}
          aria-label={`Annotation density: ${LABEL_DENSITY_COPY[labelDensity].label}. Activate to cycle.`}
          aria-pressed={annotationsOn}
          title={`Annotations  (Ctrl+A) — ${LABEL_DENSITY_COPY[labelDensity].title}`}
        >
          <MessageSquare size={16} strokeWidth={2.2} />
          {labelDensity === 'all' && (
            <span className="tanga-deck__tool-badge" aria-hidden="true">
              {assayFacts ? assayFacts.interceptCount : 'ALL'}
            </span>
          )}
        </button>}
        <button
          type="button"
          className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool', isInspectorOpen && 'is-active')}
          onClick={toggleInspector}
          aria-label={isInspectorOpen ? 'Hide why-this-matters' : 'Show why-this-matters'}
          aria-pressed={isInspectorOpen}
          title="Why this matters  (Ctrl+I)"
        >
          <Info size={16} strokeWidth={2.2} />
        </button>
        <button
          type="button"
          className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool', isNotesOpen && 'is-active')}
          onClick={toggleNotes}
          aria-label={isNotesOpen ? 'Hide speaker notes' : 'Show speaker notes'}
          aria-pressed={isNotesOpen}
          title="Speaker notes  (S)"
        >
          <NotebookText size={16} strokeWidth={2.2} />
        </button>
        <button
          type="button"
          className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool', isFullscreen && 'is-active')}
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-pressed={isFullscreen}
          title="Fullscreen  (F)"
        >
          {isFullscreen ? <Minimize2 size={16} strokeWidth={2.2} /> : <Maximize2 size={16} strokeWidth={2.2} />}
        </button>
        <button type="button" className={classNames('tanga-deck__pager-btn tanga-deck__pager-btn--tool', brightRoom && 'is-active')} onClick={() => setBrightRoom((value) => !value)} aria-label={brightRoom ? 'Disable bright-room display' : 'Enable bright-room display'} aria-pressed={brightRoom} title="Bright-room display">
          <Sun size={16} strokeWidth={2.2}/>
        </button>
        <button
          type="button"
          className="tanga-deck__pager-btn tanga-deck__pager-btn--tool"
          onClick={toggleShortcuts}
          aria-label="Keyboard shortcuts"
          title="Shortcuts  (?)"
        >
          <HelpCircle size={16} strokeWidth={2.2} />
        </button>
        <div className="tanga-presentation-tools__build" aria-label={`Build ${presentationBuild.revision}, ${presentationBuild.target}`}>
          <span>BUILD</span>
          <code>{presentationBuild.revision}</code>
          <span>{presentationBuild.target}</span>
        </div>
          </div>
          <span className="tanga-presentation-tools__status" role="status" aria-live="polite">{shareStatus}</span>
        </details>
      </nav>

      {isBlackout && (
        <div
          className="tanga-deck__blackout"
          role="button"
          tabIndex={0}
          onClick={toggleBlackout}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBlackout(); } }}
          aria-label="Blackout is active. Press B or Esc to exit."
        />
      )}

      {/* Scene index. Grouped by act so the running order stays legible —
          a flat list of ten would lose the three-act shape the deck is built
          on. Escape or a second press closes it. */}
      {isIndexOpen && (
        <div
          className="tanga-deck__index-scrim"
          role="presentation"
          onClick={() => setIndexOpen(false)}
        >
          <section
            className="tanga-deck__index"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tanga-scene-index-title"
            ref={sceneIndexDialogRef}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              const buttons = sceneIndexDialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
              if (!buttons?.length) return;
              const first = buttons[0];
              const last = buttons[buttons.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
          >
            <header>
              <div>
                <span id="tanga-scene-index-title">Explore the story</span>
                <small>12 chapters · Select a scene to jump</small>
              </div>
              <button type="button" onClick={() => setIndexOpen(false)} aria-label="Close scene index">
                <X size={14} strokeWidth={2.2} />
              </button>
            </header>
            {STORY_ACTS.map((act) => {
              const steps = STORY_STEPS
                .map((step, index) => ({step, index}))
                .filter(({step}) => MODE_ACT[step.mode] === act.id);
              if (steps.length === 0) return null;
              return (
                <div key={act.id} className="tanga-deck__index-act">
                  <h4 style={{color: act.theme}}>
                    <em>Act {act.numeral}</em> {act.label}
                  </h4>
                  <ol>
                    {steps.map(({step, index}) => (
                      <li key={step.mode}>
                        <button
                          type="button"
                          className={classNames(index === activeStoryIndex && "is-current")
                          }
                          onClick={() => { goToStoryIndex(index); setIndexOpen(false); }}
                          aria-current={index === activeStoryIndex}
                        >
                          <span className="tanga-deck__index-thumb">
                            {SCENE_INDEX_META[step.mode].thumbnail ? (
                              <img src={SCENE_INDEX_META[step.mode].thumbnail} alt="" loading="lazy" decoding="async" />
                            ) : step.mode === 'ranking' ? (
                              <span className="tanga-deck__index-globe" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></span>
                            ) : (
                              <span className="tanga-deck__index-decisions" aria-hidden="true"><i>01</i><b /><i>02</i><b /><i>03</i></span>
                            )}
                            {index === activeStoryIndex && <em>Current view</em>}
                          </span>
                          <span className="tanga-deck__index-copy">
                            <span className="tanga-deck__index-title"><strong>{String(index + 1).padStart(2, "0")}</strong>{step.label}</span>
                            <span className="tanga-deck__index-question">{SCENE_INDEX_META[step.mode].question}</span>
                            {index === activeStoryIndex && activeShots.length > 0 && (
                              <span className="tanga-deck__index-shot">Viewing: {activeShots[activeShotIndex]?.label ?? activeShots[0].label}</span>
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              );
            })}
          </section>
        </div>
      )}

      {/* Layer controls. Only offered on the 3D scenes, which are the ones
          with stacked geometry a presenter might want to peel back. */}
      {isLayersOpen && threeVisible && (
        <section className="tanga-deck__layers" aria-label="Layer controls">
          <header className="tanga-deck__layers-head">
            <span>Layers</span>
            <button type="button" onClick={resetLayers} disabled={!layersModified}>Reset</button>
          </header>
          <label className="tanga-deck__layers-search">
            <span>Find a layer</span>
            <input
              type="search"
              value={layerQuery}
              onChange={(event) => setLayerQuery(event.target.value)}
              placeholder="Search terrain, drilling…"
            />
          </label>
          <ol>
            {filteredDeckLayers.map((layer) => {
              const state = layerSettings[layer.id];
              return (
                <li key={layer.id} className={classNames(!state.visible && "is-hidden")}>
                  <button
                    type="button"
                    className="tanga-deck__layers-eye"
                    onClick={() => setLayerVisible(layer.id, !state.visible)}
                    aria-pressed={state.visible}
                    aria-label={`${state.visible ? "Hide" : "Show"} ${layer.label}`}
                  >
                    {state.visible ? <Eye size={13} strokeWidth={2.4} /> : <EyeOff size={13} strokeWidth={2.4} />}
                  </button>
                  <span className="tanga-deck__layers-name">
                    <strong>{layer.label}</strong>
                    <small>{layer.detail}</small>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(state.opacity * 100)}
                    onChange={(event) => setLayerOpacity(layer.id, Number(event.target.value) / 100)}
                    aria-label={`${layer.label} opacity`}
                    disabled={!state.visible}
                  />
                  <em>{Math.round(state.opacity * 100)}%</em>
                </li>
              );
            })}
          </ol>
          {filteredDeckLayers.length === 0 && <p className="tanga-deck__layers-empty">No matching layers</p>}
        </section>
      )}

      {isDisclaimerOpen && (
        <div className="tanga-deck__disclaimer-overlay" role="dialog" aria-modal="true" aria-label="Important notice and disclaimer" onClick={() => setIsDisclaimerOpen(false)}>
          <div className="tanga-deck__disclaimer" onClick={(e) => e.stopPropagation()}>
            <div className="tanga-deck__disclaimer-head">
              <strong>Important Notice &amp; Disclaimer</strong>
              <button type="button" onClick={() => setIsDisclaimerOpen(false)} aria-label="Close disclaimer" className="tanga-deck__shortcuts-close">
                <X size={16} strokeWidth={2.2} />
              </button>
            </div>
            <div className="tanga-deck__disclaimer-body">
              <p><strong>Competent Person statement.</strong> The Mineral Resource estimate in this presentation was prepared by AMC Consultants Pty Ltd and is reported in accordance with the JORC Code (2012 Edition). The information is based on, and fairly represents, work compiled by the Competent Person, who consents to its inclusion in the form and context in which it appears.</p>
              <p><strong>Forward-looking statements.</strong> This presentation contains forward-looking statements — including the mine-plan, pit-optimisation and economic figures — that are based on assumptions and estimates subject to significant business, economic and technical uncertainties. Actual results may differ materially. Pit shells, NPV and mine-planning figures are conceptual, preliminary and for illustration only; they do not constitute an Ore Reserve or a feasibility-level study.</p>
              <p><strong>Not investment advice.</strong> This material is provided for information purposes only and does not constitute an offer, invitation or recommendation to subscribe for or purchase any security, nor investment, financial, legal or tax advice. Recipients should conduct their own due diligence and seek independent professional advice.</p>
              <p><strong>Sources.</strong> AMC Tanga Graphite Mineral Resource Estimate (19 Dec 2025); Sakariya / Grapeak exploration and metallurgical testwork; internal pit-optimisation modelling. Concept mine infrastructure shown in the accessibility scene is hypothetical.</p>
              <small>© Sakariya Mines &amp; Minerals. All figures subject to the qualifications above.</small>
            </div>
          </div>
        </div>
      )}

      {isShortcutsOpen && (
        <div className="tanga-deck__shortcuts" role="dialog" aria-label="Keyboard shortcuts">
          <div className="tanga-deck__shortcuts-head">
            <strong>Presenter shortcuts</strong>
            <button type="button" onClick={toggleShortcuts} aria-label="Close" className="tanga-deck__shortcuts-close">
              <X size={16} strokeWidth={2.2} />
            </button>
          </div>
          <dl className="tanga-deck__shortcuts-list">
            <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Previous / next scene</dd>
            <dt><kbd>1</kbd>–<kbd>9</kbd></dt><dd>Jump to scene</dd>
            <dt><kbd>Home</kbd> <kbd>End</kbd></dt><dd>First / last scene</dd>
            <dt><kbd>P</kbd> or <kbd>Space</kbd></dt><dd>Play / pause autoplay</dd>
            <dt><kbd>F</kbd></dt><dd>Fullscreen</dd>
            <dt><kbd>S</kbd></dt><dd>Speaker notes</dd>
            <dt><kbd>Ctrl</kbd>+<kbd>A</kbd></dt><dd>Cycle labels: key &rarr; all data &rarr; off</dd>
            <dt><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd></dt><dd>Open command palette</dd>
            <dt><kbd>L</kbd></dt><dd>Layer controls</dd>
            <dt><kbd>G</kbd></dt><dd>All scenes</dd>
            <dt><kbd>Ctrl</kbd>+<kbd>I</kbd></dt><dd>Why this matters</dd>
            <dt><kbd>B</kbd></dt><dd>Blackout screen</dd>
            <dt><kbd>Esc</kbd></dt><dd>Close panel / exit fullscreen</dd>
            <dt><kbd>?</kbd></dt><dd>This help sheet</dd>
          </dl>
        </div>
      )}

      <header className="tanga-deck__topbar">
        <div className="tanga-deck__brand">
          <span className="tanga-deck__brand-mark">
            <img src="/A_Logo.png" alt="" />
          </span>
          <span className="tanga-deck__brand-lockup">
            <img src="/sakariya-wordmark.png" alt="Sakariya Mines & Minerals" />
            <small>Reshaping resources</small>
          </span>
        </div>
        <div className="tanga-deck__chips">
          <span className="tanga-deck__chip-scene" title={CHAPTER_GUIDANCE[activeMode].focus}>
            {STORY_STEPS[activeStoryIndex]?.label ?? MODE_LABELS[activeMode]}
          </span>
        </div>
        <form className="tanga-deck__command" onSubmit={handleSubmit}>
          <input
            value={commandText}
            onChange={(event) => setCommandText(event.target.value)}
            placeholder="Say or type: show resource, zoom in, rotate 360"
            aria-label="Presentation command"
          />
          <button type="submit" title="Run typed command">Run</button>
          <button type="button" title={wakeEnabled ? 'Pause wake listener' : 'Enable microphone'} className={classNames(wakeEnabled && 'is-active')} onClick={toggleVoice}>
            {wakeEnabled ? 'Pause' : 'Mic'}
          </button>
          <div className="tanga-deck__command-suggestions" aria-label="Shortlisted command prompts">
            {shortlistedPrompts.map((prompt) => (
              <button
                key={prompt.command}
                type="button"
                style={{'--prompt-tone': prompt.tone} as any}
                onClick={() => runPrompt(prompt.command)}
                title={prompt.command}
              >
                <span>{prompt.label}</span>
                <small>{prompt.command}</small>
              </button>
            ))}
          </div>
        </form>
      </header>

      {isCommandPaletteOpen && (
        <div
          className="tanga-command-palette__scrim"
          onMouseDown={event => {if(event.target===event.currentTarget)setIsCommandPaletteOpen(false);}}
          onKeyDown={event => {
            if (event.key !== 'Tab') return;
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input,button:not([disabled])'));
            if (!controls.length) return;
            const first = controls[0], last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) {event.preventDefault();last.focus();}
            else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();first.focus();}
          }}
        >
          <section className="tanga-command-palette" role="dialog" aria-modal="true" aria-labelledby="tanga-command-palette-title" aria-describedby="tanga-command-palette-help">
            <header className="tanga-command-palette__header">
              <div>
                <span>Presentation controls · Ctrl/⌘ K</span>
                <h2 id="tanga-command-palette-title">Go to a view or run a command</h2>
              </div>
              <button type="button" onClick={() => setIsCommandPaletteOpen(false)} aria-label="Close command palette">Esc</button>
            </header>
            <p id="tanga-command-palette-help">Choose a supported action. Grade and resource values stay tied to the source model.</p>
            <form
              className="tanga-command-palette__form"
              onSubmit={event => {event.preventDefault();if(commandText.trim()){setIsCommandPaletteOpen(false);void runCommand(commandText.trim());}}}
            >
              <input
                ref={commandPaletteInputRef}
                value={commandText}
                onChange={event => setCommandText(event.target.value)}
                placeholder="Try ‘metallurgy’, ‘show resource model’…"
                aria-label="Search presentation commands"
                autoComplete="off"
              />
              <button type="submit" disabled={!commandText.trim()}>Run</button>
            </form>
            {commandPalettePrompts.length ? (
              <div className="tanga-command-palette__results" aria-label="Matching supported commands">
                {commandPalettePrompts.map(prompt => (
                  <button key={prompt.command} type="button" onClick={() => {runPrompt(prompt.command);setIsCommandPaletteOpen(false);}}>
                    <span>{prompt.label}</span><small>{prompt.command}</small><kbd>↵</kbd>
                  </button>
                ))}
              </div>
            ) : (
              <p className="tanga-command-palette__empty" role="status">No matching supported command. Try a chapter name, “resource model,” “topography,” or “Tanga port.”</p>
            )}
          </section>
        </div>
      )}

      <section className="tanga-deck__load-strip" aria-label="Scene readiness">
        {loadStages.map((stage) => (
          <span key={stage.id} className={`is-${stage.state}`} title={stage.detail}>
            <i aria-hidden="true" />
            <strong>{stage.label}</strong>
            <small>{sceneStateText(stage.state)} - {stage.detail}</small>
          </span>
        ))}
      </section>

      <section key={`title-${activeMode}-${resourceFocus}-${routeTarget}`} className="tanga-deck__title">
        {MODE_LABELS[activeMode].toLowerCase() !== String(currentHeadline).toLowerCase() && <span>{MODE_LABELS[activeMode]}</span>}
        <h1>{currentHeadline}</h1>
        <p>{currentSummary}</p>
        <div className="tanga-deck__facts" aria-label="Scene facts">
          {currentFacts.map((fact) => (
            <span key={`${fact.label}-${fact.value}`}>
              <small>{fact.label}</small>
              <strong>{fact.value}</strong>
            </span>
          ))}
        </div>
        {activeMode === 'accessibility' && (
          <div className="tanga-deck__route-readout">
            <Route size={15} aria-hidden="true" />
            <span>{routeReadout}</span>
          </div>
        )}
      </section>

      {!isExploreMode && !isCoverScene && ['topography','drillholes','subsurface','resource'].includes(activeMode) && <nav className="tanga-evidence-sequence" aria-label="Surface to resource evidence sequence">{[['topography','01 · Surface'],['drillholes','02 · Drill'],['subsurface','03 · Geology'],['resource','04 · Resource']].map(([mode,label]) => <button key={mode} type="button" aria-current={activeMode===mode?'step':undefined} onClick={()=>{setIsAutoplay(false);setIsExecutiveTour(false);goToStoryIndex(STORY_STEPS.findIndex(step=>step.mode===mode));}}>{label}</button>)}</nav>}
      <TangaEvidenceDrawer key={activeMode} chapter={activeMode as TangaChapterId} exploring={isExploreMode} onCinema={returnToCinema} onExplore={() => {
          const returningToStory = isExploreMode;
          setExploreMode(!isExploreMode); setLayersOpen(false);
          // Exploring is a presenter pause: the narrative must not advance
          // while someone is inspecting the evidence. Returning reapplies the
          // authored shot but deliberately preserves the chosen layer state.
          setIsAutoplay(false);
          setIsExecutiveTour(false);
          if (returningToStory && activeMode !== 'subsurface') applyStoryShot(activeMode,activeShotIndex);
        }}/>
      {opsSimSlide && !isExploreMode && <TangaMineOpsPanel bridge={opsBridgeRef.current} />}
      {!isExploreMode && !opsSimSlide && !(activeMode === 'subsurface' && activeShotIndex < 3) && <TangaChapterStoryPanel
        chapter={activeMode as TangaChapterId}
        routeTarget={routeTarget}
        routeDistanceInfo={activeMode === 'accessibility' ? {
          targetLabel:ROUTE_TARGETS[routeTarget].label,
          projectStated:routeTarget==='port'?PROJECT_PORT_DISTANCE:undefined,
          mappedRoute:routeProfile.distanceLabel,
          mappedDuration:routeProfile.durationLabel,
          mappedRouteSource:routeProfile.source,
          loading:routeLoading,
        } : undefined}
        onRouteTargetChange={activeMode==='accessibility'?target=>{
          setIsAutoplay(false);
          setIsExecutiveTour(false);
          setRouteTarget(target);
          setUtilitiesVisible(target==='power');
        }:undefined}
        onResourceToolsMount={setResourceToolsMount}
        onShareView={copyCurrentView}
        utilitiesVisible={utilitiesVisible}
        onToggleUtilities={()=>setUtilitiesVisible(value=>!value)}
        onTerrainToolsMount={setTerrainToolsMount}
        developmentViewId={activeShot?.id === 'shell' ? 'overview' : activeShot?.id}
        availableDevelopment={availableMineFacilities}
        siteContextVisible={layerSettings.context.visible}
        onShowSiteContext={activeMode === 'mine_planning' ? () => {setIsAutoplay(false);setIsExecutiveTour(false);setLayerSettings(current=>({...current,context:{...current.context,visible:true}}));} : undefined}
        onFramePort={activeMode === 'accessibility' && routeTarget === 'port' ? stage => {
          setIsAutoplay(false);
          setIsExecutiveTour(false);
          if (stage === 'cargo') {
            applyStoryShot('accessibility', 0);
            return;
          }
          const [longitude, latitude] = proj4('EPSG:32737', 'WGS84', stage === 'ore' ? DEVELOPMENT_SITE.feedUtm : DEVELOPMENT_SITE.dischargeUtm);
          setViewState({...VIEW_STATES.accessibility, longitude, latitude, zoom: stage === 'ore' ? 12.2 : 11.4,
            transitionDuration: mapFlightDuration(1200), transitionInterpolator: CINEMATIC_FLY(), transitionEasing: cinematicEase});
        } : undefined}
        onOpenSurvey={() => { const index = STORY_STEPS.findIndex((step) => step.mode === 'topography'); if (index >= 0) goToStoryIndex(index); }}
        onOpenGeology={activeMode === 'drillholes' ? () => { setIsAutoplay(false); setIsExecutiveTour(false); void activateMode('subsurface').then(() => applyStoryShot('subsurface', 3)); } : undefined}
        onToggleSurfaceConcept={activeMode === 'mine_planning' ? toggleSurfaceConceptView : undefined}
        surfaceConceptView={surfaceConceptView}
        surfaceCompareSplit={surfaceCompareSplit}
        onSurfaceCompareSplit={setSurfaceCompareSplit}
        onRevealGeology={activeMode === 'subsurface' ? toggleGeologySection : undefined}
        geologySectionShown={geologySectionShown}
        milestoneId={selectedMilestoneId}
        onMilestoneChange={id => {setIsAutoplay(false);setIsExecutiveTour(false);setSelectedMilestoneId(id);setActiveShotIndex(Math.max(0,STORY_SHOTS.work_completed.findIndex(shot => shot.id === id)));}}
        onInspectDevelopment={activeMode === 'mine_planning' && threeLoadReport.scene === 'ready' ? view => {setIsAutoplay(false);setIsExecutiveTour(false);setActiveShotIndex(Math.max(0,STORY_SHOTS.mine_planning.findIndex(shot=>shot.id===(view==='overview'?'shell':view))));issueThreeCameraCommand(DEVELOPMENT_CAMERAS[view]);} : undefined}
        onSiteOrientation={activeMode === 'mine_planning' && threeLoadReport.scene === 'ready' ? orientation => {setIsAutoplay(false);setIsExecutiveTour(false);issueThreeCameraCommand(orientation==='plan'?'sitePlan':'siteOblique');} : undefined}
        onRevealPitBlocks={activeMode === 'mine_planning' && threeLoadReport.scene === 'ready' ? (pitIndex) => {setIsAutoplay(false);setIsExecutiveTour(false);const shotId=pitIndex===0?'north-pit':pitIndex===1?'south-pit':'pit-blocks';setActiveShotIndex(Math.max(0,STORY_SHOTS.mine_planning.findIndex(shot=>shot.id===shotId)));issueThreeCameraCommand('revealPitBlocks',undefined,pitIndex);} : undefined}
        pitBlocksStatus={activeMode==='mine_planning'&&threeLoadReport.message.toLowerCase().includes('source block model unavailable')?'error':activeMode==='mine_planning'&&threeLoadReport.message.toLowerCase().includes('loading source block cells')?'loading':'ready'}
        pitBlockFocusIndex={pitBlockFocusIndex}
        pitGradeFocus={pitGradeFocus}
        onPitGradeFocusChange={grade => {
          setIsAutoplay(false);
          setIsExecutiveTour(false);
          setPitGradeFocus(grade);
          const inspectingPit = ['pit-blocks', 'north-pit', 'south-pit'].includes(activeShot?.id ?? '');
          if (grade && activeMode === 'mine_planning' && !inspectingPit) {
            applyStoryShot('mine_planning', STORY_SHOTS.mine_planning.findIndex(shot => shot.id === 'pit-blocks'));
          }
        }}
        onInspectPlant={activeMode === 'mine_planning' && threeLoadReport.scene === 'ready' ? () => {setIsAutoplay(false);setIsExecutiveTour(false);setActiveShotIndex(STORY_SHOTS.mine_planning.findIndex(shot=>shot.id==='plant'));issueThreeCameraCommand('plantDetail',undefined,undefined,{stage:'all',roofOpen:false});} : undefined}
        onPlantProcessFocus={activeMode === 'mine_planning' && threeLoadReport.scene === 'ready' ? (stage,roofOpen) => {setIsAutoplay(false);setIsExecutiveTour(false);setActiveShotIndex(Math.max(0,STORY_SHOTS.mine_planning.findIndex(shot=>shot.id==='plant')));issueThreeCameraCommand('plantDetail',undefined,undefined,{stage,roofOpen});} : undefined}
        sceneMotionPaused={sceneMotionPaused}
        onToggleSceneMotion={() => setSceneMotionPaused(value => !value)}
      />}
      {activeMode === 'work_completed' && !isCoverScene && !storyHeroVisible && <TangaMilestoneStage milestoneId={selectedMilestoneId} onSelect={id => {
        setIsAutoplay(false);setIsExecutiveTour(false);
        applyStoryShot('work_completed', STORY_SHOTS.work_completed.findIndex(shot => shot.id === id));
      }}/>}
      {activeMode === 'ranking' && !isExploreMode && !isCoverScene && !storyHeroVisible && <TangaPeerBenchmark selected={selectedPeerProject} onSelect={selectPeerProject} onResetView={() => {setSelectedPeerProject(null);flyTo('ranking');}} revealed={tangaRankingInserted} onReveal={() => {setIsAutoplay(false);setIsExecutiveTour(false);setActiveShotIndex(1);}} onReset={() => {setIsAutoplay(false);setIsExecutiveTour(false);setActiveShotIndex(0);}}/>}
      {!isExploreMode && activeMode === 'subsurface' && activeShotIndex < 3 && <TangaGeologyMapStage legendMount={geologyLegendMount} step={activeShotIndex} ready={threeLoadReport.scene === 'ready'} selectedUnit={selectedGeologyUnit} onSelectUnit={setSelectedGeologyUnit} hiddenUnits={hiddenGeologyUnits} onToggleUnit={toggleMappedGeologyUnit} onStage={index=>{setIsAutoplay(false);setIsExecutiveTour(false);applyStoryShot('subsurface',index);}} onAdvance={() => {setIsAutoplay(false);setIsExecutiveTour(false);applyStoryShot('subsurface', activeShotIndex + 1);}}/>}
      {!isExploreMode && !isCoverScene && !storyHeroVisible && <TangaStoryCue mode={activeMode} viewLabel={activeShot?.label ?? MODE_LABELS[activeMode]} viewDetail={activeShot?.detail} viewIndex={activeShotIndex} viewCount={activeShots.length} nextView={activeShots[activeShotIndex + 1]?.label ?? STORY_STEPS[activeStoryIndex + 1]?.label ?? 'Story complete'} complete={isLastStory} closingMilestones={activeMode==='comparison'&&isLastStory?WORK_MILESTONES:undefined}
        closingQuestions={CLOSING_QUESTIONS.map(({mode, shot, label}) => ({label, href: shot === STORY_SHOTS[mode][0].id ? '#' + mode : '?view=' + shot + '&v=1#' + mode}))}/>}
      {closingArcScreen && <svg className="tanga-closing-route" aria-hidden="true">
        {activeShotIndex === 1 && <>
        <path className="tanga-closing-route__glow" d={closingArcScreen.path}/>
        <path className="tanga-closing-route__track" d={closingArcScreen.path}/>
        <circle className="tanga-closing-route__port" cx={closingArcScreen.x2} cy={closingArcScreen.y2} r="4"/>
        <text className="tanga-closing-route__label" textAnchor="end" x={closingArcScreen.x1 - 12} y={closingArcScreen.y1 + 4}>Tanga project</text>
        <text className="tanga-closing-route__label" x={closingArcScreen.x2 + 12} y={closingArcScreen.y2 + 4}>Tanga Port</text>
        <circle className="tanga-closing-route__traveller" r="3.5"><animateMotion dur="6.5s" repeatCount="indefinite" path={closingArcScreen.path}/></circle>
        <circle className="tanga-closing-route__traveller" r="2.3"><animateMotion dur="6.5s" begin="-3.25s" repeatCount="indefinite" path={closingArcScreen.path}/></circle>
        </>}
        {isLastStory && <ellipse className="tanga-closing-route__orbit-ring" cx={closingArcScreen.x1} cy={closingArcScreen.y1} rx="25" ry="13"/>}
        <circle className="tanga-closing-route__beacon" cx={closingArcScreen.x1} cy={closingArcScreen.y1} r="5"/>
      </svg>}

      {activeMode === 'accessibility' && (
        <section className="tanga-deck__route-profile" aria-label="Route elevation profile">
          <div className="tanga-deck__route-profile-head">
            <span>Mapped road profile</span>
            <strong>{routeProfile.targetLabel}</strong>
          </div>
          <svg viewBox="0 0 230 66" role="img" aria-label={`Mapped elevation profile from Tanga Project to ${routeProfile.targetLabel}, ${routeProfile.minElevation} to ${routeProfile.maxElevation} metres`}>
            <path d="M4 62 L226 62" />
            <polyline points={routeProfile.points} />
          </svg>
          <div className="tanga-deck__route-profile-meta">
            <span>Tanga Project</span>
            <span>{routeProfile.minElevation}-{routeProfile.maxElevation} m elevation</span>
          </div>
        </section>
      )}

      {activeMode === 'ranking' && isExploreMode && selectedPeerProject && (
        <aside
          className={classNames('tanga-deck__peer-popup', selectedPeerProject.isTanga && 'is-tanga')}
          aria-label={`${selectedPeerProject.project} peer project detail`}
          onPointerDown={markUiInteraction}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="tanga-deck__peer-popup-close"
            title="Close project detail"
            aria-label="Close project detail"
            onClick={(event) => {
              event.stopPropagation();
              setSelectedPeerProject(null);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
          <div className="tanga-deck__peer-popup-head">
            <span>Peer Project</span>
            <strong>#{selectedPeerProject.displayRank} {selectedPeerProject.project}</strong>
            <small>{selectedPeerProject.company} / {selectedPeerProject.country}</small>
          </div>
          <div className="tanga-deck__peer-popup-metric">
            <span>Reported contained graphite</span>
            <strong>{selectedPeerProject.containedGraphiteMt.toLocaleString(undefined, {maximumFractionDigits: 3})} Mt</strong>
            <small>{selectedPeerProject.status}</small>
          </div>
          {selectedPeerProject.isTanga && selectedTangaPredecessor && (
            <section className="tanga-deck__peer-popup-rank-context" aria-label="Adjacent selected-set ranking positions">
              <span className="tanga-deck__peer-popup-rank-label">Adjacent position in this selected set</span>
              <div className="tanga-deck__peer-popup-rank-values">
                <div>
                  <small>#{selectedTangaPredecessor.displayRank} {selectedTangaPredecessor.project} · Nov 2023 benchmark</small>
                  <strong>{selectedTangaPredecessor.containedGraphiteMt.toFixed(1)} <em>Mt C</em></strong>
                </div>
                <span aria-hidden="true">→</span>
                <div>
                  <small>#{selectedPeerProject.displayRank} Tanga · Dec 2025 Indicated MRE</small>
                  <strong>{selectedPeerProject.containedGraphiteMt.toFixed(2)} <em>Mt C</em></strong>
                </div>
              </div>
              <p>Reported contained graphite values; benchmark categories are not itemized. Dates and bases are not harmonized. This selected historical set is not a global census.</p>
            </section>
          )}
          <dl className="tanga-deck__peer-popup-grid">
            {peerPopupRows(selectedPeerProject).map(([label, value]) => (
              <div key={`${selectedPeerProject.project}-${label}`}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="tanga-deck__peer-popup-foot">
            <span>{selectedPeerProject.isTanga ? 'Tanga insert' : 'Global top 10 peer'}</span>
            <strong>Click another project dot to compare</strong>
          </div>
        </aside>
      )}

      {activeMode === 'ranking' && isExploreMode && (
        <section
          className={classNames('tanga-deck__ranking', tangaRankingInserted && 'is-inserted')}
          aria-label="Top graphite project ranking"
          onPointerDown={markUiInteraction}
        >
          <div className="tanga-deck__ranking-head">
            <span>{tangaRankingInserted ? 'Selected peer set' : 'Peer context'}</span>
            <strong>{tangaRankingInserted ? 'Tanga ranks #5 in this peer set' : 'Selected 10-project 2023 benchmark'}</strong>
            <small>{tangaRankingInserted
              ? 'By reported contained graphite. Dates and reported categories vary; this is a selected comparison set.'
              : 'Reported contained graphite in the published benchmark. Select a project to inspect its disclosed basis and source.'}</small>
          </div>

          <ol className="tanga-deck__ranking-list">
            {graphiteRows.map((project) => (
              <li
                key={`${project.project}-${project.country}`}
                className={classNames(
                  project.isTanga && 'is-tanga',
                  project.shifted && 'is-shifted',
                  selectedPeerKey === peerProjectKey(project) && 'is-selected',
                  hoveredPeerKey === peerProjectKey(project) && 'is-hovered'
                )}
                style={{'--rank-bar': `${Math.round(((project.containedGraphiteMt || 0) / maxContainedGraphite) * 100)}`} as any}
                role="button"
                tabIndex={0}
                aria-pressed={selectedPeerKey === peerProjectKey(project)}
                onPointerDown={markUiInteraction}
                onPointerEnter={() => setHoveredPeerKey(peerProjectKey(project))}
                onPointerLeave={() => setHoveredPeerKey('')}
                onFocus={() => setHoveredPeerKey(peerProjectKey(project))}
                onBlur={() => setHoveredPeerKey('')}
                onClick={(event) => {
                  event.stopPropagation();
                  selectPeerProject(project);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    selectPeerProject(project);
                  }
                }}
              >
                <span className="tanga-deck__rank-number">{project.displayRank}</span>
                <span className="tanga-deck__rank-main">
                  <strong>
                    {project.project}
                    {project.isTanga && <span className="tanga-deck__rank-badge">RANK 5 · THIS SET</span>}
                  </strong>
                  <small>{project.company} / {project.country}</small>
                  <span className="tanga-deck__rank-bar" aria-hidden="true"><i /></span>
                </span>
                <span className="tanga-deck__rank-figure">
                  <strong>{(project.containedGraphiteMt || 0).toFixed(1)}</strong>
                  <small>Mt C</small>
                </span>
              </li>
            ))}
          </ol>

          {!tangaRankingInserted && (
            <div className="tanga-deck__ranking-foot">
              <span>Awaiting resource reveal</span>
              <strong>Say &ldquo;show resource&rdquo; to reveal Tanga</strong>
            </div>
          )}
        </section>
      )}

      {activeMode === 'comparison' && isExploreMode && (
        <section className="tanga-deck__comparison" aria-label="Tanga peer comparison">
          <div className="tanga-deck__comparison-head">
            <span>Final Comparison</span>
            <strong>Tanga position after resource and metallurgy reveal</strong>
            <small>Investor-ready readout across peer slot, grade confidence, metallurgy, and logistics context.</small>
          </div>

          <div className="tanga-deck__comparison-metrics">
            {PEER_COMPARISON_METRICS.map((metric) => (
              <article key={metric.label}>
                <span>{metric.label}</span>
                <strong>{metric.value}</strong>
                <small>{metric.detail}</small>
              </article>
            ))}
          </div>

          <div className="tanga-deck__comparison-grid" role="table" aria-label="Peer comparison matrix">
            <div className="tanga-deck__comparison-row is-head" role="row">
              <span>Rank</span>
              <span>Project</span>
              <span>Reported contained graphite</span>
              <span>Comparison note</span>
            </div>
            {comparisonRows.map((project) => (
              <div
                key={`${project.project}-${project.country}`}
                className={classNames('tanga-deck__comparison-row', project.isTanga && 'is-tanga')}
                role="row"
              >
                <span>#{project.displayRank}</span>
                <span>
                  <strong>{project.project}</strong>
                  <small>{project.company} / {project.country}</small>
                </span>
                <span>{project.resource}</span>
                <span>{peerComparisonNote(project.project)}</span>
              </div>
            ))}
          </div>

          <div className="tanga-deck__comparison-foot">
            <span>Useful presenter commands</span>
            <strong>show resource, then show metallurgy, then compare Tanga with peers</strong>
          </div>
        </section>
      )}

      <aside className={classNames('tanga-deck__voice-dock', `is-${voiceState}`)} aria-label="Voice command status and quick controls">
        <div className="tanga-deck__voice-status">
          <span>{voiceStatusCopy.kicker}</span>
          <strong>{voiceStatusCopy.message}</strong>
          <small>{voiceStatusCopy.detail}</small>
          <em className="tanga-deck__voice-debug">{voiceDebug}</em>
        </div>

        <div className="tanga-deck__recent-prompts" aria-label="Recent presentation commands">
          {recentCommands.map((prompt) => (
            <button
              key={`${prompt.label}-${prompt.command}`}
              type="button"
              style={{'--prompt-tone': prompt.tone} as any}
              onClick={() => runPrompt(prompt.command)}
              title={prompt.command}
            >
              {prompt.label}
            </button>
          ))}
        </div>

        {(activeMode !== 'accessibility' || isExploreMode) && <div className="tanga-deck__tool-row" aria-label="Route targets">
          {([
            ['port', Ship, 'Route to Tanga Port'],
            ['power', Zap, 'Route to nearest power node'],
            ['rail', TrainFront, 'Route to railway terminal'],
          ] as const).map(([target, Icon, label]) => (
            <button
              key={target}
              type="button"
              title={label}
              aria-label={label}
              className={classNames(routeTarget === target && activeMode === 'accessibility' && 'is-active')}
              onClick={() => {setUtilitiesVisible(target==='power');void activateMode('accessibility', {routeTarget: target});}}
            >
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
        </div>}

        <div className="tanga-deck__tool-row" aria-label="Geology controls">
          <button
            type="button"
            title="Show top graphite projects"
            aria-label="Show top graphite projects"
            className={classNames(activeMode === 'ranking' && 'is-active')}
            onClick={() => void activateMode('ranking')}
          >
            <ListOrdered size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Show topography"
            aria-label="Show topography"
            className={classNames(activeMode === 'topography' && 'is-active')}
            onClick={() => void activateMode('topography')}
          >
            <Mountain size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Show resource model"
            aria-label="Show resource model"
            className={classNames(activeMode === 'resource' && 'is-active')}
            onClick={() => void activateMode('resource', {resourceFocus})}
          >
            <Box size={16} aria-hidden="true" />
          </button>
          {(activeMode === 'resource' || activeMode === 'subsurface') ? (
            <button
              type="button"
              title="Break surface"
              aria-label="Break surface"
              className={classNames(activeMode === 'subsurface' && 'is-active')}
              onClick={() => void activateMode('subsurface')}
            >
              <Route size={16} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            title="Show metallurgy"
            aria-label="Show metallurgy"
            className={classNames(activeMode === 'metallurgy' && 'is-active')}
            onClick={() => void activateMode('metallurgy')}
          >
            <FlaskConical size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="tanga-deck__tool-row" aria-label="Camera controls">
          <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => applyCameraAction('zoomIn')}>
            <ZoomIn size={16} aria-hidden="true" />
          </button>
          <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => applyCameraAction('zoomOut')}>
            <ZoomOut size={16} aria-hidden="true" />
          </button>
          <button type="button" title="Camera below" aria-label="Camera below" onClick={() => applyCameraAction('bottomView')}>
            <ArrowDown size={16} aria-hidden="true" />
          </button>
          <button type="button" title="Camera top" aria-label="Camera top" onClick={() => applyCameraAction('tiltUp')}>
            <ArrowUp size={16} aria-hidden="true" />
          </button>
          <button type="button" title="Rotate 90 degrees" aria-label="Rotate 90 degrees" onClick={rotateNinety}>
            <RotateCw size={16} aria-hidden="true" />
          </button>
          <button type="button" className={classNames(wakeEnabled && 'is-active')} title={voiceButtonLabel} aria-label={voiceButtonLabel} onClick={toggleVoice}>
            {wakeEnabled ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
          </button>
        </div>

        {activeMode === 'resource' && (
          <div className="tanga-deck__resource-filter" aria-label="Resource focus">
            {(['Indicated', 'Inferred', 'All', 'HighTGC', 'LowTGC', 'LowUncertainty', 'HighFlake'] as const).map((focus) => (
              <button
                key={focus}
                type="button"
                className={classNames(resourceFocus === focus && 'is-active')}
                onClick={() => void activateMode('resource', {resourceFocus: focus})}
              >
                {shortResourceFocusLabel(focus)}
              </button>
            ))}
          </div>
        )}
      </aside>
    </main>
  );
}












