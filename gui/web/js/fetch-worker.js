// Fetches what is big, for api.js. Taking in a reply of 20 MB keeps whoever asked
// for it busy for 30 ms, which on the page would be two pictures of the stage.

const running = new Map();

self.onmessage = async ({ data: { n, address, stop } }) => {
  if (stop) { running.get(n)?.abort(); return; }
  const control = new AbortController();
  running.set(n, control);
  try {
    const { ok, status, bytes } = await fetch(address, { signal: control.signal })
      .then(async (r) => ({ ok: r.ok, status: r.status, bytes: await r.arrayBuffer() }));
    self.postMessage({ n, ok, status, bytes }, [bytes]);
  } catch (e) {
    self.postMessage({ n, error: String(e?.message || e) });
  }
  running.delete(n);
};
