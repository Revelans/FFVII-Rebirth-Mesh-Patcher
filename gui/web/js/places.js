// Which of the game's own costumes or weapons a mod should replace.

import { address, get, upload } from './api.js';
import { h, icon, swap } from './dom.js';
import { TILE } from './portraits.js';

const SAY = {
  move: {
    title: () => 'Change slot',
    text: 'Pick what it should replace in the game. More than one is fine.',
    button: 'Save to selected slots',
  },
  to_pak: {
    title: () => 'Convert to pak',
    text: 'Use this mod without Dresscode. Pick which game slots to replace. Each variant is exported separately.',
    button: 'Save pak copy',
  },
};

export async function places(app, mod, action) {
  const say = SAY[action];
  const go = h('button', { class: 'main', disabled: true }, icon('spark'), say.button);
  app.sheet.open({
    title: say.title(mod), text: say.text, about: mod.id,
    body: [h('p', { class: 'setup' }, 'Checking slots…')],
    foot: [go, h('p', {}, mod.origin ? 'Saves a new folder beside the source.' : `Saves a copy in ${app.state.out_dir}`)],
  });
  const { body } = app.sheet;
  let list;
  try {
    list = (await get('places', { id: mod.id })).places;
  } catch (e) { swap(body, e.message); return; }
  if (!body.isConnected) return;
  list = list.filter((p) => p.choices.length > 1 || action === 'to_pak');
  if (!list.length && action !== 'to_pak') {
    swap(body, h('div', { class: 'nothing' }, h('b', {}, 'Nothing to pick from'), 'This mod does not replace one of the game\u2019s own costumes or weapons, or the character has only one.'));
    return;
  }
  const picks = list.map((p) => new Set(action === 'to_pak' ? [p.folder] : []));
  const counts = list.map(() => h('b'));
  const paints = list.map(() => []);
  const update = () => {
    go.disabled = action === 'to_pak' ? picks.some((s) => !s.size)
      : !picks.some((s, i) => s.size && !(s.size === 1 && s.has(list[i].folder)));
    counts.forEach((b, i) => { b.textContent = `${picks[i].size} selected`; });
  };
  const select = (i, all) => {
    picks[i] = new Set(all ? list[i].choices.map((c) => c.folder) : []);
    paints[i].forEach((paint) => paint());
    update();
  };
  swap(body, !list.length && h('p', { class: 'setup' }, 'The converter will use the original weapon or outfit slots. No slot selection is needed.'), list.map((p, i) => [
    h('h4', {}, `${p.who} · ${p.name}`),
    p.paks.length > 0 && h('p', { class: 'setup' }, p.paks.join(', ')),
    h('div', { class: 'bulk' }, counts[i],
      h('button', { class: 'link', onclick: () => select(i, true) }, 'Select all'),
      h('button', { class: 'link', onclick: () => select(i, false) }, 'Clear')),
    h('div', { class: 'slots' }, p.choices.map((c) => {
      const t = h('button', { class: 'tile empty', 'aria-pressed': 'false' },
        action === 'move' && c.folder === p.folder && h('span', { class: 'tag' }, 'Now'),
        h('span', { class: 'tick' }, icon('check')),
        h('span', { class: 'cap' }, h('b', {}, c.name)));
      const paint = () => { const on = picks[i].has(c.folder); t.classList.toggle('on', on); t.setAttribute('aria-pressed', String(on)); };
      t.onclick = () => {
        if (picks[i].has(c.folder)) picks[i].delete(c.folder); else picks[i].add(c.folder);
        paint(); update();
      };
      paints[i].push(paint);
      paint();
      if (!app.stage.none && app.state.has_game) picture(app, t, c);
      else t.classList.remove('empty');
      return t;
    })),
  ]));
  update();
  body.addEventListener('jobend', update);
  go.onclick = async () => {
    go.disabled = true;
    const got = await app.act(action, {
      id: mod.id,
      picks: list.map((p, i) => ({ kind: p.kind, folder: p.folder, to: [...picks[i]] })).filter((p) => p.to.length),
    });
    if (!got) go.disabled = false;
  };
}

// The game's own costumes, drawn like everything else and kept.
async function picture(app, tile, choice) {
  const put = (src) => app.panel.put(tile, src);
  if (choice.drawn) { put(address('portrait', { pid: choice.pid })); return; }
  const key = `stock-${choice.pid}`;
  if (app.panel.pictures.has(key)) { put(app.panel.pictures.get(key)); return; }
  try {
    const blob = await app.portraits.want(key, { id: '', pid: choice.pid, ...TILE }, { now: true });
    app.panel.pictures.set(key, URL.createObjectURL(blob));
    put(app.panel.pictures.get(key));
    upload('keep', { pid: choice.pid }, blob).catch(() => {});
  } catch { tile.classList.remove('empty'); }
}
