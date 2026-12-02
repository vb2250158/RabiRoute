type Attempt = { count: number; running: boolean; timer?: ReturnType<typeof setTimeout> };

/** These retries only refresh connection observations through the existing owners. */
export function createConnectorRecovery<Key extends string>(options: {
  retry: (key: Key) => Promise<void>;
  changed: (pending: ReadonlySet<Key>) => void;
  delays?: readonly number[];
}) {
  const delays = options.delays ?? [1_500, 5_000];
  const attempts = new Map<Key, Attempt>();
  let enabled = false;

  function publish(): void {
    options.changed(new Set([...attempts].filter(([, attempt]) =>
      enabled && (attempt.running || attempt.timer !== undefined)).map(([key]) => key)));
  }

  function cancelTimer(attempt: Attempt): void {
    if (attempt.timer !== undefined) clearTimeout(attempt.timer);
    attempt.timer = undefined;
  }

  function schedule(key: Key, attempt: Attempt): void {
    if (!enabled || attempt.running || attempt.timer !== undefined || attempt.count >= delays.length) return;
    attempt.timer = setTimeout(() => {
      attempt.timer = undefined;
      attempt.count += 1;
      attempt.running = true;
      publish();
      void options.retry(key).catch(() => {}).finally(() => {
        if (attempts.get(key) !== attempt) return;
        attempt.running = false;
        schedule(key, attempt);
        publish();
      });
    }, delays[attempt.count]);
  }

  return {
    update(keys: ReadonlySet<Key>, visible: boolean) {
      enabled = visible;
      for (const [key, attempt] of attempts) {
        if (!visible || !keys.has(key)) cancelTimer(attempt);
        if (!keys.has(key)) attempts.delete(key);
      }
      for (const key of keys) {
        let attempt = attempts.get(key);
        if (!attempt) {
          attempt = { count: 0, running: false };
          attempts.set(key, attempt);
        }
        schedule(key, attempt);
      }
      publish();
    },
    wake(key?: Key) {
      for (const [target, attempt] of attempts) {
        if ((key === undefined || key === target) && !attempt.running && attempt.count >= delays.length) {
          attempt.count = 0;
          schedule(target, attempt);
        }
      }
      publish();
    },
    clear() {
      for (const attempt of attempts.values()) cancelTimer(attempt);
      attempts.clear();
      publish();
    }
  };
}
