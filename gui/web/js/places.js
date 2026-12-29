// Which of the game's own costumes or weapons a mod should replace.

import { address, get, upload } from './api.js';
import { h, icon, swap } from './dom.js';
import { TILE } from './portraits.js';

const SAY = {
  move: {
    title: (m) => (m.kind === 'weapon' ? 'Use on another weapon' : 'Use on another costume'),
    text: 'Pick what it should replace in the game. More than one is fine.',
    button: 'Make the new version',
  },
  to_pak: {
    title: () => 'Wear it without Dresscode',
    text: 'It becomes a pak mod that is always worn in place of one of the game\u2019s own costumes. Pick which.',
    button: 'Make the pak',
  },
};

export async function places(app, mod, action) {
  const say = SAY[action];
  const go = h('button', { class: 'main', disabled: true }, icon('spark'), say.button);
  app.sheet.open({
    title: say.title(mod), text: say.text, about: mod.id,
    foot: [go, h('p', {}, 'Your mod stays as it is. The new version is a separate copy.')],
  });
  const { body } = app.sheet;
  let list;
  try {
    list = (await get('places', { id: mod.id })).places;
  } catch (e) { app.toast(e.message, true); app.sheet.close(); return; }
  if (!body.isConnected) return;
  list = list.filter((p) => p.choices.length > 1 || action === 'to_pak');
  if (!list.length) {
    swap(body, h('div', { class: 'nothing' }, h('b', {}, 'Nothing to pick from'), 'This mod does not replace one of the game\u2019s own costumes or weapons, or the character has only one.'));
    return;
  }
  const picks = list.map((p) => new Set(action === 'to_pak' ? [p.folder] : []));
  const update = () => { go.disabled = !picks.some((s, i) => s.size && !(action === 'move' && s.size === 1 && s.has(list[i].folder))); };
  swap(body, list.map((p, i) => [
    h('h4', {}, list.length > 1 || action === 'to_pak' ? p.who : `Now replaces ${p.who}\u2019s ${p.name}`),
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
      paint();
      picture(app, t, c);
      return t;
    })),
  ]));
  update();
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
