import * as THREE from 'three';
import {buildHaulTruck, routePosition} from './mine-haulage';
import {cloneBlenderModel} from './blender-models';
import {DEFAULT_REPLAY_SPEED, type SimLeg, type SimResult, type SimRoadId} from './mine-sim';

/**
 * 3D replay of a mine-sim result along the existing generated display routes.
 * Display only: positions come from the simulation timeline, routes are the
 * terrain-draped corridors already drawn in the scene (not surveyed roads).
 */

/** Shared with the workbench so the scene can read state without React re-renders. */
export type OpsBridge = {
  active: boolean;
  playing: boolean;
  result: SimResult | null;
  /** Simulated seconds from 00:00. */
  clockSec: number;
  /** Simulated seconds per real second. */
  speed: number;
  selectedTruck: number | null;
  /** Set by the scene once routes exist. Metres, centre-line. */
  routeLengthM: Partial<Record<SimRoadId, number>>;
  routesReady: boolean;
};

export function createOpsBridge(): OpsBridge {
  return {active: false, playing: true, result: null, clockSec: 6 * 3600, speed: DEFAULT_REPLAY_SPEED, selectedTruck: null, routeLengthM: {}, routesReady: false};
}


export type OpsRoutes = Partial<Record<SimRoadId, THREE.Vector3[]>>;

function polylineLength(points: THREE.Vector3[]) {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += points[i].distanceTo(points[i - 1]);
  return length;
}

/** Terrain-draped straight corridor, used only when the route planner finds nothing. */
export function drapedLine(a: [number, number], b: [number, number], height: (x: number, z: number) => number, stepM = 30) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(2, Math.ceil(length / stepM));
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
    points.push(new THREE.Vector3(x, height(x, z), z));
  }
  return points;
}

function ribbon(points: THREE.Vector3[], halfWidth: number, lift: number) {
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)], next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - prev.x, dz = next.z - prev.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    const p = points[i];
    positions.push(p.x + nx * halfWidth, p.y + lift, p.z + nz * halfWidth, p.x - nx * halfWidth, p.y + lift, p.z - nz * halfWidth);
    if (i > 0) { const a = (i - 1) * 2; indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
}

type TruckRig = {group: THREE.Group; load: THREE.Mesh; legs: SimLeg[]; cursor: number};

const QUEUE_SPACING_M = 48;

const COOL = new THREE.Color(0x4fa3c7), WARM = new THREE.Color(0xe5b25a), HOT = new THREE.Color(0xff8a4c);

export class OpsReplay {
  readonly root = new THREE.Group();
  private rigs: TruckRig[] = [];
  private routes: OpsRoutes;
  private lengths: Partial<Record<SimRoadId, number>> = {};
  private ribbons: Partial<Record<SimRoadId, THREE.Mesh>> = {};
  private builtFor: SimResult | null = null;
  private truckTemplate: THREE.Group;
  private mound: THREE.Mesh;

