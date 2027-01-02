import { address } from './api.js';
import { h, icon, swap } from './dom.js';
import { TILE } from './portraits.js';

// Each card represents a mesh. A collection can span several characters
// and its cover portrait only describes the first mesh.
export function wardrobe(app, target, signal, choose) {
  const donors = [...app.mods.values()].filter(m => m.state !== 'error' && m.kind !== 'weapon')
    .flatMap(m => (m.models || []).filter(x => m.id !== target.id || x.pid !== target.pid).map(x => {
      const who = x.who || (m.who.length === 1 && m.who[0]) || 'Other';
      const compact = name => name.toLowerCase().replace(/[\s_-]+/g, '');
      const title = x.label && compact(x.label).startsWith(compact(m.title))
        ? x.label : [m.title, x.label].filter(Boolean).join(' · ');
      return { m, x, who, title, text: [who, title, m.title, m.key, m.author].join(' ').toLowerCase() };
    })).sort((a, b) => a.who.localeCompare(b.who) || a.title.localeCompare(b.title, undefined, { numeric: true }));
  const people = [...new Set(donors.map(d => d.who))];
  const character = h('select', { 'aria-label': 'Filter by character' },
    h('option', { value: '' }, 'All characters'), people.map(name => h('option', { value: name }, name)));
  const installed = h('select', { 'aria-label': 'Filter by installation' },
    h('option', { value: '' }, 'All locations'), h('option', { value: 'game' }, 'Installed'),
    h('option', { value: 'outside' }, 'Not installed'));
  const search = h('input', { type: 'search', placeholder: 'Search costumes or authors', 'aria-label': 'Search donors' });
  const count = h('h4', {});
  const grid = h('div', { class: 'graft-gallery' });
  const pictures = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      target.paint();
    }
  });
  signal.addEventListener('abort', () => {
    observer.disconnect();
    for (const url of pictures.values()) URL.revokeObjectURL(url);
  });
  const card = d => {
    const { m, x, who, title } = d;
    const art = h('span', {}, icon('hanger'));
    const button = h('button', { title: [who, title, m.origin_path || m.file].filter(Boolean).join(' · '), onclick: () => choose(d) },
      art, h('small', {}, who + (m.origin ? ' · Not installed' : ' · Installed')), h('b', {}, title));
    button.paint = async () => {
      const first = m.models[0] === x;
      const key = app.panel.keyOf(m) + (first ? '' : '-' + x.pid);
      let src = pictures.get(key) || app.panel.pictures.get(key);
      if (!src && first && m.portrait) src = address('portrait', { id: m.id, v: m.stamp });
      if (!src) {
        try {
          const blob = await app.portraits.want(key, { id: m.id, pid: x.pid, ...TILE });
          if (signal.aborted || !button.isConnected) return;
          if (!pictures.has(key)) pictures.set(key, URL.createObjectURL(blob));
          src = pictures.get(key);
        } catch { return; }
      }
      const image = h('img', { alt: '', onload: () => swap(art, image) });
      image.src = src;
    };
    observer.observe(button);
    return button;
  };
  const refresh = () => {
    observer.disconnect();
    if (grid.isConnected) app.sheet.body.scrollTop = 0;
    const words = search.value.trim().toLowerCase().split(/\s+/);
    const matches = donors.filter(d => (!character.value || character.value === d.who)
      && (!installed.value || installed.value === (d.m.origin ? 'outside' : 'game'))
      && words.every(w => d.text.includes(w)));
    count.textContent = matches.length + (matches.length === 1 ? ' costume' : ' costumes');
    swap(grid, matches.map(card));
    if (!matches.length) grid.append(h('p', {}, donors.length ? 'Try a different search or character.' : 'Add another costume to your library first.'));
  };
  installed.onchange = character.onchange = search.oninput = refresh;
  refresh();
  return h('div', { class: 'graft-browse' },
    h('div', { class: 'graft-filters' }, character, installed, search),
    h('div', { class: 'graft-line' }, 'Borrow from', count), grid);
}
