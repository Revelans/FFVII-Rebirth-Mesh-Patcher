// The queue in front of the portrait painter, whatever is on screen first. Two
// are with it at a time, so that one can be loaded while the other is drawn.

const AT_ONCE = 2;

export class Portraits {
  constructor() {
    this.queue = [];
    this.busy = new Map();
    this.replies = new Map();
    this.paused = false;
    this.behind = 0;
  }

  // Resolves with the picture. Asking again for the same key moves it forward.
  want(key, job, { now = false } = {}) {
    const known = this.busy.get(key) || this.queue.find((q) => q.key === key);
    if (known) {
      if (now && !this.busy.has(key)) {
        this.queue.splice(this.queue.indexOf(known), 1);
        this.queue.unshift(known);
      }
      return known.promise;
    }
    const q = { key, job };
    q.promise = new Promise((done, fail) => { q.done = done; q.fail = fail; });
    q.promise.catch(() => {});
    if (now) this.queue.unshift(q); else this.queue.push(q);
    this.next();
    return q.promise;
  }

  // Whatever is on screen goes first, in the order it is seen.
  favour(keys) {
    const rank = new Map(keys.map((k, i) => [k, i]));
    this.queue.sort((a, b) => (rank.get(a.key) ?? 1e6) - (rank.get(b.key) ?? 1e6));
  }

  pause(on) {
    this.paused = on;
    this.next();
  }

  // What was clicked on goes before any of them.
  async after(work) {
    this.behind += 1;
    try { return await work; } finally {
      this.behind -= 1;
      this.next();
    }
  }

  next() {
    clearTimeout(this.idle);
    if (!this.busy.size && !this.queue.length && this.worker) {
      // All drawn. Its half of the graphics card's memory is better given back.
      this.idle = setTimeout(() => { this.worker.terminate(); this.worker = null; }, 8000);
    }
    while (this.queue.length && this.busy.size < AT_ONCE && !this.paused && !this.behind) {
      const q = this.queue.shift();
      this.busy.set(q.key, q);
      this.paint({ ...q.job, key: q.key }).then(
        (blob) => q.done(blob),
        (e) => q.fail(e),
      ).finally(() => {
        this.busy.delete(q.key);
        this.next();
      });
    }
  }

  paint(job) {
    if (this.here) return this.here.then((p) => p.draw(job));
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./portrait-worker.js', import.meta.url), { type: 'module' });
      } catch { return this.fallBack(job); }
      this.worker.onmessage = ({ data }) => this.replies.get(data.key)?.(data);
      this.worker.onerror = () => {
        for (const reply of [...this.replies.values()]) reply({ dead: true });
      };
    }
    return new Promise((done, fail) => {
      this.replies.set(job.key, (data) => {
        this.replies.delete(job.key);
        if (data.dead) done(this.fallBack(job));
        else if (data.error) fail(new Error(data.error));
        else done(data.blob);
      });
      this.worker.postMessage(job);
    });
  }

  // A browser without drawing in workers does it here instead.
  fallBack(job) {
    this.worker?.terminate();
    this.here ||= import('./painter.js').then(({ Painter }) => new Painter());
    return this.paint(job);
  }
}

export const TILE = { w: 360, h: 480 };
