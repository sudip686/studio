import * as THREE from 'three';

/** Shared clock for every water surface; the scene's render loop advances it once per frame. */
const waterTime = {value: 0};

export function setWaterTime(seconds: number) {
  waterTime.value = seconds;
}

const RIPPLE_SCALE = 0.16;
const RIPPLE_SPEED = 0.55;
const GLINT_POWER = 28;
const GLINT_STRENGTH = 1.5;

/**
 * Standard material with slowly drifting ripples and a sun glint. Pond colour stays the authored
 * colour (the ripples only modulate it), so this is a finish, not a data layer.
 */
export function createWaterMaterial(color: number, options: {side?: THREE.Side} = {}) {
  const material = new THREE.MeshStandardMaterial({color, roughness: 0.74, metalness: 0, side: options.side ?? THREE.DoubleSide});
  material.userData.waterSurface = true;
  material.onBeforeCompile = shader => {
    shader.uniforms.uWaterTime = waterTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWaterPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWaterPos;
uniform float uWaterTime;
float waterWave(vec2 p, float t) {
  return sin(p.x * 1.7 + t * 1.3) * 0.5 + sin(p.y * 2.3 - t * 1.1) * 0.35 + sin((p.x + p.y) * 3.1 + t * 1.9) * 0.15;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec2 wp = vWaterPos.xz * ${RIPPLE_SCALE.toFixed(3)};
float wt = uWaterTime * ${RIPPLE_SPEED.toFixed(2)};
float w0 = waterWave(wp, wt);
diffuseColor.rgb *= 1.0 + 0.24 * w0;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
#if NUM_DIR_LIGHTS > 0
{
  float e = 0.35;
  vec3 slope = vec3(waterWave(wp + vec2(e, 0.0), wt) - w0, 0.0, waterWave(wp + vec2(0.0, e), wt) - w0) * 0.9;
  vec3 wn = normalize(vec3(0.0, 1.0, 0.0) - slope);
  vec3 viewDir = normalize(vViewPosition);
  vec3 wn_view = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
  vec3 refl = reflect(-viewDir, wn_view);
  float glint = pow(max(dot(refl, normalize(directionalLights[0].direction)), 0.0), ${GLINT_POWER.toFixed(1)});
  totalEmissiveRadiance += directionalLights[0].color * glint * ${GLINT_STRENGTH.toFixed(2)};
}
#endif`);
  };
  material.customProgramCacheKey = () => 'tanga-water-ripple-v2';
  return material;
}
