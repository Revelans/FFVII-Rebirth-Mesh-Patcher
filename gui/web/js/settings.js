import { h, icon, path, swap } from './dom.js';
import { ask, toggle } from './sheet.js';

const row = (title, text, ...buttons) => h('div', { class: 'row' }, h('div', {}, h('b', {}, title), text && h('p', {}, text)), buttons);
const soft = (text, fn) => h('button', { class: 'soft', onclick: fn }, text);

export function settings(app) {
  const fill = () => {
    const s = app.state;
    const body = app.sheet.body;
    const set = async (change) => {
      const got = await app.act('settings', change);
      if (got) app.setState(got);
      if (body !== app.sheet.body) return;
      const focus = body.querySelector('[role=switch]:focus')?.getAttribute('aria-label');
      fill();
      if (focus) body.querySelector(`[aria-label="${focus}"]`)?.focus({ preventScroll: true });
    };
    const ask = async (what) => { await app.choose(what); fill(); };
    const version = (old, text) => h('button', { class: s.old_game === old ? 'on' : '', onclick: () => set({ old_game: old }) }, text);
    const calm = document.body.classList.contains('calm');
    const effect = (key, title, hint) => {
      const button = toggle(title, s.effects[key], (on) => set({ [key]: on }));
      button.disabled = calm;
      return row(title, hint, button);
    };
    swap(app.sheet.body,
      h('h4', {}, 'Your game'),
      h('div', { class: 'either' }, version(false, '1.005 or newer'), version(true, '1.004')),
      row('Folder', s.game ? path(s.game) : 'Not found', s.has_game && soft('Open', () => app.act('open', { what: 'game' })), soft(s.game ? 'Change' : 'Find', () => ask('game'))),
      row('Oodle library', s.oodle ? path(s.oodle) : 'Missing. The app cannot read mods without it.', soft('Change', () => ask('oodle'))),
      h('h4', {}, 'Files'),
      row('New versions are saved in', path(s.out_dir), soft('Open', () => app.act('open', { what: 'out' })), soft('Change', () => ask('out'))),
      row('Originals are kept in', path(s.backups), soft('Open', () => app.act('open', { what: 'backups' }))),
      s.old_backups.map((d) => row('Also looks for originals in', path(d), soft('Forget', () => set({ forget_backup: d })))),
      row('Used an earlier version?', 'Point the app at its folder and it can undo what that one fixed.', soft('Add', () => ask('backup'))),
      h('h4', {}, 'Stage'),
      row('Fewer effects', app.stage.none ? 'Reduce window animations.' : 'Pause motion and skip the effects below. Your choices are saved.',
        toggle('Fewer effects', s.calm, (on) => set({ calm: on }))),
      !app.stage.none && [
        !s.calm && calm && h('p', { class: 'setup' }, 'Your system has reduced motion on. Stage effects are paused.'),
        effect('currents', 'Lifestream currents', 'Strands of light rise from the ring.'),
        effect('water', 'Living water', 'Ripples and reflections beneath the model.'),
        effect('lighting', 'Lifestream lighting', 'A warm key light and shifting green highlights.'),
        effect('shadows', 'Model shadows', 'Hair and clothing cast shadows on the model.'),
        effect('contact', 'Ground shadow', 'Soft shade where the feet meet the water.'),
      ],
      h('h4', {}, 'Window'),
      row('Look for mods again', 'After adding or removing mods. F5 does the same.', soft('Refresh', () => app.act('refresh'))),
      h('p', { class: 'setup version' }, `Version: ${s.version}`,
        s.licences && [' · ', h('button', { class: 'link', onclick: () => app.act('open', { what: 'licences' }) }, 'Licences')]));
  };
  app.sheet.open({ title: 'Settings' });
  fill();
}

// The ways to open a mod that is not installed.
export function openMod(app) {
  const pick = (what) => async () => {
    const got = await app.choose(what);
    if (got && got.chosen !== false) app.sheet.close();
  };
  app.sheet.open({
    title: 'Open a mod',
    text: 'Drop it anywhere in this window, or choose it here. The files themselves are left as they are.',
    body: [
      row('A download', 'A .zip, .7z or .rar, just as it came.', soft('Choose', pick('mod'))),
      row('A folder', 'A mod you have unpacked.', soft('Choose', pick('mod_folder')))],
  });
}

// Shown instead of anything else while the one file the app cannot bring along
// is missing.
export function setup(app) {
  const s = app.state;
  const after = async (what) => {
    const got = await app.choose(what);
    if (got?.chosen && app.state.can_read) { app.sheet.fixed = false; app.sheet.close(); app.greet(); }
  };
  app.sheet.open({
    title: 'One file is missing',
    text: 'Mods are packed with a compression library called Oodle. It belongs to another company, so it cannot come with this app. Many games bring a copy, and yours may have one already.',
    fixed: true,
    body: [h('div', { class: 'setup' },
      h('p', {}, 'These games are known to have it:'),
      h('ul', {}, s.places.map((p) => h('li', {}, h('b', {}, p.game), h('code', {}, p.file)))),
      h('p', {}, 'Any other game with a file called oo2core_6 or higher works too. Unreal Engine, free from the Epic Games Launcher, also has one.'),
    )],
    foot: [h('button', { class: 'main', onclick: () => app.act('search') }, icon('search'), 'Look for it on this computer'),
      h('div', { class: 'two' },
        h('button', { class: 'soft', onclick: () => after('oodle_folder') }, 'Choose a folder'),
        h('button', { class: 'soft', onclick: () => after('oodle') }, 'I have the file'))],
  });
}

// What the search came back with. The file is a program, so it is only used
// once the user has seen where it comes from.
export async function found(app, result) {
  if (!result?.ok) {
    app.toast('It is not on this computer. The list on the right says which games have it.', true);
    return;
  }
  if (!await ask({ title: 'Found it', text: path(result.title), yes: 'Use this one', no: 'Cancel' })) return;
  const got = await app.act('use_found');
  if (!got) return;
  app.setState(got);
  app.sheet.fixed = false;
  app.sheet.close();
}
