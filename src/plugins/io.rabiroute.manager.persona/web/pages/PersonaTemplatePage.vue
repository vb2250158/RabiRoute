<script setup lang="ts">
import AutomationParameterHelp from "../components/AutomationParameterHelp.vue";
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { normalizeAllDaySettings, type AllDaySettings } from "@shared/allDayRecording";
import { normalizeDailyScheduleTimes } from "@shared/dailyScheduleTimes";
import type { CustomAutomationDeliveryTemplate } from "@shared/roleConfiguration";
import SpeechParameterSlider from "../../../../../ribiwebgui/src/components/SpeechParameterSlider.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";
import AutomationAgentTarget from "../components/AutomationAgentTarget.vue";
import AutomationWorkflowPicker from "../components/AutomationWorkflowPicker.vue";
import { hasWorkflowAutomationTarget } from "@shared/gatewayConfigModel";
import { applyAutomationPatch, newAutomationAction, newAutomationDraft } from "../persona/roleEditorActions";
import { DEFAULT_AUTOMATION_TEMPLATES, BLANK_AUTOMATION_TEMPLATE_ID, loadAutomationTemplates, loadAutomationTemplate, type AutomationTemplateChoice } from "../persona/automationTemplateClient";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { normalizeAgentDeliveryTarget } from "@shared/agentDeliveryTarget";
import AutomationEndpointNav from "../components/AutomationEndpointNav.vue";
import AutomationEndpointSettings from "../components/AutomationEndpointSettings.vue";
import { messageEndpointCatalog } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog";
import AutomationMessageFilters from "../components/AutomationMessageFilters.vue";
import AutomationRuleTest from "../components/AutomationRuleTest.vue";
import { personaMessagesLocation } from "../persona/personaMessageRoutes";
import { automationEndpoint, automationEndpoints, automationTriggerOptions } from "../persona/automationEndpoints";
import PersonaAgentHooks from "../components/PersonaAgentHooks.vue";
import QqAvatar from "../components/QqAvatar.vue";
import type { HistoryQqRoute } from "@shared/qqConversationHistory";
import { qqNavigationRead } from "../../../../../ribiwebgui/src/qqPreviewQueue";
import { automationQqDirectory, automationRuleConversation, automationPrivateContactChoices, automationQqContactChoices, type AutomationQqDirectory } from "../persona/automationRuleConversation";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import PersonaDesktopPetPanel from "../components/PersonaDesktopPetPanel.vue";
import RoleSkillBrowser from "../components/RoleSkillBrowser.vue";
import RoleShortcutBrowser from "../components/RoleShortcutBrowser.vue";
import PersonaCompanionActivity from "../components/PersonaCompanionActivity.vue";
import type { CompanionSession } from "@shared/companionActivity";
import PersonaLanguageStylePreview from "../components/PersonaLanguageStylePreview.vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { buildWebNavigation } from "../../../../../ribiwebgui/src/pluginNavigation";
import { createPersonaAvatarClient } from "../persona/personaAvatarClient";
import { providePersonaService } from "../persona/personaServiceClient";
import { createSpeechControlClient } from "../../../io.rabiroute.manager.speech/web/speech/speechControlClient";
import type { SpeechPersona } from "@shared/speechControlContract";
import { loadPersonaDocument } from "../persona/personaDocumentClient";
import { readRoleDevices, useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { MESSAGE_ENDPOINT_TYPES } from "@shared/messageEndpointTypes";
import { useRoute, useRouter } from "vue-router";
import { isWebPageRouteActive } from "../../../../../ribiwebgui/src/pluginPages";
import { roleKnowledgePath, roleMessageHistoryPath } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import RoleManagementActions from "../../../../../ribiwebgui/src/components/RoleManagementActions.vue";
import { useSpeechStore } from "../../../../../ribiwebgui/src/stores/speechStore";
import type { CodexHookSettings, NotificationRule, NotificationScheduleDefinition, PersonaAutomationRuleDefinition } from "../../../../../ribiwebgui/src/types";
import {
  DEFAULT_RECENT_MESSAGE_LIMIT,
  MAX_RECENT_MESSAGE_LIMIT,
  RECENT_MESSAGE_ENDPOINTS,
  normalizeRecentMessageLimit,
  normalizeSpeechTriggerKeywords,
  type RecentMessageEndpoint
} from "@shared/gatewayConfigModel";
import { PERSONA_AVATAR_ACCEPT } from "@shared/personaAvatarContract";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { personaPreviewBlocks } from "../persona/personaPreview";
import { createRoleSkillBrowser, type RoleSkillState } from "../../../../../ribiwebgui/src/roleSkillClient";
import { routesForPersona } from "../persona/personaMessageRoutes";
import { roleServicesChatPath } from "../../../../../ribiwebgui/src/roleServicesNavigation";
import { messageEndpointConnection } from "../../../io.rabiroute.manager.message-adapter-control/web/messageEndpointConnection";
import { routeScopedPersonaDocumentPath } from "../../../../../ribiwebgui/src/routeScopedNavigation";
import { openXiaomiHomeRecordings, xiaomiHomeSettingsClient, type XiaomiHomeResource } from "../../../../../ribiwebgui/src/xiaomiHomeSettingsClient";
import {
  adapterLabel,
  automationRulesForGateway,
  hasIncompleteDsBotTargetDraft,
  configNameFor,
  defaultHeartbeatSchedule,
  gatewayAdapterTypes,
  isNonMessageEndpoint,
  notificationRulesForGateway,
  routeKindDefinitionsForGateway,
  routeKindLabels,
  routeKindSummary,
  ruleHasGroupRoute,
  ruleTemplateSnippet,
  templateVars
} from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { personaReferenceIdentity } from "../persona/remotePersonaReference";

const store = useRoleStore();
const routeStore = useGatewayStore();
const router = useRouter();
const route = useRoute();
const personaService = providePersonaService(String(route.query.source || ""));
const personaAvatarClient = createPersonaAvatarClient(personaService.fetch);
const personaSpeech = createSpeechControlClient(personaService.fetch);
const remoteVoiceProfiles = ref<SpeechPersona[]>([]);
const petCompanionSession = ref<CompanionSession | null>(null);
const expressionTab = ref<"text" | "voice" | "companion">("text");
const automationPreview = ref<PersonaAutomationRuleDefinition | null>(null);
const automationTestOpen = ref(false);
const messageTemplateSettingsOpen = ref(false);
const defaultMessageTemplateDraft = ref("");
const dailyTimeDrafts = ref<Record<string, string[]>>({});
const automationEdit = ref<PersonaAutomationRuleDefinition | null>(null);
watch([() => store.selectedRoleId, () => store.sourceDeviceId], () => {
  automationDialog.value = false;
  messageTemplateSettingsOpen.value = false;
  dailyTimeDrafts.value = {};
}, { flush: "sync" });
const PersonaMessages = defineAsyncComponent(() => import("../components/PersonaMessages.vue"));
const speech = useSpeechStore();
const { isEnglish, locale, t } = useI18n();
// New overview copy stays local so this page needs no shared catalog edit; the DOM localizer leaves it as rendered.
const label = (zh: string, en: string, ja: string) => locale.value === "en" ? en : locale.value === "ja" ? ja : zh;
const ruleDialog = ref(false);
const automationDialog = ref(false);
const automationCreationDialog = ref(false);
const automationCreationEndpoint = ref("napcat");
const choosingCreationTemplate = ref(false);
const creationTemplateId = ref<string | null>(null);
const automationTemplates = ref<AutomationTemplateChoice[]>([...DEFAULT_AUTOMATION_TEMPLATES]);
const automationTemplateCursor = ref<string | null>(null);
const automationTemplateCatalogLoaded = ref(false);
const selectedAutomationTemplateId = ref("");
const automationTemplateLoading = ref(false);
const automationTemplateError = ref("");
const editingAutomationTemplateName = ref(false);
const automationTemplateName = ref("");
let automationTemplateRequest: AbortController | undefined;
onBeforeUnmount(() => automationTemplateRequest?.abort());
watch(automationCreationDialog, open => { if (!open) automationTemplateRequest?.abort(); }, { flush: "sync" });
watch(automationDialog, open => {
  if (open) return;
  automationTemplateRequest?.abort();
  const editing = activeAutomation.value;
  if (editing) delete dailyTimeDrafts.value[editing.id];
  automationPreview.value = null;
  automationEdit.value = null;
}, { flush: "sync" });
const automationWorkspaceTab = ref<"messages" | "hooks">("messages");
const templateVariablesDialog = ref(false);

function openMessageTemplateSettings(): void {
  defaultMessageTemplateDraft.value = store.draft?.defaultMessageDeliveryTemplate ?? "";
  messageTemplateSettingsOpen.value = true;
}

function confirmMessageTemplateSettings(): void {
  if (!store.ready || !store.draft) return;
  const template = defaultMessageTemplateDraft.value.trim();
  if (template !== (store.draft.defaultMessageDeliveryTemplate ?? "")) {
    store.draft.defaultMessageDeliveryTemplate = template;
  }
  messageTemplateSettingsOpen.value = false;
}

type PersonaPageTab = "profile" | "messages" | "expression" | "avatar" | "skills" | "shortcuts" | "automation";
const activePersonaPageTab = ref<PersonaPageTab>("profile");
function personaTabFromQuery(tab: unknown): PersonaPageTab | undefined {
  return tab === "messages" || tab === "automation" || tab === "skills" || tab === "shortcuts" ? tab : undefined;
}

watch(() => route.query.tab, tab => {
  if (tab === "all-day-recording" && typeof route.params.roleId === "string") {
    void router.replace({ path: roleMessageHistoryPath(route.params.roleId), query: { ...route.query } });
    return;
  }
  const linked = personaTabFromQuery(tab);
  if (linked) activePersonaPageTab.value = linked;
  else if (personaTabFromQuery(activePersonaPageTab.value)) activePersonaPageTab.value = "profile";
}, { immediate: true });
watch(activePersonaPageTab, tab => {
  const linked = personaTabFromQuery(tab);
  if (linked === personaTabFromQuery(route.query.tab)) return;
  const query = { ...route.query };
  if (linked) query.tab = linked;
  else delete query.tab;
  if (linked !== "automation") {
    delete query.endpoint;
    delete query.endpointSettings;
    delete query.hookAgent;
  }
  if (linked !== "messages" && linked !== "automation") delete query.route;
  void router.replace({ query });
});
const activeRuleIndex = ref(0);
const ruleMatchParamsOpen = ref(true);
const ruleRouteKindsOpen = ref(true);
const ruleSchedulesOpen = ref(true);
const ruleTemplateOpen = ref(true);
const voiceProfileRefreshing = ref(false);
const voiceProfileError = ref("");
const voiceProfileCopyResult = ref("");
const avatarInput = ref<HTMLInputElement | null>(null);
const avatarSaving = ref(false);
const avatarError = ref("");
const personaMarkdownContent = ref("");
const personaMarkdownLoading = ref(false);
const personaMarkdownLoadError = ref("");
let releaseSpeech: (() => void) | null = null;
let managerEvents: EventSource | null = null;
let managerEventsReady = false;
let personaMarkdownRequestVersion = 0;

const gateway = computed(() => store.sourceDeviceId === personaService.deviceId ? store.selectedGateway : null);
const automationTemplateOwner = computed(() => JSON.stringify([store.selectedRoleId, store.sourceDeviceId,
  gateway.value?.id || "", gateway.value ? personaReferenceIdentity(gateway.value) : ""]));
watch(automationTemplateOwner, () => {
  automationCreationDialog.value = false;
  automationDialog.value = false;
  automationTemplateCursor.value = null;
  automationTemplateCatalogLoaded.value = false;
  automationTemplates.value = [...DEFAULT_AUTOMATION_TEMPLATES];
}, { flush: "sync" });
const ownAutomationTemplates = computed(() => store.draft?.automationDeliveryTemplates ?? []);
const selectedCustomAutomationTemplate = computed(() => ownAutomationTemplates.value
  .find(item => `custom:${item.id}` === selectedAutomationTemplateId.value));
const automationTemplateChoices = computed(() => [
  ...automationTemplates.value.filter(item => item.id !== BLANK_AUTOMATION_TEMPLATE_ID)
    .map(item => ({ value: `catalog:${item.id}`, title: t(item.title), subtitle: t(item.description) })),
  ...ownAutomationTemplates.value.map(item => ({ value: `custom:${item.id}`, title: item.title, subtitle: t("自定义模板") }))
]);
const automationActionTypes = {
  deliver_agent: { title: "通知 Agent", icon: "mdi-bell-outline" },
  record_history: { title: "仅记录到角色记录", icon: "mdi-notebook-outline" },
  run_script: { title: "运行脚本", icon: "mdi-console" },
  run_workflow: { title: "运行工作流", icon: "mdi-sitemap-outline" }
} as const;
const automationActionChoices = computed(() => {
  const available = ["deliver_agent", "run_script",
    activeAutomation.value?.trigger.type === "message" ? "record_history" : "run_workflow"] as const;
  return available.map(value => ({ value, title: t(automationActionTypes[value].title), icon: automationActionTypes[value].icon }));
});
const isRemotePersona = computed(() => Boolean(gateway.value?.agentRoleDeviceId));
const personaSecondaryNavItems = computed(() => buildWebNavigation(
  pluginCatalogStore.contributions.value,
  gateway.value ? configNameFor(gateway.value) : ""
).personaSecondary.map(item => ({ ...item, title: t(item.title) })));
const runtime = computed(() => store.selectedRuntime);
const selectedRole = computed(() => {
  const roleId = gateway.value?.agentRoleId || "";
  return (runtime.value.roleInfo?.options || []).find(role => role.value === roleId);
});
const personaMarkdownSource = computed(() => personaMarkdownContent.value
  || selectedRole.value?.roleContent
  || runtime.value.roleInfo?.selectedRoleContent
  || "");
const personaMarkdownError = computed(() => personaMarkdownLoadError.value
  || selectedRole.value?.roleError
  || runtime.value.roleInfo?.selectedRoleError
  || "");
const personaFilePath = computed(() => selectedRole.value?.rolePath || runtime.value.roleInfo?.selectedRolePath || "");
const personaDocumentPath = computed(() => ({ path: `/roles/${encodeURIComponent(store.selectedRoleId)}/document`, query: store.sourceDeviceId ? { source: store.sourceDeviceId } : {} }));
const voiceProfile = computed(() => {
  const roleId = gateway.value?.agentRoleId || "";
  return (isRemotePersona.value ? remoteVoiceProfiles.value : speech.personas).find(persona => persona.id === roleId);
});
const voiceProfileState = computed<{ label: string; detail: string; color: "success" | "secondary" | undefined }>(() => {
  const profile = voiceProfile.value;
  if (!profile) return { label: "未读取", detail: "尚未读取", color: undefined };
  if (profile.voiceReady) return { label: "已配置", detail: "已配置角色声线", color: "success" };
  return { label: "默认声线", detail: "使用模型默认声线", color: "secondary" };
});
const voiceLanguageLabel = computed(() => {
  const language = voiceProfile.value?.language?.trim();
  if (!language) return "未配置";
  const labels: Record<string, string> = { zh: "中文", "zh-CN": "中文", "zh-TW": "繁体中文", en: "英语", ja: "日语" };
  return labels[language] || language;
});
const roleDeviceLabel = computed(() => {
  const source = store.sourceDeviceId;
  if (!source) return routeStore.meta.rabiName?.trim() || routeStore.meta.computerName?.trim() || t("本机");
  return readRoleDevices().find(device => device.deviceId === source)?.name
    || label("远程电脑", "Remote computer", "リモート PC");
});
const selectedRoleTitle = computed(() => store.catalog.find(role => role.roleId === store.selectedRoleId)?.title || store.selectedRoleId);
const personaMarkdownSummary = computed(() => personaPreviewBlocks(personaMarkdownSource.value, selectedRoleTitle.value));
const hasPersona = computed(() => Boolean(gateway.value?.agentRoleId));
const rules = computed(() => gateway.value ? notificationRulesForGateway(gateway.value) : []);
const automations = computed(() => gateway.value ? automationRulesForGateway(gateway.value) : []);
const connectorTypes = new Set(["napcat", "qqbot", "weixin", "wecom", "feishu"]);
const connectorStateReady = ref(false);
const personaRoutes = computed(() => routesForPersona(routeStore.gateways, store.selectedRoleId, store.sourceDeviceId));
const connectorSummary = computed(() => {
  let total = 0;
  let connected = 0;
  for (const route of personaRoutes.value) {
    const runtime = routeStore.runtimeFor(route.id);
    for (const type of gatewayAdapterTypes(route)) {
      if (!connectorTypes.has(type)) continue;
      const state = messageEndpointConnection(route, runtime, type);
      if (state === "setup") continue;
      total += 1;
      if (state === "connected") connected += 1;
    }
  }
  return { total, connected, attention: total - connected };
});
const overviewSkills = reactive<RoleSkillState>({ roleId: "", items: [], detail: null, loading: false, detailLoading: false, error: false, detailError: false });
const overviewSkillBrowser = createRoleSkillBrowser(overviewSkills, personaService.fetch);
const overviewShortcuts = ref({ loading: false, error: false, total: 0 });
let overviewShortcutRequest: AbortController | undefined;

async function loadOverviewShortcuts(roleId: string): Promise<void> {
  overviewShortcutRequest?.abort();
  overviewShortcutRequest = undefined;
  overviewShortcuts.value = { loading: false, error: false, total: 0 };
  if (!roleId) return;
  const controller = new AbortController();
  overviewShortcutRequest = controller;
  overviewShortcuts.value = { loading: true, error: false, total: 0 };
  try {
    const response = await personaService.fetch(`/api/roles/${encodeURIComponent(roleId)}/shortcuts`, { signal: controller.signal });
    const result = await response.json();
    if (!response.ok || result.code !== 0 || !Array.isArray(result.data?.items)) throw new Error("Shortcut catalog unavailable");
    if (!controller.signal.aborted) overviewShortcuts.value = { loading: false, error: false, total: result.data.items.length };
  } catch {
    if (!controller.signal.aborted) overviewShortcuts.value = { loading: false, error: true, total: 0 };
  }
}

type RoleChatPreviewRow = { id: string; time: number; mine: boolean; name: string; text: string };
type RoleChatLedgerMessage = { id?: unknown; time?: unknown; direction?: unknown; text?: unknown; attachments?: { name?: unknown }[] };
type RoleChatHistoryEntry = { id?: unknown; receivedAt?: unknown; kind?: unknown; text?: unknown; sourceLabel?: unknown; sessionTitle?: unknown };
const roleChatPreview = ref<{ loading: boolean; error: boolean; source: "ledger" | "archive"; rows: RoleChatPreviewRow[] }>({ loading: false, error: false, source: "ledger", rows: [] });
let roleChatRequest: AbortController | undefined;
const roleKnowledgeLocation = computed(() => store.selectedRoleId && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.knowledge") ? {
  path: roleKnowledgePath(store.selectedRoleId),
  query: store.sourceDeviceId ? { source: store.sourceDeviceId } : {}
} : undefined);
const liveRoleChatLocation = computed(() => ({
  path: roleServicesChatPath("/overview"),
  query: { role: store.selectedRoleId, device: store.sourceDeviceId || undefined }
}));
const roleChatLocation = computed(() => ({
  path: liveRoleChatLocation.value.path,
  query: {
    ...liveRoleChatLocation.value.query,
    tab: roleChatPreview.value.source === "archive" ? "archive" : undefined
  }
}));

