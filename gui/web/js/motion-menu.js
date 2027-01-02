import { h, icon, swap } from './dom.js';

const figures = {
  strike: 'M3 20l5-5m-3-3 7 7m-3-5L18 3l3-1-1 4-10 10M3 7l4 1m-1-5 3 3',
  burst: 'M12 2l2 7 7-3-5 6 6 4-8-1-2 7-2-7-8 1 6-4-5-6 7 3z',
  flourish: 'M10 4a2 2 0 1 0 .01 0M5 15l1-5 5-1 4-2 2-5M11 9l1 5-4 8m4-8 5 7M2 5q1-4 11-3',
  cliff: 'M10 2a2 2 0 1 0 .01 0M3 8l6 1 7 3M9 9l-1 5-4 5m4-5 5 5M2 21h13v2',
  treasure: 'M3 10V7q0-3 3-3h12q3 0 3 3v3M3 10h18v10H3ZM7 4v16M17 4v16M11 10v3h2v-3',
  cover: 'M12 5a2 2 0 1 0 .01 0M6 15l2-5 4 1 6-3-8-6M12 11v4m-4 7 4-7 4 7',
  team: 'M8 4a2 2 0 1 0 .01 0M2 16l2-6 5-1 5 4M9 9v6l-4 7m4-7 4 7M17 3a2 2 0 1 0 .01 0M14 8l4 1 4 5M18 9v6l-2 6m2-6 4 6',
  relaxed: 'M12 2a2 2 0 1 0 .01 0M6 15l2-6 4-1 4 1 2 6M12 8v6m-4 8 4-8 3 8',
  fitting: 'M12 2a2 2 0 1 0 .01 0M2 9h20M12 9v5m-4 8 4-8 4 8',
  idle: 'M12 2a2 2 0 1 0 .01 0M7 15V9l5-1 5 1v6M12 8v6m-2 8 2-8 2 8',
  walk: 'M14 2a2 2 0 1 0 .01 0M5 14l3-5 5-1 3 4 4 1M13 8l-2 6 5 3 1 5M10 16l-2 4-4 1',
  jog: 'M15 2a2 2 0 1 0 .01 0M5 11l3-3 5 1 4 4 4-2M13 9l-4 6 6 2 1 5M9 15l-3 3-4-2',
  run: 'M17 3a2 2 0 1 0 .01 0M4 9l5-2 5 2 2 5 5-2M14 9l-5 6 7 1-2 6M9 15l-4 5H2',
  talk: 'M10 2a2 2 0 1 0 .01 0M5 15l1-5 4-2 6 4 4-3M10 8v6m-3 8 3-8 4 8M17 4l1-2m2 4 2-1',
  shop: 'M10 2a2 2 0 1 0 .01 0M8 22l2-8V8l4 5 5-2M10 14l3 8M10 8l-4 2 1 4 4-1M17 7l3-1',
  guard: 'M10 2a2 2 0 1 0 .01 0M15 10l4-2 3 2v4l-3 3-4-3zM5 12l2-3 4-1 1 5-5 2 5 1M11 8l-2 6m-6 7 6-7 6 4 1 4',
  battle: 'M10 2a2 2 0 1 0 .01 0M3 14l4-5 5-1 4 5M12 8l-3 6-5 7m5-7 7 2 3 5M14 14l8-11m-9 6 6 4',
  victory: 'M12 4a2 2 0 1 0 .01 0M4 2l3 6 5 2 5-2 3-6M12 10v5m-4 7 4-7 4 7',
  look: 'M11 4a2 2 0 1 0 .01 0M7 17l-1-6 5-1 6-3-5-5 4 1M11 10v5m-4 7 4-7 4 7',
  nod: 'M11 3a2 2 0 1 0 .01 0M4 20q1-9 7-9t7 9M17 3q4 3 2 8l-2-3m2 3 3-2',
  no: 'M12 6a2.5 2.5 0 1 0 .01 0M5 21q0-7 7-7t7 7M7 4L4 7l3 3m10-6 3 3-3 3',
  shock: 'M11 3a2 2 0 1 0 .01 0M4 6l2 5 5-2 5 2 2-5M11 9l1 5m-6 8 6-8 4 8M18 2l1 1m2 2h1',
  listen: 'M10 3a2 2 0 1 0 .01 0M6 15l1-5 4-1 5 1-2-5M11 9v5m-3 8 3-8 3 8M18 4q2 1 0 3m2-5q4 3 0 7',
  back: 'M14 2a2 2 0 1 0 .01 0M10 9l4-1 1 4 4 1M14 8l-3 6 6 1 4 6M11 14l-6 7M5 5l-3 3 3 3M2 8h5',
  dash: 'M18 4a2 2 0 1 0 .01 0M7 9h8l-5 6 7-1 3 6M10 15l-7 5M3 5h7m-9 8h5',
  strafe: 'M12 2a2 2 0 1 0 .01 0M7 14l1-5 4-1 4 1 1 5M12 8v6m-7 8 7-8 6 4 1 4M18 6h4l-2-2m2 2-2 2',
  potion: 'M9 2h6m-5 0v6l-6 9a3 3 0 0 0 3 5h10a3 3 0 0 0 3-5l-6-9V2M7 13q3-2 5 0t5 0',
  cure: 'M7 3v5H2v8h5v5h9v-5h5v-4m-5-9 1.5 3.5L21 8l-3.5 1.5L16 13l-1.5-3.5L11 8l3.5-1.5L16 3Z',
  summon: 'M12 2l2.5 7L21 12l-6.5 3L12 22l-2.5-7L3 12l6.5-3ZM4 7l3-3m10 0 3 3M4 17l3 3m10 0 3-3',
  magic: 'M8 3a2 2 0 1 0 .01 0M2 14l3-5 4-1 4 4 6-1M9 8v7m-5 7 5-7 5 7M18 1l1 3 3 1-3 1-1 3-1-3-3-1 3-1z',
};
const features = {
  neutral: 'M8 11h1m6 0h1m-6 5h4',
  smile: 'M7 11q1.5-2.5 3 0m4 0q1.5-2.5 3 0M9 15q3 4 6 0',
  smirk: 'M7 11h2m5 0h2m-2-3 3-.8M10 16q3 1 6-2',
  focus: 'M7 8l3 1.5m4 0L17 8M8 12h1m6 0h1m-6 4h4',
  concern: 'M7 9l3-1.5m4 0L17 9M8 12h1m6 0h1m-7 5q3-3 6 0',
  surprise: 'M7 8q1.5-2 3 0m4 0q1.5-2 3 0M8.5 11v.8m7-.8v.8M12 14a1.6 2 0 1 0 .01 0',
  angry: 'M7 8l3 2m4 0 3-2M8 12h1m6 0h1m-7 5q3-3 6 0',
  glad: 'M7 10q1.5-2 3 0m4 0q1.5-2 3 0M8.5 14h7q-3.5 7-7 0Z',
  tired: 'M7 11q1.5 2 3 0m4 0q1.5 2 3 0M10 16h4',
  disgust: 'M7 8l3 1m4-1 3-1M7 11l3 1m4-1h2m-7 6 3-2 3 1',
};
const related = { heal: 'cure', gesture: 'talk', stroll: 'walk', protect: 'guard',
  sprint: 'run', advance: 'walk', cast: 'magic' };

