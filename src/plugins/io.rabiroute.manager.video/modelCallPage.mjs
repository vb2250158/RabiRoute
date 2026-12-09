import { isHostedVideo } from './hostedVideo.mjs';
import { VideoError } from './service.mjs';

function order(a, b) {
  if (a.startedAt !== b.startedAt) return a.startedAt > b.startedAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

function mediaCall(service, keyNames, job) {
  const { modelCall, externalModelKeyId, computeDeviceId } = job;
  const source = externalModelKeyId ? 'api' : modelCall?.source ?? (job.computeOnly ? 'api' : 'model-library');
  const caller = modelCall?.caller || (externalModelKeyId ? keyNames.get(externalModelKeyId) || `Key …${externalModelKeyId.slice(-8)}` : '');
  const kind = service.view(job).mediaKind;
  return { id: job.id, source, startedAt: job.createdAt, executionStartedAt: job.startedAt,
    finishedAt: service.catalog.states[job.status]?.terminal ? job.updatedAt : null, status: job.status, kind,
    model: isHostedVideo(job.model) ? job.workflowId ?? job.model : job.model,
    provider: isHostedVideo(job.model) ? 'AutoDL' : job.model.startsWith('cli:') ? 'CLI' : 'ComfyUI',
    device: computeDeviceId || '', caller, reference: modelCall?.reference || job.id, usage: {},
    media: job.outputPurged ? 'removed' : job.status === 'succeeded' && job.output ? 'available' : undefined,
    references: job.references?.length ?? 0 };
}

export function modelCallDetail({ history, service, keyNames }, id) {
  const job = service.jobs.get(id);
  return job ? mediaCall(service, keyNames, job) : history?.list({ id, limit: 1 })[0];
}

export function modelCallPage({ history, service, keyNames }, { source, kind, status, query, cursor, limit = 50 }) {
  const scope = kind || status || query ? JSON.stringify([source ?? '', kind ?? '', status ?? '', query ?? '']) : source ?? '';
  let before;
  if (cursor) {
    try {
      const [savedSource, startedAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (savedSource !== scope || !Number.isFinite(Date.parse(startedAt)) || typeof id !== 'string' || id.length > 128) throw Error();
      before = [startedAt, id];
    } catch { throw new VideoError('调用记录分页已失效，请刷新后重试。', 400); }
  }
  const input = { source, kind, status, query, before, limit: limit + 1 };
  const textAndSpeech = history?.list(input) ?? [];
  const cutoff = before && { startedAt: before[0], id: before[1] };
  const media = [];
  const search = query?.toLowerCase();
  const imageIds = new Set(service.catalog.models.filter(model => model.mode === 'image').map(model => model.id));
  for (const job of service.jobs.values()) {
    const jobKind = imageIds.has(job.model) || job.model.startsWith('cli:') ? 'image' : 'video';
    if ((kind && kind !== jobKind) || (status && status !== job.status)) continue;
    const jobRow = mediaCall(service, keyNames, job);
    if (source && source !== jobRow.source) continue;
    if (search && ![jobRow.id, jobRow.model, jobRow.provider, jobRow.device, jobRow.caller, jobRow.reference].join(' ').toLowerCase().includes(search)) continue;
    if (!cutoff || order(jobRow, cutoff) > 0) media.push(jobRow);
  }
  const rows = [...textAndSpeech, ...media].sort(order);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last
    ? Buffer.from(JSON.stringify([scope, last.startedAt, last.id])).toString('base64url') : null };
}
