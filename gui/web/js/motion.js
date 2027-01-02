import * as THREE from '../vendor/three/three.module.min.js';
import { block } from './api.js';
import { movements } from './movements.js';

const facePrefix = 'face_';
export const faceKey = id => facePrefix + id;

const transform = values => {
  const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
  new THREE.Matrix4().fromArray(values).decompose(position, quaternion, new THREE.Vector3());
  return { position, quaternion };
};

// The default weapon sockets use pitch 90°, yaw 0°, roll -90° in Unreal.
// In the viewer's Y-up coordinates local X, Y, Z point along Y, -Z, -X.
const socket = new THREE.Matrix4().set(
  0, 0, -1, 0,
  1, 0, 0, 0,
  0, -1, 0, 0,
  0, 0, 0, 1,
);

export class Rig {
  constructor(model) {
    this.model = model;
    this.width = model.width;
    this.bones = model.skeleton.bones;
    this.named = Object.fromEntries(this.bones.map(b => [b.name, b]));
    this.face = new Set();
    this.named.C_FaceBase_a?.traverse(bone => this.face.add(bone));
    this.expression = 'neutral';
    this.expressions = [];
    if (model.info.expressions?.length) {
      const labels = { smile: 'Smile', smirk: 'Smirk', focus: 'Focused', concern: 'Worried',
        surprise: 'Surprised', angry: 'Angry', glad: 'Joyful', tired: 'Tired', disgust: 'Disgusted' };
      this.expressions.push({ id: 'neutral', name: 'Neutral' });
      for (const key of model.info.expressions) {
        const id = key.slice(facePrefix.length);
        this.expressions.push({ id, name: labels[id] });
      }
    }
    this.bind = model.info.rig.map(row => transform(row[2]));
    this.relaxed = model.info.rig.map(row => transform(row[3]));
    const soles = model.info.quadruped
      ? [['Toe_a', 'FootFingerBase_a'], ['Hand_a', 'FingerBase_a']] : [['Foot_a', 'Toe_a']];
    this.legs = soles.flatMap(([heel, tip]) => ['L', 'R'].map(side => {
      const foot = this.named[side + '_' + heel], toe = this.named[side + '_' + tip];
      return { foot, toe, rest: foot.getWorldPosition(new THREE.Vector3()) };
    }));
    this.clips = new Map();
  }

  async load(key, signal) {
    if (!key) return null;
    if (this.clips.has(key)) return this.clips.get(key);
    const info = await block('motion', { code: this.model.info.code, key }, signal);
    const { tracks, frames, rate } = info;
    const data = info.view('samples', Float32Array);
    // Combo steps often end in the next attack's stance. Include a short
    // recovery in the timeline so playback, scrubbing and pins agree.
    const attack = this.model.info.attacks?.some(([id]) => id === key);
    const duration = frames - 1 + (attack ? rate * 0.36 : 0);
    const clip = { frames, duration, seconds: duration / rate, channels: [] };
    const facial = key.startsWith(facePrefix);
    tracks.forEach((name, index) => {
      const bone = this.named[name];
      // The actor's root carries travel and the engine's coordinate frame.
      // Both belong to the stage here. Play the body from the hips down.
      if (!bone || name === 'Trans' || this.face.has(bone) !== facial) return;
      const rotations = new Float32Array(frames * 4), positions = new Float32Array(frames * 3);
      for (let i = 0; i < frames; i++) {
        const o = (i * tracks.length + index) * 7;
        // Reflect local rotations along with positions when swapping Y and Z.
        rotations[4 * i] = -data[o];
        rotations[4 * i + 1] = -data[o + 2];
        rotations[4 * i + 2] = -data[o + 1];
        rotations[4 * i + 3] = data[o + 3];
        positions[3 * i] = data[o + 4] * 0.01;
        positions[3 * i + 1] = data[o + 6] * 0.01;
        positions[3 * i + 2] = data[o + 5] * 0.01;
      }
      clip.channels.push({ bone, rotations, positions });
    });
    this.clips.set(key, clip);
    return clip;
  }

