import { h, icon, path, plural, swap } from './dom.js';
import { ask } from './sheet.js';

export const target = (old) => old ? '1.004' : '1.005';
export const verb = (old) => old ? 'Unpatch' : 'Patch';

export function review(app, undo = false, one = null) {
  const old = app.state.old_game;
  const label = undo ? 'Restore' : verb(old);
  const eligible = [...app.mods.values()].filter((m) => m.kind !== 'framework'
    && (undo ? m.undo : m.state === 'needs_fix')
    && (!one || m.id === one.id || (!undo && one.origin_path && m.origin_path === one.origin_path)));
  const visible = new Set(app.panel.shown);
  const filtered = !one && (app.panel.filter !== 'all' || app.panel.search.value.trim());
  const initial = filtered ? eligible.filter((m) => visible.has(m.id)) : eligible;
  let copies = !undo && (one ? !!one.origin : !initial.some((m) => !m.origin));
  let beside = true;
  const selected = new Set(initial.filter((m) => one ? m.id === one.id : copies || !m.origin).map((m) => m.id));
  const go = h('button', { class: 'main' });
  const note = h('p');
  const where = h('div', { class: 'destination' });
  const list = h('div');
  const link = (name, onclick) => h('button', { class: 'link', onclick }, name);
  const picked = () => eligible.filter((m) => selected.has(m.id) && (copies || m.in_place));
  const singleSource = (mods) => mods[0]?.origin && mods.every((m) => m.origin_path === mods[0].origin_path);
  const update = () => {
    const mods = picked(), n = mods.length;
    go.disabled = !n;
    const suffix = copies ? (n === 1 ? ' as a copy' : ' as copies') : '';
    swap(go, icon(undo ? 'undo' : copies ? 'copy' : 'spark'), n ? `${label} ${plural(n, 'mod')}${suffix}` : 'Select mods');
    note.textContent = copies ? 'Originals stay untouched. Copies are not installed.'
      : undo ? 'Replaces the current files with their backups.' : 'Close the game first. Originals are backed up.';
    const dirs = [...new Set(mods.map((m) => undo ? m.undo_dir : m.backup_dir))];
    const near = singleSource(mods);
    const out = near && beside ? mods[0].copy_dir : `${app.state.out_dir}\\${old ? 'Unpatched' : 'Patched'} Mods`;
    swap(where, copies ? [
      h('b', {}, 'New folder'), h('p', {}, path(out)),
      near && link(beside ? 'Use output folder' : 'Save beside source', () => { beside = !beside; update(); }),
      link('Change output folder', async () => {
        if ((await app.choose('out'))?.chosen) { beside = false; update(); }
      }),
      h('p', {}, 'A number is added if the folder exists. Unselected variants in the same download are copied unchanged.'),
    ] : [
      h('b', {}, undo ? 'Restore from' : 'Back up to'),
      (dirs.length ? dirs : [app.state.backups]).map((d) => h('p', {}, path(d))),
      undo && link('Find older backups', async () => {
        if ((await app.choose('backup'))?.chosen) {
          app.sheet.close();
          app.toast('Rescanning for originals. Open Restore again to review matches.');
        }
      }),
    ]);
  };
  const draw = () => {
    const available = eligible.filter((m) => copies || m.in_place);
    const groups = new Map();
    for (const m of available) {
      const group = m.origin_path || `Installed · ${app.state.game}`;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(m);
    }
    const select = (all) => { selected.clear(); if (all) available.forEach((m) => selected.add(m.id)); draw(); };
    const mode = (copy, text) => h('button', { class: copy === copies ? 'on' : '', 'aria-pressed': String(copy === copies),
      onclick: () => { copies = copy; draw(); } }, text);
    swap(list,
      !undo && eligible.some((m) => m.in_place) && h('div', { class: 'either' }, mode(false, 'In place'), mode(true, 'Save copies')),
      !undo && eligible.some((m) => !m.in_place) && h('p', { class: 'setup' }, 'Archives and protected folders require Save copies.'),
      !eligible.length && h('p', { class: 'setup' }, undo ? 'No matching backups for this target. Open the original folder if you patched a download in place.' : 'No mods need this change.'),
      filtered && h('p', { class: 'setup' }, 'This list includes mods outside your filter. Check the selection before continuing.'),
      available.length > 1 && h('div', { class: 'bulk' }, h('b', {}, `${selectedCount()} selected`), link('Select all', () => select(true)), link('Clear', () => select(false))),
      [...groups].map(([group, mods]) => [
        h('div', { class: 'source' }, path(group)),
        mods.map((m) => h('label', { class: 'pick' },
          (!one || eligible.length > 1) && h('input', { type: 'checkbox', checked: selected.has(m.id), onchange: (e) => {
            if (e.target.checked) selected.add(m.id); else selected.delete(m.id);
            const count = list.querySelector('.bulk b');
            if (count) count.textContent = `${selectedCount()} selected`;
            update();
          } }),
          h('span', {}, h('b', {}, m.title), h('small', {}, path(m.origin ? m.relative : m.file.slice(app.state.game.length + 1)))))),
      ]));
    function selectedCount() { return available.filter((m) => selected.has(m.id)).length; }
    update();
  };
  go.onclick = async () => {
    const mods = picked();
    if (!mods.length) return;
    if (undo && !await ask({ title: `Restore ${plural(mods.length, 'mod')}?`,
      text: 'The saved originals will replace your current files. Those originals may need patching again before you play.',
      yes: 'Restore backups', no: 'Cancel', warm: true })) return;
    go.disabled = true;
    const result = await app.act('batch', { action: undo ? 'undo' : copies ? 'copies' : 'fix',
      selected: Object.fromEntries(mods.map((m) => [m.id, m.stamp])), old_game: old,
      beside: !!(copies && beside && singleSource(mods)) });
    if (result && list.isConnected) app.sheet.close();
    else go.disabled = false;
  };
  app.sheet.open({
    title: undo ? 'Restore backups' : `${label} for ${target(old)}`,
    text: undo ? `Undo a previous ${verb(old).toLowerCase()} using a matching original.`
      : old ? 'Convert newer meshes for game version 1.004. No previous backup is needed.'
        : 'Update older meshes for game version 1.005.',
    about: one?.id, body: [list, where], foot: [go, note],
  });
  draw();
}
