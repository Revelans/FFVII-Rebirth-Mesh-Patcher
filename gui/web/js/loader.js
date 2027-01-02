// A model and its textures, from the app to the graphics card.

import * as THREE from '../vendor/three/three.module.min.js';
import { block } from './api.js';
import { surface, shadowOf } from './materials.js';

const COMPRESSED = {
  bc1: THREE.RGBA_S3TC_DXT1_Format,
  bc2: THREE.RGBA_S3TC_DXT3_Format,
  bc3: THREE.RGBA_S3TC_DXT5_Format,
  bc4: THREE.RED_RGTC1_Format,
  bc5: THREE.RED_GREEN_RGTC2_Format,
  bc6h: THREE.RGB_BPTC_UNSIGNED_Format,
  bc7: THREE.RGBA_BPTC_Format,
};

const LOOSE = {
  rgba8: [THREE.RGBAFormat, THREE.UnsignedByteType, Uint8Array],
  r8: [THREE.RedFormat, THREE.UnsignedByteType, Uint8Array],
  rgba16f: [THREE.RGBAFormat, THREE.HalfFloatType, Uint16Array],
};

export async function texture(args, { srgb = false, sharp = 8 } = {}, signal) {
  const info = await block('texture', args, signal);
  const [, , Type] = LOOSE[info.format] || [0, 0, Uint8Array];
  const mips = info.mips.map(([width, height], k) => (
    { data: info.view(`mip${k}`, Type), width, height }));
  // A compressed texture has to start on a whole block.
  while (COMPRESSED[info.format] && mips.length > 1
         && (mips[0].width % 4 || mips[0].height % 4)) mips.shift();
  const { width, height } = mips[0], { buffer } = mips[0].data;
  let t;
  if (COMPRESSED[info.format]) {
    t = new THREE.CompressedTexture(mips, width, height, COMPRESSED[info.format]);
  } else {
    const [format, type] = LOOSE[info.format];
    t = new THREE.DataTexture(mips[0].data, width, height, format, type);
    if (mips.length > 1) t.mipmaps = mips;
    else t.generateMipmaps = true;
    t.unpackAlignment = 1;
  }
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.coverage = info.coverage;
  t.graded = info.graded;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mips.length > 1 || t.generateMipmaps
    ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.anisotropy = sharp;
  t.flipY = false;
  if (srgb && info.format !== 'bc6h' && info.format !== 'rgba16f') {
    t.colorSpace = THREE.SRGBColorSpace;
  }
  t.needsUpdate = true;
  t.onUpdate = () => {
    t.onUpdate = null;
    t.mipmaps = [];
    if (t.isDataTexture) t.image.data = null;
    release(buffer);
  };
  return t;
}

// Once the graphics card has something, the copy here is let go, and at once: a
// costume's pictures come to hundreds of megabytes, and while a library is
// being drawn the browser would let them pile up. Nobody needs them back,
// because when the card loses its own the page starts over (see stage.js).
function release(buffer) { buffer.transfer?.(0); }

const COLOURED = new Set(['color', 'iris', 'sclera', 'emissive']);
const SECOND = new Set(['wide', 'bent']);

// One model on show: a group of meshes, one per part, all drawing from the same
// buffers so that a part can be hidden without touching the others.
export class Model {
  constructor(info, shared) {
    this.info = info;
    this.shared = shared;
    this.group = new THREE.Group();
    this.textures = [];
    this.materials = [];
    this.meshes = [];
    const at = {
      position: new THREE.BufferAttribute(info.view('position', Float32Array), 3),
      normal: new THREE.BufferAttribute(info.view('normal', Int16Array), 4, true),
      tangent: new THREE.BufferAttribute(info.view('tangent', Int8Array), 4, true),
      alive: new THREE.BufferAttribute(info.view('alive', Uint8Array), 4, true),
    };
    if (info.rig) {
      at.skinIndex = new THREE.BufferAttribute(info.view('skinIndex', Uint8Array), 4);
      at.skinWeight = new THREE.BufferAttribute(info.view('skinWeight', Uint8Array), 4, true);
      const bones = [];
      for (const [name, parent, bind] of info.rig) {
        const bone = new THREE.Bone();
        bone.name = name;
        new THREE.Matrix4().fromArray(bind).decompose(bone.position, bone.quaternion, bone.scale);
        if (parent >= 0) bones[parent].add(bone);
        bones.push(bone);
      }
      bones[0].updateMatrixWorld();
      this.skeleton = new THREE.Skeleton(bones);
    }
    for (const k of ['uv', 'uv1', 'uv2']) {
      if (!info.at[k]) continue;
      at[k] = new THREE.Float16BufferAttribute([], 2);
      at[k].array = info.view(k, Uint16Array);
      at[k].count = info.vertices;
    }
    this.attributes = at;
    this.index = new THREE.BufferAttribute(info.view('index', Uint32Array), 1);
    const all = [...Object.values(at), this.index], { buffer } = this.index.array;
    let left = all.length;
    for (const a of all) {
      a.onUpload(() => {
        // Only the live costume needs CPU data for raycasting a posed model.
        if (this.pickable && a === this.index) a.array = this.triangles;
        else if (this.pickable && [at.position, at.skinIndex, at.skinWeight].includes(a)) a.array = a.array.slice();
        else a.array = null;
        left -= 1;
        if (!left) release(buffer);
      });
    }
    delete info.view;
    if (info.marks?.head) this.head = new THREE.Vector3(...info.marks.head);
    this.low = new THREE.Vector3(...info.low);
    this.high = new THREE.Vector3(...info.high);
    this.sphere = new THREE.Sphere();
    new THREE.Box3(this.low, this.high).getBoundingSphere(this.sphere);
    this.sphere.radius += this.skeleton ? 0.65 : 0.2;
  }

