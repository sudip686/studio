/**
 * Illustrative truck-and-shovel haulage simulation for the mine-planning
 * "Run a day at the pits" slide.
 *
 * Every input here is an ASSUMPTION (fleet, payload, cycle times). Nothing is
 * sourced from PaulSam or the resource model, so results are scenario
 * comparisons for discussion, not production forecasts.
 *
 * Deterministic: the same config + seed always gives the same result.
 */

export type SimStop = 'shovelOre' | 'shovelWaste' | 'feed' | 'waste';

export type SimRoadId = 'oreHaul' | 'wasteHaul';

export type SimRoad = {
  id: SimRoadId;
  label: string;
  /** Centre-line length, metres (taken from the generated display corridor). */
  lengthM: number;
  /** Assumed free-flow speed, km/h. */
  speedKmh: number;
  /** Minimum gap between trucks entering the road, seconds. Narrow = larger. */
  headwaySec: number;
};

export type SimConfig = {
  trucks: number;
  hours: number;
  seed: number;
  payloadT: number;
  /** Loading time per truck, seconds. */
  loadSec: number;
  /** Dump / tip time per truck, seconds. */
  dumpSec: number;
  /** Speed cap applied to every road, km/h. null = none. */
  capKmh: number | null;
  roads: Record<SimRoadId, SimRoad>;
  /** Share of trips that load waste instead of ore. */
  wasteShare: number;
};

export const DEFAULT_SIM_ROADS: Record<SimRoadId, SimRoad> = {
  oreHaul: {id: 'oreHaul', label: 'R-1 · ore road, pit to feed point', lengthM: 1900, speedKmh: 28, headwaySec: 38},
  wasteHaul: {id: 'wasteHaul', label: 'R-2 · waste road, pit to landform', lengthM: 1100, speedKmh: 30, headwaySec: 28},
};

export const DEFAULT_SIM_CONFIG: SimConfig = {
  trucks: 8,
  hours: 24,
  seed: 1,
  payloadT: 36,
  loadSec: 85,
  dumpSec: 45,
  capKmh: null,
  roads: DEFAULT_SIM_ROADS,
  wasteShare: 0.5,
};

export type LegKind = 'toShovel' | 'queueShovel' | 'load' | 'haul' | 'queueDump' | 'dump' | 'queueRoad';

export type SimLeg = {
  truck: number;
  kind: LegKind;
  t0: number;
  t1: number;
  /** Which stop the leg runs towards (travel legs) or happens at. */
  stop: SimStop;
  road: SimRoadId | null;
  loaded: boolean;
};

export type ShovelStat = {id: 'shovelOre' | 'shovelWaste'; utilisation: number; waitingForTrucksH: number; loads: number};
export type RoadStat = {id: SimRoadId; label: string; waitTruckMin: number; trips: number};

export type SimResult = {
  config: SimConfig;
  totalT: number;
  oreT: number;
  wasteT: number;
  trips: number;
  shovels: ShovelStat[];
  /** Share of all truck-time spent waiting (shovel, dump or road). */
  queueShare: number;
  roads: RoadStat[];
  worstRoad: RoadStat;
  /** All truck legs, for the 3D replay. Times in seconds from 00:00. */
  legs: SimLeg[];
};

/** Small deterministic PRNG. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Event = {time: number; truck: number; step: Step};
type Step = 'arriveShovel' | 'arriveRoadLoaded' | 'arriveDump' | 'arriveRoadEmpty';

/** Minimal binary min-heap keyed on time, then truck id for stable ordering. */
class Heap {
  private items: Event[] = [];
  get size() { return this.items.length; }
  push(event: Event) {
    const items = this.items;
    items.push(event);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.less(items[parent], items[i])) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }
  pop(): Event | undefined {
    const items = this.items;
    if (!items.length) return undefined;
    const top = items[0];
    const last = items.pop()!;
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < items.length && !this.less(items[m], items[l])) m = l;
        if (r < items.length && !this.less(items[m], items[r])) m = r;
        if (m === i) break;
        [items[m], items[i]] = [items[i], items[m]];
        i = m;
      }
    }
    return top;
  }
  private less(a: Event, b: Event) {
    return a.time < b.time || (a.time === b.time && a.truck <= b.truck);
  }
}

