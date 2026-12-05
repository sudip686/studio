import * as THREE from 'three';

/** Particles in the ring buffer; the oldest is recycled when the pool is full. */
const POOL = 900;
const UP_SPEED_MPS = 5;
const SPREAD_MPS = 1.6;
const GROW = 3.2;
const MAX_ALPHA = 0.8;

const VERTEX = /* glsl */ `
  attribute vec3 aPos;
  attribute vec3 aData; // x: size (m), y: alpha, z: seed
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vUv = uv;
    vAlpha = aData.y;
    vSeed = aData.z;
    // World-size billboard in view space, so no camera uniform is needed.
    vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
    mv.xy += (uv - 0.5) * 2.0 * aData.x;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    // Lumpy edge so each puff reads as a billow rather than a perfect disc.
    float angle = atan(p.y, p.x);
    float lump = 0.82 + 0.12 * sin(angle * 3.0 + vSeed * 6.2831) + 0.06 * sin(angle * 7.0 + vSeed * 17.0);
    float d = length(p) / lump;
    float a = 1.0 - smoothstep(0.05, 1.0, d);
    a = pow(a, 1.35);
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor, a * vAlpha);
  }
`;

/**
 * Soft billboard dust: puffs rise, spread, grow and fade. Positions are in the
 * parent's local space, so add `root` wherever the emitters live. Purely visual.
 */
export class DustFx {
  readonly mesh: THREE.Mesh;
  private pos = new Float32Array(POOL * 3);
  private vel = new Float32Array(POOL * 3);
  private data = new Float32Array(POOL * 3);
  private age = new Float32Array(POOL).fill(Infinity);
  private life = new Float32Array(POOL).fill(1);
  private size0 = new Float32Array(POOL);
  private cursor = 0;
  private posAttr: THREE.InstancedBufferAttribute;
  private dataAttr: THREE.InstancedBufferAttribute;

  constructor(colour = 0xece6d8) {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.setAttribute('uv', quad.getAttribute('uv'));
    this.posAttr = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.dataAttr = new THREE.InstancedBufferAttribute(this.data, 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aPos', this.posAttr);
    geometry.setAttribute('aData', this.dataAttr);
    geometry.instanceCount = POOL;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
      uniforms: {uColor: {value: new THREE.Color(colour)}},
      transparent: true, depthWrite: false, depthTest: true, toneMapped: false, fog: false,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'Dust · display only';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.mesh.userData.displayOnly = true;
  }

  /** Release one puff at `at`, drifting with `drift` (m/s) on top of the built-in lift. */
  emit(at: THREE.Vector3, size: number, lifeSec: number, drift?: THREE.Vector3) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % POOL;
    const j = i * 3;
    const jitter = size * 0.35;
    this.pos[j] = at.x + (Math.random() - 0.5) * jitter;
    this.pos[j + 1] = at.y + Math.random() * jitter * 0.4;
    this.pos[j + 2] = at.z + (Math.random() - 0.5) * jitter;
    this.vel[j] = (Math.random() - 0.5) * SPREAD_MPS + (drift?.x ?? 0);
    this.vel[j + 1] = UP_SPEED_MPS * (0.6 + Math.random() * 0.8) + (drift?.y ?? 0);
    this.vel[j + 2] = (Math.random() - 0.5) * SPREAD_MPS + (drift?.z ?? 0);
    this.age[i] = 0;
    this.life[i] = lifeSec * (0.8 + Math.random() * 0.4);
    this.size0[i] = size;
    this.data[j + 2] = Math.random();
  }

  /** Advance every live puff by `dt` seconds of wall time. */
  update(dt: number) {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.1);
    for (let i = 0; i < POOL; i++) {
      const j = i * 3;
      if (this.age[i] >= this.life[i]) { this.data[j + 1] = 0; continue; }
      this.age[i] += step;
      const t = this.age[i] / this.life[i];
      this.pos[j] += this.vel[j] * step;
      this.pos[j + 1] += this.vel[j + 1] * step;
      this.pos[j + 2] += this.vel[j + 2] * step;
      // Slow as it rises so the plume hangs rather than shooting away.
      this.vel[j + 1] *= 1 - 0.6 * step;
      this.data[j] = this.size0[i] * (1 + GROW * t);
      // Quick fade-in, long fade-out.
      this.data[j + 1] = MAX_ALPHA * Math.min(1, t * 8) * (1 - t) * (1 - t);
    }
    this.posAttr.needsUpdate = true;
    this.dataAttr.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}
