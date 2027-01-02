import { groupPicker } from './group-picker.js';
import { get } from './api.js';
import { h, icon, path, plural, swap } from './dom.js';
import { target, verb } from './batch.js';
import { ask } from './sheet.js';

const item = (label, value) => h('div', { class: 'row' }, h('div', {}, h('b', {}, label), h('p', {}, value)));

export async function inspectMod(app, mod) {
  const report = h('div', { class: 'setup' }, 'Scanning meshes and dependencies…');
  const group = [...app.mods.values()].filter((m) => m.origin_path === mod.origin_path);
  app.sheet.open({
    title: 'Files & details', text: mod.title, about: mod.id,
    body: [
      mod.note && h('p', { class: 'setup' }, mod.note),
      mod.folder && item('Mod folder', path(mod.folder)),
      mod.origin && item('Opened from', path(mod.origin_path)),
      item('Mod file', path(mod.relative)),
      mod.undo && item('Matching backup', path(mod.undo_dir)),
      h('h4', {}, 'Mesh report'), report,
    ],
    foot: [
      h('button', { class: 'main', onclick: () => app.act('open', { what: 'mod', id: mod.id }) }, icon('folder'), 'Show in Explorer'),
      mod.origin && h('button', { class: 'link locate', onclick: () => app.act('forget', { id: mod.id }) }, `Close ${plural(group.length, 'file')} from this source`),
      mod.origin && h('p', {}, mod.folder ? 'Hidden until the next scan. Files stay on disk.' : 'Removes the group from the list. Files stay on disk.'),
    ],
  });
  try {
    const r = await get('inspect', { id: mod.id });
    if (!report.isConnected) return;
    swap(report, r.error || [
      r.meshes.length === 0 && 'No skeletal meshes found.',
      r.meshes.map((m) => item(m.export || 'Unreadable package', [m.error || [
        m.needs_fix ? `${verb(r.old_game)} for ${target(r.old_game)}` : 'Compatible',
        ` · ${plural(m.n_sections, 'section')} · ${plural(m.n_lods, 'detail level')}`],
      h('br'), path(m.path), m.pid && [h('br'), `ID ${m.pid}`]])),
      h('h4', {}, 'Dependencies'),
      r.missing.length ? `Missing ${r.missing.join(', ')}` : 'No known missing companions.',
      r.unresolved.length > 0 && h('details', {}, h('summary', {}, plural(r.unresolved.length, 'unresolved package')),
        h('p', {}, 'These IDs may belong to game files or other mods. An unresolved ID alone does not indicate a broken mod.'),
        h('pre', {}, r.unresolved.join('\n'))),
    ]);
  } catch (e) { swap(report, e.message); }
}

