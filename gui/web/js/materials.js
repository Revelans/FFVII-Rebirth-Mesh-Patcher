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
import { light } from './lighting.js';

// Linear colours before tone mapping. The sky and water share a blue base,
// leaving the brighter mint highlights to the strands, sparks and ring.
export const LIGHT = {
  stream: new THREE.Color(0.065, 0.440, 0.340),
  leaf: new THREE.Color(0.165, 0.545, 0.305),
  deep: new THREE.Color(0.034, 0.185, 0.245),
  spark: new THREE.Color(0.540, 0.970, 0.795),
  dusk: new THREE.Color(0.0100, 0.0230, 0.0390),
  night: new THREE.Color(0.0040, 0.0080, 0.0160),
  haze: new THREE.Color(0.0030, 0.0210, 0.0260),
  sky: new THREE.Color(0.0080, 0.0150, 0.0380),
};
export const MAKO = new THREE.Color(0.085, 0.490, 0.375);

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
  attribute vec4 alive;            // drift, rise, reserved, shade
  uniform float uTime, uLife;
  varying float vBeyondPool;
  varying vec3 vPlace;
  varying float vShade;
  #ifdef HAS_FINE
    attribute vec2 uv2;
    varying vec2 vFine;
  #endif`;

const MOVE = /* glsl */`
  #include <begin_vertex>
  {
    float drift = alive.x * alive.x * uLife;
    float phase = position.y * 2.3 + position.x * 1.7;
    transformed.x += drift * 0.015 * sin(uTime * 0.92 + phase);
    transformed.z += drift * 0.019 * sin(uTime * 0.71 + phase * 1.4 + 1.7);
  }`;

const AFTER_SKIN = /* glsl */`
  #include <skinning_vertex>
  // Carry clothing and jewellery with the torso in model space. Offsetting
  // along surface normals inflates every bead and separates hard edges.
  float breath = 0.5 + 0.5 * sin(uTime * 1.32);
  transformed.yz += vec2(0.0042, 0.0026) * alive.y * breath * uLife;
  vPlace = transformed;
  vShade = alive.w;
  vBeyondPool = -1.0;
  if (determinant(mat3(modelMatrix)) < 0.0) {
    vec3 below = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vec2 surface = mix(below.xz, cameraPosition.xz, -below.y / max(0.001, cameraPosition.y - below.y));
    vBeyondPool = length(surface) - 1.0;
  }
  #ifdef HAS_FINE
    vFine = uv2;
  #endif`;

const REVEAL_HEAD = /* glsl */`
  #include <common>
  uniform float uReveal, uLow, uHigh, uScan, uScanOn, uFlash;
  uniform vec3 uGlow;
  varying float vBeyondPool;
  varying vec3 vPlace;
  varying float vShade;
  ${NOISE}`;

const OWN = /* glsl */`
  #ifdef HAS_FINE
    varying vec2 vFine;
    uniform sampler2D uFine, uDetail;
  #endif
  #ifdef HAS_OCCLUSION
    uniform sampler2D uOcclusion;
  #endif
  #ifdef HAS_PORES
    uniform sampler2D uPores;
  #endif
  #ifdef HAS_BENT
    uniform sampler2D uBent;
  #endif
  #ifdef HAS_WHITE
    uniform sampler2D uWhite;
  #endif
  #ifdef HAS_HEAD
    uniform vec3 uHead;
    uniform mat3 normalMatrix;
  #endif`;

const REVEAL = /* glsl */`
  #include <clipping_planes_fragment>
  if (vBeyondPool > 0.0) discard;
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

// Layers of hair cover the same samples of a pixel. Without the boost, what is
// behind the head shows through.
const CUT = ['#include <alphatest_fragment>', `
  #ifdef USE_ALPHATEST
  {
    vec2 size = vec2(textureSize(alphaMap, 0)), dx = dFdx(vAlphaMapUv) * size, dy = dFdy(vAlphaMapUv) * size;
    float a = diffuseColor.a, level = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
    #ifdef STRANDS
      a = min(1.0, a * (1.0 + STRANDS * level));
    #else
      a *= 1.0 + 0.25 * level;
      #ifdef ALPHA_TO_COVERAGE
        a = clamp((a - alphaTest) / max(fwidth(a), 0.0001) + 0.5, 0.0, 1.0);
      #else
        a = step(alphaTest, a);
      #endif
    #endif
    if (a < 0.02) discard;
    diffuseColor.a = a;
  }
  #endif`];

const ALPHA = ['#include <alphamap_fragment>', `
  #ifdef USE_ALPHAMAP
    diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).r;
  #endif`];

const CHUNKS = [
  CUT,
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
  ALPHA,
  // Two channels in, three out. The map's Y already points the way V does.
  ['#include <normal_fragment_maps>', `
    #ifdef USE_NORMALMAP_TANGENTSPACE
      vec3 mapN = vec3(texture2D(normalMap, vNormalMapUv).xy * 2.0 - 1.0, 0.0);
      #ifdef HAS_FINE
        mapN.xy += (texture2D(uFine, vFine).xy * 2.0 - 1.0) * texture2D(uDetail, vNormalMapUv).r * HAS_FINE;
      #endif
      mapN.z = sqrt(max(0.0, 1.0 - dot(mapN.xy, mapN.xy)));
      mapN.xy *= normalScale;
      normal = normalize(tbn * mapN);
    #endif`],
];

