'use client';

import {useMemo, type CSSProperties} from 'react';

const COLS = 16;

/** Hex-tile wipe that covers the stage while the map and 3D engines swap. */
export default function TangaHexWipe({wipeKey, durationMs}: {wipeKey: number; durationMs: number}) {
  const tiles = useMemo(() => {
    const width = 100 / (COLS - 1); // vw
    const aspect = typeof window === 'undefined' ? 16 / 9 : window.innerWidth / window.innerHeight;
    const height = width * 1.1547;
    const step = height * 0.75;
    const heightVw = 100 / aspect;
    const rows = Math.ceil(heightVw / step) + 2;
    const cx = 50, cy = heightVw / 2;
    const items: Array<{x: number; y: number; delay: number}> = [];
    for (let r = -1; r < rows; r++) {
      for (let c = -1; c <= COLS; c++) {
        const x = c * width + (r % 2 ? width / 2 : 0);
        const y = r * step;
        const distance = Math.hypot(x - cx, y - cy) / Math.hypot(cx, cy);
        items.push({x, y, delay: distance * 0.45 * durationMs});
      }
    }
    return {items, width, height};
  }, [durationMs]);
  return <div key={wipeKey} className="tanga-hexwipe" aria-hidden="true" style={{'--hex-ms': `${durationMs}ms`} as CSSProperties}>
    {tiles.items.map((tile, index) => <i key={index} style={{left: `${tile.x}vw`, top: `${tile.y}vw`, width: `${tiles.width * 1.04}vw`, height: `${tiles.height * 1.04}vw`, animationDelay: `${tile.delay}ms`}}/>)}
  </div>;
}
