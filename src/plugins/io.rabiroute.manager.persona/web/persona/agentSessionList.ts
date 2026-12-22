import { historyTimeValue, type HistoryConversationItem } from '../../../../../ribiwebgui/src/historyConversationPresentation';

export function sortAgentSessions(rows: HistoryConversationItem[], pinned: ReadonlySet<string>) {
  const times = new Map(rows.map(item => [item.key, historyTimeValue(item.time)]));
  return rows.sort((a, b) =>
    Number(b.state === 'running') - Number(a.state === 'running')
    || Number(pinned.has(b.key)) - Number(pinned.has(a.key))
    || times.get(b.key)! - times.get(a.key)!);
}
