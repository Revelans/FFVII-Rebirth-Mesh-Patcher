// The Lifestream behind the costume: hundreds of fine threads of light, woven
// into three slow rivers, with sparks adrift on them.
//
// Every thread is a curve of its own that only ever sways, so nothing in the
// picture can jump. What flows is light: it glides along the threads, and the
// sparks ride on them. All of it follows one clock (uFlow) that the stage winds
// on a little faster or slower, and never back.

import * as THREE from '../vendor/three/three.module.min.js';
import { LIGHT } from './materials.js';

const rgb = (c) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;

// Where a thread runs. Lengths are in window heights and start at the costume,
// so the picture behind it is the same in a window of any shape.
const PATH = /* glsl */`
  uniform float uFlow, uStir, uAspect, uPixel;
  uniform vec2 uFocus;

  // Level, swing, place in the swing and width of each river.
  vec4 bed(float k) {
    return k < 0.5 ? vec4(0.03, 0.120, 0.40, 0.150)
         : k < 1.5 ? vec4(0.31, 0.070, 2.30, 0.095)
                   : vec4(-0.20, 0.060, 4.40, 0.085);
  }

  vec2 path(float s, vec4 seed, vec4 trait) {
    vec4 b = bed(trait.x);
    float y = b.x + b.y * sin(s * 2.0 + uFlow * 0.052 + b.z)
                  + b.y * 0.45 * sin(s * 3.6 - uFlow * 0.043 + b.z * 1.9);
    // It narrows until the threads run together, and opens again.
    float wide = b.w * (0.20 + 0.80 * pow(0.5 + 0.5 * sin(s * 2.3 - uFlow * 0.049 + b.z * 2.7), 1.5));
    float weave = 0.80 * sin(s * (1.5 + seed.y * 2.2) + seed.x * 6.2832 + uFlow * (0.050 + 0.050 * seed.z))
                + 0.32 * sin(s * (3.4 + seed.z * 2.8) + seed.w * 6.2832 - uFlow * (0.045 + 0.050 * seed.y));
    vec2 p = vec2(s + 0.12 * sin(s * 2.1 + uFlow * 0.037 + b.z + seed.w * 0.6), y + wide * weave);
    // Some leave it in a long arc, and come back. Any further to the side, and the
    // arc would have a point.
    p += trait.w * vec2(0.165 * sin(s * 2.7 + seed.y * 6.2832 + uFlow * 0.041),
                        0.225 * sin(s * 2.4 + seed.z * 6.2832 - uFlow * 0.036));
    return p;
  }

  // From one end of the window to the other, and a little further.
  float reach(float along) {
    return mix(-uFocus.x * uAspect - 0.25, (1.0 - uFocus.x) * uAspect + 0.25, along);
  }

  // The light that travels along them, in long slow waves.
  float swell(float s, vec4 seed, float k) {
    float a = 0.5 + 0.5 * sin(s * 1.55 - uFlow * 0.21 + seed.x * 1.6 + k * 2.1);
    float b = 0.5 + 0.5 * sin(s * 0.80 - uFlow * 0.13 + seed.w * 2.4 + k);
    return 0.22 + 0.78 * a * a * (0.45 + 0.55 * b);
  }

  vec4 place(vec2 p) {
    return vec4((p / vec2(uAspect, 1.0) + uFocus) * 2.0 - 1.0, 0.99998, 1.0);
  }`;

// Behind a panel there are no threads, only their glow, as if it were frosted
// glass. Blurring the finished picture there looked the same and halved the
// frame rate.
const GLASS = /* glsl */`
  uniform vec4 uPanes[2];
  uniform vec2 uPaneOn;
  float inside(vec4 b, vec2 uv) { vec2 a = step(b.xy, uv) * step(uv, b.zw); return a.x * a.y; }
  float clear(vec2 uv) { return 1.0 - max(inside(uPanes[0], uv) * uPaneOn.x, inside(uPanes[1], uv) * uPaneOn.y); }`;

// How a thread fades towards its sides, to nothing at the edge of its strip.
const FADE = /* glsl */`
  #define EDGE 2.1
  float fade(float d) { return max(exp(-d * d) - 0.0122, 0.0); }`;

