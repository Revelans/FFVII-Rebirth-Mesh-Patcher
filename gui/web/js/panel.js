// The left panel: how the library is doing, and every mod in it.

import { address, upload } from './api.js';
import { h, icon, plural, swap } from './dom.js';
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
      oninput: () => this.fill(),
    });
    this.sortButton = h('button', { class: 'sort', title: 'Change the order', onclick: () => { this.newest = !this.newest; this.fill(); } });
    this.chips = h('div', { class: 'chips' });
    this.list = h('div', { class: 'list' });
    el.append(
      h('header', {},
        h('div', { class: 'brand' }, h('b', {}, 'Mesh Patcher'), h('span', {}, 'FFVII Rebirth')),
        h('button', { class: 'round', title: 'Open a mod', 'aria-label': 'Open a mod', onclick: () => app.openMod() }, icon('plus')),
        h('button', { class: 'round', title: 'Settings', 'aria-label': 'Settings', onclick: () => app.settings() }, icon('gear'))),
      this.heroBox,
      h('div', { class: 'find' }, h('label', {}, icon('search'), this.search), this.sortButton),
      this.chips, this.list);
    this.watch = new IntersectionObserver((seen) => this.seen(seen), { root: this.list, rootMargin: '160px' });
    this.visible = new Set();
    // Sideways with the wheel: there is no scroll bar to grab.
    this.chips.addEventListener('wheel', (e) => { this.chips.scrollLeft += e.deltaY || e.deltaX; e.preventDefault(); }, { passive: false });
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
    if (job?.state === 'running' && job.kind === 'fix' && job.total > 1) {
      say('needs_fix', `${old ? 'Converting' : 'Fixing'} ${Math.min(job.done + 1, job.total)} of ${job.total}`,
        this.app.mods.get(job.now)?.title, bar(job.done, job.total))
        .append(h('button', { class: 'soft', onclick: () => this.app.act('stop') }, 'Stop'));
      return;
    }
    if (!state.can_read) { say('error', 'One file is missing', 'The app needs it to read mods.'); return; }
    if (c.checking) {
      say('checking', 'Reading your mods', `${c.all - c.checking} of ${c.all}`, bar(c.all - c.checking, c.all));
      return;
    }
    if (!state.has_game) {
      say('none', 'Where is the game?', 'Drop a mod here to work on it, or show the app where the game is installed.',
        h('button', { class: 'main', onclick: () => this.app.choose('game') }, icon('folder'), 'Find the game'));
      return;
    }
    if (!c.all) {
      say('none', 'No mods installed', 'Costumes and weapons you install for the game show up here.');
      return;
    }
    const n = c.needs_fix;
    if (n) {
      say('needs_fix', old ? `${plural(n, 'mod')} will crash your game` : `${plural(n, 'mod')} ${n === 1 ? 'needs' : 'need'} fixing`,
        old ? `Made for game update 1.005. Yours is version 1.004.`
          : `Made before game update 1.005. The game crashes when ${n === 1 ? 'it is' : 'they are'} worn.`,
        h('button', {
          class: 'main warm', disabled: job?.state === 'running',
          onclick: () => this.app.act('fix', { all: true, order: this.shown }),
        }, icon('spark'), n === 1 ? (old ? 'Convert it' : 'Fix it') : `${old ? 'Convert' : 'Fix'} all ${n}`),
        h('div', { class: 'under' }, 'The originals are kept. Every one can be undone.'));
    } else {
      say('patched', 'Everything is ready',
        `${plural(c.patched, 'mod')} with models, all made for game version ${old ? '1.004' : '1.005 and newer'}.`);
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
  }

  options() {
    const all = [...this.app.mods.values()].filter((m) => m.kind !== 'framework');
    const count = (test) => all.filter(test).length;
    const out = [['all', 'All', all.length]];
    const add = (key, label, test, look) => {
      const n = count(test);
      if (n) out.push([key, label, n, look]);
    };
    add('needs_fix', this.app.state.old_game ? 'Need converting' : 'Need fixing', (m) => m.state === 'needs_fix', 'needs_fix');
    add('error', 'Unreadable', (m) => m.state === 'error', 'error');
    const people = {};
    for (const m of all) for (const w of m.who) people[w] = (people[w] || 0) + 1;
    for (const [w, n] of Object.entries(people).sort((a, b) => b[1] - a[1])) out.push([`who:${w}`, w, n]);
    add('weapon', 'Weapons', (m) => m.kind === 'weapon');
    add('rest', 'No model', (m) => !m.models.length && m.state !== 'checking');
    return out;
  }

  passes(m) {
    const f = this.filter;
    if (f === 'needs_fix' || f === 'error') return m.state === f;
    if (f.startsWith('who:')) return m.who.includes(f.slice(4));
    if (f === 'weapon') return m.kind === 'weapon';
    if (f === 'rest') return !m.models.length && m.state !== 'checking';
    return true;
  }

  drawChips() {
    const options = this.options();
    if (!options.some(([k]) => k === this.filter)) { this.filter = 'all'; return false; }
    swap(this.chips, options.map(([key, label, n, look]) => h('button', {
      class: `chip${key === this.filter ? ' on' : ''}`, onclick: () => this.pick(key),
    }, look && h('i', { class: `orb ${look}` }), label, h('small', {}, n))));
    return true;
  }

  // --- the grid ----------------------------------------------------------------

  fill() {
    const { mods, state } = this.app;
    if (!state) return;
    if (!this.drawChips()) this.drawChips();
    this.el.classList.toggle('bare', !mods.size);
    swap(this.sortButton, icon('sort'), this.newest ? 'Newest' : 'A\u2013Z');

    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = [...mods.values()].filter((m) => {
      const text = [m.title, m.author, m.key, ...m.who, ...m.models.map((x) => x.label)].join(' ').toLowerCase();
      return this.passes(m) && words.every((w) => text.includes(w));
    });
    const by = (a, b) => (this.newest
      ? b.when - a.when
      : (ORDER[a.state] ?? 2) - (ORDER[b.state] ?? 2) || RANK[a.kind] - RANK[b.kind]
        || a.title.localeCompare(b.title, undefined, { numeric: true }));
    const mine = found.filter((m) => m.source === 'made');
    const dropped = found.filter((m) => m.source === 'drop');
    const installed = found.filter((m) => m.source === 'mods' || m.source === 'paks').sort(by);
    this.shown = [...mine, ...dropped, ...installed].map((m) => m.id);

    this.watch.disconnect();
    this.visible.clear();
    const section = (name, list) => list.length && [name && h('h3', {}, name),
      h('div', { class: 'grid' }, list.map((m) => this.tile(m)))];
    const headed = mine.length || dropped.length;
    swap(this.list, section('Just made', mine) || [], section('Opened', dropped) || [], section(headed ? 'Installed' : '', installed) || []);
    if (!this.shown.length && mods.size) {
      this.list.append(h('div', { class: 'nothing' }, h('b', {}, 'Nothing matches'), h('button', { class: 'link', onclick: () => this.reset() }, 'Show everything')));
    }
    for (const id of this.shown) this.watch.observe(this.tiles.get(id));
    this.mark(false);
  }

  get columns() {
    const g = this.list.querySelector('.grid');
    return g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 1;
  }

  tile(m) {
    let t = this.tiles.get(m.id);
    if (!t) {
      t = h('button', { class: 'tile', onclick: () => this.app.select(m.id) });
      t.dataset.id = m.id;
      // Each stands at a place of its own in the stream.
      t.style.setProperty('--drift', `${[...m.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 101, 7)}%`);
      this.tiles.set(m.id, t);
    }
    const look = [m.stamp, m.state, m.title, m.who.join()].join('|');
    if (t.dataset.look !== look) {
      t.dataset.look = look;
      const picture = t.dataset.pic === m.stamp ? [...t.querySelectorAll('img')] : [];
      const waiting = m.state === 'checking';
      const who = m.who.join(', ') || (!waiting && { textures: 'Textures', other: 'No model', framework: 'Costume menu' }[m.kind]) || '';
      swap(t, picture, !waiting && !m.models.length && !m.art.length && h('span', { class: 'glyph' }, icon(m.kind === 'framework' ? 'hanger' : 'box')),
        h('i', { class: `orb ${m.state}` }),
        h('span', { class: 'cap' }, h('b', {}, m.title), h('span', {}, who)));
      t.title = m.title;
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
    if (won) {
      t.classList.remove('won');
      void t.offsetWidth;                     // start the animation over
      t.classList.add('won');
      setTimeout(() => t.classList.remove('won'), 1000);
    }
  }

  working(id) {
    for (const [i, t] of this.tiles) t.classList.toggle('working', i === id);
    if (id) this.tiles.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  mark(scroll = true) {
    for (const [i, t] of this.tiles) t.classList.toggle('on', i === this.app.at);
    if (scroll) this.tiles.get(this.app.at)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  walk(step) {
    const i = this.shown.indexOf(this.app.at);
    const next = this.shown[Math.max(0, Math.min(this.shown.length - 1, i + step))];
    if (next) this.app.select(next);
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
    const t = this.tiles.get(m.id);
    if (!t || t.dataset.pic === m.stamp || m.state === 'checking') return;
    const key = this.keyOf(m);
    const has = m.portrait || this.pictures.has(key);
    if (!quietly) {
      t.dataset.pic = m.stamp;
      if (has) { this.put(t, this.pictures.get(key) || address('portrait', { id: m.id, v: m.stamp })); return; }
      const art = m.models[0]?.art || m.art[0];
      if (art) this.put(t, address('art', { id: m.id, pid: art, max: 360, v: m.stamp }), m.models.length > 0, () => { if (!m.models.length) this.plain(t, 'box'); });
    } else if (has) return;
    if (!m.models.length) return;
    try {
      const blob = await this.app.portraits.want(key, { id: m.id, pid: m.models[0].pid, ...TILE });
      if (!this.pictures.has(key)) {        // it may have been asked for twice
        this.pictures.set(key, URL.createObjectURL(blob));
        upload('keep', { id: m.id, v: m.stamp }, blob).catch(() => {});
      }
      if (t.dataset.pic === m.stamp) this.put(t, this.pictures.get(key));
    } catch { this.plain(t, m.kind === 'weapon' ? 'sword' : 'hanger'); }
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
    clearTimeout(this.resting);
    this.resting = setTimeout(() => {
      for (const i of this.shown) {
        const m = this.app.mods.get(i);
        if (m && !m.portrait && m.models.length) this.dress(m, true);
      }
    }, 2500);
  }
}