const RIM = /* glsl */`
  if (uFlash > 0.0) {
    float away = 1.0 - saturate(dot(normalize(normal), normalize(vViewPosition)));
    outgoingLight += uGlow * uFlash * (pow(away, 2.0) * 2.4 + 0.05);
  }`;

function movingVertex(source) {
  return source.replace('#include <common>', MOVE_HEAD)
    .replace('#include <skinning_vertex>', AFTER_SKIN)
    .replace('#include <begin_vertex>', MOVE);
}

export function tailor(material, shared, { kind = 'plain', own = {} } = {}) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    for (const [name, value] of Object.entries(own)) shader.uniforms[name] = { value };
    shader.vertexShader = movingVertex(shader.vertexShader);
    let f = light(shader.fragmentShader, kind)
      .replace('#include <common>', `${REVEAL_HEAD}\n${OWN}`)
      .replace('#include <clipping_planes_fragment>', REVEAL)
      .replace('#include <emissivemap_fragment>', GLOW);
    for (const [from, to] of CHUNKS) f = f.replace(from, to);
    f = f.replace('#include <opaque_fragment>',
      `${RIM}
      // One impossible pixel would bloom into a bright square.
      outgoingLight = min(max(outgoingLight, vec3(0.0)), vec3(14.0));
      #include <opaque_fragment>`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => `game-${kind}`;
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
  depth.fade = { value: 1 };
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.uPartFade = depth.fade;
    shader.vertexShader = movingVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'uniform float uPartFade;\n' + REVEAL_HEAD)
      .replace('#include <clipping_planes_fragment>', REVEAL + `
        // Stable coverage in shadow-map space, softened by PCF.
        if (uPartFade < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy,
            vec2(0.06711056, 0.00583715)))) >= uPartFade) discard;
      `)
      .replace(...ALPHA)
      .replace(...CUT);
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
    if (renderer.shadowMap.enabled && m.castShadow) {
      const caster = m.clone(false);
      caster.material = m.customDepthMaterial;
      shadows.add(caster);
    }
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
    shader.vertexShader = movingVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <opaque_fragment>', `
        diffuseColor.a = 0.18 + 0.09 * sin(uTime * 3.4);
        #include <opaque_fragment>`);
  };
  return m;
}

export function surface(spec, maps, shared, { paired = false, fine = false, head = null } = {}) {
  const { kind } = spec;
  const m = new THREE.MeshPhysicalMaterial({
    side: paired ? THREE.FrontSide : THREE.DoubleSide,
    map: maps.color || maps.iris || null,
    normalMap: maps.normal || null,
    roughnessMap: maps.roughness || null,
    metalnessMap: maps.metallic || null,
    aoMap: maps.wide || maps.occlusion || null,
    alphaMap: maps.coverage || maps.opacity || null,
    emissiveMap: maps.emissive || null,
    roughness: maps.roughness ? 1 : 0.55,
    metalness: maps.metallic ? 1 : 0,
  });
  const own = {}, has = (name, much = '') => { m.defines[name] = much; };
  if (maps.emissive) { m.emissive.setScalar(1); m.emissiveIntensity = 1.6; }
  if (maps.coverage) {
    m.alphaTest = 0.42;
    m.alphaToCoverage = true;
    if (spec.coverageSurface && maps.coverage.graded) has('STRANDS', '0.0');
    else if (kind === 'hair' || kind === 'brow') has('STRANDS', kind === 'hair' ? '0.25' : '0.0');
  } else if (maps.opacity) {
    m.transparent = true;
    m.depthWrite = false;
  }
  if (!m.map) m.color.set(kind === 'plain' ? 0x8d9a9c : 0xb9c2c4);

  if (maps.wide && maps.occlusion && m.map) { own.uOcclusion = maps.occlusion; has('HAS_OCCLUSION'); }
  if (fine && maps.fine && maps.detail && m.normalMap) {
    Object.assign(own, { uFine: maps.fine, uDetail: maps.detail });
    has('HAS_FINE', kind === 'skin' ? '0.42' : '0.70');
  }

  if (kind === 'skin') {
    m.specularIntensity = 0.70;
    if (!maps.roughness) m.roughness = 0.5;
    if (maps.pores && m.map) { own.uPores = maps.pores; has('HAS_PORES'); }
  } else if (kind === 'hair') {
    m.roughness = maps.roughness ? 0.92 : 0.45;
    m.metalness = 0;
    m.metalnessMap = null;
    m.normalMap ||= flat();                        // brings the tangents with it
    m.envMapIntensity = 0.62;
    if (maps.bent && maps.wide) { own.uBent = maps.bent; has('HAS_BENT'); }
    else if (head) { own.uHead = head; has('HAS_HEAD', '0.55'); }
  } else if (kind === 'eye') {
    m.roughness = 0.16;
    m.roughnessMap = null;
    m.metalness = 0;
    m.metalnessMap = null;
    m.normalMap = null;
    m.aoMap = null;
    m.specularIntensity = 0.7;
    m.envMapIntensity = 0.8;
    m.alphaMap = null;
    m.alphaTest = 0;
    m.alphaToCoverage = false;
    if (maps.sclera && maps.iris) {
      m.normalMap = flat();
      own.uWhite = maps.sclera;
      has('HAS_WHITE');
    }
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
  return tailor(m, shared, { kind: ['skin', 'hair', 'eye'].includes(kind) ? kind : 'plain', own });
}

let even = null;
function flat() {
  even ||= new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  even.needsUpdate = even.version === 0;
  return even;
}