function illustration(item, face) {
  if (item.saved) return icon('pin');
  const key = item.attack ? (item.key.startsWith('Atk') ? 'burst' : 'strike')
    : item.key || (item.bipedOnly ? 'fitting' : 'relaxed');
  const drawing = face
    ? 'M12 2C6 2 4 6 4 11c0 6 5 11 8 11s8-5 8-11c0-5-2-9-8-9Z' + (features[item.id] || features.neutral)
    : figures[key] || figures[related[key]] || figures.idle;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', drawing);
  svg.append(path);
  return svg;
}

export class MotionMenu {
  constructor({ choose, express, frame }) {
    this.choose = choose;
    this.express = express;
    this.camera = h('button', { class: 'motion-camera', onclick: frame });
    this.setCloseup(false);
    this.tabs = h('div', { role: 'tablist', 'aria-label': 'Pose studio' });
    this.shuffle = h('button', { class: 'motion-shuffle', onclick: () => {
      const choices = this.el.querySelectorAll('[role=tabpanel]:not([hidden]) .motion-choice[aria-pressed=false]');
      choices[Math.floor(Math.random() * choices.length)]?.click();
    } }, icon('spark'));
    this.header = h('div', { class: 'motion-tabs' }, this.tabs, this.shuffle);
    this.choices = new Map();
    this.el = h('div', { id: 'motion-list', hidden: true, onkeydown: e => this.navigate(e) });
  }