export async function parts(app, mod, base = null) {
  const controller = new AbortController();
  const { signal } = controller;
  const undo = h('button', { disabled: true, title: 'Undo (Ctrl+Z)' }, icon('undo'), 'Undo');
  const redo = h('button', { disabled: true, title: 'Redo (Ctrl+Y)' }, icon('undo'), 'Redo');
  const review = h('button', { disabled: true, 'aria-pressed': 'false' }, 'Edited (0)');
  const picker = h('button', { disabled: true, 'aria-pressed': 'false',
    title: 'Click the model to locate a part or piece' }, icon('pick'), 'Pick');
  const hint = h('span', { class: 'pick-hint', role: 'status', hidden: true });
  const group = h('button', { disabled: true, 'aria-pressed': 'false',
    title: 'Select several pieces to edit together' }, 'Group');
  const batch = h('div', { hidden: true });
  const tools = [h('span', { class: 'part-history' }, undo, redo, !app.stage.none && picker, !app.stage.none && group, review), hint];
  const go = h('button', { class: 'main', disabled: true }, icon('layers'), 'Save edited copy');
  const note = h('p', { role: 'status' });
  const direct = h('input', { type: 'checkbox', checked: !!base?.direct });
  const destination = !mod.origin && mod.kind !== 'framework' && h('label', { class: 'part-destination',
    title: mod.file }, direct, 'Update installed mod · Keep a backup');
  const mode = h('div', { class: 'either part-mode', hidden: true });
  const source = h('select', { 'aria-label': 'Edited outfit' });
  const name = h('input', { maxLength: 72, placeholder: 'Name in the Dresscode menu' });
  const variantForm = h('div', { class: 'part-variant', hidden: true },
    source, h('label', { class: 'field' }, h('span', {}, 'Variant name'), name));
  let adding = false, existing = [];
  const sharedMasks = new Set();
  const target = h('select', { hidden: true, 'aria-label': 'Variant to overwrite' });
  const installed = !!(!base && destination && mod.variants?.length);
  let overwriting = false;
  const list = h('div', { class: 'setup' }, 'Loading parts…');
  let models = [];
  const live = (m) => app.stage.model?.id === mod.id && app.stage.model.pid === m.pid
    && app.stage.model.meshes.length === m.parts.length;
  const paint = (reset) => {
    const m = models.find(live);
    if (m && !m.issue) m.parts.forEach((p, i) => app.stage.setPart(i, !(reset ? p.disabled : p.off),
      reset ? p.base : p.opacity, reset ? null : p.cut, reset ? p.saved : p.fades));
  };
  app.sheet.open({
    title: base ? 'Edit ' + base.name : 'Edit parts', about: mod.id,
    text: tools,
    body: [batch, list], foot: [mode, variantForm, target, destination, go, note],
    closed: () => { controller.abort(); app.sheet.preview = null; app.stage.point(-1); paint(true); },
  });
  app.sheet.preview = () => paint(false);
  try {
    const data = await get('parts', { id: mod.id }, signal);
    if (signal.aborted) return;
    if (base || installed) {
      const owners = new Map();
      for (const m of data.meshes) for (const p of m.parts) {
        if (!p.mask) continue;
        if (owners.has(p.mask) && owners.get(p.mask) !== m) sharedMasks.add(p.mask);
        owners.set(p.mask, m);
      }
    }
    models = base ? data.meshes.filter((m) => m.pid === base.pid && m.outfit != null) : data.meshes;
    if (base && (models.length !== 1 || models[0].issue)) {
      swap(list, models[0]?.issue || 'This outfit does not have a separate editable mesh.');
      app.sheet.foot.hidden = true;
      return;
    }
    existing = data.outfitNames;
  } catch (e) { if (!signal.aborted) swap(list, e.message); return; }
  const links = new Map();
  for (const m of models) for (const p of m.parts) {
    p.base = p.opacity;
    if (!p.mask) continue;
    if (!links.has(p.mask)) links.set(p.mask, []);
    p.linked = links.get(p.mask);
    p.linked.push(p);
  }
  const geometry = (p) => p.disabled !== p.off || (!p.off && p.cut);
  const fades = (p) => [...p.fades.keys()].filter((g) => !p.cut?.includes(g));
  const fadeChanged = (p) => p.fades.size !== p.saved.size ||
    [...p.fades].some(([g, v]) => p.saved.get(g) !== v);
  const native = (p) => p.mask && !p.off && (p.opacity !== p.base ||
    [...new Set([...p.saved.keys(), ...p.fades.keys()])].some((g) => g.separate &&
      p.saved.get(g) !== (p.cut?.includes(g) ? undefined : p.fades.get(g))));
  const changes = () => models.filter((m) => !m.issue && m.parts.some((p) => geometry(p) || native(p)));
  const selected = () => base && adding ? models : changes().filter((m) => !adding || m.pid === source.value);
  const label = (m) => mod.models.find((x) => x.pid === m.pid)?.label || m.outfit || m.name;
  const rows = models.filter((m) => !m.issue).flatMap((m) => m.parts);
  const previewFades = () => rows.filter((p) => !p.off && ((!p.mask && p.opacity !== p.base)
    || fades(p).some((g) => !p.mask || !g.separate)));
  const modified = (p) => p.off !== p.disabled || p.opacity !== p.base || p.hidden.size || fadeChanged(p);
  let reviewing = false, saving = false;
  const back = [], forward = [];
  // Hidden sets and fade maps are replaced on write. History can share
  // them without copying the triangles or the piece list on each input.
  const snapshot = () => rows.map(({ off, opacity, hidden, cut, fades }) =>
    ({ off, opacity, hidden, cut, fades }));
  let current, dragging;
  const edit = (range) => {
    // A bulk action on an already visible or unchanged model is a no-op.
    if (!range && rows.every((p, i) => {
      const old = current[i];
      return p.off === old.off && p.opacity === old.opacity &&
        p.hidden.size === old.hidden.size && [...p.hidden].every((k) => old.hidden.has(k)) &&
        p.fades.size === old.fades.size && [...p.fades].every(([k, v]) => old.fades.get(k) === v);
    })) return;
    if (!range || dragging !== range) {
      back.push(current);
      if (back.length > 50) back.shift();
    }
    dragging = range;
    forward.length = 0;
    current = snapshot();
    update();
  };
  const travel = (from, to) => {
    if (!from.length || saving) return;
    dragging = null;
    to.push(current);
    current = from.pop();
    app.stage.point(-1);
    rows.forEach((p, i) => {
      const state = current[i];
      if (Object.keys(state).some((key) => p[key] !== state[key])) {
        Object.assign(p, state);
        p.repaint();
      }
    });
    update();
  };
  undo.onclick = () => travel(back, forward);
  redo.onclick = () => travel(forward, back);
  app.sheet.body.addEventListener('change', () => {
    dragging = null;
    if (reviewing) update();
  });
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target !== document.body && !app.sheet.el.contains(e.target)) return;
    if (e.target.matches('textarea, input:not([type=range])')) return;
    const key = e.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    e.preventDefault();
    (key === 'y' || e.shiftKey ? redo : undo).click();
  }, { signal });
  const filter = () => {
    review.setAttribute('aria-pressed', String(reviewing));
    for (const m of models) {
      if (reviewing && m.wasOpen == null) m.wasOpen = m.section.open;
      m.section.hidden = reviewing && (m.issue || !m.parts.some(modified));
      m.section.open = reviewing ? !m.section.hidden : m.wasOpen;
      if (!reviewing) m.wasOpen = null;
      for (const p of m.parts) p.row.hidden = reviewing && !modified(p);
    }
  };
  review.onclick = () => {
    if (!batch.hidden) group.click();
    reviewing = !reviewing;
    filter();
    app.sheet.body.scrollTop = 0;
    update();
  };
  if (!app.stage.none && models.some((m) => !m.issue)) {
    const stage = app.stage;
    let sequence = 0, marked;
    const clear = () => {
      sequence++;
      marked?.classList.remove('picked');
      stage.point(-1);
    };
    const pick = async (hit) => {
      if (saving) return;
      clear();
      const m = models.find(live);
      if (!m || m.issue) {
        hint.textContent = 'Preview an editable outfit first.';
        return;
      }
      if (!hit) {
        hint.textContent = 'Click a visible part of the outfit. Drag to rotate.';
        return;
      }
      if (reviewing) review.click();
      m.section.open = true;
      const p = m.parts[hit.index], ticket = sequence;
      const mark = (el, piece) => {
        marked?.classList.remove('picked');
        marked = el;
        marked.classList.add('picked');
        marked.scrollIntoView({ block: 'center' });
        stage.point(hit.index, piece);
      };
      p.expand();
      mark(p.row);
      hint.textContent = 'Finding pieces…';
      const currentPick = () => ticket === sequence && live(m) && !signal.aborted;
      const result = await p.locate(hit, currentPick);
      if (!currentPick()) return;
      if (result) mark(result.el, result.piece);
      hint.textContent = p.slot + (result ? ' · Piece ' + (result.index + 1) : '');
    };
    let cluster;
    const endGroup = () => {
      cluster?.dispose();
      cluster = null;
      group.setAttribute('aria-pressed', 'false');
      batch.hidden = true;
      list.hidden = false;
      swap(batch);
    };
    const toggle = (on) => {
      endGroup();
      clear();
      stage.setPicker(on ? pick : null);
      picker.setAttribute('aria-pressed', String(on));
      hint.hidden = !on;
      hint.textContent = 'Click a part or piece. Drag to rotate. Esc to stop.';
    };
    picker.disabled = false;
    picker.onclick = () => toggle(!!cluster || !stage.onPick);
    group.disabled = false;
    group.onclick = () => {
      if (saving) return;
      if (cluster) { toggle(false); return; }
      const m = models.find(live);
      if (!m?.split || m.issue) return app.toast('Preview an editable outfit with separate pieces first.', true);
      if (reviewing) review.click();
      toggle(false);
      group.setAttribute('aria-pressed', 'true');
      list.hidden = true;
      batch.hidden = false;
      const opacity = h('input', { type: 'range', min: 0, max: 100, value: 100, 'aria-label': 'Selection opacity' });
      const number = percentage(opacity);
      number.value = opacity.value;
      const show = h('button', { class: 'soft', onclick: () => apply('show') }, 'Show');
      const hide = h('button', { class: 'soft', onclick: () => apply('hide') }, 'Hide');
      const solo = h('button', { class: 'soft', onclick: () => apply('solo'),
        title: 'Hide everything else on this model. Undo restores it.' }, 'Solo');
      const highlight = h('button', { class: 'link', onclick: () => {
        stage.markGroup(stage.marked.length ? [] : cluster.items);
        highlight.textContent = stage.marked.length ? 'Hide highlight' : 'Highlight';
      } }, 'Hide highlight');
      const apply = action => {
        if (!live(m) || !cluster?.items.size || saving) return;
        stage.markGroup([]);
        highlight.textContent = 'Highlight';
        const value = opacity.valueAsNumber;
        const hiding = action === 'hide' || (action === 'fade' && !value);
        m.parts.forEach((p, i) => {
          const selected = cluster.items.get(i);
          if (selected === undefined) {
            if (action === 'solo') { p.off = true; p.repaint(); }
            return;
          }
          if (selected === null) {
            p.off = hiding;
            if (!hiding) { p.hidden = new Set(); p.cut = null; }
            if (action === 'fade' && value) p.setOpacity(value);
          } else {
            const groups = p.split.groups;
            const hidden = p.off ? new Set(groups.keys()) : new Set(p.hidden);
            p.fades = new Map(p.fades);
            groups.forEach((g, k) => {
              if (!selected.has(g)) {
                if (action === 'solo') hidden.add(k);
                return;
              }
              if (hiding) hidden.add(k);
              else hidden.delete(k);
              if (action === 'fade' && value) {
                if (value === 100) p.fades.delete(g);
                else p.fades.set(g, value);
              }
            });
            p.off = hidden.size === groups.length;
            p.hidden = p.off ? new Set() : hidden;
            p.cut = p.hidden.size ? [...p.hidden].map(k => groups[k]) : null;
          }
          p.repaint();
        });
        edit(action === 'fade' ? opacity : null);
      };
      opacity.oninput = () => { number.value = opacity.value; apply('fade'); };
      cluster = groupPicker(stage, stage.model, m.parts, async i => {
        const p = m.parts[i];
        if (!p.split) await p.discover();
        return p.split?.groups;
      }, (items, pending) => {
        for (const control of [show, hide, solo, opacity, number, highlight]) control.disabled = pending || !items.size;
        stage.markGroup(items);
        highlight.textContent = 'Hide highlight';
      });
      swap(batch, cluster.panel, h('div', { class: 'group-actions' }, hide, show, solo),
        h('div', { class: 'part-opacity' }, 'Opacity', opacity, number, '%'),
        h('div', { class: 'piece-bar' }, highlight, h('button', { class: 'link', onclick: () => toggle(false) }, 'Done selecting')));
      app.sheet.body.scrollTop = 0;
      cluster.render();
      stage.setPicker(cluster.pick);
    };
    app.sheet.preview = () => { if (cluster) toggle(false); paint(false); };
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && stage.onPick && !document.querySelector('dialog[open]')) {
        e.stopPropagation();
        toggle(false);
      }
    }, { signal, capture: true });
    signal.addEventListener('abort', () => toggle(false));
  }
  const overwriteTarget = (changed = changes()) => {
    if (adding) return null;
    if (base) return { ...mod.variants[base.row], ...base };
    if (!overwriting || changed.length !== 1 || !target.options.length) return null;
    const row = Number(target.value);
    const item = mod.variants[row];
    return item?.pid === changed[0].pid ? { ...item, row } : null;
  };
  const update = () => {
    if (signal.aborted) return;
    const count = rows.filter(modified).length;
    undo.disabled = !back.length || saving;
    redo.disabled = !forward.length || saving;
    if (reviewing && !dragging) {
      if (!count) reviewing = false;
      filter();
    }
    review.disabled = (!count && !reviewing) || saving;
    review.textContent = reviewing ? 'All parts' : `Edited (${count})`;
    for (const p of rows) p.row.classList.toggle('changed', !!modified(p));
    const all = changes();
    const options = base ? models : all.filter((m) => m.outfit != null);
    if (adding && source.dataset.ids !== options.map((m) => m.pid).join()) {
      const current = source.value;
      source.dataset.ids = options.map((m) => m.pid).join();
      swap(source, options.map((m) => h('option', { value: m.pid }, label(m))));
      if (options.some((m) => m.pid === current)) source.value = current;
      else if (options.some(live)) source.value = options.find(live).pid;
    }
    source.hidden = options.length < 2;
    const changed = selected();
    if (!base && (overwriting || adding)) {
      const pid = changed.length === 1 ? changed[0].pid : !changed.length && mod.models[app.which]?.pid;
      if (target.dataset.pid !== String(pid)) {
        target.dataset.pid = String(pid);
        swap(target, (mod.variants || []).flatMap((r, i) => r.pid && r.pid === pid
          ? [h('option', { value: i }, (i + 1) + ' · ' + r.name + (r.hint ? ' · ' + r.hint : ''))] : []));
      }
      target.setAttribute('aria-label', adding ? 'Base variant' : 'Variant to overwrite');
      if (overwriting) swap(go, icon('layers'), changed.length > 1 ? 'Update installed set'
        : target.options.length ? 'Overwrite variant' : 'Update installed mod');
    }
    target.hidden = !!base || (!adding && !overwriting) || target.options.length < 2;
    const empty = changed.some((m) => m.parts.every((p) => p.off));
    go.disabled = saving || empty || !changed.length;
    note.textContent = empty ? 'Keep at least one part visible on each model.'
      : !changed.length ? 'Click a part to hide it. Choose Adjust for opacity and smaller pieces.'
      : `${plural(changed.length, 'model')} changed · ${mod.origin ? 'Saves beside the source' : 'Saves in your output folder'}`;
    if (direct.checked && !empty && changed.length) note.textContent = 'Updates the game files. Close the game first.';
    const dest = overwriteTarget(changed);
    if (dest && !empty && changed.length) {
      note.textContent = direct.checked ? 'Replaces “' + dest.name + '” and keeps a backup.'
        : 'Saves “' + dest.name + '” in a separate copy of the set.';
    }
    note.title = direct.checked ? mod.file : mod.origin ? mod.origin_path : app.state.out_dir;
    if (adding && !empty) {
      const duplicate = existing.some((n) => n.trim().toLowerCase() === name.value.trim().toLowerCase());
      go.disabled ||= !name.value.trim() || duplicate;
      note.textContent = !changed.length ? 'Edit a listed Dresscode outfit to create a variant.'
        : !name.value.trim() ? 'Name the new outfit to add it alongside the original.'
        : duplicate ? 'Choose a name that isn’t already in the menu.'
        : base && !all.length ? 'This creates a separate copy of the outfit. Part edits are optional.'
        : all.length > 1 ? `Only edits to ${label(changed[0])} will be saved.`
        : direct.checked ? 'Adds this variant to the installed menu.' : 'The new copy keeps all existing outfits.';
    }
    if (!adding && changed.some((m) => m.parts.some((p) => !p.off && p.cut)) && !empty) {
      note.textContent += ' · Keep the original to restore removed pieces.';
    }
    if (changed.some((m) => m.parts.some(native))) {
      note.textContent += changed.some((m) => m.parts.some((p) => native(p) && p.mask.startsWith('new-')))
        ? ' Check the new material in game.'
        : ' Saves opacity. Disable matching transparency add-ons.';
    }
    const unsaved = previewFades();
    if (unsaved.length) {
      if (!all.length) {
        go.disabled = true;
        note.textContent = 'This material cannot store the selected fade. Choose an opacity control marked “Saves with outfit”.';
      } else note.textContent += ' · Preview-only fades will disappear when you reopen the outfit.';
    }
    paint(false);
  };
  direct.onchange = () => {
    swap(go, icon('layers'), direct.checked ? (adding ? 'Add to installed mod' : base ? 'Overwrite variant' : 'Update installed mod')
      : adding ? 'Save outfit variant' : 'Save edited copy');
    update();
  };
  let initializeMode = update;
  if (models.some((m) => !m.issue && m.outfit != null)) {
    mode.hidden = false;
    const choose = (kind) => {
      adding = kind === 'add';
      overwriting = kind === 'overwrite';
      variantForm.hidden = !adding;
      if (installed) {
        destination.hidden = !adding;
        direct.checked = kind !== 'copy';
      }
      for (const b of mode.children) {
        b.classList.toggle('on', b.value === kind);
        b.setAttribute('aria-pressed', String(b.value === kind));
      }
      direct.onchange();
      if (adding) name.focus();
    };
    const option = (value, text) => h('button', { value, onclick: () => choose(value) }, text);
    if (base) {
      swap(mode, option('overwrite', 'Edit existing'), option('add', 'Add variant'));
      initializeMode = () => choose(base.overwrite ? 'overwrite' : 'add');
    } else {
      swap(mode, installed && option('overwrite', 'Overwrite'), option('add', 'Add variant'),
        option('copy', installed ? 'Save copy' : 'Edit outfit'));
      mode.classList.toggle('installed', !!installed);
      // Run after the rows have initialized their slider state.
      initializeMode = () => choose(installed ? 'overwrite' : 'copy');
    }
    target.onchange = update;
    name.oninput = update;
    source.onchange = () => {
      const index = mod.models.findIndex((x) => x.pid === source.value);
      if (!app.stage.none && index >= 0) app.select(mod.id, index);
      update();
    };
    name.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) go.click(); };
  }
  const sections = models.map((m) => {
    const index = mod.models.findIndex((x) => x.pid === m.pid);
    const rows = m.parts.map((p, i) => {
      p.row = partRow(app, mod, m, p, i, live, edit, signal);
      return p.row;
    });
    const action = (label, onclick) => h('button', { class: 'link', onclick }, label);
    m.section = h('details', { open: m.pid === mod.models[app.which]?.pid || models.length === 1 },
      h('summary', {}, (m.outfit != null && label(m)) || m.name || m.path, ` · ${m.parts.length}`),
      m.issue || h('div', { class: 'bulk' },
        index >= 0 && !app.stage.none && action('Preview', () => app.select(mod.id, index)),
        action('Show all', () => { m.parts.forEach((p) => p.reveal()); edit(); }),
        action('Reset', () => { m.parts.forEach((p) => p.restore(p.disabled)); edit(); })),
      h('div', { class: 'parts' }, rows));
    return m.section;
  });
  swap(list, sections.length ? sections : 'No editable meshes found.');
  current = snapshot();
  initializeMode();
  const lock = (value) => {
    if (value && app.stage.onPick) (batch.hidden ? picker : group).click();
    saving = value;
    group.disabled = value;
    target.disabled = direct.disabled = value;
    list.inert = mode.inert = variantForm.inert = value;
    update();
  };
  go.onclick = async () => {
    const unsaved = previewFades();
    const previewOnly = unsaved.length > 0;
    const dest = overwriteTarget();
    if ((direct.checked || previewOnly) && !await ask({
      title: previewOnly ? 'Save without preview fades?' : adding ? 'Add this variant?' : dest ? 'Overwrite this variant?' : 'Update the installed mod?',
      text: [previewOnly && ['Preview-only fades on ', h('b', {}, [...new Set(unsaved.map((p) => p.slot))].join(', ')),
        ' will disappear when you reopen this outfit or use it in game. '],
        direct.checked && (adding ? ['Add ', h('b', {}, name.value.trim()), ' alongside the existing outfits. Close the game first. A backup will be kept.']
          : dest ? ['Replace ', h('b', {}, dest.name + (dest.hint ? ' · ' + dest.hint : '')), ' in the installed set. Close the game first. A backup will be kept.']
          : ['Close the game first. The current version will be backed up before updating ', h('b', {}, mod.file), '.'])],
      yes: direct.checked ? (adding ? 'Add variant' : dest ? 'Overwrite variant' : 'Update mod') : 'Save copy', no: 'Keep editing',
    })) return;
    if (adding && changes().length > 1 && !await ask({
      title: 'Save just this outfit?',
      text: `The variant will use edits to ${label(selected()[0])}. Unsaved edits to other outfits will be discarded.`,
      yes: 'Save this outfit', no: 'Keep editing',
    })) return;
    if (signal.aborted || saving) return;
    lock(true);
    const off = {}, cuts = {}, masks = {};
    for (const m of selected()) {
      if (m.parts.some(geometry)) off[m.pid] = m.parts.flatMap((p, i) => p.off ? [i] : []);
      m.parts.forEach((p, i) => {
        if (native(p)) {
          const pieces = {};
          for (const g of fades(p)) if (g.separate) pieces[p.split.groups.indexOf(g)] = p.fades.get(g);
          masks[p.mask] = { percent: p.opacity, pieces, stamp: p.split?.stamp };
        }
        if (!p.off && p.cut) {
          cuts[m.pid] ||= {};
          cuts[m.pid][i] = { stamp: p.split.stamp, hidden: [...p.hidden] };
        }
      });
    }
    // Fork shared assets so overwriting one row cannot change its siblings.
    const isolate = dest && (mod.variants.some((r, i) => i !== dest.row && r.pid === dest.pid)
      || Object.keys(masks).some((key) => sharedMasks.has(key)));
    const row = base?.row ?? (target.options.length ? Number(target.value) : undefined);
    const variant = adding ? { pid: source.value, name: name.value.trim(), row }
      : isolate ? { pid: dest.pid, row: dest.row, name: dest.name, replace: true } : null;
    const focus = dest?.pid;
    if (!await app.act('without', { id: mod.id, stamp: mod.stamp, direct: direct.checked, off, cuts, masks, variant, focus })) lock(false);
  };
  app.sheet.body.addEventListener('jobend', () => lock(false));
}

