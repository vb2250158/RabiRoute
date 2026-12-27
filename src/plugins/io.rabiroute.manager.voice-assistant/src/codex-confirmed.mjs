import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Evidence only: account-scoped, no credentials, no automatic probes.
export function confirmedModels(directory) {
  const file = join(directory, 'codex-confirmed-models-v1.json');
  function read() {
    try { return JSON.parse(readFileSync(file,'utf8')); }
    catch (err) { if (err.code==='ENOENT') return {}; throw err; }
  }
  return {
    list(id) {
      try { return Object.keys(read()[id] ?? {}).filter(m=>/^[a-zA-Z0-9._-]{1,128}$/.test(m)); }
      catch { return []; }
    },
    record(id,model) {
      if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-zA-Z0-9._-]{1,128}$/.test(model)) return;
      const data = read();
      data[id] = {...data[id], [model]:Date.now()};
      const tmp = file+'.'+randomUUID();
      writeFileSync(tmp, JSON.stringify(data), {flag:'wx',mode:0o600});
      renameSync(tmp,file);
    }
  };
}