export function effectiveSpeedKmh(road: SimRoad, capKmh: number | null) {
  return capKmh === null ? road.speedKmh : Math.min(road.speedKmh, capKmh);
}

export function travelSec(road: SimRoad, capKmh: number | null, loaded: boolean) {
  // Loaded trucks climb out of the pit: assume 70 % of free-flow speed.
  const speed = effectiveSpeedKmh(road, capKmh) * (loaded ? 0.7 : 1);
  return road.lengthM / (speed / 3.6);
}

export function runMineSim(config: SimConfig): SimResult {
  const rand = mulberry32(config.seed);
  const jitter = (base: number, spread = 0.12) => base * (1 + (rand() * 2 - 1) * spread);
  const end = config.hours * 3600;
  const legs: SimLeg[] = [];
  const heap = new Heap();

  const shovel = {
    shovelOre: {freeAt: 0, busy: 0, firstLoad: -1, loads: 0},
    shovelWaste: {freeAt: 0, busy: 0, firstLoad: -1, loads: 0},
  };
  const feed = {freeAt: 0};
  const wasteDump = {freeAt: 0};
  const roadFreeAt: Record<SimRoadId, number> = {oreHaul: 0, wasteHaul: 0};
  const roadWaitSec: Record<SimRoadId, number> = {oreHaul: 0, wasteHaul: 0};
  const roadTrips: Record<SimRoadId, number> = {oreHaul: 0, wasteHaul: 0};
  let waitingSec = 0;
  let oreT = 0, wasteT = 0, trips = 0;

  // Deterministic assignment: trip n of the whole fleet is ore unless the
  // running waste ratio is behind wasteShare.
  const assigned = {ore: 0, waste: 0};
  const nextStop = (): 'shovelOre' | 'shovelWaste' => {
    const total = assigned.ore + assigned.waste;
    const wasteFraction = total ? assigned.waste / total : 0;
    if (wasteFraction < config.wasteShare) { assigned.waste++; return 'shovelWaste'; }
    assigned.ore++;
    return 'shovelOre';
  };
  const truckTarget: ('shovelOre' | 'shovelWaste')[] = [];

  // Trucks start staggered at the dump end so the first loads are not simultaneous.
  for (let truck = 0; truck < config.trucks; truck++) {
    const target = nextStop();
    truckTarget[truck] = target;
    const road = config.roads[target === 'shovelOre' ? 'oreHaul' : 'wasteHaul'];
    const start = truck * 45;
    const travel = jitter(travelSec(road, config.capKmh, false));
    legs.push({truck, kind: 'toShovel', t0: start, t1: start + travel, stop: target, road: road.id, loaded: false});
    heap.push({time: start + travel, truck, step: 'arriveShovel'});
  }

  while (heap.size) {
    const event = heap.pop()!;
    if (event.time >= end) continue;
    const {truck, step} = event;
    const target = truckTarget[truck];
    const roadId: SimRoadId = target === 'shovelOre' ? 'oreHaul' : 'wasteHaul';
    const road = config.roads[roadId];

    if (step === 'arriveShovel') {
      const s = shovel[target];
      const startLoad = Math.max(event.time, s.freeAt);
      if (startLoad > event.time) {
        legs.push({truck, kind: 'queueShovel', t0: event.time, t1: startLoad, stop: target, road: null, loaded: false});
        waitingSec += startLoad - event.time;
      }
      const loadTime = jitter(config.loadSec);
      if (s.firstLoad < 0) s.firstLoad = startLoad;
      s.freeAt = startLoad + loadTime;
      s.busy += loadTime;
      s.loads++;
      legs.push({truck, kind: 'load', t0: startLoad, t1: startLoad + loadTime, stop: target, road: null, loaded: false});
      heap.push({time: startLoad + loadTime, truck, step: 'arriveRoadLoaded'});
    } else if (step === 'arriveRoadLoaded') {
      const enter = Math.max(event.time, roadFreeAt[roadId]);
      if (enter > event.time) {
        legs.push({truck, kind: 'queueRoad', t0: event.time, t1: enter, stop: target, road: roadId, loaded: true});
        roadWaitSec[roadId] += enter - event.time;
        waitingSec += enter - event.time;
      }
      roadFreeAt[roadId] = enter + road.headwaySec;
      roadTrips[roadId]++;
      const travel = jitter(travelSec(road, config.capKmh, true));
      legs.push({truck, kind: 'haul', t0: enter, t1: enter + travel, stop: target === 'shovelOre' ? 'feed' : 'waste', road: roadId, loaded: true});
      heap.push({time: enter + travel, truck, step: 'arriveDump'});
    } else if (step === 'arriveDump') {
      const dump = target === 'shovelOre' ? feed : wasteDump;
      const startDump = Math.max(event.time, dump.freeAt);
      if (startDump > event.time) {
        legs.push({truck, kind: 'queueDump', t0: event.time, t1: startDump, stop: target === 'shovelOre' ? 'feed' : 'waste', road: null, loaded: true});
        waitingSec += startDump - event.time;
      }
      const dumpTime = jitter(config.dumpSec);
      dump.freeAt = startDump + dumpTime;
      legs.push({truck, kind: 'dump', t0: startDump, t1: startDump + dumpTime, stop: target === 'shovelOre' ? 'feed' : 'waste', road: null, loaded: true});
      if (startDump + dumpTime <= end) {
        if (target === 'shovelOre') oreT += config.payloadT; else wasteT += config.payloadT;
        trips++;
      }
      truckTarget[truck] = nextStop();
      heap.push({time: startDump + dumpTime, truck, step: 'arriveRoadEmpty'});
    } else {
      // `target` already holds this truck's next shovel (set when it tipped).
      const nextTarget = target;
      const nextRoad = config.roads[nextTarget === 'shovelOre' ? 'oreHaul' : 'wasteHaul'];
      const enter = Math.max(event.time, roadFreeAt[nextRoad.id]);
      if (enter > event.time) {
        legs.push({truck, kind: 'queueRoad', t0: event.time, t1: enter, stop: nextTarget, road: nextRoad.id, loaded: false});
        roadWaitSec[nextRoad.id] += enter - event.time;
        waitingSec += enter - event.time;
      }
      roadFreeAt[nextRoad.id] = enter + nextRoad.headwaySec;
      roadTrips[nextRoad.id]++;
      const travel = jitter(travelSec(nextRoad, config.capKmh, false));
      legs.push({truck, kind: 'toShovel', t0: enter, t1: enter + travel, stop: nextTarget, road: nextRoad.id, loaded: false});
      heap.push({time: enter + travel, truck, step: 'arriveShovel'});
    }
  }

  const roads: RoadStat[] = (['oreHaul', 'wasteHaul'] as const).map(id => ({
    id, label: config.roads[id].label, waitTruckMin: roadWaitSec[id] / 60, trips: roadTrips[id],
  }));
  const worstRoad = roads.reduce((a, b) => (b.waitTruckMin > a.waitTruckMin ? b : a));
  const shovels: ShovelStat[] = (['shovelOre', 'shovelWaste'] as const).map(id => ({
    id,
    utilisation: Math.min(1, shovel[id].busy / end),
    waitingForTrucksH: Math.max(0, (end - shovel[id].busy) / 3600),
    loads: shovel[id].loads,
  }));
  const fleetSec = config.trucks * end;

  return {
    config,
    totalT: oreT + wasteT,
    oreT,
    wasteT,
    trips,
    shovels,
    queueShare: fleetSec ? Math.min(1, waitingSec / fleetSec) : 0,
    roads,
    worstRoad,
    legs,
  };
}

