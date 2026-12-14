'use client';

import {useEffect, useRef, useState, type CSSProperties} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {cameraEase} from '@/lib/deck/presentation-motion';
import {buildConcentrator} from '@/lib/deck/mine-scene';
import {loadBlenderModels} from '@/lib/deck/blender-models';
import MetallurgyEvidenceBoard from './MetallurgyEvidenceBoard';
import {MET_GROUPS} from '@/lib/deck/metallurgy-plant';
import {FLOTATION_SECTION_ORIGIN, createPlantProcessMotion} from '@/lib/deck/plant-process-motion';
import {createMetallurgyEndUseScene, type MetallurgyEndUseRoute} from '@/lib/deck/metallurgy-end-use-scene';
import {stabilizeSceneMaterialAppearance} from '@/lib/deck/stable-materials';
import {configurePresentationRenderer, sizePresentationRenderer} from '@/lib/deck/render-foundation';
import {loadStudioLighting} from '@/lib/deck/studio-lighting';
import {createMetallurgyLandscape} from '@/lib/deck/metallurgy-landscape';
import {lowPowerPresentation} from '@/lib/deck/cinematic-style';
import {createPostStack, type PostStack} from '@/lib/deck/post-stack';

// Cinema look: dark blueprint ground, cool rim light, emissive cyan edges with bloom.
const BLUEPRINT_BG = new THREE.Color('#05080b');
const BLUEPRINT_EDGE = 0x6fe0ff;
const BLUEPRINT_TINT = new THREE.Color(0x10202a);
const METALLURGY_DRIFT_YAW = THREE.MathUtils.degToRad(5);
const METALLURGY_DRIFT_AXIS = new THREE.Vector3(0, 1, 0);

const PROCESS = [
  {id: 'feed', title: 'Feed & crushing', short: 'Feed', point: [-44, 8, -8] as const, hasRoof: true, input: 'Mine feed', output: 'Prepared feed', description: 'Receive and crush conceptual mine feed, then carry prepared material toward milling.', motion: 'Feed advances on the receiving conveyor.', basis: 'IMO Appendix D · A.1: laboratory stage crushing and sample splitting. Conveyor, industrial equipment and layout are conceptual.'},
  {id: 'milling', title: 'Milling & classification', short: 'Milling', point: [-15, 7.5, -9] as const, hasRoof: true, input: 'Prepared feed', output: 'Ground material', description: 'Grinding prepares the material for separation; industrial equipment is illustrative.', motion: 'The drum rotates on mounted bearings.', basis: 'IMO Appendix D · A.2 and B.3: laboratory rod milling, screening and regrinding. The industrial drum and cyclone cluster are illustrative.'},
  {id: 'flotation', title: 'Flotation', short: 'Flotation', point: [20, 7.5, -18] as const, hasRoof: true, input: 'Ground material', output: 'Concentrate', description: 'Air and agitation separate concentrate in this conceptual flow.', motion: 'Agitators turn; froth moves to the launders.', basis: 'IMO Appendix D · B.1–B.2: laboratory agitation, air addition and froth collection. Table 2 contains the reported final cleaner results; the plant arrangement is illustrative.'},
  {id: 'dewatering', title: 'Concentrate dewatering', short: 'Dewatering', point: [41.5, 6.5, 22] as const, hasRoof: true, input: 'Wet concentrate', output: 'Dried material', description: 'Filter and dry concentrate before handling; industrial equipment remains illustrative.', motion: 'The dryer rotates; filter plates remain still.', basis: 'IMO Appendix D · B.9: laboratory concentrate filtration, drying and sizing. Industrial filtration and rotary drying equipment remain design concepts.'},
  {id: 'product', title: 'Product handling', short: 'Product', point: [50, 8, 55] as const, hasRoof: true, input: 'Dried material', output: 'Storage / loadout', description: 'Conceptual transfer from dewatering to storage.', motion: 'Transfer connects dewatering to storage.', basis: 'Concept only: the reviewed laboratory procedures do not specify an industrial storage or loadout arrangement. No product grade, capacity or commercial qualification is established.'},
] as const;
const IMO_PROCESS_REPORT='/6798-%20Sakariya%20Tanzanian%20Graphite%20-%20Final%20Report%20-%20Rev0%20(1).pdf';

type ProcessId = typeof PROCESS[number]['id'];
type RoofMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]> & {userData: {plantRoof?: boolean; plantStage?: string; roofSlideSign?: number; roofBaseZ?: number}};
type ViewCommand = {frameStage: (stage: ProcessId, animate: boolean) => void; fitOverview: (animate: boolean) => void; updateRoofTargets: () => void; showEndUse: (route: MetallurgyEndUseRoute, animate: boolean) => void; focusEndUseStep: (route: MetallurgyEndUseRoute, step: number, animate: boolean, heroDetail?: boolean) => void; setEndUseHeroFocus: (route: MetallurgyEndUseRoute, active: boolean) => void; returnToPlant: (animate: boolean) => void};
type FactoryRecoveryView = {position: [number, number, number]; target: [number, number, number]; fov: number; processTime: number; endUseRoute?: MetallurgyEndUseRoute | null; journeyTime?: number};
const END_USE_BACKGROUND = '#aab9b7';

