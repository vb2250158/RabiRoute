import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkedFs } from './requestAccess.mjs';

const settingsFile = service => path.join(service.runtime.stateRoot, 'api-media-retention.json');
const missing = error => { if (error.code !== 'ENOENT') throw error; };

export async function apiMediaLimit(service, access) {
  const value = await checkedFs(access).readFile(settingsFile(service), 'utf8').catch(missing);
  if (!value) return null;
  const { maxBytes } = JSON.parse(value);
  if (maxBytes !== null && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) throw Error('Invalid API media retention setting.');
  return maxBytes;
}

async function apiMediaFiles(service, access) {
  const fs = checkedFs(access);
  const entries = [];
  const activeAssets = new Set();
  for (const job of service.jobs.values()) {
    if (!service.catalog.states[job.status]?.terminal) {
      for (const id of job.references ?? []) activeAssets.add(id);
      continue;
    }
    if (!job.externalModelKeyId || !job.output || job.outputPurged) continue;
    const file = await service.outputPath(job, access).catch(missing);
    const stat = file && await fs.stat(file).catch(missing);
    if (stat?.isFile()) entries.push({ file, size: stat.size, createdAt: Date.parse(job.createdAt), job });
    else if (!stat) entries.push({ size: 0, createdAt: Date.parse(job.createdAt), job });
  }
  const assets = service.computeAssets;
  const names = assets ? await fs.readdir(assets.root).catch(missing) : [];
  for (const name of names ?? []) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const assetId = name.slice(0, -5);
    const { record, file } = await assets.file(assetId, access);
    if (!record.externalModelKeyId || !['image', 'video'].includes(record.kind)) continue;
    const stat = await fs.stat(file).catch(missing);
    if (stat?.isFile()) entries.push({ assetId, size: stat.size, createdAt: stat.mtimeMs, protected: activeAssets.has(assetId) });
  }
  return entries;
}

const total = entries => entries.reduce((sum, item) => sum + item.size, 0);
export async function apiMediaStorage(service, access) {
  const maxBytes = await apiMediaLimit(service, access);
  const usedBytes = total(await apiMediaFiles(service, access));
  return { maxBytes, usedBytes };
}

async function prune(service, maxBytes, access) {
  const fs = checkedFs(access);
  const entries = await apiMediaFiles(service, access);
  let usedBytes = total(entries);
  for (const entry of entries.sort((left, right) => left.createdAt - right.createdAt)) {
    if (usedBytes <= maxBytes && (entry.assetId || entry.file)) continue;
    if (entry.protected) continue;
    access?.beforeMutation();
    if (entry.job) {
      // A missing file can be reconciled if writing the receipt failed after deletion.
      const job = entry.job;
      if (entry.file) await fs.rm(entry.file, { force: true });
      const receipt = { ...job, output: undefined, outputPurged: true };
      await service.save(receipt, access, { preserveUpdatedAt: true });
      service.jobs.set(job.id, receipt);
    } else await service.computeAssets.remove(entry.assetId, access);
    usedBytes -= entry.size;
  }
  return { maxBytes, usedBytes };
}

export function maintainApiMedia(service, access) {
  return service.exclusive(async () => {
    const maxBytes = await apiMediaLimit(service, access);
    if (maxBytes !== null && service.ownsJobState && !service.closing) await prune(service, maxBytes, access);
  }, access);
}

export function saveApiMediaLimit(service, maxBytes, access) {
  return service.exclusive(async () => {
    access.assert();
    const fs = checkedFs(access);
    const file = settingsFile(service);
    const temp = file + '.' + randomUUID() + '.tmp';
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(temp, JSON.stringify({ maxBytes }), { flag: 'wx' });
      access.beforeMutation();
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
    return maxBytes === null ? apiMediaStorage(service, access) : prune(service, maxBytes, access);
  }, access);
}
