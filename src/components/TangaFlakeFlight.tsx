'use client';

import {useEffect, useRef} from 'react';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {cameraEase} from '@/lib/deck/presentation-motion';

const BASE = 0x0b0d10;
const TANGA_ORANGE = 0xd96a2a;
const lerp = THREE.MathUtils.lerp;

type Props = {
  /** open: flake orbit then dive toward Tanga. close: reverse, then hold on the flake. */
  direction: 'open' | 'close';
  durationMs?: number;
  onDone: () => void;
};

function buildFlake() {
  const group = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({color: 0x30343a, metalness: 0.95, roughness: 0.3});
  const edge = new THREE.LineBasicMaterial({color: 0xe6e1d8, transparent: true, opacity: 0.5});
  const disposables: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const geometry = new THREE.CylinderGeometry(1 - i * 0.012, 1 - i * 0.012, 0.045, 6);
    const edges = new THREE.EdgesGeometry(geometry);
    disposables.push(geometry, edges);
    const plate = new THREE.Mesh(geometry, metal);
    plate.position.y = (i - 4) * 0.075;
    plate.rotation.y = i * 0.035;
    const outline = new THREE.LineSegments(edges, edge);
    outline.position.copy(plate.position);
    outline.rotation.copy(plate.rotation);
    group.add(plate, outline);
  }
  return {group, dispose: () => { disposables.forEach(g => g.dispose()); metal.dispose(); edge.dispose(); }};
}

/** Procedural graphite flake: orbit, then dive (open) — or the reverse (close). */
export default function TangaFlakeFlight({direction, durationMs = 7000, onDone}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({antialias: true}); } catch { doneRef.current(); return; }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BASE);
    scene.fog = new THREE.Fog(BASE, 6, 16);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    const rim = new THREE.PointLight(TANGA_ORANGE, 14, 12);
    rim.position.set(-3, 0.6, -2.5);
    scene.add(rim, new THREE.DirectionalLight(0xe6e1d8, 1.4));
    const flake = buildFlake();
    flake.group.rotation.x = 0.35;
    scene.add(flake.group);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 40);

    const resize = () => {
      const w = host.clientWidth || 1, h = host.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    window.addEventListener('resize', resize);

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const closing = direction === 'close';
    const start = performance.now();
    let frame = 0;
    let finished = false;
    const pose = (t: number, elapsed: number) => {
      const orbit = Math.min(1, t / 0.62);
      const dive = cameraEase(Math.max(0, (t - 0.62) / 0.38));
      const angle = 0.4 + cameraEase(orbit) * Math.PI * 1.1 + elapsed * 0.05;
      const radius = lerp(lerp(6.2, 4.2, orbit), 0.9, dive);
      const height = lerp(lerp(1.7, 1.0, orbit), 0.9, dive);
      camera.position.set(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
      camera.lookAt(0, lerp(0, -0.1, dive), 0);
      camera.fov = lerp(38, 62, dive);
      camera.updateProjectionMatrix();
    };
    const tick = () => {
      const elapsed = (performance.now() - start) / 1000;
      const raw = reduced ? 1 : Math.min(1, (elapsed * 1000) / durationMs);
      pose(closing ? 1 - raw : raw, elapsed);
      flake.group.rotation.z = elapsed * 0.08;
      // Open fades out over its final 20% to reveal the video behind it.
      host.style.opacity = closing ? '1' : String(1 - Math.max(0, (raw - 0.8) / 0.2));
      host.dataset.progress = raw.toFixed(2);
      renderer.render(scene, camera);
      if (raw >= 1 && !closing && !finished) { finished = true; doneRef.current(); return; }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      finished = true;
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      flake.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Release the GPU context now; leaked contexts make Chrome drop the oldest one (the map).
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [direction, durationMs]);

  useEffect(() => {
    const skip = (event: Event) => {
      if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey || event.altKey)) return;
      doneRef.current();
    };
    window.addEventListener('keydown', skip);
    window.addEventListener('pointerdown', skip);
    return () => { window.removeEventListener('keydown', skip); window.removeEventListener('pointerdown', skip); };
  }, []);

  const label = direction === 'open' ? 'Graphite flake opening sequence' : 'Closing sequence: the graphite flake';
  return <div ref={hostRef} className={`tanga-flake tanga-flake--${direction}`} role="img" aria-label={label}>
    <p className="tanga-flake__caption">{direction === 'open' ? 'Flake graphite · Tanga, Tanzania' : 'Tanga Graphite · Sakariya Mines & Minerals'}</p>
    <p className="tanga-flake__hint">{direction === 'open' ? 'Press any key to skip' : 'Press any key to return'}</p>
  </div>;
}
