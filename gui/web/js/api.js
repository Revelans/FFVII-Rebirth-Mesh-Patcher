// Talking to the app. Addresses are worked out from where this file came from,
// so the secret in them (see server.py) travels along by itself -- also for the
// worker that draws portraits, which has no page of its own.

const HOME = new URL('../api/', import.meta.url).href;

export class Trouble extends Error {}

const trouble = (status, text) => {
  let said = '';
  try { said = JSON.parse(text).error; } catch { /* not JSON */ }
  return new Trouble(said || `the app answered ${status}`);
};

async function answer(response) {
  if (response.ok) return response;
  throw trouble(response.status, await response.text().catch(() => ''));
}

const query = (args) => {
  const q = new URLSearchParams(args).toString();
  return q ? `?${q}` : '';
};

export async function get(name, args = {}, signal) {
  return (await answer(await fetch(`${HOME}${name}${query(args)}`, { signal }))).json();
}

export async function post(name, args = {}) {
  return (await answer(await fetch(`${HOME}${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  }))).json();
}

export async function upload(name, args, blob) {
  return (await answer(await fetch(`${HOME}${name}${query(args)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: blob,
  }))).json();
}

export const address = (name, args = {}) => `${HOME}${name}${query(args)}`;

// The page has a worker fetch for it (see fetch-worker.js); a worker, or a page
// that cannot have one, does it here.
let helper = null, count = 0;
const waiting = new Map();

function bytesOf(address, signal) {
  if (helper === null && typeof document !== 'undefined') {
    try {
      helper = new Worker(new URL('./fetch-worker.js', import.meta.url), { type: 'module' });
      helper.onmessage = ({ data }) => { waiting.get(data.n)?.(data); waiting.delete(data.n); };
      helper.onerror = () => {
        helper = false;
        for (const done of waiting.values()) done({ gone: true });
        waiting.clear();
      };
    } catch { helper = false; }
  }
  // Only so many are answered at a time, and what a tile needs can wait.
  if (!helper) return fetch(address, { signal, priority: 'low' }).then(answer).then((r) => r.arrayBuffer());
  return new Promise((done, fail) => {
    signal?.throwIfAborted();
    const n = ++count;
    const stop = () => {
      waiting.delete(n);
      helper && helper.postMessage({ n, stop: true });
      fail(signal.reason);
    };
    signal?.addEventListener('abort', stop, { once: true });
    waiting.set(n, ({ ok, status, bytes, error, gone }) => {
      signal?.removeEventListener('abort', stop);
      if (gone) done(bytesOf(address, signal));
      else if (error) fail(new TypeError(error));
      else if (ok) done(bytes);
      else fail(trouble(status, new TextDecoder().decode(bytes)));
    });
    helper.postMessage({ n, address });
  });
}

// A description followed by raw buffers -- see pack() in preview.py. The view
// is made straight over the reply, so nothing is copied on its way to the
// graphics card.
export async function block(name, args, signal, sendBody = false) {
  const bytes = sendBody ? await fetch(HOME + name, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal,
  }).then(answer).then(r => r.arrayBuffer()) : await bytesOf(`${HOME}${name}${query(args)}`, signal);
  const length = new DataView(bytes).getUint32(0, true);
  const info = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
  info.view = (key, Type) => {
    const [at, size] = info.at[key];
    return new Type(bytes, 4 + length + at, size / Type.BYTES_PER_ELEMENT);
  };
  return info;
}

// Resolves once nothing can be missed any more. Only what is asked for after
// that is sure to be up to date.
export function listen(handler) {
  const stream = new EventSource(`${HOME}events`);
  let lost = false;
  stream.onmessage = (e) => handler(JSON.parse(e.data));
  stream.onerror = () => { lost = true; };
  return new Promise((ready) => {
    stream.onopen = () => {
      if (lost) handler({ kind: 'back' });
      lost = false;
      ready();
    };
  });
}
