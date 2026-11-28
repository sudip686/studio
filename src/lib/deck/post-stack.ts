import * as THREE from 'three';
import {EffectComposer} from 'three/examples/jsm/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/examples/jsm/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/examples/jsm/postprocessing/OutputPass.js';
import {ShaderPass} from 'three/examples/jsm/postprocessing/ShaderPass.js';

export type PostQuality = 'off' | 'low' | 'high';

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

export type PostStack = {
  render: (elapsed: number) => void;
  setSize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
};

/** Shared Three post stack: ACES tonemap, thresholded bloom, grade, vignette, grain. */
export function createPostStack(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, quality: PostQuality,
): PostStack | null {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  if (quality === 'off' || quality === 'low') return null; // low: ACES only, no extra render targets
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // Threshold keeps bloom on emissive/specular highlights only (selective by luminance).
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.35, 0.6, 0.9));
  composer.addPass(new OutputPass());
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  return {
    render: elapsed => { grade.uniforms.time.value = elapsed; composer.render(); },
    setSize: (width, height, pixelRatio) => { composer.setPixelRatio(pixelRatio); composer.setSize(width, height); },
    dispose: () => composer.dispose(),
  };
}
