import * as THREE from '../vendor/three/three.module.min.js';
import { block, get } from './api.js';
import { h, icon, swap } from './dom.js';
import { highlight } from './materials.js';
import { wardrobe } from './wardrobe.js';
import { groupPicker } from './group-picker.js';
import { ask } from './sheet.js';
import { Model, load as loadModel } from './loader.js';

const option = (value, text) => h('option', { value }, text);
const countPieces = n => n === 1 ? '1 piece' : n + ' pieces';
const select = label => h('select', { 'aria-label': label });
const field = (label, control) => h('label', { class: 'field' }, h('span', {}, label), control);
// Keep the original slot in the tooltip for authors and use readable names
// in the picker. Numeric prefixes in the lists still disambiguate duplicates.
function partName(slot) {
  return slot.replace(/^(?:MI_|PC\d+_\d+_)/i, '').replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').trim() || slot;
}

const joints = {
  C_Head_a: 'Head', C_Neck_a: 'Neck', C_Spine_d: 'Chest', C_Spine_b: 'Waist', C_Hip_a: 'Hips',
  L_UpperArm_a: 'Left shoulder', R_UpperArm_a: 'Right shoulder', L_Hand_a: 'Left hand', R_Hand_a: 'Right hand',
  L_Foot_a: 'Left foot', R_Foot_a: 'Right foot',
};

// The recipient drives the added section in every pose. Only its own buffers
// and material belong to the temporary model, never the recipient's skeleton.
async function borrow(stage, target, args, signal) {
  const info = await block('transplant', args, signal, !!args.selection);
  signal.throwIfAborted();
  const part = new Model(info, stage.shared);
  try {
    const at = part.attributes;
    const map = info.rig.map(([name]) => target.skeleton.bones.findIndex(b => b.name === name));
    const ids = at.skinIndex.array;
    for (let i = 0; i < ids.length; i++) {
      const index = map[ids[i]];
      if (index < 0 && at.skinWeight.array[i]) throw new Error('Choose a fixed attachment for this part.');
      ids[i] = Math.max(0, index);
    }
    await part.dress(args.donor, 2048, signal);
    signal.throwIfAborted();
    for (const mesh of part.meshes) {
      mesh.skeleton = target.skeleton;
      mesh.frustumCulled = false;
    }
    // Keep the original attribute arrays untouched. Rebuild from them on
    // every adjustment so moving a slider back introduces no drift.
    const original = ['position', 'normal', 'tangent'].map(key => {
      const source = at[key];
      const buffer = source.clone().setUsage(THREE.DynamicDrawUsage);
      for (const mesh of part.meshes) mesh.geometry.setAttribute(key, buffer);
      return { source, buffer };
    });
    const pivot = new THREE.Vector3(...info.pivot);
    const v = new THREE.Vector3();
    part.place = values => {
      const [x, y, z, pitch, yaw, roll, scale] = values;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...[pitch, yaw, roll].map(THREE.MathUtils.degToRad)));
      const shift = new THREE.Vector3(x, y, z).multiplyScalar(0.01).add(pivot);
      const matrix = new THREE.Matrix4().compose(shift, q, v.setScalar(scale / 100))
        .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
      for (const { source, buffer } of original) {
        for (let i = 0; i < source.count; i++) {
          v.fromBufferAttribute(source, i);
          if (source === at.position) v.applyMatrix4(matrix);
          else v.applyQuaternion(q);
          buffer.setXYZ(i, v.x, v.y, v.z);
        }
        buffer.needsUpdate = true;
      }
      part.matrix = matrix.toArray();
    };
    return part;
  } catch (error) {
    part.dispose();
    throw error;
  }
}

