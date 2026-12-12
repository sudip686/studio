'use client';

import {useEffect, useRef, useState} from 'react';
import type {DeckLayerId, DeckLayerSettings} from '@/lib/deck/layers';
import {CINEMA_HERO} from '@/lib/deck/cinema-hero';
import {cameraEase} from '@/lib/deck/presentation-motion';
import {toggleAmbientSound, ambientSoundOn} from '@/lib/deck/ambient-sound';
import TangaChapterFx from './TangaChapterFx';
import TangaTransparency from './TangaTransparency';
import TangaFilmOverlay, {type CinemaFilm} from './TangaFilmOverlay';

const COUNT_MS = 1400;
const HINT_DELAY_MS = 1000;
const HINT_END_MS = 4000;
// Chapters whose controls hint has already played this session (survives Cinema/Inspect remounts).
const hintedChapters = new Set<string>();
const TITLE_MIN_PX = 52;

/** Keeps a title on one line by shrinking it toward TITLE_MIN_PX; if even that wraps, it wraps at full size. */
function fitTitle() {
  const title = document.querySelector<HTMLElement>('.tanga-deck--cinema .tanga-deck__title');
  const heading = title?.querySelector<HTMLElement>('h1');
  if (!title || !heading) return;
  heading.style.removeProperty('font-size');
  heading.style.removeProperty('white-space');
  const available = title.clientWidth;
  const base = parseFloat(getComputedStyle(heading).fontSize);
  heading.style.setProperty('white-space', 'nowrap', 'important');
  const needed = heading.scrollWidth;
  if (needed <= available) return;
  const fitted = Math.floor(base * (available / needed));
  if (fitted >= TITLE_MIN_PX) heading.style.setProperty('font-size', `${fitted}px`, 'important');
  else heading.style.setProperty('white-space', 'normal', 'important');
}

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
  // The invisible final value fixes the width, so the lockup (and the title beside it) never reflows while counting.
  return <span className="tanga-countup"><i aria-hidden="true">{value}</i><b>{shown}</b></span>;
}

type ChapterRef = {act: string; label: string};

