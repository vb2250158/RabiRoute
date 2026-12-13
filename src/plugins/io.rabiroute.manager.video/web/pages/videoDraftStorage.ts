export type DraftRecord<T> = { revision: number; value: T | null; title: string };

export function canvasRevisionConflict(failure: unknown): boolean {
  return (failure as { status?: number } | null)?.status === 409;
}

export async function retryCanvasRevision<T extends { revision: number }, R>(
  initial: T, readCurrent: () => Promise<T>, save: (current: T) => Promise<R>,
): Promise<R> {
  let current = initial;
  for (let attempt = 0; ; attempt++) {
    try { return await save(current); }
    catch (failure) {
      if (!canvasRevisionConflict(failure) || attempt === 2) throw failure;
      const latest = await readCurrent();
      if (latest.revision <= current.revision) throw failure;
      current = latest;
    }
  }
}

export function restoreMediaComputeSelection(value: { modelComputeDeviceId?: string; serviceDeviceId?: string }) {
  const modelDeviceId = typeof value.modelComputeDeviceId === "string" ? value.modelComputeDeviceId : undefined;
  const legacyDeviceId = typeof value.serviceDeviceId === "string" ? value.serviceDeviceId : "";
  return { deviceId: modelDeviceId ?? "", pendingImageDeviceId: modelDeviceId ?? legacyDeviceId };
}

async function api(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const value = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(value?.message || '项目保存服务不可用。'), { status: response.status });
  if (!value) throw new Error('项目保存服务返回了无效的响应。');
  return value;
}
async function encode(value: unknown): Promise<unknown> {
  if (value instanceof Blob) return new Promise((resolve,reject) => {
    const reader=new FileReader(); reader.onload=()=>resolve({__rabiAudio:String(reader.result)}); reader.onerror=reject;reader.readAsDataURL(value);
  });
  if (Array.isArray(value)) return Promise.all(value.map(encode));
  if (value && typeof value==='object') return Object.fromEntries(await Promise.all(Object.entries(value).map(async([key,item])=>[key,await encode(item)])));
  return value;
}
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value==='object') {
    const data=(value as {__rabiAudio?:string}).__rabiAudio;
    if(typeof data==='string' && /^data:audio\/[a-z0-9.+-]+;base64,/i.test(data)) {
      const [header,content]=data.split(','); const raw=atob(content!);
      return new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:header!.slice(5,-7)});
    }
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,decode(item)]));
  }
  return value;
}
function draftPath(key:string,canvasId?:string) { return canvasId ? `/api/workbench/v2/projects/${encodeURIComponent(key)}/canvases/${encodeURIComponent(canvasId)}/editor` : `/api/video/projects/${encodeURIComponent(key)}`; }
export async function readDraft<T>(key: string,canvasId?:string, signal = AbortSignal.timeout(15000)): Promise<DraftRecord<T>> {
  const record=await api(draftPath(key,canvasId), { signal });
  return {...record,value:decode(record.value)};
}
export async function writeDraft<T>(key: string,value:T,revision:number,title:string,canvasId?:string):Promise<number> {
  const record=await api(draftPath(key,canvasId),{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({value:await encode(value),revision,title}),signal:AbortSignal.timeout(15000)});
  return record.revision;
}

export async function sameDraftValue(previous: unknown, latest: unknown) {
  function sortedJson(value: unknown) {
    return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item);
  }
  const [base, remote] = await Promise.all([encode(previous), encode(latest)]);
  return sortedJson(base) === sortedJson(remote);
}

type MediaDraft = { items: { id: string; kind?: string }[]; selected?: string[]; active?: string; positions?: Record<string, unknown> };

// /editor projects its stored material through the canvas graph. A confirmed delete changes
// this projection even when the underlying media material has not changed.
function projectRetainedCards<T extends MediaDraft>(base: T | null, edited: T): T | null {
  if (!base) return null;
  const ids = new Set(edited.items.map(item => item.id));
  const items = base.items.filter(item => ids.has(item.id));
  if (!items.length) return null;
  if (items.length === base.items.length) return base;
  return {
    ...base,
    items,
    selected: base.selected?.filter(id => ids.has(id)),
    positions: base.positions && Object.fromEntries(Object.entries(base.positions).filter(([id]) => ids.has(id))),
    active: base.active && ids.has(base.active) ? base.active : items.find(item => item.kind === 'video')?.id ?? '',
  };
}

export async function saveCanvasMediaDraft<T extends MediaDraft>(projectId: string, canvasId: string, base: DraftRecord<T>, value: T, title: string) {
  // A canvas-saved event can replay the current media projection. It is not a new edit.
  if (title === base.title && await sameDraftValue(base.value, value)) return { record: base, recovered: false };
  const edited = { ...base, value, title };
  return retryCanvasRevision(base, () => readDraft<T>(projectId, canvasId), async current => {
    if (current !== base) {
      if (edited.title === current.title && await sameDraftValue(edited.value, current.value)) return { record: current, recovered: true };
      const projected = projectRetainedCards(base.value, value);
      const sameMedia = await sameDraftValue(base.value, current.value) ||
        (projected !== base.value && await sameDraftValue(projected, current.value));
      if (!sameMedia || (base.title !== title && base.title !== current.title && title !== current.title)) {
        throw new Error('媒体卡片在别处有新编辑，当前编辑已留在此页。');
      }
    }
    const savedTitle = title === base.title ? current.title : title;
    const revision = await writeDraft(projectId, value, current.revision, savedTitle, canvasId);
    return { record: { ...edited, title: savedTitle, revision }, recovered: current !== base };
  });
}