export function transplant(app, mod) {
  const stage = app.stage, target = stage.model, pid = mod.models[app.which]?.pid;
  if (!target || target.id !== mod.id || target.pid !== pid) return app.toast('Wait for the model to load.', true);
  const variants = (mod.variants || []).flatMap((v, i) => v.pid === pid
    ? [option(i, (i + 1) + ' · ' + v.name + (v.hint ? ' · ' + v.hint : ''))] : []);
  const dresscode = mod.format === 'dresscode';
  if ((dresscode && !variants.length) || !target.skeleton || !target.info.editable || mod.state === 'needs_fix' || app.state.old_game) {
    return app.toast('Choose a patched 1.005 outfit with a single built-in level of detail and Pose Studio support.', true);
  }
  const base = select('Receiving variant');
  swap(base, variants);
  const section = select('Donor part'), piece = select('Separate piece');
  const anchor = select('Attachment'), replace = select('Replace part');
  const supports = name => target.skeleton.bones.some(b => b.name === name);
  swap(anchor, option('', 'Follow body · clothing or skin'),
    Object.entries(joints).filter(([key]) => supports(key)).map(([key, label]) => option(key, 'Attach to ' + label)));
  const original = target.meshes.map(m => m.visible);
  swap(replace, option(-1, 'Add as a new part'), target.info.parts.map((p, i) =>
    option(i, 'Replace ' + (i + 1) + ' · ' + partName(target.info.materials[p.material]?.slot || 'Part'))));
  const label = h('input', { placeholder: 'New variant name', maxLength: 72, 'aria-label': 'New variant name' });
  const canUpdate = dresscode && !mod.origin;
  let direct = false;
  const installed = h('button', { title: mod.file, 'aria-pressed': 'false' }, 'Installed set');
  const separate = h('button', { class: 'on', 'aria-pressed': 'true' }, 'Separate copy');
  const destination = h('div', { class: 'either graft-destination', role: 'group', 'aria-label': 'Save variant to' },
    installed, separate);
  const save = h('button', { class: 'main', disabled: true }, icon('layers'), dresscode ? 'Save copy with variant' : 'Save costume copy');
  label.hidden = !dresscode;
  const status = h('p', { role: 'status' });
  const cue = h('div', { class: 'graft-cue', hidden: true });
  const guide = text => {
    cue.hidden = !text;
    if (text) swap(cue, icon('pick'), text);
  };
  const targetName = [mod.models[app.which].who, mod.models[app.which].label || mod.title].filter(Boolean).join(' · ');
  const progress = h('span', { class: 'graft-progress' });
  const steps = ['Costume', 'Pick', 'Fit', 'Save'].map((text, i) =>
    h('button', { onclick: () => goBack(i) }, h('span', {}, i + 1), text));
  progress.append(...steps);
  const toSave = h('button', { class: 'main', disabled: true }, 'Review & save', icon('right'));
  const toFit = h('button', { class: 'soft' }, icon('left'), 'Fit');
  const returnToPick = h('button', { class: 'link' }, icon('left'), 'Change selection');
  const help = h('p', { class: 'setup' });
  const compare = h('button', { class: 'link', disabled: true }, 'Show original');
  const place = h('button', { class: 'soft', hidden: true }, icon('pick'), 'Place on model');
  const reset = h('button', { class: 'link' }, 'Reset placement');
  let part, args, sourceRequest, request, hidden = false, busy = false;
  let removals, removalPicker;
  const slots = [];
  const repaint = () => {
    target.meshes.forEach((m, i) => {
      const apply = !!part && !hidden;
      const removed = apply ? removals?.items.get(i) : undefined;
      const cut = removed || null;
      if ((m.cut || cut) && m.cut !== cut) {
        const p = target.info.parts[i];
        const faded = new Map((p.fades || []).map(g => [g, g.opacity]));
        stage.setPart(i, original[i], p.opacity ?? 100, cut, faded);
      }
      m.visible = original[i] && (!apply || (removed !== null && i !== Number(replace.value)));
      if (target.twin) target.twin.children[i].visible = m.visible;
    });
    if (part) {
      part.group.visible = !hidden;
      if (part.twin) part.twin.visible = !hidden;
    }
    compare.textContent = hidden ? 'Show transplant' : 'Show original';
    compare.disabled = !part;
  };
  const validate = () => {
    const name = label.value.trim();
    const duplicate = dresscode && mod.variants.some(v => v.name.trim().toLowerCase() === name.toLowerCase());
    save.disabled = !part || (dresscode && !name) || duplicate || busy;
    toSave.disabled = !part || busy || replacing || !!stage.onPick;
    if (part && !review.hidden) status.textContent = duplicate ? 'That variant name is already taken.'
      : dresscode && !name ? 'Enter a name to save this variant.' : '';
    if (part && !fitting.hidden && !stage.onPick) status.textContent = '';
  };
  const chooseDestination = update => {
    direct = update;
    for (const button of [installed, separate]) {
      const active = button === (direct ? installed : separate);
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
    outcome.textContent = direct ? 'Close the game first. A backup will be kept.'
      : 'The game stays unchanged until you install the copy.';
    swap(save, icon('layers'), direct ? 'Add variant to installed set'
      : dresscode ? 'Save copy with variant' : 'Save costume copy');
    validate();
  };
  installed.onclick = () => chooseDestination(true);
  separate.onclick = () => chooseDestination(false);
  const position = () => {
    if (part) {
      hidden = false;
      repaint();
      part.place(slots.map(x => x.value));
    }
  };
  const control = (name, limit, initial = 0) => {
    const attrs = { min: initial ? 1 : -limit, max: limit, step: initial ? 1 : 0.1, value: initial };
    const slider = h('input', { ...attrs, type: 'range', 'aria-label': name });
    const number = h('input', { ...attrs, type: 'number', 'aria-label': name + ' value' });
    const slot = { value: initial, set(value = initial) {
      slot.value = Math.round(10 * Math.max(attrs.min, Math.min(limit, value))) / 10;
      number.value = slider.value = slot.value;
    } };
    slot.set();
    slots.push(slot);
    slider.oninput = () => { slot.set(slider.valueAsNumber); position(); };
    number.onfocus = () => number.select();
    number.oninput = () => {
      if (!number.value || !number.validity.valid) return;
      slot.value = slider.value = number.valueAsNumber;
      position();
    };
    number.onchange = () => { slot.set(Number.isFinite(number.valueAsNumber) ? number.valueAsNumber : slot.value); position(); };
    return h('div', { class: 'graft-axis' }, name, slider, number);
  };
  const offsets = [control('Right', 150), control('Up', 200), control('Front', 150)];
  const angles = [control('Pitch', 180), control('Turn', 180), control('Roll', 180)];
  const move = h('button', {}, 'Move (cm)'), rotate = h('button', {}, 'Rotate (°)');
  const translation = h('div', {}, offsets), rotation = h('div', {}, angles);
  const adjust = turn => {
    translation.hidden = turn;
    rotation.hidden = !turn;
    for (const b of [move, rotate]) {
      const on = b === (turn ? rotate : move);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };
  move.onclick = () => adjust(false);
  rotate.onclick = () => adjust(true);
  adjust(false);
  const locate = h('button', { class: 'link', 'aria-pressed': 'false' }, icon('eye'), 'Highlight');
  const outlines = [];
  function light(on) {
    for (const mesh of outlines.splice(0)) mesh.removeFromParent();
    if (part && on) {
      for (const mesh of part.meshes) {
        const overlay = mesh.clone(false);
        overlay.material = stage.pointing ||= highlight(stage.shared);
        overlay.castShadow = overlay.receiveShadow = false;
        overlay.renderOrder = 4;
        part.group.add(overlay);
        outlines.push(overlay);
      }
    }
    locate.setAttribute('aria-pressed', String(!!outlines.length));
    swap(locate, icon(on ? 'hide' : 'eye'), on ? 'Hide highlight' : 'Highlight');
  }
  locate.onclick = () => {
    if (hidden) { stopPlacing(); hidden = false; repaint(); }
    light(!outlines.length);
  };
  const controls = h('div', { hidden: true }, place, control('Scale %', 400, 100),
    h('div', { class: 'either graft-transform' }, move, rotate), translation, rotation,
    h('div', { class: 'graft-actions' }, locate, reset));
  let replacing = false;
  const stopPlacing = () => {
    if (removalPicker) {
      removalPicker.dispose();
      removalPicker = null;
      page(fitting);
      hidden = false;
      repaint();
    }
    if (replacing) {
      replacing = hidden = false;
      swap(pickTarget, icon('pick'), 'Pick part to replace');
      repaint();
    }
    stage.setPicker(null);
    swap(place, icon('pick'), 'Place on model');
    guide('');
    syncReplacement();
    validate();
  };
  const clear = () => {
    pickGroup.disabled = pickTarget.disabled = true;
    request?.abort();
    stopPlacing();
    light(false);
    part?.twin?.removeFromParent();
    part?.dispose();
    part = null;
    hidden = false;
    controls.hidden = true;
    repaint();
    validate();
  };
  const lifetime = new AbortController();
  let donor, source, groups = [], splitRequest, single = false, solo = false, triangle;
  const back = h('button', { class: 'link' }, icon('left'), 'Costumes');
  const sourceName = h('strong', {});
  const whole = h('button', {}, 'Whole part');
  const detail = h('button', {}, 'Single piece');
  const soloButton = h('button', { class: 'soft' }, 'Isolate');
  const pickHint = h('p', { class: 'setup' });
  let cluster, grouping = false, chosenGroup;
  const multi = h('button', {}, 'Group');
  const groupBox = h('div', { hidden: true });
  const fromList = h('details', { class: 'graft-list' }, h('summary', {}, 'Choose from list'), section, piece);
  const selectionName = h('strong', { class: 'graft-picked' });
  const basic = h('div', {}, pickHint, selectionName, fromList);
  const pickTools = h('div', {}, h('div', { class: 'either group-tools' }, whole, detail, multi),
    basic, groupBox);
  const next = h('button', { class: 'main' }, 'Try on', icon('right'));
  const picker = h('div', { hidden: true }, h('div', { class: 'graft-line' }, back, sourceName), pickTools);
  const chosen = h('strong', {});
  const pickTarget = h('button', { class: 'soft' }, icon('pick'), 'Pick part to replace');
  const pickGroup = h('button', { class: 'soft' }, 'Replace group');
  const removalPage = h('div', { hidden: true });
  const replacement = h('details', { class: 'graft-list' },
    h('summary', {}, 'Replace an existing part'), h('div', { class: 'group-actions' }, pickTarget, pickGroup), replace);
  const syncReplacement = () => {
    const summary = replacement.querySelector('summary');
    summary.textContent = replace.value === '-1' ? 'Replace an existing part' : replace.selectedOptions[0].textContent;
    summary.classList.toggle('active', replace.value !== '-1');
  };
  const fitting = h('div', { class: 'graft-fit', hidden: true },
    h('div', { class: 'graft-line' }, returnToPick, chosen), replacement,
    h('h4', {}, 'How it moves'), anchor, help, controls);
  const gallery = wardrobe(app, target, lifetime.signal, loadSource);
  const outcome = h('p', { class: 'setup' });
  const recap = h('div', { class: 'graft-recap' });
  const review = h('div', { hidden: true }, recap,
    variants.length > 1 && field('Base variant', base),
    dresscode && field('New variant name', label),
    canUpdate && [h('h4', {}, 'Save to'), destination], outcome);
  const box = h('div', { class: 'graft' }, gallery, picker, fitting, removalPage, review);
  const pickActions = h('div', { class: 'graft-footer' }, soloButton, next);
  const fitActions = h('div', { class: 'graft-footer' }, compare, toSave);
  const finish = h('div', { class: 'graft-footer' }, toFit, save);
  const removeActions = h('div', { class: 'graft-footer' });
  const pages = [gallery, picker, fitting, review];
  function page(active) {
    const step = active === removalPage ? 2 : pages.indexOf(active);
    for (const body of [...pages, removalPage]) body.hidden = active !== body;
    for (const [i, b] of steps.entries()) {
      b.disabled = i >= step || busy;
      b.classList.toggle('current', i === step);
      b.setAttribute('aria-current', i === step ? 'step' : 'false');
    }
    pickActions.hidden = active !== picker;
    fitActions.hidden = active !== fitting;
    finish.hidden = active !== review;
    removeActions.hidden = active !== removalPage;
    app.sheet.body.scrollTop = active === gallery ? scroll : 0;
    box.classList.toggle('inspecting', active === picker || active === removalPage);
    guide('');
    status.textContent = '';
    if (active === fitting) syncReplacement();
  }
  function goBack(step) {
    if (busy) return;
    if (removalPicker) stopPlacing();
    if (step === 0) back.click();
    if (step === 1) returnToPick.onclick();
    if (step === 2) toFit.onclick();
  }
  toFit.onclick = () => { page(fitting); validate(); };
  toSave.onclick = () => {
    if (!part || stage.onPick) return;
    hidden = false;
    light(false);
    repaint();
    page(review);
    swap(recap, h('small', {}, 'Receiving costume'), h('strong', {}, targetName),
      h('small', {}, 'Borrowed from ' + donor.title), h('strong', {}, chosen.textContent),
      replace.value !== '-1' && h('small', { class: 'graft-removed' },
        'Hiding ' + (removals ? countPieces(removals.count) : replace.selectedOptions[0].textContent.replace(/^Replace \d+ · /, ''))));
    chooseDestination(direct);
    if (dresscode) label.focus({ preventScroll: true });
  };
  label.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) save.click(); };
  let scroll = 0;
  const release = () => {
    sourceRequest?.abort();
    splitRequest?.abort();
    cluster?.dispose();
    cluster = null;
    stage.inspect(null);
    source?.dispose();
    source = null;
    previousView = null;
  };
  app.sheet.open({
    title: 'Transplant', about: mod.id, text: progress,
    body: [box], foot: [pickActions, fitActions, finish, removeActions, status],
    closed: () => { lifetime.abort(); cue.remove(); clear(); release(); app.sheet.preview = null; },
  });
  document.body.append(cue);
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]') || busy) return;
    if (e.target.matches('input[type=search]') && e.target.value) {
      e.stopPropagation();
      return;
    }
    e.stopPropagation();
    if (!review.hidden) toFit.click();
    else if (!picker.hidden) {
      if (solo) soloButton.click();
      else back.click();
    } else if (stage.onPick) stopPlacing();
    else if (!fitting.hidden) returnToPick.click();
    else app.sheet.close();
  }, { capture: true, signal: lifetime.signal });
  app.sheet.preview = () => { if (stage.model !== target) app.sheet.close(); };
  back.onclick = () => {
    clear();
    release();
    page(gallery);
    status.textContent = 'Fitting to ' + targetName;
  };
  // Frame just the selected triangles. Sections share the full costume's
  // vertex buffer, so its bounding box is too large for a small accessory.
  let previousView;
  function isolate(displays) {
    const bounds = new THREE.Box3(), point = new THREE.Vector3();
    for (const display of displays) {
      const { index, drawRange } = display.geometry;
      const end = Math.min(index.count, drawRange.start + drawRange.count);
      for (let k = drawRange.start; k < end; k++) {
        bounds.expandByPoint(point.fromBufferAttribute(source.attributes.position, index.getX(k)));
      }
    }
    if (bounds.isEmpty()) return;
    previousView ??= { ...stage.goal, at: stage.goal.at.clone(), viewName: stage.viewName };
    const size = bounds.getSize(point);
    const scale = 0.72 * Math.min(source.height / Math.max(size.y, 0.001),
      Math.max(source.width, source.height * stage.frame.w / stage.frame.h) / Math.max(size.x, size.z, 0.001));
    for (const display of displays) {
      display.scale.setScalar(scale);
      display.position.copy(bounds.getCenter(point)).multiplyScalar(-scale).sub(source.group.position);
      display.position.y += source.height / 2;
      display.frustumCulled = false;
    }
    stage.view('full');
  }
  const selectedName = () => section.selectedOptions[0].textContent.replace(/^\d+ · /, '')
    + (single ? ' · Piece ' + (Number(piece.value) + 1) : '');
  const mark = () => {
    basic.hidden = grouping && !solo;
    fromList.hidden = solo;
    groupBox.hidden = !grouping || solo;
    multi.classList.toggle('on', grouping);
    const i = Number(section.value);
    const selected = grouping ? cluster.items.size > 0 : section.value !== '' && (!single || Number(piece.value) >= 0);
    next.disabled = !selected;
    soloButton.disabled = !selected;
    solo = solo && selected;
    soloButton.textContent = solo ? 'Show costume' : 'Isolate selection';
    for (const b of [whole, detail, multi]) b.setAttribute('aria-pressed', String(b === (grouping ? multi : single ? detail : whole)));
    whole.classList.toggle('on', !grouping && !single);
    detail.classList.toggle('on', !grouping && single);
    piece.hidden = !single || !groups.length;
    guide(solo ? 'Selection only' : grouping ? 'Select a group' : single ? 'Click a piece' : 'Click a whole part');
    pickHint.textContent = solo ? 'Drag to inspect the selection.' : 'Drag to rotate · Scroll to zoom · Right-drag to pan';
    selectionName.hidden = !selected;
    if (selected) {
      selectionName.textContent = grouping ? countPieces(cluster.count) : selectedName();
      selectionName.title = grouping ? donor.title : section.selectedOptions[0].title;
    }
    source.meshes.forEach((mesh, index) => { mesh.visible = !solo && !source.info.parts[index].off; });
    stage.point(!grouping && selected ? i : -1, single && groups[Number(piece.value)]);
    const displays = stage.markGroup(grouping ? cluster.items : [], solo);
    if (solo) {
      if (!grouping) {
        stage.pointer.material = source.meshes[i].material;
        isolate([stage.pointer]);
      } else isolate(displays);
    }
    else if (previousView) {
      const { viewName, ...goal } = previousView;
      Object.assign(stage.goal, goal);
      stage.viewName = viewName;
      stage.onView?.(viewName);
      previousView = null;
    }
    stage.setPicker(solo ? null : grouping ? cluster.pick : pickSource);
    status.textContent = grouping || selected || !section.value ? ''
      : groups.length ? 'Choose a piece on the model or in the list.' : 'Looking for pieces…';
  };
  const resolvePiece = () => {
    const index = groups.findIndex(({ runs }) => {
      for (let j = 0; j < runs.length; j += 2) {
        if (triangle >= runs[j] && triangle < runs[j + 1]) return true;
      }
      return false;
    });
    piece.value = index < 0 && groups.length === 1 ? 0 : index;
    mark();
  };
  const split = async () => {
    splitRequest?.abort();
    groups = [];
    swap(piece, option(-1, 'Choose a piece'));
    mark();
    if (!single || !section.value) return;
    const { signal } = splitRequest = new AbortController();
    try {
      const result = await get('pieces', { id: donor.m.id, pid: donor.x.pid, section: section.value }, signal);
      if (signal.aborted) return;
      groups = result.groups;
      if (!groups.length) throw new Error('No separate pieces found. Choose Whole part.');
      piece.append(...groups.map((g, i) => option(i, 'Piece ' + (i+1) + ' of ' + groups.length + ' · ' + g.count + ' triangles')));
      resolvePiece();
    } catch (error) {
      if (!signal.aborted && single) status.textContent = error.message;
    }
  };
  function pickSource(hit) {
    if (!hit) { status.textContent = 'Click directly on the costume.'; return; }
    triangle = hit.triangle;
    if (section.value === String(hit.index) && groups.length) resolvePiece();
    else { section.value = hit.index; split(); }
  }
  multi.onclick = () => {
    splitRequest?.abort();
    grouping = true;
    solo = false;
    cluster.render();
  };
  whole.onclick = () => { grouping = false; splitRequest?.abort(); single = false; mark(); };
  detail.onclick = () => { grouping = false; single = true; if (groups.length) mark(); else split(); };
  soloButton.onclick = () => { solo = !solo; mark(); };
  piece.onchange = mark;
  section.onchange = () => { triangle = undefined; split(); };
  function showSource() {
    stage.inspect(source);
    pickTools.hidden = false;
    mark();
  }
  async function loadSource(entry) {
    scroll = app.sheet.body.scrollTop;
    if (entry !== donor) {
      previousFit = null;
      resetRemoval();
      replace.value = '-1';
      anchor.value = '';
      adjust(false);
      replacement.open = false;
    }
    donor = entry;
    const { m, x } = donor;
    const { signal } = sourceRequest = new AbortController();
    page(picker);
    sourceName.title = sourceName.textContent = donor.who + ' · ' + donor.title;
    fromList.open = false;
    pickTools.hidden = next.disabled = true;
    status.textContent = 'Loading the donor model…';
    try {
      const data = await get('parts', { id: m.id }, signal);
      if (signal.aborted) return;
      const mesh = data.meshes.find(v => v.pid === x.pid);
      if (!mesh?.split || mesh.issue) throw new Error(mesh?.issue || 'Choose a donor with one built-in level of detail.');
      const model = await app.portraits.after(loadModel(m.id, x.pid, { shared: stage.shared, motion: true, largest: 1024, signal }));
      if (signal.aborted || stage.model !== target) { model.dispose(); return; }
      source = model;
      const names = mesh.parts.map(p => ({ slot: partName(p.slot) }));
      swap(section, option('', 'Choose a part'), names.map((p, i) =>
        h('option', { value: i, title: mesh.parts[i].slot }, (i + 1) + ' · ' + p.slot)));
      swap(piece, option(-1, 'Choose a piece'));
      groups = [];
      triangle = undefined;
      single = solo = grouping = false;
      cluster = groupPicker(stage, source, names, async i =>
        (await get('pieces', { id: m.id, pid: x.pid, section: i }, signal)).groups,
      (items, pending) => {
        if (!grouping || picker.hidden) return;
        mark();
        if (pending) next.disabled = soloButton.disabled = true;
      });
      swap(groupBox, cluster.panel);
      previousView = null;
      showSource();
    } catch (error) { if (!signal.aborted) status.textContent = error.message; }
  }
  let previousFit;
  returnToPick.onclick = () => {
    if (part) previousFit = { key: JSON.stringify(args), values: slots.map(s => s.value) };
    solo = false;
    clear();
    page(picker);
    showSource();
  };
  next.onclick = () => {
    chosenGroup = grouping ? cluster.data() : undefined;
    if (lifetime.signal.aborted || picker.hidden) return;
    splitRequest?.abort();
    stage.markGroup([]);
    stage.setPicker(null);
    stage.inspect(null);
    chosen.textContent = grouping ? countPieces(cluster.count) : selectedName();
    chosen.title = donor.title + ' · ' + chosen.textContent;
    page(fitting);
    load();
  };
  const load = async (keepSize = false) => {
    clear();
    help.textContent = '';
    const { signal } = request = new AbortController();
    const { m, x } = donor;
    args = { id: mod.id, pid, donor: m.id, donor_stamp: m.stamp, source: x.pid,
      section: section.value, piece: single ? piece.value : -1, anchor: anchor.value, ...(chosenGroup && { selection: chosenGroup }) };
    status.textContent = 'Fitting selection…';
    try {
      const model = await borrow(stage, target, args, signal);
      if (signal.aborted || stage.model !== target) { model.dispose(); return; }
      if (removalPicker || replacing) stopPlacing();
      part = model;
      pickGroup.disabled = pickTarget.disabled = false;
      target.group.add(part.group);
      if (target.twin) stage.reflect(part, target.twin);
      controls.hidden = false;
      place.hidden = !anchor.value;
      help.textContent = anchor.value ? '' : 'For accessories, choose a joint to place them by hand.';
      if (model.info.fallback) help.textContent = 'Some joints follow a parent bone. Check the fit in motion.';
      if (model.info.required) help.textContent += ' Keep ' + model.info.required + ' installed.';
      if (previousFit?.key === JSON.stringify(args)) {
        slots.forEach((s, i) => s.set(previousFit.values[i]));
        position();
      } else {
        slots.forEach((slot, i) => { if (!keepSize || i < 3) slot.set(); });
        position();
      }
      previousFit = null;
      validate();
    } catch (error) { if (!signal.aborted) status.textContent = error.message; }
  };
  const resetRemoval = () => {
    removals = null;
    replace.querySelector('[value="-2"]')?.remove();
  };
  pickGroup.onclick = () => {
    stopPlacing();
    hidden = true;
    repaint();
    page(removalPage);
    guide('Pick original pieces to hide');
    const confirm = h('button', { class: 'main', onclick: () => {
      resetRemoval();
      removals = { items: new Map([...removalPicker.items].map(([i, set]) => [i, set && [...set]])),
        data: removalPicker.data(), count: removalPicker.count };
      replace.append(option(-2, 'Replace ' + countPieces(removals.count)));
      replace.value = -2;
      replacement.open = false;
      stopPlacing();
    } }, 'Replace selected');
    const cancel = h('button', { class: 'link', onclick: stopPlacing }, 'Cancel');
    const parts = target.info.parts.map(p => ({ slot: partName(target.info.materials[p.material]?.slot || 'Part') }));
    removalPicker = groupPicker(stage, target, parts, async i => {
      const { groups } = await get('pieces', { id: mod.id, pid, section: i }, lifetime.signal);
      const fades = target.info.parts[i].fades || [];
      return groups.map(g => fades.find(f => f.runs[0] === g.runs[0]) || g);
    }, (items, pending) => {
      stage.markGroup(items);
      confirm.disabled = pending || !items.size;
    });
    swap(removalPage, h('h4', {}, 'Replace on original'), removalPicker.panel);
    swap(removeActions, cancel, confirm);
    removalPicker.render();
    stage.setPicker(removalPicker.pick);
  };
  pickTarget.onclick = () => {
    if (replacing) { stopPlacing(); return; }
    stopPlacing();
    replacing = hidden = true;
    repaint();
    swap(pickTarget, icon('close'), 'Cancel');
    guide('Click the original part to hide it');
    toSave.disabled = true;
    stage.setPicker(hit => {
      if (!hit) return;
      resetRemoval();
      replace.value = hit.index;
      replacement.open = false;
      stopPlacing();
    });
  };
  place.onclick = () => {
    if (stage.onPick) { stopPlacing(); return; }
    hidden = false;
    repaint();
    const joint = target.skeleton.bones.findIndex(b => b.name === anchor.value);
    swap(place, icon('close'), 'Cancel placement');
    guide('Click where the accessory should sit');
    toSave.disabled = true;
    stage.setPicker(hit => {
      if (!hit) return;
      const skin = new THREE.Matrix4().multiplyMatrices(target.skeleton.bones[joint].matrixWorld,
        target.skeleton.boneInverses[joint]);
      const point = target.group.worldToLocal(hit.point).applyMatrix4(skin.invert());
      point.sub(new THREE.Vector3(...part.info.pivot)).multiplyScalar(100);
      point.toArray().forEach((v, i) => slots[i].set(v));
      stopPlacing();
      position();
    });
  };
  anchor.onchange = () => { previousFit = null; load(true); };
  replacement.ontoggle = () => { if (!replacement.open && replacing) stopPlacing(); };
  replace.onchange = () => { stopPlacing(); resetRemoval(); hidden = false; repaint(); syncReplacement(); };
  reset.onclick = () => { slots.forEach(s => s.set()); position(); };
  compare.onclick = () => { stopPlacing(); light(false); hidden = !hidden; repaint(); };
  label.oninput = validate;
  const lock = value => {
    busy = box.inert = progress.inert = toFit.disabled = label.disabled = destination.inert = compare.disabled = value;
    validate();
  };
  save.onclick = async () => {
    stopPlacing();
    if (direct && !await ask({
      title: 'Add variant to installed mod?',
      text: ['Close the game first. Mesh Patcher will back up ', h('b', {}, mod.file),
        ' and add ', h('b', {}, label.value.trim()), ' alongside the existing outfits.'],
      yes: 'Add variant', no: 'Keep editing',
    })) return;
    if (lifetime.signal.aborted) return;
    lock(true);
    if (!await app.act('graft', { ...args, direct, stamp: mod.stamp, row: Number(base.value),
      matrix: part.matrix, remove: removals?.data, replace: removals ? -1 : Number(replace.value), name: label.value.trim() })) lock(false);
  };
  app.sheet.body.addEventListener('jobend', () => lock(false));
  back.onclick();
}
