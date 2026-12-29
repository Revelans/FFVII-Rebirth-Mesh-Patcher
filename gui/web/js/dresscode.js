// Turning a pak mod into one for the Dresscode menu: names, and a picture for
// every costume, drawn from the model unless the user has a better one.

import { upload } from './api.js';
import { h, icon, plural, swap } from './dom.js';
import { ask, field, toggle } from './sheet.js';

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
  bitmap.close();
  return new Promise((done) => { c.toBlob(done, 'image/png'); });
}

export function dresscode(app, { draft, form, entry, restore, costume }) {
  const mod = app.mods.get(entry);
  if (!mod) { app.act('discard', { draft }); return; }
  const pictures = Object.create(null);                      // what is sent along
  let done = false, exact = restore;
  const urls = [];

  const shot = (name, label, draw, existing = false) => {
    const pick = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const box = h('button', { class: 'shot', title: label, 'aria-label': label, onclick: (e) => { if (e.target !== pick) pick.click(); } }, h('span', {}, existing ? 'Replace image' : 'Add image'), pick);
    const put = (blob) => {
      pictures[name] = blob;
      box.querySelector('img')?.remove();
      const url = load(blob);
      urls.push(url);
      box.querySelector('span').textContent = 'Change';
      box.prepend(h('img', { alt: '', src: url }));
    };
    pick.onchange = async () => {
      try { if (pick.files[0]) put(await square(pick.files[0])); } catch { app.toast('That picture could not be opened.', true); }
    };
    if (draw && !existing && !restore) draw(put);
    return Object.assign(box, { put });
  };

  const name = field('Name in the menu', form.name, { maxLength: 120 });
  const author = field('Made by', form.author || app.state.author, { maxLength: 120, placeholder: 'You, or the original author' });
  const about = field('Description', form.description, { rows: 2 });
  const icons = shot('icon', 'Menu icon', null, form.icon);
  const category = field('Category', form.category, { maxLength: 120 });
  const version = field('Version', form.version, { maxLength: 120 });
  const base = h('select', { 'aria-label': 'Base outfit' }, form.costumes.map((c) =>
    h('option', { value: c.folder, selected: c.folder === costume }, c.name)));

  const outfits = form.outfits.map((o, i) => {
    const title = field('', o.name, { maxLength: 120, 'aria-label': 'Costume name' });
    const text = field('', o.description, { placeholder: 'A line below it (optional)', 'aria-label': 'Costume description' });
    const pic = shot(o.folder, 'The costume\u2019s picture', async (put) => {
      const source = app.mods.get(o.source) || mod;
      const model = source.models.find((m) => m.pid === o.pid);
      const from = model ? { id: source.id, pid: model.pid } : null;
      if (!from || app.stage.none) return;
      try {
        const blob = await app.portraits.want(`card-${source.id}-${o.pid}`, { ...from, w: SIDE, h: SIDE, largest: 2048, look: 'card' }, { now: true });
        if (done || pictures[o.folder]) return;
        put(blob);
        if (!i && !pictures.icon && !form.icon) icons.put(blob);
      } catch { /* the menu shows its own placeholder */ }
    }, o.picture);
    return { o, title, text, el: h('div', { class: 'outfit' }, pic, h('div', {}, h('small', {}, o.pak), title, text)) };
  });

  const link = (label, onclick) => h('button', { class: 'link', onclick }, label);
  const labelOf = (p) => p.replace(/_P$/, '').replace(/_/g, ' ');
  const combos = [];
  const list = h('div');
  const status = h('p', { class: 'setup' });
  const unused = () => form.parts.filter((p) => !combos.some((c) => c.chosen.has(p)));
  const count = () => {
    const left = unused();
    swap(status, `${plural(combos.length, 'variant')} · ${plural(left.length, 'unused pak')}`,
      left.length > 0 && [h('br'), left.map(labelOf).join(', ')]);
  };
  const chips = (choices, selected) => h('div', { class: 'chips' }, choices.map(([id, label]) => {
    const b = h('button', { class: 'chip', title: id }, label);
    const paint = () => {
      b.classList.toggle('on', selected.has(id));
      b.setAttribute('aria-pressed', String(selected.has(id)));
    };
    b.onclick = () => {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      paint(); count();
    };
    paint();
    return b;
  }));
  const add = (v = {}) => {
    const chosen = new Set(v.parts || []);
    const only = new Set(v.outfit || []);
    const title = field('', v.name, { placeholder: 'Variant name', maxLength: 120, 'aria-label': 'Variant name' });
    const description = field('', v.description, { placeholder: 'Description (optional)', 'aria-label': 'Variant description' });
    const value = () => ({ name: title.input.value.trim(), description: description.input.value, parts: [...chosen], outfit: [...only] });
    const me = { value, chosen, input: title.input };
    const el = h('div', { class: 'combo' },
      h('div', { class: 'line' }, title, h('button', { class: 'round', title: 'Remove variant', 'aria-label': 'Remove variant',
        onclick: () => { combos.splice(combos.indexOf(me), 1); el.remove(); count(); } }, icon('close'))),
      description,
      chips(form.parts.map((p) => [p, labelOf(p)]), chosen),
      outfits.length > 1 && [h('p', { class: 'setup' }, 'Limit to outfits · leave empty for all'),
        chips(form.outfits.map((o) => [o.folder, o.name]), only)],
      link('Duplicate', () => add({ ...value(), name: `${value().name} copy` }).focus()));
    combos.push(me);
    list.append(el);
    count();
    return me.input;
  };
  form.variants.forEach(add);
  const fill = () => unused().forEach((p) => add({ name: labelOf(p), parts: [p] }));
  if (form.new && !form.variants.length && form.parts.length <= 6) fill();
  count();
  let stackable = !!form.stackable && !!outfits.length;
  const options = h('div', { hidden: stackable },
    h('p', { class: 'setup' }, 'Each variant adds a menu entry. Select one or more paks to combine them.'),
    list, status, h('div', { class: 'two' },
      h('button', { class: 'soft', onclick: () => add().focus() }, icon('plus'), 'Add variant'),
      h('button', { class: 'soft', onclick: fill }, 'Add unused')),
    h('details', {}, h('summary', {}, 'Pak images'), form.parts.map((p, i) =>
      h('div', { class: 'outfit' }, shot(form.picture_keys[i], p, null, form.pictured.includes(p)), h('div', {}, labelOf(p))))));
  const go = h('button', { class: 'main' }, icon('hanger'), 'Save Dresscode mod');
  const listing = h('div', {},
    h('h4', {}, 'Menu listing'), h('div', { class: 'outfit' }, icons, h('div', {}, name, author)), about,
    h('details', {}, h('summary', {}, 'Category and version'), category, version),
    form.costumes.length > 0 && [h('h4', {}, 'Base outfit for these colours'), base]);
  let split = form.split;
  const costumes = h('div', {}, h('h4', {}, 'Outfits'),
    outfits.length > 1 && h('div', { class: 'row' }, h('div', {},
      h('b', {}, 'Separate mods'), h('p', {}, 'Switch off to group the outfits as variants in one mod.')),
    toggle('Separate mods', split, (on) => { split = on; })),
    outfits.map((x) => x.el));
  const variants = h('div', {}, h('h4', {}, 'Variants'),
      form.weapons.length > 0 && h('p', { class: 'setup' }, 'Weapon entries appear in the weapons menu. Keep shared textures with their weapons.'),
      outfits.length > 0 && h('div', { class: 'row' }, h('div', {}, h('b', {}, 'Keep add-ons as files'),
        h('p', {}, 'Use optional paks in ~mods instead of variants in the menu.')),
      toggle('Keep add-ons as files', stackable, (on) => { stackable = on; options.hidden = on; })),
      options);
  const pages = [['Listing', listing]];
  if (outfits.length) pages.push([`Outfits (${outfits.length})`, costumes]);
  if (form.parts.length) pages.push(['Variants', variants]);
  const tabs = h('div', { class: 'either menu-tabs' });
  const show = (page) => {
    pages.forEach(([, content], i) => {
      content.hidden = page !== content;
      tabs.children[i].classList.toggle('on', page === content);
      tabs.children[i].setAttribute('aria-pressed', String(page === content));
    });
    if (tabs.isConnected) app.sheet.body.scrollTop = 0;
  };
  const edit = h('div', { hidden: exact }, tabs, pages.map(([label, page]) => {
    tabs.append(h('button', { onclick: () => show(page) }, label));
    return page;
  }));
  show(listing);
  const hint = h('p', { class: 'setup' });
  if (form.parts.length) {
    listing.append(hint, link('Review variants', () => show(variants)));
    swap(hint, `${plural(form.parts.length, 'optional pak')} available. Choose which combinations appear in the menu.`);
  }
  go.onclick = async () => {
    if (!exact) {
      if (!name.input.value.trim()) { show(listing); name.input.focus(); app.toast('Give the mod a name first.', true); return; }
      if (!stackable) {
        const bad = combos.find((c) => !c.value().name || !c.chosen.size);
        if (bad) { show(variants); bad.input.focus(); app.toast('Give each variant a name and select at least one pak.', true); return; }
        if (!outfits.length && !combos.length) { show(variants); app.toast('Add a weapon variant first.', true); return; }
        if (unused().length && !await ask({ title: 'Leave unused paks out?', text: unused().join(', '), yes: 'Leave out', no: 'Review' })) { show(variants); return; }
      }
    }
    go.disabled = true;
    try {
      if (!exact) for (const [k, blob] of Object.entries(pictures)) await upload('picture', { draft, name: k }, blob);
    } catch (e) { app.toast(e.message, true); go.disabled = false; return; }
    done = true;
    const result = await app.act('publish', { draft, form: exact ? { restore: true } : {
      name: name.input.value, author: author.input.value, description: about.input.value,
      category: category.input.value, version: version.input.value, costume: base.value, stackable, split,
      outfits: outfits.map(({ o, title, text }) => ({ folder: o.folder, name: title.input.value, description: text.input.value })),
      variants: combos.map((c) => c.value()),
    } });
    if (!result) { done = false; go.disabled = false; }
  };
  app.sheet.open({
    title: 'Convert to Dresscode', about: mod.id,
    text: 'Create a menu mod from the paks in this source. Dresscode must be installed to use it.',
    body: [restore && h('div', { class: 'row' }, h('div', {}, h('b', {}, 'Restore original menu'),
      h('p', {}, 'Use the saved conversion record. Switch off to edit the listing and variants.')),
    toggle('Restore original menu', exact, (on) => { exact = on; edit.hidden = on; })), edit],
    foot: [go, h('p', {}, mod.origin ? 'Saves a new folder beside the source.' : `Saves a copy in ${app.state.out_dir}`)],
    closed: () => { urls.forEach((url) => URL.revokeObjectURL(url)); if (!done) app.act('discard', { draft }); },
  });
  app.sheet.body.addEventListener('jobend', ({ detail }) => {
    if (detail.kind === 'convert' && detail.state !== 'done') { done = false; go.disabled = false; }
  });
}