/** Simulated seconds per real second. At 60× a ~2 km haul takes a few real seconds, slow enough to follow one truck. */
export const DEFAULT_REPLAY_SPEED = 60;
export const REPLAY_SPEEDS = [30, 60, 120, 300] as const;

export type TruckPhase = 'loading' | 'hauling' | 'returning' | 'tipping' | 'waiting';

/** What each truck is doing at `t`, from the simulated legs. */
export function phaseCounts(result: SimResult, t: number): Record<TruckPhase, number> {
  const counts: Record<TruckPhase, number> = {loading: 0, hauling: 0, returning: 0, tipping: 0, waiting: 0};
  const current = new Map<number, SimLeg>();
  for (const leg of result.legs) if (leg.t0 <= t && t < leg.t1) current.set(leg.truck, leg);
  for (const leg of current.values()) {
    if (leg.kind === 'load') counts.loading++;
    else if (leg.kind === 'haul') counts.hauling++;
    else if (leg.kind === 'toShovel') counts.returning++;
    else if (leg.kind === 'dump') counts.tipping++;
    else counts.waiting++;
  }
  return counts;
}

export type FleetPoint = {trucks: number; totalT: number; queueShare: number; shovelUse: number};

/** Daily tonnes, truck waiting and shovel use for each fleet size, all on the same seed. */
export function fleetSweep(base: SimConfig, fleets: number[]): FleetPoint[] {
  return fleets.map(trucks => {
    const r = runMineSim({...base, trucks});
    const shovelUse = r.shovels.reduce((sum, s) => sum + s.utilisation, 0) / Math.max(1, r.shovels.length);
    return {trucks, totalT: r.totalT, queueShare: r.queueShare, shovelUse};
  });
}

