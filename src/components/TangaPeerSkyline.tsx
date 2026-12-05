'use client';

import {useEffect, useMemo, useRef} from 'react';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {graphitePeerRows} from '@/data/graphitePeerProjects';
import {createPostStack} from '@/lib/deck/post-stack';
import {lowPowerPresentation} from '@/lib/deck/cinematic-style';

const BASE = 0x0b0d10;
const TANGA_ORANGE = 0xd96a2a;
const HEIGHT_PER_MT = 0.2; // monolith height in scene units per Mt of reported contained graphite
const SPACING = 4.2;
const WIDTH = 2;
const FAR_Z = 46;
const NEAR_Z = 22;
// Every other label drops this many px so neighbours never touch.
const LABEL_STAGGER_PX = 46;
const RISE_DELAY_S = 0.3;
const RISE_STAGGER_S = 0.09;
const RISE_S = 1.1;

/** Peer field as a skyline: one monolith per deposit, height = reported contained graphite. */
type SkylineRow = ReturnType<typeof graphitePeerRows>[number];

export default function TangaPeerSkyline({focusTanga, onSelect}: {focusTanga: boolean; /** Cinema: a label was clicked. */ onSelect?: (row: SkylineRow) => void}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const focusRef = useRef(focusTanga);
  focusRef.current = focusTanga;
  const rows = useMemo(() => graphitePeerRows(true), []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({antialias: true}); } catch { return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    host.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BASE);
    scene.fog = new THREE.Fog(BASE, 32, 90);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = new RoomEnvironment();
    const envTarget = pmrem.fromScene(environment, 0.04);
    environment.dispose();
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.35;
    scene.add(new THREE.AmbientLight(0x6f8fa6, 0.25));
    const rim = new THREE.DirectionalLight(0x7fc8ff, 2.2);
    rim.position.set(-14, 16, -20);
    scene.add(rim);
    // Low warm key from the viewer's side so monolith faces read as graphite, not voids.
    const key = new THREE.DirectionalLight(0xffe2c4, 0.9);
    key.position.set(10, 8, 30);
    scene.add(key);

    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 160);
    const disposables: Array<{dispose: () => void}> = [];
    const row = new THREE.Group();
    const labelAnchors: THREE.Vector3[] = [];
    const tangaIndex = rows.findIndex(project => project.isTanga);
    const tangaX = (tangaIndex - (rows.length - 1) / 2) * SPACING;
    const columns: THREE.Group[] = [];
    rows.forEach((project, index) => {
      const x = (index - (rows.length - 1) / 2) * SPACING;
      const height = Math.max(0.35, project.containedGraphiteMt * HEIGHT_PER_MT);
      const geometry = new THREE.BoxGeometry(WIDTH, height, WIDTH);
      const isTanga = Boolean(project.isTanga);
      const material = new THREE.MeshStandardMaterial(isTanga
        ? {color: 0x3a1d0e, emissive: TANGA_ORANGE, emissiveIntensity: 1.5, metalness: 0.3, roughness: 0.4}
        : {color: 0x46505a, metalness: 0.45, roughness: 0.42});
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.y = height / 2;
      const edgeGeometry = new THREE.EdgesGeometry(geometry);
      const edgeMaterial = new THREE.LineBasicMaterial({color: isTanga ? 0xffa066 : 0xaab4bb, transparent: true, opacity: isTanga ? 0.95 : 0.35, toneMapped: false});
      const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
      edges.position.copy(mesh.position);
      // Lit cap marks the reported tonnage line on each monolith.
      const capGeometry = new THREE.PlaneGeometry(WIDTH, WIDTH);
      const capMaterial = new THREE.MeshBasicMaterial({color: isTanga ? 0xffb27a : 0x9fc4d8, transparent: true, opacity: isTanga ? 0.9 : 0.4, toneMapped: false});
      const cap = new THREE.Mesh(capGeometry, capMaterial);
      cap.rotation.x = -Math.PI / 2;
      cap.position.y = height + 0.005;
      const column = new THREE.Group();
      column.position.x = x;
      column.add(mesh, edges, cap);
      row.add(column);
      columns.push(column);
      disposables.push(geometry, material, edgeGeometry, edgeMaterial, capGeometry, capMaterial);
      labelAnchors.push(new THREE.Vector3(x, 0, WIDTH / 2 + 0.5));
      if (isTanga) {
        const glow = new THREE.PointLight(TANGA_ORANGE, 55, 14, 1.6);
        glow.position.set(0, height + 1.5, 2.5);
        column.add(glow);
      }
    });
    scene.add(row);
    const floorGeometry = new THREE.PlaneGeometry(240, 240);
    const floorMaterial = new THREE.MeshStandardMaterial({color: 0x0b0d10, metalness: 0.9, roughness: 0.38});
    const floor = new THREE.Mesh(floorGeometry, floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const grid = new THREE.GridHelper(160, 80, 0x1d2a31, 0x11181d);
    grid.position.y = 0.01;
    scene.add(grid);
    disposables.push(floorGeometry, floorMaterial, grid);

    const quality = lowPowerPresentation() ? 'low' : 'high';
    const postStack = createPostStack(renderer, scene, camera, quality, {exposure: 1.05, bloomStrength: 0.85, bloomThreshold: 0.5});
    const resize = () => {
      const w = host.clientWidth || 1, h = host.clientHeight || 1;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      renderer.setPixelRatio(ratio);
      renderer.setSize(w, h);
      postStack?.setSize(w, h, ratio);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = performance.now();
    let frame = 0;
    let focus = focusRef.current ? 1 : 0;
    const projected = new THREE.Vector3();
    const tick = () => {
      const elapsed = (performance.now() - start) / 1000;
      // Slow dolly along the row; once Tanga is inserted, ease in and settle on its monolith.
      const target = focusRef.current ? 1 : 0;
      focus = reduced ? target : THREE.MathUtils.lerp(focus, target, 0.025);
      const sweep = reduced ? 0 : Math.sin(elapsed * 0.11) * 3;
      const cameraX = THREE.MathUtils.lerp(sweep, tangaX + 2.2, focus);
      const cameraZ = THREE.MathUtils.lerp(FAR_Z, NEAR_Z, focus);
      camera.position.set(cameraX, 4.2, cameraZ);
      // Aim below the ground line so the tallest monoliths clear the top edge of the frame.
      camera.lookAt(THREE.MathUtils.lerp(sweep * 0.8, tangaX, focus), THREE.MathUtils.lerp(-2, 2.2, focus), 0);
      const w = host.clientWidth, h = host.clientHeight;
      labelAnchors.forEach((anchor, index) => {
        const revealedX = (index - (rows.length - 1) / 2) * SPACING;
        const baselineIndex = index > tangaIndex ? index - 1 : index;
        const baselineX = (baselineIndex - (rows.length - 2) / 2) * SPACING;
        columns[index].visible = index !== tangaIndex || focusRef.current;
        // Monoliths rise from the floor in sequence on entry.
        const rise = reduced ? 1 : THREE.MathUtils.clamp((elapsed - RISE_DELAY_S - index * RISE_STAGGER_S) / RISE_S, 0, 1);
        columns[index].scale.y = Math.max(0.001, 1 - (1 - rise) ** 3);
        columns[index].position.x = index === tangaIndex ? tangaX : THREE.MathUtils.lerp(baselineX, revealedX, focus);
        anchor.x = columns[index].position.x;
        const element = labelRefs.current[index];
        if (!element) return;
        projected.copy(anchor).project(camera);
        element.style.transform = `translate(${((projected.x + 1) / 2) * w}px, ${((1 - projected.y) / 2) * h + (index % 2 ? LABEL_STAGGER_PX : 0)}px) translateX(-50%)`;
      });
      if (postStack) postStack.render(elapsed); else renderer.render(scene, camera);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      disposables.forEach(item => item.dispose());
      postStack?.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Release the GPU context now; leaked contexts make Chrome drop the oldest one (the map).
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [rows]);

  return <div ref={hostRef} className="tanga-skyline" role={onSelect ? 'group' : 'img'} aria-label={focusTanga ? 'Reported contained graphite for ten benchmark projects and Tanga' : 'Reported contained graphite for ten benchmark projects'}>
    <p className="tanga-skyline__basis">Reported contained graphite, Mt · selected benchmark set · height to scale</p>
    {rows.map((project, index) => (!project.isTanga || focusTanga) && <div key={project.project} ref={element => { labelRefs.current[index] = element; }} className="tanga-skyline__label" data-tanga={project.isTanga ? 'true' : undefined}
      role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={onSelect ? `${project.project}, ${project.containedGraphiteMt} Mt. Open in Inspect` : undefined}
      onClick={onSelect ? () => onSelect(project) : undefined}
      onKeyDown={onSelect ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onSelect(project); } } : undefined}>
      <span title={project.project}>{project.project}</span>
      <strong>{project.containedGraphiteMt.toLocaleString(undefined, {maximumFractionDigits: 2})} Mt</strong>
    </div>)}
  </div>;
}
