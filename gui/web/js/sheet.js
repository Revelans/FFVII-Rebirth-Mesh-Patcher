// The panel that slides in from the right: one question or one list at a time.

import { h, icon, swap } from './dom.js';

export class Sheet {
  constructor(app, el) { Object.assign(this, { app, el, about: null }); }

  get isOpen() { return !this.el.hidden; }

  open({ title, text, body = [], foot = null, about = null, closed = null, fixed = false }) {
    if (!this.isOpen) this.trigger = document.activeElement;
    this.close(true);
    if (this.app.job?.state !== 'running') this.app.card.hide();
    this.about = about;
    this.closed = closed;
    this.fixed = fixed;
    this.body = h('div', { class: 'body' }, body);
    this.foot = foot && h('footer', {}, foot);
    swap(this.el,
      h('header', {}, h('div', {}, h('h2', {}, title), text && h('p', {}, text)),
        !fixed && h('button', { class: 'round', 'aria-label': 'Close', onclick: () => this.close() }, icon('close'))),
      this.body, this.foot);
    this.el.hidden = false;
    this.el.setAttribute('aria-label', title);
    this.el.tabIndex = -1;
    this.el.focus({ preventScroll: true });
    this.el.style.animation = 'none';
    void this.el.offsetWidth;
    this.el.style.animation = '';
    document.body.classList.add('with-sheet');
    this.app.layout();
  }

  close(quietly = false) {
    if (this.el.hidden || (this.fixed && !quietly)) return;
    this.el.hidden = true;
    this.fixed = false;
    document.body.classList.remove('with-sheet');
    const { closed } = this;
    this.closed = this.about = null;
    closed?.();
    if (!quietly) {
      this.app.layout();
      this.app.greet();
      this.trigger?.focus({ preventScroll: true });
    }
  }
}

// A question in the middle of the window, for what cannot wait. Resolves with
// whether the answer was yes; asking again while it is open changes nothing.
let asking = null;
export function ask({ title, text, yes, no, warm = false }) {
  asking ||= new Promise((done) => {
    const box = h('dialog', { class: 'ask glass', autofocus: true, tabIndex: -1 }, h('h2', {}, title), h('p', {}, text),
      h('form', { method: 'dialog' },
        h('button', { class: 'soft', value: '' }, no),
        h('button', { class: `main${warm ? ' warm' : ''}`, value: 'yes' }, yes)));
    box.addEventListener('close', () => { asking = null; box.remove(); document.body.classList.remove('asking'); done(box.returnValue === 'yes'); });
    document.body.append(box);
    document.body.classList.add('asking');
    box.showModal();
  });
  return asking;
}

export const field = (label, value, props = {}) => {
  const input = h(props.rows ? 'textarea' : 'input', { value: value || '', spellcheck: false, ...props });
  const el = h('label', { class: 'field' }, label && h('span', {}, label), input);
  el.input = input;
  return el;
};

export const toggle = (label, on, change) => {
  const b = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label });
  b.onclick = () => {
    const now = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(now));
    change(now);
  };
  return b;
};