  equip(weapon, bone) {
    if (bone) {
      this.holder = this.named[bone];
      if (!this.holder) throw new Error('Missing weapon socket');
      weapon.group.matrixAutoUpdate = false;
    } else {
      // Keep the gloves' inverse bind matrices, and drive them with the
      // costume's live hand, wrist and finger bones.
      if (!weapon.skeleton) throw new Error('Missing glove skeleton');
      weapon.skeleton.bones = weapon.skeleton.bones.map(b => this.named[b.name] || b);
    }
    this.model.weapon = weapon;
    this.model.group.add(weapon.group);
  }

  showWeapon(on) {
    const weapon = this.model.weapon;
    if (!weapon) return;
    const { group, twin } = weapon;
    group.visible = on;
    if (twin) twin.visible = on;
    if (!on || !this.holder) return;
    group.matrix.multiplyMatrices(this.holder.matrixWorld, socket);
    group.matrixWorldNeedsUpdate = true;
    if (twin) {
      twin.matrix.copy(group.matrix);
      twin.matrixWorldNeedsUpdate = true;
    }
  }

  start() {
    this.previous = this.bones.map(b => ({
      quaternion: b.quaternion.clone(), position: b.position.clone(),
    }));
    this.previousWidth = this.model.width;
  }

  // Sample the reach once per clip, including the weapon socket even if
  // textures are still loading. The next draw restores the live pose.
  measureAttack(move, clip) {
    if (clip.reach) return;
    const joints = ['C_Head_a', 'L_Hand_a', 'R_Hand_a', 'L_Foot_a', 'R_Foot_a',
      'L_Toe_a', 'R_Toe_a'].map(name => this.named[name]).filter(Boolean);
    const holder = this.named[this.model.info.equipment?.bone];
    const points = [], sockets = [];
    const steps = Math.max(1, Math.min(180, Math.ceil(clip.duration * 2)));
    for (let i = 0; i <= steps; i++) {
      this.pose(move.source || move, clip, i / steps);
      this.bones[0].updateMatrixWorld();
      for (const joint of joints) points.push(new THREE.Vector3().setFromMatrixPosition(joint.matrixWorld));
      if (holder) sockets.push(new THREE.Matrix4().multiplyMatrices(holder.matrixWorld, socket));
    }
    clip.reach = { points, sockets };
  }

  pose(move, clip, phase) {
    const base = move === movements[0] ? this.relaxed : this.bind;
    this.bones.forEach((bone, i) => {
      // Leave eyelids in their relaxed position on body-only animations.
      const ref = /_U(lash|lid)/.test(bone.name) ? this.relaxed[i] : base[i];
      bone.position.copy(ref.position);
      bone.quaternion.copy(ref.quaternion);
    });
    if (clip) {
      const frame = (move.at ?? phase) * clip.duration, last = clip.frames - 1;
      const a = Math.min(last, Math.floor(frame)), b = frame > last ? 0 : Math.ceil(frame);
      const t = frame > last ? THREE.MathUtils.smoothstep(frame, last, clip.duration) : frame - a;
      const q = new THREE.Quaternion(), p = new THREE.Vector3();
      for (const { bone, rotations, positions } of clip.channels) {
        bone.quaternion.fromArray(rotations, a * 4).slerp(q.fromArray(rotations, b * 4), t);
        bone.position.fromArray(positions, a * 3).lerp(p.fromArray(positions, b * 3), t);
      }
    }
    // Expression clips include a default spine and head. Only the face
    // channels survived loading, so the current motion keeps its posture.
    const expression = this.clips.get(faceKey(this.expression));
    if (expression) for (const { bone, rotations, positions } of expression.channels) {
      bone.quaternion.fromArray(rotations);
      bone.position.fromArray(positions);
    }
  }

  apply(move, clip, phase, blend) {
    this.pose(move, clip, phase);
    if (blend < 1) {
      this.bones.forEach((b, i) => {
        b.quaternion.slerp(this.previous[i].quaternion, 1 - blend);
        b.position.lerp(this.previous[i].position, 1 - blend);
      });
    } else this.previous = null;
    this.bones[0].updateMatrixWorld();
    this.named.C_Head_a.getWorldPosition(this.model.head);
    const span = this.model.info.quadruped ? (this.model.high.z - this.model.low.z) * 0.58
      : (move.width || 0) * this.model.height;
    const width = Math.max(this.width, span);
    this.model.width = blend < 1 ? THREE.MathUtils.lerp(this.previousWidth, width, blend) : width;
  }
}
