import * as THREE from '../vendor/three/three.module.min.js';

// The floor: dark still water that lets the reflection through near the model
// and closes over it further out, with a ring of light around the feet. `sky` is
// the glow of the Lifestream, which it mirrors.
export function floor(shared, sky) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      ...shared, uPulse: { value: 0 }, uSize: { value: 0.62 }, uFlow: { value: 0 },
      uSky: { value: sky }, uView: { value: new THREE.Vector2(1, 1) }, uHorizon: { value: 0.6 },
    },
    vertexShader: `varying vec2 vAt;
      void main(){ vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: /* glsl */`
      varying vec2 vAt;
      uniform float uFlow, uPulse, uSize, uReveal, uHorizon;
      uniform vec3 uGlow;
      uniform vec2 uView;
      uniform sampler2D uSky;
      float ring(float d, float at, float w){ float x = (d - at) / w; return exp(-x * x); }
      void main() {
        float d = length(vAt), a = atan(vAt.y, vAt.x);
        float in01 = smoothstep(0.0, 1.0, uReveal);
        vec3 glow = uGlow * (ring(d, uSize, 0.0038) * 1.1 + ring(d, uSize, 0.045) * 0.10);
        float sweep = pow(0.5 + 0.5 * cos(a - uFlow * 0.22), 6.0);
        glow += uGlow * ring(d, uSize, 0.006) * sweep * 1.3;
        // Ripples: one leaves the ring as the last one dies away.
        for (float i = 0.0; i < 2.0; i++) {
          float t = fract(uFlow * 0.085 + i * 0.5);
          glow += uGlow * ring(d, uSize * (1.0 + t * 1.15), 0.006 + t * 0.030)
                  * smoothstep(0.0, 0.15, t) * (1.0 - t) * (1.0 - t) * 0.16;
        }
        glow += uGlow * exp(-d * d * 5.0) * 0.040;
        glow += uGlow * ring(d, uSize * (1.0 + uPulse * 2.2), 0.03 + uPulse * 0.12)
                * (1.0 - uPulse) * step(0.001, uPulse) * 2.0;
        glow *= 1.0 - 0.75 * exp(-d * d * 38.0);          // where the feet stand
        vec2 at = gl_FragCoord.xy / uView;
        at.y = 2.0 * uHorizon - at.y;
        at += 0.0045 * vec2(sin(vAt.y * 21.0 + uFlow * 0.7), sin(vAt.y * 17.0 - vAt.x * 6.0 + uFlow * 0.5));
        vec3 above = max(texture2D(uSky, at).rgb, vec3(-0.2)) * mix(0.34, 0.62, smoothstep(0.2, 1.8, d));
        float glass = mix(0.80, 1.0, smoothstep(0.1, 1.5, d));
        float out01 = smoothstep(2.6, 0.9, d);
        gl_FragColor = vec4(vec3(0.0026, 0.0085, 0.0075) * glass + above + glow * (0.35 + 0.65 * in01),
                            glass * out01);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  return mesh;
}
