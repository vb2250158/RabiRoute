/** Shared browser event for the page toolbar's refresh action. */
export const pageRefreshEvent = "rabiroute:page-refresh";

/** Existing listeners can still consume a plain event. Only an explicit receipt
 * authorizes completion feedback. Superseded reads return no receipt. */
export type PageRefreshResult = { updated: boolean; message: string };
type PageRefreshRead = Promise<PageRefreshResult | undefined>;
type RefreshEvent = Event & { waitUntil?: (read: PageRefreshRead) => void };

export function trackPageRefresh(event: RefreshEvent, read: PageRefreshRead): void {
  event.waitUntil?.(read);
}

export async function requestPageRefresh(target: EventTarget): Promise<PageRefreshResult[]> {
  const reads: PageRefreshRead[] = [];
  target.dispatchEvent(Object.assign(new Event(pageRefreshEvent), {
    waitUntil: (read: PageRefreshRead) => reads.push(read)
  }));
  return (await Promise.all(reads)).filter((result): result is PageRefreshResult => result !== undefined);
}
