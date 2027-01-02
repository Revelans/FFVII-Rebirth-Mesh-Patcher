// Building the page. Everything shown goes in as text, never as markup: names
// and descriptions come out of other people's mods.

// Lists may hold lists, and anything switched off with && is left out.
const some = (kids) => kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false);

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...some(kids));
  return el;
}

export const swap = (el, ...kids) => {
  el.replaceChildren(...some(kids));
  return el;
};

const PATHS = {
  pick: 'M12 2v5m0 10v5M2 12h5m10 0h5M12 4a8 8 0 1 0 .01 0M12 11v2',
  pose: 'M12 2a2 2 0 1 0 .01 0M4 8l8 2 8-2M12 10v4m-5 7 5-7 5 7',
  walk: 'M14 2a2 2 0 1 0 .01 0M5 13l3-4 5-1 3 4 4 1M13 8l-2 6 5 3 1 5M10 16l-2 4-4 1',
  down: 'M6 9l6 6 6-6',
  play: 'M7 4l12 8-12 8Z',
  pause: 'M8 5v14M16 5v14',
  refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v2.2M12 18.8V21M4.2 7.5l1.9 1.1M17.9 15.4l1.9 1.1M4.2 16.5l1.9-1.1M17.9 8.6l1.9-1.1M12 5.2a6.8 6.8 0 1 1 0 13.6 6.8 6.8 0 0 1 0-13.6z',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  left: 'M14.5 6l-6 6 6 6',
  right: 'M9.5 6l6 6-6 6',
  undo: 'M8 5L4 9l4 4M4 9h9.5a5.5 5.5 0 0 1 0 11H10',
  folder: 'M3.5 7.5a2 2 0 0 1 2-2h3.7l2 2.3h7.3a2 2 0 0 1 2 2v7.2a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
  spark: 'M12 3.5l1.9 5.3 5.6 2-5.6 2L12 18.2l-1.9-5.4-5.6-2 5.6-2zM19 16.5v4M17 18.5h4',
  swap: 'M4 8.5h13M13.5 5L17 8.5 13.5 12M20 15.5H7M10.500 12L7 15.500 10.500 19',
  layers: 'M12 4l8.500 4.500L12 13 3.500 8.500zM4 12.500l8 4.300 8-4.300M4 16.300l8 4.200 8-4.200',
  hanger: 'M12 9.300V8.200a2.200 2.200 0 1 0-2.200-2.200M12 9.300l8.600 6.100c1 .7.500 2.300-.7 2.300H4.100c-1.200 0-1.700-1.600-.7-2.300z',
  pin: 'M9 3.500h6M10 3.500v5.700L6.500 13.500h11L14 9.200V3.500M12 13.500V21',
  eye: 'M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 9.200a2.800 2.800 0 1 0 0 5.600 2.800 2.800 0 0 0 0-5.600z',
  hide: 'M4 4l16 16M9.900 5.800A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a17 17 0 0 1-2.800 3.500M6.200 7.300A17 17 0 0 0 2.500 12S6 18.500 12 18.500c1.500 0 2.900-.4 4.100-1',
  body: 'M12 3a2.100 2.100 0 1 0 0 4.200A2.100 2.100 0 0 0 12 3zM12 9c-2.600 0-3.900.8-3.900 3v3.500h1.600L10.300 21h3.400l.6-5.500h1.600V12c0-2.200-1.300-3-3.900-3z',
  upper: 'M12 4a3.100 3.100 0 1 0 0 6.200A3.100 3.100 0 0 0 12 4zM5 20c.2-4.700 2.500-6.800 7-6.800s6.800 2.100 7 6.800',
  face: 'M12 3.500c-4 0-6.300 2.800-6.300 7 0 5 3 10 6.300 10s6.300-5 6.300-10c0-4.200-2.300-7-6.300-7zM9.300 11.500h.1M14.600 11.500h.1M10.200 16c1.100.8 2.500.8 3.600 0',
  warn: 'M12 4.500l8.500 14.500h-17zM12 10v4M12 16.700v.1',
  sort: 'M7 5v14M7 19l-3-3M7 19l3-3M17 19V5M17 5l-3 3M17 5l3 3',
  box: 'M12 3.500l8 4.300v8.400l-8 4.300-8-4.300V7.800zM4.200 7.900L12 12l7.800-4.100M12 12v8.300',
  sword: 'M19.500 4.500l-9.700 9.700M19.500 4.500h-3.800L7.300 12.900M19.500 4.500v3.800l-8.400 8.400M6 12.500l5.500 5.500M8 16l-3.500 3.500',
  copy: 'M9 9h10v11H9zM15 9V4.500H5V15h4',
};

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

// A path that may wrap after its slashes rather than in the middle of a name.
export const path = (text) => (text || '').split(/(?<=[\\/])/).flatMap((s) => [s, h('wbr')]);

export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

export const megabytes = (n) => (n >= 1 << 30
  ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
