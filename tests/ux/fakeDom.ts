/** Minimal DOM for the node test environment: just what the UX modules use. */
type Listener = (event: any) => void;
interface Entry {
  type: string;
  listener: Listener;
  capture: boolean;
}

export class FakeTarget {
  entries: Entry[] = [];
  addEventListener(type: string, listener: Listener, options: { capture?: boolean; signal?: AbortSignal } = {}) {
    const entry = { type, listener, capture: options.capture === true };
    this.entries.push(entry);
    options.signal?.addEventListener('abort', () => {
      this.entries = this.entries.filter((e) => e !== entry);
    });
  }
  dispatch(type: string, init: Record<string, unknown> = {}) {
    let stopped = false;
    const event = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      ...init,
    };
    const matching = this.entries.filter((e) => e.type === type);
    for (const entry of [...matching.filter((e) => e.capture), ...matching.filter((e) => !e.capture)]) {
      if (stopped) break;
      entry.listener(event);
    }
    return event;
  }
}

export class FakeElement extends FakeTarget {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  innerHTML = '';
  type = '';
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = { touchAction: '' };
  attributes: Record<string, string> = {};
  rect = { left: 0, right: 0, top: 0, bottom: 0 };
  ownerDocument: FakeDocument;
  constructor(doc: FakeDocument) {
    super();
    this.ownerDocument = doc;
  }
  classList = {
    names: () => this.className.split(' ').filter(Boolean),
    contains: (n: string) => this.classList.names().includes(n),
    add: (n: string) => this.classList.toggle(n, true),
    remove: (n: string) => this.classList.toggle(n, false),
    toggle: (n: string, on: boolean) => {
      const rest = this.classList.names().filter((c) => c !== n);
      this.className = (on ? [...rest, n] : rest).join(' ');
    },
  };
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  setPointerCapture() {}
  /** Depth-first search by predicate. */
  find(match: (el: FakeElement) => boolean): FakeElement {
    const walk = (el: FakeElement): FakeElement | undefined =>
      match(el) ? el : el.children.map(walk).find(Boolean);
    const found = walk(this);
    if (!found) throw new Error('element not found');
    return found;
  }
}

export class FakeWindow extends FakeTarget {
  location = { search: '' };
  innerWidth = 844;
  innerHeight = 390;
  coarse = false;
  anyFine = false;
  matchMedia = (query = '') => {
    if (query.includes('any-pointer: fine')) return { matches: this.anyFine };
    if (query.includes('orientation: portrait')) return { matches: this.innerHeight > this.innerWidth };
    return { matches: this.coarse };
  };
}

export class FakeDocument extends FakeTarget {
  hidden = false;
  activeElement: FakeElement | null = null;
  defaultView = new FakeWindow();
  documentElement: FakeElement = new FakeElement(this);
  createElement() {
    return new FakeElement(this);
  }
  querySelectorAll() {
    return [];
  }
}

export function createFakeDom() {
  const doc = new FakeDocument();
  const host = doc.createElement();
  const canvas = doc.createElement();
  return { doc, win: doc.defaultView, host, canvas, hostEl: host as any, canvasEl: canvas as any };
}
