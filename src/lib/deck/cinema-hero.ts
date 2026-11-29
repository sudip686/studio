// Hero numbers and evidence tags for Cinema mode. Every figure is lifted from
// the sourced SLIDE_FACTS / resource statements in TangaDeckWorkbench — do not
// hand-type new numbers here.
export type CinemaHero = {
  readonly value?: string;
  readonly unit?: string;
  readonly caption?: string;
  /** Tanga's own headline figure: the only place orange is allowed. */
  readonly tanga?: boolean;
  readonly tag?: 'Conceptual' | 'Illustrative' | 'Indicated';
};

export const CINEMA_HERO: Readonly<Record<string, CinemaHero>> = {
  work_completed: {},
  ranking: {caption: '2023 benchmark · ten reported projects'},
  'ranking/tanga-enters': {tanga: true, value: '#5', caption: 'Tanga in this benchmark set'},
  tanzania: {value: '72', unit: 'km', caption: 'to Tanga Port'},
  topography: {value: '0.66', unit: 'm', caption: 'Source spacing · Aug 2025 aerial DTM'},
  // Project-stated distance to Tanga Port (same figure as chapter 02). The mapped road geometry is appended at runtime.
  accessibility: {value: '72', unit: 'km', caption: 'Project to Tanga Port · project-stated'},
  drillholes: {value: '100', caption: 'Diamond holes'},
  resource: {tanga: true, value: '148', unit: 'Mt', caption: '@ 4.94% TGC', tag: 'Indicated'},
  mine_planning: {tag: 'Conceptual'},
  // Overview: the layout has exactly two RF1 optimized pit shells (the scene refuses to build otherwise).
  'mine_planning/shell': {value: '2', unit: 'pits', caption: 'RF1 optimized shells', tag: 'Conceptual'},
  // Pit blocks view: the displayed RF1 cells are the >=3% TGC cells inside both optimized shells.
  'mine_planning/pit-blocks': {value: '≥3', unit: '% TGC', caption: 'RF1 ore cells inside both pit shells', tag: 'Conceptual'},
  metallurgy: {value: '>97', unit: '% TC', caption: 'Concentrate · all 8 composites', tag: 'Illustrative'},
};
