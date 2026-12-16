import type { PersonaChatReply } from '@shared/personaChatHistory';
import { personaHistoryTaskKey } from '@shared/personaChatHistory';
import type { MessageContextRecord } from '../../src/messageContextStore';
import { qqTimeBreak } from './qqChatLayout';

/** A node owns sessions: this Manager, a RabiLink computer or an enrolled Agent instance. */
export type HistoryConversationDevice = { key:string; title:string; path?:string; icon?:string; online?:boolean; status?:string; defaultOpen?:boolean };
export type HistoryConversationItem = { key:string; title:string; preview:string; time:string; subtitle?:string; agentProvider?:string; state?:import('./historySessionState').SessionStatus; running?:boolean; device?:HistoryConversationDevice; group?:{key:string;title:string;path:string} };
export type HistoryConversationRow =
  | { kind:'group'; key:string; title:string; path:string; count:number; latest:string }
  | { kind:'more'; key:string; groupKey:string; title:string; remaining:number }
  | { kind:'conversation'; key:string; conversation:HistoryConversationItem };
export type HistoryDeviceRow =
  | { kind:'device'; key:string; device:HistoryConversationDevice; count:number; latest:string; loaded:boolean }
  | { kind:'status'; key:string; label:string }
  | { kind:'group'; key:string; deviceKey:string; title:string; path:string; count:number; latest:string }
  | { kind:'more'; key:string; groupKey:string; title:string; remaining:number }
  | { kind:'conversation'; key:string; conversation:HistoryConversationItem };

/** Session times arrive as ISO strings; an unknown or relative value sorts last, never first. */
export function historyTimeValue(value:string|undefined):number {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}
type HistoryDeviceRowOptions = { limit:number; expanded:ReadonlySet<string>; status?:ReadonlyMap<string,string> };

function runningFirst<T>(items:readonly T[], running:(item:T)=>boolean):T[] {
  const active:T[] = [], idle:T[] = [];
  for (const item of items) (running(item) ? active : idle).push(item);
  return active.concat(idle);
}

/** Two collapse levels: a device hides its projects, and a project hides its sessions. */
export function historyDeviceRows(items:readonly HistoryConversationItem[], devices:readonly HistoryConversationDevice[], collapsed?:ReadonlySet<string>,
  options?:HistoryDeviceRowOptions):HistoryDeviceRow[] {
  return createHistoryDeviceRows(items, devices)(collapsed, options);
}

/** Cache the time index across activity updates and collapse changes. */
export function createHistoryDeviceRows(items:readonly HistoryConversationItem[], devices:readonly HistoryConversationDevice[]) {
  const byDevice = new Map<string,HistoryConversationItem[]>();
  for (const item of items) {
    const key = item.device?.key || '';
    if (!byDevice.has(key)) byDevice.set(key, []);
    byDevice.get(key)!.push(item);
  }
  // Declared devices keep their order; a device only present in loaded rows follows them.
  const declared = new Set(devices.map(device => device.key));
  const ordered = [...devices, ...[...byDevice].filter(([key]) => !declared.has(key)).map(([key, group]) => group[0]!.device ?? { key, title:key })];
  const indexed = ordered.map(device => {
    const sessions = byDevice.get(device.key) ?? [];
    const projects = new Map<string, {
      heading:HistoryConversationItem['group'];
      sessions:{ item:HistoryConversationItem; timestamp:number }[];
      latest:string;
      timestamp:number;
      sorted?:HistoryConversationItem[];
    }>();
    let latest = '', latestTimestamp = Number.NEGATIVE_INFINITY;
    for (const item of sessions) {
      const key = item.group?.key || '';
      let project = projects.get(key);
      if (!project) {
        project = { heading:item.group, sessions:[], latest:'', timestamp:Number.NEGATIVE_INFINITY };
        projects.set(key, project);
      }
      const time = item.time;
      const timestamp = historyTimeValue(time);
      project.sessions.push({ item, timestamp });
      if (timestamp > project.timestamp) {
        project.latest = time;
        project.timestamp = timestamp;
      }
      if (timestamp > latestTimestamp) {
        latest = time;
        latestTimestamp = timestamp;
      }
    }
    return {
      header: { kind:'device', key:`device:${device.key}`, device, count:sessions.length, latest, loaded:sessions.length > 0 || device.online === false } as const,
      projects: [...projects].sort(([, left], [, right]) => right.timestamp - left.timestamp)
    };
  });
  return (collapsed?:ReadonlySet<string>, options?:HistoryDeviceRowOptions):HistoryDeviceRow[] => {
    const rows: HistoryDeviceRow[] = [];
    for (const { header, projects } of indexed) {
      rows.push(header);
      if (collapsed?.has(header.key)) continue;
      const { device } = header;
      const status = !projects.length && options?.status?.get(device.key);
      if (status) rows.push({ kind:'status', key:`status:${device.key}`, label:status });
      const orderedProjects = runningFirst(projects, ([, project]) => project.sessions.some(({ item }) => item.running));
      for (const [projectKey, project] of orderedProjects) {
        const { heading, latest, sessions } = project;
        const rowKey = `project:${device.key}:${projectKey}`;
        rows.push({ kind:'group', key:rowKey, deviceKey:header.key, title:heading?.title ?? '', path:heading?.path ?? '', count:sessions.length, latest });
        if (collapsed?.has(rowKey)) continue;
        project.sorted ??= sessions.slice().sort((left, right) => right.timestamp - left.timestamp).map(({ item }) => item);
        const group = runningFirst(project.sorted, item => Boolean(item.running));
        const limit = options && !options.expanded.has(rowKey) ? options.limit : group.length;
        for (const item of group.slice(0, limit)) rows.push({ kind:'conversation', key:item.key, conversation:item });
        if (limit < group.length) rows.push({ kind:'more', key:`more:${rowKey}`, groupKey:rowKey, title:heading?.title ?? '', remaining:group.length - limit });
      }
    }
    return rows;
  };
}