/** Conceptual connected plant tour. Laboratory measurements stay in the evidence board. */
export default function MetallurgyProcessExhibit({paused, onToggle, authoredShot}: {paused: boolean; onToggle: () => void; authoredShot?: string}) {
  const host = useRef<HTMLDivElement>(null);
  const viewCommand = useRef<ViewCommand | null>(null);
  const recoveryViewRef = useRef<FactoryRecoveryView | null>(null);
  const pausedRef = useRef(paused); pausedRef.current = paused;
  const [stage, setStage] = useState<ProcessId>('feed');
  const [openRoof, setOpenRoof] = useState(false);
  const [overview, setOverview] = useState(true);
  const [blueprint, setBlueprint] = useState(false);
  const [sample, setSample] = useState(0);
  const coarseFractionRef = useRef(Number.parseFloat(MET_GROUPS[0].coarse) / 100);
  coarseFractionRef.current = Number.parseFloat(MET_GROUPS[sample]?.coarse ?? '50') / 100;
  const [showEvidence, setShowEvidence] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [endUseRoute, setEndUseRoute] = useState<MetallurgyEndUseRoute | null>(null);
  const [journeyStep, setJourneyStep] = useState(0);
  const [journeyActive, setJourneyActive] = useState(false);
  const [journeyComplete, setJourneyComplete] = useState(false);
  const [plantTourActive, setPlantTourActive] = useState(false);
  const [plantTourComplete, setPlantTourComplete] = useState(false);
  const [plantTourStep, setPlantTourStep] = useState(0);
  const [fullStoryActive, setFullStoryActive] = useState(false);
  const [error, setError] = useState('');
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const stageRef = useRef(stage); stageRef.current = stage;
  const journeyStepRef = useRef(journeyStep); journeyStepRef.current = journeyStep;
  const openRoofRef = useRef(openRoof); openRoofRef.current = openRoof;
  const overviewRef = useRef(overview); overviewRef.current = overview;
  const endUseRouteRef = useRef<MetallurgyEndUseRoute | null>(endUseRoute); endUseRouteRef.current = endUseRoute;
  const journeyActiveRef = useRef(journeyActive); journeyActiveRef.current = journeyActive;
  const journeyElapsedRef = useRef(0);
  const journeyHeroRevealRef = useRef(false);
  const plantTourActiveRef = useRef(plantTourActive); plantTourActiveRef.current = plantTourActive;
  const plantTourElapsedRef = useRef(0);
  const plantTourStepRef = useRef(plantTourStep);
  const fullStoryActiveRef = useRef(false);

  // Build the factory once the Blender equipment has loaded (or timed out).
  const [modelsReady, setModelsReady] = useState(false);
  // Cinema hotspots: projected process-area anchors, refreshed only when they move.
  const hotspotHoldRef = useRef(false);
  const [hotspots, setHotspots] = useState<Array<{id: string; title: string; index: number; x: number; y: number}>>([]);
  useEffect(() => { let live = true; void loadBlenderModels().then(() => { if (live) setModelsReady(true); }); return () => { live = false; }; }, []);

  useEffect(() => {
    const element = host.current;
    if (!element || !modelsReady) return;
    const recoveryView = recoveryViewRef.current;
    setError('');
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({antialias: true, alpha: false, powerPreference: 'high-performance'}); }
    catch { setError('3D factory unavailable. Open the laboratory evidence board to review the reported results.'); return; }

    let disposed = false, contextLost = false, contextWasLost = false, userOrbit = false, tween = false, dirty = true;
    let frame = 0, last = performance.now(), elapsed = recoveryView?.processTime ?? 0, journeyElapsed = recoveryView?.journeyTime ?? journeyElapsedRef.current, cameraStart = 0, cameraTour = false;
    let selected: ProcessId = stageRef.current;
    configurePresentationRenderer(renderer, 'metallurgy');
    renderer.shadowMap.enabled = true;
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute('aria-label', 'Conceptual graphite processing facility in 3D. Drag to orbit, scroll to zoom, select a process area to inspect.');
    element.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const exhibitSky = new THREE.Color('#c5d8de');
    scene.background = exhibitSky;
    const landscapeHaze = new THREE.Fog(exhibitSky, 300, 1050);
    scene.fog = landscapeHaze;
    const camera = new THREE.PerspectiveCamera(34, 1, .1, 4000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = .075;
    controls.minDistance = 18; controls.maxDistance = 2200;
    controls.minPolarAngle = .12; controls.maxPolarAngle = Math.PI * .48;

    const plant = buildConcentrator({processCutaway: true});
    plant.name = 'Tanga conceptual processing plant';
    scene.add(plant);
    // The end-use pathways are a separate illustrative model with many
    // extruded flakes and product-detail meshes. Keep them out of the initial
    // factory build and allocate them only when a viewer opens a pathway.
    let endUseScene: ReturnType<typeof createMetallurgyEndUseScene> | null = null;
    element.dataset.endUseSceneLoaded = 'false';
    function getEndUseScene() {
      if (!endUseScene) {
        endUseScene = createMetallurgyEndUseScene();
        scene.add(endUseScene.root);
        element!.dataset.endUseSceneLoaded = 'true';
      }
      return endUseScene;
    }
    function setEndUseHeroFocus(route: MetallurgyEndUseRoute, active: boolean) {
      getEndUseScene().setHeroFocus(route, active);
      if (element) element.dataset.endUseHeroFocus = String(active);
    }
    const roofs = plant.children.filter((object): object is RoofMesh => object instanceof THREE.Mesh && Boolean(object.userData.plantRoof));
    roofs.forEach(roof => {
      roof.userData.roofBaseZ = roof.position.z;
      const cloneRoofMaterial=(material:THREE.Material)=>{const clone=material.clone();clone.onBeforeCompile=material.onBeforeCompile;clone.customProgramCacheKey=material.customProgramCacheKey;return clone;};
      if (Array.isArray(roof.material)) roof.material = roof.material.map(cloneRoofMaterial);
      else roof.material = cloneRoofMaterial(roof.material);
    });
    // Fit the authored overview to the closed campus, never to lifted roofs or
    // moving markers. Reset must recover one stable whole-plant composition.
    const overviewBounds = new THREE.Box3().setFromObject(plant);

    const lowPower = lowPowerPresentation();
    const processMotion = createPlantProcessMotion(plant, !lowPower);
    const ground = createMetallurgyLandscape(plant.scale);
    scene.add(ground);
    stabilizeSceneMaterialAppearance(scene);
    element.dataset.studioLight = 'loading';
    const releaseStudioLight = loadStudioLighting(renderer, plant, status => {
      element.dataset.studioLight = status;
      dirty = true;
    });
    // A brighter, neutral exhibit recipe keeps the architectural shells and
    // process equipment readable against the ground without washing out their
    // materials. These lights stay fixed in site space while the camera orbits.
    const hemi = new THREE.HemisphereLight(0xf1f8ff, 0x697778, 1.15);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
    sun.position.set(-460, 440, 290); sun.castShadow = true;
    sun.shadow.mapSize.set(lowPower ? 1024 : 2048, lowPower ? 1024 : 2048);
    sun.shadow.camera.left = -185; sun.shadow.camera.right = 185;
    sun.shadow.camera.top = 185; sun.shadow.camera.bottom = -185; sun.shadow.camera.far = 1500; sun.shadow.normalBias = .06;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xc6ddf4, .68); fill.position.set(400, 180, -350); scene.add(fill);
    const rim = new THREE.DirectionalLight(0x4cc9ff, 0); rim.position.set(-420, 260, -520); scene.add(rim);

    // Blueprint look, applied only while the deck is in Cinema so Inspect keeps the daylight exhibit.
    let blueprintOn = false, edgesBuilt = false, postStack: PostStack | null = null, lastRatio = 1;
    const edgeGeometries: THREE.BufferGeometry[] = [];
    const edgeMaterial = new THREE.LineBasicMaterial({color: BLUEPRINT_EDGE, transparent: true, opacity: .75, toneMapped: false});
    const blueprintGrid = new THREE.GridHelper(1400, 70, 0x2a7fa0, 0x12303c);
    blueprintGrid.position.y = overviewBounds.min.y - .2; blueprintGrid.visible = false; scene.add(blueprintGrid);
    function buildEdges() {
      edgesBuilt = true;
      plant.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry || mesh.userData.plantRoof) return;
        if ((mesh.geometry.attributes.position?.count ?? 0) > 6000) return;
        const edges = new THREE.EdgesGeometry(mesh.geometry, 28);
        edgeGeometries.push(edges);
        const line = new THREE.LineSegments(edges, edgeMaterial);
        line.userData.blueprintEdge = true;
        mesh.add(line);
      });
    }
    // Light concrete (the plant pad and slabs) blows out under bloom; hold it to a dark blueprint tone.
    const concreteStates: Array<{material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial; color: THREE.Color; emissive?: THREE.Color; roughness?: number}> = [];
    function collectConcrete() {
      const seen = new Set<THREE.Material>();
      const consider = (mesh: THREE.Mesh) => {
        const material = mesh.material;
        if (Array.isArray(material) || seen.has(material)) return;
        // The pad and slabs use unlit MeshBasicMaterial; they bloom hardest of all.
        if (material instanceof THREE.MeshStandardMaterial) {
          seen.add(material);
          concreteStates.push({material, color: material.color.clone(), emissive: material.emissive.clone(), roughness: material.roughness});
        } else if (material instanceof THREE.MeshBasicMaterial) {
          seen.add(material);
          concreteStates.push({material, color: material.color.clone()});
        }
      };
      for (const name of ['Plant pad', 'Plant yard hardstand finish']) {
        const pad = plant.getObjectByName(name) as THREE.Mesh | undefined;
        if (pad?.isMesh) consider(pad);
      }
      // Every other light surface (cladding, roofs, slabs) would also blow out under bloom.
      plant.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry || Array.isArray(mesh.material) || mesh.userData.blueprintEdge) return;
        const material = mesh.material as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
        if (!(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial) || (material.toneMapped === false && !material.userData.blueprintDim)) return;
        const lum = material.color ? (material.color.r + material.color.g + material.color.b) / 3 : 0;
        if (lum > .3 || material.userData.blueprintDim) consider(mesh);
      });
    }
    function applyBlueprint(on: boolean) {
      blueprintOn = on;
      if (!concreteStates.length) collectConcrete();
      element!.dataset.blueprintMaterials = String(concreteStates.length);
      concreteStates.forEach(({material, color, emissive, roughness}) => {
        const lit = material instanceof THREE.MeshStandardMaterial ? material : null;
        if (on) { material.color.copy(color).multiplyScalar(lit ? .14 : .1).lerp(BLUEPRINT_TINT, .55); if (lit) { lit.emissive.set(0x02080c); lit.roughness = .8; } }
        else { material.color.copy(color); if (lit && emissive && roughness !== undefined) { lit.emissive.copy(emissive); lit.roughness = roughness; } }
      });
      if (on && !edgesBuilt) buildEdges();
      plant.traverse(object => { if (object.userData.blueprintEdge) object.visible = on; });
      hemi.intensity = on ? .28 : 1.15; hemi.color.set(on ? 0x6fa8c8 : 0xf1f8ff); hemi.groundColor.set(on ? 0x0b1218 : 0x697778);
      sun.intensity = on ? .7 : 2.2; fill.intensity = on ? .2 : .68; rim.intensity = on ? 3.4 : 0;
      blueprintGrid.visible = on;
      if (!on && plant.visible) {
        // Leaving Cinema: restore the daylight exhibit the blueprint loop overrode each frame.
        scene.background = exhibitSky;
        scene.fog = landscapeHaze;
        landscapeHaze.color.copy(exhibitSky);
        ground.visible = true;
      }
      if (on && !lowPower) {
        postStack ??= createPostStack(renderer, scene, camera, 'high', {exposure: 1, bloomStrength: .28, bloomThreshold: .85});
        postStack?.setSize(element!.clientWidth, element!.clientHeight, lastRatio);
      } else {
        configurePresentationRenderer(renderer, 'metallurgy');
      }
      dirty = true;
    }

    const target = new THREE.Vector3(), fromTarget = new THREE.Vector3(), destination = new THREE.Vector3(), fromPosition = new THREE.Vector3(), approachPosition = new THREE.Vector3();
    // Lower the overview orbit to show more façade and spread the campus across
    // the widescreen canvas; fitOverview still frames the complete boundary.
    const overviewDirection = new THREE.Vector3(1.1, .68, 1.25).normalize();
    const direction = overviewDirection.clone();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionPreference = () => { setReduceMotion(reducedMotion.matches); if (reducedMotion.matches) stopPlantTour(); dirty = true; };
    onMotionPreference();
    reducedMotion.addEventListener('change', onMotionPreference);
    const roofState = new Map<RoofMesh, {z: number; opacity: number}>();
    roofs.forEach(roof => roofState.set(roof, {z: roof.position.z, opacity: 1}));

    function fitOverview(animate: boolean) {
      selected = stageRef.current;
      direction.copy(overviewDirection);
      target.set(0, 0, 0);
      const bounds = overviewBounds;
      const size = bounds.getSize(new THREE.Vector3());
      // The campus has its water allowance and approach yard at the near edge.
      // Aim below the low edge so near-side features clear the canvas caption
      // while the far perimeter keeps a small but visible top margin.
      target.y = bounds.min.y - Math.max(8, size.y * .17);
      const fitCamera = new THREE.PerspectiveCamera(camera.fov, camera.aspect, .1, 4000);
      let distance = Math.max(size.x, size.z) * .8;
      for (let iteration = 0; iteration < 5; iteration++) {
        fitCamera.position.copy(target).addScaledVector(direction, distance);
        fitCamera.lookAt(target); fitCamera.updateMatrixWorld();
        let extent = 0;
        for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
          const point = new THREE.Vector3(x, y, z).project(fitCamera);
          extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
        }
        distance *= Math.max(.1, extent / .76);
      }
      // Keep the full campus, fence, yard and near-side water allowance in
      // frame while giving the buildings more of the widescreen exhibit area.
      // This close overview keeps the site readable at laptop width without
      // replacing the whole-campus reset with a detail shot.
      distance = Math.max(120, distance * .62);
      destination.copy(target).addScaledVector(direction, distance);
      moveCamera(animate);
    }
    function frameStage(next: ProcessId, animate: boolean) {
      selected = next;
      const item = PROCESS.find(candidate => candidate.id === next) ?? PROCESS[0];
      target.set(item.point[0], item.point[1], item.point[2]);
      if (next === 'flotation') plant.localToWorld(target.set(...FLOTATION_SECTION_ORIGIN).setY(10));
      // Frame the whole working bay, not a close crop of its roof/floor. The
      // flotation hall is the widest stage; product handling spans the longest
      // building. Give each shot enough room for equipment and roof-cutaway
      // context, then lower the view so the interior reads as a plant space.
      const distanceByStage:Record<ProcessId,number>={feed:96,milling:82,flotation:47,dewatering:96,product:68};
      const distance=distanceByStage[next];
      // Keep the camera above the wall line while showing the equipment from a
      // lower three-quarter angle, instead of looking nearly straight down.
      const localDirection = next === 'flotation'
        ? new THREE.Vector3(.29, .36, -1).normalize()
        // ~38° elevation looks down through the opened roof instead of across neighbouring halls.
        : next === 'dewatering'
          ? new THREE.Vector3(-.55, 1.02, .95).normalize()
          : new THREE.Vector3(.72, 1.0, 1.05).normalize();
      destination.copy(target).addScaledVector(localDirection, distance);
      moveCamera(animate, true);
    }
    function showEndUse(route: MetallurgyEndUseRoute, animate: boolean) {
      scene.fog = null;
      const downstream = getEndUseScene();
      downstream.setRoute(route);
      const heroActive = journeyHeroRevealRef.current && endUseRouteRef.current === route;
      setEndUseHeroFocus(route, heroActive);
      if (heroActive) {
        focusEndUseStep(route, downstream.steps[route].length - 1, false, true);
        downstream.root.visible = true;
        plant.visible = false;
        ground.visible = false;
        scene.background = new THREE.Color(END_USE_BACKGROUND);
        dirty = true;
        return;
      }
      downstream.root.visible = true;
      plant.visible = false;
      ground.visible = false;
      scene.background = new THREE.Color(END_USE_BACKGROUND);
      target.set(34, 17, 0);
      direction.set(.64, .58, 1.2).normalize();
      const horizontalFit = 450 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(.7, camera.aspect));
      const verticalFit = 92 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      // The route is a long, low vignette; preserve a small edge margin while
      // letting it occupy the same confident canvas scale as the plant tour.
      destination.copy(target).addScaledVector(direction, Math.max(245, horizontalFit, verticalFit) * 1.28);
      moveCamera(animate);
      dirty = true;
    }
    function focusEndUseStep(route: MetallurgyEndUseRoute, step: number, animate: boolean, heroDetail = false) {
      const routeTargets = route === 'anode' ? [-128, -34, 44, 82, 202] : [-128, -48, 38, 178];
      const boundedStep = Math.min(routeTargets.length - 1, Math.max(0, step));
      const isAnodeHero = heroDetail && route === 'anode' && boundedStep === 4;
      const isRefractoryHero = heroDetail && route === 'refractory' && boundedStep === 3;
      const targetHeight = isAnodeHero ? 23 : isRefractoryHero ? 40 : route === 'refractory' && boundedStep === 3 ? 42 : route === 'anode' && boundedStep === 3 ? 13 : route === 'anode' && boundedStep === 4 ? 24 : 20;
      // Keep the cell/EV and furnace/brick compositions together while
      // moving the visual center onto the product pair.
      target.set(isAnodeHero ? 202 : isRefractoryHero ? 181 : routeTargets[boundedStep], targetHeight, route === 'anode' && boundedStep === 3 ? 17 : 0);
      if (isRefractoryHero) direction.set(.34, .56, 1.4).normalize();
      else direction.set(.64, .58, 1.2).normalize();
      // Fit the final product vignettes as complete compositions. The
      // refractory hero includes both the furnace cutaway and a brick detail.
      const widths = isAnodeHero ? [178] : isRefractoryHero ? [170] : route === 'anode' ? [86, 116, 142, 146, 148] : [86, 108, 142, 174];
      const heights = isAnodeHero ? [70] : isRefractoryHero ? [102] : route === 'anode' ? [56, 60, 68, 74, 70] : [56, 60, 72, 108];
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const horizontalFit = widths[heroDetail ? 0 : boundedStep] / (2 * tanHalfFov * Math.max(.7, camera.aspect));
      const verticalFit = heights[heroDetail ? 0 : boundedStep] / (2 * tanHalfFov);
      const distance = Math.max(heroDetail ? 40 : 72, horizontalFit, verticalFit) * 1.12;
      destination.copy(target).addScaledVector(direction, distance);
      moveCamera(animate);
      dirty = true;
    }
    function returnToPlant(animate: boolean) {
      journeyHeroRevealRef.current = false;
      if (endUseRouteRef.current) setEndUseHeroFocus(endUseRouteRef.current, false);
      if (endUseScene) endUseScene.root.visible = false;
      plant.visible = true;
      ground.visible = true;
      scene.background = exhibitSky;
      scene.fog = landscapeHaze;
      overviewRef.current = true;
      openRoofRef.current = false;
      roofs.forEach(roof => {
        const state = roofState.get(roof);
        if (state) { state.z = roof.userData.roofBaseZ ?? roof.position.z; state.opacity = 1; }
      });
      fitOverview(animate);
      dirty = true;
    }
    function moveCamera(animate: boolean, throughRoof = false) {
      const damping = controls.enableDamping;
      controls.enableDamping = false; controls.update(); controls.enableDamping = damping;
      fromPosition.copy(camera.position); fromTarget.copy(controls.target);
      approachPosition.copy(fromPosition).lerp(destination, .5);
      approachPosition.y += Math.min(36, fromPosition.distanceTo(destination) * .22);
      cameraStart = performance.now(); userOrbit = false; dirty = true; cameraTour = throughRoof;
      tween = animate && !reducedMotion.matches;
      if (!tween) { camera.position.copy(destination); controls.target.copy(target); controls.update(); }
    }
    function updateRoofTargets() {
      dirty = true;
      roofs.forEach(roof => {
        const selectedRoof = !endUseRouteRef.current && !overviewRef.current && openRoofRef.current && roof.userData.plantStage === stageRef.current;
        const baseZ = roof.userData.roofBaseZ ?? roof.position.z;
        const slideSign = Number(roof.userData.roofSlideSign ?? 0);
        const targetZ = baseZ + (selectedRoof ? slideSign * 26 : 0);
        // Move the pitched roof bays outward at their eaves. The center ridge
        // cap eases back visually so the interior opens without loose parts
        // hovering above the building.
        // Fade the opened bays too, so the equipment reads through the cutaway.
        const targetOpacity = selectedRoof ? (slideSign === 0 ? .1 : .18) : 1;
        const state = roofState.get(roof);
        if (state) { state.z = targetZ; state.opacity = targetOpacity; }
        roof.visible = true;
      });
    }
    viewCommand.current = {frameStage, fitOverview, updateRoofTargets, showEndUse, focusEndUseStep, setEndUseHeroFocus, returnToPlant};
    let driftWeight = 0, driftClock = 0, lastDriftAt = performance.now();
    let hotspotKey = '';
    const hotspotPoint = new THREE.Vector3();
    function publishHotspots(show: boolean) {
      const width = element!.clientWidth, height = element!.clientHeight;
      const next = show && width && height ? PROCESS.map((item, index) => {
        hotspotPoint.set(item.point[0], item.point[1], item.point[2]);
        if (item.id === 'flotation') plant.localToWorld(hotspotPoint.set(...FLOTATION_SECTION_ORIGIN).setY(10));
        hotspotPoint.project(camera);
        return {id: item.id, title: item.title, index, x: Math.round((hotspotPoint.x * .5 + .5) * width), y: Math.round((-hotspotPoint.y * .5 + .5) * height), z: hotspotPoint.z};
      }).filter(spot => spot.z < 1 && spot.x > 24 && spot.x < width - 24 && spot.y > 60 && spot.y < height - 60).map(({z: _z, ...spot}) => spot) : [];
      const key = next.map(spot => `${spot.id}:${spot.x},${spot.y}`).join('|');
      if (key !== hotspotKey) { hotspotKey = key; setHotspots(next); }
    }
    let canvasWidth = 0, canvasHeight = 0;
    const resize = () => {
      const width = element.clientWidth, height = element.clientHeight;
      if (!width || !height) return;
      // Evidence temporarily hides this same canvas. Returning at the same size
      // should preserve the presenter's orbit rather than reframe the stage.
      if (width === canvasWidth && height === canvasHeight) { dirty = true; return; }
      canvasWidth = width; canvasHeight = height;
      const ratio = sizePresentationRenderer(renderer, width, height, window.devicePixelRatio || 1, lowPower ? 1 : 2);
      lastRatio = ratio;
      postStack?.setSize(width, height, ratio);
      element.dataset.renderScale = ratio.toFixed(2);
      camera.aspect = width / height; camera.updateProjectionMatrix();
      if (endUseRouteRef.current) showEndUse(endUseRouteRef.current, false);
      else if (overviewRef.current) fitOverview(false);
      else frameStage(stageRef.current, false);
      dirty = true;
    };
    const observer = new ResizeObserver(resize); observer.observe(element); resize();
    const onChange = () => { dirty = true; };
    const onStart = () => { tween = false; userOrbit = true; stopPlantTour(); window.dispatchEvent(new Event('tanga:manual-exploration')); };
    controls.addEventListener('change', onChange); controls.addEventListener('start', onStart);
    const onContextLost = (event: Event) => {
      event.preventDefault(); contextLost = true; contextWasLost = true; element.dataset.ready = 'false';
      recoveryViewRef.current = {position: camera.position.toArray() as [number, number, number], target: controls.target.toArray() as [number, number, number], fov: camera.fov, processTime: elapsed, endUseRoute: endUseRouteRef.current, journeyTime: journeyElapsed};
      setError('Graphics context lost. The 3D factory will rebuild when graphics recover.');
    };
    const onContextRestored = () => { if (!contextLost) return; contextLost = false; setError('Graphics restored; rebuilding the factory…'); window.setTimeout(() => { if (!disposed) setRendererAttempt(value => value + 1); }, 0); };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

    updateRoofTargets();
    if (recoveryView) {
      // Recreate the industrial scene without discarding the presenter's
      // inspection angle, selected target or process-motion phase.
      if (recoveryView.endUseRoute) {
        const downstream = getEndUseScene();
        downstream.setRoute(recoveryView.endUseRoute);
        downstream.root.visible = true;
        plant.visible = false;
        ground.visible = false;
        scene.background = new THREE.Color(END_USE_BACKGROUND);
        scene.fog = null;
        journeyElapsed = recoveryView.journeyTime ?? 0;
        journeyElapsedRef.current = journeyElapsed;
      }
      target.fromArray(recoveryView.target); destination.fromArray(recoveryView.position);
      fromTarget.copy(target); fromPosition.copy(destination); direction.copy(destination).sub(target).normalize();
      camera.position.copy(destination); camera.fov = recoveryView.fov; camera.updateProjectionMatrix();
      controls.target.copy(target); controls.update(); userOrbit = true; tween = false; cameraTour = false;
      recoveryViewRef.current = null; dirty = true;
    } else if (overviewRef.current) fitOverview(false); else frameStage(stageRef.current, false);
    const draw = (now: number) => {
      if (disposed) return;
      const dt = Math.min(.08, Math.max(0, (now - last) / 1000)); last = now;
      if (!document.hidden && element.getClientRects().length) {
        const inEndUse = Boolean(endUseRouteRef.current);
        const downstream = inEndUse ? getEndUseScene() : null;
        const animateProcess = !inEndUse && !contextLost && !pausedRef.current && !reducedMotion.matches;
        if (animateProcess) elapsed += dt;
        if (plantTourActiveRef.current && animateProcess) {
          plantTourElapsedRef.current += dt;
          const nextTourStep = Math.min(PROCESS.length - 1, Math.floor(plantTourElapsedRef.current / 6));
          if (nextTourStep !== plantTourStepRef.current) showPlantTourStep(nextTourStep);
          if (plantTourElapsedRef.current >= PROCESS.length * 6) {
            plantTourActiveRef.current = false;
            setPlantTourActive(false);
            setPlantTourComplete(true);
            if (fullStoryActiveRef.current) {
              // Keep the transition evidence-led: the five-area facility tour
              // completes first, then the separate illustrative anode route
              // starts with its own explicit qualification boundary.
              endUseRouteRef.current = 'anode';
              journeyElapsedRef.current = 0;
              journeyStepRef.current = 0;
              journeyActiveRef.current = true;
              setEndUseRoute('anode');
              setJourneyStep(0);
              setJourneyComplete(false);
              setJourneyActive(true);
              window.dispatchEvent(new Event('tanga:manual-exploration'));
            }
          }
        }
        const activity=processMotion.update(dt, overviewRef.current?'overview':selected, animateProcess&&(overviewRef.current||openRoofRef.current), coarseFractionRef.current);
        if (inEndUse) journeyElapsed = journeyElapsedRef.current;
        const journeyRunning = inEndUse && journeyActiveRef.current && !contextLost && !pausedRef.current && !reducedMotion.matches;
        if (journeyRunning) {
          journeyElapsed = Math.min(downstream!.duration, journeyElapsed + dt);
          journeyElapsedRef.current = journeyElapsed;
          const route = endUseRouteRef.current;
          const currentJourneyStep = route ? Math.min(downstream!.steps[route].length - 1, Math.floor(journeyElapsed / 6)) : 0;
          if (currentJourneyStep !== journeyStepRef.current) {
            journeyStepRef.current = currentJourneyStep;
            setJourneyStep(currentJourneyStep);
            if (route && currentJourneyStep === downstream!.steps[route].length - 1) journeyHeroRevealRef.current = false;
            if (route) focusEndUseStep(route, currentJourneyStep, true);
          }
          // Finish each pathway with a deliberate product close-up: the EV
          // battery-cell anode, or the graphite-bearing refractory working face.
          // This is a camera beat only; process timing and reported evidence do
          // not change. Reduced motion skips this secondary camera move.
          const routeFinalStep = route ? downstream!.steps[route].length - 1 : -1;
          if (route && currentJourneyStep === routeFinalStep && journeyElapsed - routeFinalStep * 6 >= 3 && !journeyHeroRevealRef.current && !userOrbit) {
            journeyHeroRevealRef.current = true;
            setEndUseHeroFocus(route, true);
            focusEndUseStep(route, currentJourneyStep, true, true);
          }
          if (journeyElapsed >= downstream!.duration) {
            journeyActiveRef.current = false;
            setJourneyActive(false);
            setJourneyComplete(true);
            if (fullStoryActiveRef.current) {
              fullStoryActiveRef.current = false;
              setFullStoryActive(false);
            }
            dirty = true;
          }
        }
        let roofMoving = false;
        roofs.forEach(roof => {
          const state = roofState.get(roof); if (!state) return;
          const positionDelta = state.z - roof.position.z;
          dirty ||= positionDelta !== 0;
          if (Math.abs(positionDelta) > .01) {
            roof.position.z = reducedMotion.matches ? state.z : roof.position.z + positionDelta * Math.min(1, dt * 5);
            roofMoving = true;
          } else roof.position.z = state.z;
          (Array.isArray(roof.material) ? roof.material : [roof.material]).forEach(current => {
            const material = current as THREE.MeshStandardMaterial;
            const opacityDelta = state.opacity - material.opacity;
            dirty ||= opacityDelta !== 0;
            if (Math.abs(opacityDelta) > .001) {
              material.opacity = reducedMotion.matches ? state.opacity : material.opacity + opacityDelta * Math.min(1, dt * 4);
              roofMoving = true;
            } else material.opacity = state.opacity;
            const transparent = material.opacity < .999;
            if (material.transparent !== transparent) { material.transparent = transparent; material.needsUpdate = true; }
            material.depthWrite = material.opacity > .55;
          });
        });
        element.dataset.roofSettled = String(!roofMoving);
        dirty ||= roofMoving;
        if (tween && !userOrbit) {
          const progress = reducedMotion.matches ? 1 : cameraEase((now - cameraStart) / (cameraTour ? 2100 : 900));
          if (cameraTour) camera.position.copy(fromPosition).multiplyScalar((1-progress)**2)
            .addScaledVector(approachPosition, 2*progress*(1-progress)).addScaledVector(destination, progress**2);
          else camera.position.lerpVectors(fromPosition, destination, progress);
          controls.target.lerpVectors(fromTarget, target, progress);
          if (progress >= 1) { tween = false; cameraTour = false; }
          dirty = true;
        }
        if (inEndUse && (dirty || journeyRunning || tween)) {
          const journey = downstream!.update(journeyElapsed, journeyRunning);
          element.dataset.endUseRoute = journey.route;
          element.dataset.endUseStep = String(journey.step);
          element.dataset.endUseProgress = journey.progress.toFixed(3);
          element.dataset.endUseComplete = String(journey.complete);
          dirty = true;
        }
        controls.update();
        const wantBlueprint = plant.visible && element.closest('[data-lighting="blueprint"]') !== null;
        if (wantBlueprint !== blueprintOn) applyBlueprint(wantBlueprint);
        if (blueprintOn) {
          // Other code paths reset the sky and ground; hold the blueprint ground each frame.
          scene.background = BLUEPRINT_BG;
          if (scene.fog) scene.fog.color.copy(BLUEPRINT_BG);
          ground.visible = false;
        }
        if (!contextLost && (dirty || animateProcess || tween)) {
          // Cinema only: slow render-only orbit once the camera has landed; undone right after rendering.
          // Ease the drift in after a fly-in lands and out when the presenter orbits; hovering a hotspot freezes it.
          const driftNow = performance.now(), driftStep = Math.min(.1, (driftNow - lastDriftAt) / 1000); lastDriftAt = driftNow;
          const driftWanted = blueprintOn && !tween && !userOrbit && !reducedMotion.matches;
          driftWeight += ((driftWanted ? 1 : 0) - driftWeight) * Math.min(1, driftStep * (driftWanted ? .5 : 4));
          if (driftWanted && !hotspotHoldRef.current) driftClock += driftStep;
          const drift = driftWeight > .001;
          const restore = drift ? camera.position.clone() : null;
          if (drift) {
            camera.position.sub(controls.target).applyAxisAngle(METALLURGY_DRIFT_AXIS, Math.sin(driftClock * .07) * METALLURGY_DRIFT_YAW * driftWeight).add(controls.target);
            camera.lookAt(controls.target);
          }
          publishHotspots(plant.visible && !tween && element.closest('.tanga-deck--cinema') !== null);
          if (blueprintOn && postStack) postStack.render(elapsed); else renderer.render(scene, camera);
          if (restore) { camera.position.copy(restore); camera.lookAt(controls.target); }
          dirty = false;
          element.dataset.cameraPosition = JSON.stringify(camera.position.toArray());
          element.dataset.cameraTarget = JSON.stringify(controls.target.toArray());
          element.dataset.processTime = elapsed.toFixed(3);
          element.dataset.processActivity = JSON.stringify(activity);
          element.dataset.renderCount = String(renderer.info.render.frame);
        }
      }
      element.dataset.motion = document.hidden || !element.getClientRects().length ? 'hidden' : reducedMotion.matches ? 'reduced' : pausedRef.current ? 'paused' : 'playing';
      element.dataset.cameraSettled = String(!tween);
      element.dataset.ready = contextLost ? 'false' : 'true';
      element.dataset.stage = selected;
      element.dataset.roofOpen = String(openRoofRef.current && !overviewRef.current);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      disposed = true; cancelAnimationFrame(frame); observer.disconnect(); controls.dispose(); viewCommand.current = null;
      releaseStudioLight(!contextWasLost);
      reducedMotion.removeEventListener('change', onMotionPreference);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      // A lost WebGL context already released its GPU objects. Three.js keeps
      // VAO/program handles from before the loss, so disposing those resources
      // after the browser restores the context sends invalid deletes into the
      // new context and floods the console. Let the detached renderer/scene be
      // collected in that case; keep normal disposal for ordinary unmounts.
      if (!contextWasLost) {
        const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
        scene.traverse(object => {
          if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
            geometries.add(object.geometry);
            for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
              materials.add(material);
              if (material instanceof THREE.PointsMaterial) material.map?.dispose();
            }
          }
        });
        geometries.forEach(geometry => geometry.dispose()); materials.forEach(entry => entry.dispose());
        edgeGeometries.forEach(geometry => geometry.dispose()); edgeMaterial.dispose(); postStack?.dispose();
        sun.shadow.dispose(); renderer.dispose(); renderer.forceContextLoss();
      }
      renderer.domElement.remove();
    };
  }, [rendererAttempt, modelsReady]);

  useEffect(() => {
    if (overview) viewCommand.current?.fitOverview(true);
    else viewCommand.current?.frameStage(stage, true);
  }, [overview, stage]);
  useEffect(() => { viewCommand.current?.updateRoofTargets(); }, [overview, stage, openRoof]);
  useEffect(() => {
    if (endUseRoute) viewCommand.current?.showEndUse(endUseRoute, true);
    else if (viewCommand.current) viewCommand.current.returnToPlant(true);
  }, [endUseRoute]);

  const selected = PROCESS.find(item => item.id === stage) ?? PROCESS[0];
  const result = MET_GROUPS[sample];
  const routeSteps = endUseRoute ? (endUseRoute === 'anode' ? ['Shape', 'Purify', 'Coat & heat', 'Electrode line', 'Anode cell cutaway'] : ['Blend', 'Press', 'MgO–C brick', 'Lining detail']) : [];
  const routeTitle = endUseRoute === 'anode' ? 'EV battery anode pathway' : 'Steelmaking refractory pathway';
  const routeDescription = endUseRoute === 'anode'
    ? [
      'Illustrative flake shaping and size classification begin a possible downstream anode-material route.',
      'Purification, washing and filtration are shown as illustrative downstream steps.',
      'A conceptual coating and heat-treatment line prepares material for later electrode production.',
      'Graphite active material is shown coating copper foil before passing through calender rollers.',
      'Cell cutaway: Li⁺ moves toward graphite during charging; the EV is illustrative end-use context.',
    ][journeyStep] ?? 'An illustrative downstream route from concentrate to anode material and an EV context.'
    : [
      'Illustrative blending combines graphite with a magnesia refractory batch.',
      'A conceptual press forms a magnesia-carbon refractory brick.',
      'The cutaway highlights a graphite-bearing working face in the brick.',
      'A conceptual MgO–C brick seats into an exposed furnace lining to show an illustrative refractory application.',
    ][journeyStep] ?? 'An illustrative graphite pathway into a magnesia-carbon refractory application.';
  function openEndUse() {
    stopPlantTour();
    fullStoryActiveRef.current = false;
    setFullStoryActive(false);
    endUseRouteRef.current = 'anode';
    journeyElapsedRef.current = 0;
    journeyHeroRevealRef.current = false;
    journeyActiveRef.current = false;
    journeyStepRef.current = 0; setJourneyStep(0); setJourneyActive(false); setJourneyComplete(false);
    setEndUseRoute('anode');
    window.dispatchEvent(new Event('tanga:manual-exploration'));
  }
  function chooseEndUseRoute(route: MetallurgyEndUseRoute) {
    fullStoryActiveRef.current = false;
    setFullStoryActive(false);
    const sameRoute = endUseRouteRef.current === route;
    endUseRouteRef.current = route;
    journeyElapsedRef.current = 0;
    journeyHeroRevealRef.current = false;
    journeyActiveRef.current = false;
    journeyStepRef.current = 0; setJourneyStep(0); setJourneyActive(false); setJourneyComplete(false);
    setEndUseRoute(route);
    if (sameRoute) viewCommand.current?.showEndUse(route, true);
    window.dispatchEvent(new Event('tanga:manual-exploration'));
  }
  function playEndUseJourney() {
    if (!endUseRoute) return;
    fullStoryActiveRef.current = false;
    setFullStoryActive(false);
    journeyElapsedRef.current = 0;
    journeyHeroRevealRef.current = false;
    viewCommand.current?.setEndUseHeroFocus(endUseRoute, false);
    if (reduceMotion) {
      const finalStep = endUseRoute === 'anode' ? 4 : 3;
      journeyElapsedRef.current = (finalStep + 1) * 6;
      journeyActiveRef.current = false;
      journeyStepRef.current = finalStep; setJourneyActive(false); setJourneyComplete(true); setJourneyStep(finalStep);
      journeyHeroRevealRef.current = true;
      viewCommand.current?.setEndUseHeroFocus(endUseRoute, true);
      viewCommand.current?.focusEndUseStep(endUseRoute, finalStep, false, true);
      const element = host.current;
      if (element) {
        element.dataset.endUseRoute = endUseRoute;
        element.dataset.endUseStep = String(finalStep);
        element.dataset.endUseProgress = '1.000';
        element.dataset.endUseComplete = 'true';
      }
      return;
    }
    journeyActiveRef.current = true;
    journeyStepRef.current = 0; setJourneyStep(0); setJourneyComplete(false); setJourneyActive(true);
    viewCommand.current?.focusEndUseStep(endUseRoute, 0, true);
    window.dispatchEvent(new Event('tanga:manual-exploration'));
  }
  function returnToFactory() {
    stopPlantTour();
    fullStoryActiveRef.current = false;
    setFullStoryActive(false);
    endUseRouteRef.current = null;
    journeyHeroRevealRef.current = false;
    journeyActiveRef.current = false;
    setJourneyActive(false); setJourneyComplete(false); setEndUseRoute(null);
    setOverview(true); setOpenRoof(false); overviewRef.current = true; openRoofRef.current = false;
    window.dispatchEvent(new Event('tanga:manual-exploration'));
  }
  useEffect(() => {
    if (!authoredShot) return;
    stopPlantTour();
    setShowEvidence(authoredShot === 'testwork');
    if (authoredShot === 'flotation') {
      showPlantTourStep(PROCESS.findIndex(item => item.id === 'flotation'));
    } else if (authoredShot === 'samples') {
      overviewRef.current = true;
      openRoofRef.current = false;
      setOverview(true);
      setOpenRoof(false);
      viewCommand.current?.fitOverview(true);
    }
  }, [authoredShot]);

  // Keep the scene host mounted while reading evidence. Its render loop sleeps
  // when hidden, and the same renderer/camera resumes on return.
  return <>
    {showEvidence && <MetallurgyEvidenceBoard selected={sample} onSelect={setSample} onEquipment={() => setShowEvidence(false)} onBack={() => setShowEvidence(false)} />}
    <section className="tanga-process-exhibit tanga-process-exhibit--factory" aria-label={endUseRoute ? 'Illustrative downstream graphite end-use pathways' : 'Conceptual graphite processing facility'} data-inspection={endUseRoute ?? 'factory'} data-lighting={blueprint ? 'blueprint' : 'daylight'} hidden={showEvidence}>
    <header className="tanga-factory-header">
      <div><small>{endUseRoute ? 'DOWNSTREAM USE · ILLUSTRATIVE PATHWAY' : 'PROCESSING CONCEPT · ILLUSTRATIVE 3D FACILITY'}</small><h2>{endUseRoute ? 'From graphite concentrate to end use.' : 'One connected process. Five areas to inspect.'}</h2></div>
      <div className="tanga-process-actions">
        {endUseRoute ? <>
          <button type="button" aria-label={fullStoryActive ? 'Stop full metallurgy story and return to the plant' : 'Return to processing plant'} onClick={returnToFactory}>{fullStoryActive ? 'Stop full story' : '← Plant tour'}</button>
          <button type="button" disabled={fullStoryActive} onClick={playEndUseJourney}>{fullStoryActive ? 'Full story · playing' : journeyComplete ? 'Replay pathway' : journeyActive ? 'Journey playing' : 'Play pathway'}</button>
        </> : <>
          <button type="button" aria-label="Reset camera to whole-plant overview" title="Reset camera to whole-plant overview" onClick={() => { stopPlantTour(); if (overviewRef.current) viewCommand.current?.fitOverview(true); setOverview(true); setOpenRoof(false); overviewRef.current = true; openRoofRef.current = false; window.dispatchEvent(new Event('tanga:manual-exploration')); }}>Whole plant</button>
          <button type="button" aria-pressed={blueprint} onClick={() => setBlueprint(value => !value)}>Blueprint lighting</button>
          {!overview && <button type="button" onClick={() => { stopPlantTour(); setOverview(false); overviewRef.current = false; frameRoofToggle(); window.dispatchEvent(new Event('tanga:manual-exploration')); }}> {openRoof ? 'Close selected roof' : 'Open selected roof'}</button>}
          <button type="button" className="tanga-factory-tour-button" disabled={reduceMotion} title={reduceMotion ? 'Use the five stage buttons and end-use controls to explore without camera motion.' : 'Play the 30-second plant tour, then continue through the illustrative 30-second EV-anode pathway.'} aria-pressed={plantTourActive || fullStoryActive} onClick={() => plantTourActive ? stopPlantTour() : startPlantTour(true)}>{plantTourActive ? 'Stop story' : plantTourComplete ? 'Replay full story' : reduceMotion ? 'Story · reduced motion' : 'Play full story'}</button>
        </>}
        <button type="button" onClick={onToggle} aria-pressed={paused || reduceMotion} disabled={reduceMotion} title={reduceMotion ? 'Reduced motion is enabled in your device settings' : undefined}>{reduceMotion ? 'Motion reduced' : paused ? 'Play process motion' : 'Pause process motion'}</button>
      </div>
    </header>
    <div className="tanga-process-stage-strip">{endUseRoute ? <nav className="tanga-enduse-routes" aria-label="Choose an illustrative graphite downstream route">
      <button type="button" aria-pressed={endUseRoute === 'anode'} onClick={() => chooseEndUseRoute('anode')}><span>01</span><strong>EV battery anode</strong><small>Shaped · purified · coated</small></button>
      <button type="button" aria-pressed={endUseRoute === 'refractory'} onClick={() => chooseEndUseRoute('refractory')}><span>02</span><strong>Steelmaking refractory</strong><small>Magnesia-carbon brick</small></button>
    </nav> : <nav className="tanga-process-stages tanga-factory-stages" aria-label="Processing facility areas">
      {PROCESS.map((item, index) => <button type="button" key={item.id} aria-pressed={!overview && stage === item.id} aria-current={plantTourActive && plantTourStep === index ? 'step' : undefined} data-tour-step={plantTourActive && plantTourStep === index ? 'active' : undefined} onClick={() => { stopPlantTour(); showPlantTourStep(index); setPlantTourComplete(false); window.dispatchEvent(new Event('tanga:manual-exploration')); }}><b>0{index + 1}</b><span>{item.title}</span></button>)}
    </nav>}</div>
    <div className="tanga-factory-body">
      <div className="tanga-process-scene tanga-factory-scene"><div ref={host} className="tanga-process-canvas" data-stage={stage}>
        {/* Cinema-only (CSS): return from a hotspot fly-in to the whole campus. */}
        {!overview && !endUseRoute && <button type="button" className="tanga-factory-cinema-back" onClick={() => { stopPlantTour(); if (overviewRef.current) viewCommand.current?.fitOverview(true); setOverview(true); setOpenRoof(false); overviewRef.current = true; openRoofRef.current = false; viewCommand.current?.fitOverview(true); }}>↺ Whole plant</button>}
        {hotspots.length > 0 && <div className="tanga-factory-hotspots">{hotspots.map(spot => (
          <button key={spot.id} type="button" className="tanga-factory-hotspot" style={{left: spot.x, top: spot.y, '--spot': spot.index} as CSSProperties} aria-label={`Fly to ${spot.title}`}
            onPointerEnter={() => { hotspotHoldRef.current = true; }} onPointerLeave={() => { hotspotHoldRef.current = false; }}
            onFocus={() => { hotspotHoldRef.current = true; }} onBlur={() => { hotspotHoldRef.current = false; }}
            onClick={() => { stopPlantTour(); showPlantTourStep(spot.index); setPlantTourComplete(false); window.dispatchEvent(new Event('tanga:manual-exploration')); }}>
            <i aria-hidden="true"/><span><b>{String(spot.index + 1).padStart(2, '0')}</b>{spot.title}</span>
          </button>))}</div>}
        <span key={endUseRoute ? `${endUseRoute}-${journeyStep}` : overview ? 'overview' : stage} className="tanga-cinematic-scan" aria-hidden="true"/>
      </div>
        {error && <div className="tanga-factory-error" role="alert"><strong>3D view unavailable</strong><span>{error}</span><div><button type="button" onClick={() => { setError(''); setRendererAttempt(value => value + 1); }}>Retry factory view</button><button type="button" onClick={() => setShowEvidence(true)}>Open laboratory evidence</button></div></div>}
        <div className="tanga-process-caption"><span>{endUseRoute ? `${routeTitle} · ${journeyStep + 1} / ${String(routeSteps.length).padStart(2, '0')} · ${routeSteps[journeyStep]}` : overview ? 'Facility overview · connected campus and process route' : selected.id === 'flotation' ? 'Flotation cell · illustrative section' : selected.id === 'product' ? 'Sizing screen · illustrative split' : `${selected.title} · ${openRoof ? 'roof cutaway' : 'selected area'}`}</span><small>Drag to orbit · scroll to zoom · {endUseRoute ? 'Plant tour returns to the connected facility' : 'Whole plant restores overview'}</small></div>
      </div>
      <aside className="tanga-factory-inspector" data-stage={overview ? 'overview' : selected.id} aria-live="polite">
        {endUseRoute ? <>
          <small className="tanga-process-kicker">ILLUSTRATIVE DOWNSTREAM PATHWAY</small>
          <h3>{routeTitle}</h3>
          <p className="tanga-process-explanation">{routeDescription}</p>
          <ol className="tanga-enduse-steps" aria-label="Pathway stages">{routeSteps.map((label, index) => <li key={label} aria-current={journeyStep === index ? 'step' : undefined} data-complete={journeyStep > index || journeyComplete}><span>0{index + 1}</span><strong>{label}</strong></li>)}</ol>
          <p className="tanga-enduse-boundary">Illustrative end-use scene only. Tanga’s reported testwork does not establish this conversion route, product specification or qualification.</p>
        </> : <>
          <small className="tanga-process-kicker">{plantTourActive ? `${fullStoryActive ? 'FULL STORY' : 'GUIDED TOUR'} · STOP ${String(plantTourStep + 1).padStart(2, '0')} / 05` : overview ? 'FACILITY OVERVIEW' : `AREA ${String(PROCESS.findIndex(item => item.id === stage) + 1).padStart(2, '0')} / 05`}</small>
          <h3>{overview ? 'A single connected campus' : selected.title}</h3>
          <p className="tanga-process-explanation">{overview ? 'Concept route: feed receiving, preparation, flotation, dewatering and product handling. Layout and equipment are illustrative.' : selected.description}</p>
          {!overview && <dl className="tanga-factory-flow"><div><dt>Input</dt><dd>{selected.input}</dd></div><div><dt>Output</dt><dd>{selected.output}</dd></div></dl>}
          {!overview&&<>{selected.id!=='product'&&<p className="tanga-factory-motion-note">{selected.motion}</p>}<details className="tanga-factory-operation-basis"><summary>Operation &amp; source basis</summary><p>{selected.basis}</p>{selected.id!=='product'&&<a href={IMO_PROCESS_REPORT} target="_blank" rel="noreferrer">IMO report · Appendix D ↗</a>}</details></>}
          {!overview && selected.id==='flotation' && <>
            <button className="tanga-factory-result" type="button" onClick={() => setShowEvidence(true)} title="Open the full laboratory results board"><span>IMO LAB · {result.id}</span><strong>{result.carbon}</strong><small>{result.recovery} recovery · {result.coarse} above 150 µm</small></button>
            <div className="tanga-factory-separation" aria-label="Conceptual graphite and gangue separation"><span><i className="is-graphite"/>Froth carries graphite into the launder</span><span><i className="is-gangue"/>The lower outlet carries the tailings stream</span><small>Illustrative flow. Measured grade and recovery are shown above.</small></div>
          </>}
          {!overview && selected.id==='product' && <>
            <div className="tanga-factory-sizing" aria-label={`Illustrative size split for ${result.id}`}>
              <span>ILLUSTRATIVE SCREEN SPLIT · {result.id}</span>
              <div><strong>{result.coarse}</strong><small>+150 µm · reported coarse fraction</small></div>
              <div><strong>{(100-Number.parseFloat(result.coarse)).toFixed(1)}%</strong><small>Passing 150 µm · calculated remainder</small></div>
              <small>Particles and bins are conceptual. No industrial sizing circuit or product specification is established.</small>
            </div>
            <button className="tanga-factory-result tanga-factory-result--link" type="button" onClick={() => setShowEvidence(true)} title="Open the full laboratory results board"><span>LABORATORY EVIDENCE · {result.id}</span><i>Compare all eight test composites ↗</i></button>
          </>}
          {!overview && selected.id!=='flotation' && selected.id!=='product' && <button className="tanga-factory-result" type="button" onClick={() => setShowEvidence(true)}><span>LABORATORY EVIDENCE</span><i>Compare all eight test composites ↗</i></button>}
          {overview && <button className="tanga-factory-result" type="button" onClick={() => setShowEvidence(true)}><span>LABORATORY EVIDENCE</span><strong>8 composites</strong><small>TC, recovery and coarse fraction are separate measures.</small><i>Open comparison board ↗</i></button>}
          {overview && <button className="tanga-factory-pathway-cta" type="button" onClick={openEndUse}><span>NEXT</span><strong>Explore end-use pathways ↗</strong></button>}
          <small className="tanga-factory-disclosure">{selected.id==='product'?'Concept layout · no industrial product specification.':'Concept layout only · no approved location, flowsheet or residue design.'}</small>
        </>}
      </aside>
    </div>
    <footer className="tanga-factory-footer"><span><i aria-hidden="true"/> {endUseRoute ? 'Illustrative downstream pathway' : 'Illustrative process motion'}</span><span>{endUseRoute ? 'These downstream product scenes are separate from the reported Tanga testwork and plant concept.' : 'Speeds and particle counts are display cues · laboratory results remain separate from plant performance'}</span></footer>
  </section></>;

  function frameRoofToggle() {
    setOpenRoof(value => { const next = !value; openRoofRef.current = next; return next; });
    setOverview(false); overviewRef.current = false;
  }

  function showPlantTourStep(index: number) {
    const boundedIndex = Math.max(0, Math.min(PROCESS.length - 1, index));
    const item = PROCESS[boundedIndex];
    plantTourStepRef.current = boundedIndex;
    setPlantTourStep(boundedIndex);
    stageRef.current = item.id;
    overviewRef.current = false;
    openRoofRef.current = true;
    setStage(item.id);
    setOverview(false);
    setOpenRoof(true);
  }

  function startPlantTour(asFullStory = false) {
    if (reduceMotion || endUseRouteRef.current) return;
    fullStoryActiveRef.current = asFullStory;
    setFullStoryActive(asFullStory);
    journeyActiveRef.current = false;
    setJourneyActive(false);
    plantTourElapsedRef.current = 0;
    plantTourStepRef.current = 0;
    plantTourActiveRef.current = true;
    setPlantTourStep(0);
    setPlantTourActive(true);
    setPlantTourComplete(false);
    showPlantTourStep(0);
    window.dispatchEvent(new Event('tanga:manual-exploration'));
  }

  function stopPlantTour() {
    plantTourActiveRef.current = false;
    setPlantTourActive(false);
    fullStoryActiveRef.current = false;
    setFullStoryActive(false);
  }
}
