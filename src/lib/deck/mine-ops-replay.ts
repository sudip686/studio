import {DustFx} from './dust-fx';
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

type TruckRig = {group: THREE.Group; load: THREE.Mesh; legs: SimLeg[]; cursor: number; dustDebt: number; lastAt: THREE.Vector3 | null};

const QUEUE_SPACING_M = 48;
/** Loading and tipping happen this far in from each road end. */
const LOAD_POINT_M = 6;

/** Assumed belt speed, m/s; parcels move with the replay clock so pausing and scrubbing stay consistent. */
const BELT_SPEED_MPS = 3.5;
const BELT_PARCELS = 40;

/**
 * Dust is laid down by distance travelled, not by time: the replay runs at 60x, so a time-based rate
 * would leave a truck hundreds of metres between puffs. Loading and tipping use a small time rate.
 */
const DUST_SPACING_M = 26;
const DUST_RATE_WORKING = 3.5;
const DUST_SIZE_M = 14;
const DUST_LIFE_S = 2.6;
const DUST_WIND = new THREE.Vector3(1.3, 0, 0.55);
const CONVEYOR_COLOUR = 0x5fd0bd;

/** Camera-facing map label with a constant screen size. */
function routeLabel(text: string, colour: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 112;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgba(8,10,12,.82)';
    ctx.beginPath(); ctx.roundRect(4, 4, 632, 104, 16); ctx.fill();
    ctx.fillStyle = colour; ctx.fillRect(4, 4, 12, 104);
    ctx.font = '600 46px system-ui, sans-serif'; ctx.fillStyle = '#f4efe6'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 36, 58);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Fixed on-screen size: the labels stay readable whether the camera frames one pit or the whole chain.
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map: texture, depthTest: false, transparent: true, toneMapped: false, sizeAttenuation: false}));
  sprite.scale.set(.16, .028, 1);
  sprite.renderOrder = 20;
  sprite.name = `Replay route label · ${text}`;
  return sprite;
}