/** Loaded projects of one device, used when a caller renders its own device header. */
export function historyProjectRows(items:readonly HistoryConversationItem[], collapsed?:ReadonlySet<string>,
  options?:{limit:number;expanded:ReadonlySet<string>}):HistoryDeviceRow[] {
  return historyDeviceRows(items, [], collapsed, options).filter(row => row.kind !== 'device');
}

/** Loaded projects follow their newest session, preserving source order within each project. */
export function historyConversationRows(items:readonly HistoryConversationItem[], grouped:boolean, collapsed?:ReadonlySet<string>, options?:{limit:number;expanded:ReadonlySet<string>}):HistoryConversationRow[] {
  const conversation = (item:HistoryConversationItem):HistoryConversationRow => ({kind:'conversation',key:item.key,conversation:item});
  if (!grouped) return items.map(conversation);
  const groups = new Map<string,HistoryConversationItem[]>();
  for (const item of items) {
    const key = item.group?.key || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return [...groups.values()].flatMap(group => {
    const heading = group[0]!.group;
    if (!heading) return group.map(conversation);
    const key = 'project:'+heading.key;
    const latest = group.reduce((newest,item)=>item.time>newest?item.time:newest,'');
    const header:HistoryConversationRow = {kind:'group',key,title:heading.title,path:heading.path,count:group.length,latest};
    if (collapsed?.has(key)) return [header];
    const limit = options && !options.expanded.has(key) ? options.limit : group.length;
    const rows:HistoryConversationRow[] = [header,...group.slice(0,limit).map(conversation)];
    if (limit < group.length) rows.push({kind:'more',key:'more:'+heading.key,groupKey:key,title:heading.title,remaining:group.length-limit});
    return rows;
  });
}

export function taskHistoryOutgoing(record:PersonaChatReply,taskKey?:string):boolean {
  return taskKey?record.kind!=='user_delivery'&&(record.sourceTaskKey||personaHistoryTaskKey(record.sessionId,record.sourceTaskOwner))===taskKey:record.kind==='user_delivery';
}

export function sameMessageGroupTime(before: number, after: number): boolean {
  return Number.isFinite(before) && Number.isFinite(after) && before > 0 && after >= before && !qqTimeBreak(after, before);
}

/** Compute both edges before rendering, including neighbours outside a virtual viewport. */
export function groupAdjacentMessages<T>(
  messages: readonly T[],
  key: (message: T) => string,
  canJoin: (previous: T, current: T) => boolean,
) {
  const joinsPrevious = new Set<string>();
  const joinsNext = new Set<string>();
  for (let index = 1; index < messages.length; index++) {
    const previous = messages[index - 1]!;
    const current = messages[index]!;
    if (canJoin(previous, current)) {
      joinsNext.add(key(previous));
      joinsPrevious.add(key(current));
    }
  }
  return { joinsPrevious, joinsNext };
}

/** Match the mobile grouping window while keeping each recorded sender's task identity. */
export function taskHistoryJoins(previous: PersonaChatReply, next: PersonaChatReply): boolean {
  if ((previous.kind ?? 'final_reply') !== (next.kind ?? 'final_reply')
    || previous.deliveryStatus === 'unconfirmed' || next.deliveryStatus === 'unconfirmed'
    || !previous.sessionId || !next.sessionId
    || !sameMessageGroupTime(Date.parse(previous.receivedAt) / 1000, Date.parse(next.receivedAt) / 1000)) return false;
  const previousSender = previous.sourceTaskKey || personaHistoryTaskKey(previous.sessionId, previous.sourceTaskOwner);
  const nextSender = next.sourceTaskKey || personaHistoryTaskKey(next.sessionId, next.sourceTaskOwner);
  return previousSender === nextSender;
}

const groupableDeliveryStatuses = new Set([undefined, 'sent', 'accepted', 'delivered', 'received', 'retained']);

export function endpointHistoryJoins(previous: MessageContextRecord, next: MessageContextRecord,
  senderIdentity: (message: MessageContextRecord) => string | undefined): boolean {
  if (previous.direction === 'system' || previous.direction !== next.direction
    || previous.adapter !== next.adapter || previous.adapter === 'system' || previous.adapter === 'heartbeat'
    || previous.conversationKey !== next.conversationKey || previous.gatewayId !== next.gatewayId
    || previous.instanceId !== next.instanceId || previous.sourceDeviceId !== next.sourceDeviceId
    || previous.target !== next.target || previous.status !== next.status || !groupableDeliveryStatuses.has(previous.status)
    || !sameMessageGroupTime(previous.time, next.time)) return false;

  const sender = senderIdentity(previous);
  return Boolean(sender && sender === senderIdentity(next));
}

export function taskHistoryCounterparty(record:PersonaChatReply,taskKey?:string):string {
  if(record.kind==='user_delivery')return record.sourceLabel||'用户';
  return taskHistoryOutgoing(record,taskKey)?record.targetSessionTitle||record.targetSessionId||'':record.sessionTitle||record.sessionId;
}

/** Optional date display never removes the conversation or changes its stored timestamp. */
export function endpointHistoryTime(seconds:number):string {
  const date=new Date(seconds*1000);
  return Number.isFinite(date.getTime())?date.toISOString():'';
}

/** Saved pages already follow physical write order; only live QQ uses protocol timestamps. */
export function historyPageForDisplay<T extends {time:number}>(page:readonly T[],_bubble:boolean,live:boolean):T[] {
  const entries=page.slice();
  return live ? entries.sort((a,b)=>a.time-b.time) : entries;
}

/** Keep the latest indexed task page authoritative, retaining already loaded older tasks. */
export function mergeHistoryTaskPage<T extends {key:string}>(current:readonly T[],page:readonly T[],append:boolean):T[] {
  if(append)return [...new Map([...current,...page].map(task=>[task.key,task])).values()];
  const keys=new Set(page.map(task=>task.key));
  return [...page,...current.filter(task=>!keys.has(task.key))];
}

/** Refresh a continuous saved window without replacing ledger order with wall-clock order. */
export function mergeSavedHistoryWindow<T>(current:T[],page:T[],atBottom:boolean,key:(row:T)=>string):{entries:T[];newerAvailable:boolean} {
  const known=new Set(current.map(key));
  if(current.length&&page.length&&!page.some(row=>known.has(key(row))))return {entries:current,newerAvailable:true};
  const pageKeys=new Set(page.map(key));
  const merged=[...current.filter(row=>!pageKeys.has(key(row))),...page];
  const entries=atBottom?merged.slice(-200):merged.slice(0,200);
  return {entries,newerAvailable:!atBottom&&(entries.length<merged.length||page.some(row=>!known.has(key(row))))};
}
