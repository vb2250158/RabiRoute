import { isComposingKey } from "../keyboardInput";

/** Keep the highlighted destination when a directory response inserts or reorders rows. */
export function searchNavigation(area: () => HTMLElement | undefined) {
  // undefined waits for the first match. null stays clear until the next arrow or query.
  let selected: HTMLElement | null | undefined;
  let position = -1;
  function rows() {
    return [...area()?.querySelectorAll<HTMLElement>("[data-search-id]") ?? []];
  }
  function highlight(item: typeof selected, index: number, scroll = false) {
    if (selected !== item) selected?.classList.remove("ws-focused");
    selected = item;
    position = index;
    item?.classList.add("ws-focused");
    if (scroll) item?.scrollIntoView({ block: "nearest" });
  }
  function clear() {
    highlight(null, -1);
  }
  function reset() {
    const root = area();
    if (root) root.scrollTop = 0;
    highlight(root?.querySelector<HTMLElement>("[data-search-id]") ?? undefined, 0);
  }
  function refresh() {
    if (selected === null) return;
    if (!selected) return reset();
    const list = rows();
    const id = selected.dataset.searchId;
    const index = list.findIndex(row => row.dataset.searchId === id);
    if (index < 0) return clear();
    highlight(list[index], index, index !== position);
  }
  function navigate(event: KeyboardEvent) {
    if (isComposingKey(event) || !["Enter", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    if (event.key === "Enter") {
      if (!selected || !area()?.contains(selected)) return;
      event.preventDefault();
      selected.click();
      return;
    }
    const list = rows();
    if (!list.length) return;
    event.preventDefault();
    const index = selected ? list.indexOf(selected) : -1;
    const step = event.key === "ArrowUp" ? -1 : 1;
    const next = index < 0 ? (step < 0 ? list.length - 1 : 0) : (index + step + list.length) % list.length;
    highlight(list[next], next, true);
  }
  return { clear, reset, refresh, navigate };
}