const THREAD = /* glsl */`
  ${FADE}
  attribute vec2 at;               // along, side
  attribute vec4 seed;
  attribute vec4 trait;            // river, width, light, how far it strays
  uniform float uBlur;
  varying float vSide, vLight;
  varying vec3 vTint;
  varying vec2 vUv;
  ${PATH}
  void main() {
    float s = reach(at.x);
    vec2 p = path(s, seed, trait), ahead = path(s + 0.012, seed, trait) - p;
    vec2 across = normalize(vec2(-ahead.y, ahead.x));
    // Never thinner than the picture can show; the light it has stays the same.
    float fine = max(trait.y, uPixel * 0.75);
    float wide = sqrt(fine * fine + uBlur * uBlur);
    p += across * at.y * wide * EDGE;
    vSide = at.y * EDGE;
    vLight = trait.z * trait.y / wide * swell(s, seed, trait.x);
    // Mint in the heart of the stream, blue in the one above it.
    float hue = fract(seed.z * 7.3 + trait.x * 0.31);
    vec3 tint = mix(${rgb(LIGHT.stream)}, ${rgb(LIGHT.leaf)}, smoothstep(0.45, 0.95, hue));
    vTint = mix(tint, ${rgb(LIGHT.deep)}, smoothstep(trait.x == 1.0 ? 0.62 : 0.26, 0.0, seed.w));
    gl_Position = place(p);
    vUv = gl_Position.xy * 0.5 + 0.5;
  }`;

const additive = {
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  toneMapped: false,
};

// A small generator with a fixed start: the same Lifestream every time.
function dice(n) {
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// River, width, light and stray of each thread. One in five leaves its river in a
// long arc. Behind them come a few wide veils, too soft to be drawn finely.
function weave(roll) {
  const seeds = [], traits = [], rivers = [[102, 0.66], [54, 0.5], [50, 0.52]];
  const add = (...trait) => { seeds.push(roll(), roll(), roll(), roll()); traits.push(...trait); };
  rivers.forEach(([count, light], river) => {
    for (let i = 0; i < count; i++) {
      const stray = i % 5 === 3;
      add(river, 0.0009 + roll() ** 3 * 0.0015, light * (0.10 + roll() ** 3 * 0.95) * (stray ? 0.7 : 1),
        stray ? 0.35 + roll() * 0.65 : roll() * 0.06);
    }
  });
  const fine = seeds.length / 4;
  rivers.forEach(([, light], river) => {
    for (let i = 0; i < 5; i++) add(river, 0.014 + roll() * 0.022, light * (0.034 + roll() * 0.034), roll() * 0.06);
  });
  return { seeds, traits, fine, count: seeds.length / 4 };
}

function strips({ seeds, traits, count }, steps = 120) {
  const g = new THREE.InstancedBufferGeometry(), at = [], index = [];
  for (let i = 0; i <= steps; i++) {
    at.push(i / steps, -1, i / steps, 1);
    if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  g.setIndex(index);
  g.setAttribute('at', new THREE.Float32BufferAttribute(at, 2));
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(at.length / 2 * 3), 3));
  g.setAttribute('seed', new THREE.InstancedBufferAttribute(new Float32Array(seeds), 4));
  g.setAttribute('trait', new THREE.InstancedBufferAttribute(new Float32Array(traits), 4));
  g.instanceCount = count;
  return g;
}

