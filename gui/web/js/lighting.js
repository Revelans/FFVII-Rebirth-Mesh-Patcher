import * as THREE from '../vendor/three/three.module.min.js';

export function studio(renderer) {
  const room = new THREE.Scene();
  const lamp = (w, h, colour, power, at) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(power), side: THREE.DoubleSide }));
    m.position.set(...at);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  const shell = new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec3 d; void main(){ float h = normalize(d).y;
      gl_FragColor = vec4(mix(vec3(.046,.062,.062), vec3(.19,.215,.225), smoothstep(-.6, .95, h)), 1.); }`,
  }));
  room.add(shell);
  lamp(7, 6, 0xfff0e0, 5.0, [-6, 7, 8]);
  lamp(6, 9, 0xdfeaf6, 1.8, [9, 3, 6]);
  lamp(2.4, 11, 0xc9fff0, 4.4, [-8, 3, -8]);
  lamp(2.4, 11, 0xffe6d6, 4.4, [8.5, 3, -7]);
  lamp(8, 3, 0xffffff, 2.2, [0, 11, 0]);
  lamp(13, 7, 0xe6ecee, 0.95, [2.5, 2.5, 11]);
  const maker = new THREE.PMREMGenerator(renderer);
  const map = maker.fromScene(room, 0.025).texture;
  maker.dispose();
  return map;
}

const LAMPS = [
  [0xfff0e2, 2.85, [-0.52, 0.60, 0.72]],
  [0xe2ecff, 0.50, [0.86, 0.12, 0.62]],
  [0xc4ffe9, 1.00, [-0.78, 0.42, -0.62]],
  [0xffe9d2, 1.15, [0.80, 0.50, -0.50]],
];
const RIVER = [
  [0xffead6, 3.25, [-0.76, 0.54, 0.62]],
  [0xb9dcff, 0.40, [0.86, 0.05, 0.62]],
  [0xadeada, 1.75, [-0.72, 0.30, -1.03]],
  [0xc3e4ff, 2.00, [0.70, 0.33, -1.12]],
];
const REACH = 1.35, NEAR = 0.5, FAR = 7.5;

export function lightStage(lights, river) {
  const setup = river ? RIVER : LAMPS;
  lights.forEach((l, i) => {
    const [colour, power, from] = setup[i];
    l.color.set(colour);
    l.intensity = power;
    l.position.set(...from).normalize().multiplyScalar(4).add(l.target.position);
  });
  const shadow = lights[0].shadow;
  shadow.bias = river ? -0.00014 : -0.0003;
  shadow.normalBias = river ? 0.002 : 0.004;
  shadow.radius = river ? 0.56 : 0.42;
}

export function shimmer(lights, flow, stir) {
  const wave = Math.sin(flow * 0.32) * 0.48;
  lights[2].intensity = RIVER[2][1] + wave + stir;
  lights[3].intensity = RIVER[3][1] - wave + stir;
}

export function lamps(scene, { shadows = 2048 } = {}) {
  const lights = LAMPS.map(() => {
    const l = new THREE.DirectionalLight();
    l.target.position.set(0, 0.95, 0);
    scene.add(l, l.target);
    return l;
  });
  const [key] = lights;
  if (shadows) {
    key.castShadow = true;
    key.shadow.mapSize.set(shadows, shadows);
    Object.assign(key.shadow.camera, { left: -REACH, right: REACH, top: REACH, bottom: -REACH, near: NEAR, far: FAR });
  }
  lightStage(lights, false);
  return lights;
}

const COMMON = /* glsl */`
  float keyLit = 1.0;
  float openness = 1.0;

  vec3 soak(vec3 n, vec3 w) {
    vec3 x = clamp(n + w, vec3(0.0), 2.0 * w);
    return mix(max(n, vec3(0.0)), x * x / (4.0 * w), step(abs(n), w));
  }

  // Coloured occlusion: Jimenez et al. 2016, "Practical Realtime Strategies".
  vec3 shade(float open, vec3 colour) {
    vec3 a = 2.0404 * colour - 0.3324, b = -4.7951 * colour + 0.6417, c = 2.7552 * colour + 0.6903;
    return max(vec3(open), ((open * a + b) * open + c) * open);
  }

  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vec2 around(int i, float n, float start) {
      float at = float(i) + start, a = at * 2.39996;
      return sqrt(at / n) * vec2(cos(a), sin(a));
    }
    float softShadow(sampler2D map, vec4 coord, float bias, float spread, float slope) {
      const float WIDE = ${(2 * REACH).toFixed(2)}, DEEP = ${(FAR - NEAR).toFixed(2)}, SEARCH = 0.026;
      vec3 at = coord.xyz / coord.w;
      if (at.z > 1.0 || any(lessThan(at.xy, vec2(0.0))) || any(greaterThan(at.xy, vec2(1.0)))) return 1.0;
      float start = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float steep = min(slope, 2.5), z = at.z + bias - SHADE_GAP / DEEP;
      float sum = 0.0, hits = 0.0;
      for (int i = 0; i < 12; i++) {
        vec2 o = around(i, 12.0, start);
        float d = unpackRGBAToDepth(textureLod(map, at.xy + o * SEARCH / WIDE, 0.0));
        float blocks = step(d, z - length(o) * SEARCH * steep / DEEP);
        sum += d * blocks; hits += blocks;
      }
      if (hits < 0.5) return 1.0;
      float r = clamp((z - sum / hits) * DEEP * spread, 0.0022, SEARCH);
      float lit = 0.0;
      for (int i = 0; i < 40; i++) {
        vec2 o = around(i, 40.0, start);
        float d = unpackRGBAToDepth(textureLod(map, at.xy + o * r / WIDE, 0.0));
        lit += step(z - length(o) * r * steep / DEEP, d);
      }
      return lit / 40.0;
    }
  #endif`;

