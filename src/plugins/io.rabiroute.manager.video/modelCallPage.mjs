import { hostedCallSettings, hostedWorkflowName, isHostedVideo, legacyHostedWorkflowId } from './hostedVideo.mjs';
import { VideoError } from './service.mjs';

function order(a, b) {
  if (a.startedAt !== b.startedAt) return a.startedAt > b.startedAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

const activeStatuses = new Set(['queued', 'running']);

function mediaCall(service, keyNames, job, queuePosition) {
  const { modelCall, externalModelKeyId, computeDeviceId } = job;
  const source = externalModelKeyId ? 'api' : modelCall?.source ?? (job.computeOnly ? 'api' : 'model-library');
  const caller = modelCall?.caller || (externalModelKeyId ? keyNames.get(externalModelKeyId) || `Key …${externalModelKeyId.slice(-8)}` : '');
  const kind = service.view(job).mediaKind;
  const hosted = isHostedVideo(job.model);
  const workflowId = hosted ? job.workflowId ?? legacyHostedWorkflowId : undefined;
  const hasSteps = Number.isFinite(job.progressValue) && Number.isFinite(job.progressMax)
    && job.progressValue >= 0 && job.progressMax > 0;
  return { id: job.id, source, startedAt: job.createdAt, executionStartedAt: job.startedAt,
    finishedAt: service.catalog.states[job.status]?.terminal ? job.updatedAt : null, status: job.status, kind,
    model: hosted ? job.workflowId ?? job.model : job.model,
    ...(hosted ? { catalogModelId: workflowId, catalogModelName: hostedWorkflowName(workflowId) } : {}),
    provider: hosted ? 'AutoDL' : job.model.startsWith('cli:') ? 'CLI' : 'ComfyUI',
    device: computeDeviceId || '', caller, reference: modelCall?.reference || job.id, usage: {},
    ...(job.status === 'running' && typeof job.progressStage === 'string' && job.progressStage
      ? { progressStage: job.progressStage, ...(hasSteps ? { progressValue: Math.min(job.progressValue, job.progressMax),
        progressMax: job.progressMax, progressUnit: job.progressUnit || '' } : {}) } : {}),
    ...(queuePosition ? { queuePosition } : {}),
    media: job.outputPurged ? 'removed' : job.status === 'succeeded' && job.output ? 'available' : undefined,
    references: job.references?.length ?? 0 };
}

export function modelCallDetail({ history, service, keyNames }, id) {
  const job = service.jobs.get(id);
  if (!job) return history?.list({ id, limit: 1 })[0];
  const call = mediaCall(service, keyNames, job);
  const hosted = isHostedVideo(job.model);
  const modelName = hosted ? call.catalogModelName : service.catalog.models.find(model => model.id === job.model)?.label;
  const parameters = hosted
    ? hostedCallSettings(call.catalogModelId, job.callSettings ?? job.parameters ?? job)
    : Object.fromEntries(['width', 'height', 'frames', 'fps', 'seed', 'samplingSteps', 'generateAudio']
      .filter(key => Number.isFinite(job[key]) || typeof job[key] === 'boolean').map(key => [key, job[key]]));
  return { ...call, catalogModelId: call.catalogModelId ?? job.model, catalogModelName: modelName,
    parameters: { ...(!hosted && job.workflowId ? { workflowId: job.workflowId } : {}), ...parameters,
      ...(!hosted && job.firstFrame ? { firstFrame: true } : {}), ...(!hosted && job.lastFrame ? { lastFrame: true } : {}) },
    ...(job.externalModelKeyId && job.modelCall?.callerIp ? { callerIp: job.modelCall.callerIp } : {}) };
}

function mediaRows(service, keyNames, { source, kind, status, query }, activeOnly = false) {
  const rows = [];
  const search = query?.toLowerCase();
  const imageIds = new Set(service.catalog.models.filter(model => model.mode === 'image').map(model => model.id));
  let queuePosition = 0;
  for (const job of service.jobs.values()) {
    const position = activeOnly && job.status === 'queued' ? ++queuePosition : undefined;
    if (activeOnly && !activeStatuses.has(job.status)) continue;
    const jobKind = imageIds.has(job.model) || job.model.startsWith('cli:') ? 'image' : 'video';
    if ((kind && kind !== jobKind) || (status && status !== job.status)) continue;
    const row = mediaCall(service, keyNames, job, position);
    if (source && source !== row.source) continue;
    if (search && ![row.id, row.model, row.catalogModelId, row.catalogModelName, row.provider, row.device, row.caller, row.reference].join(' ').toLowerCase().includes(search)) continue;
    rows.push(row);
  }
  return rows;
}

export function modelCallActivity({ history, service, keyNames }, { source, kind, status, query, limit = 100 }) {
  const filter = { source, kind, status, query };
  const media = mediaRows(service, keyNames, filter, true);
  const textAndSpeech = !status || status === 'running'
    ? history?.list({ source, kind, query, status: 'running', limit: limit + 1 }) ?? [] : [];
  const rows = [...textAndSpeech, ...media].sort((a, b) =>
    a.status === b.status ? (a.status === 'queued' ? -order(a, b) : order(a, b))
      : a.status === 'running' ? -1 : 1);
  return { items: rows.slice(0, limit), hasMore: rows.length > limit, observedAt: new Date().toISOString() };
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
  const media = mediaRows(service, keyNames, { source, kind, status, query });
  const pageMedia = cutoff ? media.filter(row => order(row, cutoff) > 0) : media;
  const rows = [...textAndSpeech, ...pageMedia].sort(order);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last
    ? Buffer.from(JSON.stringify([scope, last.startedAt, last.id])).toString('base64url') : null };
}
