'use client';

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import './TangaMineOpsPanel.css';
import {DEFAULT_SIM_CONFIG, DEFAULT_SIM_ROADS, SIM_ASSUMPTIONS, runMineSim, runScenarioTree, type SimConfig, type SimResult} from '@/lib/deck/mine-sim';
import type {OpsBridge} from '@/lib/deck/mine-ops-replay';

type Message = {id: number; role: 'user' | 'assistant'; text: string; tool?: string};
type Fleet = {trucks: number; capKmh: number | null};

const kt = (t: number) => `${(t / 1000).toFixed(1)} kt`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const clock = (sec: number) => {
  const s = Math.floor(sec) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
};

function configFor(bridge: OpsBridge, fleet: Fleet): SimConfig {
  const roads = {
    oreHaul: {...DEFAULT_SIM_ROADS.oreHaul, lengthM: Math.round(bridge.routeLengthM.oreHaul ?? DEFAULT_SIM_ROADS.oreHaul.lengthM)},
    wasteHaul: {...DEFAULT_SIM_ROADS.wasteHaul, lengthM: Math.round(bridge.routeLengthM.wasteHaul ?? DEFAULT_SIM_ROADS.wasteHaul.lengthM)},
  };
  return {...DEFAULT_SIM_CONFIG, trucks: fleet.trucks, capKmh: fleet.capKmh, roads};
}

function describe(result: SimResult) {
  const ore = result.shovels.find(s => s.id === 'shovelOre')!, waste = result.shovels.find(s => s.id === 'shovelWaste')!;
  const busiest = Math.max(ore.utilisation, waste.utilisation);
  const limiter = busiest > 0.85
    ? 'The shovels are the limit: trucks arrive faster than they can be loaded.'
    : `Shovels are busy ${pct(ore.utilisation)} and ${pct(waste.utilisation)} of the day, so truck return time is the limit.`;
  return `Moved ${kt(result.totalT)} in ${result.config.hours} h with ${result.config.trucks} trucks. Queuing is ${pct(result.queueShare)} of truck time. ${limiter}`;
}

