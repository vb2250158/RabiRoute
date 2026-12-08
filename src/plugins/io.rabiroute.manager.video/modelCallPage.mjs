import { isHostedVideo } from './hostedVideo.mjs';
import { VideoError } from './service.mjs';

function order(a, b) {
  if (a.startedAt !== b.startedAt) return a.startedAt > b.startedAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

export function modelCallPage({ history, service, keyNames }, { source, cursor, limit = 50 }) {
  let before;
  if (cursor) {
    try {
      const [savedSource, startedAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (savedSource !== (source ?? '') || !Number.isFinite(Date.parse(startedAt)) || typeof id !== 'string' || id.length > 128) throw Error();
      before = [startedAt, id];
    } catch { throw new VideoError('调用记录分页已失效，请刷新后重试。', 400); }
  }
  const input = { source, before, limit: limit + 1 };
  const textAndSpeech = history?.list(input) ?? [];
  const cutoff = before && { startedAt: before[0], id: before[1] };
  const media = [];
  for (const job of service.jobs.values()) {
    const { modelCall, externalModelKeyId, computeDeviceId } = job;
    const jobSource = externalModelKeyId ? 'api' : modelCall?.source ?? (job.computeOnly ? 'api' : 'model-library');
    if (source && jobSource !== source) continue;
    const caller = modelCall?.caller || (externalModelKeyId ? keyNames.get(externalModelKeyId) || `Key …${externalModelKeyId.slice(-8)}` : '');
    const jobRow = { id: job.id, source: jobSource, startedAt: job.createdAt, executionStartedAt: job.startedAt,
      finishedAt: service.catalog.states[job.status]?.terminal ? job.updatedAt : null, status: job.status,
      kind: service.catalog.models.find(model => model.id === job.model)?.mode === 'image' || job.model.startsWith('cli:') ? 'image' : 'video',
      model: isHostedVideo(job.model) ? job.workflowId ?? job.model : job.model,
      provider: isHostedVideo(job.model) ? 'AutoDL' : job.model.startsWith('cli:') ? 'CLI' : 'ComfyUI',
      device: computeDeviceId || '', caller, reference: modelCall?.reference || job.id, usage: {} };
    if (!cutoff || order(jobRow, cutoff) > 0) media.push(jobRow);
  }
  const rows = [...textAndSpeech, ...media].sort(order);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last
    ? Buffer.from(JSON.stringify([source ?? '', last.startedAt, last.id])).toString('base64url') : null };
}
