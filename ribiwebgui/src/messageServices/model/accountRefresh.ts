/** Use one directory read at a time. A burst of changes needs only one further read. */
export function createAccountRefresh(read: (signal: AbortSignal, superseded: () => boolean) => Promise<boolean>) {
  let active: { controller: AbortController; dirty: boolean; resample: boolean; result: Promise<boolean> } | undefined;
  let disposed = false;

  function invalidate() {
    const previous = active;
    active = undefined;
    previous?.controller.abort();
  }

  // A runtime hint requests a newer status sample. Only directory changes
  // supersede a read or keep a caller waiting for a replacement directory.
  function sampleStatus() {
    if (active) active.resample = true;
    else void refresh();
  }

  function refresh(): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (active) {
      active.dirty = true;
      return active.result;
    }
    const controller = new AbortController();
    const current = { controller, dirty: true, resample: false, result: Promise.resolve(false) };
    active = current;
    const superseded = () => current !== active || current.dirty;
    current.result = Promise.resolve().then(async () => {
      let ok = false;
      try {
        while (active === current && current.dirty) {
          current.dirty = false;
          current.resample = false;
          ok = await read(controller.signal, superseded);
        }
        return active === current && ok;
      } finally {
        if (active === current) {
          active = undefined;
          if (current.resample) void refresh();
        }
      }
    });
    return current.result;
  }
  return { refresh, sampleStatus, invalidate, dispose() { disposed = true; invalidate(); } };
}
