// Switching pieces of a model off, live on the stage, and saving it that way.

import { h, icon, plural, swap } from './dom.js';

const nameOf = (slot) => (slot || '')
  .replace(/^(PC|WE|NP)\d{4}_\d{2}_?/i, '').replace(/_/g, ' ')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim();

export function parts(app, mod) {
  const model = app.stage.model;
  if (!model) { app.toast('Wait until the model is on the stage.'); return; }
  const { info } = model;
  const { pid } = mod.models[app.which];
  if (!info.editable) {
    app.toast('This model is stored in a way that would bring the parts back in the distance, so they cannot be left out.', true);
    return;
  }
  const off = new Set(info.parts.flatMap((p, i) => (p.off ? [i] : [])));
  const before = [...off].join();
  const names = info.parts.map((p, i) => nameOf(info.materials[p.material]?.slot) || `Part ${i + 1}`);
  const go = h('button', { class: 'main', disabled: true }, icon('spark'), 'Save it like this');
  go.onclick = async () => {
    go.disabled = true;
    if (!await app.act('without', { id: mod.id, off: { [pid]: [...off] } })) go.disabled = false;
  };
  const update = () => {
    go.disabled = [...off].sort((a, b) => a - b).join() === before || off.size >= info.parts.length;
  };
  const rows = info.parts.map((p, i) => {
    const b = h('button', { class: 'part' });
    const paint = () => {
      b.classList.toggle('off', off.has(i));
      swap(b, icon(off.has(i) ? 'hide' : 'eye'), h('div', {}, h('b', {}, names[i]), h('small', {}, plural(p.count / 3, 'triangle'))));
    };
    b.onclick = () => {
      if (off.has(i)) off.delete(i); else off.add(i);
      app.stage.setPart(i, !off.has(i));
      paint(); update();
    };
    b.onpointerenter = () => app.stage.point(i);
    b.onpointerleave = () => app.stage.point(-1);
    paint();
    return b;
  });
  app.sheet.open({
    title: 'Leave parts out', about: mod.id,
    text: 'Click a part to hide it. Point at one to see where it is.',
    body: [h('div', { class: 'parts' }, rows)],
    foot: [go, h('p', {}, 'Your mod stays as it is. The new version is a separate copy.')],
    closed: () => {
      app.stage.point(-1);
      if (app.stage.model === model) info.parts.forEach((p, i) => app.stage.setPart(i, !p.off));
    },
  });
}
