// The words on the stage: what is standing there, whether it works, and what
// can be done with it.

import { address } from './api.js';
import { h, icon, megabytes, swap } from './dom.js';
import { places } from './places.js';
import { parts } from './parts.js';

const KIND = { costume: 'Costume', weapon: 'Weapon', textures: 'Textures', other: 'Extras', framework: 'Costume menu' };

export class Detail {
  constructor(app, el, views, frame) {
    Object.assign(this, { app, el, frame, viewsBox: views, note: '' });
  }

  verdict(m) {
    const old = this.app.state.old_game;
    if (m.kind === 'framework') return ['The menu your Dresscode costumes appear in', ''];
    return {
      checking: ['Reading it', ''],
      needs_fix: old ? ['Will crash your game', 'made for update 1.005'] : ['Needs fixing', 'made before game update 1.005'],
      patched: ['Works with your game', old ? 'version 1.004' : 'version 1.005 and newer'],
      none: ['Nothing to fix', 'there is no model inside'],
      error: ['Could not be read', ''],
    }[m.state];
  }

  show(fresh = false) {
    const { app } = this, m = app.mod;
    if (!m) { this.invite(); return; }
    const model = m.models[app.which];
    const [head, tail] = this.verdict(m);
    const who = (model?.who ? [model.who] : m.who).join(' & ');
    const mb = m.size ? megabytes(m.size) : '';
    const about = [m.author && `by ${m.author}`, m.kind !== 'framework' && (m.format === 'dresscode' ? 'Dresscode mod' : 'Pak mod'), mb].filter(Boolean);
    const line = h('div', { class: 'by' });
    about.forEach((x, i) => line.append(...(i ? [h('i', {}, '/'), x] : [x])));
    this.el.classList.toggle('rise', fresh);
    if (fresh) { this.el.style.animation = 'none'; void this.el.offsetWidth; this.el.style.animation = ''; }
    swap(this.el,
      m.models.length > 1 && h('div', { class: 'turner' },
        h('button', { 'aria-label': 'Previous model', onclick: () => app.turn(-1) }, icon('left')),
        h('div', {}, model.label, h('small', {}, `${app.which + 1} / ${m.models.length}`)),
        h('button', { 'aria-label': 'Next model', onclick: () => app.turn(1) }, icon('right'))),
      h('div', { class: 'kicker' }, [who, m.state !== 'checking' && KIND[m.kind]].filter(Boolean).join('  \u2022  ')),
      h('h1', { class: m.title.length > 26 ? 'long' : '' }, m.title),
      line,
      h('div', { class: 'verdict' }, h('i', { class: `orb ${m.state}` }), h('div', {}, head, tail && h('span', {}, `, ${tail}`))),
      (m.detail || this.note) && h('div', { class: 'warn' }, icon('warn'), h('div', {}, m.detail || this.note)),
      m.missing.length > 0 && h('div', { class: 'warn' }, icon('warn'), h('div', {}, `Needs ${m.missing.join(' and ')}, which is not installed. Without it, parts of this mod stay grey.`)),
      this.actions(m));
    app.lift();
  }

  // With nothing to show yet, the stage says what it is for.
  invite() {
    const { app } = this;
    if (app.mods.size || !app.state.can_read) { swap(this.el); return; }
    swap(this.el,
      h('div', { class: 'kicker' }, 'The stage is yours'),
      h('h1', {}, 'Drop a mod here'),
      h('p', { class: 'invite' }, 'A folder, .zip, .7z or .rar. See it in 3D, fix it for your game, or give it another costume to replace.'),
      h('div', { class: 'acts' }, h('button', { class: 'soft', onclick: () => app.openMod() }, icon('plus'), 'Open a mod')));
  }

  actions(m) {
    const { app } = this, old = app.state.old_game;
    const busy = app.job?.state === 'running';
    const loose = m.source === 'drop' || m.source === 'made';
    const soft = (pic, text, fn, off) => h('button', { class: 'soft', disabled: busy || off, onclick: fn }, icon(pic), text);
    const bare = (pic, text, fn) => h('button', { class: 'soft bare', title: text, 'aria-label': text, disabled: busy, onclick: fn }, icon(pic));
    const out = [];
    if (m.state === 'needs_fix') {
      const text = loose ? (old ? 'Make a 1.004 copy' : 'Make a fixed copy') : (old ? 'Convert this mod' : 'Fix this mod');
      out.push(h('button', { class: 'main warm', disabled: busy, onclick: () => app.act('fix', { id: m.id }) }, icon('spark'), text));
    }
    if (m.undo) out.push(soft('undo', 'Undo the fix', () => app.act('undo', { id: m.id })));
    const readable = m.models.length > 0 && m.state !== 'error' && m.kind !== 'framework';
    if (readable && m.format === 'dresscode') {
      out.push(soft('pin', 'Wear it without Dresscode', () => places(app, m, 'to_pak')));
    } else if (readable) {
      out.push(soft('swap', m.kind === 'weapon' ? 'Use on another weapon' : 'Use on another costume', () => places(app, m, 'move')));
    }
    if (readable && !app.stage.none) out.push(soft('layers', 'Leave parts out', () => parts(app, m)));
    if (readable && m.format === 'pak') out.push(soft('hanger', 'Add to the Dresscode menu', () => app.act('draft', { id: m.id })));
    out.push(bare('folder', 'Show the files', () => app.act('open', { what: 'mod', id: m.id })));
    if (loose) out.push(bare('close', 'Take it off the list', () => app.act('forget', { id: m.id })));
    return h('div', { class: 'acts' }, out);
  }

  trouble(text) {
    this.note = text && `The model could not be shown: ${text}`;
    if (text) this.show();
  }

  // --- the buttons for looking closer --------------------------------------------

  views(on) {
    const m = this.app.stage.model;
    if (!on || !m) { swap(this.viewsBox); return; }
    const { person, marks } = m.info;
    const list = [['full', 'Whole model', 'body']];
    if (person && marks.chest) list.push(['upper', 'Upper body', 'upper']);
    if (person && marks.head) list.push(['face', 'Face', 'face']);
    if (list.length < 2) { swap(this.viewsBox); return; }
    swap(this.viewsBox, list.map(([key, label, pic]) => h('button', {
      class: key === 'full' ? 'on' : '', 'aria-label': label,
      onclick: (e) => {
        this.app.stage.view(key);
        for (const b of this.viewsBox.children) b.classList.toggle('on', b === e.currentTarget);
      },
    }, icon(pic))));
  }

  arrived() { this.views(true); }

  // A mod without a model still has something to show: its largest picture.
  poster(none) {
    const m = this.app.mod;
    const art = none === undefined && m && (!m.models.length || this.app.stage.none)
      && (m.models[this.app.which]?.art || m.art[0]);
    this.frame.hidden = !art;
    swap(this.frame);
    if (art) this.frame.append(h('img', { alt: '', src: address('art', { id: m.id, pid: art, max: 1024, v: m.stamp }), onerror: () => { this.frame.hidden = true; } }));
  }
}
