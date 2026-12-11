import { AGENT_HOOK_DESTINATIONS, originalChatChannel } from '@shared/agentHookAutomation';
import type { ChatHistoryCategory, MessageHistoryChannelCatalog } from '@shared/personaHistoryChannels';
import type { MessageEndpointCatalogEntry } from './messageEndpoints/messageEndpointCatalog';
import type { MessageEndpointHistoryLayout } from './pluginRenderers';

export const chatHistoryLabels = {
  agent: 'Agent 间投递',
  panel: '计划审批与反馈',
  replies: '任务回复',
  aiui: 'AIUI',
} satisfies Record<ChatHistoryCategory, string>;

export const automationHistoryGroup = { id: 'group:automation', label: '自动化消息记录', icon: 'mdi-robot-outline' };
export type HistoryChannel = { id: string; label: string; icon: string; adapter?: string; category?:'agent'|'panel'|'replies'; automation?: true; historyLayout?: MessageEndpointHistoryLayout };
export function historyChannels(catalog: MessageHistoryChannelCatalog, endpoints:readonly MessageEndpointCatalogEntry[]=[]): HistoryChannel[] {
  const channels:HistoryChannel[] = [
    {id:'chat:agent',label:chatHistoryLabels.agent,icon:'mdi-send-outline',category:'agent'},
    {id:'chat:panel',label:chatHistoryLabels.panel,icon:'mdi-clipboard-check-outline',category:'panel'},
    {id:'endpoint:automation-message',label:'消息规则',icon:'mdi-message-cog-outline',adapter:'automation-message',automation:true},
    {id:'endpoint:heartbeat',label:'定时任务',icon:'mdi-calendar-clock',adapter:'heartbeat',automation:true},
    {id:'endpoint:automation-agent',label:'Agent 规则',icon:'mdi-robot-outline',adapter:'automation-agent',automation:true},
    {id:'chat:replies',label:chatHistoryLabels.replies,icon:'mdi-reply',category:'replies',automation:true},
    {id:'endpoint:system',label:'系统消息',icon:'mdi-cog-outline',adapter:'system'},
  ];
  const builtInAdapters = new Set(channels.map(channel => channel.adapter));
  for (const adapter of new Set(catalog.adapters)) {
    if (!adapter || adapter === 'disabled' || builtInAdapters.has(adapter)) continue;
    const presentation=endpoints.find(endpoint=>endpoint.type===adapter);
    const automation = AGENT_HOOK_DESTINATIONS.some(target => target.value !== originalChatChannel && target.value === adapter);
    channels.push({ ...(automation ? { automation: true as const } : {}), id:`endpoint:${adapter}`, adapter, label:presentation?.title??adapter,icon:presentation?.icon??'mdi-puzzle-outline' });
  }
  return channels;
}

export function messageServiceChannels(
  catalog: MessageHistoryChannelCatalog,
  endpoints: readonly MessageEndpointCatalogEntry[],
  includeLocalEndpoints: boolean
): HistoryChannel[] {
  const configured = new Set(catalog.adapters);
  const available = endpoints.filter(endpoint => includeLocalEndpoints || configured.has(endpoint.type));
  const registered = new Set(available.map(endpoint => endpoint.type));
  const channels: HistoryChannel[] = available.map(endpoint => ({
    id: `endpoint:${endpoint.type}`, adapter: endpoint.type, label: endpoint.title, icon: endpoint.icon,
    // Older NapCat packages predate the presentation field.
    historyLayout: endpoint.historyLayout ?? (endpoint.type === 'napcat' ? 'group-chat' : 'conversations')
  }));
  const internal = new Set(historyChannels({ adapters: [], chatCategories: [] }).map(channel => channel.adapter));
  for (const adapter of configured) {
    if (!adapter || adapter === 'disabled' || internal.has(adapter) || registered.has(adapter)) continue;
    channels.push({
      id: `endpoint:${adapter}`, adapter, label: adapter, icon: 'mdi-puzzle-outline',
      historyLayout: adapter === 'napcat' ? 'group-chat' : 'conversations'
    });
  }
  return channels;
}

export function historyChannelTabs(channels: HistoryChannel[], expanded: boolean) {
  if (expanded) return channels.filter(channel => channel.automation);
  const firstAutomationChannel = channels.find(channel => channel.automation);
  return channels.flatMap(channel => channel === firstAutomationChannel
    ? [automationHistoryGroup]
    : channel.automation ? [] : [channel]);
}
