// The window: a stage with one mod on it, and the panels around it.

import { NoStage } from './nostage.js';
import { get, post, listen } from './api.js';
import { Portraits } from './portraits.js';
import { Panel } from './panel.js';
import { Detail } from './detail.js';
import { JobCard } from './job.js';
import { Sheet, ask } from './sheet.js';
import { settings, setup, found, openMod } from './settings.js';
import { dresscode } from './dresscode.js';
import { h, icon } from './dom.js';

const $ = (id) => document.getElementById(id);

class App {
  constructor() {
    this.mods = new Map();
    this.state = null;
    this.job = null;
    this.at = null;             // the mod on the stage
    this.which = 0;             // and which of its models
    this.portraits = new Portraits();
    this.detail = new Detail(this, $('detail'), $('views'), $('frame'));
    this.card = new JobCard(this, $('job'));
    this.sheet = new Sheet(this, $('sheet'));
  }

  async start() {
    const initial = await get('state');
    document.body.classList.toggle('classic', initial.classic);
    this.panel = new Panel(this, $('panel'));
    if (!initial.classic) {
      try {
        const { Stage } = await import('./stage.js');
        this.stage = new Stage($('stage'));
        const resize = new ResizeObserver(() => this.layout());
        resize.observe($('motion'));
        resize.observe($('motion-list'));
      } catch {
        this.toast('3D preview unavailable. Mod tools are still available.');
      }
    }
    this.stage ||= new NoStage();
    addEventListener('resize', () => this.layout());
    addEventListener('keydown', (e) => this.key(e));
    this.dropping();
    await listen((e) => this.hear(e));
    const state = await this.ask(initial);
    this.layout();
    document.body.classList.add('awake');
    if (!state.can_read) setup(this);
    if (state.job && !this.job) this.hearJob(state.job);
    this.act('awake');
  }

  reloadInterface() {
    const { at, which, panel } = this;
    sessionStorage.setItem('modView', JSON.stringify({
      at, which, filter: panel.filter, newest: panel.newest,
      search: panel.search.value, scroll: panel.list.scrollTop,
    }));
    location.reload();
  }

  // Everything there is to know. Afterwards the app tells what changes.
  async ask(initial) {
    const state = initial && !initial.job ? initial : await get('state');
    this.setState(state);
    await this.askMods();
    return state;
  }

  // Get the list, and put it on show. One request at a time: an older answer
  // must not arrive after a newer one.
  askMods() {
    this.stale = true;
    this.asking ||= this.fetchMods().finally(() => { this.asking = null; });
    return this.asking;
  }

  // Meanwhile the app goes on telling. What it says about a mod is newer than
  // the answer, and after mods came or went the answer is asked for again.
  async fetchMods() {
    let mods;
    while (this.stale) {
      this.stale = false;
      this.news = new Map();
      const result = await get('mods');
      mods = result.mods;
      this.state.folder_scan = result.folder_scan;
    }
    const { news } = this;
    this.news = null;
    const listed = new Set(mods.map((m) => m.id));
    this.setMods([...mods.map((m) => news.get(m.id) || m),
      ...[...news.values()].filter((m) => !listed.has(m.id))]);
  }

  setState(state) {
    if (this.state && this.state.old_game !== state.old_game) {
      this.switching = true;
      this.panel.filter = 'all';
      for (const mod of this.mods.values()) {
        mod.state = 'checking';
        mod.undo = false;
      }
    }
    this.state = state;
    this.count();
    const calm = state.classic || state.calm || matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.body.classList.toggle('calm', calm);
    this.stage.configure(calm, state.effects);
    this.panel.hero();
    if (this.at) this.detail.show();
  }

  setMods(mods) {
    this.switching = false;
    this.mods = new Map(mods.map((m) => [m.id, m]));
    this.count();
    this.panel.hero();
    const view = JSON.parse(sessionStorage.getItem('modView'));
    if (view) {
      sessionStorage.removeItem('modView');
      this.panel.filter = view.filter;
      this.panel.newest = view.newest;
      this.panel.search.value = view.search;
    }
    this.panel.fill();
    if (view && this.panel.shown.includes(view.at)) {
      this.select(view.at, this.mods.get(view.at).models[view.which] ? view.which : 0);
    } else if (this.at && !this.mods.has(this.at)) this.select(null);
    else this.detail.show();
    this.greet();
    if (view) this.panel.list.scrollTop = view.scroll;
    if (!this.state.counts.checking) this.panel.drawRest();
  }

