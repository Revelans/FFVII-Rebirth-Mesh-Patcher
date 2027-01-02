import { h, icon, path, swap } from './dom.js';
import { ask, toggle } from './sheet.js';
import { target, verb } from './batch.js';

const row = (title, text, ...buttons) => h('div', { class: 'row' }, h('div', {}, h('b', {}, title), text && h('p', {}, text)), buttons);
const soft = (text, fn) => h('button', { class: 'soft', onclick: fn }, text);

export function settings(app) {
  const classic = toggle('Classic mode', app.state.classic, async (on) => {
    classic.disabled = true;
    const state = await app.act('settings', { classic: on });
    if (state?.classic === on) return app.reloadInterface();
    classic.setAttribute('aria-checked', String(app.state.classic));
    classic.disabled = !!app.busy;
  });
  classic.disabled = !!app.busy;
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
    const version = (old) => h('button', { class: s.old_game === old ? 'on' : '', 'aria-pressed': String(s.old_game === old), onclick: () => set({ old_game: old }) }, `${verb(old)} · ${target(old)}`);
    const calm = document.body.classList.contains('calm');
    const effect = (key, title, hint) => {
      const button = toggle(title, s.effects[key], (on) => set({ [key]: on }));
      button.disabled = calm;
      return row(title, hint, button);
    };
    swap(app.sheet.body,
      h('h4', {}, 'Interface'),
      row('Classic mode', 'Use a text list without 3D previews or animation. Switching reloads the window and keeps your open mods.', classic),
      h('h4', {}, 'Target game version'),
      h('div', { class: 'either' }, version(false), version(true)),
      h('p', { class: 'setup' }, 'Switching targets only rescans your mods. Unpatch converts newer meshes for 1.004. Restore puts back the files saved before a change.'),
      row('Folder', s.game ? path(s.game) : 'Not found', s.has_game && soft('Open', () => app.act('open', { what: 'game' })), soft(s.game ? 'Change' : 'Find', () => ask('game'))),
      row('Oodle library', s.oodle ? path(s.oodle) : 'Missing. The app cannot read mods without it.', soft('Change', () => ask('oodle'))),
      h('h4', {}, 'Files'),
      row('Mod folders', 'Scan your collection at startup and when you press F5.', soft('Manage', () => openMod(app))),
      row('New versions are saved in', path(s.out_dir), soft('Open', () => app.act('open', { what: 'out' })), soft('Change', () => ask('out'))),
      row('Originals are kept in', path(s.backups), soft('Open', () => app.act('open', { what: 'backups' }))),
      s.has_game && row('Removed mods and part edit backups', path(s.storage), soft('Open', () => app.act('open', { what: 'storage' }))),
      s.old_backups.map((d) => row('Also looks for originals in', path(d), soft('Forget', () => set({ forget_backup: d })))),
      row('Used an earlier version?', 'Point the app at its folder and it can undo what that one fixed.', soft('Add', () => ask('backup'))),
      !s.classic && [
        h('h4', {}, 'Stage'),
        row('Fewer effects', app.stage.none ? 'Reduce window animations.' : 'Pause motion and skip the effects below. Your choices are saved.',
          toggle('Fewer effects', s.calm, (on) => set({ calm: on }))),
      ],
      !app.stage.none && [
        !s.calm && calm && h('p', { class: 'setup' }, 'Your system has reduced motion on. Stage effects are paused.'),
        effect('currents', 'Ring currents', 'Strands of light rise from the ring.'),
        effect('background_currents', 'Background currents', 'Glowing strands and sparks drift behind the model.'),
        effect('particles', 'Airborne particles', 'Specks of light float around the model and rise as it appears.'),
        effect('water', 'Living water', 'Ripples and reflections beneath the model.'),
        effect('lighting', 'Lifestream lighting', 'A warm key light and shifting mint and blue highlights.'),
        effect('shadows', 'Model shadows', 'Hair and clothing cast shadows on the model.'),
        effect('contact', 'Ground shadow', 'Soft shade where the feet meet the water.'),
      ],
      h('h4', {}, 'Window'),
      row('Look for mods again', 'After adding or removing mods. F5 does the same.', soft('Refresh', () => app.act('refresh'))),
      h('p', { class: 'setup version' }, `Version: ${s.version}`,
        s.licences && [' · ', h('button', { class: 'link', onclick: () => app.act('open', { what: 'licences' }) }, 'Licences')]));
  };
  app.sheet.open({ title: 'Settings' });
  app.sheet.body.addEventListener('busy', () => { classic.disabled = app.busy; });
  fill();
}

