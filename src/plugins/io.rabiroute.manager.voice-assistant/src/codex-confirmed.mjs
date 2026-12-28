import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivateRecord } from './codex-account-note.mjs';

function evidence(models) {
  if (!models || typeof models !== 'object' || Array.isArray(models)) return {};
  return Object.fromEntries(Object.entries(models).filter(([model, ms]) =>
    /^[a-zA-Z0-9._-]{1,128}$/.test(model) && !['__proto__', 'constructor', 'prototype'].includes(model) &&
    Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000));
}

// Evidence only: account-scoped, no credentials, no automatic probes.
export function confirmedModels(directory) {
  const file = join(directory, 'codex-confirmed-models-v1.json');
  function read() {
    try { return JSON.parse(readFileSync(file,'utf8')); }
    catch (err) { if (err.code==='ENOENT') return {}; throw err; }
  }
  function merge(rows, authorize) {
    const data = read();
    let count = 0;
    for (const { id, confirmed } of rows) {
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) continue;
      const prior = evidence(data[id]);
      for (const [model, ms] of Object.entries(evidence(confirmed))) {
        if (Object.hasOwn(prior, model) && prior[model] >= ms) continue;
        data[id] ??= {};
        data[id][model] = ms;
        count++;
      }
    }
    if (count) {
      authorize();
      writePrivateRecord(file, JSON.stringify(data));
    }
    return count;
  }
  return {
    merge,
    snapshot(ids) {
      const data = read();
      return new Map(Array.from(ids, id => [id, evidence(data[id])]));
    },
    list(id) {
      try { return Object.keys(evidence(read()[id])); }
      catch { return []; }
    },
    record(id,model) {
      if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-zA-Z0-9._-]{1,128}$/.test(model)) return;
      merge([{ id, confirmed: { [model]: Date.now() } }], () => {});
    }
  };
}
