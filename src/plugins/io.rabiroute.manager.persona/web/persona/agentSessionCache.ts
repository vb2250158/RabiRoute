import type { AgentNode, PersonaAgentTask, PersonaSessionAgent } from './agentSessionClient';
import { readPersistentPreview, writePersistentPreview } from '../../../../../ribiwebgui/src/readPreviewCache';

export type SessionSelection = { entry: string; taskId: string };
type SessionPage = { key: string; node: AgentNode; agent: PersonaSessionAgent; tasks: readonly PersonaAgentTask[];
  nextOffset: number | null; readAt: number };
export type AgentSessionOverview = { nodes: readonly AgentNode[]; pages: readonly SessionPage[]; selection?: SessionSelection };

const retentionMs = 2 * 60 * 60 * 1000;
const key = (source: string, role: string) => ['agent-session-overview', source, role];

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
  // Restoring the directory paints names and groups. Remote sessions are listed by their live owner.
  const nodes = overview.nodes.map(({ agents: _agents, detail: _detail, latencyMs: _latency, ...node }) => node);
  const pages = overview.pages.filter(page => page.node.kind === 'local' && page.tasks.length && page.readAt).map(page => {
    const { id, key, provider, label, nodeId, nodeName, nodeKind, binding } = page.agent;
    const tasks = page.tasks.map(({ id, title, cwd, updatedAt, archived, agentNickname, agentRole }) =>
      ({ id, title: title?.slice(0, 256), cwd, updatedAt, archived, agentNickname, agentRole }));
    return { key: page.key, node: nodes.find(node => node.id === page.node.id) ?? page.node,
      tasks, nextOffset: page.nextOffset, readAt: page.readAt, agent: { id, key, provider, label, nodeId, nodeName, nodeKind, binding, routes: [] } };
  });
  writePersistentPreview(key(source, role), { nodes, pages, selection: overview.selection });
}
