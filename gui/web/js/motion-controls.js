import * as THREE from '../vendor/three/three.module.min.js';
import { h, icon, swap } from './dom.js';
import { Rig, movements } from './motion.js';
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
    this.host = document.getElementById('motion');
    this.picker = h('button', { class: 'motion-picker', 'aria-controls': 'motion-list',
      onclick: () => this.open(this.list.hidden) });
    this.reset = h('button', { title: 'Return to Relaxed', 'aria-label': 'Return to Relaxed',
      onclick: () => this.choose(relaxed) }, icon('undo'));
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
    this.list = h('div', { id: 'motion-list' }, ...[false, true].map(animated =>
      h('div', {}, h('h3', {}, animated ? 'Animations' : 'Poses'),
        movements.filter(m => !!m.loop === animated).map(m => {
          const button = h('button', { onclick: () => this.choose(m) },
            icon(animated ? 'play' : 'pose'), m.name);
          button.dataset.move = m.name;
          button.movement = m;
          return button;
        }))));
    this.play = h('button', { onclick: () => {
      this.playing(!this.running);
      if (!this.running) this.draw(1);
    } });
    this.scrub = h('input', { type: 'range', min: 0, max: 1000, value: 0,
      'aria-label': 'Animation position', title: 'Drag to pause and inspect a frame',
      onpointerdown: () => this.playing(false),
      oninput: () => {
        this.playing(false);
        this.phase = this.scrub.valueAsNumber / 1000;
        this.draw(1);
      } });
    this.speed = h('select', { 'aria-label': 'Playback speed', title: 'Playback speed' },
      [0.25, 0.5, 1, 1.5, 2].map(value => h('option', { value, selected: value === 1 }, value + '×')));
    this.transport = h('div', { class: 'transport' }, this.play, this.scrub, this.speed);
    this.status = h('div', { class: 'motion-status', role: 'status', hidden: true });
    this.host.append(h('div', { class: 'motion-bar' }, this.picker, this.weapon, this.reset),
      this.list, this.transport, this.status);
    this.open(false);
    this.sync();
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

  get combat() { return this.move.key === 'battle' || this.move.key === 'guard'; }

  get equipment() {
    const spec = this.rig?.model.info.equipment;
    return this.combat || spec?.wearable ? spec : null;
  }

  get armed() {
    return this.combat ? this.combatArmed : this.worn.has(this.rig?.model.info.code);
  }

  open(show) {
    this.list.hidden = !show;
    this.picker.setAttribute('aria-expanded', String(show));
  }

  sync() {
    const { name, loop } = this.move;
    swap(this.picker, icon(loop ? 'walk' : 'pose'),
      h('span', {}, h('small', {}, 'Poses & animations'), name), icon('down'));
    this.reset.hidden = this.move === relaxed;
    this.weapon.hidden = !this.equipment;
    this.weapon.title = this.armed ? 'Hide weapon' : 'Show weapon';
    this.weapon.setAttribute('aria-label', this.weapon.title);
    this.weapon.setAttribute('aria-pressed', String(this.armed));
    this.transport.hidden = !loop;
    for (const button of this.list.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.move === name));
    }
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
      this.phase = resume?.phase ?? 0;
      this.rig.start();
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
    const available = m => (!m.key || model.info.loops.includes(m.key))
      && !(model.info.quadruped && m.bipedOnly);
    for (const b of this.list.querySelectorAll('button')) b.hidden = !available(b.movement);
    this.move = relaxed;
    this.phase = 0;
    this.playing(false);
    this.sync();
    this.draw(1);
    if (this.resume && available(this.resume.move)) this.choose(this.resume.move, this.resume);
    else this.updateWeapon();
  }

  detach() {
    this.loading?.abort();
    this.equipping?.abort();
    this.equipping = null;
    if (this.rig) this.resume = { move: this.move, phase: this.phase, running: this.running };
    this.open(false);
    this.status.hidden = this.host.hidden = true;
    this.clip = this.rig = null;
  }

  tick(dt) {
    if (!this.rig) return;
    if (this.running) this.phase = (this.phase + dt * Number(this.speed.value) / this.clip.seconds) % 1;
    if (this.running || this.blend < 1) this.draw(Math.min(this.blend + dt / 0.32, 1));
    const { viewName, goal } = this.stage;
    const focus = viewName === 'face' ? this.rig.named.C_Head_a
      : viewName === 'upper' ? this.rig.named.C_Spine_d : null;
    if (focus) {
      goal.zoom = this.stage.closeScale() * this.rig.model.height / (viewName === 'face' ? 0.46 : 0.92);
      focus.getWorldPosition(goal.at).add(this.rig.model.group.position);
      goal.at.y += viewName === 'face' ? 0.035 : -0.06;
      goal.at.applyQuaternion(this.stage.turn.quaternion);
    }
  }

  draw(blend) {
    this.blend = blend;
    this.rig.apply(this.move, this.clip, this.phase, THREE.MathUtils.smoothstep(blend, 0, 1));
    this.rig.showWeapon(!!this.equipment && this.armed);
    if (this.move.loop) this.scrub.value = Math.round(this.phase * 1000);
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