/** A point part-way along a route; labels sit off-centre so they clear the site callouts. */
function along(points: THREE.Vector3[], share: number) {
  return routePosition(points, polylineLength(points) * share).position.clone();
}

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
  private oreLoad = new THREE.MeshStandardMaterial({color: 0x2b3134, roughness: .9, metalness: 0});
  private wasteLoad = new THREE.MeshStandardMaterial({color: 0x8a6a4a, roughness: 1, metalness: 0});
  private conveyor: THREE.Vector3[] | null;
  private conveyorLength = 0;
  private parcels: THREE.InstancedMesh | null = null;
  private dust = new DustFx();
  private dustAt = new THREE.Vector3();

  /** `conveyor` is the feed-point → processing-plant belt, so the replay shows the whole ore chain. */
  constructor(routes: OpsRoutes, shovelRoadStarts: Partial<Record<SimRoadId, THREE.Vector3>> = {}, conveyor?: THREE.Vector3[], pitNames: Partial<Record<SimRoadId, string>> = {}) {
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
    if (routes.oreHaul && routes.oreHaul.length > 1) this.addLabel(routes.oreHaul, `${pitNames.oreHaul ?? 'Pit'} ore → feed point`, '#e5b25a', .3);
    if (routes.wasteHaul && routes.wasteHaul.length > 1) this.addLabel(routes.wasteHaul, `${pitNames.wasteHaul ?? 'Pit'} waste → landform`, '#b08a62', .3);
    this.conveyor = conveyor && conveyor.length > 1 ? conveyor : null;
    if (this.conveyor) {
      this.conveyorLength = polylineLength(this.conveyor);
      const belt = new THREE.Mesh(
        ribbon(this.conveyor, 6, 3),
        new THREE.MeshBasicMaterial({color: CONVEYOR_COLOUR, transparent: true, opacity: .85, side: THREE.DoubleSide, toneMapped: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4}),
      );
      belt.name = 'Replay conveyor · feed point to processing plant (concept)';
      belt.renderOrder = 6;
      this.root.add(belt);
      this.parcels = new THREE.InstancedMesh(new THREE.BoxGeometry(7, 3.2, 9), this.oreLoad, BELT_PARCELS);
      this.parcels.name = 'Replay conveyor ore parcels (display pacing)';
      this.parcels.frustumCulled = false;
      this.root.add(this.parcels);
      this.addLabel(this.conveyor, 'Conveyor → processing plant', '#5fd0bd', .55);
      this.addLabel(this.conveyor, 'Processing plant', '#f4efe6', 1);
    }
    this.truckTemplate = buildHaulTruck();
    this.mound = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 1.4, 5.4),
      new THREE.MeshStandardMaterial({color: 0x34302a, roughness: 1, metalness: 0}),
    );
    this.mound.position.set(0, 4.4, -1.6);
    this.root.add(this.dust.mesh);
    this.root.visible = false;
  }

  get routeLengthM() { return this.lengths; }

  /** Pits → plant direction (local XZ), so the camera can lay the chain across a wide screen. */
  chainAxis(): THREE.Vector2 | null {
    const starts = (['oreHaul', 'wasteHaul'] as const).map(id => this.routes[id]?.[0]).filter((p): p is THREE.Vector3 => Boolean(p));
    const end = this.conveyor?.[this.conveyor.length - 1] ?? this.routes.oreHaul?.[this.routes.oreHaul.length - 1];
    if (!starts.length || !end) return null;
    const sx = starts.reduce((sum, p) => sum + p.x, 0) / starts.length, sz = starts.reduce((sum, p) => sum + p.z, 0) / starts.length;
    const axis = new THREE.Vector2(end.x - sx, end.z - sz);
    return axis.lengthSq() > 1 ? axis.normalize() : null;
  }

  private addLabel(points: THREE.Vector3[], text: string, colour: string, share = .42) {
    const label = routeLabel(text, colour);
    label.position.copy(along(points, share)).add(new THREE.Vector3(0, 30, 0));
    this.root.add(label);
  }

  /** Local-space bounds of both haul corridors, for framing the whole circuit. */
  routeBounds() {
    const box = new THREE.Box3();
    for (const points of Object.values(this.routes)) for (const point of points ?? []) box.expandByPoint(point);
    for (const point of this.conveyor ?? []) box.expandByPoint(point);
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
      this.rigs.push({group, load, legs: byTruck[truck], cursor: 0, dustDebt: 0, lastAt: null});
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

  /**
   * Where a truck is, as distance along its road from the shovel end (0) to the dump end (L).
   * `rank` is the truck's position in its queue (0 = next in line), so a lone waiting
   * truck sits at the shovel or tip point rather than part-way along the road.
   */
  private place(leg: SimLeg, t: number, rank: number): {road: SimRoadId; s: number; loaded: boolean; flip: boolean} | null {
    const road = leg.road ?? (leg.stop === 'shovelWaste' || leg.stop === 'waste' ? 'wasteHaul' : 'oreHaul');
    const length = this.lengths[road] ?? 0;
    const f = leg.t1 > leg.t0 ? THREE.MathUtils.clamp((t - leg.t0) / (leg.t1 - leg.t0), 0, 1) : 1;
    // Keep long queues on the first/last third of the road so they read as a line at the stop.
    const back = Math.min((rank + 1) * QUEUE_SPACING_M, length / 3);
    switch (leg.kind) {
      case 'toShovel': return {road, s: length * (1 - f), loaded: false, flip: true};
      case 'haul': return {road, s: length * f, loaded: true, flip: false};
      case 'queueShovel': return {road, s: LOAD_POINT_M + back, loaded: false, flip: true};
      case 'load': return {road, s: LOAD_POINT_M, loaded: false, flip: true};
      case 'queueDump': return {road, s: length - LOAD_POINT_M - back, loaded: true, flip: false};
      case 'dump': return {road, s: length - LOAD_POINT_M, loaded: true, flip: false};
      case 'queueRoad': return leg.loaded
        ? {road, s: LOAD_POINT_M + Math.min(rank * QUEUE_SPACING_M, length / 3), loaded: true, flip: false}
        : {road, s: length - LOAD_POINT_M - Math.min(rank * QUEUE_SPACING_M, length / 3), loaded: false, flip: true};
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
    const current: (SimLeg | null)[] = this.rigs.map(rig => {
      const legs = rig.legs;
      // Find the last leg that has started. Cursor is reset when the clock wraps.
      if (rig.cursor >= legs.length || (legs[rig.cursor] && legs[rig.cursor].t0 > t)) rig.cursor = 0;
      while (rig.cursor + 1 < legs.length && legs[rig.cursor + 1].t0 <= t) rig.cursor++;
      const leg = legs[rig.cursor];
      return leg && leg.t0 <= t ? leg : null;
    });
    // Queue order: trucks waiting at the same stop line up by arrival time.
    const ranks = new Map<number, number>();
    const queues = new Map<string, number[]>();
    current.forEach((leg, truck) => {
      if (!leg || !leg.kind.startsWith('queue') || t >= leg.t1) return;
      const key = `${leg.kind}:${leg.stop}:${leg.road ?? ''}:${leg.loaded}`;
      queues.set(key, [...(queues.get(key) ?? []), truck]);
    });
    for (const members of queues.values()) {
      [...members].sort((a, b) => current[a]!.t0 - current[b]!.t0).forEach((truck, index) => ranks.set(truck, index));
    }
    for (let truck = 0; truck < this.rigs.length; truck++) {
      const rig = this.rigs[truck];
      const leg = current[truck];
      if (!leg) { rig.group.visible = false; continue; }
      const placed = this.place(leg, Math.min(t, leg.t1), ranks.get(truck) ?? 0);
      const at = placed && this.pointAt(placed.road, placed.s);
      if (!placed || !at) { rig.group.visible = false; continue; }
      rig.group.visible = true;
      rig.group.position.copy(at.position);
      rig.group.position.y += groundYOffset;
      // Truck model faces +Z; road direction runs shovel -> dump.
      rig.group.rotation.y = Math.atan2(at.direction.x, at.direction.z) + (placed.flip ? Math.PI : 0);
      rig.load.visible = placed.loaded;
      rig.load.material = placed.road === 'oreHaul' ? this.oreLoad : this.wasteLoad;
      if (bridge.playing) this.emitDust(rig, leg.kind, at, own);
    }
    if (bridge.playing) this.dust.update(own);
    this.updateConveyor(bridge.result, t, groundYOffset);
  }

  /** Trucks on the move trail dust from the rear wheels; loading and tipping raise a smaller puff. */
  private emitDust(rig: TruckRig, kind: SimLeg['kind'], at: {position: THREE.Vector3; direction: THREE.Vector3}, dt: number) {
    const moving = kind === 'haul' || kind === 'toShovel';
    const working = kind === 'load' || kind === 'dump';
    const here = rig.group.position;
    if (moving) {
      if (rig.lastAt) {
        const travelled = rig.lastAt.distanceTo(here);
        // A jump this large is the clock wrapping or a rebuild, not driving.
        if (travelled < 4000) rig.dustDebt += travelled / DUST_SPACING_M;
      }
      (rig.lastAt ??= new THREE.Vector3()).copy(here);
    } else {
      rig.lastAt = null;
      if (working) rig.dustDebt += DUST_RATE_WORKING * dt; else { rig.dustDebt = 0; return; }
    }
    const behind = moving ? -9 : 0;
    let puffs = 0;
    while (rig.dustDebt >= 1 && puffs < 40) {
      rig.dustDebt -= 1;
      // The newest puff sits at the rear wheels; older ones are laid back along the path just driven.
      const back = behind - (moving ? puffs * DUST_SPACING_M : 0);
      puffs += 1;
      this.dustAt.copy(here).addScaledVector(at.direction, back);
      this.dustAt.y += 1.2;
      this.dust.emit(this.dustAt, moving ? DUST_SIZE_M : DUST_SIZE_M * 1.3, DUST_LIFE_S, DUST_WIND);
    }
    if (rig.dustDebt > 40) rig.dustDebt = 0;
  }

  private parcelMatrix = new THREE.Matrix4();
  private updateConveyor(result: SimResult, t: number, groundYOffset: number) {
    if (!this.parcels || !this.conveyor) return;
    // The belt only runs once the first ore truck has tipped at the feed point.
    const firstOre = result.legs.find(leg => leg.kind === 'dump' && leg.stop === 'feed');
    const running = Boolean(firstOre && t >= firstOre.t1);
    this.parcels.visible = running;
    if (!running) return;
    const spacing = this.conveyorLength / BELT_PARCELS;
    const travelled = (t - firstOre!.t1) * BELT_SPEED_MPS;
    for (let i = 0; i < BELT_PARCELS; i++) {
      const s = (i * spacing + travelled) % this.conveyorLength;
      const at = routePosition(this.conveyor, s);
      const yaw = Math.atan2(at.direction.x, at.direction.z);
      this.parcelMatrix.makeRotationY(yaw).setPosition(at.position.x, at.position.y + 4 + groundYOffset, at.position.z);
      this.parcels.setMatrixAt(i, this.parcelMatrix);
    }
    this.parcels.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.dust.dispose();
    this.root.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(m => m.dispose());
      }
      if (object instanceof THREE.Sprite) {
        object.material.map?.dispose();
        object.material.dispose();
      }
    });
    this.root.removeFromParent();
  }
}
