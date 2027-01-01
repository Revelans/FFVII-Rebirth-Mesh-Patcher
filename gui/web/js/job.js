// The card that says how a piece of work is going, and what came of it.

import { h, icon, plural, swap } from './dom.js';

export class JobCard {
  constructor(app, el) { Object.assign(this, { app, el }); }

  hide() {
    clearTimeout(this.timer);
    clearTimeout(this.late);
    this.el.hidden = true;
    this.app.lift();
  }

  show(job) {
    clearTimeout(this.timer);
    if (job.state === 'running') {
      this.running(job);
      return;
    }
    this.live = null;
    if (job.state === 'stopped' && job.kind === 'search') { this.hide(); return; }
    if (job.state === 'stopped') { this.finish('Stopped', job.results.length ? `${plural(job.results.filter((r) => r.ok).length, 'mod')} done before that.` : 'Work stopped before completion.', job); return; }
    if (job.state === 'failed') { this.finish(job.kind === 'open' ? 'Could not open it' : 'That did not work', job.error, job, true); return; }
    this.done(job);
  }

  running(job) {
    if (this.live !== job.id) {
      this.live = job.id;
      this.title = h('b');
      this.say = h('div', { class: 'say' });
      this.fillBar = h('i');
      this.bar = h('div', { class: 'bar' }, this.fillBar);
      swap(this.el, h('div', { class: 'head' }, h('div', { class: 'seal go' }), h('div', {}, this.title, this.say),
        h('button', { class: 'soft', onclick: (e) => { e.currentTarget.disabled = true; this.app.act('stop'); } }, 'Stop')), this.bar);
      // Quick work is over before anybody could read this.
      this.el.hidden = true;
      this.late = setTimeout(() => { if (this.live === job.id) { this.el.hidden = false; this.app.lift(); } }, 350);
    }
    this.title.textContent = job.total > 1 ? `${job.title} \u00b7 ${Math.min(job.done + 1, job.total)} of ${job.total}` : job.title;
    this.say.textContent = job.text.charAt(0).toUpperCase() + job.text.slice(1);
    this.bar.classList.toggle('unsure', job.total < 2);
    this.fillBar.style.width = job.total > 1 ? `${Math.max(3, job.done / job.total * 100)}%` : '';
  }

  done(job) {
    const bad = job.results.filter((r) => !r.ok), good = job.results.filter((r) => r.ok);
    const old = job.old_game;
    if (job.kind === 'install') return this.finish('Mod installed', 'The installed copy is selected. Your source files are unchanged.', job);
    if (job.kind === 'uninstall') return this.finish('Mod uninstalled', 'The files are kept here. Choose Install to put them back.', job);
    if (job.kind === 'update') return this.finish('Installed mod updated', 'The previous version is backed up here.', job);
    if (job.kind === 'variants') return this.finish('Variants saved', 'The original set is unchanged. Install this copy in place of the old set.', job);
    if (job.kind === 'search') { this.hide(); return; }
    if (job.kind === 'open' || job.kind === 'draft') {
      if (bad.length) this.finish('Some of it did not open', '', job, true); else this.hide();
      return;
    }
    if (['fix', 'undo', 'copies'].includes(job.kind)) {
      const action = job.kind === 'undo' ? 'restored' : old ? 'unpatched' : 'patched';
      const title = `${plural(good.length, 'mod')} ${action}${bad.length ? ` · ${bad.length} failed` : ''}`;
      const note = job.kind === 'copies' ? 'Install only the options you want. Check each copy’s status before playing.'
        : job.kind === 'undo' ? 'Check compatibility before playing.' : 'Use Restore to put the originals back.';
      this.finish(title, good.length ? note : '', job, bad.length > 0);
      return;
    }
    if (job.kind === 'outfit') {
      this.finish('Outfit variant added', 'The copy includes the original outfits. Uninstall the previous version before installing this copy.', job, false, 'mods');
      return;
    }
    const mods = job.made.map((id) => this.app.mods.get(id)).filter(Boolean);
    const plugin = mods.some((m) => m.format === 'dresscode');
    const mixed = plugin && mods.some((m) => m.format === 'pak');
    const folder = plugin ? 'mods' : 'paks';
    const where = mixed ? 'Place plugin folders in End\\Mods and the separate add-on paks in Paks\\~mods.' : plugin ? 'Place the plugin folders in End\\Mods. Dresscode is required.'
      : 'Place the chosen .pak, .ucas and .utoc files together in Paks\\~mods.';
    this.finish('Copy saved', `${where} Remove conflicting versions first.`, job, bad.length > 0, folder);
  }

  finish(title, text, job, bad = false, folder = '') {
    clearTimeout(this.late);
    const { app } = this;

    const buttons = [
      job.out && h('button', { class: 'main', onclick: () => app.act('open', { what: 'result' }) }, icon('folder'),
        ({ update: 'Open backup', install: 'Open install folder', uninstall: 'Open removed files' })[job.kind] || 'Open output'),
      job.out && folder && app.state.has_game && h('button', { class: 'soft', onclick: () => app.act('open', { what: folder }) }, folder === 'mods' ? 'Open Mods' : 'Open ~mods'),
      bad && job.log && h('button', { class: 'soft', onclick: () => this.copy(job) }, icon('copy'), 'Copy details'),
    ].filter(Boolean);
    swap(this.el,
      h('div', { class: 'head' }, h('div', { class: `seal${bad ? ' bad' : ''}` }, icon(bad ? 'warn' : 'check')),
        h('div', {}, h('b', {}, title), text && h('div', { class: 'say wrap' }, text)),
        h('button', { class: 'round', 'aria-label': 'Close', onclick: () => this.hide() }, icon('close'))),
      job.out && h('div', { class: 'output' }, job.out),
      (bad || job.results.length > 1) && job.results.length > 0 && h('ul', {}, job.results.map((r) =>
        h('li', {}, h('b', {}, r.ok ? '✓ ' : '× ', r.title), h('span', {}, r.note)))),
      job.log && h('details', { ontoggle: () => app.lift() }, h('summary', {}, 'View log'), h('pre', {}, job.log)),
      buttons.length > 0 && h('div', { class: 'acts' }, buttons));
    this.el.hidden = false;
    this.el.style.animation = 'none';
    void this.el.offsetWidth;
    this.el.style.animation = '';
    app.lift();
    if (!bad && !job.out) this.timer = setTimeout(() => { if (!this.el.querySelector('details[open]')) this.hide(); }, 5200);
  }

  async copy(job) {
    const text = [`FFVII Rebirth Mesh Patcher ${this.app.state.version}`, `${job.title}: ${job.error || job.state}`, job.log].join('\n');
    try { await navigator.clipboard.writeText(text); this.app.toast('Copied. Paste it into your report.'); } catch { this.app.toast('Could not copy.', true); }
  }
}
