// DOM helpers. Elements are built with createElement and text with textContent only.

/** Creates an element with a class, text and attributes; strings in children become text. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  if (props.className) {
    node.className = props.className;
  }
  if (props.text !== undefined) {
    node.textContent = props.text;
  }
  for (const [name, value] of Object.entries(props.attrs || {})) {
    node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

/** Saves a blob as a download. */
export function save(name, blob) {
  const link = el("a", { attrs: { download: name } });
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** A short message at the bottom of the screen, read out by screen readers. */
export class Toast {
  constructor(node) {
    this.node = node;
    this.timer = null;
  }

  show(message) {
    this.node.textContent = message;
    this.node.hidden = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.node.hidden = true; }, 3200);
  }
}

/**
 * One floating tooltip for every [data-tip] element, shown on hover and keyboard focus
 * (a tap focuses it on touch screens). Screen readers get the same text from
 * aria-description, so it never becomes part of a button's name.
 */
export class Tips {
  constructor() {
    this.node = el("div", { className: "tooltip", attrs: { "aria-hidden": "true" } });
    this.node.hidden = true;
    this.target = null;
    document.body.append(this.node);
    document.addEventListener("pointerover", (event) => this.showFor(event.target));
    document.addEventListener("focusin", (event) => this.showFor(event.target));
    document.addEventListener("pointerout", (event) => {
      if (this.target && !this.target.contains(event.relatedTarget)) {
        this.hide();
      }
    });
    document.addEventListener("focusout", () => this.hide());
    document.addEventListener("keydown", (event) => event.key === "Escape" && this.hide());
    window.addEventListener("scroll", () => this.hide(), { passive: true });
  }

  /** Copy each tip into aria-description; call again after adding tipped elements. */
  static describe(root = document) {
    for (const node of root.querySelectorAll("[data-tip]")) {
      node.setAttribute("aria-description", node.dataset.tip);
    }
  }

  showFor(start) {
    const target = start instanceof Element ? start.closest("[data-tip]") : null;
    if (!target || target === this.target) {
      return;
    }
    this.target = target;
    this.node.textContent = target.dataset.tip;
    this.node.hidden = false;
    const box = target.getBoundingClientRect();
    const tip = this.node.getBoundingClientRect();
    const left = Math.min(Math.max(8, box.left + box.width / 2 - tip.width / 2), window.innerWidth - tip.width - 8);
    const below = box.bottom + 8 + tip.height < window.innerHeight;
    this.node.style.left = `${left}px`;
    this.node.style.top = `${below ? box.bottom + 8 : box.top - tip.height - 8}px`;
  }

  hide() {
    this.target = null;
    this.node.hidden = true;
  }
}