const LIGHTS = THREE.ShaderChunk.lights_fragment_begin
  .replace('directionalLight = directionalLights[ i ];', '$&\n\t\tkeyLit = smoothstep(0.10, 0.80, openness);')
  .replace(/directLight\.color \*= [^;]*directionalShadowMap[^;]*;/, `
    {
      float facing = dot(normalize(vNormal), directLight.direction);
      keyLit = receiveShadow ? softShadow(directionalShadowMap[ i ], vDirectionalShadowCoord[ i ],
        directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius,
        sqrt(max(0.0, 1.0 - facing * facing)) / max(abs(facing), 0.05)) : 1.0;
    }`);

const OPEN = /* glsl */`
  #ifdef USE_AOMAP
    openness = mix(1.0, texture2D(aoMap, vAoMapUv).r, aoMapIntensity);
  #endif
  #ifdef HAS_OCCLUSION
    openness *= texture2D(uOcclusion, vMapUv).r;
  #endif`;

const SHADED = /* glsl */`
  {
    float mirrored = computeSpecularOcclusion(saturate(dot(geometryNormal, geometryViewDir)), openness, material.roughness);
    reflectedLight.indirectDiffuse *= shade(openness, material.diffuseColor);
    reflectedLight.indirectSpecular *= mirrored;
    #ifdef USE_SHEEN
      sheenSpecularIndirect *= openness;
    #endif
    #ifdef USE_CLEARCOAT
      clearcoatSpecularIndirect *= mirrored;
    #endif
  }`;

const PLAIN = /* glsl */`
  void RE_Direct_Plain(const in IncidentLight lamp, const in vec3 at, const in vec3 n, const in vec3 eye, const in vec3 coat,
                       const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
    IncidentLight light = lamp;
    float low = saturate(dot(n, lamp.direction) + 2.0 * openness * openness - 0.75);
    light.color *= keyLit * mix(1.0, low, 0.8);
    RE_Direct_Physical(light, at, n, eye, coat, material, reflectedLight);
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Plain`;

const SKIN = /* glsl */`
  vec3 deepN = vec3(0.0, 0.0, 1.0);
  float grease = 1.0, inside = 1.0;
  void RE_Direct_Skin(const in IncidentLight lamp, const in vec3 at, const in vec3 n, const in vec3 eye, const in vec3 coat,
                      const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
    float sharp = dot(n, lamp.direction), soft = dot(deepN, lamp.direction);
    vec3 lit = soak(mix(vec3(sharp), vec3(soft), vec3(0.85, 0.50, 0.30)), vec3(0.46, 0.22, 0.14));
    vec3 past = pow(vec3(keyLit), vec3(0.62, 0.88, 1.0)) * inside;
    float low = saturate(sharp + 2.0 * openness * openness - 0.5);
    reflectedLight.directDiffuse += lamp.color * past * lit * mix(1.0, low, 0.3) * BRDF_Lambert(material.diffuseColor);
    PhysicalMaterial dull = material, wet = material;
    dull.roughness = min(1.0, material.roughness * 1.22);
    wet.roughness = max(0.12, material.roughness * 0.62);
    reflectedLight.directSpecular += lamp.color * keyLit * inside * saturate(sharp) * grease
      * mix(BRDF_GGX(lamp.direction, eye, n, dull), BRDF_GGX(lamp.direction, eye, n, wet), 0.24);
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Skin`;

