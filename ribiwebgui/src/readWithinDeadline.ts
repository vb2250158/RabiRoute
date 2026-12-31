/** Discard late responses even when a custom transport ignores cancellation. */
export async function readWithSignal<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let aborted!: () => void;
  const result = new Promise<T>((resolve, reject) => {
    aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    read(signal).then(resolve, reject);
  });
  try {
    const value = await result;
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", aborted);
  }
}

/**
 * Include transport and decoding in the same deadline. Keep publication outside
 * the read callback. Writes must use their own operation receipts.
 */
export async function readWithinDeadline<T>(
  parent: AbortSignal | undefined, timeoutMs: number, read: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const timer = new AbortController();
  const signal = parent ? AbortSignal.any([parent, timer.signal]) : timer.signal;
  const timeout = setTimeout(() => timer.abort(new DOMException("读取超时，请刷新重试。", "TimeoutError")), timeoutMs);
  try {
    return await readWithSignal(signal, read);
  } finally {
    clearTimeout(timeout);
  }
}

/** Keep a temporary error from hiding an access denial by the other required read. */
export async function readRequiredPair<A, B>(
  parent: AbortSignal,
  left: (signal: AbortSignal) => Promise<A>,
  right: (signal: AbortSignal) => Promise<B>,
  denied: (error: unknown) => boolean
): Promise<[A, B]> {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, parent]);
  async function result<T>(read: (signal: AbortSignal) => Promise<T>) {
    try { return { ok: true as const, value: await read(signal) }; }
    catch (error) {
      if (denied(error)) throw error;
      return { ok: false as const, error };
    }
  }
  try {
    const [a, b] = await Promise.all([result(left), result(right)]);
    signal.throwIfAborted();
    if (!a.ok) throw a.error;
    if (!b.ok) throw b.error;
    return [a.value, b.value];
  } finally {
    controller.abort();
  }
}
