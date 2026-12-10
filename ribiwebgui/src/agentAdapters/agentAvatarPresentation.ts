import type { AgentAdapterCatalogMetadata } from '../pluginRenderers';
import type { PersonaChatReply, PersonaChatTaskOwner } from '@shared/personaChatHistory';
import { RABI_MESSAGE_UNKNOWN } from '@shared/rabiMessage';

const providerAliases:Readonly<Record<string,string>>={
  'codex-desktop':'codex', 'codexDesktop':'codex', 'codexApp':'codex',
  'copilot-cli':'copilotCli', 'grok-bot':'grokBot', 'device-agent':'deviceAgent'
};
type AvatarCatalogEntry=Pick<AgentAdapterCatalogMetadata,'title'|'icon'|'avatarUrl'>&{type:string};
/** Provider aliases are display-only; task ownership and delivery keys remain untouched. */
export function agentAvatarPresentation(provider:string|undefined,catalog:readonly AvatarCatalogEntry[]){
  const type=provider ? providerAliases[provider]??provider : undefined;
  const entry=type?catalog.find(row=>row.type===type):undefined;
  return {type,label:entry?.title??type??'',url:entry?.avatarUrl,icon:entry?.icon??'mdi-robot-outline'};
}
export function historyMessageAgentProvider(entry:PersonaChatReply):string|undefined {
  if(entry.kind==='user_delivery'||entry.kind==='aiui_user')return undefined;
  return historyTaskAgentProvider(entry.sourceTaskOwner,entry.sessionTitle);
}

export function historyTaskAgentProvider(owner:PersonaChatTaskOwner|undefined,title:string|undefined):string {
  // Legacy local tasks default to Codex. An explicitly unidentified source has no brand.
  return owner?.provider??(title===RABI_MESSAGE_UNKNOWN?'':'codex');
}
