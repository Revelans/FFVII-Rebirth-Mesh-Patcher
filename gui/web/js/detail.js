// The words on the stage: what is standing there, whether it works, and what
// can be done with it.

import { address } from './api.js';
import { h, icon, megabytes, plural, swap } from './dom.js';
import { places } from './places.js';
import { review, verb, target } from './batch.js';
import { parts, inspectMod } from './parts.js';
import { ask } from './sheet.js';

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
      needs_fix: [`Needs ${old ? 'unpatching' : 'patching'}`, `target ${target(old)}`],
      patched: ['Compatible mesh layout', `game ${target(old)}`],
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
    const group = m.origin_path ? [...app.mods.values()].filter((x) => x.origin_path === m.origin_path) : [m];
    const many = m.models.length > 1;
    const browse = (step) => {
      if (many) app.turn(step);
      else app.select(group[(group.indexOf(m) + group.length + step) % group.length].id);
    };
    const picker = (many || group.length > 1) && h('div', { class: 'turner' },
        h('button', { 'aria-label': 'Previous model', onclick: () => browse(-1) }, icon('left')),
        h('button', { class: 'browse', title: 'Browse models and variants', 'aria-label': 'Browse models and variants', onclick: () => this.browse(group) },
          h('span', {}, many ? model?.label : m.relative),
          h('small', {}, many ? `Models ${app.which + 1}/${m.models.length}` : `Files ${group.indexOf(m) + 1}/${group.length}`), icon('layers')),
        h('button', { 'aria-label': 'Next model', onclick: () => browse(1) }, icon('right')));
    const classic = app.state.classic;
    swap(this.el,
      classic ? h('div', { class: 'section-title' }, 'Mod details',
        h('small', {}, m.origin ? (m.source === 'made' ? 'Just made' : 'Opened') : 'Installed')) : picker,
      h('div', { class: 'kicker' }, [who, m.state !== 'checking' && KIND[m.kind]].filter(Boolean).join('  \u2022  ')),
      h('h1', { class: m.title.length > 26 ? 'long' : '' }, m.title),
      !classic && line,
      this.location(m),
      h('div', { class: 'verdict' }, h('i', { class: `orb ${m.state}` }), h('div', {}, head, tail && h('span', {}, `, ${tail}`))),
      (m.detail || this.note) && h('div', { class: 'warn' }, icon('warn'), h('div', {}, m.detail || this.note)),
      m.missing.length > 0 && h('div', { class: 'warn' }, icon('warn'), h('div', {}, `Needs ${m.missing.join(' and ')}, which is not installed. Without it, parts of this mod stay grey.`)),
      classic && this.properties(m, model, mb, picker),
      classic && h('div', { class: 'section-title' }, 'Commands'),
      this.actions(m));
    if (classic && fresh) this.el.scrollTop = 0;
    app.lift();
  }

  location(m) {
    const { app } = this;
    const path = m.origin_path || m.file;
    const relative = !m.origin && path.toLowerCase().startsWith(app.state.game.toLowerCase())
      ? path.slice(app.state.game.length).replace(/^[\\/]/, '') : path;
    const place = m.source === 'mods' ? relative.split(/[\\/]/).slice(0, 3).join('\\') : relative;
    const same = m.origin && [...app.mods.values()].find((other) => !other.origin &&
      other.file.split(/[\\/]/).pop().toLowerCase() === m.file.split(/[\\/]/).pop().toLowerCase());
    const install = !!m.origin;
    const targetVersion = target(app.state.old_game);
    const action = !install ? 'Uninstall' : m.state === 'needs_fix'
      ? verb(app.state.old_game) + ' & install' : 'Install';
    const manage = async () => {
      if (!app.state.has_game) { app.choose('game'); return; }
      const plugin = m.format === 'dresscode';
      const target = plugin ? 'End\\Mods' : 'End\\Content\\Paks\\~mods';
      const text = install
        ? ['Close the game first. ', m.state === 'needs_fix' && ('Prepare a copy for game ' + targetVersion + '. '),
          'Copy ', h('b', {}, m.title), ' to ', h('b', {}, target),
          plugin ? '? This installs the costume plugin. Dresscode is required.' : '? Only this pak and its matching files will be installed. Install separate add-ons individually.']
        : ['Close the game first. Move ', plugin && 'the entire plugin folder ', h('b', {}, place),
          !plugin && ' and its matching files', ' to ', h('b', {}, app.state.storage + '\\Removed'), '?'];
      if (await ask({ title: action + ' mod?', text, yes: action, no: 'Cancel', warm: !install })) {
        app.act(install ? 'install' : 'uninstall', { id: m.id });
      }
    };
    const disabled = app.busy || m.state === 'checking';
    return h('div', { class: 'mod-location' },
      h('button', { class: 'where', title: path + '\nShow in Explorer', onclick: () => app.act('open', { what: 'mod', id: m.id }) },
        icon('folder'), h('b', {}, install ? 'Not installed' : 'Installed'), h('span', {}, place)),
      m.kind !== 'framework' && (same
        ? h('button', { class: 'link', disabled, title: 'A mod with the same file name is installed', onclick: () => app.select(same.id) }, 'View installed')
        : install && m.state === 'error'
          ? h('span', {}, 'Cannot install')
          : h('button', { class: 'link', disabled, onclick: manage }, install && !app.state.has_game ? 'Find game' : action)));
  }

  properties(m, model, size, picker) {
    const row = (name, value) => value && [h('dt', {}, name), h('dd', {}, value)];
    const format = m.kind === 'framework' ? 'Dresscode framework' : m.format === 'dresscode' ? 'Dresscode' : 'Pak';
    return h('dl', { class: 'properties' },
      row('Format', [format, size && h('span', {}, size)]),
      row('Author', m.author),
      row('File', h('span', { class: 'filename', title: m.origin_path || m.file }, m.relative.split(/[\\/]/).pop())),
      row(picker && !model ? 'Source' : 'Model', picker || model?.label),
      row('Description', m.note && h('div', { class: 'description', tabIndex: 0 }, m.note)));
  }

  // With nothing to show yet, the stage says what it is for.
  invite() {
    const { app } = this;
    if (app.mods.size || !app.state.can_read) { swap(this.el); return; }
    swap(this.el,
      h('div', { class: 'kicker' }, app.state.classic ? 'Mod library' : 'The stage is yours'),
      h('h1', {}, 'Drop a mod here'),
      h('p', { class: 'invite' }, app.state.classic ? 'Open a folder, archive or mod file to check compatibility, patch meshes or convert formats.' : 'A folder, .zip, .7z or .rar. See it in 3D, fix it for your game, or give it another costume to replace.'),
      h('div', { class: 'acts' }, h('button', { class: 'soft', onclick: () => app.openMod() }, icon('plus'), 'Open a mod')));
  }

  variants(mod) {
    const { app } = this;
    const direct = h('input', { type: 'checkbox', checked: !mod.origin });
    const save = h('button', { class: 'main' });
    const note = h('p', { role: 'status' });
    const rows = mod.variants.map(({ name, pid, hint }, i) => {
      if (!pid) return { name };
      const index = mod.models.findIndex((m) => m.pid === pid);
      const input = h('input', { value: name, maxLength: 72, placeholder: 'Variant name',
        'aria-label': 'Rename ' + name, onfocus: (e) => e.target.select() });
      const remove = h('button', { class: 'link', 'aria-description': (i + 1) + ' · ' + name }, 'Delete');
      const edit = index >= 0 && h('button', { class: 'link edit-variant', onclick: () => {
        app.select(mod.id, index);
        parts(app, mod, { pid, row: i, direct: direct.checked, overwrite: true, name });
      } }, 'Edit parts');
      const add = index >= 0 && h('button', { class: 'link add-variant', onclick: () => {
        app.select(mod.id, index);
        parts(app, mod, { pid, row: i, direct: direct.checked, name });
      } }, icon('plus'), 'Add variant');
      const el = h('div', { class: 'variant-row' },
        !app.stage.none && index >= 0 && h('button', { class: 'round', title: 'Preview ' + name,
          'aria-label': 'Preview ' + name, onclick: () => app.select(mod.id, index) }, icon('eye')),
        h('label', { class: 'field' }, h('span', {}, (i + 1) + ' · ' + name + (hint ? ' · ' + hint : '')), input),
        h('div', { class: 'variant-actions' }, edit, add, remove));
      remove.onclick = () => {
        input.disabled = !input.disabled;
        el.classList.toggle('removed', input.disabled);
        remove.textContent = input.disabled ? 'Keep' : 'Delete';
        update();
      };
      input.oninput = () => update();
      return { name, number: i + 1, input, remove, edit, add, el };
    });
    const names = () => rows.map(({ input, name }) => !input ? name : input.disabled ? null
      : input.value === name ? name : input.value.trim());
    const deleted = () => rows.filter((row) => row.input?.disabled);
    const update = () => {
      const values = names();
      const kept = rows.filter((r) => r.input && !r.input.disabled);
      const count = deleted().length;
      const changed = values.filter((v, i) => v !== null && v !== rows[i].name).length;
      let error = '';
      rows.forEach(({ name, input, remove, edit, add }, i) => {
        if (!input) return;
        if (add) {
          edit.disabled = add.disabled = !!(count || changed || app.busy);
          edit.title = count || changed ? 'Save or revert your changes first' : 'Edit ' + name;
          add.title = count || changed ? 'Save or revert your changes first' : 'Create another look from ' + name;
        }
        remove.disabled = kept.length === 1 && !input.disabled;
        remove.title = remove.disabled ? 'Keep at least one variant' : '';
        const v = values[i];
        const invalid = v !== null && v !== name && (!v || values.some((x, j) =>
          i !== j && x !== null && x.trim().toLowerCase() === v.toLowerCase()));
        input.setAttribute('aria-invalid', String(invalid));
        if (invalid) error = v ? 'Give each variant a different name.' : 'Enter a variant name.';
      });
      save.disabled = !!error || !(count || changed) || app.busy;
      save.textContent = direct.checked ? 'Update installed set' : 'Save edited copy';
      note.textContent = error || (count ? plural(count, 'variant') + ' marked for deletion. This cannot be undone after saving.'
        : direct.checked ? 'Close the game first. A backup will be kept.' : 'The original set stays unchanged.');
    };
    direct.onchange = update;
    app.sheet.open({
      title: 'Manage variants', about: mod.id,
      text: 'Edit parts to update a variant or add a variant to keep both looks.',
      body: [h('h4', {}, mod.title), rows.map((r) => r.el)],
      foot: [!mod.origin && h('label', { class: 'part-destination' }, direct, 'Update installed mod · Keep a backup'), save, note],
    });
    const body = app.sheet.body;
    body.addEventListener('busy', () => {
      body.inert = direct.disabled = !!app.busy;
      update();
    });
    save.onclick = async () => {
      const gone = deleted();
      if (gone.length && !await ask({
        title: gone.length === 1 ? 'Delete this variant?' : 'Delete these variants?',
        text: ['Remove ', h('b', {}, gone.map((r) => '#' + r.number + ' “' + r.name + '”').join(', ')),
          direct.checked ? ' from the installed costume set? Close the game first.' : ' from the saved copy?',
          ' This cannot be undone.'],
        yes: 'Delete and save', no: 'Keep editing', warm: true,
      })) return;
      if (!app.sheet.isOpen || body !== app.sheet.body || save.disabled) return;
      save.disabled = true;
      if (!await app.act('variants', { id: mod.id, stamp: mod.stamp, names: names(), direct: direct.checked })) update();
    };
    update();
  }

  browse(group) {
    const { app } = this;
    app.sheet.open({
      title: 'Models and variants', about: app.at,
      foot: app.mod.variants?.length ? [h('button', { class: 'main', disabled: app.busy,
        onclick: () => this.variants(app.mod) }, 'Manage variants')] : null,
      text: app.state.classic ? 'Choose a model or file. Patching applies to the whole mod file.' : 'Choose a preview. Patching applies to the whole mod file.',
      body: group.map((m) => [
        h('div', { class: 'source' }, m.relative),
        (m.models.length ? m.models : [{ label: m.title }]).map((model, i) =>
          h('button', { class: 'pick', 'aria-pressed': String(m.id === app.at && app.which === i),
            onclick: () => { app.sheet.close(); app.select(m.id, i); } },
          icon(m.id === app.at && app.which === i ? 'check' : 'eye'),
          h('span', {}, h('b', {}, model.label || m.title), h('small', {}, model.who || m.title)))),
      ]),
    });
  }

  actions(m) {
    const { app } = this, old = app.state.old_game;
    const disabled = app.job?.state === 'running';
    const button = (glyph, label, onclick, style = 'soft') =>
      h('button', { class: style, disabled, onclick }, icon(glyph), label, app.state.classic && icon('right'));
    const primary = [], tools = [];
    if (m.state === 'needs_fix') {
      primary.push(button('spark', `${verb(old)} ${m.origin ? 'a copy' : 'mod'}`, () => review(app, false, m), 'main warm'));
    }
    if (m.undo) primary.push(button('undo', 'Restore', () => review(app, true, m)));
    if (m.kind !== 'framework' && !['checking', 'error'].includes(m.state)) {
      if (m.format === 'dresscode') {
        if (m.variants?.length) primary.push(button('layers', 'Manage variants', () => this.variants(m)));
        primary.push(button('pin', 'Convert to pak', () => places(app, m, 'to_pak')));
      } else {
        primary.push(button('hanger', 'Convert to Dresscode', () => app.act('draft', { id: m.id })));
        tools.push(button('swap', 'Change slot', () => places(app, m, 'move')));
      }
      if (m.count || m.models.length) tools.push(button('layers', 'Edit parts', () => parts(app, m)));
      if (!app.stage.none && (m.variants?.length || m.kind === 'costume') && m.models.length) {
        tools.push(button('plus', 'Transplant', async () => {
          const { transplant } = await import('./transplant.js');
          if (app.mod === m) transplant(app, m);
        }));
      }
    }
    tools.push(button('folder', 'Files & details', () => inspectMod(app, m)));
    return h('div', { class: 'acts' }, primary, app.state.classic ? tools : h('div', { class: 'tools' }, tools));
  }

  trouble(text) {
    if (!text && !this.note) return;
    this.note = text && `The model could not be shown: ${text}`;
    if (text) this.poster();
    this.show();
  }

  // --- the buttons for looking closer --------------------------------------------

  views(on) {
    const { stage } = this.app;
    const m = stage.model;
    stage.onView = null;
    if (!on || !m) { swap(this.viewsBox); return; }
    const { person, marks } = m.info;
    const list = [['full', 'Whole model', 'body']];
    if (person && marks.chest) list.push(['upper', 'Upper body', 'upper']);
    if (person && marks.head) list.push(['face', 'Face', 'face']);
    if (list.length < 2) { swap(this.viewsBox); return; }
    const buttons = list.map(([key, label, pic]) => h('button', {
      'aria-label': label, title: label, onclick: () => stage.view(key),
    }, icon(pic)));
    let active;
    stage.onView = (name) => {
      if (name === active) return;
      active = name;
      buttons.forEach((button, i) => {
        const selected = list[i][0] === name;
        button.classList.toggle('on', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
    };
    swap(this.viewsBox, buttons);
    stage.onView('full');
  }

  arrived() {
    this.poster();
    this.views(true);
  }

  // A mod without a model still has something to show: its largest picture.
  poster(none) {
    clearTimeout(this.waiting);
    const m = this.app.mod;
    const art = none === undefined && m && (!m.models.length || this.app.stage.none)
      && (m.models[this.app.which]?.art || m.art[0]);
    this.frame.hidden = !art;
    swap(this.frame);
    if (none === null) {
      this.waiting = setTimeout(() => {
        this.frame.hidden = false;
        this.frame.append(h('div', { class: 'toast', role: 'status' }, 'Loading preview…'));
      }, 420);
    } else if (art) {
      this.frame.append(h('img', { alt: '', src: address('art', { id: m.id, pid: art, max: 1024, v: m.stamp }),
        onerror: (e) => { if (e.target.isConnected) this.frame.hidden = true; } }));
    }
  }
}
