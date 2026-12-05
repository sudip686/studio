'use client';

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import './TangaMineOpsPanel.css';
import {DEFAULT_SIM_CONFIG, DEFAULT_SIM_ROADS, REPLAY_SPEEDS, SIM_ASSUMPTIONS, fleetSweep, fleetVerdict, phaseCounts, runMineSim, runScenarioTree, sweetSpot, type FleetVerdict, type SimConfig, type SimResult} from '@/lib/deck/mine-sim';
import type {OpsBridge} from '@/lib/deck/mine-ops-replay';

type Message = {id: number; role: 'user' | 'assistant'; text: string; tool?: string};
type Fleet = {trucks: number; capKmh: number | null};

const SWEEP_MIN = 2, SWEEP_MAX = 20;
const VERDICT_TITLE: Record<FleetVerdict, string> = {under: 'Under-trucked', matched: 'Well matched', over: 'Over-trucked'};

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

/** Plain-language result, judged against the same fleet curve the insight card shows. */
function describe(result: SimResult) {
  const fleets = Array.from({length: Math.max(SWEEP_MAX, result.config.trucks) - SWEEP_MIN + 1}, (_, i) => SWEEP_MIN + i);
  const sweet = sweetSpot(fleetSweep(result.config, fleets));
  const verdict = fleetVerdict(result.config.trucks, sweet);
  const judgement = verdict === 'under'
    ? `That is below the ≈${sweet}-truck sweet spot, so more trucks would still add tonnes.`
    : verdict === 'over'
      ? `That is past the ≈${sweet}-truck sweet spot: the shovels are full and extra trucks mostly wait in line.`
      : `That is close to the ≈${sweet}-truck sweet spot for these roads.`;
  return `${result.config.trucks} trucks move ${kt(result.totalT)} in ${result.config.hours} h and spend ${pct(result.queueShare)} of their time waiting. ${judgement}`;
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
  const answerRef = useRef<HTMLElement>(null);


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
    // Direct controls (stepper, bars, cap) are explained by the insight card; only actions and questions get a written answer.
    if (user) say('user', user);
    const res = run(next, Boolean(user));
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
  // Only the newest exchange is shown, so answers never push the controls out of view.
  // Keep the newest answer in view inside the panel's own scroll area.
  // The pinned dock covers the bottom of the scroll area, so align the answer to the top instead.
  useEffect(() => {
    const answer = answerRef.current;
    if (!answer) return;
    const body = answer.closest<HTMLElement>('.ops-body');
    const scroller = body && body.scrollHeight > body.clientHeight + 1 ? body : answer.closest<HTMLElement>('.ops-panel');
    if (!scroller) return;
    scroller.scrollTop += answer.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
  }, [messages]);
  const latest = useMemo(() => {
    const index = messages.findLastIndex(m => m.role === 'assistant');
    if (index < 0) return null;
    const asked = messages.slice(0, index).findLast(m => m.role === 'user');
    return {question: asked?.text, answer: messages[index]};
  }, [messages]);
  // The whole fleet curve on the current roads and speed cap: the slide's core insight.
  const sweepTop = Math.max(SWEEP_MAX, fleet.trucks);
  const capKmh = fleet.capKmh;
  const sweep = useMemo(() => {
    const fleets = Array.from({length: sweepTop - SWEEP_MIN + 1}, (_, i) => SWEEP_MIN + i);
    return fleetSweep(configFor(bridge, {trucks: SWEEP_MIN, capKmh}), fleets);
    // routesReady re-runs the sweep once the real corridor lengths reach the bridge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, capKmh, sweepTop, routesReady]);
  const sweet = useMemo(() => sweetSpot(sweep), [sweep]);
  const insight = useMemo(() => {
    const at = (n: number) => sweep.find(p => p.trucks === n);
    const now = at(fleet.trucks), next = at(fleet.trucks + 1), peak = at(sweet);
    if (!now || !peak) return null;
    const verdict = fleetVerdict(fleet.trucks, sweet);
    const gainNext = next ? next.totalT - now.totalT : 0;
    const text = verdict === 'under'
      ? `Shovels stand idle ${pct(1 - now.shovelUse)} of the day. One more truck still adds about ${kt(gainNext)} a day.`
      : verdict === 'over'
        ? `The shovels are full, so the next truck adds only ${kt(Math.max(0, gainNext))} while trucks wait ${pct(now.queueShare)} of their time.`
        : `Shovels are kept busy (${pct(now.shovelUse)}) without long truck queues: about the most rock for the fewest trucks.`;
    return {verdict, text, peak};
  }, [sweep, sweet, fleet.trucks]);
  const sweepMax = Math.max(1, ...sweep.map(p => p.totalT));
  const phases = useMemo(() => result ? phaseCounts(result, clockSec) : {loading: 0, hauling: 0, returning: 0, tipping: 0, waiting: 0}, [result, clockSec]);

  return (
    <aside className="ops-panel" aria-label="Mine operations simulation">
      <header className="ops-head">
        <span className="ops-eyebrow">Concept · 24 h replay</span>
        <h2>Run a day at the pits</h2>
        <p className="ops-why"><strong>Why it matters</strong> Load-and-haul is typically one of an open pit&apos;s largest operating costs. Too few trucks idle the shovels; too many just queue.</p>
        <p className="ops-flow" aria-label="How rock moves"><b>Load</b> in the pit → <b>truck</b> ore to the feed point (waste to the landform) → <b>conveyor</b> carries ore to the processing plant</p>
      </header>

      <div className="ops-body">
      {insight && <section className={`ops-insight ops-insight--${insight.verdict}`} aria-label="Fleet sizing insight">
        <div className="ops-insight__head">
          <span className="ops-label">Key insight · fleet sizing</span>
          <strong>{fleet.trucks} trucks · {VERDICT_TITLE[insight.verdict]}</strong>
        </div>
        <p>{insight.text}</p>
        <div className="ops-curve" role="group" aria-label="Rock moved per day by number of trucks. Select a bar to run that fleet.">
          {sweep.map(p => (
            <button key={p.trucks} type="button"
              className={`ops-curve__bar${p.trucks === fleet.trucks ? ' is-current' : ''}${p.trucks > sweet ? ' is-past' : ''}${p.trucks === sweet ? ' is-sweet' : ''}`}
              style={{height: `${Math.max(6, (p.totalT / sweepMax) * 100)}%`}}
              aria-label={`${p.trucks} trucks: ${kt(p.totalT)} a day, trucks waiting ${pct(p.queueShare)}`}
              aria-pressed={p.trucks === fleet.trucks}
              title={`${p.trucks} trucks · ${kt(p.totalT)}/day · waiting ${pct(p.queueShare)}`}
              onClick={() => apply({...fleet, trucks: p.trucks})} />
          ))}
        </div>
        <div className="ops-curve__axis"><span>{SWEEP_MIN} trucks</span><span className="ops-curve__sweet">Sweet spot ≈ {sweet} trucks · {kt(insight.peak.totalT)}/day</span><span>{sweep[sweep.length - 1].trucks}</span></div>
      </section>}

      {latest && <section ref={answerRef} className="ops-answer" aria-label="Latest answer" aria-live="polite">
        {latest.question && <span className="ops-q">{latest.question}</span>}
        {latest.answer.tool && <span className="ops-tool">{latest.answer.tool}</span>}
        <p>{latest.answer.text}</p>
      </section>}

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

      <section className="ops-kpis" aria-label="Results for the whole day">
        <div><span className="ops-label">Ore to plant</span><strong>{result ? kt(result.oreT) : '–'}</strong><small>per 24 h</small></div>
        <div><span className="ops-label">Waste moved</span><strong>{result ? kt(result.wasteT) : '–'}</strong><small>to the landform</small></div>
        <div><span className="ops-label">Waiting</span><strong>{result ? pct(result.queueShare) : '–'}</strong><small>of truck time</small></div>
      </section>

      <section className="ops-now" aria-label="Fleet right now">
        <span className="ops-label">On the map at {clock(clockSec)}</span>
        <ul>
          <li><i className="ph-loading" />{phases.loading} loading</li>
          <li><i className="ph-hauling" />{phases.hauling} hauling</li>
          <li><i className="ph-returning" />{phases.returning} returning</li>
          <li><i className="ph-waiting" />{phases.waiting + phases.tipping} at a stop</li>
        </ul>
      </section>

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
        <span className="ops-label">Road colour = waiting</span>
        <span><i className="low" />Low</span><span><i className="mid" />Medium</span><span><i className="high" />High</span>
        <span><i className="belt" />Conveyor to plant</span>
      </section>


      <button type="button" className="ops-assume" aria-expanded={showAssumptions} onClick={() => setShowAssumptions(v => !v)}>Assumptions &amp; limits</button>
      {showAssumptions && <ul className="ops-assumptions">{SIM_ASSUMPTIONS.map(a => <li key={a}>{a}</li>)}</ul>}
      </div>

      <div className="ops-dock">
        <div className="ops-replay">
          <button type="button" onClick={togglePlay} aria-label={playing ? 'Pause replay' : 'Play replay'}>{playing ? 'Ⅱ' : '▶'}</button>
          <div className="ops-time">
            <div><output>{clock(clockSec)}</output><select aria-label="Replay speed" value={speed} onChange={e => changeSpeed(Number(e.target.value))}>
              {REPLAY_SPEEDS.map(value => <option key={value} value={value}>{value === 60 ? '1 min / s' : value < 60 ? `${value} s / s` : `${value / 60} min / s`}</option>)}
            </select></div>
            <input type="range" aria-label="Replay time" min={0} max={86400} step={60} value={clockSec} onChange={e => scrub(Number(e.target.value))} />
          </div>
        </div>
        <div className="ops-chips">
          <button type="button" onClick={() => apply({...fleet, trucks: Math.min(30, fleet.trucks + 3)}, undefined, 'Add 3 trucks.')}>+3 trucks</button>
          <button type="button" onClick={compare} title={`Compare ${fleets.join(', ')} trucks`}>Compare fleets</button>
          <button type="button" onClick={worstRoad}>Worst road</button>
          <button type="button" onClick={undo}>Undo</button>
        </div>
        <form className="ops-ask" onSubmit={e => { e.preventDefault(); if (draft.trim()) { ask(draft.trim()); setDraft(''); } }}>
          <label htmlFor="ops-ask-input" className="ops-sr">Ask a question</label>
          <input id="ops-ask-input" value={draft} onChange={e => setDraft(e.target.value)} placeholder="e.g. what if we had 12 trucks?" />
          <button type="submit">Ask</button>
        </form>
      </div>
    </aside>
  );
}