  // Materials are finished before anything is drawn, so a model never shows up
  // grey and fills in afterwards.
  // Each picture is handed to `take` as it arrives, which may take its time.
  async dress(id, largest, signal, take) {
    const { info } = this;
    const wanted = new Map();
    const used = new Set(info.parts.map((p) => p.material));
    const want = (role, pid) => {
      const srgb = COLOURED.has(role), channel = SECOND.has(role) && this.attributes.uv1 ? 1 : 0;
      return { key: `${pid}:${srgb}:${channel}`, pid, srgb, channel };
    };
    info.materials.forEach((spec, i) => {
      if (!used.has(i)) return;
      for (const [role, pid] of Object.entries(spec.textures)) {
        const w = want(role, pid);
        if (!wanted.has(w.key)) wanted.set(w.key, w);
      }
    });
    const got = new Map();
    await Promise.all([...wanted].map(async ([key, { pid, srgb, channel }]) => {
      try {
        const t = await texture({ id, pid, max: largest }, { srgb }, signal);
        t.channel = channel;
        this.textures.push(t);
        await take?.(t);
        got.set(key, t);
      } catch (e) {
        if (signal?.aborted) throw e;      // else: that one map is simply missing
      }
    }));
    info.materials.forEach((spec, i) => {
      if (!used.has(i)) return;
      const maps = {};
      for (const [role, pid] of Object.entries(spec.textures)) {
        maps[role] = got.get(want(role, pid).key);
      }
      const parts = info.parts.filter((p) => p.material === i);
      if (parts.some((p) => p.fades)) {
        // The stage draws these pieces separately at their saved levels.
        delete maps.coverage;
      } else if (spec.coverageSurface && maps.coverage?.coverage) {
        for (const part of parts) part.opacity = maps.coverage.coverage;
        delete maps.coverage;
      }
      this.materials[i] = surface(spec, maps, this.shared, {
        paired: parts.every((p) => p.paired),
        fine: !!this.attributes.uv2,
        head: this.head,
      });
    });
    const blank = surface({ kind: 'plain' }, {}, this.shared);
    this.materials.push(blank);

    info.parts.forEach((part) => {
      const g = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(this.attributes)) g.setAttribute(k, v);
      g.setIndex(this.index);
      g.setDrawRange(part.start, part.count);
      g.boundingSphere = this.sphere;
      const material = this.materials[part.material] || blank;
      const mesh = this.skeleton ? new THREE.SkinnedMesh(g, material) : new THREE.Mesh(g, material);
      if (this.skeleton) {
        mesh.bindMode = THREE.DetachedBindMode;
        mesh.bind(this.skeleton, new THREE.Matrix4());
        mesh.boundingSphere = this.sphere;
      }
      mesh.castShadow = !material.transparent;
      mesh.receiveShadow = true;
      mesh.customDepthMaterial = shadowOf(material, this.shared);
      mesh.visible = !part.off;
      mesh.renderOrder = material.transparent ? 2 : 0;
      this.meshes.push(mesh);
      this.group.add(mesh);
    });
    return this;
  }

  dispose() {
    this.weapon?.dispose();
    this.skeleton?.dispose();
    for (const m of this.meshes) {
      for (const child of m.fades?.values() || []) child.disposePiece();
      if (m.original) m.material.dispose();
      m.geometry.dispose();
      m.customDepthMaterial.dispose();
    }
    for (const m of this.materials) m?.dispose();
    for (const t of this.textures) t.dispose();
    this.group.removeFromParent();
  }
}

export async function load(id, pid, { largest = 2048, shared, signal, take, motion = false } = {}) {
  const info = await block('model', motion ? { id, pid, motion: 1 } : { id, pid }, signal);
  const model = new Model(info, shared);
  if (motion && id) {
    model.pickable = true;
    model.triangles = model.index.array.slice();
  }
  model.id = id;
  model.pid = pid;
  try {
    return await model.dress(id, largest, signal, take);
  } catch (e) {
    model.dispose();
    throw e;
  }
}