/** Share of the best single-truck gain below which one more truck is judged poor value. */
export const SWEET_SPOT_GAIN_SHARE = 0.3;

/**
 * Largest fleet whose last truck still added a worthwhile share of the best
 * marginal gain. Beyond it the shovels saturate and extra trucks mostly queue.
 */
export function sweetSpot(points: FleetPoint[]): number {
  if (points.length < 2) return points[0]?.trucks ?? 0;
  const gains = points.slice(1).map((p, i) => ({trucks: p.trucks, gain: p.totalT - points[i].totalT}));
  const best = Math.max(...gains.map(g => g.gain));
  if (best <= 0) return points[0].trucks;
  let sweet = points[0].trucks;
  for (const g of gains) { if (g.gain >= best * SWEET_SPOT_GAIN_SHARE) sweet = g.trucks; else break; }
  return sweet;
}

export type FleetVerdict = 'under' | 'matched' | 'over';

export function fleetVerdict(trucks: number, sweet: number): FleetVerdict {
  if (trucks < sweet - 1) return 'under';
  if (trucks > sweet + 1) return 'over';
  return 'matched';
}

export type ScenarioSpec = {trucks: number; capKmh: number | null};

/** Scenario tree, e.g. fleets x road cap, all on the same seed. */
export function runScenarioTree(base: SimConfig, fleets: number[], caps: (number | null)[]) {
  const out: {spec: ScenarioSpec; result: SimResult}[] = [];
  for (const capKmh of caps) for (const trucks of fleets) {
    out.push({spec: {trucks, capKmh}, result: runMineSim({...base, trucks, capKmh})});
  }
  return out;
}

/** Stable text for the Evidence panel. */
export const SIM_ASSUMPTIONS = [
  'Fleet size, payload, loading and dump times are placeholders, not site data.',
  'Road lengths follow the generated display corridor, which is not a surveyed alignment.',
  'Roads are modelled as one-truck-at-a-time entry gates; no gradients, rolling resistance or passing bays.',
  'One pit face loads ore for the feed point and the other loads waste for the landform (50:50 assumed); the feed point conveyor runs at an assumed 3.5 m/s.',
  'Results compare scenarios. They are not production, schedule or cost forecasts.',
] as const;