export class Lifestream {
  constructor() {
    this.target = new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, depthBuffer: false });
    const u = this.uniforms = {
      uFlow: { value: 40 }, uStir: { value: 0 }, uAspect: { value: 1 }, uPixel: { value: 0.001 },
      uFocus: { value: new THREE.Vector2(0.5, 0.5) },
      uPanes: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uPaneOn: { value: new THREE.Vector2() },
    };
    this.panes = [0, 0];                    // how much of a panel is in place
    const roll = dice(7), threads = weave(roll), cloth = strips(threads);
    const lines = new THREE.InstancedBufferGeometry();
    lines.index = cloth.index;
    lines.attributes = cloth.attributes;
    lines.instanceCount = threads.fine;

    // The night, and the glow of the threads in it: the same threads, only as
    // wide as a blur would make them. Soft enough to be drawn small.
    this.camera = new THREE.Camera();
    this.back = new THREE.Scene();
    const night = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: u, depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */`
        varying vec2 vUv;
        uniform float uFlow, uAspect, uStir;
        uniform vec2 uFocus;
        float hash(vec2 p){
          uvec2 q = uvec2(ivec2(floor(p + 0.5))) * uvec2(1597334673u, 3812015801u);
          return float((q.x ^ q.y) * 1597334673u) / 4294967295.0;
        }
        // The fraction is taken from the same rounding as the cell. With fract()
        // the two can disagree next to a whole number, which drew a line.
        float noise(vec2 p){
          vec2 i = floor(p), f = p - i; f = f*f*(3.-2.*f);
          return mix(mix(hash(i), hash(i+vec2(1,0)), f.x),
                     mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
        }
        void main() {
          vec2 p = (vUv - uFocus) * vec2(uAspect, 1.0);
          float r = length(p * vec2(0.86, 0.88));
          vec3 c = mix(${rgb(LIGHT.dusk)}, ${rgb(LIGHT.night)}, smoothstep(0.0, 0.95, r));
          // The planet's blue, from beyond the top right corner.
          c += ${rgb(LIGHT.sky)} * smoothstep(0.25, 1.25, p.x * 0.62 + p.y * 0.95);
          float haze = noise(p * 1.5 + vec2(uFlow * 0.012, -uFlow * 0.016)) * 0.6
                     + noise(p * 3.4 - vec2(uFlow * 0.018, 0.0)) * 0.4;
          c += ${rgb(LIGHT.haze)} * haze * haze * smoothstep(1.15, 0.1, r) * (1.0 + uStir * 0.35);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    const glow = this.glow = new THREE.Mesh(cloth, new THREE.ShaderMaterial({
      ...additive, depthTest: false, uniforms: { ...u, uBlur: { value: 0.020 } },
      vertexShader: THREAD,
      fragmentShader: `varying float vSide, vLight; varying vec3 vTint; uniform float uStir; ${FADE}
        void main(){ gl_FragColor = vec4(vTint * vLight * fade(vSide) * (0.48 + uStir * 0.22), 0.); }`,
    }));
    night.frustumCulled = glow.frustumCulled = false;
    glow.renderOrder = 1;
    this.back.add(night, glow);

    // The threads themselves, drawn as finely as the costume, and the sparks.
    this.front = new THREE.Group();
    const fine = new THREE.Mesh(lines, new THREE.ShaderMaterial({
      ...additive, uniforms: { ...u, uBlur: { value: 0 } },
      vertexShader: THREAD,
      fragmentShader: `varying float vSide, vLight; varying vec3 vTint; varying vec2 vUv; uniform float uStir; ${FADE} ${GLASS}
        void main(){
          gl_FragColor = vec4(vTint * vLight * fade(vSide) * (1.0 + uStir * 0.45) * clear(vUv), 0.);
        }`,
    }));
    this.front.add(fine, this.sparks(threads, roll));
    this.front.children.forEach((o, i) => { o.frustumCulled = false; o.renderOrder = -2 + i; });
  }

  setCurrents(visible) {
    // The glow also feeds the water reflection. Keep the sky in both views.
    this.glow.visible = this.front.visible = visible;
  }

  // Most ride on a thread. A few large ones are far out of focus, and drift by
  // themselves.
  sparks({ seeds, traits, fine }, roll, many = 380, far = 22) {
    const seed = [], trait = [], own = [];
    for (let i = 0; i < many + far; i++) {
      const on = Math.floor(roll() * fine) * 4, blurred = i >= many;
      seed.push(...seeds.slice(on, on + 4));
      trait.push(traits[on], 0, 0, blurred ? 0.8 + roll() * 0.6 : traits[on + 3]);
      own.push(roll(), roll(), blurred ? 0.012 + roll() * 0.026 : 0.0011 + roll() ** 4 * 0.0030, blurred ? 1 : 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((many + far) * 3), 3));
    g.setAttribute('seed', new THREE.Float32BufferAttribute(seed, 4));
    g.setAttribute('trait', new THREE.Float32BufferAttribute(trait, 4));
    g.setAttribute('own', new THREE.Float32BufferAttribute(own, 4));
    return new THREE.Points(g, new THREE.ShaderMaterial({
      ...additive, uniforms: this.uniforms,
      vertexShader: /* glsl */`
        attribute vec4 seed, trait, own;         // own: start, pace, size, blurred
        varying float vLight, vFar;
        varying vec2 vUv;
        ${PATH}
        void main() {
          float along = fract(own.x + uFlow * (0.0065 + 0.0095 * own.y) * (1.0 - 0.6 * own.w));
          float s = reach(along);
          vec2 p = path(s, seed, trait);
          p.y += (own.y - 0.5) * 0.030 + 0.007 * sin(uFlow * 0.23 + own.x * 40.0);
          float blink = 0.5 + 0.5 * sin(uFlow * (0.55 + own.y * 0.6) + own.x * 90.0);
          vLight = smoothstep(0.0, 0.06, along) * smoothstep(1.0, 0.94, along);
          vLight *= own.w > 0.5 ? 0.030 + 0.030 * blink : (0.25 + 0.75 * blink * blink) * (0.45 + 0.55 * swell(s, seed, trait.x));
          vFar = own.w;
          gl_Position = place(p);
          gl_PointSize = max(own.z * (own.w > 0.5 ? 2.2 : 7.0) / uPixel, 3.0);
          vUv = gl_Position.xy * 0.5 + 0.5;
        }`,
      fragmentShader: /* glsl */`
        varying float vLight, vFar;
        varying vec2 vUv;
        uniform float uStir;
        ${GLASS}
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float point = exp(-d * d * 30.0) * 2.6 + exp(-d * d * 6.0) * 0.16;
          float disc = smoothstep(1.0, 0.55, d) * 0.9;
          vec3 tint = mix(${rgb(LIGHT.stream)}, ${rgb(LIGHT.spark)}, vFar > 0.5 ? 0.15 : exp(-d * d * 14.0));
          gl_FragColor = vec4(tint * vLight * (vFar > 0.5 ? disc : point * smoothstep(1.0, 0.7, d))
                              * (1.0 + uStir * 0.6) * clear(vUv), 0.);
        }`,
    }));
  }

  // `ratio`: how many dots the picture has for each of the window's.
  resize(w, h, ratio) {
    const small = 0.28;
    this.target.setSize(Math.max(8, Math.round(w * small)), Math.max(8, Math.round(h * small)));
    this.uniforms.uAspect.value = w / h;
    this.uniforms.uPixel.value = 1 / (h * ratio);
  }

  // The rectangle a panel covers, in pixels from the top left, or null.
  pane(i, box, w, h) {
    this.panes[i] = box ? 1 : 0;
    if (box) this.uniforms.uPanes.value[i].set(box.left / w, 1 - box.bottom / h, box.right / w, 1 - box.top / h);
  }

  render(renderer, dt, flow, stir) {
    this.uniforms.uFlow.value = flow;
    this.uniforms.uStir.value = stir;
    const on = this.uniforms.uPaneOn.value, near = 1 - Math.exp(-dt * 9);
    on.x += (this.panes[0] - on.x) * near;
    on.y += (this.panes[1] - on.y) * near;
    renderer.setRenderTarget(this.target);
    renderer.render(this.back, this.camera);
    renderer.setRenderTarget(null);
  }
}

// Motes of light around the costume, rising slowly and turning a little as they
// go. When a new one arrives some more come up from the ring it stands on.
export function motes(stream, count = 170, guests = 130) {
  const seed = [], guest = [], n = count + guests, roll = dice(11);
  for (let i = 0; i < n; i++) {
    seed.push(roll(), roll(), roll(), roll());
    guest.push(i < count ? 0 : 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('seed', new THREE.Float32BufferAttribute(seed, 4));
  g.setAttribute('guest', new THREE.Float32BufferAttribute(guest, 1));
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    ...additive,
    uniforms: {
      ...stream.uniforms, uSize: { value: 1 },
      uSince: { value: 99 }, uWelcome: { value: 0 }, uRing: { value: 0.6 },
    },
    vertexShader: /* glsl */`
      attribute vec4 seed;
      attribute float guest;
      varying float vLight;
      ${GLASS}
      uniform float uFlow, uSize, uSince, uWelcome, uRing;
      void main() {
        float turn, away, high, size;
        if (guest < 0.5) {
          float t = fract(seed.z + uFlow * (0.011 + 0.013 * seed.w));
          away = 0.28 + pow(seed.y, 0.6) * 1.5;
          turn = seed.x * 6.2832 + uFlow * (0.016 + 0.022 * seed.w);
          high = t * 2.5;
          vLight = smoothstep(0.0, 0.16, t) * smoothstep(1.0, 0.5, t)
                   * (0.40 + 0.60 * pow(0.5 + 0.5 * sin(uFlow * (0.5 + 0.5 * seed.w) + seed.x * 90.0), 2.0));
          size = 0.35 + seed.w * seed.w;
        } else {
          float t = clamp((uSince - seed.z * 1.5) / (3.4 + 2.4 * seed.w), 0.0, 1.0);
          float gone = 1.0 - (1.0 - t) * (1.0 - t);
          away = uRing * (0.96 + 0.16 * seed.y) * (1.0 + 0.30 * gone * seed.w);
          turn = seed.x * 6.2832 + gone * (0.9 + 0.8 * seed.w);
          high = gone * (0.40 + 1.60 * seed.y);
          vLight = smoothstep(0.0, 0.12, t) * pow(1.0 - t, 1.2) * uWelcome;
          size = 0.34 + 0.60 * seed.w * seed.w;
        }
        vec3 at = vec3(cos(turn) * away, high, sin(turn) * away);
        // Nearly out in front of the costume, where they would look like specks.
        vLight *= 1.0 - 0.8 * smoothstep(0.0, 0.3, at.z) * smoothstep(0.75, 0.35, abs(at.x));
        vec4 mv = modelViewMatrix * vec4(at, 1.0);
        gl_PointSize = max(uSize * size * 78.0 / -mv.z, 3.0);
        gl_Position = projectionMatrix * mv;
        vLight *= clear(gl_Position.xy / gl_Position.w * 0.5 + 0.5);
      }`,
    fragmentShader: /* glsl */`
      varying float vLight;
      uniform float uStir;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float point = exp(-d * d * 30.0) * 2.2 + exp(-d * d * 5.5) * 0.15;
        vec3 tint = mix(${rgb(LIGHT.stream)}, ${rgb(LIGHT.spark)}, exp(-d * d * 16.0));
        gl_FragColor = vec4(tint * point * vLight * smoothstep(1.0, 0.7, d) * (1.0 + uStir * 0.5), 0.);
      }`,
  }));
  points.frustumCulled = false;
  return points;
}

export function currents(stream, { uSize, uReveal, uPulse }) {
  const roll = dice(23), seeds = [], traits = [], count = 40;
  for (let i = 0; i < count; i++) {
    const halo = i % 5 === 0;
    seeds.push(roll(), roll(), roll(), roll());
    traits.push(i % 2 ? 1 : -1, halo ? 0.036 : 0.0016 + roll() * 0.003,
      halo ? 0.038 : 0.10 + roll() ** 2 * 0.43, roll() * 6.2832);
  }
  const g = strips({ seeds, traits, count }, 96);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    ...additive, forceSinglePass: true,
    uniforms: { ...stream.uniforms, uSize, uReveal, uPulse },
    vertexShader: /* glsl */`
      attribute vec2 at;
      attribute vec4 seed, trait;
      uniform float uFlow, uSize, uPixel, uReveal, uPulse, uStir;
      varying float vSide;
      varying vec3 vColor;
      varying vec2 vUv;
      ${FADE}
      vec3 curl(float t) {
        float p = trait.x * 2.1 + uFlow * 0.18;
        float wave = sin(8.0 * t - p + trait.w);
        float a = 1.20 - 3.8 * t + 0.40 * sin(t * 7.0 + p) + 0.17 * wave * t;
        float r = uSize + t * (0.87 + 0.30 * sin(6.0 * t + p) + 0.18 * wave);
        float y = t * t * (1.95 + 0.60 * sin(p) + 0.42 * seed.y) + 0.12 * t * (1.0 + wave);
        return vec3(trait.x * cos(a) * r, 0.008 + y, sin(a) * r);
      }
      void main() {
        float t = at.x;
        vec3 pos = curl(t);
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        vec3 dir = mat3(modelViewMatrix) * (curl(t + 0.003) - pos);
        vec2 tangent = dir.xy * (-mv.z) + mv.xy * dir.z;
        float tip = fract(seed.w + uFlow * (0.065 + 0.035 * seed.z)) - t;
        float spark = exp(-tip * tip * 8500.0) * step(trait.y, 0.01) * seed.x;
        float width = max(trait.y, -mv.z * uPixel * 0.32) + 0.004 * spark;
        vSide = at.y * EDGE;
        mv.xy += normalize(vec2(-tangent.y, tangent.x)) * width * vSide;
        gl_Position = projectionMatrix * mv;
        vUv = gl_Position.xy / gl_Position.w * 0.5 + 0.5;
        float light = 0.5 + 0.5 * cos(13.0 * t - uFlow * (0.90 + seed.z * 0.14) + trait.x * 2.4);
        float flash = 4.0 * uPulse * (1.0 - uPulse) * exp(-55.0 * (t - uPulse) * (t - uPulse));
        float gain = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.47, 1.0, t));
        gain *= smoothstep(0.24, 0.55, abs(pos.x)) * smoothstep(0.5, 2.9, -mv.z);
        gain *= 0.72 + 0.28 * uReveal + 0.5 * uStir;
        vec3 tint = mix(${rgb(LIGHT.deep)}, ${rgb(LIGHT.leaf)}, seed.x);
        tint = mix(tint, ${rgb(LIGHT.spark)}, 0.6 * pow(light, 14.0) * seed.w);
        vColor = gain * (tint * trait.z * trait.y / width * (0.21 + light * light + flash)
                       + ${rgb(LIGHT.spark)} * spark * (0.34 + 0.75 * seed.w));
      }`,
    fragmentShader: /* glsl */`
      varying float vSide;
      varying vec3 vColor;
      varying vec2 vUv;
      ${FADE} ${GLASS}
      void main() { gl_FragColor = vec4(vColor * fade(vSide) * clear(vUv), 0.0); }`,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}
