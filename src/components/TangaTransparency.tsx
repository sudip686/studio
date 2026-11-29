'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {DECK_LAYERS, type DeckLayerId, type DeckLayerSettings} from '@/lib/deck/layers';

/**
 * Layer transparency: one button and a slider per deck layer, driven by the workbench's layer state.
 * Shared by Cinema (a popover beside Sound/Inspect) and Inspect (inline in the left controller column).
 */
export default function TangaTransparency({layers, onOpacity, variant}: {
  layers: DeckLayerSettings;
  onOpacity: (id: DeckLayerId, opacity: number) => void;
  variant: 'cinema' | 'inspect';
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || variant !== 'cinema') return;
    const closeOutside = (event: PointerEvent) => {
      if (!hostRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open, variant]);
  return <div ref={hostRef} className={`tanga-cinema__transparency tanga-transparency tanga-transparency--${variant}`} data-open={open}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    }}
    onBlur={event => {
      if (variant === 'cinema' && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
    <button
      ref={buttonRef}
      type="button"
      className={variant === 'cinema' ? 'tanga-cinema__inspect' : 'tanga-transparency__toggle'}
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={() => setOpen(value => !value)}
    >Transparency</button>
    {open && <div id={panelId} className="tanga-cinema__sliders" role="group" aria-label="Layer transparency">
      {DECK_LAYERS.map(layer => <label key={layer.id}>
        <span>{layer.label}</span>
        <input
          type="range" min={0} max={100}
          value={Math.round(layers[layer.id].opacity * 100)}
          onChange={event => onOpacity(layer.id, Number(event.target.value) / 100)}
          aria-label={`${layer.label} opacity`}
        />
        <em>{Math.round(layers[layer.id].opacity * 100)}%</em>
      </label>)}
    </div>}
  </div>;
}
