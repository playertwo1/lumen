// Just enough of a DOM for the views' helpers (views/dom.ts) to build nodes in
// Node. Writing `innerHTML` throws: a view that renders untrusted text must
// never parse it as markup, and a test that reaches for it fails loudly.

class FakeText {
  constructor(text) {
    this.nodeType = 3;
    this.data = String(text);
    this.parentNode = null;
  }
  get textContent() {
    return this.data;
  }
}

class FakeElement {
  constructor(tag, ns = null) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.title = "";
    const toDataAttr = (prop) =>
      `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    const fromDataAttr = (attr) =>
      attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => {
          if (typeof prop !== "string") return undefined;
          return this.attributes.get(toDataAttr(prop));
        },
        set: (_, prop, value) => {
          if (typeof prop === "string") {
            this.attributes.set(toDataAttr(prop), String(value));
          }
          return true;
        },
        deleteProperty: (_, prop) => {
          if (typeof prop === "string") {
            this.attributes.delete(toDataAttr(prop));
          }
          return true;
        },
        has: (_, prop) =>
          typeof prop === "string" && this.attributes.has(toDataAttr(prop)),
        ownKeys: () =>
          [...this.attributes.keys()]
            .filter((k) => k.startsWith("data-"))
            .map(fromDataAttr),
        getOwnPropertyDescriptor: (_, prop) => {
          if (typeof prop !== "string") return undefined;
          const attr = toDataAttr(prop);
          if (!this.attributes.has(attr)) return undefined;
          return {
            configurable: true,
            enumerable: true,
            value: this.attributes.get(attr),
            writable: true,
          };
        },
      },
    );
    this.scrollTop = 0;
    this.scrollHeight = 0;
    if (
      this.tagName === "INPUT" ||
      this.tagName === "TEXTAREA" ||
      this.tagName === "SELECT"
    ) {
      this.value = "";
    }
    this.style = { setProperty: (k, v) => (this.style[k] = v) };
    this.classList = {
      add: (c) =>
        (this.className = [
          ...new Set([...this.className.split(" ").filter(Boolean), c]),
        ].join(" ")),
      remove: (c) =>
        (this.className = this.className
          .split(" ")
          .filter((x) => x && x !== c)
          .join(" ")),
      contains: (c) => this.className.split(" ").includes(c),
      toggle: (c, on) =>
        (on ?? !this.classList.contains(c))
          ? this.classList.add(c)
          : this.classList.remove(c),
    };
  }
  set innerHTML(_) {
    throw new Error("innerHTML must never be used");
  }
  get innerHTML() {
    throw new Error("innerHTML must never be used");
  }
  set outerHTML(_) {
    throw new Error("outerHTML must never be used");
  }
  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML must never be used");
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(text) {
    this.childNodes = [];
    if (text !== "") this.append(new FakeText(text));
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  hasAttribute(k) {
    return this.attributes.has(k);
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  }
  setPointerCapture() {}
  addEventListener(type, fn) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((f) => f !== fn),
    );
  }
  get open() {
    return this.attributes.has("open");
  }
  set open(value) {
    const next = Boolean(value);
    const prev = this.open;
    if (next) {
      this.setAttribute("open", "");
    } else {
      this.removeAttribute("open");
    }
    if (next !== prev) {
      this.fire("toggle");
    }
  }
  showModal() {
    this.setAttribute("open", "");
  }
  close() {
    if (!this.open) return;
    this.removeAttribute("open");
    this.fire("close");
  }
  /** Calls the listeners of `type` with a minimal event. */
  fire(type, init = {}) {
    let stopped = false;
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      ...init,
    };
    const bubbles =
      type === "click" ||
      type === "focusin" ||
      type === "focusout" ||
      type === "keydown";
    let cur = this;
    while (cur) {
      event.currentTarget = cur;
      for (const fn of cur.listeners?.get(type) ?? []) fn(event);
      if (!bubbles || stopped) break;
      cur = cur.parentNode;
    }
    return event;
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = typeof n === "string" ? new FakeText(n) : n;
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  prepend(...nodes) {
    const added = nodes.map((n) =>
      typeof n === "string" ? new FakeText(n) : n,
    );
    for (const node of added) node.parentNode = this;
    this.childNodes.unshift(...added);
  }
  insertBefore(node, ref) {
    const n = typeof node === "string" ? new FakeText(node) : node;
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx === -1) this.childNodes.push(n);
    else this.childNodes.splice(idx, 0, n);
    return n;
  }
  replaceChildren(...nodes) {
    // As in a real DOM, the old children no longer have a parent.
    for (const old of this.childNodes) old.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  removeChild(node) {
    this.childNodes = this.childNodes.filter((n) => n !== node);
    node.parentNode = null;
    return node;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    if (idx === -1) return;
    const added = nodes.map((n) =>
      typeof n === "string" ? new FakeText(n) : n,
    );
    for (const node of added) node.parentNode = parent;
    parent.childNodes.splice(idx, 1, ...added);
    this.parentNode = null;
  }
  /** ID or compound class selector. */
  querySelector(selector) {
    const attribute = selector.match(
      /^\[([^=\]]+)(?:=["']?([^\]]+?)["']?)?\]$/,
    );
    if (attribute) {
      const [, name, value] = attribute;
      return (
        [...this.walk()].find(
          (e) =>
            e.attributes.has(name) &&
            (value === undefined || e.getAttribute(name) === value),
        ) ?? null
      );
    }
    if (selector.startsWith("#"))
      return [...this.walk()].find((e) => e.id === selector.slice(1)) ?? null;
    const wanted = selector.split(".").filter(Boolean);
    return (
      [...this.walk()].find((e) =>
        wanted.every((c) => e.classList.contains(c)),
      ) ?? null
    );
  }
  querySelectorAll(selector) {
    const attribute = selector.match(
      /^\[([^=\]]+)(?:=["']?([^\]]+?)["']?)?\]$/,
    );
    if (attribute) {
      const [, name, value] = attribute;
      return [...this.walk()].filter(
        (e) =>
          e.attributes.has(name) &&
          (value === undefined || e.getAttribute(name) === value),
      );
    }
    if (selector.startsWith(".")) {
      const wanted = selector.split(".").filter(Boolean);
      return [...this.walk()].filter((e) =>
        wanted.every((c) => e.classList.contains(c)),
      );
    }
    return [...this.walk()].filter((e) => e.tagName === selector.toUpperCase());
  }
  get id() {
    return this.getAttribute("id") ?? "";
  }
  set id(value) {
    this.setAttribute("id", value);
  }
  scrollIntoView() {}
  contains(node) {
    return node === this || [...this.walk()].includes(node);
  }
  focus() {
    document.activeElement = this;
  }
  blur() {
    if (document.activeElement === this) {
      document.activeElement = document.body;
    }
  }
  select() {}
  /** Every descendant element, depth first. */
  *walk() {
    for (const c of this.children) {
      yield c;
      yield* c.walk();
    }
  }
  /** Descendants by tag name ("A") or class (".md-p"). */
  find(selector) {
    const match = selector.startsWith(".")
      ? (e) => e.classList.contains(selector.slice(1))
      : (e) => e.tagName === selector.toUpperCase();
    return [...this.walk()].filter(match);
  }
}

export function installFakeDom() {
  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (ns, tag) => new FakeElement(tag, ns),
    createTextNode: (text) => new FakeText(text),
    body: new FakeElement("body"),
  };
  return { root: () => new FakeElement("div") };
}
