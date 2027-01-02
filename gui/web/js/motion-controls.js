import * as THREE from '../vendor/three/three.module.min.js';
import { h, icon, swap } from './dom.js';
import { faceKey, Rig } from './motion.js';
import { movements } from './movements.js';
import { MotionMenu } from './motion-menu.js';
import { load } from './loader.js';

const relaxed = movements[0];
const clamp = THREE.MathUtils.clamp;

// Only the full stage owns playback. Keep the selection and playhead when
// switching outfits, but never keep a reference to a departing model.
export class MotionControls {
  constructor(stage) {
    this.stage = stage;
    this.move = relaxed;
    this.phase = 0;
    this.pins = new Map();
    this.attacks = new Map();
    this.host = document.getElementById('motion');
    this.picker = h('button', { class: 'motion-picker', 'aria-controls': 'motion-list',
      onclick: () => this.open(this.list.hidden) });
    this.face = h('button', { class: 'expression', 'aria-controls': 'motion-list',
      onclick: () => this.open(this.list.hidden || this.menu.tab !== 'face', 'face') }, icon('face'));
    this.reset = h('button', { title: 'Reset pose and expression', 'aria-label': 'Reset pose and expression',
      onclick: () => {
        this.faceLoading?.abort();
        this.face.classList.remove('loading');
        this.rig.expression = 'neutral';
        this.choose(relaxed);
      } }, icon('undo'));
    this.combatArmed = true;
    this.worn = new Set();
    this.weapon = h('button', { class: 'weapon', onclick: () => {
      const { code } = this.rig.model.info;
      if (this.combat) this.combatArmed = !this.combatArmed;
      else if (this.worn.has(code)) this.worn.delete(code);
      else this.worn.add(code);
      this.status.hidden = true;
      this.sync();
      this.updateWeapon();
    } }, icon('sword'));
    this.menu = new MotionMenu({
      choose: move => this.choose(move),
      express: id => this.express(id),
      frame: () => {
        this.stage.view(this.stage.viewName === 'face' ? 'full' : 'face');
        this.menu.setCloseup(this.stage.viewName === 'face');
      },
    });
    this.list = this.menu.el;
    this.play = h('button', { onclick: () => {
      this.leavePin();
      this.playing(!this.running);
      if (!this.running) this.draw(1);
    } });
    this.scrub = h('input', { type: 'range', min: 0, max: 1000, value: 0,
      'aria-label': 'Animation position', title: 'Drag to pause and inspect a frame',
      onpointerdown: () => this.playing(false),
      oninput: () => {
        this.leavePin();
        this.playing(false);
        this.phase = this.scrub.valueAsNumber / 1000;
        this.draw(1);
      } });
    this.speed = h('select', { 'aria-label': 'Playback speed', title: 'Playback speed' },
      [0.25, 0.5, 1, 1.5, 2].map(value => h('option', { value, selected: value === 1 }, value + '×')));
    this.pin = h('button', { class: 'pin-frame', onclick: () => this.togglePin() }, icon('pin'));
    this.transport = h('div', { class: 'transport' }, this.play, this.scrub, this.speed, this.pin);
    this.status = h('div', { class: 'motion-status', role: 'status', hidden: true });
    this.host.append(h('div', { class: 'motion-bar' }, this.picker, this.face, this.weapon, this.reset),
      this.transport, this.list, this.status);
    this.open(false);
    const outside = e => { if (!this.list.hidden && !this.host.contains(e.target)) this.open(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    this.host.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || this.list.hidden) return;
      e.stopPropagation();
      this.open(false);
      this.picker.focus();
    });
  }

  get active() { return !!this.rig && this.move !== relaxed; }

  get combat() { return !!this.move.combat; }

  get equipment() {
    const spec = this.rig?.model.info.equipment;
    return this.combat || spec?.wearable ? spec : null;
  }

  get armed() {
    return this.combat ? this.combatArmed : this.worn.has(this.rig?.model.info.code);
  }

  open(show, tab) {
    this.menu.setCloseup(this.stage.viewName === 'face');
    this.menu.open(show, tab);
    this.picker.setAttribute('aria-expanded', String(show));
  }

  async express(id) {
    this.faceLoading?.abort();
    const { signal } = this.faceLoading = new AbortController();
    const { rig } = this;
    this.face.classList.add('loading');
    this.status.hidden = true;
    try {
      if (id !== 'neutral') await rig.load(faceKey(id), signal);
      if (signal.aborted) return;
      rig.start();
      rig.expression = id;
      this.sync();
      this.draw(this.stage.calm ? 1 : 0);
    } catch {
      if (signal.aborted) return;
      this.open(false);
      this.status.hidden = false;
      this.status.textContent = 'This expression is unavailable for this model.';
    } finally {
      if (!signal.aborted) this.face.classList.remove('loading');
    }
  }

  // A pin holds a clip key and a time, never model data or decoded tracks.
  options() {
    const { code, loops, quadruped, attacks = [] } = this.rig.model.info;
    const available = m => (!m.key || loops.includes(m.key)) && !(quadruped && m.bipedOnly);
    // Keep a stable choice across costume changes, including a pinned frame's source.
    const strikes = attacks.map(([key, name]) => {
      const id = code + '/' + key;
      if (!this.attacks.has(id)) this.attacks.set(id, {
        key, name, group: key.startsWith('Atk') ? 'Special moves' : 'Weapon & melee',
        loop: true, combat: true, attack: true,
      });
      return this.attacks.get(id);
    });
    const pins = (this.pins.get(code) || []).filter(p => p.attack ? strikes.includes(p.source) : available(p));
    this.moves = [...pins, ...movements.filter(available), ...strikes];
    this.menu.setOptions(this.moves, this.rig.expressions);
  }

  leavePin() {
    if (!this.move.saved) return;
    this.move = this.move.source;
    this.sync();
  }

  togglePin() {
    this.open(false);
    const { code } = this.rig.model.info;
    const pins = this.pins.get(code) || [];
    this.playing(false);
    if (this.move.saved) {
      pins.splice(pins.indexOf(this.move), 1);
      this.move = this.move.source;
    } else {
      const source = this.move;
      const at = Math.round(this.phase * 1000) / 1000;
      let pose = pins.find(p => p.source === source && p.at === at);
      if (!pose) {
        pose = { ...source, source, saved: true, at, loop: false, group: 'My poses',
          name: source.name + ' · ' + Number((at * 100).toFixed(1)) + '%' };
        pins.unshift(pose);
      }
      this.phase = at;
      this.move = pose;
    }
    this.pins.set(code, pins);
    this.options();
    this.sync();
    this.draw(1);
  }

  sync() {
    const { name, loop, saved } = this.move;
    const face = this.rig.expressions.find(e => e.id === this.rig.expression);
    const expressive = !!face && face.id !== 'neutral';
    swap(this.picker, icon(saved ? 'pin' : this.move.attack ? 'sword' : loop ? 'walk' : 'pose'),
      h('span', {}, h('small', {}, expressive ? 'Face · ' + face.name : 'Pose studio'), name), icon('down'));
    this.picker.title = name;
    this.face.hidden = !face;
    this.face.title = 'Facial expression' + (face ? ' · ' + face.name : '');
    this.face.setAttribute('aria-label', this.face.title);
    this.face.classList.toggle('active', expressive);
    this.reset.hidden = this.move === relaxed && !expressive;
    this.weapon.hidden = !this.equipment;
    this.weapon.title = this.armed ? 'Hide weapon' : 'Show weapon';
    this.weapon.setAttribute('aria-label', this.weapon.title);
    this.weapon.setAttribute('aria-pressed', String(this.armed));
    this.transport.hidden = !loop && !saved;
    this.pin.title = saved ? 'Remove from My poses' : 'Pin this frame to My poses for this session';
    this.pin.setAttribute('aria-label', this.pin.title);
    this.pin.setAttribute('aria-pressed', String(!!saved));
    this.menu.sync(this.move, this.rig.expression);
  }

  playing(on) {
    this.running = on;
    this.play.title = on ? 'Pause' : 'Play';
    this.play.setAttribute('aria-label', this.play.title);
    swap(this.play, icon(on ? 'pause' : 'play'));
  }

  async choose(move, resume = null) {
    this.open(false);
    if (!resume) this.picker.focus();
    this.loading?.abort();
    const { signal } = this.loading = new AbortController();
    this.status.textContent = 'Loading motion…';
    this.status.hidden = !move.key || this.rig.clips.has(move.key);
    try {
      const clip = await this.rig.load(move.key, signal);
      if (signal.aborted) return;
      this.clip = clip;
      this.status.hidden = true;
      this.move = move;
      this.phase = resume?.phase ?? move.at ?? 0;
      this.rig.start();
      if (move.attack) this.rig.measureAttack(move, clip);
      this.playing(resume?.running ?? !!move.loop);
      this.sync();
      this.draw(this.stage.calm || resume ? 1 : 0);
      this.updateWeapon();
    } catch (error) {
      if (signal.aborted) return;
      this.status.hidden = false;
      this.status.textContent = error.message || 'This motion is unavailable.';
    }
  }

  // The pose can play immediately while the weapon's textures arrive.
  async updateWeapon() {
    const { rig, stage } = this, { model } = rig;
    const spec = this.equipment;
    rig.showWeapon(!!spec && this.armed);
    if (!spec || !this.armed || model.weapon || this.equipping) return;
    const { signal } = this.equipping = new AbortController();
    let weapon;
    try {
      weapon = await load('', spec.pid, {
        shared: stage.shared, signal, motion: !spec.bone, largest: 1024,
        take: t => new Promise(done => stage.arrivals.push([t, done, signal])),
      });
      if (signal.aborted) return;
      await stage.warm(weapon);
      if (signal.aborted) return;
      rig.equip(weapon, spec.bone);
      stage.effects();
      rig.showWeapon(!!this.equipment && this.armed);
    } catch {
      if (!signal.aborted && this.equipment && this.armed) {
        this.status.hidden = false;
        this.status.textContent = 'Weapon unavailable for this costume.';
      }
    } finally {
      if (weapon && weapon !== model.weapon) weapon.dispose();
      if (!signal.aborted) this.equipping = null;
    }
  }

  attach(model) {
    if (!model.skeleton || !model.info.loops.length) return;
    this.rig = new Rig(model);
    this.host.hidden = false;
    this.options();
    this.move = relaxed;
    this.phase = 0;
    this.playing(false);
    this.sync();
    this.draw(1);
    if (this.moves.includes(this.resume?.move)) this.choose(this.resume.move, this.resume);
    else this.updateWeapon();
    if (this.resume?.expression !== 'neutral' && this.rig.expressions.some(e => e.id === this.resume?.expression)) {
      this.express(this.resume.expression);
    }
  }

  detach() {
    this.loading?.abort();
    this.faceLoading?.abort();
    this.face.classList.remove('loading');
    this.equipping?.abort();
    this.equipping = null;
    if (this.rig) this.resume = { move: this.move, phase: this.phase, running: this.running,
      expression: this.rig.expression };
    this.open(false);
    this.status.hidden = this.host.hidden = true;
    this.clip = this.rig = null;
  }

  tick(dt) {
    if (!this.rig) return;
    // Let the wind-up become visible before advancing a short strike.
    if (this.running && (!this.move.attack || this.blend === 1)) {
      this.phase = (this.phase + dt * Number(this.speed.value) / this.clip.seconds) % 1;
    }
    if (this.running || this.blend < 1) this.draw(Math.min(this.blend + dt / 0.32, 1));
    const { viewName, goal } = this.stage;
    const focus = viewName === 'face' ? this.rig.named.C_Head_a
      : viewName === 'upper' ? this.rig.named.C_Spine_d : null;
    if (focus) {
      const faceSpan = this.rig.model.info.quadruped ? 0.72 : 0.46;
      const faceOffset = this.rig.model.info.quadruped ? -0.035 : 0.035;
      goal.zoom = this.stage.closeScale() * this.rig.model.height / (viewName === 'face' ? faceSpan : 0.92);
      focus.getWorldPosition(goal.at).add(this.rig.model.group.position);
      goal.at.y += viewName === 'face' ? faceOffset : -0.06;
      goal.at.applyQuaternion(this.stage.turn.quaternion);
    }
  }

  draw(blend) {
    this.blend = blend;
    this.rig.apply(this.move, this.clip, this.phase, THREE.MathUtils.smoothstep(blend, 0, 1));
    this.rig.showWeapon(!!this.equipment && this.armed);
    if (this.move.loop || this.move.saved) this.scrub.value = Math.round(this.phase * 1000);
    const { uFeet, uFootWeight } = this.stage.floor.material.uniforms;
    uFootWeight.value.set(0, 0, 0, 0);
    const { x, z } = this.rig.model.group.position;
    this.rig.legs.forEach(({ foot, toe, rest }, i) => {
      const a = foot.getWorldPosition(new THREE.Vector3()), b = toe.getWorldPosition(new THREE.Vector3());
      uFeet.value[i].set(a.x + x, a.z + z, b.x + x, b.z + z);
      uFootWeight.value.setComponent(i, clamp(1 - (a.y - rest.y) * 12, 0, 1));
    });
  }
}
