// The left panel: how the library is doing, and every mod in it.

import { address, upload } from './api.js';
import { h, icon, plural, swap } from './dom.js';
import { review, target, verb } from './batch.js';
import { TILE } from './portraits.js';

const ORDER = { needs_fix: 0, error: 1 };
const RANK = { costume: 0, weapon: 1, textures: 2, other: 3, framework: 4 };

export class Panel {
  constructor(app, el) {
    this.app = app;
    this.el = el;
    this.filter = 'all';
    this.newest = false;
    this.tiles = new Map();
    this.shown = [];
    this.pictures = new Map();              // portrait key -> address in memory
    this.heroBox = h('section', { class: 'hero' });
    this.search = h('input', {
      type: 'search', placeholder: 'Search', spellcheck: false, 'aria-label': 'Search your mods',
      oninput: () => this.pick(this.filter),
    });
    this.sortButton = h('button', { class: 'sort', title: 'Change the order', onclick: () => { this.newest = !this.newest; this.fill(); } });
    this.chips = h('div', { class: 'chips' });
    this.list = h('div', { class: 'list' });
    el.append(
      h('header', {},
        h('div', { class: 'brand' }, h('b', {}, 'Mesh Patcher'), h('span', {}, 'FFVII Rebirth')),
        h('button', { class: 'soft add-mod', onclick: () => app.openMod() }, icon('plus'), 'Open mods'),
        h('button', { class: 'round', title: 'Rescan mods (F5)', 'aria-label': 'Rescan mods', onclick: () => app.act('refresh') }, icon('refresh'), h('span', {}, 'Rescan')),
        h('button', { class: 'round', title: 'Settings', 'aria-label': 'Settings', onclick: () => app.settings() }, icon('gear'), h('span', {}, 'Settings'))),
      this.heroBox,
      h('div', { class: 'find' }, h('label', {}, icon('search'), this.search), this.sortButton),
      this.chips, this.list);
    this.watch = new IntersectionObserver((seen) => this.seen(seen), { root: this.list, rootMargin: '160px' });
    this.visible = new Set();
  }

  reset() {
    this.filter = 'all';
    this.search.value = '';
    this.fill();
  }

  // --- the card at the top ---------------------------------------------------

  heroSoon() {
    if (this.waiting) return;
    this.waiting = setTimeout(() => { this.waiting = 0; this.hero(); this.drawChips(); }, 90);
  }

