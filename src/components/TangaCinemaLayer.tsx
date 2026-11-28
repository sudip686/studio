'use client';

import {useEffect, useState} from 'react';
import {CINEMA_HERO} from '@/lib/deck/cinema-hero';
import {cameraEase} from '@/lib/deck/presentation-motion';
import {toggleAmbientSound, ambientSoundOn} from '@/lib/deck/ambient-sound';
import TangaChapterFx from './TangaChapterFx';

const COUNT_MS = 1400;

/** Counts a numeric hero value up from zero; non-numeric values render as-is. */
function CountUp({value}: {value: string}) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const match = /^(\D*)(\d+(?:\.\d+)?)(\D*)$/.exec(value);
    if (!match || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); return; }
    const [, prefix, digits, suffix] = match;
    const target = Number(digits);
    const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / COUNT_MS);
      setShown(`${prefix}${(target * cameraEase(progress)).toFixed(decimals)}${suffix}`);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{shown}</>;
}

export default function TangaCinemaLayer({mode, shot, step, total, onInspect}: {
  mode: string;
  shot?: string;
  step: number;
  total: number;
  onInspect: () => void;
}) {
  const hero = (shot && CINEMA_HERO[`${mode}/${shot}`]) || CINEMA_HERO[mode];
  const progress = total > 1 ? step / (total - 1) : 0;
  const [sound, setSound] = useState(ambientSoundOn);
  useEffect(() => {
    const sync = () => setSound(ambientSoundOn());
    window.addEventListener('tanga:sound', sync);
    return () => window.removeEventListener('tanga:sound', sync);
  }, []);
  return <div className="tanga-cinema" data-mode={mode}>
    <TangaChapterFx mode={mode} shot={shot}/>
    {hero && <div key={`${mode}/${shot ?? ''}`} className="tanga-cinema__hero" data-tanga={hero.tanga ? 'true' : undefined}>
      {hero.value && <p className="tanga-cinema__number"><span><CountUp value={hero.value}/></span>{hero.unit && <small>{hero.unit}</small>}</p>}
      {hero.caption && <p className="tanga-cinema__caption">{hero.caption}</p>}
      {hero.tag && <p className="tanga-cinema__tag" data-tag={hero.tag}>{hero.tag}</p>}
    </div>}
    <div className="tanga-cinema__tools">
      <button type="button" className="tanga-cinema__inspect" aria-pressed={sound} onClick={toggleAmbientSound} aria-keyshortcuts="M">Sound <kbd>M</kbd></button>
      <button type="button" className="tanga-cinema__inspect" onClick={onInspect} aria-keyshortcuts="I">Inspect <kbd>I</kbd></button>
    </div>
    <div className="tanga-cinema__progress" role="progressbar" aria-label="Presentation progress" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step + 1}>
      <i style={{transform: `scaleX(${progress})`}}/>
    </div>
  </div>;
}