  constructor(routes: OpsRoutes, shovelRoadStarts: Partial<Record<SimRoadId, THREE.Vector3>> = {}) {
    this.root.name = 'Illustrative mine-operations replay · assumed fleet, not a forecast';
    this.root.userData.displayOnly = true;
    this.routes = routes;
    for (const id of ['oreHaul', 'wasteHaul'] as const) {
      const points = routes[id];
      if (!points || points.length < 2) continue;
      this.lengths[id] = polylineLength(points);
      const mesh = new THREE.Mesh(
        ribbon(points, 11, 3.5),
        new THREE.MeshBasicMaterial({color: COOL, transparent: true, opacity: 0.9, side: THREE.DoubleSide, toneMapped: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4}),
      );
      mesh.name = `Road waiting overlay · ${id}`;
      mesh.renderOrder = 6;
      this.ribbons[id] = mesh;
      this.root.add(mesh);
    }
    for (const id of ['oreHaul', 'wasteHaul'] as const) {
      const start = shovelRoadStarts[id] ?? routes[id]?.[0];
      if (!start) continue;
      this.root.add(this.buildShovel(start, id === 'oreHaul' ? 'Ore shovel (assumed)' : 'Waste shovel (assumed)'));
    }
    this.truckTemplate = buildHaulTruck();
    this.mound = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 1.4, 5.4),
      new THREE.MeshStandardMaterial({color: 0x34302a, roughness: 1, metalness: 0}),
    );
    this.mound.position.set(0, 4.4, -1.6);
    this.root.visible = false;
  }

  get routeLengthM() { return this.lengths; }

  /** Local-space bounds of both haul corridors, for framing the whole circuit. */
  routeBounds() {
    const box = new THREE.Box3();
    for (const points of Object.values(this.routes)) for (const point of points ?? []) box.expandByPoint(point);
    return box;
  }

  private buildShovel(at: THREE.Vector3, name: string) {
    const modelled = cloneBlenderModel('excavator');
    if (modelled) {
      modelled.name = name;
      modelled.position.copy(at).add(new THREE.Vector3(9, 0, 9));
      modelled.scale.setScalar(2.2);
      const dozer = cloneBlenderModel('dozer');
      if (dozer) {
        dozer.name = `${name} · support dozer (assumed)`;
        dozer.position.set(-9, 0, 6);
        dozer.rotation.y = 2.4;
        modelled.add(dozer);
      }
      return modelled;
    }
    const g = new THREE.Group();
    g.name = name;
    const body = new THREE.MeshStandardMaterial({color: 0xe0a93a, roughness: .8, metalness: 0});
    const dark = new THREE.MeshStandardMaterial({color: 0x2c3330, roughness: 1, metalness: 0});
    const base = new THREE.Mesh(new THREE.BoxGeometry(9, 2.2, 11), dark); base.position.y = 1.2;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 6), body); cab.position.set(0, 4.4, -1);
    const boom = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 12), body); boom.position.set(0, 6.4, 6.2); boom.rotation.x = -.35;
    g.add(base, cab, boom);
    g.position.copy(at).add(new THREE.Vector3(9, 0, 9));
    g.scale.setScalar(2.2);
    return g;
  }

  /** Build or rebuild one truck per fleet member for a new result. */
  private ensure(result: SimResult) {
    if (this.builtFor === result) return;
    for (const rig of this.rigs) this.root.remove(rig.group);
    this.rigs = [];
    const byTruck: SimLeg[][] = Array.from({length: result.config.trucks}, () => []);
    for (const leg of result.legs) byTruck[leg.truck]?.push(leg);
    for (let truck = 0; truck < result.config.trucks; truck++) {
      const group = this.truckTemplate.clone(true);
      group.scale.setScalar(4.5);
      group.name = `Replay truck T-${String(truck + 1).padStart(2, '0')}`;
      const load = this.mound.clone();
      group.add(load);
      group.traverse(object => { if (object instanceof THREE.Mesh) object.castShadow = true; });
      byTruck[truck].sort((a, b) => a.t0 - b.t0);
      this.root.add(group);
      this.rigs.push({group, load, legs: byTruck[truck], cursor: 0});
    }
    this.builtFor = result;
    // Road colour by waiting per truck-minute on that road.
    const worst = Math.max(1, ...result.roads.map(r => r.waitTruckMin));
    for (const stat of result.roads) {
      const mesh = this.ribbons[stat.id];
      if (!mesh) continue;
      const ratio = stat.waitTruckMin / worst;
      const colour = new THREE.Color();
      if (ratio < 0.5) colour.copy(COOL).lerp(WARM, ratio * 2); else colour.copy(WARM).lerp(HOT, (ratio - 0.5) * 2);
      (mesh.material as THREE.MeshBasicMaterial).color.copy(colour);
    }
  }

  private pointAt(road: SimRoadId, s: number) {
    const points = this.routes[road];
    if (!points || points.length < 2) return null;
    const length = this.lengths[road] ?? polylineLength(points);
    return routePosition(points, THREE.MathUtils.clamp(s, 0, length));
  }

  /** Where a truck is, as distance along its road from the shovel end (0) to the dump end (L). */
  private place(leg: SimLeg, t: number, truck: number): {road: SimRoadId; s: number; loaded: boolean; flip: boolean} | null {
    const road = leg.road ?? (leg.stop === 'shovelWaste' || leg.stop === 'waste' ? 'wasteHaul' : 'oreHaul');
    const length = this.lengths[road] ?? 0;
    const f = leg.t1 > leg.t0 ? THREE.MathUtils.clamp((t - leg.t0) / (leg.t1 - leg.t0), 0, 1) : 1;
    const slot = (truck % 6) * QUEUE_SPACING_M;
    switch (leg.kind) {
      case 'toShovel': return {road, s: length * (1 - f), loaded: false, flip: true};
      case 'haul': return {road, s: length * f, loaded: true, flip: false};
      case 'queueShovel': return {road, s: 14 + slot, loaded: false, flip: true};
      case 'load': return {road, s: 4, loaded: false, flip: true};
      case 'queueDump': return {road, s: Math.max(0, length - 14 - slot), loaded: true, flip: false};
      case 'dump': return {road, s: length - 4, loaded: true, flip: false};
      case 'queueRoad': return {road, s: leg.loaded ? 2 : length - 2, loaded: leg.loaded, flip: !leg.loaded};
    }
  }

  private lastNow = 0;

  /** `deltaSec` is ignored when non-positive: the replay keeps its own wall clock. */
  update(bridge: OpsBridge, deltaSec: number, groundYOffset = 0) {
    const now = performance.now();
    const own = this.lastNow ? Math.min(0.5, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    if (!(deltaSec > 0)) deltaSec = own;
    this.root.visible = bridge.active && Boolean(bridge.result);
    if (!bridge.active) return;
    if (bridge.playing && bridge.result) {
      bridge.clockSec += deltaSec * bridge.speed;
      const end = bridge.result.config.hours * 3600;
      if (bridge.clockSec >= end) bridge.clockSec = 0;
    }
    if (!bridge.result) return;
    this.ensure(bridge.result);
    const t = bridge.clockSec;
    for (let truck = 0; truck < this.rigs.length; truck++) {
      const rig = this.rigs[truck];
      const legs = rig.legs;
      // Find the last leg that has started. Cursor is reset when the clock wraps.
      if (rig.cursor >= legs.length || (legs[rig.cursor] && legs[rig.cursor].t0 > t)) rig.cursor = 0;
      while (rig.cursor + 1 < legs.length && legs[rig.cursor + 1].t0 <= t) rig.cursor++;
      const leg = legs[rig.cursor];
      if (!leg || leg.t0 > t) { rig.group.visible = false; continue; }
      const placed = this.place(leg, Math.min(t, leg.t1), truck);
      const at = placed && this.pointAt(placed.road, placed.s);
      if (!placed || !at) { rig.group.visible = false; continue; }
      rig.group.visible = true;
      rig.group.position.copy(at.position);
      rig.group.position.y += groundYOffset;
      // Truck model faces +Z; road direction runs shovel -> dump.
      rig.group.rotation.y = Math.atan2(at.direction.x, at.direction.z) + (placed.flip ? Math.PI : 0);
      rig.load.visible = placed.loaded;
    }
  }

  dispose() {
    this.root.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(m => m.dispose());
      }
    });
    this.root.removeFromParent();
  }
}
