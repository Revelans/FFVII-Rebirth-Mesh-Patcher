// The game's surfaces, rebuilt for WebGL.
//
// The game keeps each property in a texture of its own with one channel, and
// its normal maps carry two (the third follows from the others). three.js
// expects channels packed the glTF way, so the pieces of its shader that read
// them are swapped for ones that read the game's.
//
// The same patch adds what makes a model feel present: a slow breath, hair and
// cloth that drift, and the light it is drawn in with when it first appears.

import * as THREE from '../vendor/three/three.module.min.js';

// The greens of the Lifestream, measured in the remake's own pictures: emerald
// where it flows, leaf green where it gathers, nearly white in its heart, all
// on a night of deep sea green. The stage is developed like film, which washes
// a strong green out to mint. Taking a little red away beforehand makes up for
// it -- hence the numbers below zero.
export const LIGHT = {
  stream: new THREE.Color(-0.105, 0.740, 0.240),
  leaf: new THREE.Color(0.010, 0.820, 0.120),
  deep: new THREE.Color(0.004, 0.300, 0.290),
  spark: new THREE.Color(0.420, 1.150, 0.620),
  dusk: new THREE.Color(0.0075, 0.0330, 0.0265),
  night: new THREE.Color(0.0030, 0.0112, 0.0104),
  haze: new THREE.Color(0.0000, 0.0300, 0.0205),
  sky: new THREE.Color(0.0040, 0.0190, 0.0440),
};
export const MAKO = new THREE.Color(-0.120, 0.880, 0.300);

// One set per scene; every material in it shares these, so changing a value
// changes them all at once.
export const makeShared = () => ({
  uTime: { value: 0 },
  uLife: { value: 1 },
  uReveal: { value: 1 },
  uLow: { value: 0 },
  uHigh: { value: 1.8 },
  uScan: { value: 0 },
  uScanOn: { value: 0 },
  uFlash: { value: 0 },
  uGlow: { value: MAKO.clone() },
});

const NOISE = /* glsl */`
  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1); p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise3(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x),
                   mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
                   mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
  }`;

const MOVE_HEAD = /* glsl */`
  #include <common>
  attribute vec4 alive;            // drift, rise, swell -- see pose.py
  uniform float uTime, uLife;
  varying vec3 vPlace;`;

const MOVE = /* glsl */`
  #include <begin_vertex>
  {
    float breath = 0.5 + 0.5 * sin(uTime * 1.32);
    transformed.y += alive.y * breath * 0.0042 * uLife;
    transformed += normal * alive.z * breath * 0.0026 * uLife;
    float drift = alive.x * alive.x * uLife;
    float phase = position.y * 2.3 + position.x * 1.7;
    transformed.x += drift * 0.015 * sin(uTime * 0.92 + phase);
    transformed.z += drift * 0.019 * sin(uTime * 0.71 + phase * 1.4 + 1.7);
  }
  vPlace = transformed;`;

const REVEAL_HEAD = /* glsl */`
  #include <common>
  uniform float uReveal, uLow, uHigh, uScan, uScanOn, uFlash;
  uniform vec3 uGlow;
  varying vec3 vPlace;
  ${NOISE}`;

const REVEAL = /* glsl */`
  #include <clipping_planes_fragment>
  float ahead = -1.0;
  if (uReveal < 0.999) {
    float front = mix(uLow - 0.05, uHigh + 0.30, uReveal);
    // It comes and goes as dust, three millimetres a grain.
    float grain = noise3(vPlace * 7.0) * 0.12 + hash3(floor(vPlace * 330.0)) * 0.13;
    ahead = vPlace.y + grain - front;
    if (ahead > 0.0) discard;
  }`;

const GLOW = /* glsl */`
  #include <emissivemap_fragment>
  if (uReveal < 0.999)
    totalEmissiveRadiance += uGlow * (pow(smoothstep(-0.12, 0.0, ahead), 3.0) * 1.9
                                      + smoothstep(-0.60, 0.0, ahead) * 0.12);
  if (uScanOn > 0.0) {
    float s = vPlace.y - uScan;
    totalEmissiveRadiance += uGlow * uScanOn * (exp(-s * s * 1700.0) * 2.2
      + exp(-abs(s) * 8.0) * 0.16);
  }`;

