// The check is local. Only grants due for their daily renewal (or near
// expiry) reach the provider. Rechecking also covers wake and clock changes.
export function codexRenewalSchedule({ source, signal, readOnly, publish }) {
  let timer, running, stopped = false;
  function start(run, accepting) {
    if (stopped || timer || running || signal.aborted || readOnly()) return;
    const schedule = delay => {
      if (stopped || signal.aborted) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped || signal.aborted) return;
        if (readOnly()) return schedule(5 * 60_000);
        running = Promise.resolve().then(() => run(() => source.renewDue(accepting)))
          .then(({ renewed, failed }) => {
            if (renewed || failed) publish('codex_subscription_renewal', { renewed, failed });
          }, () => {
            if (!stopped && !signal.aborted) publish('codex_subscription_renewal_failed', { code: 'RENEWAL_UNAVAILABLE' });
          }).finally(() => {
            running = undefined;
            schedule(5 * 60_000);
          });
      }, delay);
      timer.unref?.();
    };
    schedule(5_000);
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    return running;
  }
  signal.addEventListener('abort', stop, { once: true });
  return { start, stop };
}