// The ways to open a mod that is not installed.
export function openMod(app) {
  const folders = h('div', { class: 'mod-folders' });
  const fill = () => {
    const focus = folders.contains(document.activeElement) ? document.activeElement.dataset.folder : null;
    const { mod_folders: paths, folder_scan: scan } = app.state;
    swap(folders, paths.map((d) => {
      const label = d.split(/[\\/]/).pop() || d;
      const nested = h('input', { type: 'checkbox', checked: !app.state.shallow_folders.includes(d),
        'data-folder': d, 'aria-label': 'Include subfolders of ' + label,
        onchange: async () => {
          const state = await app.act('settings', { folder: d, include_subfolders: nested.checked });
          if (state) {
            app.setState(state);
            await app.askMods();
          }
          fill();
        } });
      const view = async () => {
        await app.askMods();
        if (!app.mods.size || ![...app.mods.values()].some((m) => m.folder === d)) {
          app.toast('No mods found in this folder. Try Rescan after adding files.');
          return;
        }
        app.sheet.close();
        app.panel.search.value = '';
        app.panel.pick('folder:' + d);
      };
      const remove = async () => {
        const state = await app.act('settings', { forget_folder: d });
        if (!state) return;
        app.setState(state);
        fill();
        app.toast('Removed from the library. Files kept on disk.');
      };
      return h('div', { class: 'saved-folder' },
        h('div', {}, h('b', {}, label), h('label', { class: 'include-subfolders' }, nested, 'Include subfolders'),
          h('small', {}, scan[d] || 'Waiting to scan')),
        h('p', {}, path(d)),
        h('div', {}, /^[1-9]/.test(scan[d]) && soft('View mods', view),
          scan[d] !== 'Folder unavailable' && soft('Open folder', () => app.act('open', { what: 'library', folder: d })),
          h('button', { class: 'link', title: 'Stop scanning this folder. Files stay on disk.', onclick: remove }, 'Remove')));
    }));
    if (focus) [...folders.querySelectorAll('input')].find((el) => el.dataset.folder === focus)?.focus({ preventScroll: true });
  };
  const add = async () => {
    const got = await app.choose('library');
    if (got?.chosen) {
      await app.askMods();
      fill();
    }
  };
  const pick = (what) => async () => {
    const got = await app.choose(what);
    if (got && got.chosen !== false) app.sheet.close();
  };
  app.sheet.open({
    title: 'Open mods',
    text: 'Installed mods appear automatically. Add folders to keep your downloads in the library.',
    body: [
      row('Mod folders', 'Scans on startup and F5. Archives in each folder are always included.', soft('Add folders', add)),
      folders,
      row('Installed mods', app.state.has_game ? path(app.state.game) : 'Choose your game folder.', soft(app.state.has_game ? 'Rescan' : 'Find game', app.state.has_game ? () => { app.act('refresh'); app.sheet.close(); } : pick('game'))),
      h('h4', {}, 'Open once'),
      row('Downloads or mod files', 'Choose one or more .zip, .7z, .rar, .pak, .utoc or .ucas files. Keep each mod’s files together.', soft('Choose files', pick('mod'))),
      row('Folder with variants', 'Open the whole folder to include extra outfits, textures, optional files and conversion settings.', soft('Choose folder', pick('mod_folder')))],
  });
  app.sheet.body.addEventListener('folders', fill);
  fill();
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
