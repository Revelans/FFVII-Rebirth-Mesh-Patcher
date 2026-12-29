// Portraits: the pictures on the tiles, drawn once per mod and kept by the app.
//
// This runs in a worker where the browser allows it (portrait-worker.js), so a
// library full of costumes can be drawn while the stage stays smooth.

import * as THREE from '../vendor/three/three.module.min.js';
import { load } from './loader.js';
import { makeShared, prepare } from './materials.js';
import { studio, lamps } from './backdrop.js';
import { stand, bust } from './stance.js';

const FOV = 20;

const canvas = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
};

const toBlob = (c, type, quality) => (c.convertToBlob
  ? c.convertToBlob({ type, quality })
  : new Promise((done) => { c.toBlob(done, type, quality); }));

export class Painter {
  constructor() {
    this.canvas = canvas(8, 8);
    const r = this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: true, alpha: true, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: true,
    });
    r.setClearColor(0x000000, 0);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.16;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.shared = makeShared();
    this.shared.uLife.value = 0;
    this.scene = new THREE.Scene();
    this.scene.environment = studio(r);
    this.scene.environmentIntensity = 1.08;
    lamps(this.scene, { shadows: 1024 });
    this.turn = new THREE.Group();
    this.scene.add(this.turn);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 60);
    this.before = Promise.resolve();
  }

  // Loads as many as it is asked for, and draws them one after the other.
  async draw(job) {
    const model = await load(job.id, job.pid, { largest: job.largest || 512, shared: this.shared });
    const mine = this.before.then(() => this.shoot(model, job));
    this.before = mine.catch(() => {});
    return mine;
  }

  // Twice the size it will be shown at, then scaled down: hair is drawn as
  // thousands of cut-out strands and falls apart without it.
  async shoot(model, { w, h, look = 'tile', yaw = -0.34 }) {
    try {
      stand(model);
      this.turn.add(model.group);
      this.turn.rotation.y = model.info.person ? yaw : 0;
      const card = look === 'card';
      const over = Math.max(w, h) > 800 ? 1.5 : 2;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(Math.round(w * over), Math.round(h * over), false);
      const [low, high, x] = bust(model);
      const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
      const tall = (high - low) / 2 * (card ? 1.05 : 1);
      const wide = model.info.person ? 0 : model.width / 2 * 1.08;
      const away = Math.max(tall, wide / (w / h)) / half + 0.25;
      const y = (low + high) / 2;
      this.camera.aspect = w / h;
      this.camera.position.set(x, y + away * 0.02, away);
      this.camera.lookAt(x, y, 0);
      this.camera.updateProjectionMatrix();
      await prepare(this.renderer, model, this.camera, this.scene);
      this.renderer.render(this.scene, this.camera);

      const out = canvas(w, h), pen = out.getContext('2d');
      if (card) backdrop(pen, w, h);
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(this.canvas, 0, 0, w, h);
      if (card) vignette(pen, w, h);
      return await toBlob(out, card ? 'image/png' : 'image/webp', 0.9);
    } finally {
      this.turn.clear();
      model.dispose();
      this.renderer.renderLists.dispose();
    }
  }
}

// What a picture made for the Dresscode menu stands in front of.
function backdrop(pen, w, h) {
  const g = pen.createRadialGradient(w * 0.5, h * 0.36, 0, w * 0.5, h * 0.42, h * 0.86);
  g.addColorStop(0, '#2b6a62');
  g.addColorStop(0.45, '#123a39');
  g.addColorStop(1, '#040d0f');
  pen.fillStyle = g;
  pen.fillRect(0, 0, w, h);
  pen.globalCompositeOperation = 'lighter';
  pen.filter = `blur(${Math.round(w / 90)}px)`;
  for (let i = 0; i < 9; i++) {
    const y = h * (0.12 + i * 0.075);
    pen.strokeStyle = `rgba(${i % 3 ? '70,210,170' : '60,150,200'},${0.05 + (i % 4) * 0.025})`;
    pen.lineWidth = h * (0.004 + (i % 3) * 0.004);
    pen.beginPath();
    pen.moveTo(-20, y + h * 0.10);
    pen.bezierCurveTo(w * 0.3, y - h * 0.16, w * 0.65, y + h * 0.18, w + 20, y - h * 0.05);
    pen.stroke();
  }
  pen.filter = 'none';
  pen.globalCompositeOperation = 'source-over';
}

function vignette(pen, w, h) {
  const g = pen.createLinearGradient(0, h * 0.72, 0, h);
  g.addColorStop(0, 'rgba(3,10,12,0)');
  g.addColorStop(1, 'rgba(3,10,12,0.72)');
  pen.fillStyle = g;
  pen.fillRect(0, h * 0.7, w, h * 0.3);
}