  hero() {
    const { state, job } = this.app;
    if (!state) return;
    const c = state.counts, old = state.old_game;
    const say = (look, title, text, ...more) => {
      this.heroBox.className = `hero ${look}`;
      swap(this.heroBox, h('div', { class: 'top' }, h('i', { class: `orb big ${look}` }),
        h('div', {}, h('h2', {}, title), text && h('p', {}, text))), more);
      return this.heroBox.firstChild;
    };
    const bar = (done, total) => {
      const i = h('i');
      i.style.width = `${total ? Math.max(3, done / total * 100) : 0}%`;
      const b = h('div', { class: `bar${total ? '' : ' unsure'}` }, i);
      b.style.marginTop = '16px';
      return b;
    };
    if (!state.can_read) { say('error', 'Oodle is missing', 'Choose the library to read your mods.'); return; }
    if (this.app.switching) { say('checking', 'Switching game version', 'Checking compatibility…'); return; }
    if (Object.values(state.folder_scan || {}).includes('Scanning…')) {
      say('checking', 'Scanning mod folders', plural(c.all, 'mod') + ' found', bar(0, 0));
      return;
    }
    if (c.checking) {
      say('checking', 'Reading your mods', `${c.all - c.checking} of ${c.all}`, bar(c.all - c.checking, c.all));
      return;
    }
    const busy = job?.state === 'running';
    const mods = [...this.app.mods.values()];
    const n = c.needs_fix, backups = mods.filter((m) => m.undo).length;
    const downloaded = mods.filter((m) => m.origin && m.state === 'needs_fix').length;
    const action = verb(old);
    const title = n ? `${plural(n, 'mod')} to ${action.toLowerCase()}`
      : !c.all ? 'No mods yet' : c.error ? 'Check files' : 'All clear';
    const summary = n ? [n > downloaded && `${n - downloaded} installed`, downloaded && `${downloaded} not installed`].filter(Boolean).join(' · ')
      : !c.all ? 'Drop a mod or add a folder.' : `${plural(c.all, 'mod')} checked`;
    const look = n ? 'needs_fix' : c.error ? 'error' : c.all ? 'patched' : 'none';
    const restore = h('button', { class: 'soft restore', disabled: busy, onclick: () => review(this.app, true) },
      icon('undo'), backups ? `Restore (${backups})` : 'Restore');
    const top = say(look, title, summary,
      n > 0 && h('div', { class: 'batch-actions' },
        h('button', { class: 'main warm', disabled: busy, onclick: () => review(this.app) }, icon('spark'), `${action} mods`),
        restore),
      !state.has_game && h('button', { class: 'link locate', onclick: () => this.app.choose('game') }, 'Find game folder'));
    if (!n && c.all) top.append(restore);
    const mode = (backward) => h('button', {
      disabled: busy, class: old === backward ? 'on' : '', 'aria-pressed': String(old === backward),
      title: `Scan for game version ${target(backward)} without changing files`,
      onclick: async () => {
        if (old === backward) return;
        if (this.app.sheet.isOpen) this.app.sheet.close();
        this.app.card.hide();
        const state = await this.app.act('settings', { old_game: backward });
        if (state) this.app.setState(state);
      },
    }, `${verb(backward)} · ${target(backward)}`);
    this.heroBox.prepend(h('div', { class: 'either target', role: 'group', 'aria-label': 'Target game version' }, mode(false), mode(true)));
    if (job && !busy && !['search', 'draft', 'open'].includes(job.kind)) {
      top.querySelector('div').append(h('button', { class: 'link', onclick: () => this.app.card.show(job) }, 'Last result'));
    }
    const there = [...this.app.mods.values()].filter((m) => m.source === 'mods');
    const menu = there.some((m) => m.kind === 'framework') || !there.some((m) => m.menu);
    if (!menu) this.heroBox.append(h('div', { class: 'note' }, icon('warn'), h('span', {}, 'Dresscode is not installed. Without it, the costumes made for it have no menu.')));
    if (c.error) this.heroBox.append(h('div', { class: 'note' }, icon('warn'), h('span', {}, `${plural(c.error, 'mod')} could not be read. `, h('button', { class: 'link', onclick: () => this.pick('error') }, 'Show'))));
  }

  // --- filters ---------------------------------------------------------------

  pick(filter) {
    this.filter = filter;
    this.fill();
    this.list.scrollTop = 0;
    this.app.greet();
  }

  options() {
    const all = [...this.app.mods.values()];
    const count = (test) => all.filter(test).length;
    const out = [['all', 'All', all.length]];
    const add = (key, label, test, look) => {
      const n = count(test);
      if (n) out.push([key, label, n, look]);
    };
    add('needs_fix', this.app.state.old_game ? 'Unpatch' : 'Patch', (m) => m.state === 'needs_fix', 'needs_fix');
    add('error', 'Unreadable', (m) => m.state === 'error', 'error');
    add('installed', 'Installed', (m) => !m.origin);
    add('outside', 'Not installed', (m) => !!m.origin);
    for (const d of this.app.state.mod_folders || []) {
      const key = 'folder:' + d;
      const n = count((m) => m.folder === d);
      if (n || this.filter === key) out.push([key, d.split(/[\\/]/).pop() || d, n]);
    }
    add('undo', 'Backups', (m) => m.undo);
    add('patched', 'Compatible', (m) => m.state === 'patched');
    add('dresscode', 'Dresscode', (m) => m.format === 'dresscode' && m.kind !== 'framework');
    add('pak', 'Paks', (m) => m.format === 'pak' && m.kind !== 'framework');
    const people = {};
    for (const m of all) for (const w of m.who) people[w] = (people[w] || 0) + 1;
    for (const [w, n] of Object.entries(people).sort((a, b) => b[1] - a[1])) out.push([`who:${w}`, w, n]);
    add('weapon', 'Weapons', (m) => m.kind === 'weapon');
    add('rest', 'No model', (m) => !m.models.length && m.state !== 'checking');
    return out;
  }

