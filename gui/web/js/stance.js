// How a model stands: on its feet if it is a person, held upright if it is a
// weapon. Shared by the stage and by the portraits, so both agree.

import * as THREE from '../vendor/three/three.module.min.js';

// Places model.group and says how much room it takes (model.height, .width).
export function stand(model) {
  const g = model.group;
  const size = new THREE.Vector3().subVectors(model.high, model.low);
  const middle = new THREE.Vector3().addVectors(model.high, model.low).multiplyScalar(0.5);
  g.position.set(0, 0, 0);
  g.rotation.set(0, 0, 0);
  if (model.info.person) {
    const floor = Math.max(model.low.y, -0.02);
    g.position.set(-middle.x * 0.6, -floor, -middle.z * 0.6);
    model.height = model.high.y - floor;
    model.width = size.x;
    return model;
  }
  // A weapon has no feet: a little off the floor, tilted the way one would be
  // on a stand.
  const q = new THREE.Quaternion();
  let long = size.y, wide = Math.max(size.x, size.z);
  if (size.z > size.y && size.z >= size.x) {
    q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    long = size.z; wide = Math.max(size.x, size.y);
  } else if (size.x > size.y) {
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    long = size.x; wide = Math.max(size.y, size.z);
  }
  // Long and thin things lean; a shuriken or a glove looks right as it is.
  const lean = Math.min(1, Math.max(0, long / Math.max(wide, 0.01) - 1.4)) * 0.22;
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -lean));
  g.quaternion.copy(q);
  g.position.copy(middle.negate().applyQuaternion(q));
  model.height = long * 0.98 + wide * lean;
  model.width = wide + long * lean;
  g.position.y += model.height / 2 + 0.12;
  model.height += 0.24;
  return model;
}

// The stretch of a model a portrait shows, as [bottom, top, middle x]: head to
// thigh for a person, all of anything else.
export function bust(model) {
  const { marks = {}, person } = model.info;
  const lift = model.group.position;
  if (person && marks.head && marks.hips) {
    const top = model.height + 0.045;
    const low = marks.hips[1] + lift.y - 0.34;
    return [Math.max(low, 0), top, marks.chest ? (marks.chest[0] + lift.x) * 0.7 : 0];
  }
  return [model.info.person ? -0.03 : 0.08, model.height + 0.02, 0];
}
