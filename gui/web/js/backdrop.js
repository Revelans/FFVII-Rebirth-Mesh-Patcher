import * as THREE from '../vendor/three/three.module.min.js';

// The floor: dark water that lets the reflection through near the model
// and closes over it further out, with a ring of light around the feet. `sky` is
// the glow of the Lifestream, which it mirrors.
export function floor(shared, sky) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      ...shared, uPulse: { value: 0 }, uSize: { value: 0.62 }, uFlow: { value: 0 },
      uSky: { value: sky }, uView: { value: new THREE.Vector2(1, 1) }, uHorizon: { value: 0.6 },
      uWater: { value: false }, uContact: { value: false }, uYaw: { value: 0 },
      uFootWeight: { value: new THREE.Vector4(1, 1, 0, 0) },
      uFeet: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
    },
    vertexShader: `varying vec2 vAt;
      void main(){ vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: /* glsl */`
      varying vec2 vAt;
      uniform float uFlow, uPulse, uSize, uReveal, uHorizon;
      uniform vec3 uGlow;
      uniform vec2 uView;
      uniform sampler2D uSky;
      uniform bool uWater, uContact;
      uniform float uYaw;
      uniform vec4 uFootWeight;
      uniform vec4 uFeet[4];
      float ring(float d, float at, float w){ float x = (d - at) / w; return exp(-x * x); }
      float sole(vec2 p, vec4 foot) {
        vec2 span = foot.zw - foot.xy;
        vec2 v = p - foot.xy;
        v -= span * clamp(dot(v, span) / max(dot(span, span), 0.0001), -0.12, 1.12);
        float d2 = dot(v, v);
        return 0.56 * exp(-d2 * 330.0) + 0.28 * exp(-d2 * 58.0);
      }
      void main() {
        float d = length(vAt), a = atan(vAt.y, vAt.x);
        float in01 = smoothstep(0.0, 1.0, uReveal);
        vec3 glow = uGlow * (ring(d, uSize, 0.0038) * 1.1 + ring(d, uSize, 0.045) * 0.10);
        float sweep = pow(0.5 + 0.5 * cos(a - uFlow * 0.22), 6.0);
        glow += uGlow * ring(d, uSize, 0.006) * sweep * 1.3;
        if (uWater) {
          float wave = sin(4.0 * a + uFlow * 0.54 + d * 8.0)
                     + sin(7.0 * a - uFlow * 0.36 - d * 12.0);
          float crest = d + 0.014 * wave;
          glow += uGlow * ring(crest, uSize, 0.12) * (0.055 + 0.025 * wave);
          glow += uGlow * ring(crest, uSize * 0.89, 0.009) * (0.08 + 0.04 * wave);
          for (float i = 0.0; i < 2.0; i++) {
            float t = fract(uFlow * 0.085 + i * 0.5);
            glow += uGlow * ring(crest, uSize * (1.0 + t * 1.15), 0.008 + t * 0.030)
                    * smoothstep(0.0, 0.15, t) * (1.0 - t) * (1.0 - t) * (0.30 - 0.12 * wave);
          }
        }
        glow += uGlow * exp(-d * d * 5.0) * 0.040;
        glow += uGlow * ring(d, uSize * (1.0 + uPulse * 2.2), 0.03 + uPulse * 0.12)
                * (1.0 - uPulse) * step(0.001, uPulse) * 2.0;
        glow *= 1.0 - 0.75 * exp(-d * d * 38.0);          // where the feet stand
        vec2 at = gl_FragCoord.xy / uView;
        at.y = 2.0 * uHorizon - at.y;
        vec3 above = vec3(0.0);
        float glass = 1.0;
        if (uWater) {
          at += 0.008 * vec2(sin(vAt.y * 21.0 + uFlow * 0.7), sin(vAt.y * 17.0 - vAt.x * 6.0 + uFlow * 0.5));
          above = max(texture2D(uSky, at).rgb, vec3(-0.2)) * mix(0.42, 0.62, smoothstep(0.2, 1.8, d));
          glass = mix(0.84, 1.0, smoothstep(0.08, uSize * 1.25, d));
        }
        vec3 water = vec3(0.0026, 0.0085, 0.0075) + above + glow * (0.35 + 0.65 * in01);
        if (uContact) {
          float c = cos(uYaw), s = sin(uYaw);
          vec2 p = mat2(c, s, s, -c) * vAt;
          float shade = max(sole(p, uFeet[0]) * uFootWeight.x, sole(p, uFeet[1]) * uFootWeight.y);
          if (uFootWeight.z + uFootWeight.w > 0.0)
            shade = max(shade, max(sole(p, uFeet[2]) * uFootWeight.z, sole(p, uFeet[3]) * uFootWeight.w));
          shade *= in01;
          water *= 1.0 - shade;
          glass = mix(glass, 1.0, shade);
        }
        gl_FragColor = vec4(water, glass * (1.0 - smoothstep(1.1, 2.6, d)));
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  return mesh;
}
