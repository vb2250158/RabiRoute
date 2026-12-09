export const allCallDevices = '*';
export const callPageSize = 50;

type CallIdentity = { id: string; startedAt: string };
export type CallPage<T> = { items: T[]; nextCursor: string | null };
export type CachedCallPage<T> = CallPage<T> & { checkedAt: number };

export function compareCalls(a: CallIdentity, b: CallIdentity): number {
  if (a.startedAt !== b.startedAt) return a.startedAt > b.startedAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

export function mergeCallPage<T extends CallIdentity>(
  previous: CachedCallPage<T> | undefined,
  page: CallPage<T>,
  append: boolean,
  now = Date.now(),
): CachedCallPage<T> {
  let retained: T[] = [];
  const last = page.items.at(-1);
  if (previous && append) {
    const ids = new Set(page.items.map(item => item.id));
    retained = previous.items.filter(item => !ids.has(item.id));
  } else if (previous && last && page.nextCursor) {
    const oldIds = new Set(previous.items.map(item => item.id));
    // An overlapping window proves the cached tail connects to the refreshed head.
    if (page.items.some(item => oldIds.has(item.id))) {
      retained = previous.items.filter(item => compareCalls(item, last) > 0);
    }
  }
  return {
    items: [...page.items, ...retained].sort(compareCalls),
    nextCursor: !append && retained.length ? previous!.nextCursor : page.nextCursor,
    checkedAt: append && previous ? previous.checkedAt : now,
  };
}

export async function readCallDevices(
  devices: string[],
  signal: AbortSignal,
  read: (device: string) => Promise<void>,
): Promise<void> {
  const pending = devices.values();
  async function worker() {
    for (const device of pending) {
      if (signal.aborted) return;
      await read(device);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, devices.length) }, worker));
}
