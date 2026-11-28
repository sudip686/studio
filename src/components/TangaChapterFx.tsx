'use client';

import {useEffect, useState, type CSSProperties} from 'react';

const ACTS = [
  {numeral: 'I', label: 'Place & scale'},
  {numeral: 'II', label: 'The evidence'},
  {numeral: 'III', label: 'The next stage'},
] as const;

// Act numerals/labels mirror STORY_ACTS in the workbench; the closing beacons
// mark the three acts the story just walked through.
const HEX = 'polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)';

/** Per-chapter Cinema hero effects: purely visual, no data claims. */
export default function TangaChapterFx({mode, shot}: {mode: string; shot?: string}) {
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
    case 'metallurgy': // 10 flake returns beside the plant
      return <div key={mode} className="tanga-fx tanga-fx--flake" aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <i key={i} style={{'--i': i} as CSSProperties}/>)}</div>;
    case 'comparison': // 12 three hex beacons
      return <div key={mode} className="tanga-fx tanga-fx--beacons" aria-hidden="true">
        {ACTS.map((act, index) => <figure key={act.numeral} style={{'--beacon': index, clipPath: 'none'} as CSSProperties}>
          <span style={{clipPath: HEX}}>{act.numeral}</span><figcaption>{act.label}</figcaption>
        </figure>)}
      </div>;
    default:
      return null;
  }
}