  // Counted from the list on show, so that the two always agree.
  count() {
    const c = { all: 0, checking: 0, needs_fix: 0, patched: 0, none: 0, error: 0 };
    for (const m of this.mods.values()) {
      if (m.kind === 'framework') continue;
      c.all += 1;
      c[m.state] += 1;
    }
    this.state.counts = c;
    this.panel.heroSoon();
  }

  get mod() { return this.mods.get(this.at); }

  // The first thing on the stage: whatever needs attention, else a costume.
  greet() {
    if (!this.state?.can_read || this.sheet.isOpen || this.panel.shown.includes(this.at)) return;
    const mods = this.panel.shown.map((i) => this.mods.get(i));
    const first = mods.find((m) => m.models.length)
      || (this.state.counts.checking ? null : mods[0]);
    if (first || this.at) this.select(first?.id ?? null);
  }

  select(id, which = id === this.at ? this.which : 0) {
    const mod = this.mods.get(id);
    if (id && id === this.at && which === this.which) return;
    if (this.sheet.about && this.sheet.about !== id) this.sheet.close();
    if (this.job?.state !== 'running') this.card.hide();
    const same = id === this.at;
    if (mod && !same && !this.panel.shown.includes(id)) this.panel.reset();
    this.at = mod ? id : null;
    this.which = which;
    this.panel.mark();
    this.detail.show(!same);
    this.present();
  }

  async present() {
    if (this.state.classic) return;
    const { mod } = this;
    const model = mod?.models[this.which];
    this.detail.trouble('');
    this.detail.views();
    if (!model || this.stage.none) {
      this.stage.clear();
      this.detail.poster();
      return;
    }
    this.detail.poster(null);
    const { id } = mod;
    try {
      const shown = await this.portraits.after(this.stage.show(id, model.pid));
      if (shown && this.at === id) {
        this.detail.arrived(shown);
        this.sheet.preview?.(shown);
      }
    } catch (e) {
      if (this.at !== id) return;
      this.stage.clear();
      this.detail.trouble(e.message);
    }
  }

  // --- what the app reports ------------------------------------------------

  hear(e) {
    if (e.kind === 'mod') this.news?.set(e.mod.id, e.mod);
    if (e.kind === 'order') this.stale = true;
    if (!this.state) return;                // still asking for everything
    if (e.kind === 'mod') this.updateMod(e.mod);
    else if (e.kind === 'folders') {
      if (this.asking) this.stale = true;
      this.state.folder_scan = e.scan;
      this.sheet.body?.dispatchEvent(new Event('folders'));
      this.panel.heroSoon();
    }
    else if (e.kind === 'settled') { this.panel.fill(); this.greet(); this.panel.drawRest(); }
    else if (e.kind === 'list') this.askMods().catch(() => {});
    else if (e.kind === 'order') this.reorder(e.ids);
    else if (e.kind === 'state') this.setState(e.state);
    else if (e.kind === 'job') this.hearJob(e.job);
    else if (e.kind === 'installed') { this.panel.reset(); this.select(e.ids[0]); this.toast('That one is installed. Here it is.'); }
    else if (e.kind === 'draft') dresscode(this, e);
    else if (e.kind === 'closing') this.leaving();
    else if (e.kind === 'trouble') this.toast(e.text, true);
    else if (e.kind === 'back') {           // it was cut off, and may have missed things
      this.ask().then((state) => state.job && this.hearJob(state.job)).catch(() => {});
    }
  }

  updateMod(mod) {
    const before = this.mods.get(mod.id);
    this.mods.set(mod.id, mod);
    this.count();
    const won = before && before.state === 'needs_fix' && mod.state === 'patched';
    this.panel.refreshTile(mod, won);
    if (!this.at && mod.models.length) this.greet();
    if (mod.id === this.at) {
      this.detail.show();
      if (before && before.models[this.which]?.pid !== mod.models[this.which]?.pid) this.present();
      if (won) { this.stage.scan(false); this.stage.flash(); }
    }
  }

