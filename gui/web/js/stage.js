// The stage: one costume, lit like a product shot, filling the window behind
// everything else.
//
// The page tells it which part of the window is free (setFrame) and the model
// is centred there, so panels can come and go without covering it.

import * as THREE from '../vendor/three/three.module.min.js';
import { EffectComposer } from '../vendor/three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/addons/postprocessing/OutputPass.js';
import { floor } from './backdrop.js';
import { studio, lamps, lightStage, shimmer } from './lighting.js';
import { Lifestream, currents, motes } from './lifestream.js';
import { makeShared, highlight, prepare, shadowOf } from './materials.js';
import { load } from './loader.js';
import { MotionControls } from './motion-controls.js';
import { stand } from './stance.js';

const clamp = THREE.MathUtils.clamp;
const smooth = (t) => t * t * (3 - 2 * t);
const FOV = 24;

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    const r = new THREE.WebGLRenderer({
      canvas, antialias: false, powerPreference: 'high-performance', stencil: false,
      // Drawn without a graphics card it would be one picture a second, and hold
      // up the whole window. Better none, see nostage.js.
      failIfMajorPerformanceCaveat: true,
    });
    this.renderer = r;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.06;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = false;

    this.shared = makeShared();
    this.scene = new THREE.Scene();
    this.scene.environment = studio(r);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 60);
    this.lights = lamps(this.scene);
    this.stream = new Lifestream();
    this.scene.background = this.stream.target.texture;

    this.turn = new THREE.Group();          // what the user spins
    this.mirror = new THREE.Group();        // the same model under the floor
    this.mirror.scale.y = -1;
    this.turn.add(this.mirror);
    this.scene.add(this.turn);
    this.floor = floor(this.shared, this.stream.target.texture);
    this.currents = currents(this.stream, this.floor.material.uniforms);
    this.motes = motes(this.stream);
    this.motes.renderOrder = 3;
    this.scene.add(this.stream.front, this.floor, this.currents, this.motes);

    this.composer = new EffectComposer(r, new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType, samples: 4,
    }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.30, 0.66, 1.0);
    this.composer.addPass(this.bloom);
    const out = new OutputPass();
    // A trace of noise, less than one step of brightness: without it the dark
    // background shows its steps as rings.
    out.material.fragmentShader = out.material.fragmentShader.replace(/}\s*$/, `
      vec2 g = gl_FragCoord.xy;
      float n = fract(52.9829189 * fract(dot(g, vec2(0.06711056, 0.00583715))));
      gl_FragColor.rgb += (n - 0.5) / 170.0;
    }`);
    this.composer.addPass(out);

    this.frame = { x: 0, y: 0, w: 1, h: 1 };
    this.toFrame = null;                    // where it is gliding to
    this.look = { yaw: 0, pitch: 0.05, zoom: 1, at: new THREE.Vector3(0, 0.95, 0) };
    this.goal = { yaw: 0, pitch: 0.05, zoom: 1, at: new THREE.Vector3(0, 0.95, 0) };
    this.spin = 0;                          // leftover speed after a flick
    this.weaponFit = 1;
    this.touched = 0;
    this.arrived = -9;
    this.flow = 40;                         // the Lifestream's own clock
    this.wake = this.stir = 0;              // how bright it is asked to be, and is
    this.tweens = new Set();
    this.arrivals = [];                     // pictures waiting for a free moment
    this.kept = new Set();
    this.quality = 3;
    this.pacing = { times: [], time: 0, good: 0, wait: [4, 4, 4, 4], futile: 0, from: null };
    this.model = null;
    this.configure(false, {});
    this.clock = new THREE.Clock();
    this.time = 0;

    // The graphics driver can drop everything -- an update, waking from sleep.
    // Starting the page over brings it all back within a second.
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.asleep = true; });
    canvas.addEventListener('webglcontextrestored', () => location.reload());

    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.controls();
    this.motion = new MotionControls(this);
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }

  // --- size and quality -----------------------------------------------------

  resize() {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const most = [0.7, 0.85, 1, 2][this.quality];
    const ratio = Math.min(window.devicePixelRatio || 1, most);
    this.size = { w, h };
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
    this.stream.resize(w, h, ratio);
    this.renderer.getDrawingBufferSize(this.floor.material.uniforms.uView.value);
    this.motes.material.uniforms.uSize.value = h * ratio / 860;
    this.camera.aspect = w / h;
    this.frame = this.toFrame ? { ...this.toFrame } : { x: 0, y: 0, w, h };
    this.place();
  }

  // Where the panels are, for the glass they are made of.
  setPanes(boxes) {
    boxes.forEach((b, i) => this.stream.pane(i, b, this.size.w, this.size.h));
  }

  setFrame(frame) {
    if (!this.toFrame) this.frame = { ...frame };
    this.toFrame = frame;
    this.place();
  }

  // The costume glides to its new place when a panel opens or closes.
  follow(dt) {
    const { frame: f, toFrame: to } = this;
    if (!to) return;
    const off = Math.max(...Object.keys(to).map((k) => Math.abs(to[k] - f[k])));
    if (!off) return;
    const near = this.calm || off < 0.5 ? 1 : 1 - Math.exp(-dt * 6);
    for (const k of Object.keys(to)) f[k] = near === 1 ? to[k] : f[k] + (to[k] - f[k]) * near;
    this.place();
  }

  // Centre the picture on the free part of the window.
  place() {
    const { w, h } = this.size, f = this.frame;
    const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    this.camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
    this.stream.uniforms.uFocus.value.set(cx / w, 1 - cy / h);
  }

  // A machine that cannot keep up gets a simpler picture rather than a slow one.
  // The middle half of the last second or three decides, because loading holds up
  // a few frames on any machine. When two steps down gain nothing, they are taken
  // back: it is not the drawing that is slow then, but the screen (none takes more
  // than 0.05 s). And once things have run well for a while, the better picture
  // gets another chance.
  pace(dt) {
    const p = this.pacing, at = this.quality;
    if (dt > 2) return;                     // the window was put away
    p.times.push(dt);
    p.time += dt;
    const n = p.times.length;
    if (n < 90 && (n < 12 || p.time < 3)) return;
    const middle = p.times.sort((a, b) => a - b).slice(n >> 2, n - (n >> 2));
    const took = middle.reduce((a, b) => a + b) / middle.length;
    p.times = [];
    p.time = 0;
    p.good = took < 0.021 ? p.good + 1 : 0;
    if (p.good) p.futile = 0;
    if (p.from) {
      const { from } = p;
      if (took < from.took * 0.93) {
        p.wait[from.at] *= 2;
        p.from = null;
      } else if (took < 0.07 && (at === 0 || from.at - at > 1)) {
        p.from = null;
        p.futile += 1;
        this.grade(from.at);
        return;
      }
    }
    if (took > 0.027 && at > 0 && p.futile < 2) {
      p.from ||= { at, took };
      this.grade(at - 1);
    } else if (at < 3 && p.good >= p.wait[at + 1]) {
      this.grade(at + 1);
    }
  }

  grade(quality) {
    this.quality = quality;
    this.pacing.good = 0;
    this.effects();
    this.resize();
  }

  configure(calm, effects) {
    this.calm = calm;
    this.options = calm ? {} : effects;
    this.renderer.shadowMap.enabled = this.lights[0].castShadow = !!this.options.shadows;
    this.scene.environmentIntensity = this.options.lighting ? 0.68 : 0.95;
    lightStage(this.lights, this.options.lighting);
    this.effects();
  }

  effects() {
    const { options, quality, model } = this;
    this.stream.setCurrents(!!options.background_currents);
    const u = this.floor.material.uniforms;
    this.motes.visible = !!options.particles;
    this.bloom.enabled = !this.calm && quality > 0;
    u.uWater.value = !!options.water && quality > 0;
    u.uContact.value = !!options.contact && !!model?.info.person;
    if (options.water && quality > 1 && model) {
      this.reflect(model, this.mirror);
      if (model.weapon) this.reflect(model.weapon, model.twin);
    }
  }

  reflect(model, parent) {
    if (model.twin) return;
    const twin = model.group.clone(false);
    for (const part of model.meshes) {
      const copy = reflection(part);
      twin.add(copy);
      for (const child of part.fades?.values() || []) {
        child.twin = reflection(child);
        copy.add(child.twin);
      }
    }
    parent.add(twin);
    model.twin = twin;
  }

  // --- animation helpers ----------------------------------------------------

  tween(seconds, step, ease = smooth) {
    if (this.calm) seconds = Math.min(seconds, 0.001);
    return new Promise((done) => {
      const t = { at: 0, seconds, step: (x) => step(ease(x)), done };
      this.tweens.add(t);
    });
  }

  runTweens(dt) {
    for (const t of [...this.tweens]) {
      t.at += dt;
      const x = clamp(t.at / t.seconds, 0, 1);
      t.step(x);
      if (x >= 1) { this.tweens.delete(t); t.done(); }
    }
  }

  // --- the model ------------------------------------------------------------

  async show(id, pid, { largest = 2048 } = {}) {
    this.loading?.abort();
    const leaving = this.leave(0.42);
    const loading = this.loading = new AbortController();
    const { signal } = loading;
    this.rouse(0.4);
    let model;
    try {
      model = await load(id, pid, {
        largest, motion: true,
        shared: this.shared,
        signal,
        take: (t) => new Promise((done) => { this.arrivals.push([t, done, signal]); }),
      });
      await this.warm(model);
    } catch (e) {
      model?.dispose();
      if (signal.aborted) return null;
      throw e;
    }
    await leaving;
    if (signal.aborted) { model.dispose(); return null; }
    this.enter(model);
    return model;
  }

  // A costume is up to 60 large pictures. Given to the graphics card all at once
  // they would hold up a frame for a third of a second, so it gets what fits in
  // between two of them.
  unpack() {
    const until = performance.now() + 4;
    while (this.arrivals.length && performance.now() < until) {
      const [t, done, signal] = this.arrivals.shift();
      if (!signal.aborted) this.renderer.initTexture(t);
      done();
    }
  }

  async warm(model) {
    const ready = prepare(this.renderer, model, this.camera, this.scene, this.composer.readBuffer);
    this.keepShaders();
    await ready;
  }

  keepShaders() {
    for (const p of this.renderer.info.programs) {
      if (this.kept.has(p)) continue;
      this.kept.add(p);
      p.usedTimes += 1;
    }
  }

  // The Lifestream answers with a slow swell of light, and settles again.
  rouse(much) { this.wake = Math.max(this.wake, much); }

  drift(dt) {
    if (this.calm) { this.stir = 0; return; }
    this.wake *= Math.exp(-dt / 1.7);
    this.stir += (this.wake - this.stir) * (1 - Math.exp(-dt / (this.wake > this.stir ? 0.8 : 1.6)));
    this.flow += dt * (0.8 + this.stir * 0.3);
  }

  leave(seconds) {
    const old = this.model;
    if (!old) return this.leaving;
    this.motion.detach();
    this.markGroup([]);
    this.point(-1);
    this.drop();
    this.spin = 0;
    this.model = null;
    const from = this.shared.uReveal.value, { uWelcome } = this.motes.material.uniforms;
    const guests = uWelcome.value;
    this.leaving = this.tween(seconds, (t) => {
      this.shared.uReveal.value = from * (1 - t);
      uWelcome.value = guests * (1 - t);
    }).then(() => {
      this.mirror.clear();
      old.dispose();
    });
    return this.leaving;
  }

  clear() {
    this.loading?.abort();
    return this.leave(0.42);
  }

  enter(model) {
    this.model = model;
    model.info.parts.forEach((p, i) => {
      if (p.opacity < 100 || p.fades) {
        this.setPart(i, !p.off, p.opacity, null, new Map((p.fades || []).map((g) => [g, g.opacity])));
      }
    });
    this.weaponFit = 1;
    this.fitView = null;
    const { shared } = this;
    const size = new THREE.Vector3().subVectors(model.high, model.low);
    const g = stand(model).group;
    shared.uLow.value = model.low.y;
    shared.uHigh.value = model.high.y;
    const ring = clamp(Math.max(size.x, size.z) * 0.62, model.info.person ? 0.5 : 0.24, 0.72);
    const { uSize } = this.floor.material.uniforms, was = uSize.value;
    this.tween(1.4, (t) => { uSize.value = was + (ring - was) * t; });
    shared.uReveal.value = 0;
    this.turn.add(g);
    this.motion.attach(model);
    if (model.info.person && !model.skeleton) {
      const { marks } = model.info, { x, z } = g.position;
      this.floor.material.uniforms.uFootWeight.value.set(1, 1, 0, 0);
      const feet = this.floor.material.uniforms.uFeet.value;
      for (const [i, side] of ['left', 'right'].entries()) {
        const foot = marks[side + 'Foot'], toe = marks[side + 'Toe'];
        feet[i].set(foot[0] + x, foot[2] + z, toe[0] + x, toe[2] + z);
      }
    }
    this.effects();
    // The camera glides over from where it was, however large the last one was.
    const { away, look, goal } = this;
    this.view('full', true);
    goal.yaw = model.info.quadruped ? -0.68 : 0;
    if (this.calm) {
      Object.assign(look, goal, { at: look.at.copy(goal.at) });
    } else {
      look.yaw = -0.5;
      if (away) look.zoom = clamp(this.distance(1) / away, 0.2, 4);
    }
    this.touched = 0;
    this.hurry = false;
    this.arrived = this.time;
    const u = this.motes.material.uniforms;
    u.uRing.value = ring;
    u.uWelcome.value = this.calm ? 0 : 1;
    this.tween(1.7, (t) => {
      if (this.model === model) shared.uReveal.value = t;
    }, (x) => 1 - (1 - x) ** 2);
    this.rouse(1);
  }

  setPart(i, on, opacity = 100, cut = null, fades = null) {
    const { model } = this;
    if (!model) return;
    const mesh = model.meshes[i], g = mesh.geometry;
    const { start, count } = model.info.parts[i];
    const changed = (fades?.size || 0) !== (mesh.fades?.size || 0)
      || (fades && [...fades.keys()].some((piece) => !mesh.fades?.has(piece)));
    if (changed || (mesh.cut !== cut && (cut || mesh.cut))) {
      // The original index and all vertex attributes are shared by every
      // section. Keep a private index only for sections we actually edit.
      if (g.index === model.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(count), 1));
      const dst = g.index.array, src = model.triangles;
      dst.set(src.subarray(start, start + count));
      for (const { runs } of [...(cut || []), ...(fades?.keys() || [])]) {
        for (let j = 0; j < runs.length; j += 2) {
          const at = runs[j] * 3;
          dst.fill(dst[at], at, runs[j + 1] * 3);
        }
      }
      g.setDrawRange(0, count);
      g.index.needsUpdate = true;
      mesh.cut = cut;
    }
    const twin = model.twin?.children[i];
    fadeMesh(mesh, twin, on, opacity);
    // Only pieces with a custom fade need another draw. Keep their index
    // buffers across slider events and share the parent rig and attributes.
    for (const [piece, child] of mesh.fades || []) {
      if (!fades?.has(piece)) {
        child.disposePiece();
        mesh.fades.delete(piece);
      }
    }
    for (const [piece, value] of fades || []) {
      mesh.fades ||= new Map();
      let child = mesh.fades.get(piece);
      if (!child) {
        child = mesh.clone(false);
        child.material = mesh.original || mesh.material;
        child.geometry = pieceGeometry(model, i, piece);
        child.customDepthMaterial = shadowOf(child.material, this.shared);
        mesh.add(child);
        if (twin) {
          child.twin = reflection(child);
          twin.add(child.twin);
        }
        child.disposePiece = () => {
          child.removeFromParent();
          child.twin?.removeFromParent();
          child.geometry.attributes = {};
          child.geometry.dispose();
          child.customDepthMaterial.dispose();
          if (child.original) child.material.dispose();
        };
        mesh.fades.set(piece, child);
      }
      fadeMesh(child, child.twin, !cut?.includes(piece), opacity * value / 100);
    }
  }

  // Light up one part, for the list of parts next to it.
  markGroup(entries, isolate = false) {
    for (const mesh of this.marked || []) {
      mesh.removeFromParent();
      mesh.geometry.attributes = {};
      mesh.geometry.dispose();
    }
    this.marked = [];
    const model = this.inspection || this.model;
    for (const [i, groups] of entries) {
      const mesh = model.meshes[i].clone(false);
      const piece = groups ? { runs: [...groups].flatMap(g => g.runs),
        count: [...groups].reduce((n, g) => n + g.count, 0) }
        : { runs: [0, model.info.parts[i].count / 3], count: model.info.parts[i].count / 3 };
      mesh.geometry = pieceGeometry(model, i, piece);
      mesh.visible = true;
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.renderOrder = 4;
      if (!isolate) mesh.material = this.pointing ||= highlight(this.shared);
      model.group.add(mesh);
      this.marked.push(mesh);
    }
    return this.marked;
  }

  point(i, piece, model = this.inspection || this.model) {
    if (this.pointer?.pieceGeometry) {
      const g = this.pointer.pieceGeometry;
      g.attributes = {}; // borrowed from the model
      g.dispose();
    }
    this.pointer?.removeFromParent();
    this.pointer = null;
    const mesh = model?.meshes[i];
    if (!mesh) return;
    this.pointing ||= highlight(this.shared);
    this.pointer = mesh.clone(false);
    if (piece) {
      this.pointer.geometry = this.pointer.pieceGeometry = pieceGeometry(model, i, piece);
    }
    this.pointer.material = this.pointing;
    this.pointer.visible = true;
    this.pointer.castShadow = this.pointer.receiveShadow = false;
    this.pointer.renderOrder = 4;
    model.group.add(this.pointer);
  }

  // Borrow the stage for a static fitting reference. Keep the live pose,
  // camera and costume intact while the user inspects the other outfit.
  inspect(model) {
    if (this.inspection === model) return;
    this.point(-1);
    if (this.inspection) {
      this.inspection.group.removeFromParent();
      const { target, view, goal } = this.beforeInspection;
      target.group.visible = true;
      if (target.twin) target.twin.visible = true;
      Object.assign(this.goal, goal);
      this.viewName = view;
      this.onView?.(view);
      this.beforeInspection = null;
    }
    this.inspection = model;
    if (model) {
      const target = this.model;
      this.beforeInspection = { target, view: this.viewName, goal: { ...this.goal, at: this.goal.at.clone() } };
      target.group.visible = false;
      if (target.twin) target.twin.visible = false;
      this.turn.add(stand(model).group);
      this.goal.yaw = this.look.yaw = this.turn.rotation.y = 0;
      this.view('full');
    }
    this.spin = 0;
    this.hurry = true;
  }

  // --- where the camera looks -----------------------------------------------

  view(name, now = false) {
    const m = this.inspection || this.model;
    if (!m) return;
    const goal = this.goal, marks = m.info.marks || {};
    const lift = m.group.position;
    const spot = (k) => new THREE.Vector3(...marks[k]).add(lift);
    if (name === 'face' && marks.head) {
      goal.at.copy(spot('head')).add(new THREE.Vector3(0, 0.035, 0));
      goal.zoom = m.height / 0.46;
      goal.pitch = 0.0;
    } else if (name === 'upper' && marks.chest) {
      goal.at.copy(spot('chest'));
      goal.at.y -= 0.06;
      goal.zoom = m.height / 0.92;
      goal.pitch = 0.02;
    } else {
      goal.at.set(0, m.height * 0.5, 0);
      goal.zoom = 1;
      goal.pitch = 0.05;
    }
    this.viewName = name;
    this.onView?.(name);
    if (now) {
      if (!this.away) this.look.at.copy(goal.at);
      this.look.zoom = goal.zoom * 0.94;
    } else {
      this.hurry = true;
    }
  }

  distance(zoom, width = (this.inspection || this.model)?.width ?? 0.7, fit = this.inspection ? 1 : this.weaponFit) {
    const m = this.inspection || this.model;
    const height = m ? m.height : 1.75;
    const { h, w } = this.size, f = this.frame;
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const tall = height * 1.16 / 2 / half * (h / f.h);
    const wide = width * 1.25 / 2 / half * (h / f.w);
    return Math.max(tall, wide) * fit / zoom;
  }

  // Fit the weapon in the whole-model view. Hold the widest framing during
  // a loop so the camera doesn't breathe with the character's hands.
  frameWeapon(dt) {
    const m = this.model, weapon = m?.weapon, move = this.motion.move;
    if (!m || this.viewName !== 'full') return;
    const { w, h } = this.frame, { yaw, pitch } = this.look;
    let fit = 1;
    const reach = this.motion.clip?.reach;
    const armed = weapon?.group.visible && !weapon.skeleton;
    const last = this.fitView;
    const sameView = last && last.move === move && last.w === w && last.h === h &&
      last.armed === armed && Math.abs(last.yaw - yaw) + Math.abs(last.pitch - pitch) < 0.01;
    if (reach && sameView && last.base === this.distance(1, m.width, 1)) {
      fit = last.fit;
    } else if (reach || armed) {
      if (!reach && this.motion.blend < 1) return;
      const point = new THREE.Vector3();
      const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch);
      const scale = this.size.h / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
      const base = this.distance(1, m.width, 1);
      const include = (margin) => {
        point.add(m.group.position).applyQuaternion(this.turn.quaternion).sub(this.goal.at).applyQuaternion(tilt);
        const extent = Math.max((Math.abs(point.x) + margin) / w, (Math.abs(point.y) + margin) / h);
        fit = Math.max(fit, (point.z + extent * scale * 1.03) / base);
      };
      if (reach) for (const joint of reach.points) {
        point.copy(joint);
        include(0.14);
      }
      if (armed) {
        const { low, high } = weapon;
        for (const matrix of reach?.sockets || [weapon.group.matrix]) {
          for (let i = 0; i < 8; i++) {
            point.set(i & 1 ? high.x : low.x, i & 2 ? high.y : low.y, i & 4 ? high.z : low.z)
              .applyMatrix4(matrix);
            include(0);
          }
        }
      }
      if (!reach && sameView) fit = Math.max(fit, last.fit);
      this.fitView = { move, w, h, yaw, pitch, armed, base, fit };
    } else this.fitView = null;
    this.weaponFit += (fit - this.weaponFit) * (this.calm ? 1 : 1 - Math.exp(-dt * 10));
  }

  // A wide pose backs the whole-model view away. Keep close-ups at their
  // usual scale, including when the user takes over with the wheel.
  closeScale() {
    const rig = this.motion.rig;
    return rig ? this.distance(1) / this.distance(1, rig.width, 1) : 1;
  }

  setPicker(handler) {
    this.onPick = handler;
    this.canvas.classList.toggle('picking', !!handler);
    if (handler && this.model) {
      // Hold the exact viewing angle while aiming at small details.
      this.spin = this.sway = 0;
      this.look.yaw = this.goal.yaw = this.turn.rotation.y;
    }
  }

  pickPart(x, y) {
    const model = this.inspection || this.model;
    if (!model?.pickable) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: 2 * (x - rect.left) / rect.width - 1,
      y: 1 - 2 * (y - rect.top) / rect.height }, this.camera);
    // Raycast the displayed pose without requesting discarded normals or UVs.
    const geometry = new THREE.BufferGeometry();
    const { position, skinIndex, skinWeight } = model.attributes;
    geometry.attributes = { position, skinIndex, skinWeight };
    geometry.boundingSphere = model.sphere;
    let nearest = null;
    const test = (mesh, index, piece) => {
      if (!mesh.visible) return;
      const proxy = mesh.clone(false);
      geometry.index = mesh.geometry.index;
      geometry.drawRange = mesh.geometry.drawRange;
      proxy.geometry = geometry;
      const hits = [];
      proxy.raycast(ray, hits);
      for (const hit of hits) {
        if (!nearest || hit.distance < nearest.distance) {
          // Edited sections use a local index. Untouched sections share the
          // model index. Faded pieces have a separate, compact draw.
          nearest = { index, piece, point: hit.point, triangle: hit.faceIndex - geometry.drawRange.start / 3,
            distance: hit.distance };
        }
      }
    };
    model.meshes.forEach((mesh, i) => {
      if (!mesh.visible) return;
      test(mesh, i);
      for (const [piece, child] of mesh.fades || []) test(child, i, piece);
    });
    return nearest;
  }

  controls() {
    const c = this.canvas;
    let held = null;
    c.addEventListener('pointerdown', (e) => {
      if (!this.model) return;
      c.setPointerCapture(e.pointerId);
      held = { id: e.pointerId, x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
      if (this.onPick && !held.pan && e.button === 0) held.pick = this.onPick;
      if (held.pick?.box && !e.altKey) {
        held.box = document.createElement('div');
        held.box.className = 'selection-box';
        document.body.append(held.box);
      }
      this.spin = 0;
      this.touched = this.time;
      c.classList.add('held');
    });
    c.addEventListener('pointermove', (e) => {
      if (!held || e.pointerId !== held.id) return;
      const dx = e.clientX - held.x, dy = e.clientY - held.y;
      if (held.box) {
        Object.assign(held.box.style, { left: Math.min(held.x, e.clientX) + 'px',
          top: Math.min(held.y, e.clientY) + 'px', width: Math.abs(dx) + 'px', height: Math.abs(dy) + 'px' });
        return;
      }
      if (held.pick && Math.hypot(dx, dy) < 5) return;
      held.pick = null;
      held.x = e.clientX; held.y = e.clientY;
      if (held.pan) {
        const k = this.metres();
        this.goal.at.x -= dx * k;
        this.shiftVertical(dy * k);
        this.bound();
        this.onView?.('');
      } else {
        this.goal.yaw += dx * 0.0085;
        this.spin = this.onPick ? 0 : dx * 0.0085;
        this.goal.pitch = clamp(this.goal.pitch + dy * 0.004, -THREE.MathUtils.degToRad(70), 0.95);
      }
      this.touched = this.time;
    });
    this.drop = () => {
      held?.box?.remove();
      if (held && c.hasPointerCapture(held.id)) c.releasePointerCapture(held.id);
      held = null;
      c.classList.remove('held');
    };
    c.addEventListener('pointerup', (e) => {
      if (held?.id !== e.pointerId) return;
      const { pick, box, x, y } = held;
      this.drop();
      if (box && pick === this.onPick && pick.box && Math.hypot(e.clientX-x, e.clientY-y) >= 5) {
        pick.box(x, y, e.clientX, e.clientY);
        return;
      }
      if (pick && pick === this.onPick) pick(this.pickPart(e.clientX, e.clientY));
    });
    c.addEventListener('pointercancel', this.drop);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('dblclick', () => {
      if (this.onPick) return;
      this.goal.yaw = Math.round(this.goal.yaw / (Math.PI * 2)) * Math.PI * 2;
      this.view('full');
    });
    // Zoom towards the pointer, so the wheel alone gets you to any detail.
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.model) return;
      const before = this.goal.zoom;
      const after = clamp(before * Math.exp(-e.deltaY * 0.0013), 0.8,
        Math.max(8, (this.inspection || this.model).height / 0.2) * this.closeScale());
      const k = this.metres();
      const f = this.frame;
      const dx = (e.clientX - (f.x + f.w / 2)) * k, dy = -(e.clientY - (f.y + f.h / 2)) * k;
      const pull = after > before ? 1 - before / after : 0;
      this.goal.at.x += dx * pull;
      this.shiftVertical(dy * pull);
      if (after < before) {                       // and back out to the middle
        const home = clamp((before - after) / Math.max(before - 0.8, 0.01), 0, 1);
        this.goal.at.x *= 1 - home;
        this.goal.at.z *= 1 - home;
        this.goal.at.y += ((this.inspection || this.model).height * 0.5 - this.goal.at.y) * home;
      }
      this.goal.zoom = after;
      this.bound();
      this.onView?.(after < 1.05 ? 'full' : '');
      this.touched = this.time;
    }, { passive: false });
  }

  // Pan and zoom along screen up, which points mostly into the scene
  // when looking at a detail from underneath.
  shiftVertical(amount) {
    const { at, pitch } = this.goal;
    at.y += amount * Math.cos(pitch);
    at.z -= amount * Math.sin(pitch);
  }

  bound() {
    const m = this.inspection || this.model;
    this.viewName = null;
    this.goal.at.x = clamp(this.goal.at.x, -m.width / 2, m.width / 2);
    this.goal.at.y = clamp(this.goal.at.y, 0, m.height);
    this.goal.at.z = clamp(this.goal.at.z, -m.width / 2, m.width / 2);
  }

  // How many metres one pixel covers at the model.
  metres() {
    return 2 * this.distance(this.look.zoom)
      * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / this.size.h;
  }

  aim(dt) {
    const { look, goal } = this;
    // A new costume turns to the front at leisure. The hand gets a quick answer.
    const quick = this.touched || this.hurry ? 1 : smooth(clamp((this.time - this.arrived - 1.4) / 1.2, 0, 1));
    const ease = 1 - Math.exp(-dt * (2.2 + 5.3 * quick));
    goal.yaw += this.spin * Math.min(1, dt * 60) * (this.canvas.classList.contains('held') ? 0 : 1);
    this.spin *= Math.exp(-dt * 3.4);
    look.yaw += (goal.yaw - look.yaw) * (1 - Math.exp(-dt * (2.2 + 6.8 * quick)));
    look.pitch += (goal.pitch - look.pitch) * ease;
    look.zoom *= (goal.zoom / look.zoom) ** ease;
    look.at.lerp(goal.at, ease);
    // Left alone, the model turns a little from side to side.
    const idle = this.touched ? smooth(clamp((this.time - this.touched - 6) / 4, 0, 1)) : 1;
    this.sway = (this.sway || 0) + ((this.onPick || this.calm || this.motion.active ? 0 : idle) - (this.sway || 0)) * Math.min(1, dt * 1.5);
    this.turn.rotation.y = look.yaw + Math.sin(this.time * 0.30) * 0.30 * this.sway;
    if (!this.inspection) this.frameWeapon(dt);
    const d = this.away = this.distance(look.zoom);
    const y = Math.sin(look.pitch) * d, flat = Math.cos(look.pitch) * d;
    this.camera.position.set(look.at.x, look.at.y + y, look.at.z + flat);
    this.camera.lookAt(look.at);
    // Below the water the mirrored costume would obscure the real one.
    const above = this.camera.position.y > this.camera.near;
    this.floor.visible = above;
    this.mirror.visible = above && !!this.options.water && this.quality > 1;
    this.currents.visible = above && !!this.options.currents && this.quality > 0;
  }

  // --- effects --------------------------------------------------------------

  scan(on) {
    if (on === !!this.scanning) return;
    this.scanning = on;
    const from = this.shared.uScanOn.value;
    this.tween(0.5, (t) => { this.shared.uScanOn.value = from + ((on ? 1 : 0) - from) * t; });
    if (on) this.scanFrom = this.time;
  }

  flash() {
    this.floor.material.uniforms.uPulse.value = 0;
    this.rouse(1);
    this.tween(2.2, (t) => {
      this.shared.uFlash.value = (1 - t) ** 2 * smooth(Math.min(1, t * 7));
      this.floor.material.uniforms.uPulse.value = t < 1 ? 1 - (1 - t) ** 1.6 : 0;
    }, (x) => x);
  }

  // --- the loop -------------------------------------------------------------

  tick() {
    requestAnimationFrame(this.tick);
    this.unpack();
    const passed = this.clock.getDelta(), dt = Math.min(passed, 0.25);
    // Behind a question or a drop the picture is blurred, and stands still.
    if (document.hidden || this.asleep || document.body.matches('.dropping, .asking')) return;
    this.time += dt;
    this.pace(passed);
    this.runTweens(dt);
    this.drift(dt);
    this.follow(dt);
    this.render(dt);
  }

  render(dt = 0) {
    const { shared, time } = this;
    shared.uTime.value = time;
    this.motion.tick(dt);
    shared.uLife.value = this.calm || this.motion.active ? 0 : 1;
    if (shared.uScanOn.value > 0 && this.model) {
      const t = (time - this.scanFrom) * 0.4;
      const k = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
      shared.uScan.value = this.model.low.y + (this.model.high.y - this.model.low.y) * k;
    }
    const m = this.motes.material.uniforms;
    m.uSince.value = time - this.arrived;
    this.floor.material.uniforms.uFlow.value = this.flow;
    this.aim(dt);
    // How high up the far end of the floor would be.
    const far = this.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(500);
    far.add(this.camera.position).setY(0).project(this.camera);
    this.floor.material.uniforms.uHorizon.value = far.y * 0.5 + 0.5;
    this.floor.material.uniforms.uYaw.value = this.turn.rotation.y;
    if (this.options.lighting) shimmer(this.lights, this.flow, this.stir);
    this.renderer.info.reset();
    this.stream.render(this.renderer, dt, this.flow, this.stir);
    this.composer.render(dt);
  }
}