const CHUNKS = [
  ['#include <roughnessmap_fragment>', `
    float roughnessFactor = roughness;
    #ifdef USE_ROUGHNESSMAP
      roughnessFactor *= texture2D(roughnessMap, vRoughnessMapUv).r;
    #endif
    roughnessFactor = clamp(roughnessFactor, 0.05, 1.0);`],
  ['#include <metalnessmap_fragment>', `
    float metalnessFactor = metalness;
    #ifdef USE_METALNESSMAP
      metalnessFactor *= texture2D(metalnessMap, vMetalnessMapUv).r;
    #endif`],
  ['#include <alphamap_fragment>', `
    #ifdef USE_ALPHAMAP
      diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).r;
    #endif`],
  // Two channels in, three out. The map's Y already points the way V does.
  ['#include <normal_fragment_maps>', `
    #ifdef USE_NORMALMAP_TANGENTSPACE
      vec3 mapN = vec3(texture2D(normalMap, vNormalMapUv).xy * 2.0 - 1.0, 0.0);
      mapN.z = sqrt(max(0.0, 1.0 - dot(mapN.xy, mapN.xy)));
      mapN.xy *= normalScale;
      normal = normalize(tbn * mapN);
    #endif`],
];

// Light that has travelled a little way under the skin comes back red, most
// of all where the surface turns away from the eye.
const SKIN = /* glsl */`
  {
    float away = 1.0 - saturate(dot(normalize(normal), normalize(vViewPosition)));
    float lum = dot(reflectedLight.indirectDiffuse + reflectedLight.directDiffuse, vec3(0.33));
    outgoingLight += diffuseColor.rgb * vec3(1.0, 0.33, 0.22) * pow(away, 2.4) * lum * 0.55;
  }`;

// The iris is painted across a whole picture of its own and sits in the middle
// of the eyeball; its size was measured from where the cornea bulges.
const EYE = /* glsl */`
  #ifdef USE_MAP
  {
    const float IRIS = 0.225;
    vec2 c = vMapUv - 0.5;
    float r = length(c);
    vec3 iris = texture2D(map, 0.5 + c * (0.5 / IRIS)).rgb;
    vec3 white = texture2D(uWhite, vMapUv).rgb * vec3(0.86, 0.88, 0.90);
    float on = smoothstep(IRIS * 1.03, IRIS * 0.90, r);
    iris *= 1.35 * (1.0 - 0.78 * smoothstep(IRIS * 0.62, IRIS, r));
    diffuseColor.rgb = mix(white, iris, on);
    eyeGlow = iris * on * 0.07;
  }
  #endif`;

const RIM = /* glsl */`
  if (uFlash > 0.0) {
    float away = 1.0 - saturate(dot(normalize(normal), normalize(vViewPosition)));
    outgoingLight += uGlow * uFlash * (pow(away, 2.0) * 2.4 + 0.05);
  }`;

export function tailor(material, shared, { skin = false, white = null } = {}) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    if (white) shader.uniforms.uWhite = { value: white };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', MOVE_HEAD)
      .replace('#include <begin_vertex>', MOVE);
    let f = shader.fragmentShader
      .replace('#include <common>', REVEAL_HEAD)
      .replace('#include <clipping_planes_fragment>', REVEAL)
      .replace('#include <emissivemap_fragment>', GLOW);
    for (const [from, to] of CHUNKS) f = f.replace(from, to);
    if (white) {
      f = f.replace('varying vec3 vPlace;', 'varying vec3 vPlace;\nuniform sampler2D uWhite;')
        .replace('#include <map_fragment>', `vec3 eyeGlow = vec3(0.0);\n${EYE}`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += eyeGlow;');
    }
    f = f.replace('#include <opaque_fragment>',
      `${RIM}${skin ? SKIN : ''}
      // One impossible pixel would bloom into a bright square.
      outgoingLight = min(max(outgoingLight, vec3(0.0)), vec3(14.0));
      #include <opaque_fragment>`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => (skin ? 'game-skin' : white ? 'game-eye' : 'game');
  return material;
}

// Shadows must follow the same movement and the same cut-outs, or hair casts
// the shadow of the card it is painted on.
export function shadowOf(material, shared) {
  const depth = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    alphaMap: material.alphaMap, map: material.map,
    alphaTest: material.alphaMap ? 0.5 : 0, side: THREE.DoubleSide,
  });
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', MOVE_HEAD)
      .replace('#include <begin_vertex>', MOVE);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', REVEAL_HEAD)
      .replace('#include <clipping_planes_fragment>', REVEAL)
      .replace(...CHUNKS[2]);
  };
  depth.customProgramCacheKey = () => 'game-depth';
  return depth;
}

