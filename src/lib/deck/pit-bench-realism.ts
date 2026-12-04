import * as THREE from 'three';

/**
 * Visual-only helpers that make the conceptual pit benches read as rock.
 * They never touch the registered RF1 depth limit: they only (a) smooth the
 * 25 m raster staircase out of the crest-distance field and (b) colour the
 * faces, berms and toes. Toggle with PIT_BENCH_REALISM.
 */
export const PIT_BENCH_REALISM = true;
/** Vertex spacing needs to be finer than a ~3.6 m bench face to show it at all. */
export const PIT_SUBDIVISIONS_REALISM = 8;
/** Upper bound on vertices per pit mesh; subdivisions drop toward legacy if exceeded. */
export const PIT_MAX_VERTICES = 200_000;
export const PIT_SUBDIVISIONS_LEGACY = 4;

function hash2(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth 2-D value noise in 0..1. */
export function valueNoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function fbm(x: number, y: number) {
  return valueNoise(x, y) * 0.55 + valueNoise(x * 2.1, y * 2.1) * 0.3 + valueNoise(x * 4.3, y * 4.3) * 0.15;
}

/**
 * Bilinear distance field with the raster staircase blurred out.
 * `exact` is the existing cell-edge distance; sampled on a half-cell grid and
 * box-blurred twice so crest and toe lines become smooth curves.
 */
export function buildSmoothedDistanceField(
  width: number,
  height: number,
  exact: (u: number, v: number) => number,
) {
  const step = 0.5, pad = 1;
  const gw = Math.round((width + pad * 2) / step) + 1;
  const gh = Math.round((height + pad * 2) / step) + 1;
  let grid = new Float32Array(gw * gh);
  for (let k = 0; k < gw; k++) for (let l = 0; l < gh; l++) grid[l * gw + k] = exact(-pad + k * step, -pad + l * step);
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(grid.length);
    for (let k = 0; k < gw; k++) for (let l = 0; l < gh; l++) {
      let sum = 0, count = 0;
      for (let dk = -1; dk <= 1; dk++) for (let dl = -1; dl <= 1; dl++) {
        const kk = k + dk, ll = l + dl;
        if (kk < 0 || ll < 0 || kk >= gw || ll >= gh) continue;
        sum += grid[ll * gw + kk];
        count++;
      }
      next[l * gw + k] = sum / count;
    }
    grid = next;
  }
  return (u: number, v: number) => {
    const fk = THREE.MathUtils.clamp((u + pad) / step, 0, gw - 1.001);
    const fl = THREE.MathUtils.clamp((v + pad) / step, 0, gh - 1.001);
    const k = Math.floor(fk), l = Math.floor(fl);
    const tk = fk - k, tl = fl - l;
    const a = grid[l * gw + k], b = grid[l * gw + k + 1], c = grid[(l + 1) * gw + k], d = grid[(l + 1) * gw + k + 1];
    return (a * (1 - tk) + b * tk) * (1 - tl) + (c * (1 - tk) + d * tk) * tl;
  };
}

// Weathered laterite / graphitic schist: earthy mid-tones so benches read as cut ground, not white stripes.
const TREAD = new THREE.Color(0x8d7358);
const BERM = new THREE.Color(0x9a7f61);
const FACE = new THREE.Color(0x6a5241);
const FACE_PALE = new THREE.Color(0x836a52);
const CREST = new THREE.Color(0xa88c6b);
const TOE = new THREE.Color(0x3d3027);
const SCREE = new THREE.Color(0x766756);

export type BenchShadeInput = {
  x: number; z: number;
  /** World height of the vertex. */
  y: number;
  /** 0 at the crest of a face, 1 at its toe (existing `face` value). */
  face: number;
  /** Metres from the toe along the tread, 0 on faces. */
  treadRun: number;
  benchPitch: number;
  faceRun: number;
  depthBelowGround: number;
  maxDepth: number;
};

/** Fills `out` with a vertex colour. */
export function shadeBench(input: BenchShadeInput, out: THREE.Color) {
  const {x, z, y, face, treadRun, benchPitch, faceRun, depthBelowGround, maxDepth} = input;
  const wall = THREE.MathUtils.smoothstep(face, 0, 0.05) * (1 - THREE.MathUtils.smoothstep(face, 0.97, 1));
  const onTread = 1 - wall;
  const grain = fbm(x * 0.35, z * 0.35);
  const coarse = fbm(x * 0.045, z * 0.045);

  // Faces: banded rock. Strata follow elevation with noise so bands are not ruler-straight.
  const strata = Math.sin(y * 1.9 + coarse * 6) * 0.5 + 0.5;
  out.copy(FACE).lerp(FACE_PALE, strata * 0.55 + grain * 0.25);
  // Treads: packed berm, paler where trucks run (centre of the tread), rougher at the edges.
  const centre = 1 - Math.abs(THREE.MathUtils.clamp(treadRun / Math.max(1e-3, benchPitch - faceRun), 0, 1) - 0.5) * 2;
  const tread = TREAD.clone().lerp(BERM, centre * 0.7 + grain * 0.2);
  out.lerp(tread, onTread);

  // Crest lip catches light; toe scree and shadow sit right under each face.
  out.lerp(CREST, (1 - THREE.MathUtils.smoothstep(face, 0.01, 0.1)) * wall * 0.5);
  const toeShadow = wall * THREE.MathUtils.smoothstep(face, 0.7, 0.98) + onTread * (1 - THREE.MathUtils.smoothstep(treadRun, 0, 3.2));
  out.lerp(TOE, THREE.MathUtils.clamp(toeShadow, 0, 1) * 0.4);
  const scree = onTread * (1 - THREE.MathUtils.smoothstep(treadRun, 0.6, 4.2)) * THREE.MathUtils.smoothstep(grain, 0.45, 0.8);
  out.lerp(SCREE, scree * 0.5);

  // Fixed, deterministic speckle, then darker toward the pit floor.
  out.multiplyScalar(0.9 + grain * 0.2);
  out.multiplyScalar(1 - Math.min(1, Math.max(0, depthBelowGround) / Math.max(1, maxDepth)) * 0.32);
  return out;
}