function reflection(mesh) {
  const copy = mesh.clone(false);
  copy.castShadow = copy.receiveShadow = false;
  if (copy.renderOrder) copy.renderOrder = 0.5;
  return copy;
}

function pieceGeometry(model, i, piece) {
  const { start } = model.info.parts[i], src = model.triangles;
  const index = new Uint32Array(piece.count * 3);
  for (let j = 0, at = 0; j < piece.runs.length; j += 2) {
    const a = start + piece.runs[j] * 3, b = start + piece.runs[j + 1] * 3;
    index.set(src.subarray(a, b), at);
    at += b - a;
  }
  const g = new THREE.BufferGeometry();
  g.attributes = { ...model.meshes[i].geometry.attributes };
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.boundingSphere = model.meshes[i].geometry.boundingSphere;
  return g;
}

function fadeMesh(mesh, twin, on, opacity) {
  // Keep the same depth writes, face culling and multisample coverage
  // across 100%. Solid textures can store unrelated data in their alpha.
  if (opacity < 100 && !mesh.original) {
    const base = mesh.original = mesh.material;
    const m = mesh.material = base.clone();
    m.defines = { ...base.defines }; // includes STRANDS and fabric detail
    m.onBeforeCompile = base.onBeforeCompile;
    m.customProgramCacheKey = base.customProgramCacheKey;
    if (!base.transparent) {
      m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.ConstantAlphaFactor;
      m.blendDst = THREE.OneMinusConstantAlphaFactor;
    }
  }
  if (mesh.original) {
    if (mesh.original.transparent) mesh.material.opacity = mesh.original.opacity * opacity / 100;
    else mesh.material.blendAlpha = opacity / 100;
    mesh.customDepthMaterial.fade.value = opacity / 100;
    if (opacity === 100) {
      mesh.material.dispose();
      mesh.material = mesh.original;
      mesh.original = null;
    }
  }
  mesh.visible = on;
  mesh.castShadow = !mesh.material.transparent;
  // Draw faded solids after the surfaces they reveal.
  mesh.renderOrder = mesh.material.transparent ? 2 : mesh.original ? 1 : 0;
  if (twin) {
    twin.visible = on;
    twin.material = mesh.material;
    twin.renderOrder = mesh.renderOrder ? 0.5 : 0;
  }
}
