'use client';

import {useEffect, useRef} from 'react';

export type CinemaFilm = {src: string; label: string; caption: string};

/** Keys the deck listens for; blocked while a film is open so playback never moves the chapter. */
const DECK_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'i', 'I', 'm', 'M']);

/** Full-frame film player over the Cinema stage. Esc, the Close button or a click outside the video dismisses it. */
export default function TangaFilmOverlay({film, onClose}: {film: CinemaFilm; onClose: () => void}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); onClose(); return; }
      if (DECK_KEYS.has(event.key)) event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return <div className="tanga-film" role="dialog" aria-modal="true" aria-label={film.label} onClick={onClose}>
    <figure className="tanga-film__frame" onClick={event => event.stopPropagation()}>
      <video className="tanga-film__video" src={film.src} autoPlay loop muted playsInline controls preload="auto"/>
      <figcaption><b>{film.label}</b><span>{film.caption}</span></figcaption>
    </figure>
    <button ref={closeRef} type="button" className="tanga-film__close" onClick={onClose}>Close <kbd>Esc</kbd></button>
  </div>;
}