// Every shader a model needs, its shadow's included, put together off to the side
// before anything is drawn with it. One that is still being put together when a
// draw asks for it holds up all drawing on the card, the window's own included,
// for a tenth of a second and more -- whoever asked.
//
// A shader also depends on whether it draws into a texture (`into`) or straight
// to the canvas. Shadows always go into one; which one makes no difference.
let anyTexture = null;
export async function prepare(renderer, model, camera, scene, into = null) {
  const shadows = new THREE.Group();
  for (const m of model.meshes) {
    if (m.castShadow) shadows.add(new THREE.Mesh(m.geometry, m.customDepthMaterial));
  }
  anyTexture ||= new THREE.WebGLRenderTarget(1, 1);
  renderer.setRenderTarget(into);
  const looks = renderer.compileAsync(model.group, camera, scene);
  renderer.setRenderTarget(into || anyTexture);
  const dark = renderer.compileAsync(shadows, camera, scene);
  renderer.setRenderTarget(null);
  await Promise.all([looks, dark]);
}

// A part seen through whatever is in front of it, moving as the model does.
export function highlight(shared) {
  const m = new THREE.MeshBasicMaterial({
    color: MAKO, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', MOVE_HEAD)
      .replace('#include <begin_vertex>', MOVE);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <opaque_fragment>', `
        diffuseColor.a = 0.18 + 0.09 * sin(uTime * 3.4);
        #include <opaque_fragment>`);
  };
  return m;
}

export function surface(spec, maps, shared) {
  const { kind } = spec;
  const m = new THREE.MeshPhysicalMaterial({
    side: THREE.DoubleSide,
    map: maps.color || null,
    normalMap: maps.normal || null,
    roughnessMap: maps.roughness || null,
    metalnessMap: maps.metallic || null,
    aoMap: maps.occlusion || null,
    alphaMap: maps.coverage || maps.opacity || null,
    emissiveMap: maps.emissive || null,
    roughness: maps.roughness ? 1 : 0.55,
    metalness: maps.metallic ? 1 : 0,
  });
  if (maps.emissive) { m.emissive.setScalar(1); m.emissiveIntensity = 1.6; }
  if (maps.coverage) {
    m.alphaTest = 0.42;
    m.alphaToCoverage = true;
  } else if (maps.opacity) {
    m.transparent = true;
    m.depthWrite = false;
  }
  if (!maps.color) m.color.set(kind === 'plain' ? 0x8d9a9c : 0xb9c2c4);

  if (kind === 'skin') {
    m.specularIntensity = 0.62;
    if (!maps.roughness) m.roughness = 0.5;
  } else if (kind === 'hair') {
    m.roughness = maps.roughness ? 0.92 : 0.45;
    m.metalness = 0;
    m.metalnessMap = null;
    m.anisotropy = 0.65;
    m.anisotropyRotation = Math.PI / 2;
    m.color.setScalar(1.22);
    m.aoMapIntensity = 0.8;
    m.envMapIntensity = 0.62;
  } else if (kind === 'eye') {
    m.roughness = 0.35;
    m.roughnessMap = null;
    m.metalness = 0;
    m.metalnessMap = null;
    m.normalMap = null;
    m.aoMapIntensity = 0.55;
    m.envMapIntensity = 0.7;
    m.clearcoat = 0.6;
    m.clearcoatRoughness = 0.08;
    m.alphaMap = null;
    m.alphaTest = 0;
    m.alphaToCoverage = false;
  } else if (kind === 'fabric') {
    m.sheen = 0.5;
    m.sheenRoughness = 0.55;
    m.sheenColor.set(0xffffff).multiplyScalar(0.35);
  } else if (kind === 'glass') {
    m.transparent = true;
    m.depthWrite = false;
    m.opacity = maps.color ? 0.45 : 0.22;
    m.roughness = 0.05;
    m.roughnessMap = null;
    m.clearcoat = 1;
    m.clearcoatRoughness = 0.02;
  } else if (kind === 'gem') {
    m.color.set(0x37e59a);
    m.emissive.set(0x0c5b3a);
    m.roughness = 0.08;
    m.clearcoat = 1;
  }
  tailor(m, shared, { skin: kind === 'skin', white: kind === 'eye' && maps.color ? maps.sclera : null });
  return m;
}
