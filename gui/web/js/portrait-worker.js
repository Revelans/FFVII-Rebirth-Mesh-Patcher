import { Painter } from './painter.js';

let painter;

self.onmessage = async ({ data }) => {
  try {
    painter ||= new Painter();
    self.postMessage({ key: data.key, blob: await painter.draw(data) });
  } catch (e) {
    self.postMessage({ key: data.key, error: String(e?.message || e), dead: !painter });
  }
};
