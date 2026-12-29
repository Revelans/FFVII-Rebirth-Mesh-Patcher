// Everything on the stage that is not the costume: the flowing light behind
// it, the ring it stands on, the motes that rise around it, and the lamps.

import * as THREE from '../vendor/three/three.module.min.js';
import { MAKO } from './materials.js';

const FULL = new THREE.PlaneGeometry(2, 2);

// Threads of light drifting in the dark. Drawn small and stretched -- it is
// soft anyway, and that keeps it nearly free on a laptop.
export class Stream {
  constructor() {
    this.target = new THREE.WebGLRenderTarget(8, 8, {
      type: THREE.HalfFloatType, depthBuffer: false,
    });
    this.uniforms = {
      uTime: { value: 0 }, uAspect: { value: 1 }, uFocus: { value: new THREE.Vector2(0.5, 0.5) },
      uStir: { value: 0 }, uGlow: { value: MAKO.clone() },
      uPanes: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uPaneOn: { value: new THREE.Vector2() },
    };
    this.scene = new THREE.Scene();
    this.camera = new THREE.Camera();
    this.scene.add(new THREE.Mesh(FULL, new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */`
        varying vec2 vUv;
        uniform float uTime, uAspect, uStir;
        uniform vec2 uFocus;
        uniform vec3 uGlow;
        uniform vec4 uPanes[2];
        uniform vec2 uPaneOn;
        // Behind a panel the threads melt into a glow, as if seen through
        // frosted glass. Blurring the finished picture there looked the same
        // and halved the frame rate.
        float inside(vec4 b){ vec2 a = step(b.xy, vUv) * step(vUv, b.zw); return a.x * a.y; }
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
        // One river of light: a slow curve, and along it threads that split and
        // rejoin -- the ridges of a noise stretched the way it flows.
        float river(vec2 p, float seed, float at, float wide, float t, float glass) {
          float y = p.y - at
            - 0.19 * sin(p.x * 0.95 + t * 0.21 + seed)
            - 0.08 * sin(p.x * 2.10 - t * 0.17 + seed * 2.3);
          y /= wide;
          vec2 q = vec2(p.x * 0.85 - t * 0.16, y * 2.6 + 0.8 * noise(vec2(p.x * 1.1 - t * 0.12, seed)));
          float n = noise(q * vec2(1.3, 1.7) + seed * 7.0) * 0.62
                  + noise(q * vec2(2.9, 4.3) + seed * 3.0) * 0.38;
          float thread = pow(1.0 - abs(2.0 * n - 1.0), 11.0);
          float m = noise(q * vec2(1.5, 5.0) + seed * 5.0);
          thread += 0.30 * pow(1.0 - abs(2.0 * m - 1.0), 9.0);
          float body = exp(-y * y * 1.7);
          float pulse = 0.55 + 0.45 * sin(p.x * 1.6 - t * 0.55 + seed * 4.0);
          return body * (mix(thread * pulse, 0.17, glass) + 0.07);
        }
        void main() {
          vec2 p = (vUv - uFocus) * vec2(uAspect, 1.0);
          float r = length(p * vec2(0.92, 0.80));
          vec3 c = mix(vec3(0.0250, 0.0560, 0.0590), vec3(0.0014, 0.0030, 0.0040),
                       smoothstep(0.0, 0.86, r));
          float haze = noise(p * 1.6 + vec2(uTime * 0.018, -uTime * 0.03));
          haze = haze * 0.6 + 0.4 * noise(p * 3.7 - vec2(uTime * 0.03, 0.0));
          c += vec3(0.005, 0.024, 0.022) * haze * smoothstep(1.0, 0.1, r);
          float t = uTime * (1.0 + uStir * 0.6);
          float glass = max(inside(uPanes[0]) * uPaneOn.x, inside(uPanes[1]) * uPaneOn.y);
          vec3 flow = uGlow * vec3(0.62, 0.60, 0.72) * river(p, 1.0, 0.10, 0.20, t, glass)
                    + uGlow * vec3(0.35, 0.50, 0.85) * river(p * 1.25, 4.0, -0.16, 0.15, t * 0.8, glass)
                    + vec3(0.10, 0.34, 0.46) * river(p * 0.8, 7.0, 0.24, 0.12, t * 0.6, glass);
          float edge = smoothstep(1.5, 0.35, abs(p.x));
          c += flow * edge * (0.20 + uStir * 0.55);
          gl_FragColor = vec4(c, 1.0);
        }`,
    })));
  }

  resize(w, h) {
    this.target.setSize(Math.max(8, Math.round(w * 0.7)), Math.max(8, Math.round(h * 0.7)));
    this.uniforms.uAspect.value = w / h;
  }

  // The rectangle a panel covers, in pixels from the top left, or null.
  pane(i, box, w, h) {
    const on = i ? 'y' : 'x';
    this.uniforms.uPaneOn.value[on] = box ? 1 : 0;
    if (box) this.uniforms.uPanes.value[i].set(box.left / w, 1 - box.bottom / h, box.right / w, 1 - box.top / h);
  }

  render(renderer, time, stir) {
    this.uniforms.uTime.value = time;
    this.uniforms.uStir.value = stir;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
  }
}

