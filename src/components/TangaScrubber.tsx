'use client';

import {useEffect, useRef, useState} from 'react';

export type ScrubberStep = {readonly label: string; readonly actId: string};
export type ScrubberAct = {readonly id: string; readonly label: string; readonly numeral: string};

const IDLE_MS = 2600;

/** One auto-hiding scrubber: a tick per chapter, grouped by act. */
export default function TangaScrubber({steps, acts, active, onSelect}: {
  steps: ReadonlyArray<ScrubberStep>;
  acts: ReadonlyArray<ScrubberAct>;
  active: number;
  onSelect: (index: number) => void;
}) {
  const [awake, setAwake] = useState(true);
  const holdRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const wake = () => {
      setAwake(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => { if (!holdRef.current) setAwake(false); }, IDLE_MS);
    };
    wake();
    window.addEventListener('pointermove', wake, {passive: true});
    window.addEventListener('keydown', wake, true);
    return () => {
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('keydown', wake, true);
      window.clearTimeout(timerRef.current);
    };
  }, [active]);

  return <nav
    className="tanga-scrubber"
    data-awake={awake}
    aria-label="Chapters"
    onPointerEnter={() => { holdRef.current = true; setAwake(true); }}
    onPointerLeave={() => { holdRef.current = false; }}
    onFocus={() => { holdRef.current = true; setAwake(true); }}
    onBlur={() => { holdRef.current = false; }}
  >
    {acts.map(act => {
      const members = steps.map((step, index) => ({step, index})).filter(({step}) => step.actId === act.id);
      if (!members.length) return null;
      return <div key={act.id} className="tanga-scrubber__act" role="group" aria-label={`Act ${act.numeral} · ${act.label}`}>
        <span className="tanga-scrubber__act-label">{act.numeral} · {act.label}</span>
        <div className="tanga-scrubber__ticks">
          {members.map(({step, index}) => <button
            key={index}
            type="button"
            className="tanga-scrubber__tick"
            data-state={index === active ? 'active' : index < active ? 'done' : 'todo'}
            aria-label={`${String(index + 1).padStart(2, '0')} ${step.label}`}
            aria-current={index === active ? 'step' : undefined}
            onClick={() => onSelect(index)}
          ><span className="tanga-scrubber__tip">{String(index + 1).padStart(2, '0')} {step.label}</span></button>)}
        </div>
      </div>;
    })}
  </nav>;
}