  setOptions(moves, expressions) {
    this.choices.clear();
    this.pages = [
      ['poses', 'Poses', moves.filter(m => !m.loop)],
      ['animations', 'Animations', moves.filter(m => m.loop && !m.attack)],
      ['attacks', 'Attacks', moves.filter(m => m.loop && m.attack)],
      ['face', 'Face', expressions],
    ].filter(([, , items]) => items.length).map(([id, label, items]) => {
      const face = id === 'face';
      const tab = h('button', { role: 'tab', id: 'tab-' + id, 'aria-controls': 'options-' + id,
        onclick: () => this.select(id) }, label);
      const groups = new Map();
      for (const item of items) {
        const name = face ? 'Expressions' : item.group;
        const button = h('button', { class: 'motion-choice',
          onclick: () => face ? this.express(item.id) : this.choose(item) },
          illustration(item, face), h('span', {}, item.name));
        if (face) button.dataset.expression = item.id;
        else button.dataset.move = item.name;
        this.choices.set(face ? item.id : item, button);
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(button);
      }
      const panel = h('div', { role: 'tabpanel', id: 'options-' + id, 'aria-labelledby': tab.id },
        Array.from(groups, ([name, options]) => h('section', {}, h('h3', {}, name), options)),
        face && this.camera);
      return { id, tab, panel };
    });
    swap(this.tabs, this.pages.map(page => page.tab));
    swap(this.el, this.header, this.pages.map(page => page.panel));
    this.select(this.tab);
  }

  setCloseup(close) {
    swap(this.camera, icon(close ? 'body' : 'face'), close ? 'Full view' : 'Close-up');
  }

  sync(move, expressionId) {
    this.bodyTab = !move.loop ? 'poses' : move.attack ? 'attacks' : 'animations';
    for (const [choice, button] of this.choices) {
      button.setAttribute('aria-pressed', String(choice === move || choice === expressionId));
    }
  }

  select(id) {
    const active = this.pages.find(page => page.id === id) || this.pages[0];
    if (!active) return;
    this.tab = active.id;
    this.shuffle.title = { poses: 'Random pose', animations: 'Random animation',
      attacks: 'Random attack', face: 'Random expression' }[active.id];
    this.shuffle.setAttribute('aria-label', this.shuffle.title);
    for (const page of this.pages) {
      page.tab.setAttribute('aria-selected', String(page === active));
      page.tab.tabIndex = page === active ? 0 : -1;
      page.panel.hidden = page !== active;
    }
    if (!this.el.hidden) {
      active.tab.focus({ preventScroll: true });
      active.panel.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    }
  }

  open(show, tab = this.bodyTab) {
    this.el.hidden = !show;
    if (show) this.select(tab);
  }

  navigate(e) {
    const onTabs = this.tabs.contains(e.target);
    const panel = e.target.closest('[role=tabpanel]');
    if (!onTabs && !panel) return;
    if (onTabs && e.key === 'ArrowDown') {
      e.preventDefault();
      const current = this.el.querySelector('[role=tabpanel]:not([hidden])');
      (current.querySelector('[aria-pressed=true]') || current.querySelector('button')).focus();
      return;
    }
    const buttons = [...(onTabs ? this.tabs : panel).querySelectorAll('button')];
    const i = buttons.indexOf(e.target);
    const at = { Home: 0, End: buttons.length - 1, ArrowLeft: i - 1, ArrowRight: i + 1 };
    if (!onTabs) {
      at.ArrowUp = i - 2;
      at.ArrowDown = i + 2;
    }
    if (!(e.key in at)) return;
    e.preventDefault();
    e.stopPropagation();
    if (onTabs) buttons[(at[e.key] + buttons.length) % buttons.length].click();
    else if (at[e.key] < 0) this.tabs.querySelector('[aria-selected=true]').focus();
    else buttons[Math.min(at[e.key], buttons.length - 1)].focus();
  }
}
