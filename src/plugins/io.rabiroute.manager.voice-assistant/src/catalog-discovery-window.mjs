const timedOut = Symbol('catalog discovery timed out');
const unavailable = Symbol('catalog discovery unavailable');

/** Bound the display read without cancelling a provider refresh shared with other callers. */
export async function readCatalogWithin(read, previousRows, { timeoutMs = 8000, onTimeout } = {}) {
  let timer;
  try {
    const result = await Promise.race([
      Promise.resolve().then(read).catch(() => unavailable),
      new Promise(resolve => { timer = setTimeout(() => resolve(timedOut), timeoutMs); }),
    ]);
    if (result === timedOut) onTimeout?.();
    return result === timedOut || result === unavailable ? previousRows() : result;
  } finally {
    clearTimeout(timer);
  }
}
