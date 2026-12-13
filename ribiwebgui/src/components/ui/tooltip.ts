import type { Directive } from "vue";

type TipListeners = Readonly<{ enter: () => void; leave: () => void }>;

const texts = new WeakMap<HTMLElement, string>();
const listeners = new WeakMap<HTMLElement, TipListeners>();
let tip: HTMLDivElement | undefined;
let target: HTMLElement | undefined;
let timer = 0;

function ensureTip(): HTMLDivElement {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "rr-tip";
    tip.setAttribute("role", "tooltip");
    tip.id = "rr-tip";
    document.body.append(tip);
  }
  return tip;
}

function place(el: HTMLElement): void {
  const node = ensureTip();
  const rect = el.getBoundingClientRect();
  const size = node.getBoundingClientRect();
  const gap = 8;
  let top = rect.top - size.height - gap;
  if (top < gap) top = rect.bottom + gap;
  const left = Math.max(gap, Math.min(rect.left + rect.width / 2 - size.width / 2, window.innerWidth - size.width - gap));
  node.style.top = Math.round(top) + "px";
  node.style.left = Math.round(left) + "px";
}

function show(el: HTMLElement, text: string): void {
  const node = ensureTip();
  node.textContent = text;
  target = el;
  el.setAttribute("aria-describedby", node.id);
  place(el);
  node.classList.add("rr-tip--visible");
}

function hide(): void {
  window.clearTimeout(timer);
  if (target) target.removeAttribute("aria-describedby");
  target = undefined;
  tip?.classList.remove("rr-tip--visible");
}

function schedule(el: HTMLElement): void {
  const text = texts.get(el);
  if (!text) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => show(el, text), 320);
}

function label(el: HTMLElement, text: string): void {
  if (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) return;
  el.setAttribute("aria-label", text);
  el.dataset.rrTipLabel = "true";
}

export const rrTip: Directive<HTMLElement, string> = {
  mounted(el, binding) {
    const text = typeof binding.value === "string" ? binding.value.trim() : "";
    if (!text) return;
    texts.set(el, text);
    label(el, text);
    // The styled tooltip replaces the native one while the directive is mounted.
    if (el.hasAttribute("title")) {
      el.dataset.rrTipTitle = el.getAttribute("title") ?? "";
      el.removeAttribute("title");
    }
    const enter = () => schedule(el);
    const leave = () => { if (target === el || !target) hide(); else window.clearTimeout(timer); };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("focus", enter);
    el.addEventListener("blur", leave);
    listeners.set(el, { enter, leave });
  },
  updated(el, binding) {
    const text = typeof binding.value === "string" ? binding.value.trim() : "";
    if (!text) return;
    texts.set(el, text);
    if (el.dataset.rrTipLabel === "true") el.setAttribute("aria-label", text);
    if (target === el) show(el, text);
  },
  unmounted(el) {
    const stored = listeners.get(el);
    if (!stored) return;
    el.removeEventListener("pointerenter", stored.enter);
    el.removeEventListener("pointerleave", stored.leave);
    el.removeEventListener("focus", stored.enter);
    el.removeEventListener("blur", stored.leave);
    listeners.delete(el);
    texts.delete(el);
    if (el.dataset.rrTipTitle !== undefined) {
      el.setAttribute("title", el.dataset.rrTipTitle);
      delete el.dataset.rrTipTitle;
    }
    if (target === el) hide();
  }
};

if (typeof window !== "undefined") {
  window.addEventListener("scroll", () => { if (target) hide(); }, { capture: true, passive: true });
}