export function TangaMineOpsPanel({bridge}: {bridge: OpsBridge}) {
  const [fleet, setFleet] = useState<Fleet>({trucks: DEFAULT_SIM_CONFIG.trucks, capKmh: null});
  const history = useRef<Fleet[]>([]);
  const [result, setResult] = useState<SimResult | null>(null);
  const [cases, setCases] = useState<{label: string; totalT: number; queue: number}[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [clockSec, setClockSec] = useState(bridge.clockSec);
  const [playing, setPlaying] = useState(bridge.playing);
  const [speed, setSpeed] = useState(bridge.speed);
  const [showAssumptions, setShowAssumptions] = useState(false);
  const [routesReady, setRoutesReady] = useState(bridge.routesReady);
  const nextId = useRef(1);

  const say = useCallback((role: Message['role'], text: string, tool?: string) => {
    setMessages(list => [...list.slice(-5), {id: nextId.current++, role, text, tool}]);
  }, []);

  const run = useCallback((next: Fleet, announce: boolean) => {
    const config = configFor(bridge, next);
    const res = runMineSim(config);
    bridge.result = res;
    setResult(res);
    setCases(list => {
      const label = `${next.trucks} trucks${next.capKmh ? ` · ${next.capKmh} km/h cap` : ''}`;
      return [...list.filter(c => c.label !== label), {label, totalT: res.totalT, queue: res.queueShare}].slice(-6);
    });
    if (announce) say('assistant', describe(res), `run_haulage_sim · ${config.hours} h · ${next.trucks} trucks`);
    return res;
  }, [bridge, say]);

  // Activate the replay layer while this slide is mounted.
  useEffect(() => {
    bridge.active = true;
    return () => { bridge.active = false; };
  }, [bridge]);

  // Poll the scene bridge: routes appear once the terrain-draped corridors exist.
  useEffect(() => {
    const id = window.setInterval(() => {
      setClockSec(bridge.clockSec);
      if (bridge.routesReady !== routesReady) setRoutesReady(bridge.routesReady);
    }, 250);
    return () => window.clearInterval(id);
  }, [bridge, routesReady]);

  // First run, then re-run once real route lengths are known.
  useEffect(() => { run(fleet, false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [routesReady]);

  const apply = (next: Fleet, announceText?: string, user?: string) => {
    history.current.push(fleet);
    setFleet(next);
    if (user) say('user', user);
    const res = run(next, true);
    if (announceText) say('assistant', announceText);
    return res;
  };

  const fleets = [Math.max(2, fleet.trucks - 2), fleet.trucks, Math.min(30, fleet.trucks + 3)];
  const compare = () => {
    say('user', `Compare ${fleets.join(', ')} trucks.`);
    const tree = runScenarioTree(configFor(bridge, fleet), fleets, [fleet.capKmh]);
    setCases(tree.map(({spec, result: r}) => ({label: `${spec.trucks} trucks`, totalT: r.totalT, queue: r.queueShare})));
    const base = tree.find(t => t.spec.trucks === fleet.trucks)!.result.totalT;
    const lines = tree.map(({spec, result: r}) => `${spec.trucks}: ${kt(r.totalT)} (${r.totalT >= base ? '+' : ''}${(((r.totalT - base) / base) * 100).toFixed(1)}%)`).join(' · ');
    say('assistant', `${lines}. More trucks add tonnes only until the shovels saturate; queuing shows where that happens.`, 'run_scenario_tree · 3 cases');
  };

  const worstRoad = () => {
    say('user', 'Which road had the most waiting?');
    if (!result) return;
    const w = result.worstRoad;
    say('assistant', `${w.label}: ${Math.round(w.waitTruckMin)} truck-minutes of waiting over ${result.config.hours} h, ${w.trips} entries.`, 'rank_road_waiting');
  };

  const undo = () => {
    const previous = history.current.pop();
    if (!previous) { say('assistant', 'Nothing to undo.'); return; }
    say('user', 'Undo the last change.');
    setFleet(previous);
    run(previous, true);
  };

  const ask = (text: string) => {
    const t = text.toLowerCase();
    const n = Number((t.match(/(\d{1,2})\s*(trucks?|camiones)?/) ?? [])[1]);
    if (/undo/.test(t)) return undo();
    if (/compare|tree|scenario/.test(t)) return compare();
    if (/worst|most waiting|road/.test(t) && !/cap|limit|km/.test(t)) return worstRoad();
    if (/cap|limit|km/.test(t)) return apply({...fleet, capKmh: 20}, undefined, text);
    if (/add/.test(t) && n) return apply({...fleet, trucks: Math.min(30, fleet.trucks + n)}, undefined, text);
    if (/remove|drop|fewer/.test(t) && n) return apply({...fleet, trucks: Math.max(2, fleet.trucks - n)}, undefined, text);
    if (n && /truck/.test(t)) return apply({...fleet, trucks: Math.min(30, Math.max(2, n))}, undefined, text);
    if (/simulat|run/.test(t)) return apply(fleet, undefined, text);
    say('user', text);
    say('assistant', 'I can simulate, add or remove trucks, cap the road speed, compare fleets, name the worst road, or undo.');
  };

  const togglePlay = () => { bridge.playing = !bridge.playing; setPlaying(bridge.playing); };
  const changeSpeed = (value: number) => { bridge.speed = value; setSpeed(value); };
  const scrub = (value: number) => { bridge.clockSec = value; setClockSec(value); };

  const best = useMemo(() => Math.max(1, ...cases.map(c => c.totalT)), [cases]);
  const ore = result?.shovels.find(s => s.id === 'shovelOre');
  const waste = result?.shovels.find(s => s.id === 'shovelWaste');
  const shovelUse = ore && waste ? (ore.utilisation + waste.utilisation) / 2 : 0;

  return (
    <aside className="ops-panel" aria-label="Mine operations simulation">
      <header className="ops-head">
        <span className="ops-eyebrow">Concept · 24 h replay</span>
        <h2>Run a day at the pits</h2>
        <p className="ops-badge">Illustrative · assumed fleet and cycle times</p>
      </header>

      <section className="ops-controls" aria-label="Scenario">
        <div className="ops-stepper">
          <span className="ops-label">Trucks (assumed)</span>
          <div>
            <button type="button" aria-label="Fewer trucks" onClick={() => apply({...fleet, trucks: Math.max(2, fleet.trucks - 1)})}>−</button>
            <output aria-live="polite">{fleet.trucks}</output>
            <button type="button" aria-label="More trucks" onClick={() => apply({...fleet, trucks: Math.min(30, fleet.trucks + 1)})}>+</button>
          </div>
        </div>
        <div className="ops-toggle" role="group" aria-label="Road speed cap">
          <span className="ops-label">Road speed cap</span>
          <div>
            <button type="button" aria-pressed={fleet.capKmh === null} onClick={() => apply({...fleet, capKmh: null})}>Off</button>
            <button type="button" aria-pressed={fleet.capKmh === 20} onClick={() => apply({...fleet, capKmh: 20})}>20 km/h</button>
          </div>
        </div>
      </section>

      <section className="ops-kpis" aria-label="Results">
        <div><span className="ops-label">Moved</span><strong>{result ? kt(result.totalT) : '–'}</strong></div>
        <div><span className="ops-label">Shovel use</span><strong>{result ? pct(shovelUse) : '–'}</strong></div>
        <div><span className="ops-label">Queuing</span><strong>{result ? pct(result.queueShare) : '–'}</strong></div>
      </section>

      <footer className="ops-replay">
        <button type="button" onClick={togglePlay} aria-label={playing ? 'Pause replay' : 'Play replay'}>{playing ? 'Ⅱ' : '▶'}</button>
        <div className="ops-time">
          <div><output>{clock(clockSec)}</output><select aria-label="Replay speed" value={speed} onChange={e => changeSpeed(Number(e.target.value))}>
            <option value={300}>300×</option><option value={600}>600×</option><option value={1800}>1800×</option>
          </select></div>
          <input type="range" aria-label="Replay time" min={0} max={86400} step={60} value={clockSec} onChange={e => scrub(Number(e.target.value))} />
        </div>
      </footer>

      {cases.length > 1 && (
        <section className="ops-cases" aria-label="Scenario comparison">
          {cases.map(c => (
            <div key={c.label} className="ops-case">
              <span>{c.label}</span>
              <span className="ops-bar" aria-hidden="true"><i style={{width: `${(c.totalT / best) * 100}%`}} /></span>
              <span>{kt(c.totalT)}</span>
            </div>
          ))}
        </section>
      )}

      <section className="ops-legend" aria-label="Road colour key">
        <span className="ops-label">Road waiting</span>
        <span><i className="low" />Low</span><span><i className="mid" />Medium</span><span><i className="high" />High</span>
      </section>

      <section className="ops-chat" aria-label="Ask the mine planner" aria-live="polite">
        {messages.length === 0 && <p className="ops-hint">Ask for a run, a fleet change or a comparison.</p>}
        {messages.map(m => (
          <div key={m.id} className={`ops-msg ops-msg--${m.role}`}>
            {m.tool && <span className="ops-tool">{m.tool}</span>}
            <p>{m.text}</p>
          </div>
        ))}
      </section>
      <div className="ops-chips">
        <button type="button" onClick={() => apply(fleet, undefined, 'Simulate 24 hours with the current fleet.')}>Simulate</button>
        <button type="button" onClick={() => apply({...fleet, trucks: Math.min(30, fleet.trucks + 3)}, undefined, 'Add 3 trucks.')}>Add 3 trucks</button>
        <button type="button" onClick={compare}>Compare {fleets.join(' · ')}</button>
        <button type="button" onClick={worstRoad}>Worst road</button>
        <button type="button" onClick={undo}>Undo</button>
      </div>
      <form className="ops-ask" onSubmit={e => { e.preventDefault(); if (draft.trim()) { ask(draft.trim()); setDraft(''); } }}>
        <label htmlFor="ops-ask-input" className="ops-sr">Ask a question</label>
        <input id="ops-ask-input" value={draft} onChange={e => setDraft(e.target.value)} placeholder="e.g. add 3 trucks" />
        <button type="submit">Ask</button>
      </form>


      <button type="button" className="ops-assume" aria-expanded={showAssumptions} onClick={() => setShowAssumptions(v => !v)}>Assumptions &amp; limits</button>
      {showAssumptions && <ul className="ops-assumptions">{SIM_ASSUMPTIONS.map(a => <li key={a}>{a}</li>)}</ul>}
    </aside>
  );
}
