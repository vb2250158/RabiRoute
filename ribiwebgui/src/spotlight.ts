const CARD_SELECTOR = ".app-card, .rr-spotlight";

export function installCardSpotlight(root: HTMLElement = document.body): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let active: HTMLElement | undefined;
  let frame = 0;
  let pointer: PointerEvent | undefined;

  const clear = (): void => {
    if (!active) return;
    active.classList.remove("rr-spotlight");
    active.style.removeProperty("--rr-spot-x");
    active.style.removeProperty("--rr-spot-y");
    active = undefined;
  };

  const apply = (): void => {
    frame = 0;
    const event = pointer;
    if (!event || reduced.matches) { clear(); return; }
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>(CARD_SELECTOR) : null;
    if (!element) { clear(); return; }
    if (active && active !== element) clear();
    const rect = element.getBoundingClientRect();
    active = element;
    active.classList.add("rr-spotlight");
    active.style.setProperty("--rr-spot-x", Math.round(event.clientX - rect.left) + "px");
    active.style.setProperty("--rr-spot-y", Math.round(event.clientY - rect.top) + "px");
  };

  const onMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    pointer = event;
    if (!frame) frame = window.requestAnimationFrame(apply);
  };

  root.addEventListener("pointermove", onMove, { passive: true });
  root.addEventListener("pointerleave", clear, { passive: true });
  return () => {
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerleave", clear);
    if (frame) window.cancelAnimationFrame(frame);
    clear();
  };
}
