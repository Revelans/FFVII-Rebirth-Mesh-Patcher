import { get } from './api.js';
import { h, icon, path, plural, swap } from './dom.js';
import { target, verb } from './batch.js';

const item = (label, value) => h('div', { class: 'row' }, h('div', {}, h('b', {}, label), h('p', {}, value)));

export async function inspectMod(app, mod) {
  const report = h('div', { class: 'setup' }, 'Scanning meshes and dependencies…');
  const group = [...app.mods.values()].filter((m) => m.origin_path === mod.origin_path);
  app.sheet.open({
    title: 'Files & details', text: mod.title, about: mod.id,
    body: [
      mod.note && h('p', { class: 'setup' }, mod.note),
      mod.origin && item('Opened from', path(mod.origin_path)),
      item('Mod file', path(mod.relative)),
      mod.undo && item('Matching backup', path(mod.undo_dir)),
      h('h4', {}, 'Mesh report'), report,
    ],
    foot: [
      h('button', { class: 'main', onclick: () => app.act('open', { what: 'mod', id: mod.id }) }, icon('folder'), 'Show in Explorer'),
      mod.origin && h('button', { class: 'link locate', onclick: () => app.act('forget', { id: mod.id }) }, `Close ${plural(group.length, 'file')} from this source`),
      mod.origin && h('p', {}, 'Removes the group from the list. Files stay on disk.'),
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

export async function parts(app, mod) {
  const go = h('button', { class: 'main', disabled: true }, icon('layers'), 'Save edited copy');
  const note = h('p');
  const list = h('div', { class: 'setup' }, 'Loading parts…');
  let models = [];
  const live = (m) => app.stage.model?.id === mod.id && app.stage.model.pid === m.pid
    && app.stage.model.meshes.length === m.parts.length;
  const paint = (reset) => {
    const m = models.find(live);
    if (m && !m.issue) m.parts.forEach((p, i) => app.stage.setPart(i, !(reset ? p.disabled : p.off),
      reset ? p.base : p.opacity, reset ? null : p.cut, reset ? null : p.fades));
  };
  app.sheet.open({
    title: 'Edit parts', about: mod.id,
    text: 'Click a part to hide or show it. Open Adjust to explore smaller pieces.',
    body: [list], foot: [go, note],
    closed: () => { app.sheet.preview = null; app.stage.point(-1); paint(true); },
  });
  app.sheet.preview = () => paint(false);
  try {
    const data = await get('parts', { id: mod.id });
    if (!list.isConnected) return;
    models = data.meshes;
  } catch (e) { swap(list, e.message); return; }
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
  const native = (p) => p.mask && !p.off && (p.opacity !== p.base || fades(p).some((g) => g.separate));
  const changes = () => models.filter((m) => !m.issue && m.parts.some((p) => geometry(p) || native(p)));
  const update = () => {
    const changed = changes();
    const empty = changed.some((m) => m.parts.every((p) => p.off));
    go.disabled = empty || !changed.length;
    note.textContent = empty ? 'Keep at least one part visible on each model.'
      : `${plural(changed.length, 'model')} changed · ${mod.origin ? 'Saves beside the source' : 'Saves in your output folder'}`;
    note.title = mod.origin ? mod.origin_path : app.state.out_dir;
    if (changed.some((m) => m.parts.some((p) => !p.off && p.cut)) && !empty) {
      note.textContent += ' · Only the original keeps removed pieces.';
    }
    if (changed.some((m) => m.parts.some(native))) {
      note.textContent += ' · Includes game opacity. Disable matching transparency add-ons.';
    }
    if (models.some((m) => m.parts.some((p) => !p.off && ((!p.mask && p.opacity < 100)
        || fades(p).some((g) => !g.separate))))) {
      note.textContent += ' · Preview-only fades won’t be saved.';
    }
    paint(false);
  };
  const sections = models.map((m) => {
    const index = mod.models.findIndex((x) => x.pid === m.pid);
    const rows = m.parts.map((p, i) => partRow(app, mod, m, p, i, live, update));
    const action = (label, onclick) => h('button', { class: 'link', onclick }, label);
    return h('details', { open: m.pid === mod.models[app.which]?.pid || models.length === 1 },
      h('summary', {}, m.name || m.path, ` · ${m.parts.length}`),
      m.issue || h('div', { class: 'bulk' },
        index >= 0 && !app.stage.none && action('Preview', () => app.select(mod.id, index)),
        action('Show all', () => { m.parts.forEach((p) => p.restore(false)); update(); }),
        action('Reset', () => { m.parts.forEach((p) => p.restore(p.disabled)); update(); })),
      h('div', { class: 'parts' }, rows));
  });
  swap(list, sections.length ? sections : 'No editable meshes found.');
  update();
  go.onclick = async () => {
    go.disabled = true;
    const off = {}, cuts = {}, masks = {};
    for (const m of changes()) {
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
    if (!await app.act('without', { id: mod.id, off, cuts, masks })) update();
  };
  app.sheet.body.addEventListener('jobend', update);
}

function partRow(app, mod, model, p, i, live, update) {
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
  const amount = h('output');
  const pieces = h('div', { class: 'pieces' });
  const find = h('button', { class: 'link' }, icon('layers'), 'Find separate pieces');
  const canPreview = !stage.none && mod.models.some((m) => m.pid === model.pid);
  const shared = p.linked?.length > 1;
  const pageSize = 8;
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
    amount.value = slider.value + '%';
  }
  function change() {
    stage.point(-1);
    show();
    update();
  }
  function select(hidden, redraw = true) {
    p.off = hidden.size === p.split.groups.length;
    p.hidden = p.off ? new Set() : hidden;
    p.cut = p.hidden.size ? [...p.hidden].map((k) => p.split.groups[k]) : null;
    change();
    if (redraw) draw();
  }
  function draw() {
    if (!p.split || p.split.groups.length < 2) return;
    const groups = p.split.groups, end = Math.min(start + pageSize, groups.length);
    const page = (offset) => { start = offset; draw(); };
    const focused = [...pieces.querySelectorAll('button, select')].indexOf(document.activeElement);
    const rows = groups.slice(start, end).map((group, n) => {
      const k = start + n, label = 'Piece ' + (k + 1);
      const isOff = () => p.off || p.hidden.has(k);
      const toggle = (redraw = true) => {
        const hidden = p.off ? new Set(groups.keys()) : new Set(p.hidden);
        if (isOff()) hidden.delete(k);
        else hidden.add(k);
        select(hidden, redraw);
      };
      const eye = h('button', { class: 'piece-toggle', ...hover(group), onclick: () => toggle() });
      const percent = h('output');
      const fade = h('input', { type: 'range', min: 0, max: 100,
        'aria-label': 'Opacity of ' + p.slot + ', ' + label,
        title: 'Percentage of the whole part’s opacity' });
      function sync() {
        const off = isOff();
        eye.classList.toggle('off', off);
        eye.setAttribute('aria-pressed', String(!off));
        swap(eye, icon(off ? 'hide' : 'eye'), h('span', {}, label, h('small', {},
          p.mask ? (group.separate ? 'Saves in game' : 'Preview fade only') : plural(group.count, 'triangle'))));
        fade.value = off ? 0 : p.fades.get(group) ?? 100;
        percent.value = fade.value + '%';
      }
      fade.oninput = () => {
        const value = fade.valueAsNumber;
        if (value === 100) p.fades.delete(group);
        else if (value) p.fades.set(group, value);
        // Keep the same input under the pointer when crossing zero.
        if (isOff() !== (value === 0)) toggle(false);
        else change();
        sync();
      };
      sync();
      return h('div', { class: 'piece-row' },
        eye, (canPreview || group.separate) && h('label', { class: 'part-opacity' }, fade, percent),
        h('button', { class: 'link', title: 'Show only this piece of ' + p.slot,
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
  const setOpacity = (value) => {
    for (const q of p.linked || [p]) {
      q.opacity = value;
      if (q !== p) q.refresh?.();
    }
  };
  p.restore = (off) => {
    Object.assign(p, { off, hidden: new Set(), cut: null, fades: new Map() });
    setOpacity(p.base);
    show();
    draw();
  };
  button.onclick = () => { p.off = !p.off; change(); draw(); };
  slider.oninput = () => {
    const wasOff = p.off;
    p.off = slider.valueAsNumber === 0;
    if (!p.off) setOpacity(slider.valueAsNumber);
    change();
    if (wasOff !== p.off) draw();
  };
  find.onclick = async () => {
    find.disabled = true;
    swap(pieces, 'Looking for separate pieces…');
    try {
      const grid = p.grid && !shared ? { w: p.grid[0], h: p.grid[1] } : {};
      p.split = await get('pieces', { id: mod.id, pid: model.pid, section: i, ...grid });
      if (!panel.isConnected) return;
      find.hidden = true;
      if (p.split.groups.length < 2) swap(pieces, 'This part has no separate pieces.');
      else { show(); draw(); }
      panel.scrollIntoView({ block: 'nearest' });
    } catch (e) {
      find.disabled = false;
      swap(pieces, e.message);
    }
  };
  p.restore(p.disabled);
  swap(panel, (canPreview || p.mask) && h('label', { class: 'part-opacity' },
    h('span', {}, 'Part opacity', h('small', {}, p.mask ? 'Saves in game' : '1–99% preview only')), slider, amount),
    shared && 'Opacity linked to ' + p.linked.filter((q) => q !== p).map((q) => q.slot).join(', '),
    model.split ? find : 'Splitting needs a model with one built-in level of detail.', pieces);
  return h('div', { class: 'part-row' }, button, expand, panel);
}
