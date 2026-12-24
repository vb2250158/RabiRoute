import type { AgentNode, PersonaAgentTask, PersonaSessionAgent } from './agentSessionClient';
import { readPersistentPreview, writePersistentPreview } from '../../../../../ribiwebgui/src/readPreviewCache';
import { WEBGUI_TOKEN_SESSION_KEY } from '../../../../../ribiwebgui/src/webguiAccessToken';

export type SessionSelection = { entry: string; taskId: string };
type SessionPage = { key: string; sourceId?: string; node: AgentNode; agent: PersonaSessionAgent; tasks: readonly PersonaAgentTask[];
  nextOffset: number | null; readAt: number };
export type AgentSessionOverview = { nodes: readonly AgentNode[]; pages: readonly SessionPage[]; selection?: SessionSelection };

const retentionMs = 2 * 60 * 60 * 1000;
const key = (source: string, role: string) => ['agent-session-overview', source, role];
const selectionKey = (source: string, role: string) =>
  'rabiroute:agent-session-selection:v1:' + JSON.stringify([window.__RABI_MANAGER_API_BASE__ || '', source, role]);
const selectionStorage = () => window.sessionStorage.getItem(WEBGUI_TOKEN_SESSION_KEY) ? window.sessionStorage : window.localStorage;

// Only the display choice is shared across this origin. Never store messages or identities here.
export const sessionProgressKey = 'rabiroute:agent-session-progress:v2';

function hasLegacyProgress(storage: Storage, prefix: string) {
  for (let i = 0, size = storage.length; i < size; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix) && storage.getItem(key) === '1') return true;
  }
  return false;
}

export function readSessionProgress(): boolean {
  try {
    const saved = window.localStorage.getItem(sessionProgressKey);
    if (saved !== null) return saved === '1';
    // Migrate once. Older open pages still own their per-conversation keys.
    const prefix = 'rabiroute:agent-session-progress:v1:[' + JSON.stringify(window.__RABI_MANAGER_API_BASE__ || '') + ',';
    const enabled = hasLegacyProgress(window.localStorage, prefix) || hasLegacyProgress(window.sessionStorage, prefix);
    writeSessionProgress(enabled);
    return enabled;
  } catch { return false; }
}

export function writeSessionProgress(enabled: boolean): void {
  try { window.localStorage.setItem(sessionProgressKey, enabled ? '1' : '0'); }
  catch { /* The current page still keeps its choice in memory. */ }
}

// Retain only the owner and native thread identities, never titles or history.
const pinsKey = (source: string, role: string) =>
  'rabiroute:agent-session-pins:v1:' + JSON.stringify([window.__RABI_MANAGER_API_BASE__ || '', source, role]);

export function readAgentSessionPins(source: string, role: string): Set<string> {
  try {
    const rows: unknown = JSON.parse(selectionStorage().getItem(pinsKey(source, role)) ?? '[]');
    if (Array.isArray(rows)) return new Set(rows.filter((key): key is string => typeof key === 'string'));
  } catch { /* Storage is optional. */ }
  return new Set();
}

export function writeAgentSessionPins(source: string, role: string, pins: ReadonlySet<string>): void {
  try {
    if (pins.size) selectionStorage().setItem(pinsKey(source, role), JSON.stringify([...pins]));
    else selectionStorage().removeItem(pinsKey(source, role));
  } catch { /* Keep the live list usable with storage disabled. */ }
}

export function readAgentSessionSelection(source: string, role: string, previous?: SessionSelection): SessionSelection | undefined {
  try {
    const stored = selectionStorage().getItem(selectionKey(source, role));
    const selection = stored === null ? previous : JSON.parse(stored);
    return typeof selection?.entry === 'string' && selection.entry.indexOf('\u0000') > 0 &&
      typeof selection.taskId === 'string' && selection.taskId && !selection.taskId.includes('\u0000')
      ? { entry: selection.entry, taskId: selection.taskId } : undefined;
  } catch { return undefined; }
}

export function writeAgentSessionSelection(source: string, role: string, selection: SessionSelection | null): void {
  try { selectionStorage().setItem(selectionKey(source, role), JSON.stringify(selection)); }
  catch { /* A live selection still works if browser storage is unavailable. */ }
}

export function readAgentSessionOverview(source: string, role: string): AgentSessionOverview | undefined {
  const saved = readPersistentPreview<AgentSessionOverview>(key(source, role), retentionMs);
  if (!Array.isArray(saved?.nodes) || !Array.isArray(saved.pages)) return undefined;
  const now = Date.now();
  const pages = saved.pages.filter(page => page?.node?.kind === 'local' && typeof page.agent?.key === 'string' && Array.isArray(page.tasks) &&
    page.readAt <= now && now - page.readAt < retentionMs);
  return { ...saved, pages };
}

export function writeAgentSessionOverview(source: string, role: string, overview: AgentSessionOverview | undefined): void {
  if (!overview) return writePersistentPreview(key(source, role), undefined);
  // Restoring the directory paints names and groups. Remote sessions come from the authorized Manager snapshot.
  const nodes = overview.nodes.map(({ agents: _agents, detail: _detail, latencyMs: _latency, ...node }) => node);
  const pages = overview.pages.filter(page => page.node.kind === 'local' && page.tasks.length && page.readAt).map(page => {
    const { id, key, provider, label, nodeId, nodeName, nodeKind, binding } = page.agent;
    const tasks = page.tasks.slice(0, 30).map(({ id, title, cwd, updatedAt, archived, agentNickname, agentRole }) =>
      ({ id, title: title?.slice(0, 256), cwd, updatedAt, archived, agentNickname, agentRole }));
    return { key: page.key, sourceId: page.sourceId, node: nodes.find(node => node.id === page.node.id) ?? page.node,
      tasks, nextOffset: page.nextOffset, readAt: page.readAt, agent: { id, key, provider, label, nodeId, nodeName, nodeKind, binding, routes: [] } };
  });
  writePersistentPreview(key(source, role), { nodes, pages });
}