// The floor: dark glass that lets the reflection through near the model and
// closes over it further out, with a ring of light around the feet.
export function floor(shared) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      ...shared, uPulse: { value: 0 }, uSize: { value: 0.62 }, uShade: { value: 1 },
    },
    vertexShader: `varying vec2 vAt;
      void main(){ vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: /* glsl */`
      varying vec2 vAt;
      uniform float uTime, uPulse, uSize, uReveal;
      uniform vec3 uGlow;
      float ring(float d, float at, float w){ float x = (d - at) / w; return exp(-x * x); }
      void main() {
        float d = length(vAt), a = atan(vAt.y, vAt.x);
        float in01 = smoothstep(0.0, 1.0, uReveal);
        vec3 glow = uGlow * (ring(d, uSize, 0.0035) * 1.5 + ring(d, uSize, 0.05) * 0.10);
        float dash = smoothstep(0.35, 0.5, abs(fract(a * 7.6394 + uTime * 0.02) - 0.5) * 2.0);
        glow += uGlow * ring(d, uSize * 1.13, 0.0022) * 0.55 * dash;
        float sweep = pow(0.5 + 0.5 * cos(a - uTime * 0.55), 14.0);
        glow += uGlow * ring(d, uSize, 0.007) * sweep * 2.6;
        glow += uGlow * exp(-d * d * 5.0) * 0.050;
        glow += uGlow * ring(d, uSize * (1.0 + uPulse * 2.2), 0.03 + uPulse * 0.12)
                * (1.0 - uPulse) * step(0.001, uPulse) * 3.0;
        glow *= 1.0 - 0.75 * exp(-d * d * 38.0);          // where the feet stand
        float glass = mix(0.80, 1.0, smoothstep(0.1, 1.5, d));
        float out01 = smoothstep(2.6, 0.9, d);
        gl_FragColor = vec4(vec3(0.0030, 0.0075, 0.0085) * glass + glow * (0.35 + 0.65 * in01),
                            glass * out01);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  return mesh;
}

export function motes(count = 150) {
  const at = new Float32Array(count * 3), seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const r = 0.25 + Math.random() ** 0.6 * 1.5, a = Math.random() * Math.PI * 2;
    at.set([Math.cos(a) * r, Math.random(), Math.sin(a) * r], i * 3);
    seed[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(at, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 }, uSize: { value: 1 }, uStir: { value: 0 }, uGlow: { value: MAKO.clone() },
    },
    vertexShader: /* glsl */`
      attribute float seed; varying float vOn;
      uniform float uTime, uSize, uStir;
      void main() {
        float t = fract(position.y + uTime * (0.016 + 0.03 * seed) * (1.0 + uStir * 3.0));
        vec3 p = vec3(position.x, t * 2.5, position.z);
        p.x += 0.10 * sin(uTime * 0.31 + seed * 40.0);
        p.z += 0.10 * cos(uTime * 0.27 + seed * 25.0);
        vOn = smoothstep(0.0, 0.12, t) * smoothstep(1.0, 0.55, t)
              * (0.35 + 0.65 * sin(uTime * (0.8 + seed) + seed * 90.0) * 0.5 + 0.3);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = uSize * (0.35 + seed * seed) * 15.0 / -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vOn; uniform vec3 uGlow; uniform float uStir;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = exp(-d * d * 5.0) * 0.6 + exp(-d * d * 40.0);
        gl_FragColor = vec4(uGlow * (0.45 + uStir), a * vOn * smoothstep(1.0, 0.8, d));
      }`,
  });
  return new THREE.Points(g, material);
}

// A photographer's studio, seen only in reflections: one big soft key light,
// a cool fill, and two tall strips behind that draw the outline.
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
      gl_FragColor = vec4(mix(vec3(.030,.046,.050), vec3(.17,.20,.215), smoothstep(-.35, .95, h)), 1.); }`,
  }));
  room.add(shell);
  lamp(7, 6, 0xfff0e0, 5.2, [-6, 7, 8]);
  lamp(5, 8, 0xcfe6ff, 1.7, [9, 3, 5]);
  lamp(2.4, 11, 0xc9fff0, 6.0, [-8, 3, -8]);
  lamp(2.4, 11, 0xffe6d6, 5.4, [8.5, 3, -7]);
  lamp(8, 3, 0xffffff, 2.4, [0, 11, 0]);
  // A wide, dim card behind the camera: without it anything flat and shiny
  // that faces the viewer -- a sword, for one -- reflects only the dark.
  lamp(13, 7, 0xdcebf2, 0.85, [2.5, 2.5, 11]);
  const maker = new THREE.PMREMGenerator(renderer);
  const map = maker.fromScene(room, 0.025).texture;
  maker.dispose();
  return map;
}

export function lamps(scene, { shadows = 2048 } = {}) {
  const key = new THREE.DirectionalLight(0xfff1e4, 2.7);
  key.position.set(-1.35, 3.6, 2.1);
  key.target.position.set(0, 0.95, 0);
  if (shadows) {
    key.castShadow = true;
    key.shadow.mapSize.set(shadows, shadows);
    Object.assign(key.shadow.camera, { left: -1.5, right: 1.5, top: 1.6, bottom: -1.4, near: 0.5, far: 8 });
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    key.shadow.radius = 4;
  }
  const left = new THREE.DirectionalLight(0xdcfff6, 1.7);
  left.position.set(-2.4, 2.4, -3.0);
  const right = new THREE.DirectionalLight(0xffe0cc, 1.7);
  right.position.set(2.8, 2.6, -2.6);
  scene.add(key, key.target, left, right);
  return key;
}
