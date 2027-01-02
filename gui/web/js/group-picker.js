import * as THREE from '../vendor/three/three.module.min.js';
import { h, swap } from './dom.js';

// Rasterize only the dragged rectangle, once on release. Keep the closest
// triangle at each pixel, so a box over a sleeve doesn't grab the back too.
// The same model and skinning data as Stage.pickPart are used here.
function boxHits(stage, model, x, y, u, v) {
  const rect = stage.canvas.getBoundingClientRect();
  const left = Math.floor(Math.max(rect.left, Math.min(x, u)));
  const top = Math.floor(Math.max(rect.top, Math.min(y, v)));
  const w = Math.max(1, Math.ceil(Math.min(rect.right, Math.max(x, u))) - left);
  const height = Math.max(1, Math.ceil(Math.min(rect.bottom, Math.max(y, v))) - top);
  const depth = new Float32Array(w * height).fill(Infinity);
  const owner = new Uint32Array(depth.length), face = new Uint32Array(depth.length);
  const draws = [null];
  const points = new Float32Array(model.attributes.position.count * 3).fill(NaN);
  const point = new THREE.Vector3();
  function draw(mesh, index, piece) {
    if (!mesh.visible) return;
    const id = draws.push({ index, piece }) - 1;
    const g = mesh.geometry, src = g.index.array;
    const start = g.drawRange.start, end = Math.min(src.length, start + g.drawRange.count);
    // Fade draws share their parent's positions and skeleton.
    function project(k) {
      const i = 3 * k;
      if (Number.isNaN(points[i])) {
        mesh.getVertexPosition(k, point).applyMatrix4(mesh.matrixWorld).project(stage.camera);
        points[i] = (point.x + 1) * rect.width / 2 + rect.left - left - 0.5;
        points[i+1] = (1 - point.y) * rect.height / 2 + rect.top - top - 0.5;
        points[i+2] = point.z;
      }
      return i;
    }
    for (let t = start; t < end; t += 3) {
      if (src[t] === src[t+1]) continue;
      const a = project(src[t]), b = project(src[t+1]), c = project(src[t+2]);
      const ax = points[a], ay = points[a+1], bx = points[b], by = points[b+1], cx = points[c], cy = points[c+1];
      const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(w-1, Math.floor(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(height-1, Math.floor(Math.max(ay, by, cy)));
      if (x0 > x1 || y0 > y1) continue;
      const area = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
      if (!area || (area > 0 && mesh.material.side === THREE.FrontSide)
          || (area < 0 && mesh.material.side === THREE.BackSide)) continue;
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
        const s = ((i-ax)*(cy-ay) - (j-ay)*(cx-ax)) / area;
        const r = ((j-ay)*(bx-ax) - (i-ax)*(by-ay)) / area;
        if (s < 0 || r < 0 || s+r > 1) continue;
        const z = (1-s-r)*points[a+2] + s*points[b+2] + r*points[c+2], k = j*w+i;
        if (z < -1 || z > 1 || z >= depth[k]) continue;
        depth[k] = z;
        owner[k] = id;
        face[k] = (t-start)/3;
      }
    }
  }
  model.meshes.forEach((mesh, i) => {
    if (!mesh.visible) return;
    draw(mesh, i);
    for (const [piece, child] of mesh.fades || []) draw(child, i, piece);
  });
  const found = new Map();
  for (let k = 0; k < owner.length; k++) {
    const item = draws[owner[k]];
    if (!item) continue;
    if (!found.has(item)) found.set(item, new Set());
    found.get(item).add(face[k]);
  }
  return [...found].map(([item, triangles]) => ({ ...item, triangles }));
}

// One selection per model. Null represents a whole section, otherwise a set
// contains the original piece records used by the parts editor.
export function groupPicker(stage, model, parts, split, changed) {
  const history = [], future = [], cache = new Map(), known = new Map();
  let items = new Map(), tool = 'Click', pending = 0, active = true, queue = Promise.resolve();
  const hint = h('small', { role: 'status' });
  const tools = h('div', { class: 'either group-tools' });
  const undo = h('button', { class: 'link', onclick: () => { future.push(items); items = history.pop(); render(); } }, 'Undo pick');
  const redo = h('button', { class: 'link', onclick: () => { history.push(items); items = future.pop(); render(); } }, 'Redo pick');
  const clear = h('button', { class: 'link', onclick: () => commit(new Map()) }, 'Clear');
  const count = h('b', {});
  const section = h('select', { 'aria-label': 'Selection part' },
    parts.map((p, i) => h('option', { value: i }, (i + 1) + ' · ' + p.slot)));
  const scope = h('select', { 'aria-label': 'Limit model picking to' },
    h('option', { value: '' }, 'Pick across all parts'),
    parts.map((p, i) => h('option', { value: i }, 'Only ' + (i + 1) + ' · ' + p.slot)));
  const pieces = h('div', { class: 'group-pieces' });
  const list = h('details', {}, h('summary', {}, 'Select from list'), section,
    h('div', { class: 'piece-bar' }, ...['All', 'Invert', 'None'].map(action =>
      h('button', { class: 'link', onclick: () => selectPart(action) }, action))), pieces);
  const summary = h('div', { class: 'selection-summary' });
  const panel = h('div', { class: 'group-picker' }, tools, hint, scope,
    h('div', { class: 'piece-bar' }, count, undo, redo, clear), summary, list);
  const info = i => {
    if (!cache.has(i)) cache.set(i, Promise.resolve(split(i)).then(groups => {
      if (!groups?.length) throw new Error('Could not split this part.');
      known.set(i, groups);
      return groups;
    }).catch(e => { cache.delete(i); throw e; }));
    return cache.get(i);
  };
  const commit = next => {
    future.length = 0;
    history.push(items);
    if (history.length > 40) history.shift();
    items = next;
    if (!pending) render();
  };
  function run(work) {
    pending++;
    if (pending === 1) render();
    queue = queue.then(async () => {
      if (!active) return;
      let error;
      try { await work(); } catch (e) { error = e.message; }
      pending--;
      if (!active) return;
      if (!pending) render();
      if (error) hint.textContent = error;
    });
  }
  function assign(next, i, set, groups) {
    if (!set.size) next.delete(i);
    else next.set(i, set.size === groups.length ? null : set);
  }
  function selected(i, groups) {
    return new Set(items.get(i) === null ? groups : items.get(i));
  }
  function selectPart(action) {
    const i = Number(section.value);
    run(async () => {
      const next = new Map(items);
      if (action === 'None') next.delete(i);
      else if (action === 'All') { await info(i); next.set(i, null); }
      else {
        const groups = await info(i), old = selected(i, groups);
        assign(next, i, new Set(groups.filter(g => !old.has(g))), groups);
      }
      if (active) commit(next);
    });
  }
  function apply(hits, mode) {
    if (!hits.length) { hint.textContent = 'Aim at a visible surface.'; return; }
    run(async () => {
      const next = new Map(items);
      for (const hit of hits) {
        const i = hit.index, groups = await info(i);
        if (!active) return;
        const set = new Set(next.get(i) === null ? groups : next.get(i));
        const triangles = hit.triangles;
        const touched = hit.range || (hit.piece ? [hit.piece] : groups.filter(g => {
          for (let j = 0; j < g.runs.length; j += 2) {
            if (!triangles) {
              if (hit.triangle >= g.runs[j] && hit.triangle < g.runs[j+1]) return true;
            } else {
              for (let t = g.runs[j]; t < g.runs[j+1]; t++) if (triangles.has(t)) return true;
            }
          }
          return false;
        }));
        for (const g of touched) {
          if (mode === 'Box −' || (mode === 'Click' && set.has(g))) set.delete(g);
          else set.add(g);
        }
        assign(next, i, set, groups);
        section.value = i;
      }
      commit(next);
    });
  }
  function pickHits(hits) {
    const allowed = hits.filter(hit => scope.value === '' || Number(scope.value) === hit.index);
    if (hits.length && !allowed.length) {
      hint.textContent = 'Outside the selected part. Change the filter to pick other parts.';
      return;
    }
    apply(allowed, tool);
  }
  const pick = hit => pickHits(hit ? [hit] : []);
  for (const name of ['Click', 'Box +', 'Box −']) {
    tools.append(h('button', { onclick: () => { tool = name; render(); } }, name));
  }
  async function drawList() {
    if (!list.open) return;
    const i = Number(section.value);
    if (!known.has(i)) { delete pieces.dataset.index; swap(pieces, 'Finding pieces…'); }
    let groups;
    try { groups = await info(i); } catch (e) {
      if (i === Number(section.value)) swap(pieces, e.message);
      return;
    }
    if (!active || i !== Number(section.value)) return;
    const set = selected(i, groups);
    if (pieces.dataset.index !== section.value) {
      pieces.dataset.index = section.value;
      let last;
      swap(pieces, groups.map((g, k) => h('label', {
        title: 'Shift-click to select a range',
        onpointerenter: () => stage.point(i, g), onpointerleave: () => stage.point(-1),
      }, h('input', { type: 'checkbox', onclick: e => {
        const from = e.shiftKey && last != null ? last : k;
        const range = groups.slice(Math.min(from, k), Math.max(from, k)+1);
        last = k;
        stage.point(-1);
        apply([{ index: i, range }], e.target.checked ? 'Box +' : 'Box −');
      } }), 'Piece ' + (k+1))));
      pieces.scrollTop = 0;
    }
    groups.forEach((g, k) => { pieces.children[k].firstChild.checked = set.has(g); });
  }
  section.onchange = list.ontoggle = drawList;
  scope.onchange = () => {
    if (scope.value !== '') section.value = scope.value;
    render();
  };
  const total = () => [...items].reduce((sum, [i, group]) => sum + (group?.size || known.get(i).length), 0);
  function render() {
    pick.box = tool === 'Click' ? null : (...rect) => pickHits(boxHits(stage, model, ...rect));
    for (const b of tools.children) {
      b.classList.toggle('on', b.textContent === tool);
      b.setAttribute('aria-pressed', String(b.textContent === tool));
    }
    undo.disabled = pending || !history.length;
    redo.disabled = pending || !future.length;
    summary.inert = !!pending;
    clear.disabled = pending || !items.size;
    list.inert = !!pending;
    hint.textContent = pending ? 'Finding pieces…' : pick.box
      ? 'Drag over visible pieces. Alt-drag to rotate.' : 'Click to add or remove pieces. Drag to rotate.';
    count.textContent = total() + ' selected';
    swap(summary, [...items].map(([i, groups]) => h('button', {
      title: 'Remove ' + parts[i].slot + ' from selection',
      onclick: () => { const next = new Map(items); next.delete(i); commit(next); },
    }, parts[i].slot + ' · ' + (groups?.size ?? 'All') + ' ×')));
    drawList();
    changed(items, !!pending);
  }
  return { panel, pick, render, get items() { return items; }, get count() { return total(); },
    data() {
      const out = {};
      for (const [i, values] of items) {
        if (values === null) out[i] = null;
        else {
          const groups = known.get(i);
          out[i] = groups.flatMap((g, k) => values.has(g) ? [k] : []);
        }
      }
      return out;
    },
    dispose() { active = false; stage.point(-1); stage.markGroup([]); },
  };
}