  passes(m) {
    const f = this.filter;
    if (f === 'installed') return !m.origin;
    if (f === 'outside') return !!m.origin;
    if (f.startsWith('folder:')) return m.folder === f.slice(7);
    if (f === 'undo') return m.undo;
    if (f === 'dresscode' || f === 'pak') return m.format === f && m.kind !== 'framework';
    if (f === 'needs_fix' || f === 'error' || f === 'patched') return m.state === f;
    if (f.startsWith('who:')) return m.who.includes(f.slice(4));
    if (f === 'weapon') return m.kind === 'weapon';
    if (f === 'rest') return !m.models.length && m.state !== 'checking';
    return true;
  }

  drawChips() {
    const options = this.options();
    if (!options.some(([k]) => k === this.filter)) return false;
    const more = h('select', { 'aria-label': 'Filter mods', onchange: (e) => this.pick(e.target.value) },
      h('option', { disabled: true, selected: true }, 'Filters'),
      options.map(([key, label, n], i) => h('option', { value: key, selected: i >= 2 && key === this.filter }, `${label} (${n})`)));
    swap(this.chips, options.slice(0, 2).map(([key, label, n, look]) => h('button', {
      class: `chip${key === this.filter ? ' on' : ''}`, 'aria-pressed': String(key === this.filter), onclick: () => this.pick(key),
    }, look && h('i', { class: `orb ${look}` }), label, h('small', {}, n))), options.length > 2 && more);
    return true;
  }

  // --- the grid ----------------------------------------------------------------

  fill() {
    const { mods, state } = this.app;
    if (!state) return;
    if (!this.drawChips()) { this.filter = 'all'; this.drawChips(); }
    this.el.classList.toggle('bare', !mods.size);
    swap(this.sortButton, icon('sort'), this.newest ? 'Newest' : 'A\u2013Z');

    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = [...mods.values()].filter((m) => {
      const text = [m.title, m.author, m.key, m.origin, m.folder, m.relative, ...m.who, ...m.models.map((x) => x.label)].join(' ').toLowerCase();
      return this.passes(m) && words.every((w) => text.includes(w));
    });
    const by = (a, b) => (this.newest
      ? b.when - a.when
      : (ORDER[a.state] ?? 2) - (ORDER[b.state] ?? 2) || RANK[a.kind] - RANK[b.kind]
        || a.title.localeCompare(b.title, undefined, { numeric: true }));
    const mine = found.filter((m) => m.source === 'made');
    const dropped = found.filter((m) => m.source === 'drop' && !m.removed && !m.folder);
    const saved = found.filter((m) => m.folder).sort(by);
    const removed = found.filter((m) => m.source === 'drop' && m.removed);
    const installed = found.filter((m) => m.source === 'mods' || m.source === 'paks').sort(by);
    this.shown = [...mine, ...dropped, ...installed, ...saved, ...removed].map((m) => m.id);

    this.watch.disconnect();
    this.visible.clear();
    const section = (name, list) => list.length && [name && h('h3', {}, name),
      h('div', { class: 'grid' }, list.map((m) => this.tile(m)))];
    swap(this.list, section('Saved copies · Not installed', mine) || [], section('Opened · Not installed', dropped) || [],
      section('Installed', installed) || [], section('Mod folders · Not installed', saved) || [],
      section('Removed · Not installed', removed) || []);
    if (!this.shown.length && mods.size) {
      this.list.append(h('div', { class: 'nothing' }, h('b', {}, 'Nothing matches'), h('button', { class: 'link', onclick: () => { this.reset(); this.app.greet(); } }, 'Show everything')));
    }
    if (!state.classic) for (const id of this.shown) this.watch.observe(this.tiles.get(id));
    this.mark(false);
  }