  reorder(ids) {
    const next = new Map();
    for (const i of ids) if (this.mods.has(i)) next.set(i, this.mods.get(i));
    this.mods = next;
    this.panel.fill();
    this.count();
    if (this.at && !next.has(this.at)) { this.select(null); this.greet(); }
  }

  hearJob(job) {
    job.old_game = this.state.old_game;
    this.job = job;
    const running = job.state === 'running';
    this.portraits.pause(running);
    this.panel.working(running ? job.now : '');
    this.panel.hero();
    this.stage.scan(running && job.now === this.at && !!this.at);
    if (!running && job.kind === 'search' && job.state === 'done') found(this, job.results[0]);
    if (!running) {
      this.sheet.body?.dispatchEvent(new CustomEvent('jobend', { detail: job }));
      // The order stays until the list is looked at in another way: tiles
      // jumping about just as they turn green would hide what happened.
      if (job.made.length && job.state === 'done') {
        this.sheet.close();
        this.panel.reset();
        const pid = ['outfit', 'update', 'variants'].includes(job.kind) && job.results[0]?.entry;
        const made = pid && job.made.find((id) => this.mods.get(id)?.models.some((m) => m.pid === pid));
        if (job.kind === 'update' && this.at === job.made[0]) {
          if (made) this.which = this.mods.get(made).models.findIndex((m) => m.pid === pid);
          else if (!this.mod.models[this.which]) this.which = 0;
          this.detail.show();
          this.present();
        } else if (made) this.select(made, this.mods.get(made).models.findIndex((m) => m.pid === pid));
        else this.select(job.made[0]);
        if (job.kind !== 'open') setTimeout(() => this.stage.flash(), 1500);
      } else if (this.panel.filter !== 'all') {
        this.panel.fill();
        this.greet();
      } else this.panel.drawChips();
    }
    this.card.show(job);
    if (running !== this.busy) {
      this.busy = running;
      this.sheet.body?.dispatchEvent(new CustomEvent('busy'));
      this.detail.show();
    }
  }

  // --- asking the app to do something ---------------------------------------

  async act(name, args) {
    try {
      return await post(name, args);
    } catch (e) {
      this.toast(e.message, true);
      return null;
    }
  }

  async choose(what) {
    const got = await this.act('choose', { what });
    if (got?.state) this.setState(got.state);
    return got;
  }

  toast(text, bad = false) {
    const t = h('div', { class: `toast${bad ? ' bad' : ''}` }, bad && icon('warn'), h('span', {}, text));
    $('toasts').append(t);
    setTimeout(() => { t.classList.add('gone'); setTimeout(() => t.remove(), 350); }, bad ? 7000 : 3600);
  }

  async leaving() {
    const yes = await ask({
      title: 'Still working',
      text: 'Closing now stops after the mod that is being written. Everything done so far stays.',
      yes: 'Stop and close',
      no: 'Keep going',
      warm: true,
    });
    if (yes && await this.act('quit')) this.toast('Closing as soon as that is done.');
  }

  // --- the frame ------------------------------------------------------------

  layout() {
    if (this.state?.classic) return;
    const w = innerWidth, height = innerHeight;
    const panel = getComputedStyle($('panel')).visibility === 'hidden'
      ? null : $('panel').getBoundingClientRect();
    const left = panel?.right ?? $('motion').offsetLeft;
    const open = !$('sheet').hidden;
    // offsetLeft: the sheet is still sliding into place.
    const side = $('sheet'), right = open ? w - side.offsetLeft : 78;
    this.stage.setPanes([panel, open && {
      left: side.offsetLeft, top: side.offsetTop, right: side.offsetLeft + side.offsetWidth, bottom: side.offsetTop + side.offsetHeight }]);
    const free = Math.max(200, w - left - right);
    // The words sit low on the left, so the model stands to their right, more
    // so in a small window -- unless a sheet is open, which hides them.
    const aside = Math.min(0.5, 0.36 + Math.max(0, 640 - free) / 1000);
    const x = open ? left : left + free * aside;
    const frame = { x, y: height * 0.035, w: left + free - x, h: height * 0.90 };
    if (open) {
      // Keep both the playhead and the compact camera strip clear of the costume.
      const top = Math.max(frame.y, $('motion').getBoundingClientRect().bottom);
      const bottom = $('views').getBoundingClientRect();
      frame.h = Math.min(frame.y + frame.h, bottom.y > height * 0.75 ? bottom.y : height) - top;
      frame.y = top;
    }
    this.stage.setFrame(frame);
    // Progress stands where the buttons were, below the words, or in the
    // middle while a sheet hides those.
    const wide = Math.min(440, open ? Math.max(300, free - 24) : free - 24);
    $('job').style.width = `${wide}px`;
    $('job').style.left = `${open ? Math.max(12, side.offsetLeft - wide - 18 - Math.max(0, (free - wide) / 2)) : $('detail').offsetLeft}px`;
    this.lift();
    Object.assign($('frame').style, {
      left: `${x}px`, top: `${frame.y}px`, width: `${frame.w}px`, height: `${frame.h}px`,
    });
  }

