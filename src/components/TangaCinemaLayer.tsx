'use client';

import {CINEMA_HERO} from '@/lib/deck/cinema-hero';

export default function TangaCinemaLayer({mode, step, total, onInspect}: {
  mode: string;
  step: number;
  total: number;
  onInspect: () => void;
}) {
  const hero = CINEMA_HERO[mode];
  const progress = total > 1 ? step / (total - 1) : 0;
  return <div className="tanga-cinema" data-mode={mode}>
    {hero && <div key={mode} className="tanga-cinema__hero" data-tanga={hero.tanga ? 'true' : undefined}>
      {hero.value && <p className="tanga-cinema__number"><span>{hero.value}</span>{hero.unit && <small>{hero.unit}</small>}</p>}
      {hero.caption && <p className="tanga-cinema__caption">{hero.caption}</p>}
      {hero.tag && <p className="tanga-cinema__tag" data-tag={hero.tag}>{hero.tag}</p>}
    </div>}
    <button type="button" className="tanga-cinema__inspect" onClick={onInspect} aria-keyshortcuts="I">Inspect <kbd>I</kbd></button>
    <div className="tanga-cinema__progress" role="progressbar" aria-label="Presentation progress" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step + 1}>
      <i style={{transform: `scaleX(${progress})`}}/>
    </div>
  </div>;
}
