import * as THREE from 'three';
import {EffectComposer} from 'three/examples/jsm/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/examples/jsm/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/examples/jsm/postprocessing/OutputPass.js';
import {ShaderPass} from 'three/examples/jsm/postprocessing/ShaderPass.js';

export type PostQuality = 'off' | 'low' | 'high';

export type PostLook = {exposure?: number; bloomStrength?: number; bloomThreshold?: number};

/** `?post=off|low|high` overrides the automatic choice (used for perf checks). */
export function resolvePostQuality(lowPower: boolean): PostQuality {
  const forced = new URLSearchParams(window.location.search).get('post');
  if (forced === 'off' || forced === 'low' || forced === 'high') return forced;
  return lowPower ? 'low' : 'high';
}

// Final look, applied after ACES in display space: teal shadows / warm
// highlights, greens desaturated 40%, vignette and film grain.
const GradeShader = {
  uniforms: {tDiffuse: {value: null as THREE.Texture | null}, time: {value: 0}, vignette: {value: 0.55}, grain: {value: 0.035}},
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float time, vignette, grain; varying vec2 vUv;
    vec3 rgb2hsv(vec3 c){ vec4 K=vec4(0.,-1./3.,2./3.,-1.); vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g)); vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r)); float d=q.x-min(q.w,q.y); float e=1e-10; return vec3(abs(q.z+(q.w-q.y)/(6.*d+e)),d/(q.x+e),q.x); }
    vec3 hsv2rgb(vec3 c){ vec4 K=vec4(1.,2./3.,1./3.,3.); vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www); return c.z*mix(K.xxx,clamp(p-K.xxx,0.,1.),c.y); }
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec4 src = texture2D(tDiffuse, vUv); vec3 c = src.rgb;
      vec3 hsv = rgb2hsv(c);
      float green = smoothstep(0.17, 0.25, hsv.x) * (1.0 - smoothstep(0.42, 0.50, hsv.x));
      hsv.y *= 1.0 - 0.4 * green;
      c = hsv2rgb(hsv);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(c, c * vec3(0.86, 1.0, 1.08), (1.0 - smoothstep(0.0, 0.5, l)) * 0.6);
      c = mix(c, c * vec3(1.08, 1.0, 0.9), smoothstep(0.45, 1.0, l) * 0.5);
      vec2 d = vUv - 0.5; d.x *= 1.15;
      c *= 1.0 - vignette * smoothstep(0.35, 0.85, length(d));
      c += (hash(vUv * 1024.0 + fract(time) * 61.0) - 0.5) * grain;
      gl_FragColor = vec4(c, src.a);
    }`,
};

// Adaptive level: 2 = full, 1 = no bloom, 0 = bypass composer. Steps down when
// the smoothed frame time stays over budget; never steps back up in a session.
const SLOW_FRAME_MS = 24;
const SLOW_FRAMES_TO_DEGRADE = 90;

export function createPostGovernor() {
  let level = 2;
  let last = 0;
  let slow = 0;
  return {
    level(now: number) {
      const dt = last ? now - last : 0;
      last = now;
      if (dt > 0 && dt < 500) {
        slow = dt > SLOW_FRAME_MS ? slow + 1 : Math.max(0, slow - 2);
        if (slow >= SLOW_FRAMES_TO_DEGRADE && level > 0) { level -= 1; slow = 0; }
      }
      return level;
    },
  };
}

export type PostStack = {
  render: (elapsed: number) => void;
  setSize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
};

/** Shared Three post stack: ACES tonemap, thresholded bloom, grade, vignette, grain. */
export function createPostStack(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, quality: PostQuality, look: PostLook = {},
): PostStack | null {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // Keep the chapter's authored exposure (render-foundation); the look scales it.
  renderer.toneMappingExposure *= look.exposure ?? 1;
  if (quality === 'off' || quality === 'low') return null; // low: ACES only, no extra render targets
  const size = renderer.getSize(new THREE.Vector2());
  // Half-float targets need a renderable float extension; without it the composer outputs black.
  const gl = renderer.getContext();
  const halfFloatOk = renderer.capabilities.isWebGL2 && !!(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'));
  const target = halfFloatOk ? undefined : new THREE.WebGLRenderTarget(size.x, size.y, {type: THREE.UnsignedByteType});
  const composer = new EffectComposer(renderer, target);
  const governor = createPostGovernor();
  composer.addPass(new RenderPass(scene, camera));
  // Threshold keeps bloom on emissive/specular highlights only (selective by luminance).
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), look.bloomStrength ?? 0.35, 0.6, look.bloomThreshold ?? 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  return {
    render: elapsed => {
      const level = governor.level(performance.now());
      bloom.enabled = level >= 2;
      if (level === 0) { renderer.render(scene, camera); return; } // slow GPU: plain ACES render
      grade.uniforms.time.value = elapsed;
      composer.render();
    },
    setSize: (width, height, pixelRatio) => { composer.setPixelRatio(pixelRatio); composer.setSize(width, height); },
    dispose: () => composer.dispose(),
  };
}
