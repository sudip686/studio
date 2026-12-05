'use client';

import {useEffect, useState, type CSSProperties} from 'react';

const ACTS = [
  {numeral: 'I', label: 'Place & scale', chapters: '01–02', theme: '#8fb4d6'},
  {numeral: 'II', label: 'The evidence', chapters: '03–08', theme: '#d96a2a'},
  {numeral: 'III', label: 'The next stage', chapters: '09–12', theme: '#e0a94f'},
] as const;

// Act numerals, labels, themes and chapter spans mirror STORY_ACTS / MODE_ACT in the
// workbench; the closing beacons mark the three acts the story just walked through.
const HEX = 'polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)';
const HEX_POINTS = '50,1.5 98.5,25.5 98.5,74.5 50,98.5 1.5,74.5 1.5,25.5';

/** Hex tile: clipped smoked-glass fill plus an SVG outline (an inset shadow loses the slanted edges to the clip). */
function Hex({numeral}: {numeral: string}) {
  return <span className="tanga-fx__hex">
    <i style={{clipPath: HEX}}/>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points={HEX_POINTS} vectorEffect="non-scaling-stroke"/></svg>
    <b>{numeral}</b>
  </span>;
}

/** Per-chapter Cinema hero effects: purely visual, no data claims. */
export default function TangaChapterFx({mode, shot, onAct}: {mode: string; shot?: string; /** Closing beacons: jump to the start of an act. */ onAct?: (actIndex: number) => void}) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => setReduced(window.matchMedia('(prefers-reduced-motion: reduce)').matches), []);
  if (reduced) return null;
  switch (mode) {
    case 'topography': // 04 laser sweep
      return <div key={mode} className="tanga-fx tanga-fx--laser" aria-hidden="true"><i/></div>;
    case 'resource': // 07 cut-off sweep
      return <div key={mode} className="tanga-fx tanga-fx--cutoff" aria-hidden="true"><i/></div>;
    case 'mine_planning': // 09 day -> dusk, overview only: grade colours must stay true in the pit views
      if (shot && shot !== 'shell') return null;
      return <div key={mode} className="tanga-fx tanga-fx--dusk" aria-hidden="true"/>;
    case 'comparison': // 12 three hex beacons
      return <div key={mode} className="tanga-fx tanga-fx--beacons" aria-hidden={onAct ? undefined : true}>
        <i className="tanga-fx__spot"/>
        {ACTS.map((act, index) => <figure key={act.numeral} style={{'--beacon': index, '--act': act.theme} as CSSProperties}>
          {onAct
            ? <button type="button" className="tanga-fx__beacon" onClick={() => onAct(index)} aria-label={`Revisit act ${act.numeral}: ${act.label}, chapters ${act.chapters}`}><Hex numeral={act.numeral}/></button>
            : <Hex numeral={act.numeral}/>}
          <figcaption>{act.label}<small>Ch {act.chapters}</small></figcaption>
        </figure>)}
      </div>;
    default:
      return null;
  }
}