/** Replays the title's wipe-in whenever the chapter or shot changes (the title node itself persists). */
function replayTitleReveal() {
  const title = document.querySelector<HTMLElement>('.tanga-deck--cinema .tanga-deck__title');
  if (!title || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  title.classList.remove('is-revealing');
  void title.offsetWidth;
  title.classList.add('is-revealing');
}

export default function TangaCinemaLayer({mode, shot, step, total, onInspect, layers, onLayerOpacity, heroNote, onBookend, chapter, next, onAct, film}: {
  mode: string;
  shot?: string;
  step: number;
  total: number;
  onInspect: () => void;
  /** Present only on 3D chapters: enables the transparency controls. */
  layers?: DeckLayerSettings;
  onLayerOpacity?: (id: DeckLayerId, opacity: number) => void;
  /** Extra source-basis line under the hero caption (e.g. mapped road length). */
  heroNote?: string;
  /** Final scene only: plays the closing flake bookend. */
  onBookend?: () => void;
  /** Current chapter, shown as an orientation chip. */
  chapter?: ChapterRef;
  /** Following chapter; renders the guided "Next" cue. */
  next?: ChapterRef & {onGo: () => void};
  /** Closing chapter: revisit an act from its beacon. */
  onAct?: (actIndex: number) => void;
  /** Chapters with an optional pre-rendered film: adds a Film button and player. */
  film?: CinemaFilm;
}) {
  // Keep headline figures tied to the authored view they explain. Repeating a
  // chapter metric over every camera angle makes changing views feel duplicated.
  const hero = shot ? CINEMA_HERO[`${mode}/${shot}`] : CINEMA_HERO[mode];
  const progress = total > 1 ? step / (total - 1) : 0;
  const [sound, setSound] = useState(ambientSoundOn);
  const heroRef = useRef<HTMLDivElement | null>(null);
  // Publish the hero width so the title keeps --cinema-title-gap from it.
  useEffect(() => {
    const element = heroRef.current;
    const root = element?.closest<HTMLElement>('.tanga-deck') ?? document.querySelector<HTMLElement>('.tanga-deck');
    if (!root) return;
    if (!element) { root.style.removeProperty('--cinema-hero-w'); return; }
    const publish = () => root.style.setProperty('--cinema-hero-w', `${Math.ceil(element.getBoundingClientRect().width)}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => { observer.disconnect(); root.style.removeProperty('--cinema-hero-w'); };
  }, [mode, shot, hero?.value, hero?.caption]);
  // Title fit runs after the hero publishes its width (which narrows the title block).
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(fitTitle));
    const onResize = () => fitTitle();
    window.addEventListener('resize', onResize);
    document.fonts.addEventListener('loadingdone', onResize);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
      document.fonts.removeEventListener('loadingdone', onResize);
    };
  }, [mode, shot, hero?.value, hero?.caption, heroNote]);
  useEffect(() => { replayTitleReveal(); }, [mode, shot]);
  const [filmOpen, setFilmOpen] = useState(false);
  // A film belongs to one chapter; leaving it closes the player.
  useEffect(() => { setFilmOpen(false); }, [mode]);
  const [hintOn, setHintOn] = useState(false);
  useEffect(() => {
    if (hintedChapters.has(mode)) return;
    hintedChapters.add(mode);
    const show = window.setTimeout(() => setHintOn(true), HINT_DELAY_MS);
    const hide = window.setTimeout(() => setHintOn(false), HINT_END_MS);
    return () => { window.clearTimeout(show); window.clearTimeout(hide); setHintOn(false); };
  }, [mode]);
  useEffect(() => {
    const sync = () => setSound(ambientSoundOn());
    window.addEventListener('tanga:sound', sync);
    return () => window.removeEventListener('tanga:sound', sync);
  }, []);
  return <div className="tanga-cinema" data-mode={mode}>
    {/* Terrain grade for the map engine: teal shadows, warm highlights (greens are desaturated in CSS). */}
    <svg className="tanga-cinema__defs" width="0" height="0" aria-hidden="true" focusable="false">
      <filter id="tanga-terrain-grade" colorInterpolationFilters="sRGB">
        <feComponentTransfer>
          <feFuncR type="table" tableValues="0.03 0.27 0.64 1"/>
          <feFuncG type="table" tableValues="0.05 0.31 0.6 0.97"/>
          <feFuncB type="table" tableValues="0.11 0.35 0.55 0.86"/>
        </feComponentTransfer>
      </filter>
    </svg>
    <TangaChapterFx mode={mode} shot={shot} onAct={onAct}/>
    {/* Keyed by chapter so the letterbox eases in on every chapter opening. */}
    <div key={`letterbox-${mode}`} className="tanga-cinema__letterbox" aria-hidden="true"><i/><i/></div>
    {chapter && <p key={`chip-${mode}`} className="tanga-cinema__chapter"><b>{chapter.act}</b><span>/ {String(total).padStart(2, '0')}</span><em>{chapter.label}</em></p>}
    {next && <button type="button" key={`next-${mode}-${next.act}`} className="tanga-cinema__next" onClick={next.onGo} aria-label={`Next ${next.act.includes('/') ? 'view' : 'chapter'}: ${next.label}`}>
      <small>Next</small><b>{next.act}</b><span>{next.label}</span><i aria-hidden="true">→</i>
    </button>}
    {hero && <div key={`${mode}/${shot ?? ''}`} ref={heroRef} className="tanga-cinema__hero" data-tanga={hero.tanga ? 'true' : undefined}>
      {hero.value && <p className="tanga-cinema__number"><span><CountUp value={hero.value}/></span>{hero.unit && <small>{hero.unit}</small>}</p>}
      {hero.caption && <p className="tanga-cinema__caption">{hero.caption}</p>}
      {heroNote && <p className="tanga-cinema__caption tanga-cinema__note">{heroNote}</p>}
      {hero.tag && <p className="tanga-cinema__tag" data-tag={hero.tag}>{hero.tag}</p>}
    </div>}
    <p className="tanga-cinema__hint" data-on={hintOn} aria-hidden="true">I inspect · ← → move · M sound</p>
    <div className="tanga-cinema__tools">
      {onBookend && <button type="button" className="tanga-cinema__inspect" onClick={onBookend}>Closing ▸</button>}
      {film && <button type="button" className="tanga-cinema__inspect" onClick={() => setFilmOpen(true)}>Film ▸</button>}
      {layers && onLayerOpacity && <TangaTransparency layers={layers} onOpacity={onLayerOpacity} variant="cinema"/>}
      <button type="button" className="tanga-cinema__inspect" aria-pressed={sound} onClick={toggleAmbientSound} aria-keyshortcuts="M">Sound <kbd>M</kbd></button>
      <button type="button" className="tanga-cinema__inspect" onClick={onInspect} aria-keyshortcuts="I">Inspect <kbd>I</kbd></button>
    </div>
    {film && filmOpen && <TangaFilmOverlay film={film} onClose={() => setFilmOpen(false)}/>}
    <div className="tanga-cinema__progress" role="progressbar" aria-label="Presentation progress" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step + 1}>
      <i style={{transform: `scaleX(${progress})`}}/>
    </div>
  </div>;
}
