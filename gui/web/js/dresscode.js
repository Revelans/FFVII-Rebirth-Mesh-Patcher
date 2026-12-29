// Turning a pak mod into one for the Dresscode menu: names, and a picture for
// every costume, drawn from the model unless the user has a better one.

import { upload } from './api.js';
import { h, icon } from './dom.js';
import { field, toggle } from './sheet.js';

const SIDE = 1024;

const load = (blob) => URL.createObjectURL(blob);

// Any picture the browser can open, as a square PNG.
async function square(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const c = h('canvas', { width: SIDE, height: SIDE });
  const pen = c.getContext('2d');
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 4, side, side, 0, 0, SIDE, SIDE);
  return new Promise((done) => { c.toBlob(done, 'image/png'); });
}

export function dresscode(app, { draft, form, entry, restore }) {
  const mod = app.mods.get(entry);
  if (!mod) return;
  const pictures = {};                      // what is sent along
  let done = false;

  const shot = (name, label, draw) => {
    const pick = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const box = h('button', { class: 'shot', title: label, onclick: () => pick.click() }, h('span', {}, 'Change'), pick);
    const put = (blob) => {
      pictures[name] = blob;
      box.querySelector('img')?.remove();
      box.prepend(h('img', { alt: '', src: load(blob) }));
    };
    pick.onchange = async () => {
      try { if (pick.files[0]) put(await square(pick.files[0])); } catch { app.toast('That picture could not be opened.', true); }
    };
    if (draw && !restore) draw(put);
    return Object.assign(box, { put });
  };

  const name = field('Name in the menu', form.name, { maxLength: 120 });
  const author = field('Made by', form.author || app.state.author, { maxLength: 120, placeholder: 'You, or the original author' });
  const about = field('Description', form.description, { rows: 2 });
  const icons = shot('icon', 'The mod\u2019s picture');

  const outfits = form.outfits.map((o, i) => {
    const title = field('', o.name, { maxLength: 120, 'aria-label': 'Costume name' });
    const text = field('', o.description, { placeholder: 'A line below it (optional)', 'aria-label': 'Costume description' });
    const pic = shot(o.folder, 'The costume\u2019s picture', async (put) => {
      const model = mod.models.find((m) => m.pid === o.pid);
      const from = model ? { id: mod.id, pid: model.pid } : null;
      if (!from) return;
      try {
        const blob = await app.portraits.want(`card-${mod.id}-${o.pid}`, { ...from, w: SIDE, h: SIDE, largest: 2048, look: 'card' }, { now: true });
        if (done || pictures[o.folder]) return;
        put(blob);
        if (!i && !pictures.icon) icons.put(blob);
      } catch { /* the menu shows its own placeholder */ }
    });
    return { o, title, text, el: h('div', { class: 'outfit' }, pic, h('div', {}, title, text)) };
  });

  // Add-on files: each menu entry wears one or more of them.
  const combos = [];
  const list = h('div');
  const add = (label = '', chosen = []) => {
    const on = new Set(chosen);
    const title = field('', label, { placeholder: 'Name in the menu', 'aria-label': 'Option name' });
    const el = h('div', { class: 'combo' },
      h('div', { class: 'line' }, title, h('button', { class: 'round', 'aria-label': 'Remove', onclick: () => { combos.splice(combos.indexOf(me), 1); el.remove(); } }, icon('close'))),
      h('div', { class: 'chips' }, form.parts.map((p) => {
        const c = h('button', { class: `chip${on.has(p) ? ' on' : ''}` }, p.replace(/_P$/, '').replace(/_/g, ' '));
        c.onclick = () => { if (on.has(p)) on.delete(p); else on.add(p); c.classList.toggle('on'); };
        return c;
      })));
    const me = { value: () => ({ name: title.input.value, parts: [...on] }) };
    combos.push(me);
    list.append(el);
  };
  const ready = form.variants.filter((v) => !v.parts.every((p) => form.parts.includes(p)));
  form.variants.filter((v) => !ready.includes(v)).forEach((v) => add(v.name, v.parts));
  if (!form.variants.length && form.parts.length && form.parts.length <= 6) {
    form.parts.forEach((p) => add(p.replace(/_P$/, '').replace(/_/g, ' '), [p]));
  }
  let stackable = form.stackable;
  const options = h('div', { hidden: stackable }, list,
    h('button', { class: 'soft', style: 'width:100%', onclick: () => add() }, icon('plus'), 'Add an option'));

  const go = h('button', { class: 'main' }, icon('hanger'), 'Make the Dresscode mod');
  go.onclick = async () => {
    if (!name.input.value.trim()) { name.input.focus(); app.toast('Give it a name first.', true); return; }
    go.disabled = true;
    try {
      for (const [k, blob] of Object.entries(pictures)) await upload('picture', { draft, name: k }, blob);
    } catch (e) { app.toast(e.message, true); go.disabled = false; return; }
    done = true;
    const got = await app.act('publish', {
      draft,
      form: {
        name: name.input.value, author: author.input.value, description: about.input.value, stackable,
        outfits: outfits.map(({ o, title, text }) => ({ folder: o.folder, name: title.input.value, description: text.input.value })),
        variants: [...ready, ...combos.map((c) => c.value())],
      },
    });
    if (!got) { done = false; go.disabled = false; }
  };

  const top = h('div', { class: 'outfit' }, icons, h('div', {}, name, author));
  app.sheet.open({
    title: 'Add to the Dresscode menu', about: mod.id,
    text: restore ? 'This one came from a Dresscode mod. Leave everything as it is to get the original back exactly.'
      : 'It becomes a costume you pick in the menu, so it no longer replaces anything.',
    body: [h('h4', {}, 'The mod'), top, about,
      outfits.length > 0 && [h('h4', {}, outfits.length > 1 ? 'Costumes' : 'The costume'), outfits.map((x) => x.el)],
      ready.length > 0 && [h('h4', {}, 'Weapons'), h('p', { class: 'setup' }, `${ready.map((v) => v.name).join(', ')}. ${ready.length > 1 ? 'These get their' : 'It gets its'} own place in the weapons menu.`)],
      form.parts.length > 0 && [h('h4', {}, 'Options in the menu'), options,
        h('div', { class: 'row' }, h('div', {}, h('b', {}, 'Keep the add-ons as files'), h('p', {}, 'They stay separate paks you drop in and out, as before.')),
          toggle('Keep the add-ons as files', stackable, (on) => { stackable = on; options.hidden = on; }))]],
    foot: [go, h('p', {}, 'Your mod stays as it is. The new version is a separate copy.')],
    closed: () => { if (!done) app.act('discard', { draft }); },
  });
}
