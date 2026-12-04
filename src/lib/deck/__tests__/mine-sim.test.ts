import {DEFAULT_SIM_CONFIG, runMineSim, runScenarioTree} from '../mine-sim';

describe('mine-sim', () => {
  it('is deterministic for a given seed', () => {
    const a = runMineSim(DEFAULT_SIM_CONFIG);
    const b = runMineSim(DEFAULT_SIM_CONFIG);
    expect(b.totalT).toBe(a.totalT);
    expect(b.legs.length).toBe(a.legs.length);
  });

  it('tonnes equal completed trips times payload', () => {
    const r = runMineSim(DEFAULT_SIM_CONFIG);
    expect(r.totalT).toBe(r.trips * DEFAULT_SIM_CONFIG.payloadT);
    expect(r.oreT + r.wasteT).toBe(r.totalT);
  });

  it('adding trucks never lowers tonnes while shovels have spare capacity', () => {
    const t = (trucks: number) => runMineSim({...DEFAULT_SIM_CONFIG, trucks}).totalT;
    expect(t(8)).toBeGreaterThan(t(4));
    expect(t(12)).toBeGreaterThanOrEqual(t(8));
  });

  it('queuing grows when the fleet outruns the shovels', () => {
    const q = (trucks: number) => runMineSim({...DEFAULT_SIM_CONFIG, trucks}).queueShare;
    expect(q(30)).toBeGreaterThan(q(6));
  });

  it('a speed cap cannot increase tonnes', () => {
    const open = runMineSim(DEFAULT_SIM_CONFIG).totalT;
    const capped = runMineSim({...DEFAULT_SIM_CONFIG, capKmh: 15}).totalT;
    expect(capped).toBeLessThanOrEqual(open);
  });

  it('shovel utilisation stays within 0..1 and legs are time-ordered per truck', () => {
    const r = runMineSim(DEFAULT_SIM_CONFIG);
    for (const s of r.shovels) {
      expect(s.utilisation).toBeGreaterThanOrEqual(0);
      expect(s.utilisation).toBeLessThanOrEqual(1);
    }
    for (const leg of r.legs) expect(leg.t1).toBeGreaterThanOrEqual(leg.t0);
  });

  it('scenario tree returns fleets x caps results', () => {
    const tree = runScenarioTree(DEFAULT_SIM_CONFIG, [12, 14, 17], [null, 20]);
    expect(tree).toHaveLength(6);
  });
});