function chatExcerpt(value: unknown): string {
  return String(value || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*#`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function loadRoleChatPreview(roleId: string): Promise<void> {
  roleChatRequest?.abort();
  roleChatRequest = undefined;
  roleChatPreview.value = { loading: false, error: false, source: "ledger", rows: [] };
  if (!roleId) return;
  const controller = new AbortController();
  roleChatRequest = controller;
  roleChatPreview.value = { loading: true, error: false, source: "ledger", rows: [] };
  const base = `/api/roles/${encodeURIComponent(roleId)}`;
  const read = async (url: string): Promise<Record<string, unknown>> => {
    const response = await personaService.fetch(url, { signal: controller.signal });
    const result = await response.json();
    if (!response.ok || result.code !== 0) throw new Error("Role chat unavailable");
    return result.data ?? {};
  };
  try {
    let source: "ledger" | "archive" = "ledger";
    let rows: RoleChatPreviewRow[] = [];
    try {
      const ledger = await read(`${base}/role-chat?limit=3`);
      const messages = Array.isArray(ledger.messages) ? ledger.messages as RoleChatLedgerMessage[] : [];
      rows = messages.slice(-3).reverse().map(row => ({
        id: String(row.id),
        time: Number(row.time),
        mine: row.direction === "user",
        name: "",
        text: chatExcerpt(row.text) || (row.attachments ?? []).map(attachment => String(attachment.name)).join(" · ")
      }));
    } catch {
      // An older Manager has no role-chat ledger; the recorded history below still applies.
    }
    if (controller.signal.aborted) return;
    if (!rows.length) {
      const history = await read(`${base}/chat-history?limit=3&summary=true&metadata=recorded`);
      const entries = Array.isArray(history.entries) ? history.entries as RoleChatHistoryEntry[] : [];
      source = "archive";
      rows = entries.slice(0, 3).map(entry => ({
        id: String(entry.id),
        time: Date.parse(String(entry.receivedAt)),
        mine: entry.kind === "user_delivery" || entry.kind === "aiui_user",
        name: String(entry.sourceLabel || entry.sessionTitle || ""),
        text: chatExcerpt(entry.text)
      }));
    }
    if (!controller.signal.aborted) roleChatPreview.value = { loading: false, error: false, source, rows };
  } catch {
    if (!controller.signal.aborted) roleChatPreview.value = { loading: false, error: true, source: "ledger", rows: [] };
  }
}

function chatTimeLabel(time: number): string {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return clock;
  if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) {
    return `${label("昨天", "Yesterday", "昨日")} ${clock}`;
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${clock}`;
}

const personaOverviewStats = computed(() => {
  const connectors = connectorSummary.value;
  const connectorsReady = connectorStateReady.value;
  const voice = voiceProfile.value;
  const styleReady = Boolean(gateway.value?.languageStyle?.styleSkillUrl);
  const avatarReady = Boolean(selectedRole.value?.avatarConfigured);
  const shortcuts = overviewShortcuts.value;
  const reading = label("读取中…", "Loading…", "読み込み中…");
  const failed = label("读取失败", "Read failed", "取得失敗");
  const counted = (value: number, zh: string, en: string, ja: string) => label(`${value} ${zh}`, `${value} ${en}`, `${value} ${ja}`);
  return [
    {
      tab: "messages" as const,
      icon: "mdi-message-outline",
      label: t("消息连接器"),
      value: !connectorsReady ? reading
        : connectors.total === 0 ? label("未添加", "None added", "未追加")
        : connectors.attention === 0 ? counted(connectors.total, "个已连接", "connected", "件接続済み")
        : connectors.connected === 0 ? counted(connectors.total, "个未连接", "not connected", "件未接続")
        : `${connectors.connected} / ${connectors.total} ${label("已连接", "connected", "接続済み")}`,
      note: connectorsReady && connectors.attention ? counted(connectors.attention, "个需要处理", "need attention", "件要対応") : "",
      tone: !connectorsReady || connectors.total === 0 ? "muted" : connectors.attention ? "warn" : "ok"
    },
    {
      tab: "expression" as const,
      icon: "mdi-account-voice",
      label: t("表达与语音"),
      value: !voice ? label("声线未读取", "Voice not read", "声線未取得")
        : voice.voiceReady ? label("声线已配置", "Voice configured", "声線設定済み")
        : label("默认声线", "Default voice", "既定の声"),
      note: styleReady ? label("语言风格已配置", "Language style set", "言語スタイル設定済み") : label("语言风格未配置", "No language style", "言語スタイル未設定"),
      tone: voice?.voiceReady ? "ok" : "muted"
    },
    {
      tab: "avatar" as const,
      icon: "mdi-account-box-outline",
      label: t("虚拟形象"),
      value: avatarReady ? label("头像已设置", "Avatar set", "アバター設定済み") : label("未设置头像", "No avatar", "アバター未設定"),
      note: "",
      tone: avatarReady ? "ok" : "muted"
    },
    {
      tab: "skills" as const,
      icon: "mdi-book-open-page-variant-outline",
      label: label("技能", "Skills", "スキル"),
      value: overviewSkills.loading ? reading : overviewSkills.error ? failed : counted(overviewSkills.items.length, "个技能", "skills", "件のスキル"),
      note: "",
      tone: overviewSkills.loading || overviewSkills.error || !overviewSkills.items.length ? "muted" : "ok"
    },
    {
      tab: "shortcuts" as const,
      icon: "mdi-lightning-bolt-outline",
      label: label("快捷操作", "Shortcuts", "ショートカット"),
      value: shortcuts.loading ? reading : shortcuts.error ? failed : counted(shortcuts.total, "个快捷操作", "shortcuts", "件のショートカット"),
      note: "",
      tone: shortcuts.loading || shortcuts.error || !shortcuts.total ? "muted" : "ok"
    },
    {
      tab: "automation" as const,
      icon: "mdi-robot-outline",
      label: t("自动化"),
      value: counted(automations.value.length, "条规则", "rules", "件のルール"),
      note: "",
      tone: automations.value.length ? "ok" : "muted"
    }
  ];
});
const activeAutomation = computed(() => automationPreview.value ?? automationEdit.value);
const automationPrimaryRoutes = computed(() => {
  const sourceIds = activeAutomation.value?.sourceRouteIds;
  const routes = store.detail?.routes ?? [];
  return sourceIds?.length ? routes.filter(route => sourceIds.includes(route.id)) : routes;
});
const automationQqRoutes = ref<HistoryQqRoute[]>([]);
const automationQqDirectories = ref<AutomationQqDirectory[]>([]);
const automationQqLoading = ref(false);
let automationQqRequest: AbortController | undefined;
let automationQqRoleId: string | undefined;
const automationConversations = computed(() => new Map(automations.value.map(rule =>
  [rule.id, automationRuleConversation(rule, automationQqRoutes.value, automationQqDirectories.value)])));
const automationPrivateChoices = computed(() => {
  const choices = automationPrivateContactChoices(activeAutomation.value, automationQqRoutes.value, automationQqDirectories.value);
  const selected = activeAutomation.value?.trigger.type === "message" ? activeAutomation.value.trigger.targetUserId : undefined;
  return selected && !choices.some(choice => choice.value === selected) ? [{ title: selected, value: selected }, ...choices] : choices;
});

const automationGroupChoices = computed(() => {
  const choices = automationQqContactChoices("group", activeAutomation.value, automationQqRoutes.value, automationQqDirectories.value);
  const selected = activeAutomation.value?.trigger.type === "message" ? activeAutomation.value.trigger.targetGroupId : undefined;
  return selected && !choices.some(choice => choice.value === selected) ? [{ title: selected, value: selected }, ...choices] : choices;
});

async function refreshAutomationQqDirectories(): Promise<void> {
  automationQqRequest?.abort();
  automationQqRequest = undefined;
  const roleId = store.sourceDeviceId === personaService.deviceId && store.detail
    ? store.selectedRoleId
    : undefined;
  if (roleId !== automationQqRoleId) {
    automationQqRoleId = roleId;
    automationQqRoutes.value = [];
    automationQqDirectories.value = [];
  }
  automationQqLoading.value = false;
  if (activePersonaPageTab.value !== "automation" || !roleId) return;
  const roleRoutes = new Set(store.detail?.routes.map(route => route.id));
  if (automationQqRoutes.value.some(route => !roleRoutes.has(route.routeId))) {
    automationQqRoutes.value = automationQqRoutes.value.filter(route => roleRoutes.has(route.routeId));
    automationQqDirectories.value = automationQqDirectories.value.filter(directory => roleRoutes.has(directory.routeId));
  }
  const controller = new AbortController();
  automationQqRequest = controller;
  automationQqLoading.value = true;
  async function read(url: string): Promise<unknown> {
    const response = await (url.startsWith("/api/agent/qq/")
      ? qqNavigationRead(controller.signal, () => personaService.fetch(url, { signal: controller.signal }))
      : personaService.fetch(url, { signal: controller.signal }));
    const result = await response.json();
    if (!response.ok || result.code !== 0) throw new Error("QQ directory unavailable");
    return result.data;
  }
  try {
    const catalog = await read(`/api/roles/${encodeURIComponent(roleId)}/message-history-channels`) as { qqRoutes?: HistoryQqRoute[] };
    if (controller.signal.aborted) return;
    const routes = (catalog.qqRoutes ?? []).filter(route => typeof route.routeId === "string" && roleRoutes.has(route.routeId));
    const directories: AutomationQqDirectory[] = [];
    for (let start = 0; start < routes.length; start += 2) {
      const batch = routes.slice(start, start + 2);
      const results = await Promise.allSettled(batch.map(route => read(`/api/agent/qq/contacts?${new URLSearchParams({ routeId: route.routeId })}`)));
      if (controller.signal.aborted) return;
      for (const [index, result] of results.entries()) {
        if (result.status !== "fulfilled") continue;
        const directory = automationQqDirectory(batch[index]!, result.value);
        if (directory) directories.push(directory);
      }
    }
    // Keep the visible directory intact until all route reads have settled.
    automationQqRoutes.value = routes;
    automationQqDirectories.value = directories;
  } catch {
    // Keep the previous directory on a catalog read failure.
  } finally {
    if (automationQqRequest === controller) automationQqLoading.value = false;
  }
}
watch([activePersonaPageTab, () => store.selectedRoleId, () => store.sourceDeviceId, () => store.detail?.revision,
  () => store.detail?.routes, () => routeStore.routeCatalogRevisionHash],
  () => { void refreshAutomationQqDirectories(); }, { immediate: true });

const automationDeliveryIncomplete = computed(() => {
  const action = activeAutomation.value?.action;
  if (action?.type !== "deliver_agent") return false;
  if (action.target?.kind === "session") return !action.target.agentTargetId || !action.target.sessionId;
  if (!automationPreview.value || action.target?.kind === "ds_bot") return false;
  return !automationPrimaryRoutes.value.some(item => item.primaryAgent
    && linkedAutomationRoutes.value.some(route => route.id === item.id && route.enabled !== false));
});
const automationDsBotIncomplete = computed(() => Boolean(activeAutomation.value
  && hasIncompleteDsBotTargetDraft({ automationRules: [activeAutomation.value] })));
const automationDailyTimeIncomplete = computed(() => {
  const preview = activeAutomation.value;
  return preview?.trigger.type === "schedule" && preview.trigger.schedule.type === "daily_time"
    && normalizeDailyScheduleTimes({ timeOfDays: dailyAutomationTimes() }) === null;
});
const automationDraftIncomplete = computed(() =>
  automationDeliveryIncomplete.value || automationDsBotIncomplete.value || automationDailyTimeIncomplete.value
  || (activeAutomation.value?.action.type === "run_workflow" && !hasWorkflowAutomationTarget(activeAutomation.value.action)));
const activeRule = computed(() => rules.value[activeRuleIndex.value] || null);
const roleDirLabel = computed(() => runtime.value.roleInfo?.rolesDir || "./data/roles");
const voiceProfilePath = computed(() => {
  const roleId = gateway.value?.agentRoleId || "";
  const personaPath = selectedRole.value?.rolePath || runtime.value.roleInfo?.selectedRolePath || "";
  if (!personaPath) return `${roleDirLabel.value}/${roleId}/voice/voice-profile.json`;
  const separator = personaPath.includes("\\") ? "\\" : "/";
  const lastSeparator = Math.max(personaPath.lastIndexOf("/"), personaPath.lastIndexOf("\\"));
  const roleDir = lastSeparator >= 0 ? personaPath.slice(0, lastSeparator) : personaPath;
  return `${roleDir}${separator}voice${separator}voice-profile.json`;
});
const routeKindQuery = ref("");
const routeKindDefinitions = computed(() => routeKindDefinitionsForGateway(gateway.value ? { ...gateway.value, messageAdapters: [...MESSAGE_ENDPOINT_TYPES] } : undefined));
const selectedRouteKindCount = computed(() => activeRule.value?.routeKinds?.length || 0);
const activeRuleDiagnostics = computed(() => activeRule.value ? ruleDiagnostics(activeRule.value) : []);
const activeRuleNotes = computed(() => activeRule.value ? ruleNotes(activeRule.value) : []);
const ruleDiagnosticsCount = computed(() => rules.value.reduce((count, rule) => count + ruleDiagnostics(rule).length, 0));
const scheduleTypeOptions = [
  { title: "每隔一段时间", value: "interval" },
  { title: "每天指定时间", value: "daily_time" },
  { title: "某一天指定时间", value: "once_at" }
];
const selectedAutomationEndpoint = ref("napcat");
const automationRouteId = ref("");
const linkedAutomationRoutes = computed(() => routeStore.gateways.filter(item =>
  item.agentRoleId === store.selectedRoleId && (item.agentRoleDeviceId || "") === store.sourceDeviceId
));
const automationRoute = computed(() => {
  const routes = linkedAutomationRoutes.value;
  const requested = automationRouteId.value || (typeof route.query.route === "string" ? route.query.route : "");
  if (requested) return routes.find(item => item.id === requested || configNameFor(item) === requested);
  return routes.find(item => item.id === routeStore.selectedGateway?.id) ?? routes[0];
});
watch(() => [route.params.roleId, route.query.route], () => { automationRouteId.value = ""; });

const configurableAutomationEndpoints = computed(() => {
  const target = automationRoute.value;
  if (!target) return [];
  const catalog = messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value);
  const requested = route.query.endpoint;
  const endpoints = new Set(target.messageAdapters ?? [target.messageAdapterType ?? "napcat"]);
  const platformSettings = typeof requested === "string" && catalog.some(item => item.type === requested);
  if (platformSettings) endpoints.add(requested);
  return [...endpoints]
    .filter(type => type !== "disabled" && !isNonMessageEndpoint(type))
    .map(type => {
      const entry = catalog.find(item => item.type === type);
      const category = automationEndpoints.find(item => item.value === type);
      return { value: type, title: entry?.title ?? category?.title ?? adapterLabel(type),
        icon: entry?.icon ?? category?.icon ?? "mdi-connection" };
    });
});
const automationRecordingSettings = ref<AllDaySettings>();
const automationRecordingError = ref(false);
watch([activePersonaPageTab, () => store.selectedRoleId], ([tab, roleId], previous, onCleanup) => {
  if (roleId !== previous?.[1]) automationRecordingSettings.value = undefined;
  automationRecordingError.value = false;
  if (tab !== "automation" || !roleId) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  void personaService.fetch(`/api/roles/${encodeURIComponent(roleId)}/all-day-recording`, { signal: controller.signal })
    .then(async response => {
      const body = await response.json();
      if (!response.ok || body.code !== 0) throw new Error("Recording settings unavailable");
      if (!controller.signal.aborted) automationRecordingSettings.value = normalizeAllDaySettings(body.data?.settings);
    })
    .catch(() => { if (!controller.signal.aborted) automationRecordingError.value = true; });
}, { immediate: true });
const automationTriggerChoices = computed(() => automationTriggerOptions(new Set(linkedAutomationRoutes.value
  .filter(route => route.enabled !== false)
  .flatMap(route => (route.messageAdapters ?? [route.messageAdapterType ?? "napcat"])
    .filter(type => !route.messageAdaptersDisabled?.includes(type)))), automationRecordingSettings.value));
const automationTriggerKeys = computed(() => automationTriggerChoices.value.map(option => option.value));
const automationConnectionsLocation = computed(() => gateway.value ? personaMessagesLocation(automationRoute.value ?? gateway.value, Boolean(automationRoute.value)) : undefined);
const extraAutomationEndpoints = computed(() => configurableAutomationEndpoints.value
  .filter(entry => !automationEndpoints.some(option => option.value === entry.value)));
const configurableAutomationEndpoint = computed(() => configurableAutomationEndpoints.value
  .find(entry => entry.value === selectedAutomationEndpoint.value));
const automationSettingsExpanded = computed(() => route.query.endpointSettings === "1"
  && route.query.endpoint === selectedAutomationEndpoint.value);
function dismissHookLink() {
  const query = { ...route.query };
  delete query.hookAgent;
  void router.replace({ query });
}
const linkedHookAgent = computed(() => typeof route.query.hookAgent === "string" ? route.query.hookAgent : "");
watch([() => route.query.tab, () => route.query.endpoint, linkedHookAgent], ([tab, endpoint, agent]) => {
  if (tab !== "automation") return;
  automationWorkspaceTab.value = agent && !endpoint ? "hooks" : "messages";
  if (typeof endpoint === "string" && endpoint) selectedAutomationEndpoint.value = endpoint;
}, { immediate: true });
const automationEndpointGroups = computed(() => {
  const groups = new Map(automationEndpoints.map(option => [option.value, [] as PersonaAutomationRuleDefinition[]]));
  for (const rule of automations.value) groups.get(automationEndpoint(rule))!.push(rule);
  return groups;
});
const automationEndpointCounts = computed(() => Object.fromEntries(
  [...automationEndpointGroups.value].map(([endpoint, items]) => [endpoint, items.length])
));
const visibleAutomations = computed(() => automationEndpointGroups.value.get(selectedAutomationEndpoint.value) ?? []);
const visibleRuleWarnings = computed(() => new Map(visibleAutomations.value.map(rule => [rule.id, automationDiagnostics(rule)[0]])));
const selectedAutomationEndpointTitle = computed(() => configurableAutomationEndpoint.value?.title
  ?? automationEndpoints.find(option => option.value === selectedAutomationEndpoint.value)?.title ?? "消息规则");
const canCreateAutomationForEndpoint = computed(() => automationTriggerKeys.value.includes(selectedAutomationEndpoint.value));
const activeRuleHasHeartbeat = computed(() => activeRule.value?.routeKinds?.includes("heartbeat") === true);
const visibleRouteKindDefinitions = computed(() => {
  const query = routeKindQuery.value.trim().toLowerCase();
  if (!query) return routeKindDefinitions.value;
  return routeKindDefinitions.value
    .map(definition => ({
      ...definition,
      groups: definition.groups
        .map(group => ({
          ...group,
          routeKinds: group.routeKinds.filter(kind => {
            return [
              definition.title,
              definition.note,
              group.title,
              kind,
              routeKindLabels[kind] || ""
            ].join(" ").toLowerCase().includes(query);
          })
        }))
        .filter(group => group.routeKinds.length > 0)
    }))
    .filter(definition => definition.groups.length > 0);
});

function openRule(index: number): void {
  activeRuleIndex.value = index;
  ruleMatchParamsOpen.value = true;
  ruleRouteKindsOpen.value = true;
  ruleSchedulesOpen.value = true;
  ruleTemplateOpen.value = true;
  ruleDialog.value = true;
}

function patchRule(patch: Partial<NotificationRule>): void {
  store.updateRule(activeRuleIndex.value, patch);
}

function ruleDiagnostics(rule: NotificationRule): string[] {
  const issues: string[] = [];
  if (!Array.isArray(rule.routeKinds) || rule.routeKinds.length === 0) {
    issues.push("未选择触发场景时匹配常规消息。截图等采集事件需选择对应场景。");
  }
  if (rule.regex && !/\{[a-zA-Z0-9_]+\}/.test(rule.regex)) {
    try {
      new RegExp(rule.regex);
    } catch {
      issues.push("消息匹配正则无法解析，保存后可能导致匹配失败。");
    }
  }
  if (rule.routeKinds?.includes("heartbeat") && (!Array.isArray(rule.schedules) || rule.schedules.length === 0)) {
    issues.push("包含 heartbeat 但没有定时计划，只能通过手动触发验证。");
  }
  return issues;
}

function ruleNotes(rule: NotificationRule): string[] {
  const notes: string[] = [];
  if (!String(rule.template || "").trim()) {
    notes.push("模板为空时仍会发送基础 AgentPacket，只是不追加自定义模板正文。");
  }
  if (rule.regex && /\{[a-zA-Z0-9_]+\}/.test(rule.regex)) {
    notes.push("正则包含路由变量，保存后会按运行时变量展开再匹配。");
  }
  return notes;
}

function toggleRouteKind(kind: string, checked: boolean): void {
  if (!activeRule.value) return;
  const next = new Set(activeRule.value.routeKinds || []);
  if (checked) next.add(kind);
  else next.delete(kind);
  patchRule({ routeKinds: [...next] });
}

function setRouteKinds(kinds: string[], checked: boolean): void {
  if (!activeRule.value) return;
  const next = new Set(activeRule.value.routeKinds || []);
  kinds.forEach(kind => {
    if (checked) next.add(kind);
    else next.delete(kind);
  });
  patchRule({ routeKinds: [...next] });
}

function addSchedule(): void {
  if (!activeRule.value || !gateway.value) return;
  const schedules = Array.isArray(activeRule.value.schedules) ? [...activeRule.value.schedules] : [];
  const schedule = defaultHeartbeatSchedule(gateway.value, `计划 ${schedules.length + 1}`);
  patchRule({ schedules: [...schedules, schedule] });
}

function updateSchedule(index: number, patch: Partial<NotificationScheduleDefinition>): void {
  if (!activeRule.value) return;
  const schedules = Array.isArray(activeRule.value.schedules) ? [...activeRule.value.schedules] : [];
  const current = schedules[index];
  if (!current) return;
  schedules[index] = { ...current, ...patch };
  patchRule({ schedules });
}

function setScheduleType(index: number, type: string): void {
  if (type !== "interval" && type !== "daily_time" && type !== "once_at") return;
  updateSchedule(index, { type });
}

function removeSchedule(index: number): void {
  if (!activeRule.value) return;
  const schedules = Array.isArray(activeRule.value.schedules) ? [...activeRule.value.schedules] : [];
  schedules.splice(index, 1);
  patchRule({ schedules });
}

const xiaomiResources = ref<readonly XiaomiHomeResource[]>([]);
const loadingXiaomiResources = ref(false);

async function loadXiaomiResources(): Promise<void> {
  if (loadingXiaomiResources.value) return;
  loadingXiaomiResources.value = true;
  try {
    xiaomiResources.value = await xiaomiHomeSettingsClient.listResources(personaService.fetch);
  } catch {
    // Graceful fallback if HA not yet connected
  } finally {
    loadingXiaomiResources.value = false;
  }
}

interface XiaomiDeviceEntity {
  entityId: string;
  cleanName: string;
  rawName: string;
  kind: string;
  icon: string;
  available: boolean;
  state: string;
}

interface XiaomiDeviceGroup {
  key: string;
  name: string;
  icon: string;
  entities: XiaomiDeviceEntity[];
}

function resolveDeviceIcon(deviceName: string, deviceKey: string): string {
  const text = (deviceName + " " + deviceKey).toLowerCase();
  if (text.includes("摄像") || text.includes("camera") || text.includes("chuangmi")) return "mdi-cctv";
  if (text.includes("电视") || text.includes("tv") || text.includes("television")) return "mdi-television";
  if (text.includes("水壶") || text.includes("kettle") || text.includes("yunmi")) return "mdi-kettle-outline";
  if (text.includes("风扇") || text.includes("fan") || text.includes("dmaker")) return "mdi-fan";
  if (text.includes("净化器") || text.includes("purifier") || text.includes("zhimi")) return "mdi-air-purifier";
  if (text.includes("屏幕") || text.includes("插座") || text.includes("开关") || text.includes("cuco") || text.includes("zimi") || text.includes("switch")) return "mdi-power-socket-cn";
  if (text.includes("灯") || text.includes("light") || text.includes("yeelink")) return "mdi-lightbulb-outline";
  if (text.includes("门锁") || text.includes("门铃") || text.includes("lock") || text.includes("door")) return "mdi-door-closed";
  if (text.includes("database") || text.includes("数据库") || text.includes("虚拟")) return "mdi-database-outline";
  return "mdi-devices";
}

function resolveEntityIcon(entity: XiaomiHomeResource, cleanName: string): string {
  const attrIcon = String(entity.attributes?.icon || "").trim();
  if (attrIcon.startsWith("mdi:")) {
    return `mdi-${attrIcon.slice(4)}`;
  }
  const text = (cleanName + " " + entity.entityId + " " + entity.kind).toLowerCase();
  if (text.includes("motion") || text.includes("移动") || text.includes("有人") || text.includes("人体")) return "mdi-motion-sensor";
  if (text.includes("camera") || text.includes("video") || text.includes("录像") || text.includes("视频") || text.includes("画面")) return "mdi-video-outline";
  if (text.includes("bell") || text.includes("alarm") || text.includes("报警") || text.includes("提醒") || text.includes("告警") || text.includes("推送")) return "mdi-bell-ring-outline";
  if (text.includes("temp") || text.includes("温度") || text.includes("湿度") || text.includes("自检") || text.includes("gauge") || text.includes("sensor")) return "mdi-gauge";
  if (text.includes("switch") || text.includes("开") || text.includes("关") || text.includes("电源")) return "mdi-toggle-switch-outline";
  return "mdi-lightning-bolt-outline";
}

function findLongestCommonPrefix(strings: string[]): string {
  if (!strings.length) return "";
  let prefix = strings[0] || "";
  for (let i = 1; i < strings.length; i++) {
    const s = strings[i] || "";
    while (!s.startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
      if (!prefix) return "";
    }
  }
  return prefix;
}

const xiaomiDeviceGroups = computed<XiaomiDeviceGroup[]>(() => {
  const res = xiaomiResources.value;
  if (!res || res.length === 0) return [];

  const candidates = res.filter(item => {
    const kind = item.kind.toLowerCase();
    if (kind === "todo" || kind === "update" || kind === "tts" || kind === "zone") return false;
    return kind === "event" || kind === "camera" || kind === "binary_sensor" || kind === "sensor" || kind === "switch" || kind === "text";
  });

  const bucketMap = new Map<string, XiaomiHomeResource[]>();
  for (const item of candidates) {
    const match = item.entityId.match(/^[a-z0-9_]+\.([a-z0-9]+_[a-z0-9]+_[0-9]+(?:_[a-z0-9]+)?)/i);
    const key = match ? match[1].toLowerCase() : item.entityId.split(".")[0] || "other";
    const list = bucketMap.get(key) || [];
    list.push(item);
    bucketMap.set(key, list);
  }

  const groups: XiaomiDeviceGroup[] = [];

  for (const [key, items] of bucketMap.entries()) {
    const displayNames = items.map(i => i.displayName.trim());
    let deviceName = "";

    const starItem = displayNames.find(n => n.includes(" * "));
    if (starItem) {
      deviceName = starItem.split(/\s*\*\s*/)[0]?.trim() || "";
    } else if (displayNames.length > 1) {
      const prefix = findLongestCommonPrefix(displayNames).trim();
      if (prefix.length >= 2) {
        deviceName = prefix;
      }
    }

    if (!deviceName) {
      if (displayNames[0]?.startsWith("Zero Database")) {
        deviceName = "Zero Database";
      } else {
        const spaceIdx = displayNames[0]?.indexOf(" ") ?? -1;
        if (spaceIdx > 2) {
          deviceName = displayNames[0]!.slice(0, spaceIdx).trim();
        } else {
          deviceName = displayNames[0] || key;
        }
      }
    }

    const deviceIcon = resolveDeviceIcon(deviceName, key);

    const entities: XiaomiDeviceEntity[] = items.map(item => {
      const raw = item.displayName.trim();
      let clean = raw;
      if (raw.includes(" * ")) {
        clean = raw.split(/\s*\*\s*/).slice(1).join(" * ").trim() || raw;
      } else if (deviceName && raw.startsWith(deviceName) && raw.length > deviceName.length) {
        clean = raw.slice(deviceName.length).trim();
      }
      if (!clean) clean = raw;
      return {
        entityId: item.entityId,
        cleanName: clean,
        rawName: raw,
        kind: item.kind,
        icon: resolveEntityIcon(item, clean),
        available: item.available,
        state: item.state
      };
    });

    groups.push({
      key,
      name: deviceName,
      icon: deviceIcon,
      entities
    });
  }

  return groups.sort((a, b) => {
    const aCam = a.icon === "mdi-cctv" ? 0 : 1;
    const bCam = b.icon === "mdi-cctv" ? 0 : 1;
    if (aCam !== bCam) return aCam - bCam;
    return a.name.localeCompare(b.name, "zh-CN");
  });
});

const cascaderMenuOpen = ref(false);
const currentHoveredDeviceKey = ref("");
const entitySearchQuery = ref("");
const manualEntityInputMode = ref(false);

const filteredXiaomiDeviceGroups = computed(() => {
  const q = entitySearchQuery.value.trim().toLowerCase();
  if (!q) return xiaomiDeviceGroups.value;
  return xiaomiDeviceGroups.value
    .map(group => {
      const matchDevice = group.name.toLowerCase().includes(q) || group.key.toLowerCase().includes(q);
      if (matchDevice) return group;
      const matchingEntities = group.entities.filter(ent =>
        ent.cleanName.toLowerCase().includes(q)
        || ent.entityId.toLowerCase().includes(q)
        || ent.rawName.toLowerCase().includes(q)
      );
      if (matchingEntities.length > 0) {
        return { ...group, entities: matchingEntities };
      }
      return null;
    })
    .filter((g): g is XiaomiDeviceGroup => g !== null);
});

const activeDeviceGroup = computed(() => {
  const groups = filteredXiaomiDeviceGroups.value;
  if (!groups.length) return null;
  const found = groups.find(g => g.key === currentHoveredDeviceKey.value);
  return found || groups[0] || null;
});

watch(filteredXiaomiDeviceGroups, (groups) => {
  if (groups.length > 0 && (!currentHoveredDeviceKey.value || !groups.some(g => g.key === currentHoveredDeviceKey.value))) {
    currentHoveredDeviceKey.value = groups[0]!.key;
  }
});

const selectedXiaomiEntityId = computed(() => {
  return String((activeMessageTrigger.value as any)?.targetEntityId || activeMessageTrigger.value?.regex || "").trim();
});

const selectedEntityInfo = computed(() => {
  const id = selectedXiaomiEntityId.value;
  if (!id) return null;
  for (const group of xiaomiDeviceGroups.value) {
    const ent = group.entities.find(e => e.entityId === id);
    if (ent) {
      return {
        entityId: ent.entityId,
        cleanName: ent.cleanName,
        deviceName: group.name,
        deviceIcon: group.icon,
        entityIcon: ent.icon
      };
    }
  }
  return {
    entityId: id,
    cleanName: id,
    deviceName: "自定义实体",
    deviceIcon: "mdi-devices",
    entityIcon: "mdi-lightning-bolt-outline"
  };
});

function selectXiaomiEntity(entity: XiaomiDeviceEntity): void {
  patchAutomationMessageTrigger({
    targetEntityId: entity.entityId,
    regex: entity.entityId
  });
  cascaderMenuOpen.value = false;
}

function clearXiaomiEntity(e?: Event): void {
  e?.stopPropagation();
  patchAutomationMessageTrigger({
    targetEntityId: "",
    regex: ""
  });
}

const openingRecordingsFolder = ref(false);
const recordingsFolderError = ref("");

async function openRecordingsFolder(): Promise<void> {
  if (openingRecordingsFolder.value) return;
  openingRecordingsFolder.value = true;
  recordingsFolderError.value = "";
  try {
    await openXiaomiHomeRecordings(roleId => routeStore.openConfigFile("camera-clips", "", roleId));
  } catch (error) {
    recordingsFolderError.value = userFacingError(error);
  } finally {
    openingRecordingsFolder.value = false;
  }
}

const candidateXiaomiEntities = computed(() => {
  const res = xiaomiResources.value;
  if (!res || res.length === 0) return [];
  return res
    .filter(item => {
      const kind = item.kind.toLowerCase();
      const id = item.entityId.toLowerCase();
      const name = item.displayName.toLowerCase();
      const isCamera = kind === "camera" || id.startsWith("camera.");
      const isEvent = kind === "event" || id.startsWith("event.");
      const isBinary = kind === "binary_sensor" || id.startsWith("binary_sensor.");
      const isSensor = kind === "sensor" || id.startsWith("sensor.");
      const hasKeywords =
        id.includes("motion")
        || id.includes("video")
        || id.includes("camera")
        || name.includes("移动")
        || name.includes("人体")
        || name.includes("有人")
        || name.includes("事件")
        || name.includes("门铃")
        || name.includes("哭声")
        || name.includes("摄像");
      return isCamera || ((isEvent || isBinary || isSensor) && hasKeywords);
    })
    .map(item => ({
      title: `${item.displayName} (${item.entityId})`,
      value: item.entityId
    }));
});

const selectedEndpoint = computed({
  get() {
    return activeAutomation.value ? automationEndpoint(activeAutomation.value) : "napcat";
  },
  set(endpoint: string) {
    if (!activeAutomation.value || !automationTriggerKeys.value.includes(endpoint)) return;
    if (endpoint === "schedule") {
      setAutomationTriggerType("schedule");
    } else {
      if (activeAutomation.value.trigger.type !== "message") {
        setAutomationTriggerType("message");
      }
      const option = automationEndpoints.find(o => o.value === endpoint);
      patchAutomationMessageTrigger({
        routeKinds: endpoint === "speech" ? ["voice_transcript"] : option ? [...option.routeKinds] : [],
        endpointType: endpoint
      });
      if (endpoint === "xiaomiHome") {
        void loadXiaomiResources();
      }
    }
  }
});

const activeMessageTrigger = computed(() => {
  if (!activeAutomation.value || activeAutomation.value.trigger.type !== "message") return null;
  return activeAutomation.value.trigger;
});

const activeScheduleTrigger = computed(() => {
  if (!activeAutomation.value || activeAutomation.value.trigger.type !== "schedule") return null;
  return activeAutomation.value.trigger;
});

const automationSourceRouteOptions = computed(() => {
  const known = (store.detail?.routes ?? []).map(route => ({ title: route.name || route.id, value: route.id }));
  const knownIds = new Set(known.map(route => route.value));
  return [...known, ...(activeAutomation.value?.sourceRouteIds ?? [])
    .filter(id => !knownIds.has(id)).map(id => ({ title: id, value: id }))];
});

function automationEnabled(rule: PersonaAutomationRuleDefinition): boolean {
  return rule.enabled !== false && (rule.trigger.type !== "schedule" || rule.trigger.schedule.enabled !== false);
}

function openAutomation(ruleId: string): void {
  selectedAutomationTemplateId.value = "";
  automationTemplateError.value = "";
  editingAutomationTemplateName.value = false;
  if (!automationPreview.value) {
    const rule = automations.value.find(item => item.id === ruleId);
    if (!rule) return;
    automationEdit.value = JSON.parse(JSON.stringify(rule));
  }
  automationDialog.value = true;
  routeKindQuery.value = "";
  if (selectedEndpoint.value === "xiaomiHome") {
    void loadXiaomiResources();
  }
}

async function withAutomationTemplateRequest(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  automationTemplateRequest?.abort();
  const controller = new AbortController();
  automationTemplateRequest = controller;
  automationTemplateLoading.value = true;
  automationTemplateError.value = "";
  try {
    await work(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) automationTemplateError.value = userFacingError(error);
  } finally {
    if (automationTemplateRequest === controller) {
      automationTemplateLoading.value = false;
      automationTemplateRequest = undefined;
    }
  }
}

function refreshAutomationTemplates(cursor?: string): Promise<void> {
  return withAutomationTemplateRequest(async signal => {
    const page = await loadAutomationTemplates(personaService.fetch, signal, cursor);
    if (signal.aborted) return;
    automationTemplates.value = cursor ? [...automationTemplates.value, ...page.items] : page.items;
    automationTemplateCursor.value = page.nextCursor;
    automationTemplateCatalogLoaded.value = true;
  });
}

function openAutomationTemplateMenu(open: boolean): void {
  if (open && !automationTemplateCatalogLoaded.value && !automationTemplateLoading.value) void refreshAutomationTemplates();
}

function openAutomationCreation(): void {
  automationCreationEndpoint.value = selectedAutomationEndpoint.value || "napcat";
  choosingCreationTemplate.value = false;
  creationTemplateId.value = null;
  automationTemplateError.value = "";
  automationCreationDialog.value = true;
}

function chooseCreationTemplate(): void {
  choosingCreationTemplate.value = true;
  if (!automationTemplateCatalogLoaded.value) void refreshAutomationTemplates();
}

function beginAutomationPreview(definition?: AutomationTemplateChoice, selection = ""): void {
  if (!automationCreationDialog.value || !gateway.value) return;
  const originalEndpoint = automationCreationEndpoint.value;
  const triggerType = definition?.triggerType ?? (originalEndpoint === "schedule" ? "schedule" : "message");
  const endpoint = triggerType === "schedule" ? "schedule" : originalEndpoint === "schedule" ? "webhook" : originalEndpoint;
  let draft = newAutomationDraft(gateway.value, triggerType, "deliver_agent");
  if (definition?.action) draft = applyAutomationPatch(draft, {
    name: definition.title,
    action: templateDeliveryAction(definition.action)
  });
  automationPreview.value = draft;
  automationCreationDialog.value = false;
  openAutomation(draft.id);
  selectedEndpoint.value = endpoint;
  selectedAutomationTemplateId.value = selection;
}

async function previewFromTemplate(): Promise<void> {
  const selection = creationTemplateId.value;
  if (!selection || !automationCreationDialog.value) return;
  const choice = automationTemplateChoice(selection);
  if (!choice) return;
  await withAutomationTemplateRequest(async signal => {
    const definition = choice.action ? choice : await loadAutomationTemplate(personaService.fetch, signal, choice.id);
    if (!signal.aborted && automationCreationDialog.value && creationTemplateId.value === selection) beginAutomationPreview(definition, selection);
  });
}

function confirmAutomation(): void {
  const rule = activeAutomation.value;
  if (!automationDialog.value || !rule || !store.ready || automationTemplateLoading.value || automationDraftIncomplete.value) return;
  if (automationPreview.value) {
    if (!store.insertAutomation(rule)) return;
  } else {
    const original = automations.value.find(item => item.id === rule.id);
    if (!original) return;
    store.updateAutomation(rule.id, rule.enabled === original.enabled
      ? { name: rule.name, trigger: rule.trigger, action: rule.action, sourceRouteIds: rule.sourceRouteIds } : rule);
  }
  selectedAutomationEndpoint.value = automationEndpoint(rule);
  automationDialog.value = false;
  void store.submitConfig();
}

function automationTemplateChoice(value: string): AutomationTemplateChoice | undefined {
  const custom = ownAutomationTemplates.value.find(item => `custom:${item.id}` === value);
  return custom ? {
    id: custom.id, title: custom.title, description: "", version: "1", triggerType: custom.triggerType,
    action: { type: "deliver_agent", message: custom.message, template: custom.template }
  } : automationTemplates.value.find(item => `catalog:${item.id}` === value);
}

function templateDeliveryAction(
  action: NonNullable<AutomationTemplateChoice["action"]>,
  current?: Extract<PersonaAutomationRuleDefinition["action"], { type: "deliver_agent" }>
): PersonaAutomationRuleDefinition["action"] {
  return { ...current, ...action, template: action.template ?? "",
    target: action.target === undefined && current?.target ? current.target : normalizeAgentDeliveryTarget(action.target) };
}

function selectAutomationAction(value: PersonaAutomationRuleDefinition["action"]["type"] | null): void {
  if (!value || activeAutomation.value?.action.type === value) return;
  editingAutomationTemplateName.value = false;
  automationTemplateRequest?.abort();
  automationTemplateError.value = "";
  selectedAutomationTemplateId.value = "";
  setAutomationActionType(value);
}

async function selectAutomationTaskTemplate(value: string | null): Promise<void> {
  const rule = activeAutomation.value;
  if (!rule || !value) return;
  editingAutomationTemplateName.value = false;
  const choice = automationTemplateChoice(value);
  if (!choice) return;
  const originalFields = JSON.stringify([rule.trigger, rule.action]);
  await withAutomationTemplateRequest(async signal => {
    const definition = choice.action ? choice : await loadAutomationTemplate(personaService.fetch, signal, choice.id);
    const action: AutomationTemplateChoice["action"] = definition.action;
    const current = activeAutomation.value;
    if (!action || signal.aborted || !current || current.id !== rule.id || JSON.stringify([current.trigger, current.action]) !== originalFields) return;
    const currentAction = current.action.type === "deliver_agent" ? current.action : undefined;
    const nextAction = templateDeliveryAction(action, currentAction);
    if (definition.triggerType && definition.triggerType !== current.trigger.type) {
      selectedEndpoint.value = definition.triggerType === "schedule" ? "schedule" : "napcat";
    }
    patchAutomation({ action: nextAction });
    selectedAutomationTemplateId.value = value;
  });
}

function editAutomationTemplateName(): void {
  automationTemplateName.value = selectedCustomAutomationTemplate.value?.title ?? activeAutomation.value?.name ?? "";
  editingAutomationTemplateName.value = true;
}

function saveCustomAutomationTemplate(): void {
  const draft = store.draft;
  const rule = activeAutomation.value;
  const title = automationTemplateName.value.trim();
  if (!draft || rule?.action.type !== "deliver_agent" || !title) return;
  const selected = selectedCustomAutomationTemplate.value;
  const template: CustomAutomationDeliveryTemplate = {
    id: selected?.id ?? browserUuid(),
    title,
    triggerType: rule.trigger.type,
    message: rule.action.message ?? "",
    template: rule.action.template ?? ""
  };
  draft.automationDeliveryTemplates = selected
    ? ownAutomationTemplates.value.map(item => item.id === selected.id ? template : item)
    : [...ownAutomationTemplates.value, template];
  selectedAutomationTemplateId.value = `custom:${template.id}`;
  editingAutomationTemplateName.value = false;
  void store.submitConfig();
}

function removeCustomAutomationTemplate(): void {
  const draft = store.draft;
  const selected = selectedCustomAutomationTemplate.value;
  if (draft && selected) {
    draft.automationDeliveryTemplates = ownAutomationTemplates.value.filter(item => item.id !== selected.id);
    selectedAutomationTemplateId.value = "";
    editingAutomationTemplateName.value = false;
    void store.submitConfig();
  }
}

function patchAutomation(patch: Partial<PersonaAutomationRuleDefinition>): void {
  if (automationPreview.value) automationPreview.value = applyAutomationPatch(automationPreview.value, patch);
  else if (automationEdit.value) automationEdit.value = applyAutomationPatch(automationEdit.value, patch);
}

function removeActiveAutomation(): void {
  const rule = activeAutomation.value;
  if (!rule) return;
  delete dailyTimeDrafts.value[rule.id];
  store.removeAutomation(rule.id);
  automationDialog.value = false;
  void store.submitConfig();
}

function setAutomationTriggerType(type: "message" | "schedule"): void {
  if (!activeAutomation.value || !gateway.value || activeAutomation.value.trigger.type === type) return;
  delete dailyTimeDrafts.value[activeAutomation.value.id];
  patchAutomation({
    trigger: type === "schedule"
      ? { type: "schedule", schedule: defaultHeartbeatSchedule(gateway.value, "触发时间") }
      : { type: "message", routeKinds: [], targetGroupId: "", allowedSpeakerNames: [], regex: "" },
    ...((type === "message" && activeAutomation.value.action.type === "run_workflow")
      || (type === "schedule" && activeAutomation.value.action.type === "record_history")
      ? { action: newAutomationAction("deliver_agent") } : {})
  });

}

function setAutomationActionType(type: PersonaAutomationRuleDefinition["action"]["type"]): void {
  if (!activeAutomation.value || activeAutomation.value.action.type === type) return;
  patchAutomation({
    action: newAutomationAction(type),
    ...(type === "run_workflow" ? { sourceRouteIds: [] } : {})
  });
}

function patchAutomationMessageTrigger(patch: Record<string, unknown>): void {
  if (!activeAutomation.value || activeAutomation.value.trigger.type !== "message") return;
  patchAutomation({ trigger: { ...activeAutomation.value.trigger, ...patch } as PersonaAutomationRuleDefinition["trigger"] });
}

function patchAutomationSchedule(patch: Partial<NotificationScheduleDefinition>): void {
  if (!activeAutomation.value || activeAutomation.value.trigger.type !== "schedule") return;
  patchAutomation({
    trigger: {
      type: "schedule",
      schedule: { ...activeAutomation.value.trigger.schedule, ...patch }
    }
  });
}

function dailyAutomationTimes(): string[] {
  const rule = activeAutomation.value;
  if (!rule || rule.trigger.type !== "schedule") return [];
  if (dailyTimeDrafts.value[rule.id]) return dailyTimeDrafts.value[rule.id];
  const schedule = rule.trigger.schedule;
  const canonical = normalizeDailyScheduleTimes(schedule);
  if (canonical) return canonical;
  return Array.isArray(schedule.timeOfDays) && schedule.timeOfDays.length
    ? schedule.timeOfDays.map(value => String(value ?? "")) : [schedule.timeOfDay ?? ""];
}

function updateDailyAutomationTimes(values: string[]): void {
  const rule = activeAutomation.value;
  if (!rule || rule.trigger.type !== "schedule") return;
  // Keep incomplete text outside the normalizer so typing does not erase a draft.
  dailyTimeDrafts.value[rule.id] = values;
  const timeOfDays = normalizeDailyScheduleTimes({ timeOfDays: values });
  if (timeOfDays) patchAutomationSchedule({ timeOfDays, timeOfDay: undefined });
}

function updateDailyAutomationTime(index: number, value: unknown): void {
  const times = [...dailyAutomationTimes()];
  times[index] = String(value ?? "");
  updateDailyAutomationTimes(times);
}

function removeDailyAutomationTime(index: number): void {
  updateDailyAutomationTimes(dailyAutomationTimes().filter((_, current) => current !== index));
}

function setAutomationScheduleType(type: string): void {
  if (type !== "interval" && type !== "daily_time" && type !== "once_at") return;
  const rule = activeAutomation.value;
  if (rule) delete dailyTimeDrafts.value[rule.id];
  if (type === "daily_time" && rule?.trigger.type === "schedule" && !normalizeDailyScheduleTimes(rule.trigger.schedule)) {
    patchAutomationSchedule({ type, timeOfDays: ["09:00"], timeOfDay: undefined });
    return;
  }
  patchAutomationSchedule({ type });
}

function patchAutomationAction(patch: Record<string, unknown>): void {
  if (!activeAutomation.value) return;
  patchAutomation({ action: { ...activeAutomation.value.action, ...patch } as PersonaAutomationRuleDefinition["action"] });
}

function automationSourceSummary(rule: PersonaAutomationRuleDefinition): string {
  if (rule.trigger.type === "schedule") {
    const schedule = rule.trigger.schedule;
    if (schedule.type === "daily_time") return `每天 ${normalizeDailyScheduleTimes(schedule)?.join("、") || "未设置时间"}`;
    if (schedule.type === "once_at") return schedule.onceAt ? `一次：${schedule.onceAt.replace("T", " ")}` : "一次性时间未设置";
    const window = schedule.windowStartTime && schedule.windowEndTime
      ? `，${schedule.windowStartTime}–${schedule.windowEndTime}`
      : "";
    return `每 ${schedule.intervalSeconds || 0} 秒${window}`;
  }
  const kinds = rule.trigger.routeKinds || [];
  return kinds.length > 0 ? kinds.map(kind => routeKindLabels[kind] || kind).join("、") : "常规消息";
}

function automationActionSummary(rule: PersonaAutomationRuleDefinition): string {
  if (rule.action.type === "record_history") return t("仅记录到角色记录");
  if (rule.action.type === "run_script") return rule.action.scriptPath ? `运行 ${rule.action.scriptPath}` : "脚本路径未设置";
  if (rule.action.type === "run_workflow") return t("运行所选工作台画布");
  if (rule.trigger.type === "schedule") return rule.action.message?.trim() || "通知内容未填写";
  return rule.action.template?.trim() ? rule.action.template.trim().replace(/\s+/g, " ").slice(0, 90) : "使用基础消息内容，不附加额外说明";
}

function automationDiagnostics(rule: PersonaAutomationRuleDefinition): string[] {
  const issues: string[] = [];
  if (rule.trigger.type === "message" && (rule.trigger.routeKinds?.length || 0) === 0) {
    issues.push("未选择触发场景时匹配常规消息。截图等采集事件需选择对应场景。");
  }
  if (rule.trigger.type === "message" && rule.trigger.regex) {
    try { new RegExp(rule.trigger.regex); } catch { issues.push("消息匹配正则无法解析。"); }
  }
  if (rule.trigger.type === "schedule") {
    const schedule = rule.trigger.schedule;
    if (rule.action.type === "record_history") issues.push(t("仅记录到角色记录需要消息或采集事件。"));
    if (schedule.type === "interval" && Number(schedule.intervalSeconds || 0) <= 0) issues.push("间隔必须大于 0 秒。");
    if (schedule.type === "daily_time" && !normalizeDailyScheduleTimes(schedule)) issues.push("请先补全有效的每日时间点。");
    if (schedule.type === "once_at" && !schedule.onceAt) issues.push("还没有设置执行日期和时间。");
  }
  if (rule.action.type === "run_script") {
    if (!rule.action.scriptPath?.trim()) issues.push("还没有选择角色 scripts 目录中的脚本。");
  }
  return issues;
}

function automationActionLabel(rule: PersonaAutomationRuleDefinition): string {
  return t(automationActionTypes[rule.action.type].title);
}

function automationActionTone(rule: PersonaAutomationRuleDefinition): "success" | "warning" | "info" | "neutral" {
  return rule.action.type === "run_script" ? "warning" : "info";
}

function resolveRuleEndpointInfo(rule: PersonaAutomationRuleDefinition): { icon: string; color: string } {
  if (rule.trigger.type === "schedule") {
    return { icon: "mdi-calendar-clock-outline", color: "indigo" };
  }
  const trigger = rule.trigger;
  const kinds = trigger.routeKinds ?? [];
  const endpointType = (trigger as any).endpointType;

  // 1. 米家 / Xiaomi Home
  if (endpointType === "xiaomiHome" || kinds.includes("xiaomi_home_event")) {
    const targetEntityId = String((trigger as any).targetEntityId || trigger.regex || "").toLowerCase();
    if (targetEntityId.startsWith("camera.") || targetEntityId.includes("camera") || targetEntityId.includes("video")) {
      return { icon: "mdi-cctv", color: "cyan" };
    }
    if (targetEntityId.includes("power") || targetEntityId.includes("electric") || targetEntityId.includes("consumption")) {
      return { icon: "mdi-flash", color: "amber-darken-2" };
    }
    if (targetEntityId.startsWith("switch.") || targetEntityId.includes("plug") || targetEntityId.includes("socket")) {
      return { icon: "mdi-power-socket-cn", color: "amber" };
    }
    if (targetEntityId.startsWith("sensor.") || targetEntityId.startsWith("binary_sensor.")) {
      return { icon: "mdi-motion-sensor", color: "teal" };
    }
    return { icon: "mdi-home-automation", color: "teal" };
  }

  // 2. 个人微信 / Weixin
  if (endpointType === "weixin" || kinds.includes("weixin_message")) {
    return { icon: "mdi-wechat", color: "success" };
  }

  // 3. 企业微信 / WeCom
  if (endpointType === "wecom" || kinds.includes("wecom_message")) {
    return { icon: "mdi-account-group", color: "blue" };
  }

  // 4. 飞书 / Feishu
  if (endpointType === "feishu" || kinds.includes("feishu_message")) {
    return { icon: "mdi-feather", color: "blue-darken-1" };
  }

  // 5. QQ (NapCat / OneBot)
  if (endpointType === "napcat" || kinds.some(k => ["direct_at", "direct_reply", "indirect_reply", "group_message", "private"].includes(k))) {
    if (kinds.includes("private")) {
      return { icon: "mdi-account", color: "light-blue" };
    }
    if (kinds.includes("direct_at")) {
      return { icon: "mdi-at", color: "light-blue-darken-1" };
    }
    if (kinds.includes("direct_reply") || kinds.includes("indirect_reply")) {
      return { icon: "mdi-reply", color: "light-blue" };
    }
    return { icon: "mdi-qqchat", color: "light-blue" };
  }

  // 6. 语音服务
  if (endpointType === "speech" || kinds.includes("voice_transcript")) {
    return { icon: "mdi-microphone", color: "purple" };
  }

  // 7. 智能手表/手环 (Wearable)
  if (endpointType === "wearable" || kinds.includes("wearable_health_alert")) {
    return { icon: "mdi-heart-pulse", color: "error" };
  }

  // 8. RabiLink
  if (endpointType === "rabilink" || kinds.includes("rabilink")) {
    return { icon: "mdi-link-variant", color: "blue-grey" };
  }

  // 9. 角色面板 / 桌面入口 (RolePanel)
  if (endpointType === "rolePanel" || kinds.includes("role_panel_message")) {
    return { icon: "mdi-desktop-classic", color: "secondary" };
  }

  // 10. 手动触发 (Manual Trigger)
  if (kinds.includes("manual_trigger")) {
    return { icon: "mdi-gesture-tap-button", color: "orange" };
  }

  // 11. 心跳 (Heartbeat)
  if (kinds.includes("heartbeat")) {
    return { icon: "mdi-clock-outline", color: "indigo" };
  }

  // 12. 计划反馈 (Plan Feedback)
  if (kinds.includes("plan_feedback")) {
    return { icon: "mdi-clipboard-check-outline", color: "teal" };
  }

  // 13. Webhook / 其他
  return { icon: "mdi-webhook", color: "grey" };
}

function automationCardTooltip(rule: PersonaAutomationRuleDefinition): string {
  const name = rule.name || rule.id;
  const source = automationSourceSummary(rule);
  const action = automationActionSummary(rule);
  return `${name}\n触发：${source}\n动作：${action}`;
}




function scriptArgumentsText(rule: PersonaAutomationRuleDefinition): string {
  return rule.action.type === "run_script" ? (rule.action.arguments || []).join("\n") : "";
}

function setScriptArguments(value: unknown): void {
  patchAutomationAction({
    arguments: String(value || "").split(/\r?\n/).map(item => item.trim()).filter(Boolean)
  });
}

function chooseAvatar(): void {
  avatarInput.value?.click();
}

async function uploadAvatar(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !gateway.value?.agentRoleId) return;
  avatarSaving.value = true;
  avatarError.value = "";
  try {
    await personaAvatarClient.upload(gateway.value.agentRoleId, file);
    await Promise.all([store.loadCatalog(), refreshVoiceProfile()]);
  } catch (error) {
    avatarError.value = userFacingError(error);
  } finally {
    avatarSaving.value = false;
  }
}

async function removeAvatar(): Promise<void> {
  if (!gateway.value?.agentRoleId) return;
  avatarSaving.value = true;
  avatarError.value = "";
  try {
    await personaAvatarClient.remove(gateway.value.agentRoleId);
    await Promise.all([store.loadCatalog(), refreshVoiceProfile()]);
  } catch (error) {
    avatarError.value = userFacingError(error);
  } finally {
    avatarSaving.value = false;
  }
}

function setSpeechTriggerKeywords(value: unknown): void {
  if (!gateway.value) return;
  gateway.value.speechTriggerKeywords = normalizeSpeechTriggerKeywords(value);
  store.touch();
}

function setLanguageStyleSkillUrl(value: unknown): void {
  if (!gateway.value) return;
  const styleSkillUrl = String(value || "").trim();
  gateway.value.languageStyle = styleSkillUrl ? { styleSkillUrl } : undefined;
  store.touch();
}

function setAgentHooks(hooks: CodexHookSettings): void {
  if (!gateway.value) return;
  for (const other of store.gateways) {
    if (other.agentRoleDeviceId === gateway.value.agentRoleDeviceId && other.agentRoleId === gateway.value.agentRoleId) other.codexHooks = JSON.parse(JSON.stringify(hooks));
  }
  void store.submitConfig();
}

const automationRecentMessageLimit = computed(() => {
  const action = activeAutomation.value?.action;
  if (action?.type !== "deliver_agent") return 0;
  const endpoint = selectedEndpoint.value as RecentMessageEndpoint;
  const legacy = RECENT_MESSAGE_ENDPOINTS.includes(endpoint)
    ? gateway.value?.recentMessageLimits?.[endpoint] : undefined;
  return normalizeRecentMessageLimit(action.recentMessageLimit,
    normalizeRecentMessageLimit(legacy, normalizeRecentMessageLimit(gateway.value?.recentMessageLimit)));
});

function setAutomationRecentMessageLimit(value: unknown): void {
  patchAutomationAction({ recentMessageLimit: normalizeRecentMessageLimit(value) });
}

async function refreshVoiceProfile(): Promise<void> {
  voiceProfileRefreshing.value = true;
  voiceProfileError.value = "";
  try {
    if (personaService.deviceId) remoteVoiceProfiles.value = (await personaSpeech.personas()).personas;
    else await speech.refreshPersonas();
  } catch (error) {
    voiceProfileError.value = userFacingError(error);
  } finally {
    voiceProfileRefreshing.value = false;
  }
}

async function copyVoiceProfilePath(): Promise<void> {
  voiceProfileCopyResult.value = "";
  try {
    await copyTextToClipboard(voiceProfilePath.value);
    voiceProfileCopyResult.value = "voice-profile.json 路径已复制";
  } catch (error) {
    voiceProfileCopyResult.value = userFacingError(error);
  }
}

async function loadPersonaMarkdown(): Promise<void> {
  const roleId = gateway.value?.agentRoleId || "";
  const fileName = gateway.value?.agentRoleFile || "persona.md";
  const requestVersion = ++personaMarkdownRequestVersion;
  personaMarkdownContent.value = "";
  personaMarkdownLoadError.value = "";
  personaMarkdownLoading.value = false;
  if (!roleId) return;
  const embedded = selectedRole.value?.roleContent || runtime.value.roleInfo?.selectedRoleContent || "";
  if (embedded) {
    personaMarkdownContent.value = embedded;
    return;
  }
  personaMarkdownLoading.value = true;
  try {
    const result = await loadPersonaDocument(roleId, fileName, personaService.deviceId);
    if (requestVersion === personaMarkdownRequestVersion) {
      personaMarkdownContent.value = result;
    }
  } catch (loadError) {
    if (requestVersion === personaMarkdownRequestVersion) {
      personaMarkdownLoadError.value = userFacingError(loadError);
    }
  } finally {
    if (requestVersion === personaMarkdownRequestVersion) personaMarkdownLoading.value = false;
  }
}

function startPersonaEvents(): void {
  if (managerEvents) return;
  managerEvents = personaService.events("/api/events");
  managerEvents.addEventListener("ready", () => {
    if (managerEventsReady) {
      if (activePersonaPageTab.value === "automation") void refreshAutomationQqDirectories();
    }
    else managerEventsReady = true;
  });

}



watch(() => gateway.value ? personaReferenceIdentity(gateway.value) : "", () => {
  const roleId = gateway.value?.agentRoleId || "";
  voiceProfileCopyResult.value = "";
  if (roleId) void refreshVoiceProfile();
  else voiceProfileError.value = "";
}, { immediate: true });

watch(hasPersona, (enabled) => {
  if (!enabled && ["expression", "avatar", "skills", "shortcuts"].includes(activePersonaPageTab.value)) {
    activePersonaPageTab.value = "profile";
  }
});

watch(() => gateway.value ? personaReferenceIdentity(gateway.value) : "", () => {
  const roleId = gateway.value?.agentRoleId || "";
  void overviewSkillBrowser.load(roleId);
  void loadOverviewShortcuts(roleId);
  void loadRoleChatPreview(roleId);
}, { immediate: true });

watch(
  [() => gateway.value?.agentRoleDeviceId, () => gateway.value?.agentRoleId, () => gateway.value?.agentRoleFile, () => selectedRole.value?.roleContent],
  () => { void loadPersonaMarkdown(); },
  { immediate: true }
);

onMounted(async () => {
  // The summary rows carry no adapter state, so connector status waits for the full runtime rows.
  void routeStore.ensureRouteConfig()
    .then(() => routeStore.ensureDiagnostics())
    .finally(() => { connectorStateReady.value = true; });
  if (!personaService.deviceId) releaseSpeech = await speech.acquire();
  startPersonaEvents();
});

onBeforeUnmount(() => {
  automationQqRequest?.abort();
  overviewShortcutRequest?.abort();
  roleChatRequest?.abort();
  overviewSkillBrowser.dispose();
  releaseSpeech?.();
  releaseSpeech = null;
  managerEvents?.close();
  managerEvents = null;
  managerEventsReady = false;
});

</script>

<template>
  <fieldset class="page-shell persona-config-shell" :disabled="store.archived" style="border: 0; padding: 0; min-width: 0">
    <v-alert v-if="store.error" type="error" variant="tonal">{{ store.error }}</v-alert>
    <v-alert v-if="store.archived" type="warning" variant="tonal">角色已归档，配置只读，新任务已暂停。</v-alert>
    <v-alert v-if="!gateway && !store.loading && !store.error" type="info" variant="tonal">请选择或新建角色。</v-alert>

    <div class="page-header">
      <h1 class="page-title">角色配置</h1>
      <div class="persona-page-toolbar">
        <v-tabs
          v-if="gateway && hasPersona"
          v-model="activePersonaPageTab"
          class="persona-page-tabs"
          color="secondary"
          show-arrows
          :aria-label="t('角色配置分区')"
        >
          <v-tab value="profile" prepend-icon="mdi-account-card-outline">基础资料</v-tab>
          <v-tab value="messages" prepend-icon="mdi-message-outline" :disabled="!hasPersona">消息连接器</v-tab>
          <v-tab value="expression" prepend-icon="mdi-account-voice" :disabled="!hasPersona">表达与语音</v-tab>
          <v-tab value="avatar" prepend-icon="mdi-account-box-outline" :disabled="!hasPersona">虚拟形象</v-tab>
          <v-tab value="skills" prepend-icon="mdi-book-open-page-variant-outline" :disabled="!hasPersona">{{ isEnglish ? "Skills" : "技能" }}</v-tab>
          <v-tab value="shortcuts" prepend-icon="mdi-lightning-bolt-outline" :disabled="!hasPersona">{{ isEnglish ? "Shortcuts" : "快捷操作" }}</v-tab>
          <v-tab value="automation" prepend-icon="mdi-robot-outline">自动化</v-tab>
        </v-tabs>
        <div v-if="!hasPersona || personaSecondaryNavItems.length" class="persona-page-actions">
          <RoleManagementActions v-if="!hasPersona" hide-create />
          <template v-if="hasPersona">
            <v-btn v-for="item in personaSecondaryNavItems" :key="item.key" :to="item.to" :prepend-icon="item.icon" color="secondary" variant="tonal">{{ item.title }}</v-btn>
          </template>
        </div>
      </div>
    </div>

    <template v-if="gateway">
      <div v-if="hasPersona && activePersonaPageTab === 'messages'" class="persona-tab-panel">
        <PersonaMessages />
      </div>
      <v-window v-model="activePersonaPageTab" class="persona-page-window" :touch="false">
        <v-window-item value="profile">
          <div v-if="hasPersona" class="persona-overview">
            <div class="persona-profile-grid">
              <div class="persona-side-column">
                <v-card class="app-card section-card persona-hero-card app-card--flat">
                  <div class="persona-hero-header">
                    <div class="persona-hero-identity">
                      <PersonaAvatar :role-id="gateway.agentRoleId || ''" :avatar-url="selectedRole?.avatarUrl" :size="68" rounded="xl" />
                      <div class="persona-hero-name" data-no-i18n>
                        <h2>{{ selectedRoleTitle }}</h2>
                        <span class="persona-device"><v-icon size="15" aria-hidden="true">mdi-monitor</v-icon>{{ roleDeviceLabel }}</span>
                        <p v-if="selectedRoleTitle !== gateway.agentRoleId" class="section-note">{{ gateway.agentRoleId }}</p>
                      </div>
                    </div>
                    <div class="persona-profile-actions">
                      <v-btn :to="liveRoleChatLocation" color="secondary" variant="flat" prepend-icon="mdi-message-text-outline">
                        {{ label("进入聊天", "Open chat", "チャットを開く") }}
                      </v-btn>
                      <v-btn color="secondary" variant="tonal" prepend-icon="mdi-image-edit-outline" :loading="avatarSaving" @click="chooseAvatar">
                        {{ selectedRole?.avatarConfigured ? "更换头像" : "设置头像" }}
                      </v-btn>
                      <v-btn v-if="selectedRole?.avatarConfigured" color="error" variant="text" prepend-icon="mdi-image-remove-outline" :disabled="avatarSaving" @click="removeAvatar">移除头像</v-btn>
                      <input ref="avatarInput" class="d-none" type="file" :accept="PERSONA_AVATAR_ACCEPT" @change="uploadAvatar" />
                    </div>
                  </div>
                  <v-alert v-if="avatarError" type="error" variant="tonal" density="compact">{{ avatarError }}</v-alert>
                </v-card>
                <v-card class="app-card glass-card section-card persona-profile-card app-card--flat">
                  <PersonaMessages v-if="activePersonaPageTab === 'profile'" primary-only />
                  <details :key="personaReferenceIdentity(gateway)" class="persona-profile-tools">
                    <summary>
                      <span>{{ t("文件与管理") }}</span>
                      <v-icon icon="mdi-chevron-down" size="20" aria-hidden="true" />
                    </summary>
                    <dl class="persona-profile-files">
                      <dt>角色目录</dt>
                      <dd data-no-i18n>{{ roleDirLabel }}</dd>
                      <dt>人格文件</dt>
                      <dd v-if="personaFilePath" data-no-i18n>{{ personaFilePath }}</dd>
                      <dd v-else>未读取到角色文件</dd>
                    </dl>
                    <div class="persona-profile-actions">
                      <v-btn size="small" variant="tonal" prepend-icon="mdi-folder-open-outline"
                        @click="store.openConfigFile('role-folder', '', store.selectedRoleId)">
                        打开角色目录
                      </v-btn>
                      <RoleManagementActions hide-create />
                    </div>
                  </details>
                </v-card>
                <v-card class="app-card glass-card section-card persona-profile-card persona-preview-card app-card--flat">
                  <div class="persona-profile-header">
                    <div>
                      <h2 class="section-title">人格预览</h2>
                      <p class="section-note" data-no-i18n>{{ gateway.agentRoleFile || "persona.md" }}</p>
                    </div>
                  </div>
                  <v-alert v-if="personaMarkdownError" type="error" variant="tonal">{{ personaMarkdownError }}</v-alert>
                  <div v-else-if="personaMarkdownLoading" class="persona-summary-loading" role="status">
                    <v-progress-circular indeterminate color="secondary" size="24" />
                    <span>正在读取正文摘要…</span>
                  </div>
                  <div v-else-if="personaMarkdownSummary.length" class="persona-profile-preview" data-no-i18n>
                    <component v-for="(block, index) in personaMarkdownSummary" :key="index" :is="block.heading ? 'h3' : 'p'">
                      {{ block.text }}
                    </component>
                  </div>
                  <v-alert v-else type="info" variant="tonal" density="compact">角色文件为空或尚未刷新。</v-alert>
                  <div class="persona-preview-footer">
                    <v-btn :to="personaDocumentPath" variant="text" color="secondary" size="small" append-icon="mdi-chevron-right">
                      查看完整正文
                    </v-btn>
                  </div>
                </v-card>
              </div>
              <aside class="persona-side-column">
                <v-card class="app-card section-card persona-profile-card app-card--flat">
                  <h2 class="section-title">{{ label("角色能力", "Role capabilities", "ロールの機能") }}</h2>
                  <ul class="persona-stat-grid">
                    <li v-if="roleKnowledgeLocation">
                      <router-link class="persona-stat" :to="roleKnowledgeLocation">
                        <span class="persona-stat-icon"><v-icon icon="mdi-calendar-check-outline" size="18" aria-hidden="true" /></span>
                        <span class="persona-stat-label">{{ t("计划与记忆") }}</span>
                        <v-icon class="persona-stat-link" icon="mdi-chevron-right" size="18" aria-hidden="true" />
                      </router-link>
                    </li>
                    <li v-for="stat in personaOverviewStats" :key="stat.tab">
                      <button type="button" class="persona-stat" :class="`is-${stat.tone}`" @click="activePersonaPageTab = stat.tab">
                        <span class="persona-stat-icon"><v-icon :icon="stat.icon" size="18" aria-hidden="true" /></span>
                        <span class="persona-stat-copy">
                          <span class="persona-stat-label">{{ stat.label }}</span>
                          <span class="persona-stat-value">{{ stat.value }}</span>
                          <span v-if="stat.note" class="persona-stat-note">{{ stat.note }}</span>
                        </span>
                        <v-icon class="persona-stat-link" icon="mdi-chevron-right" size="18" aria-hidden="true" />
                      </button>
                    </li>
                  </ul>
                </v-card>
                <v-card class="app-card glass-card section-card persona-profile-card persona-chat-card app-card--flat">
                  <div class="persona-profile-header">
                    <h2 class="section-title">聊天记录</h2>
                    <v-btn :to="roleChatLocation" size="small" color="secondary" variant="tonal" prepend-icon="mdi-message-text-outline">
                      {{ label("进入聊天", "Open chat", "チャットを開く") }}
                    </v-btn>
                  </div>
                  <div v-if="roleChatPreview.loading" class="persona-summary-loading" role="status">
                    <v-progress-circular indeterminate color="secondary" size="24" />
                    <span>{{ t("正在读取聊天记录…") }}</span>
                  </div>
                  <v-alert v-else-if="roleChatPreview.error" type="warning" variant="tonal" density="compact">
                    {{ label("聊天记录读取失败", "Could not read the chat log", "チャット履歴を取得できません") }}
                  </v-alert>
                  <p v-else-if="!roleChatPreview.rows.length" class="section-note">{{ t("暂无聊天记录") }}</p>
                  <ul v-else class="persona-chat-list">
                    <li v-for="row in roleChatPreview.rows" :key="row.id">
                      <router-link class="persona-chat-row" :class="{ 'is-mine': row.mine }" :to="roleChatLocation">
                        <span class="persona-chat-meta">
                          <b data-no-i18n>{{ row.mine ? label("我", "Me", "私") : (row.name || selectedRoleTitle) }}</b>
                          <time>{{ chatTimeLabel(row.time) }}</time>
                        </span>
                        <span class="persona-chat-text" data-no-i18n>{{ row.text }}</span>
                      </router-link>
                    </li>
                  </ul>
                </v-card>
              </aside>
            </div>
          </div>
          <div v-else class="two-column">
            <v-card class="app-card glass-card section-card">
              <div class="section-title-row">
                <div>
                  <div class="section-title">角色配置</div>
                  <div class="section-note" data-no-i18n>{{ gateway.agentRoleId }}</div>
                </div>
              </div>
              <v-alert class="mt-3" type="info" variant="tonal">
                这条路由不会注入角色、计划或记忆；RabiRoute 只把消息来源、原文和回复 API 包装后投递给 Agent。
              </v-alert>
            </v-card>
            <v-card class="app-card glass-card section-card">
              <div class="section-title-row">
                <div>
                  <div class="section-title">默认消息包装</div>
                  <div class="section-note">消息命中后会直接进入 Agent，不读取角色文件。</div>
                </div>
              </div>
              <RrEmptyState compact icon="mdi-api"
                title="回复必须走 RabiRoute 回传 API"
                description="Agent 会看到来源、发送者、消息目标和 `/api/agent/send`，需要发回消息端的文本都应通过该 API 投递。" />
            </v-card>
          </div>
        </v-window-item>

        <v-window-item value="expression" eager>
          <div v-if="hasPersona" class="persona-tab-panel">
            <v-tabs v-model="expressionTab" color="secondary" density="compact" show-arrows aria-label="表达与语音">
              <v-tab value="text">文字表达</v-tab>
              <v-tab value="voice">语音</v-tab>
              <v-tab value="companion">陪伴模式</v-tab>
            </v-tabs>
            <v-window v-model="expressionTab" class="mt-4">
              <v-window-item value="text">
              <v-card class="app-card glass-card section-card">
                <div class="section-title-row">
                  <div>
                    <div class="section-title">语言风格</div>
                    <div class="section-note">查看角色的表达指引与外发消息校验规则。</div>
                  </div>
                  <v-chip size="small" variant="tonal" :color="gateway.languageStyle?.styleSkillUrl ? 'secondary' : undefined">{{ gateway.languageStyle?.styleSkillUrl ? "已配置" : "未配置" }}</v-chip>
                </div>
                <PersonaLanguageStylePreview
                  v-if="activePersonaPageTab === 'expression' && expressionTab === 'text'"
                  :role-id="store.selectedRoleId"
                  :saved-source="store.detail?.config.languageStyle?.styleSkillUrl || ''"
                  :draft-source="gateway.languageStyle?.styleSkillUrl || ''"
                />
                <v-text-field
                  class="mt-3"
                  :model-value="gateway.languageStyle?.styleSkillUrl || ''"
                  label="目标语言风格 Skill URL"
                  placeholder="file:///.../Skill 或 https://.../Skill"
                  hint="Skill 目录、SKILL.md 或 references/style-data.json；留空表示不校验。"
                  persistent-hint
                  clearable
                  @update:model-value="setLanguageStyleSkillUrl"
                />
              </v-card>
              </v-window-item>
              <v-window-item value="voice">
                <div class="expression-layout">
              <v-card class="app-card glass-card section-card persona-voice-card app-card--flat">
                <div class="persona-voice-identity">
                  <PersonaAvatar :role-id="gateway.agentRoleId || ''" :avatar-url="selectedRole?.avatarUrl" :size="52" />
                  <div class="persona-voice-name" data-no-i18n>
                    <strong>{{ selectedRoleTitle }}</strong>
                    <span>{{ roleDeviceLabel }}</span>
                  </div>
                </div>
                <div class="section-title-row">
                  <div>
                    <div class="section-title">角色语音</div>
                    <div class="section-note">TTS 模型、声线、语言与语速统一由该角色的 voice-profile.json 管理。</div>
                  </div>
                  <div class="persona-action-row">
                    <v-chip size="small" variant="tonal" :color="voiceProfileState.color">{{ voiceProfileState.label }}</v-chip>
                    <v-btn size="small" color="secondary" variant="tonal" prepend-icon="mdi-account-voice" to="/speech">测试角色 TTS</v-btn>
                  </div>
                </div>

                <dl class="persona-speech-facts">
                  <div>
                    <dt>声线状态</dt>
                    <dd :class="{ 'is-positive': voiceProfileState.color === 'success' }">{{ voiceProfileState.detail }}</dd>
                  </div>
                  <div>
                    <dt>TTS 模型</dt>
                    <dd class="is-mono" data-no-i18n>{{ voiceProfile?.defaultModel || "未配置" }}</dd>
                  </div>
                  <div>
                    <dt>语言</dt>
                    <dd>{{ voiceLanguageLabel }}</dd>
                  </div>
                  <div>
                    <dt>语速</dt>
                    <dd>{{ voiceProfile?.speed != null ? `${voiceProfile.speed}×` : "未配置" }}</dd>
                  </div>
                </dl>

                <div class="persona-speech-quote">
                  <span>发声说明 / 表达方式</span>
                  <p>{{ voiceProfile?.instructions || voiceProfile?.voiceStyleSummary || "尚未填写发声说明。" }}</p>
                </div>

                <div class="persona-file-row">
                  <v-icon class="persona-file-icon" size="20" aria-hidden="true">mdi-file-code-outline</v-icon>
                  <div class="persona-file-copy">
                    <span>voice-profile.json 路径</span>
                    <b data-no-i18n :title="voiceProfilePath">{{ voiceProfilePath }}</b>
                  </div>
                  <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" @click="copyVoiceProfilePath">复制路径</v-btn>
                </div>

                <v-alert v-if="voiceProfileError" class="mt-3" type="warning" variant="tonal" density="compact">{{ voiceProfileError }}</v-alert>
                <v-alert v-if="voiceProfileCopyResult" class="mt-3" type="info" variant="tonal" density="compact">{{ voiceProfileCopyResult }}</v-alert>

                <div class="persona-card-footer">
                  <div class="persona-action-row">
                    <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="voiceProfileRefreshing" @click="refreshVoiceProfile">刷新摘要</v-btn>
                    <v-btn size="small" variant="text" prepend-icon="mdi-account-edit-outline" @click="store.openConfigFile('role', '', store.selectedRoleId)">打开 persona.md</v-btn>
                  </div>
                  <p class="persona-card-hint">WebGUI 只读取安全摘要，不显示真实 voice ID 或 API key；改配置请直接编辑 voice-profile.json。</p>
                </div>
              </v-card>

              <v-card class="app-card glass-card section-card">
                <div class="section-title-row">
                  <div>
                    <div class="section-title">语音唤醒</div>
                    <div class="section-note">关键词归角色所有，绑定该角色的语音 Route 共用。</div>
                  </div>
                  <v-chip size="small" variant="tonal" :color="gateway.speechPushMode === 'keyword' ? 'success' : 'secondary'">{{ gateway.speechPushMode === "keyword" ? "关键词唤醒" : "热投递" }}</v-chip>
                </div>
                <v-combobox
                  :model-value="gateway.speechTriggerKeywords || []"
                  label="语音唤醒关键词"
                  multiple
                  chips
                  closable-chips
                  clearable
                  hint="输入关键词后按 Enter。空白、重复项和大小写匹配由配置层统一归一化。"
                  persistent-hint
                  @update:model-value="setSpeechTriggerKeywords"
                />
                <p v-if="gateway.speechPushMode === 'keyword' && !(gateway.speechTriggerKeywords || []).length" class="persona-card-hint mt-1 is-warning">当前关键词为空：转写会继续记录，但不会唤醒 Agent。建议至少加入角色名和常用称呼。</p>
                <p class="persona-card-hint mt-1">关闭 Route 的热投递后，只有 ASR 文本命中这里的关键词才提醒 Agent；所有 ASR 仍会持续记录。</p>
              </v-card>
                </div>
              </v-window-item>
              <v-window-item value="companion" eager>
                <PersonaCompanionActivity :key="store.sourceDeviceId + ':' + gateway.agentRoleId"
                  :role-id="gateway.agentRoleId || ''" :gateway-id="gateway.id"
                  :role-name="selectedRoleTitle" :avatar-url="selectedRole?.avatarUrl" :device="roleDeviceLabel"
                  @session-changed="petCompanionSession = $event" />
              </v-window-item>
            </v-window>
          </div>
        </v-window-item>

        <v-window-item value="avatar">
          <div class="persona-tab-panel">
            <PersonaDesktopPetPanel v-if="hasPersona && pluginCatalogStore.hasActivePlugin('io.rabiroute.manager.desktop-pet')" :key="store.sourceDeviceId + ':' + gateway.agentRoleId"
              :persona-id="gateway.agentRoleId || ''" :avatar-url="selectedRole?.avatarUrl" :companion-session="petCompanionSession" />
          </div>
        </v-window-item>

        <v-window-item value="skills">
          <div v-if="hasPersona && activePersonaPageTab === 'skills'" class="persona-tab-panel">
            <RoleSkillBrowser :role-id="gateway.agentRoleId || ''" />
          </div>
        </v-window-item>

        <v-window-item value="shortcuts">
          <div v-if="hasPersona && activePersonaPageTab === 'shortcuts'" class="persona-tab-panel">
            <RoleShortcutBrowser :key="gateway.agentRoleId" :role-id="gateway.agentRoleId || ''" :english="isEnglish" />
          </div>
        </v-window-item>

        <v-window-item value="automation">
          <div class="persona-tab-panel">

      <v-card v-if="!hasPersona" class="app-card glass-card section-card">
        <div class="section-title-row">
          <div>
            <div class="section-title">默认消息规则</div>
            <div class="section-note">无角色模式按已启用消息入口生成默认命中规则。</div>
          </div>
          <v-chip color="secondary" variant="tonal">入口默认</v-chip>
        </div>
        <div class="rule-list">
          <div v-for="rule in rules" :key="rule.id" class="rule-card">
            <div class="font-weight-bold text-primary" data-no-i18n>{{ rule.name }}</div>
            <div class="section-note">{{ routeKindSummary(rule) }}</div>
          </div>
        </div>
      </v-card>

      <v-card v-if="hasPersona" class="app-card glass-card section-card automation-workspace app-card--flat">
        <v-tabs v-model="automationWorkspaceTab" class="automation-tabs" color="secondary" grow>
          <v-tab value="messages" prepend-icon="mdi-message-processing-outline">消息规则</v-tab>
          <v-tab value="hooks" prepend-icon="mdi-robot-outline">Agent 规则</v-tab>
        </v-tabs>

        <v-window v-model="automationWorkspaceTab" class="automation-window">
          <v-window-item value="messages">
            <div class="automation-rule-layout" :class="{ 'automation-rule-layout-empty': !automations.length }">
              <AutomationEndpointNav v-model="selectedAutomationEndpoint" :counts="automationEndpointCounts"
                :configured="automationTriggerKeys" :additional="extraAutomationEndpoints"
                :requested-endpoint="typeof route.query.endpoint === 'string' ? route.query.endpoint : undefined" />
              <section class="automation-rule-content" :aria-label="selectedAutomationEndpointTitle">
                <div class="automation-toolbar">
                  <strong>{{ selectedAutomationEndpointTitle }}</strong>
                  <div class="d-flex flex-wrap ga-2">
                    <v-btn v-if="selectedAutomationEndpoint !== 'schedule' && automationRoute" variant="text" @click="automationTestOpen = true">试算规则</v-btn>
                    <v-btn v-if="selectedAutomationEndpoint !== 'schedule'" variant="text" prepend-icon="mdi-file-document-outline"
                      :disabled="!store.ready" @click="openMessageTemplateSettings">{{ t('消息模板设置') }}</v-btn>
                    <v-btn v-if="canCreateAutomationForEndpoint" color="secondary" variant="tonal" prepend-icon="mdi-plus" @click="openAutomationCreation">{{ selectedAutomationEndpoint === 'schedule' ? '新增定时任务' : '新增消息规则' }}</v-btn>
                  </div>
                </div>

                <v-autocomplete v-if="linkedAutomationRoutes.length > 1" :model-value="automationRoute?.id"
                  :items="linkedAutomationRoutes" :item-title="configNameFor" item-value="id"
                  label="Route" density="compact" hide-details class="mb-3"
                  @update:model-value="value => automationRouteId = value || ''" />
                <AutomationRuleTest v-if="automationTestOpen" v-model="automationTestOpen" :routes="linkedAutomationRoutes"
                  :route-id="automationRoute?.id" :endpoint="selectedAutomationEndpoint" :rules="automations" />
                <AutomationEndpointSettings v-if="automationRoute && configurableAutomationEndpoint"
                  :key="`${automationRoute.id}:${configurableAutomationEndpoint.value}`"
                  :gateway="automationRoute" :endpoint="configurableAutomationEndpoint.value"
                  :expanded="automationSettingsExpanded" auto-apply @route-saved="store.refreshLinkedRoutes" />
                <RrEmptyState v-if="visibleAutomations.length === 0" compact icon="mdi-robot-outline"
                  :title="automations.length ? '此类型还没有规则' : '还没有消息规则'" />
                <TransitionGroup v-else name="rr-list" tag="div" class="automation-card-grid">
                  <button v-for="rule in visibleAutomations" :key="rule.id" type="button"
                    class="automation-card"
                    :class="{ disabled: !automationEnabled(rule), warning: visibleRuleWarnings.get(rule.id) }"
                    :title="automationCardTooltip(rule)" @click="openAutomation(rule.id)">
                    <span class="automation-card-topline">
                      <strong data-no-i18n>{{ rule.name || rule.id }}</strong>
                      <RrStatusBadge size="small" :label="automationActionLabel(rule)" :tone="automationActionTone(rule)" />
                    </span>
                    <span class="automation-card-bottomline">
                      <span class="automation-card-source">
                        <template v-if="automationConversations.get(rule.id)">
                          <QqAvatar :id="automationConversations.get(rule.id)?.id" :kind="automationConversations.get(rule.id)?.kind" :name="automationConversations.get(rule.id)?.name" :size="28" />
                          <span class="automation-card-conversation-label">
                            <strong data-no-i18n>{{ automationConversations.get(rule.id)?.name }}</strong>
                            <span>{{ automationSourceSummary(rule) }}</span>
                          </span>
                        </template>
                        <template v-else>
                          <v-icon size="15" :icon="resolveRuleEndpointInfo(rule).icon" :color="resolveRuleEndpointInfo(rule).color" class="mr-1" />
                          {{ automationSourceSummary(rule) }}
                        </template>
                      </span>
                    </span>
                    <span v-if="visibleRuleWarnings.get(rule.id)" class="automation-card-reason">
                      <v-icon size="16" aria-hidden="true">mdi-alert-circle-outline</v-icon>
                      {{ visibleRuleWarnings.get(rule.id) }}
                    </span>
                  </button>
                </TransitionGroup>
              </section>
            </div>
          </v-window-item>
          <v-window-item value="hooks">
            <PersonaAgentHooks @dismiss-link="dismissHookLink" :initial-agent="linkedHookAgent" :key="`${store.sourceDeviceId}:${gateway.agentRoleId}`" :model-value="gateway.codexHooks" :gateways="linkedAutomationRoutes" :gateway="gateway"
              :message-rules="automations" :qq-directories="automationQqDirectories" @update:model-value="setAgentHooks" />
          </v-window-item>
        </v-window>
      </v-card>

      <div>
        <v-btn variant="text" prepend-icon="mdi-code-braces" @click="templateVariablesDialog = true">可用模板变量</v-btn>
      </div>

          </div>
        </v-window-item>
      </v-window>
    </template>

    <v-dialog v-model="messageTemplateSettingsOpen" max-width="620" scrollable aria-labelledby="message-template-settings-title">
      <v-card class="app-card">
        <v-card-title id="message-template-settings-title">{{ t('消息模板设置') }}</v-card-title>
        <v-card-text>
          <p class="section-note mb-4">{{ t('当前角色的消息规则未填写投递补充时，使用此模板。留空则只发送基础消息。') }}</p>
          <v-textarea v-model="defaultMessageTemplateDraft" :label="t('默认消息模板')"
            variant="outlined" rows="6" :hint="t('模板中用 `{变量名}` 引用。')" persistent-hint />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="messageTemplateSettingsOpen = false">{{ t('取消') }}</v-btn>
          <v-btn color="secondary" variant="tonal" :disabled="!store.ready" @click="confirmMessageTemplateSettings">{{ t('保存') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="templateVariablesDialog" max-width="760" scrollable aria-labelledby="template-variables-title">
      <v-card>
        <v-card-title id="template-variables-title">可用模板变量</v-card-title>
        <v-card-text>
          <div class="section-note mb-4">模板中用 `{变量名}` 引用。</div>
          <div class="template-vars">
            <div v-for="item in templateVars" :key="item.name" class="template-var">
              <code>{ {{ item.name }} }</code>
              <span>{{ item.description }}</span>
            </div>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="templateVariablesDialog = false">关闭</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="automationCreationDialog" max-width="480"
      :aria-label="t(automationCreationEndpoint === 'schedule' ? '新增定时任务' : '新增消息规则')">
      <v-card class="app-card">
        <v-card-title>{{ t(automationCreationEndpoint === 'schedule' ? '新增定时任务' : '新增消息规则') }}</v-card-title>
        <v-card-text v-if="!choosingCreationTemplate" class="d-grid">
          <v-btn block variant="tonal" color="secondary" prepend-icon="mdi-file-document-outline" class="mb-2"
            @click="chooseCreationTemplate">{{ t('通过模板创建') }}</v-btn>
          <v-btn block variant="outlined" prepend-icon="mdi-pencil-outline"
            @click="beginAutomationPreview()">{{ t('手动创建') }}</v-btn>
        </v-card-text>
        <v-card-text v-else>
          <v-autocomplete v-model="creationTemplateId" :items="automationTemplateChoices" :label="t('选择投递模板')"
            :loading="automationTemplateLoading" density="compact" variant="outlined" hide-details>
            <template #item="{ props: itemProps, item }">
              <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
            </template>
            <template v-if="automationTemplateCursor" #append-item>
              <v-btn variant="text" :disabled="automationTemplateLoading"
                @click.stop="refreshAutomationTemplates(automationTemplateCursor || undefined)">{{ t('更多模板') }}</v-btn>
            </template>
          </v-autocomplete>
          <v-alert v-if="automationTemplateError" type="warning" variant="tonal" density="compact" class="mt-2">{{ automationTemplateError }}</v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="automationCreationDialog = false">{{ t('取消') }}</v-btn>
          <v-btn v-if="choosingCreationTemplate" color="primary" :disabled="!creationTemplateId || automationTemplateLoading"
            @click="previewFromTemplate">{{ t('预览模板') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="automationDialog" max-width="1200" class="editor-dialog"
      :aria-label="t(automationPreview ? '规则预览' : '自动化规则')">
      <v-card v-if="activeAutomation && gateway" class="app-card editor-dialog-card automation-editor">
        <v-card-title class="automation-editor-head">
          <div>
            <div class="section-title">{{ t(automationPreview ? '规则预览' : '自动化规则') }}</div>
            <div v-if="!automationPreview" class="section-note" data-no-i18n>{{ gateway.agentRoleId }} · {{ activeAutomation.id }}</div>
          </div>
          <div class="rule-dialog-actions">
            <v-switch
              :model-value="automationEnabled(activeAutomation)"
              label="启用"
              color="success"
              inset
              hide-details
              @update:model-value="value => patchAutomation({ enabled: Boolean(value) })">
              <template #append><AutomationParameterHelp text="开启后，符合条件的事件会运行这条规则。关闭后仍保留设置。" /></template>
            </v-switch>
            <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="automationDialog = false" />
          </div>
        </v-card-title>

        <v-card-text>
          <div class="automation-rule-layout automation-editor-layout">
            <div>
              <AutomationEndpointNav v-model="selectedEndpoint" :options="automationTriggerChoices" :auto-select="false" />
              <v-btn :to="automationConnectionsLocation" size="small" variant="text" class="mt-2" prepend-icon="mdi-plus" @click="automationDialog = false">{{ t('前往消息连接器') }}</v-btn>
            </div>
            <div class="automation-rule-content">
              <v-alert v-if="!automationTriggerKeys.includes(selectedEndpoint)" type="warning" variant="tonal" density="compact" class="mb-4">
                {{ t(automationRecordingError ? '暂时无法核对记录来源配置。' : '原触发来源尚未配置，请检查对应的连接或记录设置。') }}
              </v-alert>
              <v-alert v-if="automationDiagnostics(activeAutomation).length" type="warning" variant="tonal" density="compact" class="mb-4">
                <div v-for="issue in automationDiagnostics(activeAutomation)" :key="issue">{{ issue }}</div>
              </v-alert>

              <div class="automation-editor-section identity-section">
                <div class="automation-editor-section-body">
                  <v-text-field
                    :model-value="activeAutomation.name"
                    label="规则名称"
                    @update:model-value="value => patchAutomation({ name: String(value || '') })"
                  >
                    <template #append-inner><AutomationParameterHelp text="在自动化列表和试算结果中用此名称识别规则。" /></template>
                  </v-text-field>
                </div>
              </div>

              <div class="automation-editor-section">
                <div class="automation-editor-section-body">
                  <div class="automation-section-heading">
                    <strong>{{ selectedEndpoint === 'schedule' ? '定时任务' : '触发条件' }}</strong>
                  </div>

                  <!-- 米家 / Xiaomi Home -->
                  <template v-if="selectedEndpoint === 'xiaomiHome'">
                    <div class="form-grid mt-2">
                      <div class="full-span d-flex align-center justify-space-between mb-1">
                        <span class="text-caption text-medium-emphasis">从 Home Assistant 接入的米家设备中选择触发实体</span>
                        <v-btn
                          size="x-small"
                          variant="text"
                          color="primary"
                          :loading="loadingXiaomiResources"
                          prepend-icon="mdi-refresh"
                          @click="loadXiaomiResources"
                        >
                          刷新设备列表
                        </v-btn>
                      </div>
                      <!-- 手动输入模式 -->
                      <template v-if="manualEntityInputMode">
                        <div class="full-span d-flex align-center ga-2">
                          <v-text-field
                            :model-value="selectedXiaomiEntityId"
                            label="触发实体 ID"
                            placeholder="输入实体 ID（如 event.chuangmi_cn_...）"
                            density="compact"
                            variant="outlined"
                            hide-details
                            class="flex-grow-1"
                            @update:model-value="val => patchAutomationMessageTrigger({ targetEntityId: String(val || ''), regex: String(val || '') })"
                          >
                            <template #append-inner><AutomationParameterHelp text="只匹配这个设备或传感器的事件。" /></template>
                          </v-text-field>
                          <v-btn
                            size="small"
                            variant="tonal"
                            color="secondary"
                            prepend-icon="mdi-format-list-bulleted-type"
                            @click="manualEntityInputMode = false"
                          >
                            选择列表
                          </v-btn>
                        </div>
                      </template>

                      <!-- 二级级联选择菜单模式 -->
                      <template v-else>
                        <div class="full-span xiaomi-cascader-wrapper">
                          <v-menu
                            v-model="cascaderMenuOpen"
                            :close-on-content-click="false"
                            location="bottom start"
                            offset="4"
                          >
                            <template #activator="{ props: menuProps }">
                              <div
                                v-bind="menuProps"
                                class="xiaomi-cascader-trigger"
                                :class="{ active: cascaderMenuOpen, 'has-value': !!selectedEntityInfo }"
                              >
                                <div class="xiaomi-cascader-trigger-content">
                                  <template v-if="selectedEntityInfo && selectedXiaomiEntityId">
                                    <v-chip
                                      size="x-small"
                                      color="primary"
                                      variant="tonal"
                                      :prepend-icon="selectedEntityInfo.deviceIcon"
                                      class="mr-1"
                                    >
                                      {{ selectedEntityInfo.deviceName }}
                                    </v-chip>
                                    <span class="cascader-trigger-entity">
                                      <v-icon size="15" class="mr-1">{{ selectedEntityInfo.entityIcon }}</v-icon>
                                      {{ selectedEntityInfo.cleanName }}
                                    </span>
                                    <span class="cascader-trigger-id">({{ selectedEntityInfo.entityId }})</span>
                                  </template>
                                  <template v-else>
                                    <span class="xiaomi-cascader-placeholder">点击选择米家设备及其触发事件 / 实体...</span>
                                  </template>
                                </div>
                                <div class="xiaomi-cascader-trigger-actions">
                                  <v-icon
                                    v-if="selectedEntityInfo && selectedXiaomiEntityId"
                                    size="16"
                                    icon="mdi-close-circle"
                                    class="cascader-clear-btn mr-1"
                                    title="清除选择"
                                    @click="clearXiaomiEntity"
                                  />
                                  <v-icon size="18" icon="mdi-chevron-down" class="cascader-arrow-btn" />
                                </div>
                              </div>
                            </template>

                            <!-- 二级级联下拉面板 -->
                            <div class="xiaomi-cascader-menu">
                              <!-- 顶部工具栏：搜索与输入切换 -->
                              <div class="xiaomi-cascader-toolbar">
                                <v-icon size="16" icon="mdi-magnify" class="text-medium-emphasis mr-1" />
                                <input
                                  v-model="entitySearchQuery"
                                  type="text"
                                  placeholder="搜索设备或事件名称..."
                                  class="cascader-search-input"
                                  @keydown.stop
                                />
                                <v-icon
                                  v-if="entitySearchQuery"
                                  size="14"
                                  icon="mdi-close"
                                  class="cursor-pointer text-medium-emphasis mr-2"
                                  @click="entitySearchQuery = ''"
                                />
                                <v-btn
                                  size="x-small"
                                  variant="text"
                                  color="secondary"
                                  prepend-icon="mdi-keyboard-outline"
                                  @click="manualEntityInputMode = true; cascaderMenuOpen = false"
                                >
                                  手动输入
                                </v-btn>
                              </div>

                              <!-- 级联双栏主体 -->
                              <div class="xiaomi-cascader-body">
                                <!-- 左栏：设备列表（一级） -->
                                <div class="xiaomi-cascader-device-list">
                                  <div
                                    v-if="filteredXiaomiDeviceGroups.length === 0"
                                    class="pa-4 text-caption text-medium-emphasis text-center"
                                  >
                                    没有匹配的米家设备
                                  </div>
                                  <div
                                    v-for="dev in filteredXiaomiDeviceGroups"
                                    :key="dev.key"
                                    class="xiaomi-cascader-device-item"
                                    :class="{ active: activeDeviceGroup?.key === dev.key }"
                                    @mouseenter="currentHoveredDeviceKey = dev.key"
                                    @click="currentHoveredDeviceKey = dev.key"
                                  >
                                    <v-icon size="18" :icon="dev.icon" class="device-icon" />
                                    <span class="cascader-device-name" :title="dev.name">{{ dev.name }}</span>
                                    <span class="cascader-device-count">{{ dev.entities.length }}</span>
                                    <v-icon size="16" icon="mdi-chevron-right" class="cascader-device-arrow" />
                                  </div>
                                </div>

                                <!-- 右栏：事件/实体列表（二级） -->
                                <div class="xiaomi-cascader-event-list">
                                  <template v-if="activeDeviceGroup">
                                    <div class="xiaomi-cascader-event-header">
                                      <v-icon size="16" :icon="activeDeviceGroup.icon" />
                                      <strong>{{ activeDeviceGroup.name }}</strong>
                                      <span class="text-caption text-medium-emphasis">（{{ activeDeviceGroup.entities.length }} 个可用实体）</span>
                                    </div>
                                    <div
                                      v-for="ent in activeDeviceGroup.entities"
                                      :key="ent.entityId"
                                      class="xiaomi-cascader-event-item"
                                      :class="{ selected: selectedXiaomiEntityId === ent.entityId }"
                                      @click="selectXiaomiEntity(ent)"
                                    >
                                      <v-icon size="18" :icon="ent.icon" class="event-icon" />
                                      <div class="cascader-event-info">
                                        <span class="cascader-event-title">{{ ent.cleanName }}</span>
                                        <span class="cascader-event-id">{{ ent.entityId }}</span>
                                      </div>
                                      <v-icon
                                        v-if="selectedXiaomiEntityId === ent.entityId"
                                        size="16"
                                        icon="mdi-check"
                                        color="primary"
                                        class="ml-auto"
                                      />
                                    </div>
                                  </template>
                                  <div v-else class="pa-6 text-caption text-medium-emphasis text-center">
                                    请在左侧选择设备
                                  </div>
                                </div>
                              </div>
                            </div>
                          </v-menu>
                        </div>
                      </template>
                      <div class="full-span d-flex align-center justify-space-between mt-2 flex-wrap ga-2">
                        <v-btn
                          size="small"
                          variant="tonal"
                          color="secondary"
                          prepend-icon="mdi-folder-play-outline"
                          :loading="openingRecordingsFolder"
                          @click="openRecordingsFolder"
                        >
                          打开录像文件夹
                        </v-btn>
                      </div>
                      <v-alert v-if="recordingsFolderError" type="error" variant="tonal" density="compact" class="mt-2">{{ recordingsFolderError }}</v-alert>
                    </div>
                  </template>

                  <!-- 定时任务 (schedule) -->
                  <template v-else-if="selectedEndpoint === 'schedule'">
                    <v-autocomplete
                      v-if="activeAutomation.action.type !== 'run_workflow'"
                      class="mt-2"
                      :model-value="activeAutomation.sourceRouteIds || []"
                      :items="automationSourceRouteOptions"
                      label="执行路由"
                      hide-details
                      multiple
                      chips
                      clearable
                      density="compact"
                      variant="outlined"
                      @update:model-value="value => patchAutomation({ sourceRouteIds: Array.isArray(value) ? value.map(String) : [] })"
                    >
                      <template #append-inner><AutomationParameterHelp text="留空时适用于角色的全部路线。可选择具体路线，限定任务在哪里运行。" /></template>
                    </v-autocomplete>
                    <div class="form-grid mt-2">
                      <v-autocomplete
                        :model-value="activeScheduleTrigger?.schedule?.type || 'interval'"
                        :items="scheduleTypeOptions"
                        label="时间类型"
                        density="compact"
                        variant="outlined"
                        @update:model-value="value => setAutomationScheduleType(String(value || 'interval'))"
                      >
                        <template #append-inner><AutomationParameterHelp text="选择按间隔、每天定点或指定日期运行。" /></template>
                      </v-autocomplete>
                      <template v-if="activeScheduleTrigger?.schedule?.type === 'interval'">
                        <v-text-field
                          :model-value="activeScheduleTrigger?.schedule?.intervalSeconds || 900"
                          type="number"
                          min="1"
                          step="1"
                          label="间隔秒数"
                          density="compact"
                          variant="outlined"
                          @update:model-value="value => patchAutomationSchedule({ intervalSeconds: Number(value || 900) })"
                        >
                          <template #append-inner><AutomationParameterHelp text="相邻两次定时触发之间的间隔。" /></template>
                        </v-text-field>
                        <v-text-field
                          :model-value="activeScheduleTrigger?.schedule?.windowStartTime || ''"
                          label="每天从几点开始（可选）"
                          placeholder="09:30"
                          density="compact"
                          variant="outlined"
                          @update:model-value="value => patchAutomationSchedule({ windowStartTime: String(value || '') })"
                        >
                          <template #append-inner><AutomationParameterHelp text="可将重复触发限制在每天这个时间之后。" /></template>
                        </v-text-field>
                        <v-text-field
                          :model-value="activeScheduleTrigger?.schedule?.windowEndTime || ''"
                          label="每天到几点结束（可选）"
                          placeholder="19:00"
                          density="compact"
                          variant="outlined"
                          @update:model-value="value => patchAutomationSchedule({ windowEndTime: String(value || '') })"
                        >
                          <template #append-inner><AutomationParameterHelp text="可将重复触发限制在每天这个时间之前。" /></template>
                        </v-text-field>
                      </template>
                      <div v-else-if="activeScheduleTrigger?.schedule?.type === 'daily_time'" class="persona-daily-times">
                        <p class="text-caption text-medium-emphasis">同一条规则会在每天的这些时间运行，共用启停开关。</p>
                        <div v-for="(time, index) in dailyAutomationTimes()" :key="index" class="persona-daily-time">
                          <v-text-field
                            :model-value="time"
                            :label="`${translateText('执行时间点')} ${index + 1}`"
                            placeholder="10:00"
                            density="compact"
                            variant="outlined"
                            :disabled="store.saving"
                            :error-messages="normalizeDailyScheduleTimes({ timeOfDay: time }) ? [] : [translateText('请输入有效时间（HH:mm 或 HH:mm:ss）。')]"
                            @update:model-value="value => updateDailyAutomationTime(index, value)"
                          >
                            <template #append-inner><AutomationParameterHelp text="同一天可以设置多个执行时间。" /></template>
                          </v-text-field>
                          <v-btn variant="text" size="small" :disabled="store.saving || dailyAutomationTimes().length <= 1" @click="removeDailyAutomationTime(index)">移除时间点</v-btn>
                        </div>
                        <v-btn variant="text" size="small" :disabled="store.saving" @click="updateDailyAutomationTimes([...dailyAutomationTimes(), ''])">添加时间点</v-btn>
                      </div>
                      <v-text-field
                        v-else
                        :model-value="activeScheduleTrigger?.schedule?.onceAt || ''"
                        type="datetime-local"
                        label="执行日期和时间"
                        density="compact"
                        variant="outlined"
                        @update:model-value="value => patchAutomationSchedule({ onceAt: String(value || '') })"
                      >
                        <template #append-inner><AutomationParameterHelp text="任务执行一次的日期和时间。" /></template>
                      </v-text-field>
                    </div>

                  </template>

                  <AutomationMessageFilters
                    v-else-if="activeMessageTrigger"
                    :key="activeAutomation.id + '::' + selectedEndpoint"
                    :endpoint="selectedEndpoint"
                    :trigger="activeMessageTrigger"
                    :qq-groups="automationGroupChoices"
                    :qq-contacts="automationPrivateChoices"
                    :qq-loading="automationQqLoading"
                    @patch="patchAutomationMessageTrigger"
                  />
                </div>
              </div>

              <div class="automation-editor-section">
                <div class="automation-editor-section-body">
                  <div class="automation-section-heading">
                    <strong>触发后做什么</strong>

                  </div>
                  <v-autocomplete
                    :model-value="activeAutomation.action.type"
                    :items="automationActionChoices"
                    :label="t('类型')"
                    density="compact"
                    variant="outlined"
                    hide-details
                    @update:model-value="selectAutomationAction"
                  >
                    <template #append-inner><AutomationParameterHelp text="选择这条规则触发后执行的动作。" /></template>
                    <template #item="{ props: itemProps, item }">
                      <v-list-item v-bind="itemProps" :prepend-icon="item.raw.icon" />
                    </template>
                    <template #selection="{ item }">
                      <v-icon :icon="item.raw.icon" size="18" class="mr-2" />{{ item.title }}
                    </template>
                  </v-autocomplete>

                  <template v-if="activeAutomation.action.type === 'deliver_agent'">
                    <v-autocomplete
                      class="mt-4"
                      :model-value="selectedAutomationTemplateId || null"
                      :items="automationTemplateChoices"
                      :label="t('任务模板（可选）')"
                      :loading="automationTemplateLoading"
                      density="compact" variant="outlined" hide-details
                      @update:menu="openAutomationTemplateMenu"
                      @update:model-value="selectAutomationTaskTemplate"
                    >
                      <template #item="{ props: itemProps, item }">
                        <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
                      </template>
                      <template v-if="automationTemplateCursor || automationTemplateError" #append-item>
                        <v-btn v-if="automationTemplateError" variant="text" :disabled="automationTemplateLoading" @click.stop="refreshAutomationTemplates()">{{ t('重试') }}</v-btn>
                        <v-btn v-else variant="text" :disabled="automationTemplateLoading" @click.stop="refreshAutomationTemplates(automationTemplateCursor || undefined)">{{ t('更多模板') }}</v-btn>
                      </template>
                    </v-autocomplete>
                    <v-alert v-if="automationTemplateError" type="warning" variant="tonal" density="compact" class="mt-2">{{ automationTemplateError }}</v-alert>
                    <AutomationAgentTarget v-if="gateway" :gateway="gateway" :model-value="activeAutomation.action.target" :primary-routes="automationPrimaryRoutes"
                      :routes="linkedAutomationRoutes" :settings-location="automationConnectionsLocation" @open-settings="automationDialog = false"
                      @update:model-value="target => patchAutomationAction({ target })" />
                    <p v-if="automationDsBotIncomplete" class="text-error text-caption mt-2">{{ t('请先完成 DSBot 目标选择。') }}</p>
                    <div v-if="activeAutomation.trigger.type === 'message'" class="mt-4">
                      <v-switch
                        :model-value="automationRecentMessageLimit > 0"
                        label="携带最近消息"
                        color="secondary"
                        hide-details
                        @update:model-value="value => setAutomationRecentMessageLimit(value ? DEFAULT_RECENT_MESSAGE_LIMIT : 0)"
                      >
                        <template #append><AutomationParameterHelp text="把同一聊天的近期上下文附给目标 Agent。" /></template>
                      </v-switch>
                      <SpeechParameterSlider
                        v-if="automationRecentMessageLimit > 0"
                        label="最近消息条数"
                        :min="1"
                        :max="MAX_RECENT_MESSAGE_LIMIT"
                        :step="1"
                        suffix="条"
                        :model-value="automationRecentMessageLimit"
                        @update:model-value="setAutomationRecentMessageLimit">
                        <template #label-end><AutomationParameterHelp text="限制该规则附带的近期消息条数。完整聊天记录仍会保留。" /></template>
                      </SpeechParameterSlider>
                    </div>
                    <v-autocomplete
                      v-if="activeAutomation.trigger.type === 'schedule'"
                      class="mt-4"
                      :model-value="activeScheduleTrigger?.schedule?.skipWhenAgentBusy === undefined ? 'inherit' : activeScheduleTrigger.schedule.skipWhenAgentBusy ? 'skip' : 'deliver'"
                      :items="[{ title: '正常投递', value: 'deliver' }, { title: '本机 Codex 正在工作时跳过本次任务', value: 'skip' }, { title: '沿用各路由的原有设置', value: 'inherit' }]"
                      label="Agent 忙时策略"
                      hint="只影响本条定时任务。本机 Codex 可检查忙碌状态；远端和其他处理端正常投递。旧任务可沿用各路由原有设置。"
                      persistent-hint
                      density="compact"
                      variant="outlined"
                      @update:model-value="value => patchAutomationSchedule({ skipWhenAgentBusy: value === 'inherit' ? undefined : value === 'skip' })"
                    >
                      <template #append-inner><AutomationParameterHelp text="选择定时触发遇到 Agent 正在工作时按规则执行或跳过。" /></template>
                    </v-autocomplete>
                    <v-textarea
                      v-if="activeAutomation.trigger.type === 'schedule'"
                      class="mt-4"
                      :model-value="activeAutomation.action.message"
                      label="到时间后交给 Agent 的任务"
                      placeholder="例如：检查今天仍未完成的计划，并只报告新增阻塞。"
                      rows="4"
                      auto-grow
                      @update:model-value="value => patchAutomationAction({ message: String(value || '') })"
                    >
                      <template #append-inner><AutomationParameterHelp text="定时触发时发送给 Agent 的任务正文。" /></template>
                    </v-textarea>
                    <v-textarea
                      class="mt-4"
                      :model-value="activeAutomation.action.template"
                      :label="activeAutomation.trigger.type === 'message' ? '给 Agent 的附加说明（可选）' : '额外处理要求（可选）'"
                      placeholder="RabiRoute 已经附带消息来源、原文、人格路径和必要上下文；这里只写额外判断要求。"
                      rows="7"
                      auto-grow
                      spellcheck="false"
                      @update:model-value="value => patchAutomationAction({ template: String(value || '') })"
                    >
                      <template #append-inner><AutomationParameterHelp text="在发送给 Agent 的正文后附加处理要求。" /></template>
                    </v-textarea>
                    <div v-if="!automationPreview && editingAutomationTemplateName" class="d-flex flex-wrap align-center ga-2">
                      <v-text-field v-model="automationTemplateName" :label="t('模板名称')" density="compact" hide-details
                        class="flex-grow-1" @keydown.enter.prevent="saveCustomAutomationTemplate" >
                        <template #append-inner><AutomationParameterHelp text="保存为模板后，可在其他规则里选择此名称复用设置。" /></template>
                      </v-text-field>
                      <v-btn variant="text" @click="editingAutomationTemplateName = false">{{ t('取消') }}</v-btn>
                      <v-btn color="secondary" variant="tonal" :disabled="!automationTemplateName.trim()" @click="saveCustomAutomationTemplate">{{ t('保存模板') }}</v-btn>
                      <v-btn v-if="selectedCustomAutomationTemplate" color="error" variant="text" @click="removeCustomAutomationTemplate">{{ t('删除模板') }}</v-btn>
                    </div>
                    <v-btn v-else-if="!automationPreview" variant="text" color="secondary" prepend-icon="mdi-content-save-outline" @click="editAutomationTemplateName">
                      {{ t(selectedCustomAutomationTemplate ? '更新自定义模板' : '另存为自定义模板') }}
                    </v-btn>
                  </template>

                  <AutomationWorkflowPicker
                    v-else-if="activeAutomation.action.type === 'run_workflow'"
                    :project-id="activeAutomation.action.projectId"
                    :canvas-id="activeAutomation.action.canvasId"
                    @update:target="target => patchAutomationAction(target)"
                  />
                  <template v-else-if="activeAutomation.action.type === 'run_script'">
                    <v-alert type="warning" variant="tonal" density="compact" class="mt-4 mb-4">
                      脚本只能来自当前人格的 <code>scripts/</code> 目录，支持 .cmd、.bat 和 .py。不会执行任意命令文本，也不会把 Manager 中的 token 和密码传给脚本。
                    </v-alert>
                    <div class="form-grid">
                      <v-text-field
                        :model-value="activeAutomation.action.scriptPath"
                        label="脚本相对路径"
                        placeholder="daily-check.py 或 scripts/daily-check.py"
                        @update:model-value="value => patchAutomationAction({ scriptPath: String(value || '') })"
                      >
                        <template #append-inner><AutomationParameterHelp text="从此路线配置的工作目录定位要运行的脚本。" /></template>
                      </v-text-field>
                      <v-text-field
                        :model-value="activeAutomation.action.timeoutSeconds"
                        type="number"
                        min="5"
                        max="3600"
                        label="最长运行秒数"
                        @update:model-value="value => patchAutomationAction({ timeoutSeconds: Number(value || 300) })"
                      >
                        <template #append-inner><AutomationParameterHelp text="脚本超过此时长时结束本次运行。" /></template>
                      </v-text-field>
                      <v-textarea
                        class="full-span"
                        :model-value="scriptArgumentsText(activeAutomation)"
                        label="脚本参数（每行一个）"
                        rows="3"
                        @update:model-value="setScriptArguments"
                      >
                        <template #append-inner><AutomationParameterHelp text="每行作为一个独立参数传给脚本。" /></template>
                      </v-textarea>
                    </div>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </v-card-text>

        <v-card-actions class="px-6 pb-5">
          <v-btn
            v-if="!automationPreview"
            color="error"
            variant="text"
            @click="removeActiveAutomation()"
          >删除规则</v-btn>
          <v-spacer />
          <span v-if="automationDeliveryIncomplete" class="text-caption mr-2">{{ t('请选择可用的投递目标') }}</span>
          <v-btn variant="text" @click="automationDialog = false">{{ t('取消') }}</v-btn>
          <v-btn color="primary" :disabled="!store.ready || automationTemplateLoading || automationDraftIncomplete"
            @click="confirmAutomation">{{ t(automationPreview ? '新建' : '确定') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </fieldset>
</template>

<style scoped>
.persona-daily-times { display: grid; gap: 8px; min-width: 0; }
.persona-daily-time { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
.persona-daily-time > .v-input { flex: 1; min-width: 0; }
.automation-card-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,316px),1fr)); gap:12px; }
.automation-card {
  justify-content:flex-start;
  gap:10px;
  padding:14px;
  border:1px solid var(--rr-border);
  border-radius:var(--rr-radius-m);
  background:var(--rr-surface);
  box-shadow:none;
}
.automation-card:hover { transform:none; border-color:var(--rr-accent-border); box-shadow:none; }
.automation-card-topline strong { font-size:15px; }
.automation-card-reason {
  display:flex; align-items:baseline; gap:6px; padding:8px 10px; margin-top:auto;
  font-size:13px; line-height:1.55; overflow-wrap:anywhere; border-radius:var(--rr-radius-s);
  color:var(--rr-warning-text); background:var(--rr-warning-surface);
}
.automation-card-source { display: flex; align-items: center; gap: 8px; min-width: 0; }
.automation-card-conversation-label { display: grid; gap: 2px; min-width: 0; }
.automation-card-conversation-label > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.persona-page-toolbar {
  display: flex;
  flex: 1 1 100%;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

.persona-config-shell {
  grid-template-columns: minmax(0, 1fr);
}

.persona-page-tabs {
  flex: 1;
  min-width: 0;
}

.persona-page-actions {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.persona-page-tabs :deep(.v-tab) {
  text-transform: none;
  letter-spacing: normal;
}

.persona-page-window,
.persona-page-window :deep(.v-window__container) {
  overflow: visible;
}

.persona-tab-panel {
  display: grid;
  gap: 18px;
  min-width: 0;
}

.persona-overview {
  display: grid;
  gap: 18px;
  min-width: 0;
  container-type: inline-size;
}

.persona-hero-card {
  display: grid;
  gap: 18px;
  min-width: 0;
  background: var(--rr-surface);
}

.persona-hero-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  flex-wrap: wrap;
}

.persona-hero-identity {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

.persona-hero-name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.persona-device {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-block: 5px 1px;
  color: var(--rr-muted);
  font-size: 13px;
}
.persona-hero-name h2 {
  color: var(--rr-heading);
  font-size: var(--rr-text-xl);
  font-weight: var(--rr-weight-strong);
  line-height: 1.25;
}

.persona-stat-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  margin: 0;
  padding: 0;
  list-style: none;
}

.persona-stat-grid li + li { border-top: 1px solid var(--rr-border-faint); }
.persona-stat {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 3px 10px;
  width: 100%;
  min-height: 58px;
  padding: 9px 8px;
  border-radius: var(--rr-radius-m);
  background: transparent;
  text-decoration: none;
  color: var(--rr-text);
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), background-color var(--rr-duration-fast) var(--rr-ease-out);
}

.persona-stat:hover {
  border-color: var(--rr-accent-border);
  background: var(--rr-accent-surface);
}

.persona-stat:focus-visible {
  outline: none;
  box-shadow: var(--rr-ring-accent);
}

.persona-stat-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
  color: var(--rr-heading);
}

.persona-stat-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--rr-radius-m);
  color: var(--rr-accent-text);
  background: var(--rr-accent-surface);
}
.persona-stat-link { color: var(--rr-muted); }
.persona-stat-label {
  font-size: var(--rr-text-sm);
  font-weight: var(--rr-weight-strong);
  overflow-wrap: anywhere;
}

.persona-stat-value {
  color: var(--rr-muted);
  font-size: var(--rr-text-xs);
  font-weight: var(--rr-weight-medium);
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.persona-stat-note {
  color: var(--rr-muted);
  font-size: var(--rr-text-xs);
  line-height: 1.4;
}

.persona-stat.is-warn .persona-stat-note {
  color: var(--rr-warning-text);
}

.persona-profile-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(288px, 35%);
  align-items: start;
  gap: 20px;
}

@container (max-width: 850px) {
  .persona-profile-grid { grid-template-columns: minmax(0, 1fr); }
}

.persona-profile-card {
  display: grid;
  align-content: start;
  min-width: 0;
  gap: 16px;
}

.persona-profile-header,
.persona-profile-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.persona-profile-header {
  justify-content: space-between;
  flex-wrap: wrap;
}

.persona-profile-actions {
  flex-wrap: wrap;
}

.persona-side-column {
  display: grid;
  align-content: start;
  gap: 18px;
  min-width: 0;
}

.persona-chat-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.persona-chat-row {
  display: grid;
  gap: 5px;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
  color: var(--rr-text);
  text-decoration: none;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), background-color var(--rr-duration-fast) var(--rr-ease-out);
}

.persona-chat-row.is-mine { background:var(--rr-accent-surface); }
.persona-chat-meta time { font-variant-numeric:tabular-nums; }
.persona-chat-row:hover {
  border-color: var(--rr-accent-border);
  background: var(--rr-accent-surface);
}

.persona-chat-row:focus-visible {
  outline: none;
  box-shadow: var(--rr-ring-accent);
}

.persona-chat-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  color: var(--rr-muted);
  font-size: var(--rr-text-xs);
}

.persona-chat-meta b {
  color: var(--rr-heading);
  font-weight: var(--rr-weight-strong);
}

.persona-chat-row.is-mine .persona-chat-meta b {
  color: var(--rr-accent-text);
}

.persona-chat-text {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  font-size: var(--rr-text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.persona-profile-tools {
  border-block-start: 1px solid var(--rr-border);
  min-width: 0;
}

.persona-profile-tools summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  list-style: none;
  color: var(--rr-muted);
  cursor: pointer;
}

.persona-profile-tools summary::-webkit-details-marker {
  display: none;
}

.persona-profile-tools summary:hover,
.persona-profile-tools summary:focus-visible {
  color: var(--rr-heading);
}

.persona-profile-tools[open] summary .v-icon {
  transform: rotate(180deg);
}

.persona-profile-files {
  display: grid;
  gap: 4px;
  margin-block: 4px 16px;
  font-size: .875rem;
}

.persona-profile-files dt {
  color: var(--rr-muted);
}

.persona-profile-files dd {
  margin: 0;
  color: var(--rr-text);
  overflow-wrap: anywhere;
}

.persona-profile-files dd + dt {
  margin-block-start: 6px;
}

.persona-profile-preview {
  display: grid;
  gap: .65rem;
  max-inline-size: min(100%, 42em);
  color: var(--rr-text);
  font-size: .9375rem;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.persona-profile-preview h3 {
  color: var(--rr-heading);
  font-size: var(--rr-text-md);
  font-weight: var(--rr-weight-strong);
  line-height: 1.4;
}

.persona-profile-preview h3:not(:first-child) {
  margin-block-start: .5rem;
}

.persona-profile-preview h3 + p {
  margin-block-start: -.4rem;
}

.persona-preview-footer {
  display: flex;
}

.automation-rule-layout-empty {
  grid-template-columns: minmax(0, 1fr);
}

.expression-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(min(320px, 100%), .85fr);
  gap: 18px;
  align-items: start;
}


.persona-action-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.persona-voice-card { min-width:0; container: voice / inline-size; }
.persona-voice-card .section-title-row { flex-wrap:wrap; gap:12px; }
.persona-voice-card .section-note { line-height:1.65; }
.persona-voice-identity { display:flex; align-items:center; gap:14px; margin-bottom:20px; }
.persona-voice-name { display:grid; gap:3px; min-width:0; overflow-wrap:anywhere; }
.persona-voice-name strong { font-size:17px; color:var(--rr-heading); }
.persona-voice-name span { font-size:13px; color:var(--rr-muted); }
.persona-speech-facts {
  display:grid;
  grid-template-columns:minmax(0,1.55fr) minmax(0,1.25fr) minmax(0,1fr) minmax(0,.8fr);
  row-gap:16px;
  background:var(--rr-subtle);
  border-radius:var(--rr-radius-m);
  margin:16px 0;
  padding-block:14px;
}
.persona-speech-facts > div { min-width:0; padding-inline:14px; }
.persona-speech-facts > div + div { border-inline-start:1px solid var(--rr-border); }
.persona-speech-facts dt { color:var(--rr-muted-soft); font-size:12px; }
.persona-speech-facts dd {
  margin:4px 0 0;
  color:var(--rr-heading);
  font-size:14px;
  font-weight:600;
  line-height:1.45;
  overflow-wrap:anywhere;
}
@container voice (max-width:620px) {
  .persona-speech-facts { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .persona-speech-facts > div:nth-child(3) { border:0; }
}
@container voice (max-width:320px) {
  .persona-speech-facts { grid-template-columns:minmax(0,1fr); }
  .persona-speech-facts > div + div { border:0; }
}
.persona-speech-facts dd.is-mono {
  font-family: var(--rr-font-mono);
  font-size: 12px;
  font-weight: 500;
}

.persona-speech-facts dd.is-positive {
  color: var(--rr-success-text);
}

.persona-speech-quote {
  display: grid;
  gap: 4px;
  margin-bottom: 16px;
  padding: 4px 12px;
  border-inline-start: 3px solid var(--rr-accent-border);
}

.persona-speech-quote span {
  color: var(--rr-muted-soft);
  font-size: 11px;
  font-weight: 600;
}

.persona-speech-quote p {
  margin: 0;
  color: var(--rr-heading);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.persona-file-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--rr-border-faint);
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
}

.persona-file-icon {
  flex: 0 0 auto;
  color: var(--rr-accent-text);
}

.persona-file-copy {
  display: grid;
  gap: 2px;
  flex: 1 1 220px;
  min-width: 0;
}

.persona-file-copy span {
  color: var(--rr-muted-soft);
  font-size: 11px;
  font-weight: 600;
}

.persona-file-copy b {
  color: var(--rr-heading);
  font-family: var(--rr-font-mono);
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.persona-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  flex-wrap: wrap;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--rr-border-faint);
}

.persona-voice-card .persona-card-hint { line-height:1.7; }
.persona-card-hint {
  margin: 0;
  color: var(--rr-muted-soft);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.persona-card-hint + .persona-card-hint {
  margin-top: 6px;
}

.persona-card-hint.is-warning {
  color: var(--rr-warning-text);
}

@media (max-width: 1280px) {
  .expression-layout {
    grid-template-columns: minmax(0, 1fr);
  }

}

</style>
