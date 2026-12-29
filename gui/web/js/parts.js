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
    if (m && !m.issue) m.parts.forEach((p, i) => app.stage.setPart(i, !(reset ? p.disabled : p.off)));
  };
  app.sheet.open({
    title: 'Edit parts', about: mod.id,
    text: 'Choose which parts to show. Edits to different models in this file are saved together.',
    body: [list], foot: [go, note],
    closed: () => { app.sheet.preview = null; app.stage.point(-1); paint(true); },
  });
  app.sheet.preview = () => paint(false);
  try {
    const data = await get('parts', { id: mod.id });
    if (!list.isConnected) return;
    models = data.meshes;
  } catch (e) { swap(list, e.message); return; }
  const changes = () => models.filter((m) => !m.issue && m.parts.some((p) => p.disabled !== p.off));
  const update = () => {
    const changed = changes();
    const empty = changed.some((m) => m.parts.every((p) => p.off));
    go.disabled = empty || !changed.length;
    note.textContent = empty ? 'Keep at least one part visible on each model.'
      : `${plural(changed.length, 'model')} changed · ${mod.origin ? 'Saves beside the source' : 'Saves in ' + app.state.out_dir}`;
    paint(false);
  };
  const sections = models.map((m) => {
    const index = mod.models.findIndex((x) => x.pid === m.pid);
    const rows = m.parts.map((p, i) => {
      p.off = p.disabled;
      const button = h('button', { class: 'part', disabled: !!m.issue, title: p.material || p.slot,
        onpointerenter: () => { if (live(m)) app.stage.point(i); },
        onpointerleave: () => app.stage.point(-1) });
      p.show = (off) => {
        p.off = off;
        button.classList.toggle('off', off);
        button.setAttribute('aria-pressed', String(!off));
        swap(button, icon(off ? 'hide' : 'eye'), h('div', {},
          h('b', {}, `${p.number}. ${p.slot}`), h('small', {}, plural(p.triangles, 'triangle'), off ? ' · Hidden' : ' · Visible')));
      };
      button.onclick = () => { p.show(!p.off); update(); };
      p.show(p.disabled);
      return button;
    });
    const action = (label, onclick) => h('button', { class: 'link', onclick }, label);
    return h('details', { open: m.pid === mod.models[app.which]?.pid || models.length === 1 },
      h('summary', {}, m.name || m.path, ` · ${m.parts.length}`),
      m.issue || h('div', { class: 'bulk' },
        index >= 0 && !app.stage.none && action('Preview', () => app.select(mod.id, index)),
        action('Show all', () => { m.parts.forEach((p) => p.show(false)); update(); }),
        action('Reset', () => { m.parts.forEach((p) => p.show(p.disabled)); update(); })),
      h('div', { class: 'parts' }, rows));
  });
  swap(list, sections.length ? sections : 'No editable meshes found.');
  update();
  go.onclick = async () => {
    go.disabled = true;
    const off = Object.fromEntries(changes().map((m) => [m.pid, m.parts.flatMap((p, i) => p.off ? [i] : [])]));
    if (!await app.act('without', { id: mod.id, off })) update();
  };
  app.sheet.body.addEventListener('jobend', update);
}
