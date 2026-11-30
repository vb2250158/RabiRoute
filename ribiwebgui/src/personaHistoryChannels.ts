import type { ChatHistoryCategory, MessageHistoryChannelCatalog } from '@shared/personaHistoryChannels';
import type { MessageEndpointCatalogEntry } from './messageEndpoints/messageEndpointCatalog';

export const chatHistoryLabels = {
  agent: 'Agent 间投递',
  panel: '计划审批与反馈',
  replies: '任务回复',
  aiui: 'AIUI',
} satisfies Record<ChatHistoryCategory, string>;

export const deviceControlHistoryChannelId = 'device:control';
export type HistoryChannel = { id: string; label: string; icon?: string; emoji?: string; adapter?: string; category?:'agent'|'panel'|'replies'; agentSessions?: boolean };
export function historyChannels(catalog: MessageHistoryChannelCatalog, endpoints:readonly MessageEndpointCatalogEntry[]=[]): HistoryChannel[] {
  const channels:HistoryChannel[] = [
    {id:'chat:agent',label:chatHistoryLabels.agent,icon:'mdi-send-outline',category:'agent'},
    {id:'agent:sessions',label:'Agent 会话',icon:'mdi-forum-outline',agentSessions:true},
    {id:'chat:panel',label:chatHistoryLabels.panel,icon:'mdi-clipboard-check-outline',category:'panel'},
    {id:'chat:replies',label:chatHistoryLabels.replies,icon:'mdi-reply',category:'replies'},
    {id:'endpoint:system',label:'系统消息',icon:'mdi-cog-outline',adapter:'system'},
    {id:deviceControlHistoryChannelId,label:'设备操控',emoji:'🖥️'}
  ];
  for (const adapter of new Set(catalog.adapters)) {
    if (!adapter || adapter === 'disabled' || adapter === 'system') continue;
    const presentation=endpoints.find(endpoint=>endpoint.type===adapter);
    channels.push({ id:`endpoint:${adapter}`, adapter, label:presentation?.title??adapter,icon:presentation?.icon??'mdi-puzzle-outline' });
  }
  return channels;
}