  // The words move up by whatever the card needs beyond the buttons' place.
  lift() {
    const card = $('job'), shown = !card.hidden;
    document.body.classList.toggle('with-job', shown);
    if (this.state?.classic) return;
    const acts = $('detail').querySelector('.acts');
    const need = shown ? card.offsetHeight + 18 - (acts?.offsetHeight ?? 0) : 0;
    $('detail').style.setProperty('--lift', `${Math.max(0, need)}px`);
  }

  key(e) {
    if (!this.state || document.querySelector('dialog[open]')) return;
    if (e.key === 'F5' || (e.ctrlKey && e.key === 'r')) {
      e.preventDefault();
      this.act('refresh');
      return;
    }
    if (e.ctrlKey && e.key === 'f') { e.preventDefault(); this.panel.search.focus(); return; }
    if (e.key === 'Escape') {
      if (this.sheet.isOpen) this.sheet.close();
      else if (this.state.classic && !$('job').hidden && !this.busy) this.card.hide();
      else if (this.state.classic && e.target.closest('#detail')) this.panel.focusSelection();
      else if (this.panel.search.value) {
        this.panel.search.value = '';
        this.panel.pick(this.panel.filter);
      }
      else document.activeElement?.blur();
      return;
    }
    if (this.sheet.isOpen || e.target.closest('#motion')) return;
    if (e.target === this.panel.search && this.panel.shown.length
        && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      e.preventDefault();
      this.select(this.panel.shown[0]);
      this.panel.focusSelection();
      return;
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    if (this.state.classic && e.key.startsWith('Arrow') && this.mod) {
      e.preventDefault();
      const commands = [...$('detail').querySelectorAll('.acts button:enabled')];
      const current = commands.indexOf(e.target);
      if (e.key === 'ArrowLeft') this.panel.focusSelection();
      else if (e.key === 'ArrowRight') {
        if (!$('job').hidden) $('job').querySelector('button:enabled')?.focus();
        else commands[0]?.focus();
      } else {
        const step = e.key === 'ArrowDown' ? 1 : -1;
        if (current < 0) this.panel.walk(step);
        else commands[(current + step + commands.length) % commands.length].focus();
      }
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.panel.columns, ArrowDown: this.panel.columns }[e.key];
    if (step) { e.preventDefault(); this.panel.walk(step); }
    if (e.key === '[' || e.key === ']') this.turn(e.key === ']' ? 1 : -1);
  }

  turn(by) {
    const n = this.mod?.models.length || 0;
    if (n > 1) this.select(this.at, (this.which + by + n) % n);
  }

  // A page is not told where a dropped file is. The window around it is, so
  // the files are passed on (see window.py).
  dropping() {
    let deep = 0;
    const show = (on) => document.body.classList.toggle('dropping', on);
    addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault(); deep += 1; show(true);
    });
    addEventListener('dragleave', () => { deep = Math.max(0, deep - 1); if (!deep) show(false); });
    addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    addEventListener('drop', (e) => {
      e.preventDefault(); deep = 0; show(false);
      const { files } = e.dataTransfer, around = window.chrome?.webview;
      if (!files.length) return;
      if (around) around.postMessageWithAdditionalObjects('FilesDropped', files);
      else this.toast('This only works in the app\u2019s own window.', true);
    });
  }

  settings() { settings(this); }

  openMod() {
    if (this.state?.can_read) openMod(this);
  }
}

const app = window.app = new App();
app.start().catch((e) => {
  document.body.classList.add('awake');
  app.toast(`The app could not start: ${e.message}`, true);
});
