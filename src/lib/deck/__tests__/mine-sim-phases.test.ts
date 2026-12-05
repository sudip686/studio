import {DEFAULT_REPLAY_SPEED, DEFAULT_SIM_CONFIG, REPLAY_SPEEDS, fleetSweep, fleetVerdict, phaseCounts, runMineSim, sweetSpot} from '../mine-sim';

describe('mine-sim replay phases', () => {
  const result = runMineSim(DEFAULT_SIM_CONFIG);
  const total = (t: number) => Object.values(phaseCounts(result, t)).reduce((sum, n) => sum + n, 0);

  it('never counts more trucks than the fleet', () => {
    for (let t = 0; t < 86400; t += 1800) expect(total(t)).toBeLessThanOrEqual(DEFAULT_SIM_CONFIG.trucks);
  });

  it('accounts for every truck once the fleet is running', () => {
    expect(total(6 * 3600)).toBe(DEFAULT_SIM_CONFIG.trucks);
  });

  it('offers a default replay speed slow enough to follow a haul', () => {
    expect(REPLAY_SPEEDS).toContain(DEFAULT_REPLAY_SPEED);
    expect(DEFAULT_REPLAY_SPEED).toBeLessThanOrEqual(120);
  });
});

describe('mine-sim fleet sweep', () => {
  const fleets = Array.from({length: 19}, (_, i) => i + 2);
  const points = fleetSweep(DEFAULT_SIM_CONFIG, fleets);
  const sweet = sweetSpot(points);

  it('finds a sweet spot inside the swept range', () => {
    expect(sweet).toBeGreaterThan(fleets[0]);
    expect(sweet).toBeLessThan(fleets[fleets.length - 1]);
  });

  it('classifies fleets around the sweet spot', () => {
    expect(fleetVerdict(sweet - 3, sweet)).toBe('under');
    expect(fleetVerdict(sweet, sweet)).toBe('matched');
    expect(fleetVerdict(sweet + 3, sweet)).toBe('over');
  });
});
