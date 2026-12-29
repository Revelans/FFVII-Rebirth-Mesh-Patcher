// Stands in for the stage on a computer that cannot draw in 3D, or only without
// its graphics card (a virtual machine, a remote desktop, a broken driver). Mods
// are listed, fixed and converted all the same; there is just no model to look at.

export class NoStage {
  constructor() {
    this.none = true;
    this.model = null;
    document.body.classList.add('flat');
  }

  show() { return Promise.resolve(null); }

  clear() {}

  configure() {}

  view() {}

  scan() {}

  flash() {}

  setFrame() {}

  setPanes() {}

  setPart() {}

  point() {}
}
