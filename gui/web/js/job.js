// The card that says how a piece of work is going, and what came of it.

import { h, icon, plural, swap } from './dom.js';

const WHERE = {
  dresscode: (n) => [`Copy the ${n > 1 ? 'folders' : 'folder'} inside it into the game\u2019s End\\Mods folder.`, 'mods'],
  pak: (n) => [`Copy ${n > 1 ? 'what is in it' : 'its three files'} into the game\u2019s Paks\\~mods folder.`, 'paks'],
};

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
      // The card at the top of the panel follows a whole library being fixed.
      if (job.kind === 'fix' && job.total > 1) this.hide(); else this.running(job);
      return;
    }
    this.live = null;
    if (job.state === 'stopped' && job.kind === 'search') { this.hide(); return; }
    if (job.state === 'stopped') { this.finish('Stopped', job.results.length ? `${plural(job.results.filter((r) => r.ok).length, 'mod')} done before that.` : 'Nothing was changed.', job); return; }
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
    const old = this.app.state.old_game;
    if (job.kind === 'search') { this.hide(); return; }
    if (job.kind === 'open' || job.kind === 'draft') {
      if (bad.length) this.finish('Some of it did not open', '', job, true); else this.hide();
      return;
    }
    if (job.kind === 'fix') {
      if (!good.length) { this.finish('That did not work', bad.length === 1 ? bad[0].note : '', job, true); return; }
      const what = good.length === 1 ? good[0].title : plural(good.length, 'mod');
      this.finish(`${what} ${old ? 'converted' : 'fixed'}`, bad.length ? `${plural(bad.length, 'mod')} could not be done.` : 'Start the game and enjoy.', job, !!bad.length);
      return;
    }
    if (job.kind === 'undo') { this.finish('The original is back', good[0]?.title || '', job); return; }
    const made = this.app.mods.get(job.made[0]);
    const [text, folder] = WHERE[made?.format === 'dresscode' ? 'dresscode' : 'pak'](job.made.length);
    const title = { copy: old ? 'Your 1.004 copy is ready' : 'Your fixed copy is ready', convert: 'Your new mod is ready' }[job.kind] || 'Your new version is ready';
    // A download with options in it is installed by picking one, as ever.
    const how = job.kind !== 'copy' ? `${text} Take the old version out of the game, or both are loaded.`
      : job.made.length > 1 ? 'Install it the way you would the original.' : text;
    this.finish(title, how, job, bad.length > 0, folder);
  }

  finish(title, text, job, bad = false, folder = '') {
    clearTimeout(this.late);
    const { app } = this;
    const errors = job.results.filter((r) => !r.ok);
    const buttons = [
      job.out && h('button', { class: 'main', onclick: () => app.act('open', { what: 'result' }) }, icon('folder'), 'Show it'),
      job.out && folder && app.state.has_game && h('button', { class: 'soft', onclick: () => app.act('open', { what: folder }) }, 'Open the game\u2019s folder'),
      bad && job.log && h('button', { class: 'soft', onclick: () => this.copy(job) }, icon('copy'), 'Copy details'),
    ].filter(Boolean);
    swap(this.el,
      h('div', { class: 'head' }, h('div', { class: `seal${bad ? ' bad' : ''}` }, icon(bad ? 'warn' : 'check')),
        h('div', {}, h('b', {}, title), text && h('div', { class: 'say wrap' }, text)),
        h('button', { class: 'round', 'aria-label': 'Close', onclick: () => this.hide() }, icon('close'))),
      errors.length > (job.results.length === 1 ? 1 : 0) && h('ul', {}, errors.map((r) => h('li', {}, h('b', {}, r.title), ' ', h('span', {}, r.note)))),
      buttons.length > 0 && h('div', { class: 'acts' }, buttons));
    this.el.hidden = false;
    this.el.style.animation = 'none';
    void this.el.offsetWidth;
    this.el.style.animation = '';
    app.lift();
    if (!bad && !job.out) this.timer = setTimeout(() => this.hide(), 5200);
  }

  async copy(job) {
    const text = [`FFVII Rebirth Mesh Patcher ${this.app.state.version}`, `${job.title}: ${job.error || job.state}`, job.log].join('\n');
    try { await navigator.clipboard.writeText(text); this.app.toast('Copied. Paste it into your report.'); } catch { this.app.toast('Could not copy.', true); }
  }
}