const SKIN_SETUP = /* glsl */`
  deepN = nonPerturbedNormal;
  #ifdef USE_NORMALMAP_TANGENTSPACE
  {
    vec3 broad = vec3(texture2D(normalMap, vNormalMapUv, 3.5).xy * 2.0 - 1.0, 0.0);
    broad.z = sqrt(max(0.0, 1.0 - dot(broad.xy, broad.xy)));
    deepN = normalize(tbn * broad);
  }
  #endif
  inside = smoothstep(0.12, 0.45, openness);
  openness *= inside;
  #ifdef HAS_PORES
    grease = texture2D(uPores, vMapUv).r;
    grease *= grease;
  #endif`;

const SKIN_AFTER = /* glsl */`
  {
    float away = 1.0 - saturate(dot(deepN, geometryViewDir));
    outgoingLight += (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse)
      * vec3(0.95, 0.62, 0.52) * pow(away, 3.0) * 0.42;
  }`;

const HAIR = /* glsl */`
  vec3 strand = vec3(0.0, 1.0, 0.0), bodyN = vec3(0.0, 0.0, 1.0);
  float flick = 0.0;
  void RE_Direct_Hair(const in IncidentLight lamp, const in vec3 at, const in vec3 n, const in vec3 eye, const in vec3 coat,
                      const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
    vec3 half_ = normalize(lamp.direction + eye);
    float body = dot(bodyN, lamp.direction), lit = saturate(0.28 + 0.72 * mix(body, dot(n, lamp.direction), 0.35));
    vec3 light = lamp.color * mix(0.08, 1.0, keyLit) * mix(0.25, 1.0, openness);
    reflectedLight.directDiffuse += light * lit * lit * BRDF_Lambert(material.diffuseColor) * 1.25;

    float a = dot(normalize(strand + bodyN * (flick - 0.06)), half_);
    float b = dot(normalize(strand + bodyN * (flick + 0.16)), half_);
    float first = pow(max(0.0, 1.0 - a * a), 110.0), second = pow(max(0.0, 1.0 - b * b), 16.0);
    float seen = smoothstep(-0.25, 0.55, body) * openness * keyLit;
    float behind = pow(saturate(-dot(eye, lamp.direction)), 3.0) * pow(1.0 - saturate(abs(dot(bodyN, eye))), 2.0);
    reflectedLight.directSpecular += lamp.color * (seen * (first * lit * lit * 0.06 + second * material.diffuseColor * 0.34)
      + material.diffuseColor * behind * openness * keyLit * 0.6);
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Hair`;

const HAIR_SETUP = /* glsl */`
  diffuseColor.rgb = pow(diffuseColor.rgb, vec3(1.32, 1.38, 1.46));
  openness = mix(0.3, 1.0, openness);
  bodyN = nonPerturbedNormal;
  #ifdef USE_TANGENT
    strand = normalize(vBitangent);
    #ifdef HAS_BENT
    {
      vec3 out_ = texture2D(uBent, vAoMapUv).rgb * 2.0 - 1.0;
      bodyN = normalize(mat3(normalize(vTangent), normalize(vBitangent), normalize(vNormal)) * out_ + nonPerturbedNormal * 0.15);
    }
    #endif
  #endif
  #ifdef HAS_HEAD
    bodyN = normalize(mix(bodyN, normalize(normalMatrix * (vPlace - uHead)), HAS_HEAD));
  #endif
  #ifdef USE_MAP
    flick = dot(texture2D(map, vMapUv).rgb, vec3(1.0)) / (0.02 + dot(texture2D(map, vMapUv, 5.0).rgb, vec3(1.0))) - 1.0;
    flick = clamp(flick * 0.16, -0.10, 0.10);
  #endif`;