  get columns() {
    const g = this.list.querySelector('.grid');
    return g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 1;
  }

  tile(m) {
    let t = this.tiles.get(m.id);
    if (!t) {
      t = h('button', { class: this.app.state.classic ? 'mod-row' : 'tile', onclick: () => this.app.select(m.id) });
      t.dataset.id = m.id;
      // Each stands at a place of its own in the stream.
      t.style.setProperty('--drift', `${[...m.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 101, 7)}%`);
      this.tiles.set(m.id, t);
    }
    const look = [m.stamp, m.state, m.title, m.who.join(), m.undo, m.format, m.kind, this.app.state.old_game].join('|');
    if (t.dataset.look !== look) {
      t.dataset.look = look;
      const picture = t.dataset.pic === m.stamp ? [...t.querySelectorAll('img')] : [];
      const waiting = m.state === 'checking';
      const who = m.who.join(', ') || (!waiting && { textures: 'Textures', other: 'No model', framework: 'Costume menu' }[m.kind]) || '';
      const status = { needs_fix: `Needs ${verb(this.app.state.old_game).toLowerCase()}`, patched: 'Compatible', none: 'No meshes', checking: 'Checking', error: 'Unreadable' };
      t.title = `${m.title} · ${status[m.state]}${m.undo ? ' · Backup available' : ''}`;
      t.title += '\n' + (m.origin ? 'Not installed · ' + m.origin_path : 'Installed · ' + m.file);
      t.setAttribute('aria-label', t.title);
      if (this.app.state.classic) {
        const glyph = { costume: 'hanger', weapon: 'sword', textures: 'layers', framework: 'gear' };
        const format = m.format === 'dresscode' ? 'Dresscode' : 'Pak';
        const line = [who, !waiting && m.kind !== 'framework' && format, m.undo && 'Backup'].filter(Boolean);
        swap(t, icon(glyph[m.kind] || 'box'),
          h('span', {}, h('b', {}, m.title), h('small', {}, line.join(' · '))),
          h('em', { class: m.state }, m.kind === 'framework' ? 'Framework' : status[m.state]));
        return t;
      }
      swap(t, picture, !waiting && !m.models.length && !m.art.length && h('span', { class: 'glyph' }, icon(m.kind === 'framework' ? 'hanger' : 'box')),
        h('i', { class: `orb ${m.state}` }),
        h('span', { class: 'cap' }, h('b', {}, m.title), h('span', {}, who)));
      if (!picture.length) {
        delete t.dataset.pic;
        t.classList.toggle('empty', waiting || m.models.length > 0 || m.art.length > 0);
      }
    }
    return t;
  }

  refreshTile(m, won) {
    if (!this.tiles.has(m.id) || !this.shown.includes(m.id)) return;
    const t = this.tile(m);
    if (this.visible.has(m.id)) this.dress(m);
    if (won && !this.app.state.classic) {
      t.classList.remove('won');
      void t.offsetWidth;                     // start the animation over
      t.classList.add('won');
      setTimeout(() => t.classList.remove('won'), 1000);
    }
  }

  working(id) {
    for (const [i, t] of this.tiles) t.classList.toggle('working', i === id);
    if (id) this.scrollTo(id);
  }

  scrollTo(id) {
    this.tiles.get(id)?.scrollIntoView({ block: 'nearest', behavior: this.app.state.classic ? 'instant' : 'smooth' });
  }

  mark(scroll = true) {
    const current = this.shown.includes(this.app.at) ? this.app.at : this.shown[0];
    for (const [i, t] of this.tiles) {
      t.classList.toggle('on', i === this.app.at);
      if (this.app.state.classic) {
        t.setAttribute('aria-pressed', String(i === this.app.at));
        t.tabIndex = i === current ? 0 : -1;
      }
    }
    if (scroll) this.scrollTo(this.app.at);
  }