function percentage(slider) {
  const field = h('input', { type: 'number', min: 0, max: 100, step: 1, inputMode: 'numeric',
    'aria-label': slider.getAttribute('aria-label') + ' in percent', title: 'Enter a whole number from 0 to 100' });
  field.onfocus = () => field.select();
  field.oninput = () => {
    if (field.value && field.validity.valid) {
      slider.value = field.value;
      slider.oninput();
    }
  };
  field.onblur = () => {
    if (field.value && !field.validity.valid) {
      field.value = Math.round(Math.max(0, Math.min(100, field.valueAsNumber)));
      field.oninput();
    }
    field.value = slider.value;
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  };
  field.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); field.blur(); }
  };
  return field;
}

function partRow(app, mod, model, p, i, live, edit, signal) {
  const stage = app.stage;
  const hover = (piece) => ({
    onpointerenter: () => { if (live(model)) stage.point(i, piece); },
    onpointerleave: () => stage.point(-1),
  });
  const button = h('button', { class: 'part', disabled: !!model.issue,
    title: p.material || p.slot, ...hover() });
  const panel = h('div', { class: 'part-tools', hidden: true });
  const expand = h('button', { class: 'adjust', 'aria-label': 'Adjust ' + p.slot,
    'aria-expanded': 'false', disabled: !!model.issue }, 'Adjust', icon('down'));
  expand.onclick = () => {
    panel.hidden = !panel.hidden;
    expand.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' });
  };

  const slider = h('input', { type: 'range', min: 0, max: 100, 'aria-label': 'Opacity of ' + p.slot });
  const amount = percentage(slider);
  const pieces = h('div', { class: 'pieces' });
  const find = h('button', { class: 'link' }, icon('layers'), 'Find separate pieces');
  const canPreview = !stage.none && mod.models.some((m) => m.pid === model.pid);
  const shared = p.linked?.length > 1;
  const pageSize = 8;
  p.saved = new Map((p.split?.groups || []).filter((g) => g.opacity < 100).map((g) => [g, g.opacity]));
  find.hidden = !!p.split;
  let start = 0;

  function show() {
    const status = p.off ? 'Hidden' : p.cut ? p.hidden.size + ' hidden' : 'Visible';
    button.classList.toggle('off', p.off);
    button.setAttribute('aria-pressed', String(!p.off));
    swap(button, icon(p.off ? 'hide' : 'eye'), h('div', {},
      h('b', {}, p.number + '. ' + p.slot), h('small', {},
        p.split?.groups.length > 1 ? plural(p.split.groups.length, 'piece') : plural(p.triangles, 'triangle'),
        ' · ', status, !p.off && p.opacity < 100 && ' · ' + p.opacity + '%',
        !p.off && p.fades.size > 0 && ' · ' + p.fades.size + ' faded')));
    slider.value = p.off ? 0 : p.opacity;
    if (amount.value !== slider.value) amount.value = slider.value;
  }
  function change(range) {
    stage.point(-1);
    show();
    edit(range);
  }
  function select(hidden, range) {
    p.off = hidden.size === p.split.groups.length;
    p.hidden = p.off ? new Set() : hidden;
    p.cut = p.hidden.size ? [...p.hidden].map((k) => p.split.groups[k]) : null;
    change(range);
    if (!range) draw();
  }
  function draw() {
    if (!p.split || p.split.groups.length < 2) return;
    const groups = p.split.groups, end = Math.min(start + pageSize, groups.length);
    const page = (offset) => { start = offset; draw(); };
    const focused = [...pieces.querySelectorAll('button, select')].indexOf(document.activeElement);
    const rows = groups.slice(start, end).map((group, n) => {
      const k = start + n, label = 'Piece ' + (k + 1);
      const isOff = () => p.off || p.hidden.has(k);
      const toggle = (range) => {
        const hidden = p.off ? new Set(groups.keys()) : new Set(p.hidden);
        if (isOff()) hidden.delete(k);
        else hidden.add(k);
        select(hidden, range);
      };
      const eye = h('button', { class: 'piece-toggle', ...hover(group), onclick: () => toggle() });
      const fade = h('input', { type: 'range', min: 0, max: 100,
        'aria-label': 'Opacity of ' + p.slot + ', ' + label,
        title: 'Percentage of the whole part’s opacity' });
      const percent = percentage(fade);
      function sync() {
        const off = isOff();
        eye.classList.toggle('off', off);
        eye.setAttribute('aria-pressed', String(!off));
        swap(eye, icon(off ? 'hide' : 'eye'), h('span', {}, label, h('small', {},
          p.mask && group.separate ? 'Saves with outfit' : canPreview ? 'Preview fade only' : plural(group.count, 'triangle'))));
        fade.value = off ? 0 : p.fades.get(group) ?? 100;
        if (percent.value !== fade.value) percent.value = fade.value;
      }
      fade.oninput = () => {
        const value = fade.valueAsNumber;
        p.fades = new Map(p.fades);
        if (value === 100) p.fades.delete(group);
        else if (value) p.fades.set(group, value);
        // Keep the same input under the pointer when crossing zero.
        if (isOff() !== (value === 0)) toggle(fade);
        else change(fade);
        sync();
      };
      sync();
      return h('div', { class: 'piece-row' },
        eye, (canPreview || group.separate) && h('div', { class: 'part-opacity' }, fade, percent, '%'),
        h('button', { class: 'link', title: 'Hide all other pieces of ' + p.slot + '. Undo restores your selection.',
          onclick: () => select(new Set([...groups.keys()].filter((j) => j !== k))) }, 'Solo'));
    });
    swap(pieces, h('div', { class: 'piece-bar' },
      h('b', {}, plural(groups.length, 'piece')),
      h('button', { class: 'link', onclick: () => select(new Set()) }, 'Show all pieces')),
      rows, groups.length > pageSize && h('div', { class: 'piece-bar' },
        h('button', { class: 'link', disabled: !start, onclick: () => page(start - pageSize) }, 'Previous'),
        h('select', { 'aria-label': 'Jump to pieces', onchange: (e) => page(Number(e.target.value)) },
          Array.from({ length: Math.ceil(groups.length / pageSize) }, (_, n) => {
            const at = n * pageSize;
            return h('option', { value: at, selected: at === start },
              (at + 1) + '–' + Math.min(at + pageSize, groups.length));
          })),
        h('button', { class: 'link', disabled: end === groups.length, onclick: () => page(end) }, 'Next')));
    if (focused >= 0) pieces.querySelectorAll('button, select')[focused]?.focus({ preventScroll: true });
  }
  p.refresh = show;
  p.repaint = () => { show(); draw(); };
  p.reveal = () => {
    Object.assign(p, { off: false, hidden: new Set(), cut: null });
    p.repaint();
  };
  const setOpacity = (value) => {
    for (const q of p.linked || [p]) {
      q.opacity = value;
      if (q !== p) q.refresh?.();
    }
  };
  p.setOpacity = setOpacity;
  p.restore = (off) => {
    Object.assign(p, { off, hidden: new Set(), cut: null, fades: new Map(p.saved) });
    setOpacity(p.base);
    show();
    draw();
  };
  button.onclick = () => { p.off = !p.off; change(); draw(); };
  slider.oninput = () => {
    const wasOff = p.off;
    p.off = slider.valueAsNumber === 0;
    if (!p.off) setOpacity(slider.valueAsNumber);
    change(slider);
    if (wasOff !== p.off) draw();
  };
  let pending;
  const loadPieces = async () => {
    find.disabled = true;
    swap(pieces, 'Looking for separate pieces…');
    try {
      const grid = p.grid && !shared ? { w: p.grid[0], h: p.grid[1] } : {};
      p.split = await get('pieces', { id: mod.id, pid: model.pid, section: i, ...grid }, signal);
      if (signal.aborted) return;
      find.hidden = true;
      if (p.split.groups.length < 2) swap(pieces, 'This part has no separate pieces.');
      else { show(); draw(); }
    } catch (e) {
      if (signal.aborted) return;
      find.disabled = false;
      swap(pieces, e.message);
    }
  };
  const discover = () => pending ||= loadPieces().finally(() => { pending = null; });
  p.discover = discover;
  find.onclick = async () => {
    await discover();
    if (!signal.aborted && !panel.hidden) panel.scrollIntoView({ block: 'nearest' });
  };
  p.expand = () => {
    panel.hidden = false;
    expand.setAttribute('aria-expanded', 'true');
  };
  p.locate = async ({ piece, triangle }, currentPick) => {
    if (!p.split && model.split) await discover();
    if (!currentPick() || !p.split || p.split.groups.length < 2) return;
    const index = piece ? p.split.groups.indexOf(piece) : p.split.groups.findIndex(({ runs }) => {
      for (let j = 0; j < runs.length; j += 2) {
        if (triangle >= runs[j] && triangle < runs[j + 1]) return true;
      }
      return false;
    });
    if (index < 0) return;
    start = index - index % pageSize;
    draw();
    return { index, piece: p.split.groups[index], el: pieces.querySelectorAll('.piece-row')[index - start] };
  };
  p.restore(p.disabled);
  swap(panel, (canPreview || p.mask) && h('div', { class: 'part-opacity' },
    h('span', {}, 'Part opacity', h('small', {}, p.mask ? 'Saves with outfit' : '1–99% preview only')), slider, amount, '%'),
    canPreview && !p.mask && h('small', {}, 'No editable opacity mask for this part. You can still save hidden parts.'),
    shared && 'Opacity linked to ' + p.linked.filter((q) => q !== p).map((q) => q.slot).join(', '),
    model.split ? find : 'Splitting needs a model with one built-in level of detail.', pieces);
  return h('div', { class: 'part-row' }, button, expand, panel);
}