const EYE = /* glsl */`
  const float IRIS = 0.225;
  float inIris = 0.0;
  vec2 eyeAt = vec2(0.0);
  vec3 eyeT = vec3(1.0, 0.0, 0.0), eyeB = vec3(0.0, 1.0, 0.0);
  void RE_Direct_Eye(const in IncidentLight lamp, const in vec3 at, const in vec3 n, const in vec3 eye, const in vec3 coat,
                     const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
    vec3 white = soak(vec3(dot(n, lamp.direction)), vec3(0.55, 0.45, 0.40));
    float far = 1.0 - 0.75 * dot(eyeAt / IRIS, vec2(dot(eyeT, lamp.direction), dot(eyeB, lamp.direction)));
    float iris = saturate(0.35 + 0.65 * dot(n, lamp.direction)) * max(far, 0.0);
    reflectedLight.directDiffuse += lamp.color * mix(0.4, 1.0, keyLit) * mix(white, vec3(iris), inIris)
      * BRDF_Lambert(material.diffuseColor);
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Eye

  float window(vec3 seen, vec3 to, vec2 size, float blur) {
    float ahead = dot(seen, to);
    if (ahead <= 0.05) return 0.0;
    vec3 x = normalize(cross(vec3(0.0, 1.0, 0.0), to)), y = cross(to, x);
    vec2 p = abs(vec2(dot(seen, x), dot(seen, y)) / ahead) - size;
    return 1.0 - smoothstep(-blur, blur, length(max(p, vec2(0.0))) + min(max(p.x, p.y), 0.0));
  }`;

const EYE_SETUP = /* glsl */`
  #if defined(HAS_WHITE) && defined(USE_MAP)
  {
    eyeAt = vMapUv - 0.5;
    float r = length(eyeAt) / IRIS;
    #ifdef USE_TANGENT
      eyeT = normalize(vTangent); eyeB = normalize(vBitangent);
    #endif
    vec3 eye = normalize(vViewPosition);
    vec2 bent = vec2(dot(eyeT, eye), dot(eyeB, eye)) * 0.22 * max(0.0, 1.0 - r * r);
    vec3 iris = texture2D(map, 0.5 + (eyeAt / IRIS - bent) * 0.5).rgb;
    vec3 white = texture2D(uWhite, vMapUv).rgb;
    inIris = smoothstep(1.05, 0.92, r);
    iris *= 1.05 * (1.0 - 0.90 * smoothstep(0.58, 1.0, r));
    white *= vec3(0.80, 0.81, 0.82) * (1.0 - 0.42 * smoothstep(1.34, 1.0, r));
    diffuseColor.rgb = mix(white, iris, inIris);
  }
  #endif
  openness = 1.0 - 0.88 * vShade;`;

const EYE_AFTER = /* glsl */`
  {
    outgoingLight += material.diffuseColor * inIris * openness * 0.05;
    outgoingLight *= mix(1.0, openness, 0.5);
    float glint = window(reflect(-geometryViewDir, geometryNormal), normalize(vec3(-0.38, 0.28, 0.88)), vec2(0.12, 0.15), 0.05);
    glint *= smoothstep(1.2, 1.0, length(eyeAt) / IRIS) * smoothstep(1.0, 0.75, vShade);
    outgoingLight += vec3(1.0, 0.97, 0.93) * 1.8 * glint;
  }`;

const SHADING = {
  plain: { pars: PLAIN, gap: '0.002' },
  skin: { pars: SKIN, before: SKIN_SETUP, after: SKIN_AFTER, gap: '0.002', normal: 'deepN' },
  hair: { pars: HAIR, before: HAIR_SETUP, gap: '0.010', normal: 'bodyN' },
  eye: { pars: EYE, before: EYE_SETUP, after: EYE_AFTER, gap: '0.004' },
};

export function light(shader, kind) {
  const { pars, before = '', after = '', gap, normal = 'geometryNormal' } = SHADING[kind];
  return shader
    .replace('#include <clipping_planes_pars_fragment>', `#include <clipping_planes_pars_fragment>
      #define SHADE_GAP ${gap}
      ${COMMON}
      ${pars}`)
    .replace('#include <lights_physical_fragment>', `${OPEN}\n${before}\n#include <lights_physical_fragment>`)
    .replace('#include <lights_fragment_begin>', LIGHTS)
    .replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps
      .replace('getIBLIrradiance( geometryNormal )', `getIBLIrradiance( ${normal} )`))
    .replace('#include <aomap_fragment>', SHADED)
    .replace('#include <opaque_fragment>', `${after}\n#include <opaque_fragment>`);
}