  focusSelection() {
    this.tiles.get(this.app.at)?.focus();
  }

  walk(step) {
    const i = this.shown.indexOf(this.app.at);
    const next = this.shown[Math.max(0, Math.min(this.shown.length - 1, i + step))];
    if (next) {
      this.app.select(next);
      this.tiles.get(next).focus({ preventScroll: true });
    }
  }

  // --- pictures ------------------------------------------------------------------

  // A look every so often: what only scrolls past needs no picture yet.
  seen(entries) {
    for (const e of entries) {
      const { id } = e.target.dataset;
      if (e.isIntersecting) this.visible.add(id); else this.visible.delete(id);
    }
    this.looking ||= setTimeout(() => {
      this.looking = 0;
      const order = this.shown.filter((i) => this.visible.has(i));
      for (const i of order) this.dress(this.app.mods.get(i));
      this.app.portraits.favour(order.map((i) => this.keyOf(this.app.mods.get(i))));
    }, 120);
  }

  keyOf(m) { return m ? `${m.id}-${m.stamp}` : ''; }

  // The picture on a tile: the portrait if there is one, the author's own
  // artwork until it has been drawn.
  async dress(m, quietly = false) {
    if (!m) return;
    const t = this.tiles.get(m.id);
    if (!t || t.dataset.pic === m.stamp || m.state === 'checking') return;
    const key = this.keyOf(m);
    const has = m.portrait || this.pictures.has(key);
    const render = m.models.length > 0 && !this.app.stage.none;
    const fallback = () => this.plain(t, m.kind === 'weapon' ? 'sword' : m.models.length ? 'hanger' : 'box');
    if (!quietly) {
      t.dataset.pic = m.stamp;
      if (has) { this.put(t, this.pictures.get(key) || address('portrait', { id: m.id, v: m.stamp }), false, fallback); return; }
      const art = m.models[0]?.art || m.art[0];
      if (art) this.put(t, address('art', { id: m.id, pid: art, max: 360, v: m.stamp }), render, render ? null : fallback);
      else if (!render) fallback();
    } else if (has) return;
    if (!render) return;
    try {
      const blob = await this.app.portraits.want(key, { id: m.id, pid: m.models[0].pid, ...TILE });
      if (!this.pictures.has(key)) {        // it may have been asked for twice
        this.pictures.set(key, URL.createObjectURL(blob));
        upload('keep', { id: m.id, v: m.stamp }, blob).catch(() => {});
      }
      if (t.dataset.pic === m.stamp) this.put(t, this.pictures.get(key));
    } catch { fallback(); }
  }

  // No picture to be had.
  plain(t, glyph) {
    t.classList.remove('empty');
    if (!t.querySelector('img, .glyph')) t.prepend(h('span', { class: 'glyph' }, icon(glyph)));
  }

  put(t, src, art = false, failed = null) {
    const img = h('img', { alt: '', class: art ? 'art' : '', decoding: 'async', fetchpriority: 'low' });
    img.onload = () => {
      const old = [...t.querySelectorAll('img')].filter((x) => x !== img);
      img.classList.add('in');
      t.classList.remove('empty');
      setTimeout(() => old.forEach((x) => x.remove()), 600);
    };
    img.onerror = () => { img.remove(); failed?.(); };
    img.src = src;
    const last = [...t.querySelectorAll('img')].pop();
    if (last) last.after(img); else t.prepend(img);
  }

  // Once everything on screen is drawn, do the rest, so that scrolling later
  // shows no gaps.
  drawRest() {
    if (this.app.stage.none) return;
    clearTimeout(this.resting);
    this.resting = setTimeout(() => {
      for (const i of this.shown) {
        const m = this.app.mods.get(i);
        if (m && !m.portrait && m.models.length) this.dress(m, true);
      }
    }, 2500);
  }
}
