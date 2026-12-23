import type { GatewayDefinition, PersonaAutomationRuleDefinition as Rule } from '../../../../ribiwebgui/src/types';

export type MailOwner = { routeId: string; account: string; roleId: string; primary: boolean };
export type MailRule = Rule & {
  trigger: Extract<Rule['trigger'], { type: 'message' }>;
  action: Exclude<Rule['action'], { type: 'run_workflow' }>;
};
export type MailDraft = {
  id?: string; name: string; enabled: boolean; regex: string;
  action: MailRule['action']['type']; scriptPath: string; template: string;
};
export type RuleList = {
  roleId: string; revision: string; rules: Rule[]; warnings?: { ruleId?: string }[];
};

// The host matches endpoint_message by gateway, not by adapter or mailbox.
export function mailOwner(routes: GatewayDefinition[], routeId: string, account: string): MailOwner | undefined {
  if (!routeId || !account.trim()) return;
  const matches = routes.filter(item => item.id === routeId);
  if (matches.length !== 1) return;
  const route = matches[0]!;
  const adapters = route.messageAdapters ?? [route.messageAdapterType];
  if (!route.messageServiceConnection || route.roleConnection || route.agentRoleDeviceId
    || adapters.length !== 1 || adapters[0] !== 'email'
    || !('emailUsername' in route) || route.emailUsername !== account) return;
  return {
    routeId, account, roleId: route.agentRoleId || '',
    primary: Boolean(route.enabled !== false && route.primaryAgentAdapter && route.primaryAgentTarget
      && !route.disabledAgentTargets?.includes(route.primaryAgentTarget))
  };
}

export function mailRules(list: RuleList, owner: MailOwner) {
  if (!owner.roleId || list.roleId !== owner.roleId || !list.revision || !Array.isArray(list.rules)) return;
  const ids = new Set<string>();
  const ambiguous = new Set<string>();
  for (const item of [...list.rules, ...(list.warnings ?? [])]) {
    const id = ('id' in item ? item.id : item.ruleId)?.trim();
    if (!id) continue;
    if (ids.has(id)) ambiguous.add(id);
    ids.add(id);
  }
  const rules = list.rules.filter((rule): rule is MailRule => {
    const trigger = rule.trigger;
    return Boolean(rule.id?.trim() && rule.id === rule.id.trim() && !ambiguous.has(rule.id)
      && rule.id !== '.' && rule.id !== '..'
      && rule.sourceRouteIds?.length === 1 && rule.sourceRouteIds[0] === owner.routeId
      && trigger?.type === 'message' && trigger.routeKinds?.length === 1 && trigger.routeKinds[0] === 'endpoint_message'
      && (!('endpointType' in trigger) || !trigger.endpointType || trigger.endpointType === 'email')
      && ['record_history', 'deliver_agent', 'run_script'].includes(rule.action?.type));
  });
  return { rules, revision: list.revision, partial: Boolean(list.warnings?.length || ambiguous.size) };
}

export function mailDraft(rule?: MailRule): MailDraft {
  return {
    id: rule?.id, name: rule?.name || '', enabled: rule?.enabled !== false, regex: rule?.trigger.regex || '',
    action: rule?.action.type || 'record_history',
    scriptPath: rule?.action.type === 'run_script' ? rule.action.scriptPath || '' : '',
    template: rule?.action.type === 'deliver_agent' ? rule.action.template || '' : ''
  };
}

export function mailDraftError(draft: MailDraft) {
  if (!draft.name.trim()) return '请填写规则名称。';
  try { new RegExp(draft.regex); } catch { return '请检查正则表达式。'; }
  if (draft.action === 'run_script') {
    const path = draft.scriptPath.trim().replaceAll('\\', '/');
    if (/^\/|^[a-z]:/i.test(path) || path.split('/').includes('..') || !/\.(py|cmd|bat)$/i.test(path)) {
      return '请填写角色 scripts 目录下的 .py、.cmd 或 .bat 文件相对路径。';
    }
  }
  return '';
}

// PATCH merges trigger and action. Omit the target for an existing Agent rule
// so an explicit session, bot or recipient is never replaced with the primary.
export function mailRuleFields(draft: MailDraft, owner: MailOwner, current?: MailRule) {
  if (draft.id !== current?.id || !owner.roleId || (draft.action === 'deliver_agent'
    && current?.action.type !== 'deliver_agent' && !owner.primary)) return;
  const action = draft.action === 'run_script' ? { type: draft.action, scriptPath: draft.scriptPath.trim() }
    : draft.action === 'deliver_agent' ? {
      type: draft.action, template: draft.template,
      ...(current?.action.type === 'deliver_agent' ? {} : { target: { kind: 'recipient', recipientId: 'primary' } })
    } : { type: draft.action };
  return {
    name: draft.name.trim(), enabled: draft.enabled, action,
    ...(current ? { trigger: { regex: draft.regex } } : {
      sourceRouteIds: [owner.routeId],
      trigger: { type: 'message', routeKinds: ['endpoint_message'], regex: draft.regex }
    })
  };
}
