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
      // Enter can still be held when a retry returns focus to the search field.
      if (!event.repeat) selected.click();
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
  function reveal() {
    // A new status row can shrink the list without changing an item index.
    if (position > 0 && selected && area()?.contains(selected)) selected.scrollIntoView({ block: "nearest" });
  }
  return { clear, reset, refresh, navigate, reveal };
}

/** The dialog already trims and lowercases the query. Search in directory order. */
export function searchMatcher(query: string) {
  const terms = query ? query.split(/\s+/) : [];
  function matches(...values: string[]) {
    return terms.every(term => values.some(value => value.toLocaleLowerCase().includes(term)));
  }
  function rows<T>(source: readonly T[], limit: number, fields: (row: T) => string[]) {
    if (!terms.length) return source.slice(0, limit);
    const found: T[] = [];
    for (const row of source) {
      if (!matches(...fields(row))) continue;
      found.push(row);
      if (found.length === limit) break;
    }
    return found;
  }
  return { matches, rows };
}

type SearchSource = { incomplete: boolean; busy: boolean; refresh: () => void };

/** A retry belongs to the unavailable directories, never to the highlighted result. */
export function searchRecovery(sessions: SearchSource[], devices: SearchSource) {
  const missingSessions = sessions.some(source => source.incomplete);
  if (!missingSessions && !devices.incomplete) return;
  const message = missingSessions
    ? devices.incomplete ? "未能加载全部会话和设备" : "未能加载全部会话"
    : "未能加载全部设备";
  const available = [...sessions, devices].filter(source => source.incomplete && !source.busy);
  return { message, busy: !available.length, retry() { for (const source of available) source.refresh(); } };
}
