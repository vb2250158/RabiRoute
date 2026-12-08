import { AsyncLocalStorage } from 'node:async_hooks';

export function createTrackedChatModel(createModel, options, history, details, aggregateUsage) {
  const scope = new AsyncLocalStorage();
  const model = createModel({ ...options, onUsage(sample) {
    aggregateUsage(sample);
    const current = scope.getStore();
    if (current) current.usage = sample;
  } });
  const failure = error => options.signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed';
  function open() {
    const current = { usage: undefined };
    const finish = history.start(details);
    const run = action => scope.run(current, action);
    return { run, finish: status => finish(status, current.usage) };
  }
  return {
    ...model,
    ...(model.prompt && { async prompt(...args) {
      const call = open();
      try { const value = await call.run(() => model.prompt(...args)); call.finish('succeeded'); return value; }
      catch (error) { call.finish(failure(error)); throw error; }
    } }),
    ...(model.promptStreaming && { async promptStreaming(...args) {
      const call = open();
      try {
        const stream = await call.run(() => model.promptStreaming(...args));
        return { ...stream, async read(...readArgs) {
          try {
            const result = await call.run(() => stream.read(...readArgs));
            if (result.done) call.finish('succeeded');
            return result;
          } catch (error) { call.finish(failure(error)); throw error; }
        }, async cancel(...cancelArgs) {
          try { return await call.run(() => stream.cancel(...cancelArgs)); }
          finally { call.finish('cancelled'); }
        } };
      } catch (error) { call.finish(failure(error)); throw error; }
    } }),
  };
}
