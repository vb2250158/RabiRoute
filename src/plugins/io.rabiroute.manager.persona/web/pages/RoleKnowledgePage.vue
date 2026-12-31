<script setup lang="ts">
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { createBoundedPlanRefresh } from "../../../../../ribiwebgui/src/boundedPlanRefresh";
import { usePlanDirectoryResize } from "../../../../../ribiwebgui/src/planDirectoryResize";
import { embeddedPlanHost, visiblePlanAgentRoles } from "../../../../../ribiwebgui/src/embeddedPlanContext";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, markRaw, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import {
  PLAN_FEEDBACK_ATTACHMENT_MAX_BYTES,
  PLAN_FEEDBACK_ATTACHMENTS_MAX_BYTES,
  type PlanFeedbackAttachmentUpload
} from "@shared/planFeedbackContract";
import {
  planAttachmentMentionCandidates,
  referencedPlanAttachmentIds
} from "@shared/planAttachmentMentions";
import RoleIdentityWorkspace from "../components/RoleIdentityWorkspace.vue";
import PlanAttachmentGallery from "../components/PlanAttachmentGallery.vue";
import PlanFeedbackComposer from "../components/PlanFeedbackComposer.vue";
import PlanQuestionFields from "../components/PlanQuestionFields.vue";
import { approvalDecisionQuestions, planQuestionReply, type PlanQuestionAnswer } from "@shared/planQuestions";
import PlanStepDetail from "../components/PlanStepDetail.vue";
import PlanTaskBindingDialog from "../components/PlanTaskBindingDialog.vue";
import { agentAdapterManifest } from "@shared/agentAdapterCapabilities";
import "../../../../../ribiwebgui/src/planFeedbackFocus.css";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { knowledgeItemMatchesQuery, normalizeKnowledgeQuery } from "../../../../../ribiwebgui/src/knowledgeSearch";
import { knowledgePageShouldWork } from "../../../../../ribiwebgui/src/knowledgePageActivity";
import { managerEventSource, managerResourceUrl } from "../../../../../ribiwebgui/src/managerApi";
import {
  isPlanMarkdownAttachment,
  PLAN_MARKDOWN_PREVIEW_MAX_BYTES,
  PLAN_MARKDOWN_TEASER_READ_BYTES,
  planMarkdownPreviewExcerpt,
  responseTextByByteLimit,
  renderMemoryMarkdownPreview,
  renderPlanMarkdownPreview
} from "../../../../../ribiwebgui/src/markdownPreview";
import { activePlanIdAtAnchor, directoryScrollTopForItem } from "../../../../../ribiwebgui/src/planDirectoryScrollSync";
import {
  hasMoreKnowledgeAfterWindow,
  hasMoreKnowledgeBeforeWindow,
  knowledgeRenderWindow,
  mergeKnowledgePage,
  nextKnowledgeRenderLimit,
  previousKnowledgeRenderWindow,
  shouldAutoLoadNextKnowledgeBatch
} from "../../../../../ribiwebgui/src/knowledgePagination";
import { createRoleKnowledgeClient, ManagerRequestError, type PlanAgentBindingStatus, type PlanAgentRole, type PlanAgentSessionStatus, type PlanAgentStatus, type RoleMemoryKind, type RoleMemoryPageCounts, type RolePlanPage, type RolePlanPageCounts, type RolePlanPageFilter } from "../../../../../ribiwebgui/src/roleKnowledgeClient";
import { approvalPanelExpanded, approvalQuestionSignature, matchingApprovalFeedback, localizedPlanError, planFeedbackSubmissionErrorMessage } from "../../../../../ribiwebgui/src/approvalFeedbackUi";
import { planFeedbackMutationLedger } from "../../../../../ribiwebgui/src/planFeedbackMutationLedger";
import { formatPlanDirectorySortLabel, formatPlanDirectorySortLabelTitle, formatPlanVideoDuration, planCardStyle, planDescriptionForDisplay, planDirectorySortPalette, planStatusDescriptionForDisplay, planStatusLabelForDisplay, planStatusStyle, plansForKnowledgeView, planTitleForDirectory } from "../../../../../ribiwebgui/src/planPresentationStyles";
import type { PlanKnowledgeView, PlanListSortMode } from "../../../../../ribiwebgui/src/planPresentationStyles";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { clearPreviewPrefix, previewAccessDenied, readPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import type { PlanAttachmentPresentation } from "@shared/planAttachmentContract";
import type { RoleMemory, RolePlan, RolePlanApprovalContract, RolePlanFeedback, RolePlanHistoryRecord, RolePlanStep } from "../../../../../ribiwebgui/src/types";

const route = useRoute();
const roleKnowledgeClients = new Map<string, ReturnType<typeof createRoleKnowledgeClient>>();
function scopedRoleKnowledge() {
 const source = String(route.query.source || "");
 let client = roleKnowledgeClients.get(source);
 if (!client) { client = createRoleKnowledgeClient(source); if (roleKnowledgeClients.size >= 4) roleKnowledgeClients.delete(roleKnowledgeClients.keys().next().value!); roleKnowledgeClients.set(source, client); }
 return client;
}
const loadPlanFeedbackWithRevision = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadPlanFeedbackWithRevision"]>) => scopedRoleKnowledge().loadPlanFeedbackWithRevision(...args);
const loadPlanHistory = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadPlanHistory"]>) => scopedRoleKnowledge().loadPlanHistory(...args);
const loadPlanAgentStatuses = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadPlanAgentStatuses"]>) => scopedRoleKnowledge().loadPlanAgentStatuses(...args);
const loadPendingMemoryConsolidationRunCount = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadPendingMemoryConsolidationRunCount"]>) => scopedRoleKnowledge().loadPendingMemoryConsolidationRunCount(...args);
const loadRoleMemoryPage = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadRoleMemoryPage"]>) => scopedRoleKnowledge().loadRoleMemoryPage(...args);
const loadRoleKnowledgeFileCounts = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadRoleKnowledgeFileCounts"]>) => scopedRoleKnowledge().loadRoleKnowledgeFileCounts(...args);
const cachedFocusedRolePlan = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["cachedFocusedRolePlan"]>) => scopedRoleKnowledge().cachedFocusedRolePlan(...args);
const loadFocusedRolePlan = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadFocusedRolePlan"]>) => scopedRoleKnowledge().loadFocusedRolePlan(...args);
const loadRolePlan = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadRolePlan"]>) => scopedRoleKnowledge().loadRolePlan(...args);
const loadRolePlanPage = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadRolePlanPage"]>) => scopedRoleKnowledge().loadRolePlanPage(...args);
const loadRolePlanPreview = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["loadRolePlanPreview"]>) => scopedRoleKnowledge().loadRolePlanPreview(...args);
const openPlanAgentTask = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["openPlanAgentTask"]>) => scopedRoleKnowledge().openPlanAgentTask(...args);
const openPlanHistoryAgent = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["openPlanHistoryAgent"]>) => scopedRoleKnowledge().openPlanHistoryAgent(...args);
const submitPlanFeedback = (...args: Parameters<ReturnType<typeof createRoleKnowledgeClient>["submitPlanFeedback"]>) => scopedRoleKnowledge().submitPlanFeedback(...args);

const { isEnglish, t } = useI18n();
const planBindingDraft = ref<RolePlan>();
function acceptPlanBinding(plan: RolePlan) {
  if (planBindingDraft.value?.id !== plan.id) return;
  planBindingDraft.value = undefined;
  plans.value = plans.value.map(item => item.id === plan.id ? plan : item);
  delete planAgentStatuses[plan.id];
  void refreshPlanAgentStatuses([plan.id], true);
}
const identityOpen = ref(false);
const identitySourceDevice = computed(() => String(route.query.source || ''));
const plans = ref<RolePlan[]>([]);
const recentMemory = ref<RoleMemory[]>([]);
const consolidatedMemory = ref<RoleMemory[]>([]);
const archivedMemory = ref<RoleMemory[]>([]);
type KnowledgePreviewRow = { id: string; title: string; updatedAt: string };
const planPreviewRows = ref<KnowledgePreviewRow[]>([]);
const memoryPreviewRows = ref<KnowledgePreviewRow[]>([]);
const loading = ref(false);
const loadingMorePlans = ref(false);
const memoryLoading = ref(false);
const planError = ref("");
const planPageError = ref("");
const planCollectionPartial = ref(false);
const planCollectionDiagnostics = ref<NonNullable<RolePlanPage["diagnostics"]>>([]);
function resetPlanCollectionDiagnostics(): void {
  planCollectionPartial.value = false;
  planCollectionDiagnostics.value = [];
}
function applyPlanCollectionDiagnostics(page: Pick<RolePlanPage, "partial" | "diagnostics">, append = false): void {
  if (!append) resetPlanCollectionDiagnostics();
  if (page.partial !== true) return;
  planCollectionPartial.value = true;
  const seen = new Set(planCollectionDiagnostics.value.map(issue => JSON.stringify(issue)));
  for (const issue of page.diagnostics ?? []) {
    const key = JSON.stringify(issue);
    if (!seen.has(key)) { seen.add(key); planCollectionDiagnostics.value.push(issue); }
  }
}
const planListReady = ref(false);
const planCatalogInitializing = ref(false);
const planEventReset = ref(false);
const knowledgeCountsReady = ref(false);
const knowledgeCountsError = ref("");
const knowledgeCountsLoading = ref(false);
const planDetailErrors = reactive<Record<string, string>>({});
const memoryError = ref("");
const memoryPageError = ref("");
const activeView = ref<PlanKnowledgeView>("plans");
const planModule = computed(() => pluginCatalogStore.status.value !== "ready"
  || pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.plan-feedback-delivery"));
const memoryModule = computed(() => pluginCatalogStore.status.value !== "ready"
  || pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.memory-consolidation"));
watch([planModule, memoryModule], ([plans, memory]) => {
  if (!plans && activeView.value === "plans" && memory) activeView.value = "recent_memory";
  if (!memory && ["recent_memory", "consolidated_memory"].includes(activeView.value) && plans) activeView.value = "plans";
}, { immediate: true });
const query = ref<string | null>("");
const expandedPlans = reactive<Record<string, boolean>>({});
const planWorkHistoryExpanded = reactive<Record<string, boolean>>({});
const planHistoryRecords = reactive<Record<string, RolePlanHistoryRecord[]>>({});
const planHistoryLoading = reactive<Record<string, boolean>>({});
const planVideoDurations = reactive<Record<string, number>>({});
const activeDirectoryPlanId = ref("");
const planListSortMode = ref<PlanListSortMode>("status");
const planListHiddenStatuses = ref<string[]>([]);
const planListSelectedTags = ref<string[]>([]);
const planListDraftSortMode = ref<PlanListSortMode>("status");
const planListDraftHiddenStatuses = ref<string[]>([]);
const planListDraftSelectedTags = ref<string[]>([]);
const planListTagQuery = ref("");
const planListTagDisplayLimit = ref(40);
watch(planListTagQuery, () => { planListTagDisplayLimit.value = 40; });
const planListDialogOpen = ref(false);
const planListDialogContentCached = ref(false);
const planListResultTotal = ref(0);
type PlanStatusOption = {
  status: string;
  count: number;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  tone: string;
  statusLevel: number;
  palette: RolePlan["presentation"]["palette"];
};
const planListStatusOptions = ref<PlanStatusOption[]>([]);
const planListTagOptions = ref<Array<{
  tag: string;
  count: number;
}>>([]);
const feedbackFocusOpen = ref(false);
const feedbackFocusExpanded = ref(false);
let feedbackRoleEpoch = 0;
function feedbackFocusActive(plan: RolePlan): boolean {
  return feedbackFocusOpen.value && feedbackFocusPlan.value?.id === plan.id;
}
function openFeedbackFocus(plan?: RolePlan): void {
  if (plan && visiblePlansForView.value.some(item => item.id === plan.id)) activeDirectoryPlanId.value = plan.id;
  feedbackFocusOpen.value = true;
}
const approvalDrafts = reactive<Record<string, string>>({});
const approvalEditing = reactive<Record<string, boolean>>({});
const approvalReloadRequired = reactive<Record<string, boolean>>({});
const approvalRestoredFeedback = reactive<Record<string, RolePlanFeedback | undefined>>({});
const approvalReuseAttachments = reactive<Record<string, boolean>>({});
function openApprovalEditor(plan: RolePlan): void {
  const feedback = matchingApprovalFeedback(plan, currentStep(plan)?.questions ?? []);
  if (questionDrafts[plan.id]?.signature === questionSignature(plan) && approvalRestoredFeedback[plan.id]) {
    approvalEditing[plan.id] = true;
    return;
  }
  approvalRestoredFeedback[plan.id] = feedback;
  questionDrafts[plan.id] = { signature: questionSignature(plan), answers: feedback?.formData ? JSON.parse(JSON.stringify(feedback.formData.answers)) : {} };
  approvalDrafts[plan.id] = feedback?.formData?.text ?? "";
  approvalReuseAttachments[plan.id] = Boolean(feedback?.attachments?.length || feedback?.planAttachments?.length);
  approvalEditing[plan.id] = true;
}
function isApprovalExpanded(plan: RolePlan): boolean {
  return approvalPanelExpanded(plan, Boolean(approvalEditing[plan.id]));
}
function feedbackDeliveryPending(plan: RolePlan): boolean {
  return Boolean(approvalReloadRequired[plan.id] || approvalDeliveryPending[plan.id] || plan.approval.latest?.deliveryStatus === "pending");
}
const questionDrafts = reactive<Record<string, { signature: string; answers: Record<string, PlanQuestionAnswer> }>>({});
watch(() => plans.value.map(plan => [plan.id, questionSignature(plan)]), () => {
  for (const plan of plans.value) {
    const draft = questionDrafts[plan.id];
    if (plan.detailLevel !== "full" || !draft || draft.signature === questionSignature(plan)) continue;
    if (feedbackFocusActive(plan)) approvalNotices[plan.id] = { tone: "warning", text: t("计划问题已更新，请重新确认回答。") };
    delete questionDrafts[plan.id];
    delete approvalDrafts[plan.id];
    delete approvalRestoredFeedback[plan.id];
    delete approvalReuseAttachments[plan.id];
    approvalEditing[plan.id] = false;
  }
});
function feedbackQuestions(plan: RolePlan) {
  const questions = currentStep(plan)?.questions ?? [];
  return plan.presentation.approval.state !== "none" ? approvalDecisionQuestions(questions, t) : questions;
}
function questionSignature(plan: RolePlan): string {
  return approvalQuestionSignature(roleId.value, plan, currentStep(plan)?.questions ?? []);
}
function questionAnswers(plan: RolePlan): Record<string, PlanQuestionAnswer> {
  const draft = questionDrafts[plan.id];
  return draft?.signature === questionSignature(plan) ? draft.answers : {};
}
function updateQuestionAnswer(plan: RolePlan, id: string, answer: PlanQuestionAnswer): void {
  questionDrafts[plan.id] = { signature: questionSignature(plan), answers: { ...questionAnswers(plan), [id]: answer } };
}
function composedFeedback(plan: RolePlan): { text: string; valid: boolean } {
  const reply = planQuestionReply(feedbackQuestions(plan), questionAnswers(plan));
  const text = [reply.text, String(approvalDrafts[plan.id] || "").trim()].filter(Boolean).join("\n\n");
  return { text, valid: reply.valid && text.length <= 2000 };
}
const approvalPending = reactive<Record<string, boolean>>({});
const approvalDeliveryPending = reactive<Record<string, boolean>>({});
const approvalRequestIds = reactive<Record<string, string>>({});
const approvalRequestSignatures = reactive<Record<string, string>>({});
const approvalRevisions = reactive<Record<string, string>>({});
const approvalNotices = reactive<Record<string, { tone: "success" | "warning" | "error"; text: string }>>({});
const submittedApprovalTexts = new Map<string, string>();
type ApprovalAttachmentDraft = {
  id: string;
  file: File;
  name: string;
  size: number;
  mimeType: string;
  kind: "file" | "image";
  previewUrl?: string;
};
const approvalAttachments = reactive<Record<string, ApprovalAttachmentDraft[]>>({});
const submittedApprovalAttachments = new Map<string, ApprovalAttachmentDraft[]>();
const planAttachmentPreview = ref<{ name: string; url: string; kind: "image" | "video" } | null>(null);
const planMarkdownPreview = ref<{ name: string; url: string; html: string; error: string; loading: boolean } | null>(null);
const memoryDetailPreview = ref<{ memory: RoleMemory; kind: RoleMemoryKind } | null>(null);
type PlanMarkdownTeaserState = { text: string; loading: boolean };
const planMarkdownTeasers = reactive<Record<string, PlanMarkdownTeaserState>>({});
type PlanMediaLoadState = "loading" | "loaded" | "error";
const planMediaLoadStates = reactive<Record<string, PlanMediaLoadState>>({});
const planDetailsLoaded = reactive<Record<string, boolean>>({});
const planDetailsLoading = reactive<Record<string, boolean>>({});
const planFullDetailsLoaded = reactive<Record<string, boolean>>({});
const planFullDetailsLoading = reactive<Record<string, boolean>>({});
const planAgentStatuses = reactive<Record<string, PlanAgentStatus>>({});
const planAgentStatusLoading = reactive<Record<string, boolean>>({});
const planAgentOpenPending = reactive<Record<string, boolean>>({});
const planAgentNotices = reactive<Record<string, { tone: "success" | "error"; text: string }>>({});
const planPageCounts = ref<RolePlanPageCounts>({
  total: 0,
  current: 0,
  plans: 0,
  archived: 0,
  blocked: 0,
  qa: 0,
  active: 0,
  stages: {
    analyzing: 0,
    executing: 0,
    discussion: 0,
    qa: 0,
    waitingPackage: 0,
    approval: 0,
    paused: 0,
    completed: 0,
    archived: 0
  }
});
const planNextCursor = ref("");
const memoryNextCursor = ref("");
const memoryPageCounts = ref<Partial<RoleMemoryPageCounts> & { request?: number }>({});
const pendingMemoryConsolidationRuns = ref(0);
const planRenderStart = ref(0);
const planRenderLimit = ref(8);
const memoryRenderLimit = ref(24);
const memoryClock = ref(Date.now());
const knowledgeToolbar = ref<HTMLElement | null>(null);
const knowledgeBrowser = ref<{ $el: HTMLElement } | null>(null);
const planDirectoryList = ref<HTMLElement | null>(null);
const planLoadPreviousSentinel = ref<HTMLElement | null>(null);
const planLoadMoreSentinel = ref<HTMLElement | null>(null);
const memoryLoadMoreSentinel = ref<HTMLElement | null>(null);
let requestVersion = 0;
let managerEvents: EventSource | null = null;
let planCardObserver: IntersectionObserver | null = null;
let toolbarResizeObserver: ResizeObserver | null = null;
let planPageObserver: IntersectionObserver | null = null;
let memoryPageObserver: IntersectionObserver | null = null;
let planDetailObserver: IntersectionObserver | null = null;
let planDirectorySyncFrame = 0;
let planObserverRefreshFrame = 0;
let planDirectoryMounted = false;
let usesPlanScrollFallback = false;
let knowledgeScrollDirection: "up" | "down" | "" = "";
let lastKnowledgeScrollY = 0;
const PLAN_SCROLL_PREFETCH_PX = 700;
let directoryJumpTargetId = "";
let directoryJumpSettleTimer = 0;
let planMarkdownPreviewAbort: AbortController | null = null;
let planMarkdownTeaserAbort: AbortController | null = null;
let planDetailQueue: Array<{ planId: string; request: number }> = [];
const queuedPlanDetailIds = new Set<string>();
const pendingPlanAgentStatusIds = new Set<string>();
let activePlanDetailRequests = 0;
const MAX_CONCURRENT_PLAN_DETAILS = 4;
let knowledgeFilterTimer = 0;
let memoryClockTimer = 0;
let planListAbort: AbortController | null = null;
let knowledgeCountsAbort: AbortController | null = null;
let memoryListWork: { controller: AbortController; firstPage: boolean } | undefined;
let memoryFirstPagePending = false;
const planEventRefresh = createBoundedPlanRefresh({
  allowed: () => knowledgePageWorkAllowed() && showsPlanList.value && Boolean(roleId.value),
  busy: () => loading.value || loadingMorePlans.value,
  refresh: refreshPlansFromEvent,
  failed: error => {
    if (error instanceof ManagerRequestError && previewAccessDenied(error.status)) clearUnavailablePlans();
    planError.value = userFacingError(error);
  }
});
function cancelPlanListWork(keepPending = false): void {
  knowledgeCountsAbort?.abort();
  knowledgeCountsAbort = null;
  knowledgeCountsLoading.value = false;
  if (knowledgeFilterTimer) window.clearTimeout(knowledgeFilterTimer);
  knowledgeFilterTimer = 0;
  planEventRefresh.cancel(keepPending);
  planListAbort?.abort();
  planListAbort = null;
  planCatalogInitializing.value = false;
  loading.value = false;
  loadingMorePlans.value = false;
}

function beginMemoryListWork(firstPage: boolean): AbortController {
  const controller = new AbortController();
  memoryListWork = { controller, firstPage };
  memoryLoading.value = true;
  return controller;
}

function finishMemoryListWork(controller: AbortController): void {
  if (memoryListWork?.controller !== controller) return;
  memoryListWork = undefined;
  memoryLoading.value = false;
  scheduleProgressiveSentinelRefresh();
}

function cancelMemoryListWork(keepPending = false): void {
  memoryFirstPagePending = keepPending && (memoryFirstPagePending || memoryListWork?.firstPage === true
    || (Boolean(knowledgeFilterTimer) && showsMemoryList.value));
  memoryListWork?.controller.abort();
  memoryListWork = undefined;
  memoryLoading.value = false;
}

function resumeMemoryFirstPage(): void {
  if (memoryFirstPagePending && showsMemoryList.value && knowledgePageWorkAllowed()) void refreshKnowledge();
}
let planAgentStatusGeneration = 0;
let cachedKnowledgeScrollY = 0;
let planListDialogContentRequest: Promise<void> | null = null;

const roles = useRoleStore();
const roleId = computed(() => String(route.params.roleId || "").trim());
watch([roleId, () => route.query.source], () => { planBindingDraft.value = undefined; });

/**
 * Single-plan focus uses the plan ID and the selected role on its source computer.
 *
 * This page owns plan presentation, so one plan is rendered by the same page rather
 * than a second renderer: focus only narrows what is loaded and shown — no catalog
 * paging, no directory, no status and tag options, and the addressed plan opens
 * expanded. Everything inside the card (steps, feedback, approvals, attachments) is
 * the same code the catalog uses.
 */
const focusedPlanId = computed(() => String((route.params as Record<string, string | string[]>).planId || "").trim());
const embeddedPlanView = computed(() => Boolean(focusedPlanId.value) && window.self !== window.top);
const planHost = computed(() => embeddedPlanHost(embeddedPlanView.value, route.query.embedAgent, route.query.embedSession));
watch(() => roleId.value ? `${route.query.source || ""}:${roleId.value}` : "", () => {
  resetPlanCollectionDiagnostics();
  feedbackRoleEpoch++;
  feedbackFocusOpen.value = false;
  for (const id of Object.keys(approvalDrafts)) delete approvalDrafts[id];
  for (const id of Object.keys(questionDrafts)) delete questionDrafts[id];
});
const gatewayId = computed(() => {
  const detail = roles.detail;
  if (!detail || detail.roleId !== roleId.value || roles.sourceDeviceId !== String(route.query.source || "")) return "";
  return detail.routes.length === 1 ? detail.routes[0].id : "";
});
const dateFormatter = computed(() => new Intl.DateTimeFormat(isEnglish.value ? "en" : "zh-CN", {
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit"
}));

const normalizedQuery = computed(() => normalizeKnowledgeQuery(query.value));
const planRequestView = computed<RolePlanPageFilter["view"]>(() =>
  activeView.value === "plans" || activeView.value === "archived"
    ? activeView.value
    : undefined
);

function currentPlanPageFilter(): RolePlanPageFilter {
  const statuses = planListHiddenStatuses.value.length
    ? planListStatusOptions.value
      .filter((option) => !planListHiddenStatuses.value.includes(option.status))
      .map((option) => option.status)
    : undefined;
  return {
    view: planRequestView.value,
    query: normalizedQuery.value,
    sort: planListSortMode.value,
    statuses,
    tags: planListSelectedTags.value.length ? [...planListSelectedTags.value] : undefined
  };
}

function matchesQuery(item: RolePlan | RoleMemory): boolean {
  return knowledgeItemMatchesQuery(item, normalizedQuery.value);
}

const activePlans = computed(() => plansForKnowledgeView(plans.value, "plans"));
const archivedPlans = computed(() => plansForKnowledgeView(plans.value, "archived"));
const visiblePlansForView = computed(() => {
  // A focused plan is shown as loaded: catalog filtering, search and view tabs do not
  // participate in single-plan mode, and an archived plan must not be filtered away.
  if (focusedPlanId.value) return plans.value;
  const source = activeView.value === "plans"
    ? activePlans.value
    : activeView.value === "archived"
      ? archivedPlans.value
      : [];
  return source.filter(matchesQuery);
});
const feedbackFocusPlan = computed(() => visiblePlansForView.value.find(plan => plan.id === activeDirectoryPlanId.value));
const renderedPlansForView = computed(() => feedbackFocusOpen.value
  ? (feedbackFocusPlan.value ? [feedbackFocusPlan.value] : [])
  : knowledgeRenderWindow(visiblePlansForView.value, planRenderStart.value, planRenderLimit.value));
watch([feedbackFocusOpen, feedbackFocusPlan], ([enabled, plan]) => {
  if (!enabled || !plan) return;
  expandedPlans[plan.id] = true;
  void loadFullPlanDetails(plan.id);
});
const visibleRecentMemory = computed(() => recentMemory.value.filter(matchesQuery));
const visibleConsolidatedMemory = computed(() => consolidatedMemory.value.filter(matchesQuery));
const visibleArchivedMemory = computed(() => archivedMemory.value.filter(matchesQuery));
const visibleMemoryForView = computed(() => activeView.value === "consolidated_memory"
  ? visibleConsolidatedMemory.value
  : activeView.value === "archived"
    ? visibleArchivedMemory.value
    : visibleRecentMemory.value);
const renderedMemoryForView = computed(() => visibleMemoryForView.value.slice(0, memoryRenderLimit.value));
const hasMorePlans = computed(() => Boolean(planNextCursor.value));
const hasMoreRenderedPlans = computed(() => hasMoreKnowledgeAfterWindow(
  visiblePlansForView.value.length,
  planRenderStart.value,
  planRenderLimit.value
));
const hasMoreRenderedPlansBefore = computed(() => hasMoreKnowledgeBeforeWindow(planRenderStart.value));
const hasMoreMemory = computed(() => Boolean(memoryNextCursor.value));
const hasMoreRenderedMemory = computed(() => renderedMemoryForView.value.length < visibleMemoryForView.value.length);
const showsPlanList = computed(() => planModule.value && ["plans", "archived"].includes(activeView.value));
const hasPlanDirectory = computed(() => Boolean(roleId.value && !focusedPlanId.value && showsPlanList.value && (visiblePlansForView.value.length || planListStatusOptions.value.length)));
const {
  layout: directoryLayout,
  width: directoryWidth,
  maximum: directoryMaximumWidth,
  compact: directoryCompact,
  collapsed: directoryCollapsed,
  resizing: directoryResizing,
  start: startDirectoryResize,
  move: moveDirectoryResize,
  end: endDirectoryResize,
  cancel: cancelDirectoryResize,
  finish: finishDirectoryResize,
  keydown: directoryResizeKeydown
} = usePlanDirectoryResize(hasPlanDirectory, "right");
const showsMemoryList = computed(() => memoryModule.value && ["recent_memory", "consolidated_memory", "archived"].includes(activeView.value));
const totalMemoryForView = computed(() => (activeView.value === "consolidated_memory"
  ? memoryPageCounts.value.consolidated
  : activeView.value === "archived"
    ? memoryPageCounts.value.archived
    : memoryPageCounts.value.recent) ?? "—");
const archivedCount = computed(() => {
  if (planModule.value && !knowledgeCountsReady.value && !planListReady.value) return "—";
  const memories = memoryModule.value ? memoryPageCounts.value.archived : 0;
  return memories === undefined ? "—" : (planModule.value ? planPageCounts.value.archived : 0) + memories;
});
const knowledgeListLoading = computed(() => loading.value || (memoryLoading.value && !memoryNextCursor.value));
const knowledgeListWarning = computed(() => Boolean(
  knowledgeCountsError.value || (showsPlanList.value && (planError.value || planPageError.value || planCollectionPartial.value || !planListReady.value))
  || (showsMemoryList.value && (memoryError.value || memoryPageError.value))
));
const knowledgeListStatus = computed(() => {
  if (showsPlanList.value && planCatalogInitializing.value) {
    return isEnglish.value
      ? "Preparing the plan list; it will load automatically when ready. You can switch pages."
      : "正在准备计划列表，就绪后会自动加载；期间可以切换页面。";
  }
  if (showsPlanList.value && !loading.value && (planError.value || planPageError.value)) {
    return isEnglish.value
      ? "Plans could not be refreshed. Any visible items are previously loaded data; retry to update."
      : "计划未能刷新；如有显示内容，仍是此前加载的数据，请重试更新。";
  }
  if (showsMemoryList.value && memoryPageError.value) {
    return isEnglish.value ? "More memories could not be loaded. Retry below the last item." : "后续记忆加载失败，可在列表末尾重试。";
  }
  if (!knowledgeListLoading.value && (knowledgeCountsError.value || (showsMemoryList.value && memoryError.value))) {
    return isEnglish.value ? "Some data could not be refreshed. Counts may be unavailable; please retry." : "部分数据未能刷新，数量可能暂时未知，请重试。";
  }
  if (showsPlanList.value && !planListReady.value && !loading.value) {
    return isEnglish.value ? "Plan list has not loaded yet." : "计划列表尚未加载。";
  }
  if (showsPlanList.value && planEventReset.value && !loading.value) {
    return isEnglish.value ? "Plans updated; scroll down to see more." : "计划已更新，向下滚动查看更多。";
  }
  if (showsPlanList.value && !focusedPlanId.value && planCollectionPartial.value) {
    return isEnglish.value
      ? `Some plans are unavailable; showing ${visiblePlansForView.value.length} / ${planListResultTotal.value} readable plans.`
      : `部分计划暂不可读，当前显示 ${visiblePlansForView.value.length} / ${planListResultTotal.value} 项可读计划。`;
  }
  const counts: string[] = [];
  if (showsPlanList.value) counts.push(isEnglish.value
    ? `${visiblePlansForView.value.length} / ${planListResultTotal.value} plans`
    : `计划 ${visiblePlansForView.value.length} / ${planListResultTotal.value}`);
  if (showsMemoryList.value) counts.push(isEnglish.value
    ? `${visibleMemoryForView.value.length} / ${totalMemoryForView.value} memories`
    : `记忆 ${visibleMemoryForView.value.length} / ${totalMemoryForView.value}`);
  const prefix = knowledgeListLoading.value
    ? (isEnglish.value ? "Loading the first visible items" : "正在加载首屏内容")
    : loadingMorePlans.value
      ? (isEnglish.value ? "The visible list is ready; loading more titles in background" : "当前列表已可用，正在后台补齐更多标题")
      : (isEnglish.value ? "Visible items loaded" : "当前内容已加载");
  const detailHint = showsPlanList.value
    ? (isEnglish.value
      ? "Plan bodies and attachments load near the reading position."
      : "计划正文和附件按阅读位置加载。")
    : (isEnglish.value
      ? "Memory cards render in bounded batches while scrolling."
      : "记忆卡片随滚动分批显示。");
  return `${prefix}: ${counts.join(", ")}. ${detailHint}`;
});

function knowledgePageWorkAllowed(): boolean {
  return typeof document === "undefined"
    || knowledgePageShouldWork(document.visibilityState, planDirectoryMounted);
}

function planReadingAnchorTop(): number {
  if (typeof window === "undefined") return 0;
  if (window.matchMedia?.("(max-width: 960px)").matches) return 16;
  const toolbarBottom = knowledgeToolbar.value?.getBoundingClientRect().bottom || 140;
  return Math.max(80, Math.min(toolbarBottom + 12, window.innerHeight * 0.45));
}

function syncActiveDirectoryPlan(): void {
  planDirectorySyncFrame = 0;
  if (feedbackFocusOpen.value || directoryJumpTargetId) return;
  const rects = renderedPlansForView.value.flatMap((plan) => {
    const element = document.getElementById(planCardDomId(plan.id));
    if (!element) return [];
    const rect = element.getBoundingClientRect();
    return [{ id: plan.id, top: rect.top, bottom: rect.bottom }];
  });
  const nextPlanId = activePlanIdAtAnchor(rects, planReadingAnchorTop(), activeDirectoryPlanId.value);
  if (nextPlanId && nextPlanId !== activeDirectoryPlanId.value) activeDirectoryPlanId.value = nextPlanId;
}

function scheduleActiveDirectoryPlanSync(): void {
  if (directoryJumpTargetId || planDirectorySyncFrame || typeof window === "undefined") return;
  planDirectorySyncFrame = window.requestAnimationFrame(syncActiveDirectoryPlan);
}

function releaseDirectoryJumpTarget(syncCurrentPlan = true, refreshSentinel = true): void {
  if (typeof window !== "undefined") {
    window.removeEventListener("scroll", waitForDirectoryJumpSettle);
    if (directoryJumpSettleTimer) window.clearTimeout(directoryJumpSettleTimer);
  }
  directoryJumpSettleTimer = 0;
  directoryJumpTargetId = "";
  knowledgeScrollDirection = "";
  if (syncCurrentPlan) scheduleActiveDirectoryPlanSync();
  if (refreshSentinel) scheduleProgressiveSentinelRefresh();
}

function waitForDirectoryJumpSettle(): void {
  if (!directoryJumpTargetId) return;
  if (directoryJumpSettleTimer) window.clearTimeout(directoryJumpSettleTimer);
  directoryJumpSettleTimer = window.setTimeout(releaseDirectoryJumpTarget, 120);
}

function holdDirectoryJumpTarget(planId: string, smooth: boolean): void {
  releaseDirectoryJumpTarget(false, false);
  directoryJumpTargetId = planId;
  if (smooth) window.addEventListener("scroll", waitForDirectoryJumpSettle, { passive: true });
  directoryJumpSettleTimer = window.setTimeout(releaseDirectoryJumpTarget, smooth ? 240 : 0);
}

function enablePlanScrollFallback(enabled: boolean): void {
  if (usesPlanScrollFallback === enabled || typeof window === "undefined") return;
  usesPlanScrollFallback = enabled;
  if (enabled) window.addEventListener("scroll", scheduleActiveDirectoryPlanSync, { passive: true });
  else window.removeEventListener("scroll", scheduleActiveDirectoryPlanSync);
}

function rebuildPlanCardObserver(): void {
  planObserverRefreshFrame = 0;
  planCardObserver?.disconnect();
  planCardObserver = null;
  enablePlanScrollFallback(false);
  if (!planDirectoryMounted || !visiblePlansForView.value.length) return;

  const cardElements = visiblePlansForView.value.flatMap((plan) => {
    const element = document.getElementById(planCardDomId(plan.id));
    return element ? [element] : [];
  });
  if (!cardElements.length) return;

  if (typeof IntersectionObserver === "undefined") {
    enablePlanScrollFallback(true);
    scheduleActiveDirectoryPlanSync();
    return;
  }

  const anchorTop = planReadingAnchorTop();
  const bandHeight = Math.max(72, Math.min(160, window.innerHeight - anchorTop));
  const bottomMargin = Math.max(0, window.innerHeight - anchorTop - bandHeight);
  planCardObserver = new IntersectionObserver(scheduleActiveDirectoryPlanSync, {
    rootMargin: `-${Math.round(anchorTop)}px 0px -${Math.round(bottomMargin)}px 0px`,
    threshold: [0, 0.01]
  });
  for (const element of cardElements) planCardObserver.observe(element);
  scheduleActiveDirectoryPlanSync();
}

function schedulePlanCardObserverRefresh(): void {
  updateFeedbackFocusHeight();
  if (planObserverRefreshFrame || typeof window === "undefined") return;
  planObserverRefreshFrame = window.requestAnimationFrame(rebuildPlanCardObserver);
}

function refreshKnowledgeToolbarLayout(): void {
  const toolbarHeight = knowledgeToolbar.value?.offsetHeight ?? 0;
  directoryLayout.value?.style.setProperty("--knowledge-toolbar-height", `${toolbarHeight}px`);
  schedulePlanCardObserverRefresh();
}

watch(knowledgeToolbar, (toolbar, previous) => {
  if (previous) toolbarResizeObserver?.unobserve(previous);
  if (toolbar) toolbarResizeObserver?.observe(toolbar);
  refreshKnowledgeToolbarLayout();
}, { flush: "post" });

function keepActiveDirectoryLinkVisible(): void {
  const list = planDirectoryList.value;
  if (!list || !activeDirectoryPlanId.value) return;
  const link = Array.from(list.querySelectorAll<HTMLElement>("[data-plan-directory-id]"))
    .find((item) => item.dataset.planDirectoryId === activeDirectoryPlanId.value);
  if (!link) return;
  const viewport = list.getBoundingClientRect();
  const item = link.getBoundingClientRect();
  const nextScrollTop = directoryScrollTopForItem({
    scrollTop: list.scrollTop,
    viewportTop: viewport.top,
    viewportBottom: viewport.bottom,
    itemTop: item.top,
    itemBottom: item.bottom,
    padding: 6
  });
  if (nextScrollTop !== null) list.scrollTop = nextScrollTop;
}

function updateFeedbackFocusHeight(): void {
  const browser = knowledgeBrowser.value?.$el;
  if (!knowledgeToolbar.value || !browser || !feedbackFocusOpen.value) return;
  const top = Math.max(0, browser.getBoundingClientRect().top);
  browser.style.setProperty("--feedback-focus-height", `${Math.max(0, window.innerHeight - top - 16)}px`);
}

watch([feedbackFocusOpen, showsPlanList], () => nextTick(updateFeedbackFocusHeight));

function handleKnowledgeWindowScroll(): void {
  updateFeedbackFocusHeight();
  const nextScrollY = Math.max(0, window.scrollY);
  if (directoryJumpTargetId) {
    lastKnowledgeScrollY = nextScrollY;
    knowledgeScrollDirection = "";
    return;
  }
  const scrollingDown = nextScrollY > lastKnowledgeScrollY + 1;
  if (nextScrollY < lastKnowledgeScrollY - 1) knowledgeScrollDirection = "up";
  else if (scrollingDown) knowledgeScrollDirection = "down";
  lastKnowledgeScrollY = nextScrollY;
  const sentinel = planLoadMoreSentinel.value;
  if (scrollingDown && sentinel && !hasMoreRenderedPlans.value && canLoadMorePlans()
    && sentinel.getBoundingClientRect().top <= window.innerHeight + PLAN_SCROLL_PREFETCH_PX) {
    // Start a network page only on a new downward scroll, even if the sentinel stays visible.
    void loadMorePlans(8);
  }
}

function setPlanDirectoryMarquee(event: Event, active: boolean): void {
  const link = event.currentTarget as HTMLElement | null;
  const title = link?.querySelector<HTMLElement>(".knowledge-plan-directory-title");
  if (!title) return;
  if (!active && link?.matches(":hover, :focus")) return;
  title.dataset.marquee = "";
  title.style.removeProperty("--directory-marquee-distance");
  title.style.removeProperty("--directory-marquee-duration");
  if (!active) return;
  const distance = Math.ceil(title.scrollWidth - title.clientWidth);
  if (distance <= 1) return;
  title.style.setProperty("--directory-marquee-distance", `-${distance}px`);
  title.style.setProperty("--directory-marquee-duration", `${distance / (26 * 0.76)}s`);
  title.dataset.marquee = "active";
}

watch(
  () => visiblePlansForView.value.map((plan) => plan.id).join("\u001f"),
  () => {
    if (!visiblePlansForView.value.some((plan) => plan.id === activeDirectoryPlanId.value)) {
      activeDirectoryPlanId.value = visiblePlansForView.value[0]?.id || "";
    }
    void nextTick(schedulePlanCardObserverRefresh);
    schedulePlanDetailObserverRefresh();
  },
  { immediate: true }
);

watch(
  () => planListStatusOptions.value.map((option) => option.status).join("\u001f"),
  () => {
    const available = new Set(planListStatusOptions.value.map((option) => option.status));
    planListDraftHiddenStatuses.value = planListDraftHiddenStatuses.value.filter((status) => available.has(status));
  }
);

watch(
  () => planListTagOptions.value.map((option) => option.tag).join("\u001f"),
  () => {
    const available = new Set(planListTagOptions.value.map((option) => option.tag));
    planListDraftSelectedTags.value = planListDraftSelectedTags.value.filter((tag) => available.has(tag));
  }
);

watch(activeView, () => {
  planListHiddenStatuses.value = [];
  planListSelectedTags.value = [];
  planListDialogOpen.value = false;
});

watch([activeView, query, planListSortMode, () => planListHiddenStatuses.value.join("\u001f"), () => planListSelectedTags.value.join("\u001f")], () => {
  // The query watcher and refreshKnowledge cancel the previous request. This
  // batched watcher runs after a filter click has already started the new one.
  resetPlanCollectionDiagnostics();
  planRenderStart.value = 0;
  planRenderLimit.value = 8;
  memoryRenderLimit.value = 24;
  schedulePlanDetailObserverRefresh();
  scheduleProgressiveSentinelRefresh();
});

watch(activeDirectoryPlanId, () => void nextTick(keepActiveDirectoryLinkVisible), { flush: "post" });

function resetPlanPageCounts(): void {
  planPageCounts.value = {
    total: 0,
    current: 0,
    plans: 0,
    archived: 0,
    blocked: 0,
    qa: 0,
    active: 0,
    stages: {
      analyzing: 0,
      executing: 0,
      discussion: 0,
      qa: 0,
      waitingPackage: 0,
      approval: 0,
      paused: 0,
      completed: 0,
      archived: 0
    }
  };
}

function resetPlanDetailHydration(): void {
  planDetailObserver?.disconnect();
  planDetailObserver = null;
  planDetailQueue = [];
  queuedPlanDetailIds.clear();
  for (const key of Object.keys(planDetailErrors)) delete planDetailErrors[key];
  for (const key of Object.keys(planDetailsLoaded)) delete planDetailsLoaded[key];
  for (const key of Object.keys(planDetailsLoading)) delete planDetailsLoading[key];
  for (const key of Object.keys(planFullDetailsLoaded)) delete planFullDetailsLoaded[key];
  for (const key of Object.keys(planFullDetailsLoading)) delete planFullDetailsLoading[key];
  for (const key of Object.keys(planWorkHistoryExpanded)) delete planWorkHistoryExpanded[key];
  for (const key of Object.keys(planHistoryRecords)) delete planHistoryRecords[key];
  for (const key of Object.keys(planHistoryLoading)) delete planHistoryLoading[key];
}

function resetPlanAgentStatusState(): void {
  planAgentStatusGeneration += 1;
  pendingPlanAgentStatusIds.clear();
  for (const key of Object.keys(planAgentStatuses)) delete planAgentStatuses[key];
  for (const key of Object.keys(planAgentStatusLoading)) delete planAgentStatusLoading[key];
  for (const key of Object.keys(planAgentOpenPending)) delete planAgentOpenPending[key];
  for (const key of Object.keys(planAgentNotices)) delete planAgentNotices[key];
}

function planAgentBinding(plan: RolePlan, role: PlanAgentRole): RolePlan["taskBinding"] | RolePlan["secretaryBinding"] | undefined {
  return role === "secretary" ? plan.secretaryBinding : plan.taskBinding;
}

function fallbackPlanAgentBindingStatus(
  plan: RolePlan,
  role: PlanAgentRole,
  message = ""
): PlanAgentBindingStatus {
  const binding = planAgentBinding(plan, role);
  return {
    role,
    configured: Boolean(binding?.sessionId),
    agentType: binding?.agentType === "dsh" ? "dsh" : "codex",
    threadId: String(binding?.sessionId || ""),
    threadTitle: String(binding?.sessionTitle || ""),
    workspace: String(binding?.workspace || ""),
    working: false,
    agentStatus: "unknown",
    sessionStatus: binding?.sessionId ? "unknown" : "unbound",
    canOpen: false,
    checkedAt: new Date().toISOString(),
    ...(message ? { message } : {})
  };
}

function unknownPlanAgentStatus(plan: RolePlan, message: string): PlanAgentStatus {
  const checkedAt = new Date().toISOString();
  const taskAgent = { ...fallbackPlanAgentBindingStatus(plan, "task", message), checkedAt };
  const secretaryAgent = plan.secretaryBinding
    ? { ...fallbackPlanAgentBindingStatus(plan, "secretary", message), checkedAt }
    : undefined;
  return {
    planId: plan.id,
    checkedAt,
    taskAgent,
    ...(secretaryAgent ? { secretaryAgent } : {})
  };
}

async function refreshPlanAgentStatuses(planIds: string[], force = false): Promise<void> {
  const selectedRoleId = roleId.value;
  const request = requestVersion;
  const generation = planAgentStatusGeneration;
  if (!selectedRoleId || !knowledgePageWorkAllowed()) return;
  const ids = [...new Set(planIds)]
    .filter((planId) => plans.value.some((plan) => plan.id === planId && planAgentRoles(plan).length > 0))
    .filter((planId) => !pendingPlanAgentStatusIds.has(planId))
    .filter((planId) => force || !planAgentStatuses[planId]);
  if (!ids.length) return;
  for (const planId of ids) {
    pendingPlanAgentStatusIds.add(planId);
    planAgentStatusLoading[planId] = true;
  }
  try {
    const batch = await loadPlanAgentStatuses(selectedRoleId, ids, 3_000);
    if (request !== requestVersion || generation !== planAgentStatusGeneration || selectedRoleId !== roleId.value) return;
    for (const status of batch.items) planAgentStatuses[status.planId] = status;
    for (const planId of [...batch.failedPlanIds, ...batch.missingPlanIds]) {
      const plan = plans.value.find((item) => item.id === planId);
      if (plan) planAgentStatuses[planId] = unknownPlanAgentStatus(plan, isEnglish.value
        ? "The Agent status could not be confirmed within 3 seconds."
        : "未能在 3 秒内确认 Agent 状态。"
      );
    }
  } catch (statusError) {
    if (request !== requestVersion || generation !== planAgentStatusGeneration || selectedRoleId !== roleId.value) return;
    const message = userFacingError(statusError);
    for (const planId of ids) {
      const plan = plans.value.find((item) => item.id === planId);
      if (plan) planAgentStatuses[planId] = unknownPlanAgentStatus(plan, message);
    }
  } finally {
    if (generation === planAgentStatusGeneration) {
      for (const planId of ids) {
        pendingPlanAgentStatusIds.delete(planId);
        planAgentStatusLoading[planId] = false;
      }
    }
  }
}

function refreshExpandedPlanAgentStatuses(): void {
  const ids = plans.value
    .filter((plan) => expandedPlans[plan.id])
    .map((plan) => plan.id);
  if (ids.length) void refreshPlanAgentStatuses(ids);
}

function planAgentStatusFor(plan: RolePlan): PlanAgentStatus {
  return planAgentStatuses[plan.id] || unknownPlanAgentStatus(plan, "");
}

function planAgentBindingStatus(plan: RolePlan, role: PlanAgentRole): PlanAgentBindingStatus | undefined {
  const status = planAgentStatusFor(plan);
  return role === "secretary" ? status.secretaryAgent : status.taskAgent;
}

function planTaskAgentWorking(plan: RolePlan): boolean {
  return planAgentStatuses[plan.id]?.taskAgent.working === true;
}

function planAgentStatusIsFresh(planId: string): boolean {
  const checkedAt = Date.parse(planAgentStatuses[planId]?.checkedAt || "");
  return Number.isFinite(checkedAt) && Date.now() - checkedAt < 5_000;
}

function planAgentOpenKey(planId: string, role: PlanAgentRole): string {
  return `${planId}:${role}`;
}

function planAgentRoleLabel(role: PlanAgentRole): string {
  if (isEnglish.value) return role === "secretary" ? "Plan Secretary" : "Task Agent";
  return role === "secretary" ? "协助秘书" : "任务 Agent";
}

function planAgentWorkLabel(status: PlanAgentBindingStatus | undefined): string {
  if (!status || status.agentStatus === "unknown") return isEnglish.value ? "Unknown" : "未知";
  if (status.agentStatus === "working") return isEnglish.value ? "Working" : "工作中";
  return isEnglish.value ? "Not working" : "未工作";
}

function planAgentCompactLabel(status: PlanAgentBindingStatus | undefined): string {
  if (status?.working || !status?.sessionStatus || status.sessionStatus === "unknown") return planAgentWorkLabel(status);
  return planAgentSessionLabel(status.sessionStatus);
}

function planAgentSessionLabel(status: PlanAgentSessionStatus | undefined): string {
  const labels: Record<PlanAgentSessionStatus, [string, string]> = {
    active: ["会话任务正在运行", "Task is running"],
    idle: ["会话任务空闲", "Task is idle"],
    not_loaded: ["会话任务未载入", "Task is not loaded"],
    unavailable: ["Agent 未就绪", "Agent is unavailable"],
    archived: ["会话已归档", "Session is archived"],
    missing: ["会话不存在", "Session is missing"],
    workspace_mismatch: ["会话工作目录不一致", "Session workspace does not match"],
    unbound: ["未关联会话", "No session is linked"],
    unknown: ["会话状态未知", "Session status is unknown"]
  };
  const label = labels[status || "unknown"];
  return label[isEnglish.value ? 1 : 0];
}

function planAgentStatusTone(status: PlanAgentBindingStatus | undefined): string {
  if (status?.sessionStatus === "missing" || status?.sessionStatus === "workspace_mismatch") return "danger";
  if (status?.working) return "working";
  if (status?.agentStatus === "idle") return "idle";
  return "unknown";
}

function planAgentRoles(plan: RolePlan): PlanAgentRole[] {
  return visiblePlanAgentRoles(plan, planHost.value);
}

function planAgentTitle(plan: RolePlan, role: PlanAgentRole): string {
  const status = planAgentBindingStatus(plan, role);
  return status?.threadTitle || status?.threadId || (isEnglish.value ? "Not linked" : "未关联任务");
}

function planAgentShouldRetry(plan: RolePlan): boolean {
  return planAgentRoles(plan).some((role) => {
    const status = planAgentBindingStatus(plan, role);
    return status?.sessionStatus === "unknown" || status?.sessionStatus === "unavailable";
  });
}

async function openPlanAgent(plan: RolePlan, role: PlanAgentRole): Promise<void> {
  const status = planAgentBindingStatus(plan, role);
  if (!status?.canOpen || status.working) return;
  const key = planAgentOpenKey(plan.id, role);
  planAgentOpenPending[key] = true;
  delete planAgentNotices[key];
  try {
    const opened = await openPlanAgentTask(roleId.value, plan.id, role);
    const agentName = agentAdapterManifest(opened.agentType).label;
    planAgentNotices[key] = {
      tone: "success",
      text: isEnglish.value ? `Opened the bound session in ${agentName}.` : `已在 ${agentName} 中定位绑定会话。`
    };
  } catch (openError) {
    planAgentNotices[key] = {
      tone: "error",
      text: userFacingError(openError)
    };
    void refreshPlanAgentStatuses([plan.id], true);
  } finally {
    planAgentOpenPending[key] = false;
  }
}

function drainPlanDetailQueue(): void {
  if (!knowledgePageWorkAllowed()) return;
  while (activePlanDetailRequests < MAX_CONCURRENT_PLAN_DETAILS && planDetailQueue.length) {
    const task = planDetailQueue.shift()!;
    queuedPlanDetailIds.delete(task.planId);
    if (
      task.request !== requestVersion
      || planDetailsLoaded[task.planId]
      || planDetailsLoading[task.planId]
      || planFullDetailsLoaded[task.planId]
      || planFullDetailsLoading[task.planId]
    ) continue;
    activePlanDetailRequests += 1;
    planDetailsLoading[task.planId] = true;
    void loadRolePlanPreview(roleId.value, task.planId)
      .then((plan) => {
        if (
          task.request !== requestVersion
          || !plans.value.some((item) => item.id === task.planId)
          || planFullDetailsLoaded[task.planId]
        ) return;
        plans.value = mergeKnowledgePage(plans.value, [plan]);
        planDetailsLoaded[task.planId] = true;
        delete planDetailErrors[task.planId];
        applyFeedbackDeliveryState(plan.id, plan.approval.latest);
        void refreshPlanMarkdownTeasers([plan], task.request);
      })
      .catch((loadError) => {
        if (task.request === requestVersion) {
          planDetailErrors[task.planId] = userFacingError(loadError);
        }
      })
      .finally(() => {
        if (task.request === requestVersion) planDetailsLoading[task.planId] = false;
        activePlanDetailRequests = Math.max(0, activePlanDetailRequests - 1);
        drainPlanDetailQueue();
      });
  }
}

function queuePlanDetails(nextPlans: RolePlan[], request: number, priority = false): void {
  const priorityTasks: Array<{ planId: string; request: number }> = [];
  for (const plan of nextPlans) {
    if (
      planDetailsLoaded[plan.id]
      || planDetailErrors[plan.id]
      || planDetailsLoading[plan.id]
      || planFullDetailsLoaded[plan.id]
      || planFullDetailsLoading[plan.id]
    ) continue;
    const existingIndex = planDetailQueue.findIndex((task) => task.planId === plan.id);
    if (existingIndex >= 0) {
      if (priority) priorityTasks.push(...planDetailQueue.splice(existingIndex, 1));
      continue;
    }
    if (queuedPlanDetailIds.has(plan.id)) continue;
    queuedPlanDetailIds.add(plan.id);
    const task = { planId: plan.id, request };
    if (priority) priorityTasks.push(task);
    else planDetailQueue.push(task);
  }
  if (priorityTasks.length) planDetailQueue = [...priorityTasks, ...planDetailQueue];
  window.setTimeout(drainPlanDetailQueue, 0);
}

function rebuildPlanDetailObserver(): void {
  planDetailObserver?.disconnect();
  planDetailObserver = null;
  const pendingPlans = renderedPlansForView.value.filter((plan) => !planDetailsLoaded[plan.id]);
  if (!pendingPlans.length) return;
  if (typeof IntersectionObserver === "undefined") {
    queuePlanDetails(pendingPlans.slice(0, 2), requestVersion);
    return;
  }
  planDetailObserver = new IntersectionObserver((entries) => {
    const visibleIds = new Set(entries.filter((entry) => entry.isIntersecting)
      .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)
      .slice(0, 10)
      .map((entry) => (entry.target as HTMLElement).dataset.planId || "")
      .filter(Boolean));
    queuePlanDetails(pendingPlans.filter((plan) => visibleIds.has(plan.id)), requestVersion, true);
  }, { rootMargin: "160px 0px" });
  for (const plan of pendingPlans) {
    const element = document.getElementById(planCardDomId(plan.id));
    if (element) planDetailObserver.observe(element);
  }
}

function schedulePlanDetailObserverRefresh(): void {
  void nextTick(rebuildPlanDetailObserver);
}

function applyPlanSnapshots(nextPlans: RolePlan[], replace: boolean, request: number): void {
  const unresolvedPlans = replace ? nextPlans : nextPlans.filter((plan) => !planDetailsLoaded[plan.id]);
  plans.value = replace ? unresolvedPlans : mergeKnowledgePage(plans.value, unresolvedPlans);
  if (replace) resetPlanMarkdownTeasers();
  for (const plan of unresolvedPlans) planDetailsLoaded[plan.id] = false;
  if (normalizedQuery.value) queuePlanDetails(unresolvedPlans, request);
  else schedulePlanDetailObserverRefresh();
}

function observeProgressiveSentinels(): void {
  planPageObserver?.disconnect();
  memoryPageObserver?.disconnect();
  if (typeof IntersectionObserver === "undefined" || !knowledgePageWorkAllowed()) return;
  const observesPreviousPlans = Boolean(planLoadPreviousSentinel.value && hasMoreRenderedPlansBefore.value);
  const observesNextPlans = Boolean(planLoadMoreSentinel.value && (hasMorePlans.value || hasMoreRenderedPlans.value));
  if (observesPreviousPlans || observesNextPlans) {
    planPageObserver = new IntersectionObserver((entries) => {
      const previousPlansIntersect = entries.some((entry) => (
        entry.target === planLoadPreviousSentinel.value && entry.isIntersecting
      ));
      if (previousPlansIntersect && knowledgeScrollDirection === "up" && !directoryJumpTargetId) {
        loadPreviousRenderedPlans();
      }
      const nextPlansIntersect = entries.some((entry) => (
        entry.target === planLoadMoreSentinel.value && entry.isIntersecting
      ));
      if (!shouldAutoLoadNextKnowledgeBatch(
        nextPlansIntersect,
        Boolean(directoryJumpTargetId)
      )) return;
      if (hasMoreRenderedPlans.value) loadMoreRenderedPlans();
    }, { rootMargin: `${PLAN_SCROLL_PREFETCH_PX}px 0px` });
    if (observesPreviousPlans && planLoadPreviousSentinel.value) {
      planPageObserver.observe(planLoadPreviousSentinel.value);
    }
    if (observesNextPlans && planLoadMoreSentinel.value) {
      planPageObserver.observe(planLoadMoreSentinel.value);
    }
  }
  if (memoryLoadMoreSentinel.value && (hasMoreMemory.value || hasMoreRenderedMemory.value)) {
    memoryPageObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      if (hasMoreRenderedMemory.value) loadMoreRenderedMemory();
      // Re-observing a visible sentinel after a failed page must not retry that cursor.
      if (memoryPageError.value) return;
      if (hasMoreMemory.value) void loadMoreMemory();
    }, { rootMargin: "700px 0px" });
    memoryPageObserver.observe(memoryLoadMoreSentinel.value);
  }
}

function scheduleProgressiveSentinelRefresh(): void {
  void nextTick(observeProgressiveSentinels);
}

function currentMemoryKind(): RoleMemoryKind {
  if (activeView.value === "consolidated_memory") return "consolidated";
  if (activeView.value === "archived") return "archived";
  return "recent";
}

function resetMemoryPageCounts(): void {
  memoryPageCounts.value = {};
  pendingMemoryConsolidationRuns.value = 0;
}

function clearUnavailablePlans(): void {
  const id = roleId.value;
  clearPreviewPrefix(["plan-list", String(route.query.source || ""), id]);
  scopedRoleKnowledge().forgetFocusedRolePlan(id, focusedPlanId.value || undefined);
  plans.value = [];
  planPreviewRows.value = [];
  planListReady.value = false;
  planNextCursor.value = "";
  planPageError.value = "";
  planListResultTotal.value = 0;
  planListStatusOptions.value = [];
  planListTagOptions.value = [];
  planListDialogOpen.value = false;
  feedbackFocusOpen.value = false;
  knowledgeCountsReady.value = false;
  resetPlanCollectionDiagnostics();
  resetPlanPageCounts();
  resetPlanAgentStatusState();
  resetPlanDetailHydration();
  resetPlanMediaLoadStates();
  resetPlanMarkdownTeasers();
  closePlanMediaPreview();
  closePlanMarkdownPreview();
}

function clearMemoryListSnapshot(): void {
  recentMemory.value = [];
  consolidatedMemory.value = [];
  archivedMemory.value = [];
  memoryPreviewRows.value = [];
  memoryNextCursor.value = "";
  memoryPageError.value = "";
  resetMemoryPageCounts();
  closeMemoryDetail();
}

function reportMemoryReadError(role: string, error: unknown, append = false): void {
  if (error instanceof ManagerRequestError && previewAccessDenied(error.status)) {
    clearPreviewPrefix(["memory-list", String(route.query.source || ""), role]);
    clearMemoryListSnapshot();
  } else if (append) {
    memoryPageError.value = userFacingError(error);
    return;
  }
  memoryError.value = userFacingError(error);
}

async function loadMoreMemory(limit = 24): Promise<void> {
  const selectedRoleId = roleId.value;
  const cursor = memoryNextCursor.value;
  const currentRequest = requestVersion;
  if (!selectedRoleId || !cursor || memoryLoading.value || !showsMemoryList.value || !knowledgePageWorkAllowed()) return;
  memoryPageError.value = "";
  const controller = beginMemoryListWork(false);
  try {
    const kind = currentMemoryKind();
    const page = await loadRoleMemoryPage(selectedRoleId, kind, cursor, limit, normalizedQuery.value, controller.signal);
    if (controller.signal.aborted || currentRequest !== requestVersion || selectedRoleId !== roleId.value || kind !== currentMemoryKind()) return;
    if (kind === "recent") recentMemory.value = mergeKnowledgePage(recentMemory.value, page.items);
    else if (kind === "consolidated") consolidatedMemory.value = mergeKnowledgePage(consolidatedMemory.value, page.items);
    else archivedMemory.value = mergeKnowledgePage(archivedMemory.value, page.items);
    memoryNextCursor.value = page.nextCursor;
    memoryPageCounts.value = { ...page.counts, request: currentRequest };
    if (page.nextCursor === cursor) {
      memoryPageError.value = isEnglish.value ? "The next page did not advance." : "本次读取没有翻到下一页。";
    }
  } catch (loadError) {
    if (!controller.signal.aborted && currentRequest === requestVersion) reportMemoryReadError(selectedRoleId, loadError, true);
  } finally {
    finishMemoryListWork(controller);
  }
}

function loadPreviousRenderedPlans(): void {
  if (!hasMoreRenderedPlansBefore.value) return;
  const anchorPlanId = renderedPlansForView.value[0]?.id || "";
  const anchor = anchorPlanId ? document.getElementById(planCardDomId(anchorPlanId)) : null;
  const anchorTop = anchor?.getBoundingClientRect().top;
  const previousWindow = previousKnowledgeRenderWindow(planRenderStart.value, planRenderLimit.value, 8);
  planRenderStart.value = previousWindow.start;
  planRenderLimit.value = previousWindow.count;
  knowledgeScrollDirection = "";
  void nextTick(() => {
    if (anchor && anchorTop !== undefined) {
      const nextAnchorTop = anchor.getBoundingClientRect().top;
      window.scrollBy({ top: nextAnchorTop - anchorTop, behavior: "auto" });
      lastKnowledgeScrollY = Math.max(0, window.scrollY);
    }
    schedulePlanCardObserverRefresh();
    schedulePlanDetailObserverRefresh();
    scheduleProgressiveSentinelRefresh();
  });
}

function loadMoreRenderedPlans(): void {
  const remainingPlans = Math.max(0, visiblePlansForView.value.length - planRenderStart.value);
  planRenderLimit.value = nextKnowledgeRenderLimit(
    planRenderLimit.value,
    remainingPlans,
    8
  );
  schedulePlanCardObserverRefresh();
  schedulePlanDetailObserverRefresh();
}

function canLoadMorePlans(): boolean {
  return Boolean(roleId.value && hasMorePlans.value && planListReady.value
    && !loading.value && !loadingMorePlans.value && !planEventRefresh.running
    && !planError.value && !planPageError.value && knowledgePageWorkAllowed());
}

async function loadMorePlans(limit = 50): Promise<void> {
  if (!canLoadMorePlans()) return;
  const selectedRoleId = roleId.value;
  const cursor = planNextCursor.value;
  const currentRequest = requestVersion;
  loadingMorePlans.value = true;
  const controller = new AbortController();
  planListAbort = controller;
  try {
    const page = await loadRolePlanPage(selectedRoleId, cursor, limit, {
      ...currentPlanPageFilter(),
      includeFacets: false
    }, controller.signal, () => {
      if (planListAbort === controller && !controller.signal.aborted
        && currentRequest === requestVersion && selectedRoleId === roleId.value) planCatalogInitializing.value = true;
    });
    if (controller.signal.aborted || currentRequest !== requestVersion || selectedRoleId !== roleId.value) return;
    applyPlanSnapshots(page.items, false, currentRequest);
    applyPlanCollectionDiagnostics(page, true);
    planEventReset.value = false;
    planPageCounts.value = page.counts;
    planListResultTotal.value = page.total;
    planNextCursor.value = page.nextCursor;
    planPageError.value = "";
  } catch (loadError) {
    if (!controller.signal.aborted && currentRequest === requestVersion) {
      if (loadError instanceof ManagerRequestError && previewAccessDenied(loadError.status)) {
        clearUnavailablePlans();
        planError.value = userFacingError(loadError);
      } else {
        planPageError.value = userFacingError(loadError);
      }
    }
  } finally {
    if (planListAbort === controller) {
      planListAbort = null;
      planCatalogInitializing.value = false;
      loadingMorePlans.value = false;
    }
    planEventRefresh.idle();
    scheduleProgressiveSentinelRefresh();
  }
}

function loadMoreRenderedMemory(): void {
  memoryRenderLimit.value = nextKnowledgeRenderLimit(
    memoryRenderLimit.value,
    visibleMemoryForView.value.length,
    24
  );
}

async function yieldToKnowledgePaint(): Promise<void> {
  await nextTick();
  await new Promise<void>((resolve) => {
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => resolve());
      return;
    }
    window.setTimeout(resolve, 0);
  });
}

// A user action loads at most one page; a nonempty cursor is not a prefetch request.

function retryPlanPages(): void {
  if (planError.value || !planListReady.value) { void refreshKnowledge(); return; }
  if (loading.value || loadingMorePlans.value || planEventRefresh.running) return;
  planPageError.value = "";
  void loadMorePlans(50);
}

function retryPlanDetails(plan: RolePlan): void {
  if (planDetailsLoading[plan.id] || planFullDetailsLoading[plan.id]) return;
  delete planDetailErrors[plan.id];
  if (expandedPlans[plan.id] || feedbackFocusActive(plan)) void loadFullPlanDetails(plan.id);
  else queuePlanDetails([plan], requestVersion, true);
}

async function refreshPlanKnowledge(selectedRoleId: string, currentRequest: number): Promise<void> {
  if (!showsPlanList.value) {
    plans.value = [];
    planListResultTotal.value = 0;
    planListStatusOptions.value = [];
    planListTagOptions.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  const filter = currentPlanPageFilter();
  const previewKey = ["plan-list", String(route.query.source || ""), selectedRoleId, JSON.stringify(filter)];
  planPreviewRows.value = readPreview<KnowledgePreviewRow[]>(previewKey) ?? [];
  const controller = new AbortController();
  planListAbort = controller;
  try {
    const result = await loadRolePlanPage(selectedRoleId, "", 8, filter, controller.signal, () => {
      if (planListAbort === controller && !controller.signal.aborted
        && currentRequest === requestVersion && selectedRoleId === roleId.value) planCatalogInitializing.value = true;
    });
    if (controller.signal.aborted || currentRequest !== requestVersion || selectedRoleId !== roleId.value) return;
    applyPlanSnapshots(result.items, true, currentRequest);
    planPreviewRows.value = [];
    if (!result.partial) writePreview(previewKey, result.items.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
    applyPlanCollectionDiagnostics(result);
    planListReady.value = true;
    planPageCounts.value = result.counts;
    planListResultTotal.value = result.total;
    planListStatusOptions.value = result.facets?.statuses || [];
    planListTagOptions.value = result.facets?.tags || [];
    planNextCursor.value = result.nextCursor;
  } catch (loadError) {
    if (!controller.signal.aborted && currentRequest === requestVersion) {
      if (loadError instanceof ManagerRequestError && previewAccessDenied(loadError.status)) {
        clearUnavailablePlans();
      }
      planError.value = userFacingError(loadError);
      planListReady.value = false;
    }
    return;
  } finally {
    if (planListAbort === controller) {
      planListAbort = null;
      planCatalogInitializing.value = false;
      loading.value = false;
    }
    planEventRefresh.idle();
    scheduleProgressiveSentinelRefresh();
  }
  if (currentRequest !== requestVersion || selectedRoleId !== roleId.value) return;
  refreshExpandedPlanAgentStatuses();
}

async function refreshMemoryKnowledge(selectedRoleId: string, currentRequest: number): Promise<void> {
  if (!showsMemoryList.value) {
    recentMemory.value = [];
    consolidatedMemory.value = [];
    archivedMemory.value = [];
    memoryLoading.value = false;
    return;
  }
  const controller = beginMemoryListWork(true);
  const kind = currentMemoryKind();
  const query = normalizedQuery.value;
  const previewKey = ["memory-list", String(route.query.source || ""), selectedRoleId, kind, query];
  memoryPreviewRows.value = readPreview<KnowledgePreviewRow[]>(previewKey) ?? [];
  try {
    const memory = await loadRoleMemoryPage(selectedRoleId, kind, "", 24, query, controller.signal);
    if (controller.signal.aborted || currentRequest !== requestVersion || selectedRoleId !== roleId.value || kind !== currentMemoryKind()) return;
    if (kind === "recent") {
      recentMemory.value = memory.items;
      consolidatedMemory.value = [];
      archivedMemory.value = [];
    } else if (kind === "consolidated") {
      consolidatedMemory.value = memory.items;
      recentMemory.value = [];
      archivedMemory.value = [];
    } else {
      archivedMemory.value = memory.items;
      recentMemory.value = [];
      consolidatedMemory.value = [];
    }
    memoryNextCursor.value = memory.nextCursor;
    memoryPageCounts.value = { ...memory.counts, request: currentRequest };
    memoryPreviewRows.value = [];
    writePreview(previewKey, memory.items.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
  } catch (loadError) {
    if (!controller.signal.aborted && currentRequest === requestVersion) reportMemoryReadError(selectedRoleId, loadError);
  } finally {
    finishMemoryListWork(controller);
  }
}

/**
 * Load the one addressed plan and open it.
 *
 * The catalog path is deliberately not reused: it pages a list, derives status and tag
 * options, and renders a directory. A focused plan needs none of that, and reusing the
 * paging call would also mean filtering by the current view, which can hide a plan the
 * user explicitly addressed.
 */
async function refreshFocusedPlan(selectedRoleId: string, currentRequest: number): Promise<void> {
  resetPlanCollectionDiagnostics();
  planError.value = "";
  const target = focusedPlanId.value;
  const cached = cachedFocusedRolePlan(selectedRoleId, target);
  if (cached) applyFocusedPlan(cached.plan);
  else if (plans.value.some(plan => plan.id !== target)) plans.value = [];
  const controller = new AbortController();
  planListAbort = controller;
  loading.value = true;
  const current = () => !controller.signal.aborted && currentRequest === requestVersion
    && selectedRoleId === roleId.value && focusedPlanId.value === target;
  try {
    const { plan, changed } = await loadFocusedRolePlan(selectedRoleId, target, cached, controller.signal);
    if (!current()) return;
    if (changed || !cached) applyFocusedPlan(plan);
  } catch (loadError) {
    if (current()) {
      if (loadError instanceof ManagerRequestError && previewAccessDenied(loadError.status)) clearUnavailablePlans();
      planError.value = userFacingError(loadError);
    }
  } finally {
    if (planListAbort === controller) {
      planListAbort = null;
      loading.value = false;
      planEventRefresh.idle();
    }
  }
}

function applyFocusedPlan(plan: RolePlan): void {
  plans.value = [plan];
  planListReady.value = true;
  planListResultTotal.value = 1;
  planNextCursor.value = "";
  planListStatusOptions.value = [];
  planListTagOptions.value = [];
  planRenderStart.value = 0;
  planDetailsLoaded[plan.id] = true;
  planFullDetailsLoaded[plan.id] = true;
  expandedPlans[plan.id] = true;
  delete planDetailErrors[plan.id];
  applyFeedbackDeliveryState(plan.id, plan.approval.latest);
  void refreshPlanMarkdownTeasers([plan], requestVersion);
}

async function refreshKnowledgeCounts(): Promise<void> {
  const selectedRoleId = roleId.value;
  if (!selectedRoleId || !knowledgePageWorkAllowed()) return;
  knowledgeCountsAbort?.abort();
  const controller = new AbortController();
  knowledgeCountsAbort = controller;
  const currentRequest = requestVersion;
  knowledgeCountsLoading.value = true;
  try {
    const counts = await loadRoleKnowledgeFileCounts(selectedRoleId, controller.signal);
    if (controller.signal.aborted || currentRequest !== requestVersion || selectedRoleId !== roleId.value) return;
    knowledgeCountsError.value = "";
    knowledgeCountsReady.value = true;
    if (!planListReady.value) {
      planPageCounts.value = {
        ...planPageCounts.value,
        total: counts.activePlans + counts.archivedPlans,
        current: counts.activePlans,
        plans: counts.activePlans,
        archived: counts.archivedPlans
      };
    }
    // The recent folder contains both recent and archived memories. Only a page
    // response knows the split. Keep it when a slower file count arrives.
    if (memoryPageCounts.value.request !== currentRequest) {
      memoryPageCounts.value = {
        recent: counts.recentMemory === 0 ? 0 : undefined,
        consolidated: counts.consolidatedMemory,
        archived: counts.recentMemory === 0 ? 0 : undefined,
        consolidationRuns: counts.consolidationRuns
      };
    }
  } catch (loadError) {
    if (!controller.signal.aborted && currentRequest === requestVersion && selectedRoleId === roleId.value) {
      knowledgeCountsError.value = userFacingError(loadError);
    }
  } finally {
    if (knowledgeCountsAbort === controller) {
      knowledgeCountsAbort = null;
      knowledgeCountsLoading.value = false;
    }
  }
}

async function refreshKnowledge(): Promise<void> {
  const selectedRoleId = roleId.value;
  if (!knowledgePageWorkAllowed()) {
    if (selectedRoleId && showsMemoryList.value) memoryFirstPagePending = true;
    return;
  }
  cancelMemoryListWork();
  cancelPlanListWork();
  planEventReset.value = false;
  const currentRequest = ++requestVersion;
  planPreviewRows.value = [];
  memoryPreviewRows.value = [];
  memoryPageError.value = "";
  planPageError.value = "";
  planListReady.value = false;
  knowledgeCountsReady.value = false;
  knowledgeCountsError.value = "";
  if (!selectedRoleId) {
    resetPlanCollectionDiagnostics();
    resetPlanMarkdownTeasers();
    resetPlanMediaLoadStates();
    resetPlanDetailHydration();
    resetPlanAgentStatusState();
    plans.value = [];
    recentMemory.value = [];
    consolidatedMemory.value = [];
    archivedMemory.value = [];
    planNextCursor.value = "";
    planListResultTotal.value = 0;
    planListStatusOptions.value = [];
    planListTagOptions.value = [];
    memoryNextCursor.value = "";
    planRenderStart.value = 0;
    resetPlanPageCounts();
    resetMemoryPageCounts();
    planError.value = "";
    memoryError.value = "";
    return;
  }
  resetPlanAgentStatusState();
  loadingMorePlans.value = false;
  planError.value = "";
  memoryError.value = "";
  memoryNextCursor.value = "";
  planRenderStart.value = 0;
  planRenderLimit.value = 8;
  memoryRenderLimit.value = 24;
  resetPlanMediaLoadStates();
  resetPlanDetailHydration();
  if (focusedPlanId.value) {
    if (planModule.value) await refreshFocusedPlan(selectedRoleId, currentRequest);
    return;
  }
  void refreshKnowledgeCounts();
  // Archives can show both lists. Each one publishes its own rows, errors and loading state.
  await Promise.all([
    showsPlanList.value && refreshPlanKnowledge(selectedRoleId, currentRequest),
    showsMemoryList.value && refreshMemoryKnowledge(selectedRoleId, currentRequest)
  ]);
  if (currentRequest === requestVersion && selectedRoleId === roleId.value
    && activeView.value === "recent_memory" && knowledgePageWorkAllowed() && !memoryError.value) {
    void refreshPendingMemoryConsolidationRuns(selectedRoleId).catch((loadError) => {
      if (currentRequest === requestVersion && selectedRoleId === roleId.value && knowledgePageWorkAllowed()) {
        memoryError.value = userFacingError(loadError);
      }
    });
  }
}

function retryMemoryList(): void {
  if (!roleId.value || !showsMemoryList.value || memoryLoading.value || !knowledgePageWorkAllowed()) return;
  memoryError.value = "";
  memoryPageError.value = "";
  memoryNextCursor.value = "";
  void refreshMemoryKnowledge(roleId.value, requestVersion);
}

watch([activeView, query], () => {
  cancelMemoryListWork();
  cancelPlanListWork();
  planPageError.value = "";
  planListReady.value = false;
  knowledgeCountsReady.value = false;
  knowledgeCountsError.value = "";
  requestVersion += 1;
  loading.value = false;
  loadingMorePlans.value = false;
  planNextCursor.value = "";
  memoryNextCursor.value = "";
  memoryPageError.value = "";
  planDetailQueue = [];
  queuedPlanDetailIds.clear();
  schedulePlanDetailObserverRefresh();
  scheduleProgressiveSentinelRefresh();
  if (knowledgeFilterTimer) window.clearTimeout(knowledgeFilterTimer);
  knowledgeFilterTimer = window.setTimeout(() => void refreshKnowledge(), 180);
});

watch([hasMorePlans, hasMoreMemory, hasMoreRenderedPlansBefore, hasMoreRenderedPlans, hasMoreRenderedMemory], () => {
  scheduleProgressiveSentinelRefresh();
});

watch(
  [roleId, () => String(route.query.source || ""), focusedPlanId],
  ([nextRoleId, source], [previousRoleId, previousSource]) => {
    if (nextRoleId !== previousRoleId || source !== previousSource) {
      cancelMemoryListWork();
      cancelPlanListWork();
      requestVersion++;
      plans.value = [];
      planPreviewRows.value = [];
      planNextCursor.value = "";
      planListReady.value = false;
      planListResultTotal.value = 0;
      planListStatusOptions.value = [];
      planListTagOptions.value = [];
      planError.value = "";
      planPageError.value = "";
      planListSortMode.value = "status";
      planListHiddenStatuses.value = [];
      planListSelectedTags.value = [];
      planListDraftSortMode.value = "status";
      planListDraftHiddenStatuses.value = [];
      planListDraftSelectedTags.value = [];
      planListTagQuery.value = "";
      planListDialogOpen.value = false;
      resetApprovalAttachmentState();
      clearMemoryListSnapshot();
      closePlanMediaPreview();
      closePlanMarkdownPreview();
    }
    if (nextRoleId) void refreshKnowledge();
  }
);

function stepColor(plan: RolePlan, step: RolePlanStep): string {
  if (stepIsBlocked(plan, step)) return "error";
  if (step.completedAt) return "success";
  if (step.id === plan.currentStepId) return "primary";
  return "grey";
}

function currentStep(plan: RolePlan): RolePlanStep | undefined {
  return plan.steps.find((step) => step.id === plan.currentStepId)
    || plan.currentStepPreview;
}

function planStepCount(plan: RolePlan): number {
  return Number.isFinite(plan.stepCount) ? Number(plan.stepCount) : plan.steps.length;
}

function blocker(plan: RolePlan): string {
  if (plan.presentation.approval.state !== "ready") return "";
  return currentStep(plan)?.blockedBy || plan.blockedBy || "";
}

function stepIsBlocked(plan: RolePlan, step: RolePlanStep): boolean {
  return plan.presentation.approval.state === "ready" && step.id === currentStep(plan)?.id;
}

function completedSteps(plan: RolePlan): number {
  return Number.isFinite(plan.completedStepCount)
    ? Number(plan.completedStepCount)
    : plan.steps.filter((step) => Boolean(step.completedAt)).length;
}

function progressValue(plan: RolePlan): number {
  const total = planStepCount(plan);
  return total ? Math.round(completedSteps(plan) * 100 / total) : 0;
}

function currentStepPosition(plan: RolePlan): number {
  if (Number.isFinite(plan.currentStepPosition)) return Number(plan.currentStepPosition);
  const index = plan.steps.findIndex((step) => step.id === plan.currentStepId);
  return index >= 0 ? index + 1 : 0;
}

function formatDate(value: string | undefined): string {
  if (!value) return t("未记录");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateFormatter.value.format(date);
}

function formatMemoryRemaining(milliseconds: number): string {
  const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return isEnglish.value ? `${minutes} min` : `${minutes} 分钟`;
  if (minutes === 0) return isEnglish.value ? `${hours} hr` : `${hours} 小时`;
  return isEnglish.value ? `${hours} hr ${minutes} min` : `${hours} 小时 ${minutes} 分钟`;
}

const nextMemoryConsolidationTriggerMemory = computed(() => {
  if (activeView.value !== "recent_memory" || normalizedQuery.value || memoryLoading.value || hasMoreMemory.value) return undefined;
  return recentMemory.value.find((memory) => memory.lifecycle?.triggersNextConsolidation === true);
});

const nextMemoryConsolidationTriggerAt = computed(() => {
  const memory = nextMemoryConsolidationTriggerMemory.value;
  return memory ? Date.parse(memory.lifecycle?.consolidationTriggerAt || "") : Number.NaN;
});

const memoryIdsEnteringNextConsolidation = computed(() => {
  const triggerAt = nextMemoryConsolidationTriggerAt.value;
  if (!Number.isFinite(triggerAt)) return new Set<string>();
  const remaining = triggerAt - memoryClock.value;
  if (remaining >= 24 * 60 * 60_000) return new Set<string>();
  return new Set(recentMemory.value
    .filter((memory) => memory.lifecycle?.willEnterNextConsolidation === true)
    .map((memory) => memory.id));
});

const recentMemoryConsolidationNotice = computed(() => {
  const nextTriggerAt = nextMemoryConsolidationTriggerAt.value;
  if (!Number.isFinite(nextTriggerAt)) return "";
  const remaining = nextTriggerAt - memoryClock.value;
  if (remaining <= 0 && pendingMemoryConsolidationRuns.value > 0) return isEnglish.value
    ? "Triggered; consolidation is in progress"
    : "已触发，正在沉淀";
  if (remaining <= 0) return isEnglish.value
    ? "Time until trigger: 0 min (trigger time reached)"
    : "距离触发还剩 0 分钟（已到触发时间）";
  if (remaining >= 24 * 60 * 60_000) return "";
  return isEnglish.value
    ? `Time until trigger: ${formatMemoryRemaining(remaining)}`
    : `距离触发还剩 ${formatMemoryRemaining(remaining)}`;
});

function planDirectorySortValue(plan: RolePlan): string {
  return formatPlanDirectorySortLabel(
    plan,
    planListSortMode.value,
    Date.now(),
    isEnglish.value ? "en" : "zh"
  );
}

function planDirectorySortTitle(plan: RolePlan): string {
  return formatPlanDirectorySortLabelTitle(
    plan,
    planListSortMode.value,
    Date.now(),
    isEnglish.value ? "en" : "zh"
  );
}

function planDirectorySortStyle(plan: RolePlan): Record<string, string> {
  return planStatusStyle(planDirectorySortPalette(plan, planListSortMode.value));
}

function planAttachmentUrl(planId: string, attachmentId: string): string {
  return managerResourceUrl(
    `/api/roles/${encodeURIComponent(roleId.value)}/plans/${encodeURIComponent(planId)}/attachments/${encodeURIComponent(attachmentId)}`
  );
}

function planVideoThumbnailUrl(planId: string, attachmentId: string): string {
  return `${planAttachmentUrl(planId, attachmentId)}#t=0.001`;
}

function planVideoDurationKey(planId: string, attachmentId: string): string {
  return `${roleId.value}:${planId}:${attachmentId}`;
}

function capturePlanVideoDuration(planId: string, attachmentId: string, event: Event): void {
  const video = event.currentTarget as HTMLVideoElement;
  if (!Number.isFinite(video.duration) || video.duration < 0) return;
  planVideoDurations[planVideoDurationKey(planId, attachmentId)] = video.duration;
}

function displayedPlanVideoDuration(planId: string, attachmentId: string): string {
  return formatPlanVideoDuration(planVideoDurations[planVideoDurationKey(planId, attachmentId)]);
}

function planMarkdownTeaserKey(planId: string, attachmentId: string): string {
  return `${planId}\u001f${attachmentId}`;
}

function planMarkdownTeaser(planId: string, attachmentId: string): PlanMarkdownTeaserState {
  return planMarkdownTeasers[planMarkdownTeaserKey(planId, attachmentId)] || { text: "", loading: true };
}

function resetPlanMarkdownTeasers(): void {
  planMarkdownTeaserAbort?.abort();
  planMarkdownTeaserAbort = null;
  for (const key of Object.keys(planMarkdownTeasers)) delete planMarkdownTeasers[key];
}

function responseTextPrefix(response: Response, byteLimit: number): Promise<string> {
  return responseTextByByteLimit(response, byteLimit, true);
}

function responseTextWithinLimit(response: Response, byteLimit: number, overflowMessage: string): Promise<string> {
  return responseTextByByteLimit(response, byteLimit, false, overflowMessage);
}

async function loadPlanMarkdownTeaser(
  plan: RolePlan,
  attachment: PlanAttachmentPresentation,
  request: number,
  signal: AbortSignal
): Promise<void> {
  const key = planMarkdownTeaserKey(plan.id, attachment.id);
  const state = reactive<PlanMarkdownTeaserState>({ text: "", loading: true });
  planMarkdownTeasers[key] = state;
  if (attachment.size > PLAN_MARKDOWN_PREVIEW_MAX_BYTES) {
    state.text = t("Markdown 文件过大，无法在页面内预览，请下载原文件。");
    state.loading = false;
    return;
  }
  try {
    const response = await fetch(planAttachmentUrl(plan.id, attachment.id), {
      headers: { accept: "text/markdown, text/plain;q=0.9" },
      signal
    });
    if (!response.ok) throw new Error(String(response.status));
    const source = await responseTextPrefix(response, PLAN_MARKDOWN_TEASER_READ_BYTES);
    if (signal.aborted || request !== requestVersion || planMarkdownTeasers[key] !== state) return;
    state.text = planMarkdownPreviewExcerpt(source);
  } catch {
    if (signal.aborted || request !== requestVersion || planMarkdownTeasers[key] !== state) return;
  } finally {
    if (planMarkdownTeasers[key] === state) state.loading = false;
  }
}

async function refreshPlanMarkdownTeasers(nextPlans: RolePlan[], request: number, reset = false): Promise<void> {
  if (reset) resetPlanMarkdownTeasers();
  const controller = planMarkdownTeaserAbort || new AbortController();
  planMarkdownTeaserAbort = controller;
  const markdownAttachments = nextPlans.flatMap((plan) => plan.attachments
    .filter((attachment) => attachment.kind === "file" && isPlanMarkdownAttachment(attachment.name, attachment.mimeType))
    .filter((attachment) => !planMarkdownTeasers[planMarkdownTeaserKey(plan.id, attachment.id)])
    .map((attachment) => ({ plan, attachment })));
  await Promise.allSettled(markdownAttachments.map(({ plan, attachment }) => (
    loadPlanMarkdownTeaser(plan, attachment, request, controller.signal)
  )));
}

function planMediaLoadKey(planId: string, attachmentId: string): string {
  return `${planId}\u001f${attachmentId}`;
}

function planMediaLoadState(planId: string, attachmentId: string): PlanMediaLoadState {
  return planMediaLoadStates[planMediaLoadKey(planId, attachmentId)] || "loading";
}

function setPlanMediaLoadState(planId: string, attachmentId: string, state: PlanMediaLoadState): void {
  planMediaLoadStates[planMediaLoadKey(planId, attachmentId)] = state;
}

function resetPlanMediaLoadStates(): void {
  for (const key of Object.keys(planMediaLoadStates)) delete planMediaLoadStates[key];
}

function openPlanMediaPreview(plan: RolePlan, attachment: PlanAttachmentPresentation): void {
  if (attachment.kind !== "image" && attachment.kind !== "video") return;
  planAttachmentPreview.value = {
    name: attachment.name,
    url: planAttachmentUrl(plan.id, attachment.id),
    kind: attachment.kind
  };
}

function closePlanMediaPreview(): void {
  planAttachmentPreview.value = null;
}

async function openPlanMarkdownPreview(plan: RolePlan, attachment: PlanAttachmentPresentation): Promise<void> {
  if (attachment.kind !== "file" || !isPlanMarkdownAttachment(attachment.name, attachment.mimeType)) return;
  planMarkdownPreviewAbort?.abort();
  const controller = new AbortController();
  planMarkdownPreviewAbort = controller;
  const preview = reactive({
    name: attachment.name,
    url: planAttachmentUrl(plan.id, attachment.id),
    html: "",
    error: "",
    loading: true
  });
  planMarkdownPreview.value = preview;
  if (attachment.size > PLAN_MARKDOWN_PREVIEW_MAX_BYTES) {
    preview.error = t("Markdown 文件过大，无法在页面内预览，请下载原文件。");
    preview.loading = false;
    return;
  }
  try {
    const response = await fetch(preview.url, {
      headers: { accept: "text/markdown, text/plain;q=0.9" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${t("Markdown 预览加载失败")} (${response.status})`);
    const source = await responseTextWithinLimit(
      response,
      PLAN_MARKDOWN_PREVIEW_MAX_BYTES,
      t("Markdown 文件过大，无法在页面内预览，请下载原文件。")
    );
    if (controller.signal.aborted || planMarkdownPreview.value !== preview) return;
    preview.html = renderPlanMarkdownPreview(source);
  } catch (previewError) {
    if (controller.signal.aborted || planMarkdownPreview.value !== preview) return;
    preview.error = previewError instanceof Error ? previewError.message : t("Markdown 预览加载失败");
  } finally {
    if (planMarkdownPreview.value === preview) preview.loading = false;
  }
}

function closePlanMarkdownPreview(): void {
  planMarkdownPreviewAbort?.abort();
  planMarkdownPreviewAbort = null;
  planMarkdownPreview.value = null;
}

function feedbackRecordLabel(feedback: RolePlanFeedback): string {
  if (feedback.author === "agent") return isEnglish.value ? "Agent reply" : "Agent 回复";
  if (feedback.author === "system") return isEnglish.value ? "System record" : "系统记录";
  if (feedback.kind === "guidance") return isEnglish.value ? "Your guidance" : "你的引导";
  return isEnglish.value ? "Your approval feedback" : "你的审批意见";
}

function approvalRecordsForDisplay(plan: RolePlan): RolePlanFeedback[] {
  const records = plan.approval.records?.length
    ? plan.approval.records
    : plan.approval.latest
      ? [plan.approval.latest]
      : [];
  return records
    .filter((feedback) => feedback.kind === "approval_suggestion" || feedback.kind === "approval_response")
    .reverse();
}

function guidanceRecordsForDisplay(plan: RolePlan): RolePlanFeedback[] {
  const records = plan.approval.records?.length
    ? plan.approval.records
    : plan.approval.latest
      ? [plan.approval.latest]
      : [];
  return records
    .filter((feedback) => feedback.kind === "guidance" || feedback.kind === "guidance_response")
    .reverse();
}

const historyAgentPending = reactive<Record<string, boolean>>({});
const historyAgentErrors = reactive<Record<string, string>>({});
function historyActorLabel(record: RolePlanHistoryRecord): string {
  const actor = record.actor;
  if (!actor || actor.kind === "unknown") return isEnglish.value ? "Unknown source" : "来源未知";
  const name = actor.kind === "user" ? (isEnglish.value ? "User" : "用户")
    : actor.displayName || (actor.kind === "system" ? (isEnglish.value ? "System" : "系统") : actor.sessionId || "Agent");
  const channel = actor.channel || actor.agentType;
  return channel ? `${name} (${channel})` : name;
}
function historyActorCanOpen(record: RolePlanHistoryRecord): boolean {
  return record.actor?.kind === "agent" && Boolean(record.actor.sessionId)
    && ["codex", "dsh", "antigravity"].includes(record.actor.agentType || "");
}
async function openHistoryActor(plan: RolePlan, record: RolePlanHistoryRecord): Promise<void> {
  const key = `${plan.id}/${record.id}`;
  if (historyAgentPending[key]) return;
  historyAgentPending[key] = true;
  delete historyAgentErrors[key];
  try { await openPlanHistoryAgent(roleId.value, plan.id, record.id); }
  catch (error) { historyAgentErrors[key] = userFacingError(error); }
  finally { historyAgentPending[key] = false; }
}

function planHistoryLabel(record: RolePlanHistoryRecord): string {
  if (record.kind === "created") return t("创建计划");
  if (record.kind === "archived") return t("归档计划");
  return t("更新计划");
}

function planHistoryApprovalSteps(record: RolePlanHistoryRecord): RolePlanStep[] {
  return Array.isArray(record.after.steps)
    ? record.after.steps.filter((step) => Boolean(step.approvalRequest))
    : [];
}

function planApprovalContractsForHistory(plan: RolePlan): RolePlanStep[] {
  return plan.steps.filter((step) => Boolean(step.approvalRequest));
}

function planHistoryCurrentStep(record: RolePlanHistoryRecord): RolePlanStep | undefined {
  return record.after.steps.find((step) => step.id === record.after.currentStepId);
}

function planAcceptsGuidance(plan: RolePlan): boolean {
  return plan.presentation.acceptsGuidance === true && plan.presentation.approval.state === "none";
}

function planStatusLabel(plan: RolePlan): string {
  return planStatusLabelForDisplay(plan.presentation, isEnglish.value ? "en" : "zh");
}

function planStatusDescription(plan: RolePlan): string {
  return planStatusDescriptionForDisplay(plan.presentation, isEnglish.value ? "en" : "zh");
}

function planStatusOptionLabel(option: PlanStatusOption): string {
  return planStatusLabelForDisplay(option, isEnglish.value ? "en" : "zh");
}

function planStatusOptionDescription(option: PlanStatusOption): string {
  return planStatusDescriptionForDisplay(option, isEnglish.value ? "en" : "zh");
}

function planCardDomId(planId: string): string {
  return `plan-card-${encodeURIComponent(planId)}`;
}

async function loadFullPlanDetails(planId: string): Promise<void> {
  const selectedRoleId = roleId.value;
  const currentRequest = requestVersion;
  if (
    !selectedRoleId
    || planDetailErrors[planId]
    || (planFullDetailsLoaded[planId] && plans.value.find(plan => plan.id === planId)?.detailLevel === "full")
    || planFullDetailsLoading[planId]
    || !plans.value.some((plan) => plan.id === planId)
  ) return;
  const queuedIndex = planDetailQueue.findIndex((task) => task.planId === planId);
  if (queuedIndex >= 0) planDetailQueue.splice(queuedIndex, 1);
  queuedPlanDetailIds.delete(planId);
  planFullDetailsLoading[planId] = true;
  try {
    const plan = await loadRolePlan(selectedRoleId, planId);
    if (currentRequest !== requestVersion || selectedRoleId !== roleId.value) return;
    plans.value = mergeKnowledgePage(plans.value, [plan]);
    planDetailsLoaded[planId] = true;
    planFullDetailsLoaded[planId] = true;
    delete planDetailErrors[planId];
    applyFeedbackDeliveryState(plan.id, plan.approval.latest);
    void refreshPlanMarkdownTeasers([plan], currentRequest);
  } catch (loadError) {
    if (currentRequest === requestVersion) {
      planDetailErrors[planId] = userFacingError(loadError);
    }
  } finally {
    if (currentRequest === requestVersion) planFullDetailsLoading[planId] = false;
  }
}

function togglePlan(plan: RolePlan): void {
  const expanded = !expandedPlans[plan.id];
  expandedPlans[plan.id] = expanded;
  if (expanded) {
    delete planDetailErrors[plan.id];
    void loadFullPlanDetails(plan.id);
    if (!planAgentStatusIsFresh(plan.id)) void refreshPlanAgentStatuses([plan.id], true);
    void refreshPlanApproval(plan.id);
  }
}

function togglePlanWorkHistory(plan: RolePlan): void {
  const expanded = !planWorkHistoryExpanded[plan.id];
  planWorkHistoryExpanded[plan.id] = expanded;
  if (expanded) void refreshPlanHistory(plan.id);
}

function planDirectoryStyle(plan: RolePlan): Record<string, string> {
  return { "--plan-tone": plan.presentation.palette.accent };
}

function planListSortLabelFor(mode: PlanListSortMode): string {
  if (mode === "updated") return t("时间排序");
  if (mode === "importance") return t("重要程度");
  if (mode === "urgency") return t("紧急程度");
  return t("标记排序");
}

function planListSortIconFor(mode: PlanListSortMode): string {
  if (mode === "updated") return "mdi-clock-outline";
  if (mode === "importance") return "mdi-star-outline";
  if (mode === "urgency") return "mdi-calendar-clock-outline";
  return "mdi-sort-variant";
}

const planListSortLabel = computed(() => planListSortLabelFor(planListSortMode.value));
const quickSortTarget = computed<PlanListSortMode>(() => planListSortMode.value === "updated" ? "importance" : "updated");
const quickStatuses = computed(() => planListStatusOptions.value.filter(option => option.count > 0));
const singleStatus = computed(() => {
  if (!planListHiddenStatuses.value.length) return;
  const visible = planListStatusOptions.value.filter(option => !planListHiddenStatuses.value.includes(option.status));
  return visible.length === 1 ? visible[0].status : undefined;
});
const planListHasFilters = computed(() => planListHiddenStatuses.value.length > 0 || planListSelectedTags.value.length > 0);
const planListDraftSortLabel = computed(() => planListSortLabelFor(planListDraftSortMode.value));
const planListDraftHasFilters = computed(() => planListDraftHiddenStatuses.value.length > 0 || planListDraftSelectedTags.value.length > 0);
const planListActiveFilterCount = computed(() => (planListHiddenStatuses.value.length ? 1 : 0) + planListSelectedTags.value.length);
const planListDraftActiveFilterCount = computed(() => (planListDraftHiddenStatuses.value.length ? 1 : 0) + planListDraftSelectedTags.value.length);
const normalizedPlanListTagQuery = computed(() => (planListTagQuery.value || "").trim().toLocaleLowerCase());
const visiblePlanListTagOptions = computed(() => {
  if (!normalizedPlanListTagQuery.value) return planListTagOptions.value;
  return planListTagOptions.value.filter((option) => option.tag.toLocaleLowerCase().includes(normalizedPlanListTagQuery.value));
});

function ensurePlanListDialogContentCached(): void {
  if (planListDialogContentCached.value || planListDialogContentRequest) return;
  planListDialogContentRequest = (async () => {
    await nextTick();
    await yieldToKnowledgePaint();
    if (planDirectoryMounted) planListDialogContentCached.value = true;
  })().finally(() => {
    planListDialogContentRequest = null;
  });
}

function openPlanListDialog(): void {
  planListDraftSortMode.value = planListSortMode.value;
  planListDraftHiddenStatuses.value = [...planListHiddenStatuses.value];
  planListDraftSelectedTags.value = [...planListSelectedTags.value];
  planListTagQuery.value = "";
  planListTagDisplayLimit.value = 40;
  planListDialogOpen.value = true;
  ensurePlanListDialogContentCached();
}

function applyPlanListDialog(): void {
  planListSortMode.value = planListDraftSortMode.value;
  planListHiddenStatuses.value = [...planListDraftHiddenStatuses.value];
  planListSelectedTags.value = [...planListDraftSelectedTags.value];
  planListDialogOpen.value = false;
  refreshPlanFilters();
}

function selectPlanStatus(status?: string): void {
  const reset = !status || singleStatus.value === status;
  if (reset && !planListHiddenStatuses.value.length) return;
  planListHiddenStatuses.value = reset ? [] : planListStatusOptions.value
    .filter(option => option.status !== status).map(option => option.status);
  refreshPlanFilters();
}

function switchQuickSort(): void {
  planListSortMode.value = quickSortTarget.value;
  refreshPlanFilters();
}

function refreshPlanFilters(): void {
  if (knowledgeFilterTimer) {
    window.clearTimeout(knowledgeFilterTimer);
    knowledgeFilterTimer = 0;
  }
  void refreshKnowledge();
}

function togglePlanListStatus(status: string): void {
  const isVisible = !planListDraftHiddenStatuses.value.includes(status);
  const visibleCount = planListStatusOptions.value.length - planListDraftHiddenStatuses.value.length;
  if (isVisible && visibleCount <= 1) return;
  planListDraftHiddenStatuses.value = planListDraftHiddenStatuses.value.includes(status)
    ? planListDraftHiddenStatuses.value.filter((item) => item !== status)
    : [...planListDraftHiddenStatuses.value, status];
}

function clearPlanListFilters(): void {
  planListDraftHiddenStatuses.value = [];
  planListDraftSelectedTags.value = [];
  planListTagQuery.value = "";
}

function togglePlanListTag(tag: string): void {
  planListDraftSelectedTags.value = planListDraftSelectedTags.value.includes(tag)
    ? planListDraftSelectedTags.value.filter((item) => item !== tag)
    : [...planListDraftSelectedTags.value, tag];
}

function planListStatusIsOnlyVisible(status: string): boolean {
  return !planListDraftHiddenStatuses.value.includes(status)
    && planListStatusOptions.value.length - planListDraftHiddenStatuses.value.length <= 1;
}

async function focusPlanCardAfterDirectoryJump(planId: string, reduceMotion: boolean): Promise<void> {
  await yieldToKnowledgePaint();
  let target = document.getElementById(planCardDomId(planId));
  if (!target) {
    // The card window can take one additional frame to mount after a large directory jump.
    await yieldToKnowledgePaint();
    target = document.getElementById(planCardDomId(planId));
  }
  if (!target) return;
  holdDirectoryJumpTarget(planId, !reduceMotion);
  target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  target.focus({ preventScroll: true });
  schedulePlanCardObserverRefresh();
  schedulePlanDetailObserverRefresh();
}

function jumpToPlan(event: MouseEvent, plan: RolePlan): void {
  event.preventDefault();
  const targetIndex = visiblePlansForView.value.findIndex((item) => item.id === plan.id);
  if (targetIndex < 0) return;
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  activeDirectoryPlanId.value = plan.id;
  planRenderStart.value = Math.max(0, targetIndex);
  planRenderLimit.value = 8;
  queuePlanDetails([plan], requestVersion, true);
  void focusPlanCardAfterDirectoryJump(plan.id, reduceMotion);
}

function isApprovalStep(plan: RolePlan, step: RolePlanStep): boolean {
  if (plan.presentation.approval.state === "none") return false;
  return step.id === (plan.presentation.approval.stepId || currentStep(plan)?.id);
}

function approvalMissingLabel(field: string): string {
  const labels: Record<string, string> = {
    approver: "审批人 / 责任人",
    request: "批准、调整或否决的具体决定",
    recommendation: "推荐方案",
    alternatives: "必要备选",
    reason: "审批原因",
    affectedActions: "文件、命令或外部变更",
    validation: "验证方式",
    rollback: "回退方案",
    outOfScope: "明确不在范围内的内容",
    requestedAt: "最近审批请求时间",
    source: "来源消息 ID 或 feedback ID",
    responseStatus: "当前回执状态"
  };
  return t(labels[field] || field);
}

function approvalFileAction(action: string): string {
  return t({ create: "新建", modify: "修改", delete: "删除", move: "移动" }[action] || action);
}

async function feedbackIntentSignature(value: unknown): Promise<string> {
  const source = JSON.stringify(value);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // 普通 HTTP 和部分 WebView 没有 Web Crypto；使用稳定摘要，不阻断计划引导提交。
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(8);
}

function clearFeedbackRequestId(planId: string): void {
  approvalRequestIds[planId] = "";
  approvalRequestSignatures[planId] = "";
  planFeedbackMutationLedger.complete(roleId.value, planId);
}

function feedbackRequestId(planId: string, signature: string): string {
  const existing = approvalRequestIds[planId];
  if (existing && approvalRequestSignatures[planId] === signature) return existing;
  const pending = planFeedbackMutationLedger.retain(roleId.value, planId, signature);
  approvalRequestIds[planId] = pending.feedbackId;
  approvalRequestSignatures[planId] = signature;
  return pending.feedbackId;
}

function approvalAttachmentsFor(planId: string): ApprovalAttachmentDraft[] {
  return approvalAttachments[planId] || [];
}

function approvalAttachmentError(planId: string, zh: string, en: string): void {
  approvalNotices[planId] = { tone: "error", text: isEnglish.value ? en : zh };
}

function attachmentDraftId(): string {
  return browserUuid();
}

function clipboardImageName(mimeType: string, index: number): string {
  const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : mimeType === "image/gif" ? "gif" : "png";
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `clipboard-${stamp}${index > 0 ? `-${index + 1}` : ""}.${extension}`;
}

function clipboardAttachmentName(file: File, kind: "file" | "image", index: number): string {
  if (kind === "image") return clipboardImageName(file.type, index);
  return file.name || `clipboard-attachment-${index + 1}`;
}

function addApprovalFiles(planId: string, files: File[], fromClipboard = false): void {
  if (!files.length || approvalPending[planId]) return;
  const current = approvalAttachmentsFor(planId);
  const oversized = files.find((file) => file.size > PLAN_FEEDBACK_ATTACHMENT_MAX_BYTES);
  if (oversized) {
    approvalAttachmentError(
      planId,
      `附件「${oversized.name || "未命名文件"}」超过 10 MB。`,
      `Attachment “${oversized.name || "unnamed file"}” exceeds 10 MB.`
    );
    return;
  }
  const total = current.reduce((sum, item) => sum + item.size, 0) + files.reduce((sum, file) => sum + file.size, 0);
  if (total > PLAN_FEEDBACK_ATTACHMENTS_MAX_BYTES) {
    approvalAttachmentError(planId, "附件总大小不能超过 25 MB。", "Attachments cannot exceed 25 MB in total.");
    return;
  }
  const additions = files.map((file, index) => {
    const kind = file.type.startsWith("image/") ? "image" : "file";
    return {
      id: attachmentDraftId(),
      file: markRaw(file),
      name: fromClipboard
        ? clipboardAttachmentName(file, kind, index)
        : file.name || `attachment-${current.length + index + 1}`,
      size: file.size,
      mimeType: file.type,
      kind,
      previewUrl: kind === "image" ? URL.createObjectURL(file) : undefined
    } satisfies ApprovalAttachmentDraft;
  });
  approvalAttachments[planId] = [...current, ...additions];
  if (approvalNotices[planId]?.tone === "error") delete approvalNotices[planId];
}

function releaseAttachmentDrafts(drafts: ApprovalAttachmentDraft[]): void {
  for (const draft of drafts) {
    if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
  }
}

function removeApprovalAttachment(planId: string, attachmentId: string): void {
  if (approvalPending[planId]) return;
  const current = approvalAttachmentsFor(planId);
  const removed = current.find((item) => item.id === attachmentId);
  if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
  approvalAttachments[planId] = current.filter((item) => item.id !== attachmentId);
}

function takeApprovalAttachments(planId: string): ApprovalAttachmentDraft[] {
  const current = approvalAttachmentsFor(planId);
  approvalAttachments[planId] = [];
  return current;
}

function clearApprovalAttachments(planId: string): void {
  releaseAttachmentDrafts(approvalAttachmentsFor(planId));
  approvalAttachments[planId] = [];
}

function clearSubmittedApprovalAttachments(planId: string): void {
  releaseAttachmentDrafts(submittedApprovalAttachments.get(planId) || []);
  submittedApprovalAttachments.delete(planId);
}

function restoreSubmittedApprovalAttachments(planId: string): void {
  const submitted = submittedApprovalAttachments.get(planId);
  if (!submitted) return;
  approvalAttachments[planId] = submitted;
  submittedApprovalAttachments.delete(planId);
}

function resetApprovalAttachmentState(): void {
  for (const drafts of Object.values(approvalAttachments)) releaseAttachmentDrafts(drafts);
  for (const drafts of submittedApprovalAttachments.values()) releaseAttachmentDrafts(drafts);
  for (const key of Object.keys(approvalAttachments)) delete approvalAttachments[key];
  for (const key of Object.keys(approvalDeliveryPending)) delete approvalDeliveryPending[key];
  for (const key of Object.keys(approvalRequestIds)) delete approvalRequestIds[key];
  for (const key of Object.keys(approvalRequestSignatures)) delete approvalRequestSignatures[key];
  for (const key of Object.keys(approvalRevisions)) delete approvalRevisions[key];
  for (const key of Object.keys(approvalEditing)) delete approvalEditing[key];
  for (const key of Object.keys(approvalReloadRequired)) delete approvalReloadRequired[key];
  for (const key of Object.keys(approvalRestoredFeedback)) delete approvalRestoredFeedback[key];
  for (const key of Object.keys(approvalReuseAttachments)) delete approvalReuseAttachments[key];
  submittedApprovalTexts.clear();
  submittedApprovalAttachments.clear();
}

function formatAttachmentSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 102.4) / 10} KB`;
  return `${Math.round(size / 1024 / 102.4) / 10} MB`;
}

function allApprovalMentionCandidates(plan: RolePlan) {
  return planAttachmentMentionCandidates(plan.attachments);
}

function attachmentContentBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",", 2)[1] || "");
    reader.onerror = () => reject(reader.error || new Error("Unable to read attachment."));
    reader.readAsDataURL(file);
  });
}

async function approvalAttachmentUploads(planId: string): Promise<PlanFeedbackAttachmentUpload[]> {
  return Promise.all(approvalAttachmentsFor(planId).map(async (attachment) => ({
    kind: attachment.kind,
    name: attachment.name,
    mimeType: attachment.mimeType || undefined,
    contentBase64: await attachmentContentBase64(attachment.file)
  })));
}

function approvalResponseStatusLabel(status: RolePlanApprovalContract["responseStatus"]): string {
  return t({
    pending: "等待审批回执",
    approved: "已批准",
    rejected: "已否决",
    changes_requested: "要求调整方案",
    cancelled: "已取消"
  }[String(status)] || "未记录回执状态");
}

function approvalFeedbackBaseAvailable(plan: RolePlan): boolean {
  const approval = plan.presentation.approval;
  return Boolean(approval.stepId) && approval.enabled;
}

function feedbackFocusReadReady(plan: RolePlan): boolean {
  return !feedbackFocusActive(plan) || Boolean(!loading.value && plan.detailLevel === "full" && planFullDetailsLoaded[plan.id] && !planFullDetailsLoading[plan.id]);
}
function canEditApprovalFeedback(plan: RolePlan): boolean {
  return feedbackFocusReadReady(plan) && approvalFeedbackBaseAvailable(plan) && !approvalPending[plan.id] && !feedbackDeliveryPending(plan);
}

function canSubmitApproval(plan: RolePlan, notifyAgent = true): boolean {
  return canEditApprovalFeedback(plan)
    && !approvalPending[plan.id]
    && !feedbackDeliveryPending(plan)
    && (!notifyAgent || Boolean(gatewayId.value))
    && composedFeedback(plan).valid && Boolean(composedFeedback(plan).text);
}

function canEditPlanGuidance(plan: RolePlan): boolean {
  return feedbackFocusReadReady(plan) && planAcceptsGuidance(plan) && !approvalPending[plan.id];
}

function canSubmitPlanGuidance(plan: RolePlan, notifyAgent = true): boolean {
  return canEditPlanGuidance(plan)
    && !feedbackDeliveryPending(plan)
    && (!notifyAgent || Boolean(gatewayId.value))
    && composedFeedback(plan).valid && Boolean(composedFeedback(plan).text);
}

type ApprovalComposeStatus = {
  icon: string;
  text: string;
  title: string;
  tone: "info" | "warning";
};

function approvalComposeStatus(plan: RolePlan): ApprovalComposeStatus | null {
  if (plan.presentation.approval.state === "incomplete") {
    return {
      icon: "mdi-file-alert-outline",
      text: t("审批资料不完整，补齐前禁止输入或提交审批意见。"),
      title: t("审批资料不完整 / 禁止审批"),
      tone: "warning"
    };
  }
  if (!approvalFeedbackBaseAvailable(plan)) {
    return {
      icon: "mdi-alert-circle-outline",
      text: t("当前步骤未关联可用的审批入口；请让 Agent 更新 stepId 或审批状态。"),
      title: t("当前步骤不能填写审批意见"),
      tone: "warning"
    };
  }
  if (approvalPending[plan.id]) {
    return {
      icon: "mdi-content-save-clock-outline",
      text: t("正在保存本次意见，请稍候；保存完成后可继续编辑。"),
      title: t("正在保存审批意见"),
      tone: "info"
    };
  }
  if (feedbackDeliveryPending(plan)) {
    return {
      icon: "mdi-send-clock-outline",
      text: t("上一条意见已记录，正在通知 Agent；你可以继续编辑下一条，通知完成后即可提交。"),
      title: t("上一条意见正在通知 Agent"),
      tone: "info"
    };
  }
  if (!gatewayId.value) {
    return {
      icon: "mdi-routes",
      text: t("当前没有可投递的 Route；仍可“提交”保存，绑定 Route 后才能“提交并投递”。"),
      title: t("当前 Route 不可用"),
      tone: "warning"
    };
  }
  return null;
}

function guidanceComposeStatus(plan: RolePlan): ApprovalComposeStatus | null {
  if (!planAcceptsGuidance(plan)) {
    return {
      icon: "mdi-alert-circle-outline",
      text: isEnglish.value
        ? "This plan status does not accept guidance, or the plan has already entered approval."
        : "当前计划状态不接受引导，或计划已经进入审批。",
      title: t("当前计划不能填写引导"),
      tone: "warning"
    };
  }
  if (approvalPending[plan.id]) {
    return {
      icon: "mdi-content-save-clock-outline",
      text: t("正在保存本次引导，请稍候；保存完成后可继续编辑。"),
      title: t("正在保存计划引导"),
      tone: "info"
    };
  }
  if (feedbackDeliveryPending(plan)) {
    return {
      icon: "mdi-send-clock-outline",
      text: t("上一条引导已记录，正在通知 Agent；通知完成后即可提交下一条。"),
      title: t("上一条引导正在通知 Agent"),
      tone: "info"
    };
  }
  if (!gatewayId.value) {
    return {
      icon: "mdi-routes",
      text: t("当前没有可投递的 Route；仍可“提交”保存，绑定 Route 后才能“提交并投递”。"),
      title: t("当前 Route 不可用"),
      tone: "warning"
    };
  }
  return null;
}

function approvalFeedbackLabel(plan: RolePlan): string {
  return t(plan.presentation.approval.state === "incomplete" ? "审批建议（资料不完整）" : "审批建议");
}

function approvalFeedbackPlaceholder(plan: RolePlan): string {
  return t(plan.presentation.approval.state === "incomplete"
    ? "请先由 Agent 补齐审批合同。"
    : "例如：建议先补充回归范围，再进入下一步。");
}

function approvalFeedbackHint(plan: RolePlan): string {
  return t(plan.presentation.approval.state === "incomplete"
    ? "审批资料不完整，补齐前禁止输入或提交审批意见。"
    : "输入 @ 可引用计划附件；Enter 仅提交保存，Shift+Enter 换行。选择“提交并投递”才会通知 Agent。");
}

function applyPlanApproval(planId: string, approval: RolePlan["approval"]): void {
  const index = plans.value.findIndex((plan) => plan.id === planId);
  if (index < 0) return;
  const plan = plans.value[index];
  plans.value[index] = { ...plan, approval };
}

function feedbackNoticeName(feedback: RolePlanFeedback): string {
  return feedback.kind === "guidance" || feedback.kind === "guidance_response" ? "计划引导" : "审批建议";
}

function applyFeedbackDeliveryState(planId: string, feedback: RolePlanFeedback | undefined): void {
  const requestId = approvalRequestIds[planId];
  if (!feedback || !requestId || feedback.id !== requestId) return;
  const noticeName = feedbackNoticeName(feedback);
  if (feedback.deliveryStatus === "delivered" || feedback.deliveryStatus === "record_only") {
    delete questionDrafts[planId];
    approvalDeliveryPending[planId] = false;
    approvalNotices[planId] = { tone: "success", text: feedback.deliveryStatus === "record_only" ? t("已提交，尚未投递；Agent 可稍后读取审阅。") : t(`${noticeName}已记录并交给 Agent 处理。`) };
    clearFeedbackRequestId(planId);
    submittedApprovalTexts.delete(planId);
    clearSubmittedApprovalAttachments(planId);
    return;
  }
  if (feedback.deliveryStatus === "failed") {
    approvalDeliveryPending[planId] = false;
    const submittedText = submittedApprovalTexts.get(planId);
    if (submittedText && !approvalDrafts[planId]) approvalDrafts[planId] = submittedText;
    if (feedback.kind === "approval_suggestion") clearSubmittedApprovalAttachments(planId);
    else restoreSubmittedApprovalAttachments(planId);
    approvalNotices[planId] = {
      tone: "warning",
      text: t(`${noticeName}已记录，但通知 Agent 失败；可以保留内容后重试。`)
    };
  }
}

async function reloadFeedbackPlan(planId: string, selectedRoleId = roleId.value): Promise<void> {
  const epoch = feedbackRoleEpoch;
  const latest = await loadRolePlan(selectedRoleId, planId);
  if (epoch !== feedbackRoleEpoch || selectedRoleId !== roleId.value) return;
  const index = plans.value.findIndex(plan => plan.id === planId);
  if (index < 0) return;
  if (questionDrafts[planId] && questionDrafts[planId].signature !== questionSignature(latest)) {
    delete questionDrafts[planId];
    delete approvalDrafts[planId];
    delete approvalRestoredFeedback[planId];
    delete approvalReuseAttachments[planId];
    approvalEditing[planId] = false;
  }
  plans.value[index] = latest;
  delete approvalReloadRequired[planId];
  approvalDeliveryPending[planId] = latest.approval.latest?.deliveryStatus === "pending";
}

async function refreshPlanApproval(planId: string): Promise<void> {
  const selectedRoleId = roleId.value;
  const epoch = feedbackRoleEpoch;
  if (!selectedRoleId || !plans.value.some((plan) => plan.id === planId)) return;
  try {
    const resource = await loadPlanFeedbackWithRevision(selectedRoleId, planId);
    if (epoch !== feedbackRoleEpoch || selectedRoleId !== roleId.value) return;
    approvalRevisions[planId] = resource.etag;
    applyPlanApproval(planId, resource.approval);
    applyFeedbackDeliveryState(planId, resource.approval.latest);
    await reloadFeedbackPlan(planId, selectedRoleId);
  } catch (error) {
    if (epoch === feedbackRoleEpoch && activeDirectoryPlanId.value === planId && feedbackFocusOpen.value) {
      approvalNotices[planId] = { tone: "warning", text: localizedPlanError(error, isEnglish.value) };
    }
  }
}

async function refreshPlanHistory(planId: string): Promise<void> {
  const selectedRoleId = roleId.value;
  if (!selectedRoleId || !plans.value.some((plan) => plan.id === planId) || planHistoryLoading[planId]) return;
  planHistoryLoading[planId] = true;
  try {
    const records = await loadPlanHistory(selectedRoleId, planId);
    if (selectedRoleId === roleId.value) planHistoryRecords[planId] = records;
  } finally {
    if (selectedRoleId === roleId.value) planHistoryLoading[planId] = false;
  }
}

function openMemoryDetail(memory: RoleMemory): void {
  memoryDetailPreview.value = {
    memory,
    kind: currentMemoryKind()
  };
}

function closeMemoryDetail(): void {
  memoryDetailPreview.value = null;
}

function handlePlanFeedbackChanged(raw: Event): void {
  try {
    const data = JSON.parse((raw as MessageEvent).data || "{}") as { roleId?: string; planId?: string };
    if (data.roleId === roleId.value && data.planId) {
      void refreshPlanApproval(data.planId);
      if (focusedPlanId.value === data.planId) planEventRefresh.request();
    }
  } catch {
    // Ignore malformed event payloads and keep the latest valid plan snapshot.
  }
}

async function refreshPendingMemoryConsolidationRuns(expectedRoleId = roleId.value): Promise<void> {
  if (!expectedRoleId) {
    pendingMemoryConsolidationRuns.value = 0;
    return;
  }
  const currentRequest = requestVersion;
  const pendingRuns = await loadPendingMemoryConsolidationRunCount(expectedRoleId);
  if (currentRequest !== requestVersion || expectedRoleId !== roleId.value || !knowledgePageWorkAllowed() || memoryError.value) return;
  pendingMemoryConsolidationRuns.value = pendingRuns;
}

function handleMemoryConsolidationChanged(raw: Event): void {
  try {
    const data = JSON.parse((raw as MessageEvent).data || "{}") as { roleId?: string; status?: string };
    if (data.roleId !== roleId.value) return;
    if (activeView.value === "recent_memory" && knowledgePageWorkAllowed()) {
      const currentRequest = requestVersion;
      void refreshPendingMemoryConsolidationRuns().catch((loadError) => {
        if (currentRequest === requestVersion && knowledgePageWorkAllowed()) memoryError.value = userFacingError(loadError);
      });
    }
    if (data.status === "completed" && showsMemoryList.value) void refreshKnowledge();
  } catch {
    // Ignore malformed event payloads and keep the latest valid memory snapshot.
  }
}

function handlePlanChanged(raw: Event): void {
  try {
    const data = JSON.parse((raw as MessageEvent).data || "{}") as { roleId?: string; planId?: string };
    if (data.roleId === roleId.value && (!focusedPlanId.value || !data.planId || data.planId === focusedPlanId.value)) planEventRefresh.request();
  } catch { /* Keep the last valid snapshot on malformed notifications. */ }
}

async function refreshPlansFromEvent(signal: AbortSignal): Promise<void> {
  const request = requestVersion;
  const selectedRole = roleId.value;
  const fingerprint = JSON.stringify([currentPlanPageFilter(), focusedPlanId.value]);
  const current = () => !signal.aborted && request === requestVersion && selectedRole === roleId.value
    && fingerprint === JSON.stringify([currentPlanPageFilter(), focusedPlanId.value]) && knowledgePageWorkAllowed();
  if (focusedPlanId.value) {
    const { plan, changed } = await loadFocusedRolePlan(selectedRole, focusedPlanId.value, cachedFocusedRolePlan(selectedRole, focusedPlanId.value), signal);
    if (current()) { if (changed) applyFocusedPlan(plan); planError.value = ""; }
    return;
  }
  // One event refresh is one first page, never the entire cursor chain.
  const result = await loadRolePlanPage(selectedRole, "", 8, currentPlanPageFilter(), signal);
  if (!current()) return;
  applyPlanSnapshots(result.items, true, request);
  applyPlanCollectionDiagnostics(result);
  planEventReset.value = true;
  planRenderStart.value = 0;
  planRenderLimit.value = 8;
  planPageCounts.value = result.counts;
  planListResultTotal.value = result.total;
  planListStatusOptions.value = result.facets?.statuses || [];
  planListTagOptions.value = result.facets?.tags || [];
  planNextCursor.value = result.nextCursor;
  planListReady.value = true;
  planError.value = "";
  planPageError.value = "";
  schedulePlanDetailObserverRefresh();
}

function connectManagerEvents(): void {
  if (managerEvents || !knowledgePageWorkAllowed()) return;
  managerEvents = managerEventSource("/api/events");
  managerEvents.addEventListener("ready", () => planEventRefresh.request());
  managerEvents.addEventListener("plan_changed", handlePlanChanged);
  managerEvents.addEventListener("plan_status_catalog_changed", handlePlanChanged);
  managerEvents.addEventListener("plan_feedback_changed", handlePlanFeedbackChanged);
  managerEvents.addEventListener("memory_consolidation_changed", handleMemoryConsolidationChanged);
}

function disconnectManagerEvents(): void {
  cancelMemoryListWork(true);
  cancelPlanListWork(true);
  managerEvents?.close();
  managerEvents = null;
}

function scheduleMemoryClockDeadline(): void {
  if (memoryClockTimer) window.clearTimeout(memoryClockTimer);
  memoryClockTimer = 0;
  if (!knowledgePageWorkAllowed()) return;
  const now = Date.now();
  const delay = 60_000 - (now % 60_000) + 25;
  memoryClockTimer = window.setTimeout(() => {
    memoryClock.value = Date.now();
    scheduleMemoryClockDeadline();
  }, delay);
}

function handleKnowledgeVisibilityChange(): void {
  if (!knowledgePageShouldWork(document.visibilityState, planDirectoryMounted)) {
    disconnectManagerEvents();
    planPageObserver?.disconnect();
    memoryPageObserver?.disconnect();
    planDetailObserver?.disconnect();
    if (memoryClockTimer) window.clearTimeout(memoryClockTimer);
    memoryClockTimer = 0;
    return;
  }
  connectManagerEvents();
  resumeMemoryFirstPage();
  memoryClock.value = Date.now();
  scheduleMemoryClockDeadline();
  schedulePlanCardObserverRefresh();
  schedulePlanDetailObserverRefresh();
  scheduleProgressiveSentinelRefresh();
  planEventRefresh.idle();
}

function activateKnowledgePage(): void {
  if (planDirectoryMounted) return;
  planDirectoryMounted = true;
  lastKnowledgeScrollY = cachedKnowledgeScrollY;
  document.addEventListener("visibilitychange", handleKnowledgeVisibilityChange);
  window.addEventListener("scroll", handleKnowledgeWindowScroll, { passive: true });
  window.addEventListener("resize", refreshKnowledgeToolbarLayout, { passive: true });
  if (typeof ResizeObserver !== "undefined" && !toolbarResizeObserver) {
    toolbarResizeObserver = new ResizeObserver(refreshKnowledgeToolbarLayout);
  }
  if (toolbarResizeObserver && knowledgeToolbar.value) {
    toolbarResizeObserver.observe(knowledgeToolbar.value);
  }
  refreshKnowledgeToolbarLayout();
  schedulePlanDetailObserverRefresh();
  scheduleProgressiveSentinelRefresh();
  connectManagerEvents();
  resumeMemoryFirstPage();
  scheduleMemoryClockDeadline();
  void nextTick(() => {
    window.scrollTo({ top: cachedKnowledgeScrollY, behavior: "auto" });
  });
  planEventRefresh.idle();
}

function deactivateKnowledgePage(): void {
  if (!planDirectoryMounted) return;
  cachedKnowledgeScrollY = Math.max(0, window.scrollY);
  planDirectoryMounted = false;
  document.removeEventListener("visibilitychange", handleKnowledgeVisibilityChange);
  window.removeEventListener("scroll", handleKnowledgeWindowScroll);
  window.removeEventListener("resize", refreshKnowledgeToolbarLayout);
  releaseDirectoryJumpTarget(false, false);
  planCardObserver?.disconnect();
  toolbarResizeObserver?.disconnect();
  planPageObserver?.disconnect();
  memoryPageObserver?.disconnect();
  planDetailObserver?.disconnect();
  enablePlanScrollFallback(false);
  if (planDirectorySyncFrame) window.cancelAnimationFrame(planDirectorySyncFrame);
  planDirectorySyncFrame = 0;
  if (planObserverRefreshFrame) window.cancelAnimationFrame(planObserverRefreshFrame);
  planObserverRefreshFrame = 0;
  if (memoryClockTimer) window.clearTimeout(memoryClockTimer);
  memoryClockTimer = 0;
  disconnectManagerEvents();
}

onMounted(() => {
  cachedKnowledgeScrollY = Math.max(0, window.scrollY);
  // The initial mount performs its own refresh after attaching visibility handlers.
  memoryFirstPagePending = false;
  activateKnowledgePage();
  void refreshKnowledge();
});

onActivated(activateKnowledgePage);
onDeactivated(() => {
  feedbackFocusOpen.value = false;
  deactivateKnowledgePage();
});

onBeforeUnmount(() => {
  feedbackRoleEpoch++;
  requestVersion += 1;
  cancelPlanListWork();
  deactivateKnowledgePage();
  if (knowledgeFilterTimer) window.clearTimeout(knowledgeFilterTimer);
  resetPlanAgentStatusState();
  closePlanMarkdownPreview();
  closeMemoryDetail();
  resetPlanMarkdownTeasers();
  resetApprovalAttachmentState();
});

async function sendApprovalSuggestion(plan: RolePlan, notifyAgent = true): Promise<void> {
  await sendPlanFeedback(plan, "approval_suggestion", notifyAgent);
}

async function sendPlanGuidance(plan: RolePlan, notifyAgent = true): Promise<void> {
  await sendPlanFeedback(plan, "guidance", notifyAgent);
}

async function sendPlanFeedback(plan: RolePlan, kind: "guidance" | "approval_suggestion", notifyAgent = true): Promise<void> {
  if (approvalPending[plan.id] || feedbackDeliveryPending(plan)) return;
  const selectedRoleId = roleId.value;
  const selectedGatewayId = gatewayId.value;
  const selectedRoleEpoch = feedbackRoleEpoch;
  const submissionIsCurrent = () => selectedRoleEpoch === feedbackRoleEpoch && selectedRoleId === roleId.value;
  const reply = composedFeedback(plan);
  if (!reply.valid) {
    approvalNotices[plan.id] = { tone: "error", text: t("请回答必填问题，回答与补充说明合计不超过 2000 字。") };
    return;
  }
  const text = reply.text;
  const guidance = kind === "guidance";
  const noticeName = guidance ? "计划引导" : "审批建议";
  if (!text) {
    approvalNotices[plan.id] = { tone: "error", text: t(guidance ? "请先填写计划引导。" : "请先填写审批建议。") };
    return;
  }
  if (notifyAgent && !gatewayId.value) {
    approvalNotices[plan.id] = { tone: "error", text: t("当前没有可投递的 Route。") };
    return;
  }
  approvalPending[plan.id] = true;
  delete approvalNotices[plan.id];
  try {
    const attachments = await approvalAttachmentUploads(plan.id);
    if (!submissionIsCurrent()) return;
    const restored = approvalReuseAttachments[plan.id] ? approvalRestoredFeedback[plan.id] : undefined;
    const reuseFeedbackId = restored?.attachments?.length ? restored.id : undefined;
    const planAttachmentIds = [...new Set([...referencedPlanAttachmentIds(text, allApprovalMentionCandidates(plan)),
      ...(restored?.planAttachments ?? []).map(attachment => attachment.id)])];
    const formData = { questions: currentStep(plan)?.questions ?? [],
      ...(!guidance ? { approvalContract: currentStep(plan)?.approvalRequest } : {}),
      answers: questionAnswers(plan), text: approvalDrafts[plan.id] || "" };
    const stepId = guidance ? undefined : plan.presentation.approval.stepId;
    const signature = await feedbackIntentSignature({
      roleId: selectedRoleId,
      planId: plan.id,
      gatewayId: notifyAgent ? selectedGatewayId : undefined,
      stepId,
      text,
      formData,
      reuseFeedbackId,
      attachments,
      planAttachmentIds,
      source: "webgui",
      kind,
      notifyAgent
    });
    if (!submissionIsCurrent()) return;
    const feedbackId = feedbackRequestId(plan.id, signature);
    // A mutation must fence against a GET from the current Manager generation,
    // never against an ETag retained from an earlier page refresh or generation.
    if (!submissionIsCurrent()) return;
    const resource = await loadPlanFeedbackWithRevision(selectedRoleId, plan.id);
    if (feedbackQuestions(plan).length) {
      const latestPlan = await loadRolePlan(selectedRoleId, plan.id);
      if (questionSignature(latestPlan) !== questionSignature(plan)) {
        throw new Error(t("计划问题已更新，请刷新计划后重新确认回答。"));
      }
    }
    if (!submissionIsCurrent()) return;
    approvalRevisions[plan.id] = resource.etag;
    applyPlanApproval(plan.id, resource.approval);
    const committed = await submitPlanFeedback({
      roleId: selectedRoleId,
      planId: plan.id,
      gatewayId: notifyAgent ? selectedGatewayId : undefined,
      stepId,
      feedbackId,
      text,
      formData,
      reuseFeedbackId,
      attachments,
      planAttachmentIds,
      source: "webgui",
      kind,
      notifyAgent,
      expectedRevision: approvalRevisions[plan.id]
    });
    if (!submissionIsCurrent()) return;
    approvalRevisions[plan.id] = committed.etag;
    let result = committed.feedback;
    try {
      await reloadFeedbackPlan(plan.id, selectedRoleId);
      if (!submissionIsCurrent()) return;
    } catch (reloadError) {
      if (!submissionIsCurrent()) return;
      approvalReloadRequired[plan.id] = true;
      approvalNotices[plan.id] = { tone: "warning", text: t("审批已保存，但读取最新计划失败；请刷新后继续。") + " " + localizedPlanError(reloadError, isEnglish.value) };
      return;
    }
    const currentApproval = plans.value.find(current => current.id === plan.id)?.approval;
    result = currentApproval?.records?.find(feedback => feedback.id === result.id)
      ?? (currentApproval?.latest?.id === result.id ? currentApproval.latest : result);
    if (selectedRoleId !== roleId.value) return;
    approvalEditing[plan.id] = false;
    delete approvalRestoredFeedback[plan.id];
    delete approvalReuseAttachments[plan.id];
    if (result.deliveryStatus === "failed") {
      if (!guidance) clearApprovalAttachments(plan.id);
      approvalNotices[plan.id] = {
        tone: "warning",
        text: t(`${noticeName}已记录，但通知 Agent 失败；可以保留内容后重试。`)
      };
    } else if (result.deliveryStatus === "pending") {
      submittedApprovalTexts.set(plan.id, approvalDrafts[plan.id] || "");
      submittedApprovalAttachments.set(plan.id, takeApprovalAttachments(plan.id));
      approvalDeliveryPending[plan.id] = true;
      approvalDrafts[plan.id] = "";
      approvalNotices[plan.id] = { tone: "success", text: t(`${noticeName}已记录，正在后台通知 Agent。`) };
    } else {
      delete questionDrafts[plan.id];
      approvalDrafts[plan.id] = "";
      clearFeedbackRequestId(plan.id);
      submittedApprovalTexts.delete(plan.id);
      clearApprovalAttachments(plan.id);
      approvalNotices[plan.id] = { tone: "success", text: result.deliveryStatus === "record_only" ? t("已提交，尚未投递；Agent 可稍后读取审阅。") : t(`${noticeName}已记录并交给 Agent 处理。`) };
    }
  } catch (submitError) {
    if (!submissionIsCurrent()) return;
    if (submitError instanceof ManagerRequestError && submitError.status === 412) {
      await refreshPlanApproval(plan.id);
      if (!submissionIsCurrent()) return;
      approvalNotices[plan.id] = {
        tone: "warning",
        text: t("计划已经更新，已重新读取最新版本；请确认内容后使用原提交重试。")
      };
      return;
    }
    approvalNotices[plan.id] = {
      tone: "error",
      text: localizedPlanError(submitError, isEnglish.value)
    };
  } finally {
    if (submissionIsCurrent()) approvalPending[plan.id] = false;
  }
}
</script>

<template>
  <div class="page-shell knowledge-page">
    <v-alert v-if="focusedPlanId && !planModule" type="info" variant="tonal">
      {{ isEnglish ? 'Install the Plans module to open this plan.' : '安装计划模块后即可查看这条计划。' }}
    </v-alert>
    <PlanTaskBindingDialog
      v-if="planBindingDraft"
      :role-id="roleId" :plan="planBindingDraft" :client="scopedRoleKnowledge()"
      @close="planBindingDraft = undefined" @saved="acceptPlanBinding"
    />
    <div v-if="!embeddedPlanView" ref="knowledgeToolbar" class="knowledge-page-toolbar">
      <v-tabs
        v-if="!focusedPlanId"
        v-model="activeView"
        color="secondary"
        show-arrows
        class="knowledge-tabs"
        :aria-label="t('计划与记忆')"
      >
        <v-tab v-if="planModule" value="plans" prepend-icon="mdi-clipboard-play-outline"><span>{{ t("当前计划") }}</span><b>{{ knowledgeCountsReady || planListReady ? planPageCounts.plans : '—' }}</b></v-tab>
        <v-tab v-if="memoryModule" value="recent_memory" prepend-icon="mdi-memory"><span>{{ t("近期记忆") }}</span><b>{{ memoryPageCounts.recent ?? '—' }}</b></v-tab>
        <v-tab v-if="memoryModule" value="consolidated_memory" prepend-icon="mdi-bookshelf"><span>{{ t("沉淀记忆") }}</span><b>{{ memoryPageCounts.consolidated ?? '—' }}</b></v-tab>
        <v-tab value="archived" prepend-icon="mdi-archive-outline"><span>{{ isEnglish ? "Archived" : "已归档" }}</span><b>{{ archivedCount }}</b></v-tab>
      </v-tabs>
      <div class="knowledge-page-actions">
        <v-btn variant="text" prepend-icon="mdi-account-group-outline" :disabled="!roleId" @click="identityOpen = true">{{ t('身份关系') }}</v-btn>
        <v-switch v-if="planModule" class="feedback-focus-switch" :disabled="!roleId" :model-value="feedbackFocusOpen" :label="t('专注')" color="primary" density="compact" hide-details inset @update:model-value="$event ? openFeedbackFocus() : feedbackFocusOpen = false" />
        <v-text-field
          v-if="!focusedPlanId"
          v-model="query"
          class="knowledge-page-search"
          :placeholder="isEnglish ? 'Search plans or memories' : '搜索计划或记忆'"
          :aria-label="t('搜索计划或记忆的任意内容')"
          prepend-inner-icon="mdi-magnify"
          clearable
          hide-details
          density="compact"
        >
          <template #append-inner>
            <v-btn class="feedback-refresh-icon" icon="mdi-refresh" variant="text" :aria-label="t('刷新')" :title="t('刷新')" @click.stop="refreshKnowledge" />
          </template>
        </v-text-field>
        <v-btn v-else class="feedback-refresh-icon" icon="mdi-refresh" variant="text" :aria-label="t('刷新')" :title="t('刷新')" :loading="loading || memoryLoading" @click="refreshKnowledge" />
      </div>
      <div v-if="hasPlanDirectory" class="knowledge-quick-filters">
        <div v-if="quickStatuses.length > 1 || planListHiddenStatuses.length" role="group" :aria-label="t('计划状态')" class="knowledge-status-options">
          <button type="button" :aria-pressed="!planListHiddenStatuses.length" @click="selectPlanStatus()">{{ t('全部') }}</button>
          <button v-for="option in quickStatuses" :key="option.status" type="button"
            :aria-pressed="singleStatus === option.status" :title="planStatusOptionDescription(option)"
            @click="selectPlanStatus(option.status)">
            {{ planStatusOptionLabel(option) }} <span>{{ option.count }}</span>
          </button>
        </div>
        <v-btn size="small" class="knowledge-quick-sort" variant="text" prepend-icon="mdi-swap-vertical"
          :title="planListSortLabelFor(quickSortTarget)" :aria-label="planListSortLabelFor(quickSortTarget)"
          @click="switchQuickSort">{{ planListSortLabelFor(quickSortTarget) }}</v-btn>
      </div>
    </div>

    <div
      ref="directoryLayout"
      class="knowledge-browser-layout"
      :class="{ 'has-plan-directory': hasPlanDirectory, 'directory-collapsed': directoryCollapsed, 'directory-resizing': directoryResizing }"
      :style="{ '--plan-directory-width': directoryWidth + 'px' }"
    >
      <nav
        v-if="hasPlanDirectory"
        v-show="!directoryCollapsed"
        id="knowledge-plan-directory"
        class="knowledge-plan-directory"
        :class="'rr-panel-enter'"
        :aria-label="t('计划目录')"
      >
        <div class="knowledge-plan-directory-head">
          <div class="knowledge-plan-directory-heading">
            <v-icon size="18">mdi-format-list-bulleted-square</v-icon>
            <b>计划目录</b>
            <span class="knowledge-plan-directory-count">{{ visiblePlansForView.length }} / {{ planListResultTotal }}</span>
          </div>
          <v-btn
            class="knowledge-plan-directory-sort-trigger"
            :class="{ filtered: planListHasFilters }"
            size="x-small"
            variant="tonal"
            :prepend-icon="planListSortIconFor(planListSortMode)"
            append-icon="mdi-tune-variant"
            :aria-label="isEnglish ? `Open plan list sorting and filters: ${planListSortLabel}` : `打开列表排序与筛选：${planListSortLabel}`"
            @click="openPlanListDialog"
          >
            {{ planListSortLabel }}
            <span v-if="planListActiveFilterCount" class="knowledge-plan-directory-filter-count">{{ planListActiveFilterCount }}</span>
          </v-btn>
          <v-dialog
            v-model="planListDialogOpen"
            width="calc(100vw - 48px)"
            max-width="1180"
            scrollable
            scrim="rgba(9, 22, 36, 0.56)"
            aria-labelledby="plan-list-dialog-title"
          >
            <v-card class="knowledge-plan-list-dialog" elevation="18">
              <div class="knowledge-plan-list-dialog-title">
                <div class="knowledge-plan-list-dialog-heading">
                  <span class="knowledge-plan-list-dialog-icon" aria-hidden="true">
                    <v-icon size="20">mdi-tune-variant</v-icon>
                  </span>
                  <span>
                    <b id="plan-list-dialog-title">{{ t("列表排序与筛选") }}</b>
                    <small>{{ t("目录和计划卡片保持一致") }}</small>
                  </span>
                </div>
                <v-btn
                  class="knowledge-plan-list-dialog-close"
                  icon="mdi-close"
                  size="small"
                  variant="text"
                  :aria-label="t('关闭')"
                  @click="planListDialogOpen = false"
                />
              </div>
              <v-card-text class="knowledge-plan-list-dialog-content">
                <div class="knowledge-plan-list-summary">
                  <div>
                    <span>{{ t("当前结果") }}</span>
                    <b>{{ visiblePlansForView.length }} / {{ planListResultTotal }}</b>
                  </div>
                  <div class="knowledge-plan-list-summary-actions">
                    <span class="knowledge-plan-list-current-mode">
                      <v-icon size="15">{{ planListSortIconFor(planListDraftSortMode) }}</v-icon>
                      {{ planListDraftSortLabel }}
                    </span>
                    <span v-if="planListDraftActiveFilterCount" class="knowledge-plan-list-filter-summary">
                      {{ isEnglish ? `${planListDraftActiveFilterCount} filters` : `${planListDraftActiveFilterCount} 项筛选` }}
                    </span>
                    <v-btn
                      class="knowledge-plan-list-clear-all"
                      size="small"
                      variant="text"
                      :disabled="!planListDraftHasFilters"
                      @click="clearPlanListFilters"
                    >{{ t("清除筛选") }}</v-btn>
                  </div>
                </div>
                <div v-if="!planListDialogContentCached" class="knowledge-plan-list-dialog-loading" aria-live="polite">
                  <v-progress-circular indeterminate color="primary" size="32" width="3" />
                  <span>
                    <b>{{ t("正在准备筛选项…") }}</b>
                    <small>{{ t("弹窗已经打开，状态和标签将在下一帧显示。") }}</small>
                  </span>
                </div>
                <div v-else class="knowledge-plan-list-control-layout">
                  <section class="knowledge-plan-list-panel knowledge-plan-list-sort-panel" :aria-label="t('排序方式')">
                    <b class="knowledge-plan-list-row-title">{{ t("排序方式") }}</b>
                    <div class="knowledge-plan-list-sort-options">
                      <button
                        type="button"
                        :class="{ selected: planListDraftSortMode === 'status' }"
                        :aria-pressed="planListDraftSortMode === 'status'"
                        :title="t('相同工作阶段集中显示')"
                        @click="planListDraftSortMode = 'status'"
                      >{{ t("标记排序") }}</button>
                      <button
                        type="button"
                        :class="{ selected: planListDraftSortMode === 'updated' }"
                        :aria-pressed="planListDraftSortMode === 'updated'"
                        :title="t('最近更新的计划优先')"
                        @click="planListDraftSortMode = 'updated'"
                      >{{ t("时间排序") }}</button>
                      <button
                        type="button"
                        :class="{ selected: planListDraftSortMode === 'importance' }"
                        :aria-pressed="planListDraftSortMode === 'importance'"
                        :title="t('重要程度高的计划优先')"
                        @click="planListDraftSortMode = 'importance'"
                      >{{ t("重要程度") }}</button>
                      <button
                        type="button"
                        :class="{ selected: planListDraftSortMode === 'urgency' }"
                        :aria-pressed="planListDraftSortMode === 'urgency'"
                        :title="t('截止时间近的计划优先')"
                        @click="planListDraftSortMode = 'urgency'"
                      >{{ t("紧急程度") }}</button>
                    </div>
                  </section>
                  <section class="knowledge-plan-list-panel knowledge-plan-list-filter-panel" :aria-label="t('筛选状态')">
                    <b class="knowledge-plan-list-row-title" :title="t('可多选，同组匹配任一状态')">{{ t("筛选状态") }}</b>
                    <div class="knowledge-plan-list-filter-options knowledge-plan-list-status-options">
                      <button
                        type="button"
                        class="knowledge-plan-list-all-option"
                        :class="{ selected: !planListDraftHiddenStatuses.length }"
                        :aria-pressed="!planListDraftHiddenStatuses.length"
                        @click="planListDraftHiddenStatuses = []"
                      >{{ t("全部状态") }}</button>
                      <label
                        v-for="option in planListStatusOptions"
                        :key="option.status"
                        :class="{ disabled: planListStatusIsOnlyVisible(option.status), selected: !planListDraftHiddenStatuses.includes(option.status) }"
                      >
                        <input
                          type="checkbox"
                          :checked="!planListDraftHiddenStatuses.includes(option.status)"
                          :disabled="planListStatusIsOnlyVisible(option.status)"
                          @change="togglePlanListStatus(option.status)"
                        >
                        <span class="knowledge-plan-list-filter-swatch" :style="{ backgroundColor: option.palette.accent }" />
                        <span :title="planStatusOptionDescription(option)">{{ planStatusOptionLabel(option) }}</span>
                        <b>{{ option.count }}</b>
                      </label>
                    </div>
                  </section>
                  <section class="knowledge-plan-list-panel knowledge-plan-list-filter-panel knowledge-plan-list-tag-panel" :aria-label="t('筛选标签')">
                    <b class="knowledge-plan-list-row-title" :title="t('可多选，同组匹配任一标签')">{{ t("筛选标签") }}</b>
                    <div class="knowledge-plan-list-tag-content">
                      <div class="knowledge-plan-list-tag-toolbar">
                        <button
                          type="button"
                          class="knowledge-plan-list-all-option"
                          :class="{ selected: !planListDraftSelectedTags.length }"
                          :aria-pressed="!planListDraftSelectedTags.length"
                          @click="planListDraftSelectedTags = []"
                        >{{ t("全部标签") }}</button>
                        <v-text-field
                          v-model="planListTagQuery"
                          class="knowledge-plan-list-tag-search"
                          density="compact"
                          variant="outlined"
                          prepend-inner-icon="mdi-magnify"
                          :placeholder="t('搜索标签')"
                          :aria-label="t('搜索标签')"
                          clearable
                          hide-details
                        />
                      </div>
                      <div v-if="visiblePlanListTagOptions.length" class="knowledge-plan-list-filter-options knowledge-plan-list-tag-options">
                        <label
                          v-for="option in visiblePlanListTagOptions.slice(0, planListTagDisplayLimit)"
                          :key="option.tag"
                          :class="{ selected: planListDraftSelectedTags.includes(option.tag) }"
                          :title="option.tag"
                        >
                          <input
                            type="checkbox"
                            :checked="planListDraftSelectedTags.includes(option.tag)"
                            @change="togglePlanListTag(option.tag)"
                          >
                          <span data-no-i18n>{{ option.tag }}</span>
                          <b>{{ option.count }}</b>
                        </label>
                        <button
                          v-if="visiblePlanListTagOptions.length > planListTagDisplayLimit"
                          type="button"
                          class="knowledge-plan-list-more-tags"
                          @click="planListTagDisplayLimit += 40"
                        >{{ t("显示更多标签") }}</button>
                      </div>
                      <div v-else class="knowledge-plan-list-no-tags">
                        {{ planListTagOptions.length ? t("没有匹配的标签") : t("当前计划没有标签") }}
                      </div>
                    </div>
                  </section>
                </div>
                <p class="knowledge-plan-list-filter-rule">{{ t("状态与标签同时满足时，计划才会显示。") }}</p>
              </v-card-text>
              <v-divider />
              <v-card-actions class="knowledge-plan-list-dialog-actions">
                <span>{{ t("点击完成后更新目录和计划卡片") }}</span>
                <v-btn color="primary" variant="flat" size="large" @click="applyPlanListDialog">{{ t("完成") }}</v-btn>
              </v-card-actions>
            </v-card>
          </v-dialog>
        </div>
        <div ref="planDirectoryList" class="knowledge-plan-directory-list">
          <a
            v-for="plan in visiblePlansForView"
            :key="`directory-${plan.id}`"
            :href="`#${planCardDomId(plan.id)}`"
            class="knowledge-plan-directory-link"
            :class="{ active: activeDirectoryPlanId === plan.id }"
            :data-tone="plan.presentation.tone"
            :style="planDirectoryStyle(plan)"
            :aria-current="activeDirectoryPlanId === plan.id ? 'location' : undefined"
            :data-plan-directory-id="plan.id"
            @click="jumpToPlan($event, plan)"
            @mouseenter="setPlanDirectoryMarquee($event, true)"
            @mouseleave="setPlanDirectoryMarquee($event, false)"
            @focus="setPlanDirectoryMarquee($event, true)"
            @blur="setPlanDirectoryMarquee($event, false)"
          >
            <span class="knowledge-plan-directory-copy">
              <b class="knowledge-plan-directory-title" :title="plan.title" data-no-i18n>
                <span>{{ planTitleForDirectory(plan.title) }}</span>
              </b>
              <small v-if="planStepCount(plan)" class="knowledge-plan-directory-progress">
                {{ t("步骤进度") }} {{ completedSteps(plan) }} / {{ planStepCount(plan) }}
              </small>
            </span>
            <span
              class="knowledge-plan-directory-sort-label"
              :style="planDirectorySortStyle(plan)"
              :title="planDirectorySortTitle(plan)"
              role="status"
              :aria-label="planDirectorySortTitle(plan)"
              data-no-i18n
            >{{ planDirectorySortValue(plan) }}</span>
          </a>
          <div v-if="!visiblePlansForView.length" class="knowledge-plan-directory-empty">
            {{ t("没有符合当前筛选的计划") }}
          </div>
        </div>
      </nav>
      <div
        v-if="hasPlanDirectory"
        v-show="!directoryCompact"
        class="knowledge-directory-resizer"
        :class="'rr-panel-enter'"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-controls="knowledge-plan-directory"
        :aria-label="t('调整计划目录宽度')"
        :aria-valuemin="0"
        :aria-valuemax="directoryMaximumWidth"
        :aria-valuenow="directoryWidth"
        :aria-valuetext="directoryCollapsed ? t('目录已折叠') : directoryWidth + 'px'"
        :title="t('拖动或按方向键调整目录宽度，按 Enter 折叠或展开。')"
        @pointerdown="startDirectoryResize"
        @pointermove="moveDirectoryResize"
        @pointerup="endDirectoryResize"
        @pointercancel="cancelDirectoryResize"
        @lostpointercapture="finishDirectoryResize"
        @keydown="directoryResizeKeydown"
      />

      <v-card class="app-card knowledge-browser app-card--flat" ref="knowledgeBrowser" :class="{ 'knowledge-focus-layout': feedbackFocusOpen && showsPlanList, 'editor-expanded': feedbackFocusExpanded }" variant="flat">
      <v-dialog v-model="identityOpen" max-width="1180" scrollable>
        <v-card>
          <v-card-actions><v-spacer /><v-btn @click="identityOpen = false">{{ t('关闭') }}</v-btn></v-card-actions>
          <v-card-text>
            <RoleIdentityWorkspace v-if="identityOpen && roleId" :key="identitySourceDevice + ':' + roleId" :role-id="roleId" :source-device-id="identitySourceDevice" />
          </v-card-text>
        </v-card>
      </v-dialog>
      <v-progress-linear v-if="knowledgeListLoading" indeterminate color="secondary" />
      <div v-if="roleId && (showsPlanList || showsMemoryList)" class="knowledge-progressive-status" aria-live="polite">
        <v-progress-circular v-if="knowledgeListLoading" indeterminate size="16" width="2" color="primary" />
        <v-icon v-else size="16" :color="knowledgeListWarning ? 'warning' : 'success'">{{ knowledgeListWarning ? 'mdi-alert-circle-outline' : 'mdi-check-circle-outline' }}</v-icon>
        <span data-no-i18n>{{ knowledgeListStatus }}</span>
      </div>
      <v-alert v-if="knowledgeCountsError" type="warning" variant="tonal" class="ma-5 knowledge-counts-warning">
        <span>{{ isEnglish ? 'Counts are unavailable. List loading is independent.' : '数量暂时不可用，列表独立加载。' }}</span>
        <v-btn size="small" variant="text" :loading="knowledgeCountsLoading" @click="refreshKnowledgeCounts">{{ isEnglish ? 'Retry counts' : '重试数量' }}</v-btn>
        <details class="knowledge-error-details"><summary>{{ isEnglish ? 'Error details' : '错误详情' }}</summary><span data-no-i18n>{{ knowledgeCountsError }}</span></details>
      </v-alert>
      <v-alert v-if="roleId && showsPlanList && !focusedPlanId && planCollectionPartial" type="warning" variant="tonal" class="ma-5 knowledge-plan-partial">
        <span>{{ isEnglish ? 'Some plan files could not be read or have conflicting identities. Available plans remain usable; counts cover readable records only.' : '部分计划文件无法读取或身份冲突，已显示的计划仍可使用；数量仅包含可读记录。' }}</span>
        <details v-if="planCollectionDiagnostics.length" class="knowledge-error-details">
          <summary>{{ isEnglish ? 'Problem locations' : '查看问题位置' }}</summary>
          <ul><li v-for="(issue, index) in planCollectionDiagnostics" :key="index">
            <code>{{ issue.code }}</code>
            <span v-if="issue.planId"> · {{ isEnglish ? 'Plan' : '计划' }}: {{ issue.planId }}</span>
            <code v-if="issue.file"> · {{ issue.file }}</code>
            <code v-for="file in issue.files || []" :key="file"> · {{ file }}</code>
          </li></ul>
        </details>
      </v-alert>
      <v-alert v-if="roleId && showsPlanList && planPageError" type="warning" variant="tonal" class="ma-5">
        {{ t('目录尚未加载完整，已加载内容仍可使用。') }} <span data-no-i18n>{{ planPageError }}</span>
        <v-btn variant="text" :disabled="loadingMorePlans" @click="retryPlanPages">{{ t('继续加载目录') }}</v-btn>
      </v-alert>
      <v-alert v-if="roleId && showsPlanList && planError" type="error" variant="tonal" class="ma-5">
        {{ t("计划加载失败") }}：{{ planError }}
        <v-btn variant="text" :disabled="loading" @click="refreshKnowledge">{{ isEnglish ? 'Retry' : '重试' }}</v-btn>
      </v-alert>
      <v-alert v-if="roleId && showsMemoryList && memoryError" type="error" variant="tonal" class="ma-5">
        {{ t("记忆加载失败") }}：{{ memoryError }}
        <v-btn variant="text" :disabled="memoryLoading" @click="retryMemoryList">{{ t("重试") }}</v-btn>
      </v-alert>
      <v-alert v-if="!roleId" type="warning" variant="tonal" class="ma-5">{{ t("选择角色") }}</v-alert>

      <v-btn v-if="feedbackFocusOpen && feedbackFocusPlan && !planFullDetailsLoaded[feedbackFocusPlan.id] && !planFullDetailsLoading[feedbackFocusPlan.id]" variant="text" @click="retryPlanDetails(feedbackFocusPlan)">{{ t('重试加载') }}</v-btn>
      <div class="knowledge-focus-body">
      <aside v-show="feedbackFocusOpen && showsPlanList && feedbackFocusPlan" class="feedback-focus-footer rr-panel-enter" :aria-label="isEnglish ? 'Approval and feedback' : '审批与补充信息'">
        <div class="feedback-focus-footer-head"><v-btn size="small" variant="text" @click="feedbackFocusExpanded = !feedbackFocusExpanded">{{ t(feedbackFocusExpanded ? '收起编辑区' : '展开编辑区') }}</v-btn></div>
        <div id="feedback-focus-actions" class="feedback-focus-actions" />
        <div id="feedback-focus-submit" class="feedback-focus-submit" />
      </aside>
      <div v-if="roleId && showsPlanList" class="knowledge-list">
        <div v-if="activeView === 'archived'" class="knowledge-subsection-heading">
          <v-icon size="20">mdi-archive-outline</v-icon>
          <b>{{ isEnglish ? "Archived plans" : "已归档计划" }}</b>
        </div>
        <v-list v-if="!plans.length && planPreviewRows.length" density="compact" :aria-label="t('上次读取')">
          <v-list-subheader>{{ t('上次读取') }}</v-list-subheader>
          <v-list-item v-for="row in planPreviewRows" :key="row.id" :title="row.title" :subtitle="formatDate(row.updatedAt)" data-no-i18n />
        </v-list>
        <div v-else-if="loading && !plans.length && planCatalogInitializing" class="knowledge-loading-state" role="status">
          <v-progress-circular indeterminate size="28" width="3" color="primary" />
          <div><b>{{ isEnglish ? 'Preparing the plan list' : '正在准备计划列表' }}</b><p>{{ isEnglish ? 'You can switch pages. The list will appear when ready.' : '可以切换页面，准备好后会自动显示列表。' }}</p></div>
        </div>
        <div v-else-if="loading && !plans.length" class="knowledge-plan-skeletons" aria-live="polite">
          <div v-for="index in 3" :key="index" class="knowledge-plan-skeleton">
            <v-skeleton-loader type="heading, paragraph, paragraph, actions" />
          </div>
        </div>
        <div
          v-if="!feedbackFocusOpen && hasMoreRenderedPlansBefore"
          ref="planLoadPreviousSentinel"
          class="knowledge-load-more"
          aria-live="polite"
        >
          <span>{{ t("继续向上滚动加载上方计划卡片") }}</span>
          <v-btn size="small" variant="text" @click="loadPreviousRenderedPlans">{{ t("加载上方计划") }}</v-btn>
        </div>
        <div v-if="renderedPlansForView.length" class="knowledge-plan-cards">
            <article
              v-for="plan in renderedPlansForView"
              :id="planCardDomId(plan.id)"
              :key="plan.id"
              class="knowledge-plan-card"
              :class="{ expanded: expandedPlans[plan.id] }"
              :data-tone="plan.presentation.tone"
              :data-plan-id="plan.id"
              :style="planCardStyle(plan.presentation.palette)"
              tabindex="-1"
            >
          <div class="knowledge-plan-accent" />
          <div class="knowledge-plan-main">
            <div class="knowledge-plan-head">
              <div class="knowledge-plan-title-copy">
                <div v-if="plan.project?.name || plan.kind" class="knowledge-kicker" data-no-i18n>{{ plan.project?.name || plan.kind }}</div>
                <h2 data-no-i18n>{{ plan.title }}</h2>
              </div>
              <div class="knowledge-plan-head-actions">
                <span class="knowledge-plan-updated"><span>{{ t('更新时间') }}</span><b data-no-i18n>{{ formatDate(plan.updatedAt) }}</b></span>
                <v-chip class="knowledge-plan-status" :title="planStatusDescription(plan)" :style="planStatusStyle(plan.presentation.palette)" variant="flat" size="small">{{ t('标记状态') }}：{{ planStatusLabel(plan) }}</v-chip>
                <v-btn
                  v-if="planAgentBindingStatus(plan, 'task')?.canOpen && !planTaskAgentWorking(plan)"
                  class="knowledge-plan-open-task"
                  size="small"
                  variant="tonal"
                  color="primary"
                  prepend-icon="mdi-open-in-new"
                  :loading="planAgentOpenPending[planAgentOpenKey(plan.id, 'task')]"
                  :aria-label="isEnglish ? `Open ${planAgentTitle(plan, 'task')} in ${planAgentBindingStatus(plan, 'task')?.agentType === 'dsh' ? 'DSH' : 'Codex'}` : `在${planAgentBindingStatus(plan, 'task')?.agentType === 'dsh' ? 'DSH' : 'Codex'}中打开${planAgentTitle(plan, 'task')}`"
                  @click.stop="openPlanAgent(plan, 'task')"
                >
                  {{ isEnglish ? "Open task" : "打开任务" }}
                </v-btn>
              </div>
            </div>

            <div
              v-if="planAgentNotices[planAgentOpenKey(plan.id, 'task')]"
              class="knowledge-plan-agent-inline-notice"
              :data-tone="planAgentNotices[planAgentOpenKey(plan.id, 'task')]?.tone"
              role="status"
            >
              {{ planAgentNotices[planAgentOpenKey(plan.id, "task")]?.text }}
            </div>

            <v-alert v-if="planDetailErrors[plan.id]" type="warning" variant="tonal" class="knowledge-plan-detail-error">
              {{ t('这项计划的详情暂时无法加载。') }} <span data-no-i18n>{{ planDetailErrors[plan.id] }}</span>
              <v-btn variant="text" :disabled="planDetailsLoading[plan.id] || planFullDetailsLoading[plan.id]" @click="retryPlanDetails(plan)">{{ t('重试加载') }}</v-btn>
            </v-alert>
            <div v-if="planDetailsLoading[plan.id]" class="knowledge-plan-detail-loading" aria-live="polite">
              <div>
                <v-progress-circular indeterminate size="22" width="2" color="primary" />
                <b>{{ t("正在加载计划详情…") }}</b>
              </div>
              <div class="knowledge-plan-detail-loading-lines" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>

            <div v-else-if="!planDetailsLoaded[plan.id]" class="knowledge-plan-detail-pending">
              <v-icon size="17">mdi-progress-clock</v-icon>
              <span>{{ t("计划详情将在进入视口时加载") }}</span>
            </div>

            <div v-if="planDetailsLoaded[plan.id] && planDescriptionForDisplay(plan)" class="knowledge-plan-focus">
              <span>计划描述</span>
              <p data-no-i18n>{{ planDescriptionForDisplay(plan) }}</p>
            </div>

            <section v-if="planDetailsLoaded[plan.id] && plan.attachments.length" class="knowledge-plan-attachments" :aria-label="t('计划附件')">
              <div class="knowledge-plan-attachments-head">
                <span><v-icon size="16">mdi-paperclip</v-icon>{{ t("计划附件") }}</span>
                <small>{{ plan.attachments.length }}</small>
              </div>
              <PlanAttachmentGallery
                :plan="plan"
                :plan-attachment-url="planAttachmentUrl"
                :plan-video-thumbnail-url="planVideoThumbnailUrl"
                :plan-media-load-state="planMediaLoadState"
                :set-plan-media-load-state="setPlanMediaLoadState"
                :capture-plan-video-duration="capturePlanVideoDuration"
                :displayed-plan-video-duration="displayedPlanVideoDuration"
                :plan-markdown-teaser="planMarkdownTeaser"
                :open-plan-media-preview="openPlanMediaPreview"
                :open-plan-markdown-preview="openPlanMarkdownPreview"
                :format-attachment-size="formatAttachmentSize"
              />
            </section>

            <div v-if="plan.keywords.length" class="knowledge-keywords">
              <v-chip v-for="keyword in plan.keywords" :key="keyword" data-no-i18n size="x-small" variant="outlined">{{ keyword }}</v-chip>
            </div>

            <div class="knowledge-plan-summary">
              <div class="knowledge-plan-current" :class="{ blocked: Boolean(blocker(plan)) }">
                <v-icon size="19">{{ blocker(plan) ? "mdi-alert-circle-outline" : "mdi-progress-wrench" }}</v-icon>
                <div class="knowledge-plan-current-copy">
                  <div class="knowledge-plan-current-heading">
                    <span>{{ blocker(plan) ? "当前阻塞" : "当前步骤" }}</span>
                  <b
                    v-if="currentStep(plan)?.title || plan.currentStep"
                    data-no-i18n
                    :title="currentStep(plan)?.title || plan.currentStep"
                  >{{ currentStep(plan)?.title || plan.currentStep }}</b>
                  <b v-else>{{ t("暂无进行中的步骤") }}</b>
                    <small v-if="planStepCount(plan)">{{ currentStepPosition(plan) || "—" }}/{{ planStepCount(plan) }} · {{ t("计划步骤") }}</small>
                  </div>
                </div>
                <PlanStepDetail v-if="currentStep(plan)?.detail" class="knowledge-plan-current-detail" :text="currentStep(plan)?.detail || ''" />
              </div>
              <div v-if="plan.dueAt" class="knowledge-plan-timing">
                <div v-if="plan.dueAt" class="knowledge-plan-timing-item">
                  <span>截止时间</span>
                  <b data-no-i18n>{{ formatDate(plan.dueAt) }}</b>
                </div>
              </div>
            </div>

            <v-alert v-if="planDetailsLoaded[plan.id] && blocker(plan)" data-no-i18n type="error" variant="tonal" density="compact" class="knowledge-blocker">
              {{ blocker(plan) }}
            </v-alert>

            <button type="button" class="knowledge-progress-row" :aria-expanded="Boolean(expandedPlans[plan.id])"
              :aria-label="t(expandedPlans[plan.id] ? '收起计划详情' : '查看计划详情')"
              :aria-controls="`plan-details-${plan.id}`" @click="togglePlan(plan)">
              <div class="knowledge-progress-copy">
                <span>{{ t("步骤进度") }}</span>
                <b>{{ completedSteps(plan) }}/{{ planStepCount(plan) }}</b>
              </div>
              <v-progress-linear :model-value="progressValue(plan)" color="secondary" height="7" rounded />
              <v-icon size="18">{{ expandedPlans[plan.id] ? "mdi-chevron-up" : "mdi-chevron-down" }}</v-icon>
            </button>

            <div v-if="expandedPlans[plan.id] || feedbackFocusActive(plan)" :id="`plan-details-${plan.id}`" class="knowledge-plan-details">
              <v-alert
                v-if="planFullDetailsLoading[plan.id]"
                type="info"
                variant="tonal"
                density="compact"
                class="knowledge-plan-full-detail-loading"
              >
                {{ t("正在加载计划详情…") }}
              </v-alert>
              <section v-if="planAgentRoles(plan).length || (!planHost && plan.archiveStatus !== '已归档')" class="knowledge-plan-agents" :aria-label="t('计划关联 Agent')">
                <div class="knowledge-plan-agents-head">
                  <div>
                    <span><v-icon size="17">mdi-robot-outline</v-icon>{{ t("计划关联 Agent") }}</span>
                  </div>
                  <v-btn
                    v-if="!planHost && plan.archiveStatus !== '已归档'"
                    size="small" variant="text" prepend-icon="mdi-swap-horizontal"
                    @click="planBindingDraft = plan"
                  >{{ t(plan.taskBinding ? '更换执行会话' : '绑定执行会话') }}</v-btn>
                  <v-btn
                    v-if="planAgentShouldRetry(plan)"
                    size="small"
                    variant="text"
                    prepend-icon="mdi-refresh"
                    :loading="planAgentStatusLoading[plan.id]"
                    @click="refreshPlanAgentStatuses([plan.id], true)"
                  >
                    {{ t("重试状态") }}
                  </v-btn>
                </div>
                <div v-if="planAgentStatusLoading[plan.id]" class="knowledge-plan-agent-query" role="status">
                  <v-progress-circular indeterminate size="18" width="2" />
                  <span>{{ t("正在确认 Agent 与会话任务状态…") }}</span>
                </div>
                <div class="knowledge-plan-agent-list">
                  <button
                    v-for="agentRole in planAgentRoles(plan)"
                    :key="`${plan.id}-${agentRole}`"
                    type="button"
                    class="knowledge-plan-agent-row"
                    :class="{ actionable: planAgentBindingStatus(plan, agentRole)?.canOpen && !planAgentBindingStatus(plan, agentRole)?.working }"
                    :data-tone="planAgentStatusTone(planAgentBindingStatus(plan, agentRole))"
                    :disabled="!planAgentBindingStatus(plan, agentRole)?.canOpen || planAgentBindingStatus(plan, agentRole)?.working"
                    :aria-label="planAgentBindingStatus(plan, agentRole)?.canOpen && !planAgentBindingStatus(plan, agentRole)?.working
                      ? (isEnglish ? `Open ${planAgentTitle(plan, agentRole)}` : `打开${planAgentTitle(plan, agentRole)}`)
                      : undefined"
                    @click="openPlanAgent(plan, agentRole)"
                  >
                    <span class="knowledge-plan-agent-identity">
                      <span class="knowledge-plan-agent-icon" aria-hidden="true">
                        <v-icon size="20">{{ agentRole === "secretary" ? "mdi-account-tie-outline" : "mdi-robot-outline" }}</v-icon>
                      </span>
                      <span class="knowledge-plan-agent-copy">
                        <b data-no-i18n :title="planAgentTitle(plan, agentRole)">{{ planAgentTitle(plan, agentRole) }}</b>
                        <span class="knowledge-plan-agent-meta">
                          <small>{{ planAgentRoleLabel(agentRole) }}</small>
                          <em v-if="planAgentBindingStatus(plan, agentRole)?.workspace" data-no-i18n :title="planAgentBindingStatus(plan, agentRole)?.workspace">
                            {{ planAgentBindingStatus(plan, agentRole)?.workspace }}
                          </em>
                        </span>
                      </span>
                    </span>
                    <span class="knowledge-plan-agent-states">
                      <span class="knowledge-plan-agent-work-state" :title="planAgentSessionLabel(planAgentBindingStatus(plan, agentRole)?.sessionStatus)">
                        <v-icon v-if="planAgentBindingStatus(plan, agentRole)?.working" class="knowledge-plan-agent-working-icon" size="14">mdi-loading</v-icon>
                        <v-icon v-else size="14">{{ planAgentBindingStatus(plan, agentRole)?.agentStatus === "idle" ? "mdi-pause-circle-outline" : "mdi-help-circle-outline" }}</v-icon>
                        {{ planAgentCompactLabel(planAgentBindingStatus(plan, agentRole)) }}
                      </span>
                      <v-icon
                        v-if="planAgentBindingStatus(plan, agentRole)?.canOpen && !planAgentBindingStatus(plan, agentRole)?.working"
                        class="knowledge-plan-agent-open-icon"
                        size="18"
                      >mdi-open-in-new</v-icon>
                    </span>
                  </button>
                </div>
                <div
                  v-for="agentRole in planAgentRoles(plan)"
                  v-show="planAgentNotices[planAgentOpenKey(plan.id, agentRole)]"
                  :key="`${plan.id}-${agentRole}-notice`"
                  class="knowledge-plan-agent-notice rr-panel-enter"
                  :data-tone="planAgentNotices[planAgentOpenKey(plan.id, agentRole)]?.tone"
                  role="status"
                >
                  {{ planAgentNotices[planAgentOpenKey(plan.id, agentRole)]?.text }}
                </div>
              </section>

              <section v-if="!planHost && planAcceptsGuidance(plan)" class="knowledge-approval-panel" data-state="guidance">
                <div class="knowledge-approval-head">
                  <div>
                    <span>{{ t(feedbackQuestions(plan).length ? "补充信息" : "计划引导") }}</span>
                    <b>{{ t(feedbackQuestions(plan).length ? "回答 Agent 的问题" : "补充计划的方向、范围或优先级") }}</b>
                  </div>
                  <v-chip color="primary" size="x-small" variant="tonal">{{ t("可引导") }}</v-chip>
                </div>
                <p>{{ t(feedbackQuestions(plan).length ? "Agent 收到补充后会重新分析，再判断是否还需信息，或已能提交方案审批。" : "补充内容会交给原任务。Agent 会重新核对计划，再决定下一步。") }}</p>
                <div v-if="guidanceRecordsForDisplay(plan).length" class="knowledge-approval-history" :aria-label="t('计划引导记录')">
                  <article
                    v-for="feedback in guidanceRecordsForDisplay(plan)"
                    :key="feedback.id"
                    class="knowledge-approval-record"
                    :data-author="feedback.author"
                  >
                    <span>{{ feedbackRecordLabel(feedback) }} · <time data-no-i18n>{{ formatDate(feedback.createdAt) }}</time></span>
                    <b data-no-i18n>{{ feedback.text }}</b>
                    <div v-if="(feedback.attachments || []).length" class="knowledge-approval-record-attachments">
                      <v-chip
                        v-for="attachment in feedback.attachments"
                        :key="`${feedback.id}-${attachment.sha256}`"
                        prepend-icon="mdi-paperclip"
                        size="x-small"
                        variant="tonal"
                        data-no-i18n
                      >
                        {{ attachment.name }} · {{ formatAttachmentSize(attachment.size) }}
                      </v-chip>
                    </div>
                    <div v-if="(feedback.planAttachments || []).length" class="knowledge-approval-record-attachments">
                      <v-chip
                        v-for="attachment in feedback.planAttachments"
                        :key="`${feedback.id}-plan-${attachment.id}`"
                        prepend-icon="mdi-at"
                        size="x-small"
                        variant="tonal"
                        color="primary"
                        data-no-i18n
                      >
                        {{ attachment.name }} · {{ formatAttachmentSize(attachment.size) }}
                      </v-chip>
                    </div>
                  </article>
                </div>
                <PlanQuestionFields v-if="feedbackFocusActive(plan)" presentation="context" :questions="feedbackQuestions(plan)" :answers="questionAnswers(plan)" :form-id="`context-${plan.id}`" :plan-attachments="plan.attachments" :attachment-url="id => planAttachmentUrl(plan.id, id)" disabled submit-disabled />
                <Teleport to="#feedback-focus-actions" :disabled="!feedbackFocusActive(plan)">
                <div>
                <div
                  v-if="guidanceComposeStatus(plan)"
                  class="knowledge-approval-compose-status"
                  :data-tone="guidanceComposeStatus(plan)?.tone"
                  role="status"
                >
                  <span class="knowledge-approval-compose-status-icon">
                    <v-icon size="18">{{ guidanceComposeStatus(plan)?.icon }}</v-icon>
                  </span>
                  <span class="knowledge-approval-compose-status-copy">
                    <b>{{ guidanceComposeStatus(plan)?.title }}</b>
                    <span>{{ guidanceComposeStatus(plan)?.text }}</span>
                  </span>
                </div>
                <PlanQuestionFields
                  v-if="feedbackQuestions(plan).length"
                  :presentation="feedbackFocusActive(plan) ? 'answers' : undefined" :questions="feedbackQuestions(plan)" :answers="questionAnswers(plan)" :form-id="`guidance-${plan.id}`"
                    :plan-attachments="plan.attachments" :attachment-url="(id) => planAttachmentUrl(plan.id, id)"
                    :submit-disabled="!canSubmitPlanGuidance(plan, false)"
                    @add-files="addApprovalFiles(plan.id, $event.files, $event.fromClipboard)"
                    @submit="sendPlanGuidance(plan, false)"
                  :disabled="!canEditPlanGuidance(plan) || Boolean(approvalDeliveryPending[plan.id])"
                  @change="(id, answer) => updateQuestionAnswer(plan, id, answer)"
                />
                <PlanFeedbackComposer
                  :composer-id="`guidance-${plan.id}`"
                  :actions-target="feedbackFocusActive(plan) ? '#feedback-focus-submit' : undefined"
                    :footer-only="Boolean(feedbackQuestions(plan).length)"
                  :model-value="approvalDrafts[plan.id] || ''"
                  :plan-attachments="plan.attachments"
                  :attachments="approvalAttachmentsFor(plan.id)"
                  :attachment-url="(attachmentId) => planAttachmentUrl(plan.id, attachmentId)"
                  :label="t('计划引导')"
                  :placeholder="t('例如：先确认入口关闭后的整体体验，再根据结果调整后续步骤。')"
                  :hint="t('输入 @ 可引用计划附件；Enter 仅提交保存，Shift+Enter 换行。选择“提交并投递”才会通知 Agent。')"
                  :disabled="!canEditPlanGuidance(plan)"
                  :submit-disabled="!canSubmitPlanGuidance(plan)"
                  :pending="Boolean(approvalPending[plan.id])"
                  :notice="approvalNotices[plan.id]"
                  :submit-label="t('提交并投递')"
                  :submit-record-only-label="t('提交')"
                  :record-only-disabled="!canSubmitPlanGuidance(plan, false)"
                  submit-icon="mdi-send-outline"
                  :footer-text="t('提交仅保存；提交并投递会通知 Agent。')"
                  @update:model-value="approvalDrafts[plan.id] = $event"
                  @add-files="addApprovalFiles(plan.id, $event.files, $event.fromClipboard)"
                  @remove-attachment="removeApprovalAttachment(plan.id, $event)"
                  @submit="sendPlanGuidance(plan)"
                  @submit-record-only="sendPlanGuidance(plan, false)"
                />
                </div>
                </Teleport>
              </section>
              <div v-if="planFullDetailsLoaded[plan.id] && plan.steps.length" class="knowledge-steps">
                <div class="knowledge-steps-head">
                  <div>
                    <span>{{ t("计划步骤") }}</span>
                    <b>{{ plan.steps.length }} {{ t("个步骤") }}</b>
                  </div>
                  <small>{{ completedSteps(plan) }}/{{ plan.steps.length }} {{ t("已完成") }}</small>
                </div>
                <div
                  v-for="(step, index) in plan.steps"
                  :key="step.id"
                  class="knowledge-step"
                  :class="{
                    current: step.id === plan.currentStepId,
                    completed: Boolean(step.completedAt),
                    blocked: stepIsBlocked(plan, step),
                    'has-approval': isApprovalStep(plan, step)
                  }"
                >
                    <details class="knowledge-step-disclosure">
                    <summary class="knowledge-step-header">
                      <div class="knowledge-step-index">{{ index + 1 }}</div>
                      <div class="knowledge-step-title-row">
                        <small v-if="step.id === plan.currentStepId && step.startedAt" class="knowledge-step-time" data-no-i18n><span class="knowledge-step-time-label">{{ t("开始时间") }}</span>{{ formatDate(step.startedAt) }}</small>
                        <small v-else-if="step.completedAt" class="knowledge-step-time" data-no-i18n><span class="knowledge-step-time-label">{{ t("完成时间") }}</span>{{ formatDate(step.completedAt) }}</small>
                        <b data-no-i18n>{{ step.title }}</b>
                      </div>
                      <v-chip
                        v-if="stepIsBlocked(plan, step) || step.id === plan.currentStepId || step.completedAt"
                        :color="stepColor(plan, step)"
                        size="x-small"
                        variant="tonal"
                      >{{ step.completedAt ? t("已完成") : planStatusLabel(plan) }}</v-chip>
                    </summary>
                    <div v-if="step.detail || step.resourceRecords?.length || step.waitingFor || (stepIsBlocked(plan, step) && step.blockedBy)" class="knowledge-step-copy">
                      <PlanStepDetail v-if="step.detail" class="knowledge-step-detail" :text="step.detail" />
                      <details v-if="step.resourceRecords?.length" class="knowledge-step-resources">
                        <summary>{{ t('文件变动') }} · {{ step.resourceRecords.length }}</summary>
                        <div v-for="record in step.resourceRecords" :key="record.id" class="knowledge-resource-record">
                          <time :datetime="record.time" data-no-i18n>{{ formatDate(record.time) }}</time>
                          <ul>
                            <li v-for="resource in record.resources" :key="resource.path">
                              <div class="knowledge-resource-heading">
                                <span class="knowledge-resource-change">{{ isEnglish ? resource.change : ({ added: '新增', modified: '修改', deleted: '删除' }[resource.change] || resource.change) }}</span>
                                <code data-no-i18n>{{ resource.path }}</code>
                              </div>
                              <p data-no-i18n>{{ resource.summary }}</p>
                              <details v-if="resource.sha256" class="knowledge-resource-hash">
                                <summary>SHA-256</summary>
                                <code data-no-i18n>{{ resource.sha256 }}</code>
                              </details>
                            </li>
                          </ul>
                        </div>
                      </details>
                      <small v-if="step.waitingFor" data-no-i18n>等待：{{ step.waitingFor }}</small>
                      <small v-if="stepIsBlocked(plan, step) && step.blockedBy" data-no-i18n>{{ step.blockedBy }}</small>
                    </div>
                    </details>
                    <section v-if="isApprovalStep(plan, step)" class="knowledge-approval-panel" :data-state="plan.presentation.approval.state">
                  <div class="knowledge-approval-head">
                    <div>
                      <span>{{ plan.presentation.approval.label }}</span>
                      <b>{{ t(plan.presentation.approval.state === "approved" ? "审批意见已保存" : "确认是否执行") }}</b>
                    </div>
                    <v-chip :color="plan.presentation.approval.state === 'approved' ? 'success' : plan.presentation.approval.state === 'ready' ? 'primary' : 'warning'" size="x-small" variant="tonal">
                      {{ t(plan.presentation.approval.state === "approved" ? "已审批" : plan.presentation.approval.state === "ready" ? "可审批" : "方案尚未写完整") }}
                    </v-chip>
                    <v-btn v-if="plan.presentation.approval.state === 'approved'" size="small" variant="text"
                      :aria-expanded="isApprovalExpanded(plan)" :aria-controls="`approval-body-${plan.id}`"
                      :disabled="Boolean(approvalPending[plan.id])"
                      @click="approvalEditing[plan.id] ? approvalEditing[plan.id] = false : openApprovalEditor(plan)">
                      {{ t(approvalEditing[plan.id] ? "收起审批" : "编辑审批") }}
                    </v-btn>
                  </div>
                  <p v-if="!isApprovalExpanded(plan)" data-no-i18n>{{ plan.presentation.approval.contract?.request }}</p>
                  <div v-if="!isApprovalExpanded(plan) && approvalNotices[plan.id]" role="status">{{ approvalNotices[plan.id].text }}</div>

                  <div v-if="isApprovalExpanded(plan)" :id="`approval-body-${plan.id}`">
                  <div>
                  <v-alert
                    v-if="plan.presentation.approval.missing.length"
                    type="warning"
                    variant="tonal"
                    density="compact"
                    class="knowledge-approval-missing"
                  >
                    <b>方案还缺少以下内容：</b>
                    <span>{{ plan.presentation.approval.missing.map(approvalMissingLabel).join("、") }}</span>
                    <small>Agent 需要先补全方案，再请你审批。</small>
                  </v-alert>
                  <div v-if="plan.presentation.approval.contract" class="knowledge-approval-contract">
                    <div class="knowledge-approval-contract-lead">
                      <span>{{ t("准备修改什么") }}</span>
                      <b data-no-i18n>{{ plan.presentation.approval.contract.request || "未填写" }}</b>
                      <template v-if="plan.presentation.approval.contract.recommendation && plan.presentation.approval.contract.recommendation !== plan.presentation.approval.contract.request">
                        <span>{{ t("修改方案") }}</span>
                        <b data-no-i18n>{{ plan.presentation.approval.contract.recommendation }}</b>
                      </template>

                    </div>

                    <section v-if="plan.attachments.length" class="knowledge-approval-evidence">
                      <h4>{{ t('附件与预览') }} <small>{{ plan.attachments.length }}</small></h4>
              <PlanAttachmentGallery
                :plan="plan"
                :plan-attachment-url="planAttachmentUrl"
                :plan-video-thumbnail-url="planVideoThumbnailUrl"
                :plan-media-load-state="planMediaLoadState"
                :set-plan-media-load-state="setPlanMediaLoadState"
                :capture-plan-video-duration="capturePlanVideoDuration"
                :displayed-plan-video-duration="displayedPlanVideoDuration"
                :plan-markdown-teaser="planMarkdownTeaser"
                :open-plan-media-preview="openPlanMediaPreview"
                :open-plan-markdown-preview="openPlanMarkdownPreview"
                :format-attachment-size="formatAttachmentSize"
              />
                    </section>
                    <details class="knowledge-approval-disclosure">
                      <summary>{{ t("完整方案与审批记录") }}</summary>
                    <details class="knowledge-approval-disclosure">
                      <summary>{{ t("方案依据") }}</summary>
                      <div class="knowledge-approval-disclosure-body">
                      <h4 v-if="plan.presentation.approval.contract.alternatives?.length">{{ t("其它考虑") }}</h4>
                      <ul class="knowledge-approval-alternatives">
                        <li v-for="(item, index) in (plan.presentation.approval.contract.alternatives || [])" :key="`alternative-${index}`" data-no-i18n>{{ item }}</li>
                      </ul>
                      <h4>{{ t("方案依据") }}</h4>
                      <small data-no-i18n>{{ plan.presentation.approval.contract.reason || "未填写审批原因" }}</small>
                      </div>
                    </details>
                    <details v-if="plan.presentation.approval.contract.files.length" class="knowledge-approval-disclosure">
                      <summary>{{ t("文件改动") }} <small>{{ plan.presentation.approval.contract.files.length }}</small></summary>
                      <div class="knowledge-approval-disclosure-body">
                      <div v-for="(item, index) in plan.presentation.approval.contract.files" :key="`file-${index}`" class="knowledge-approval-contract-item">
                        <div><v-chip size="x-small" variant="tonal">{{ approvalFileAction(item.action) }}</v-chip><code data-no-i18n>{{ item.path }}</code></div>
                        <p data-no-i18n>{{ item.change }}</p>
                        <small v-if="item.destination" data-no-i18n>目标：{{ item.destination }}</small>
                      </div>
                    </div>
                    </details>
                    <details v-if="plan.presentation.approval.contract.commands.length" class="knowledge-approval-disclosure">
                      <summary>{{ t("执行命令") }} <small>{{ plan.presentation.approval.contract.commands.length }}</small></summary>
                      <div class="knowledge-approval-disclosure-body">
                      <div v-for="(item, index) in plan.presentation.approval.contract.commands" :key="`command-${index}`" class="knowledge-approval-contract-item">
                        <code data-no-i18n>{{ item.command }}</code>
                        <p data-no-i18n>{{ item.purpose }}</p>
                        <small v-if="item.expectedEffect" data-no-i18n>预期影响：{{ item.expectedEffect }}</small>
                      </div>
                    </div>
                    </details>
                    <section v-if="plan.presentation.approval.contract.changes.length" class="knowledge-approval-contract-section knowledge-approval-impact">
                      <h4>{{ t("配置与外部影响") }}</h4>
                      <div v-for="(item, index) in plan.presentation.approval.contract.changes" :key="`change-${index}`" class="knowledge-approval-contract-item">
                        <b data-no-i18n>{{ item.target }}</b>
                        <p data-no-i18n>{{ item.change }}</p>
                        <small v-if="item.impact" data-no-i18n>影响：{{ item.impact }}</small>
                      </div>
                    </section>
                    <details class="knowledge-approval-disclosure">
                      <summary>{{ t('验收、回退与范围') }}</summary>
                    <div class="knowledge-approval-contract-grid">
                      <section>
                        <h4>批准后如何验证</h4>
                        <ul><li v-for="(item, index) in plan.presentation.approval.contract.validation" :key="`validation-${index}`" data-no-i18n>{{ item }}</li></ul>
                      </section>
                      <section>
                        <h4>失败时如何回退</h4>
                        <ul><li v-for="(item, index) in plan.presentation.approval.contract.rollback" :key="`rollback-${index}`" data-no-i18n>{{ item }}</li></ul>
                      </section>
                      <section>
                        <h4>明确不在本次范围</h4>
                        <ul><li v-for="(item, index) in plan.presentation.approval.contract.outOfScope" :key="`scope-${index}`" data-no-i18n>{{ item }}</li></ul>
                      </section>
                    </div>
                    </details>

                    <details class="knowledge-approval-disclosure">
                      <summary>{{ t("审批请求与回执") }}</summary>
                      <div class="knowledge-approval-disclosure-body">
                        <span>审批人 / 责任人</span>
                        <p data-no-i18n>{{ plan.presentation.approval.contract.approver || "未填写" }}</p>
                      <div class="knowledge-approval-contract-item">
                        <b>最近请求时间</b>
                        <p data-no-i18n>{{ plan.presentation.approval.contract.requestedAt ? formatDate(plan.presentation.approval.contract.requestedAt) : "未填写" }}</p>
                        <b>来源消息 / Feedback</b>
                        <p data-no-i18n>{{ plan.presentation.approval.contract.sourceMessageId || plan.presentation.approval.contract.feedbackId || "未填写" }}</p>
                        <b>当前回执状态</b>
                        <p>{{ approvalResponseStatusLabel(plan.presentation.approval.contract.responseStatus) }}</p>
                        <small v-if="plan.approval.latest" data-no-i18n>最近记录：{{ plan.approval.latest.id }} · {{ plan.approval.latest.deliveryStatus }} · {{ formatDate(plan.approval.latest.updatedAt) }}</small>
                      </div>
                    </div>
                    </details>
                    </details>
                  </div>
                  <details v-if="approvalRecordsForDisplay(plan).length" class="knowledge-approval-disclosure">
                    <summary>{{ t('审批意见记录') }} <small>{{ approvalRecordsForDisplay(plan).length }}</small></summary>
                  <div v-if="approvalRecordsForDisplay(plan).length" class="knowledge-approval-history" :aria-label="t('审批意见记录')">
                    <article
                      v-for="feedback in approvalRecordsForDisplay(plan)"
                      :key="feedback.id"
                      class="knowledge-approval-record"
                      :data-author="feedback.author"
                    >
                      <span>{{ feedbackRecordLabel(feedback) }} · <time data-no-i18n>{{ formatDate(feedback.createdAt) }}</time></span>
                      <b data-no-i18n>{{ feedback.text }}</b>
                      <div v-if="(feedback.attachments || []).length" class="knowledge-approval-record-attachments">
                        <v-chip
                          v-for="attachment in feedback.attachments"
                          :key="`${feedback.id}-${attachment.sha256}`"
                          prepend-icon="mdi-paperclip"
                          size="x-small"
                          variant="tonal"
                          data-no-i18n
                        >
                          {{ attachment.name }} · {{ formatAttachmentSize(attachment.size) }}
                        </v-chip>
                      </div>
                      <div v-if="(feedback.planAttachments || []).length" class="knowledge-approval-record-attachments">
                        <v-chip
                          v-for="attachment in feedback.planAttachments"
                          :key="`${feedback.id}-plan-${attachment.id}`"
                          prepend-icon="mdi-at"
                          size="x-small"
                          variant="tonal"
                          color="primary"
                          data-no-i18n
                        >
                          {{ attachment.name }} · {{ formatAttachmentSize(attachment.size) }}
                        </v-chip>
                      </div>
                    </article>
                  </div>
                  </details>
                  </div>
                  <PlanQuestionFields v-if="feedbackFocusActive(plan)" presentation="context" :questions="feedbackQuestions(plan)" :answers="questionAnswers(plan)" :form-id="`context-${plan.id}`" :plan-attachments="plan.attachments" :attachment-url="id => planAttachmentUrl(plan.id, id)" disabled submit-disabled />
                <Teleport to="#feedback-focus-actions" :disabled="!feedbackFocusActive(plan)">
                  <div>
                  <div
                    v-if="approvalComposeStatus(plan)"
                    class="knowledge-approval-compose-status"
                    :data-tone="approvalComposeStatus(plan)?.tone"
                    role="status"
                  >
                    <span class="knowledge-approval-compose-status-icon">
                      <v-icon size="18">{{ approvalComposeStatus(plan)?.icon }}</v-icon>
                    </span>
                    <span class="knowledge-approval-compose-status-copy">
                      <b>{{ approvalComposeStatus(plan)?.title }}</b>
                      <span>{{ approvalComposeStatus(plan)?.text }}</span>
                    </span>
                  </div>
                  <PlanQuestionFields
                    v-if="feedbackQuestions(plan).length"
                    :presentation="feedbackFocusActive(plan) ? 'answers' : undefined" :questions="feedbackQuestions(plan)" :answers="questionAnswers(plan)" :form-id="`approval-${plan.id}`"
                    :plan-attachments="plan.attachments" :attachment-url="(id) => planAttachmentUrl(plan.id, id)"
                    :submit-disabled="!canSubmitApproval(plan, false)"
                    @add-files="addApprovalFiles(plan.id, $event.files, $event.fromClipboard)"
                    @submit="sendApprovalSuggestion(plan, false)"
                    :disabled="!canEditApprovalFeedback(plan) || Boolean(approvalDeliveryPending[plan.id])"
                    @change="(id, answer) => updateQuestionAnswer(plan, id, answer)"
                  />
                  <v-alert v-if="approvalEditing[plan.id] && !approvalRestoredFeedback[plan.id]?.formData" type="info" variant="tonal" density="compact">
                    {{ t("旧反馈仅供参考，请重新选择审批意见。") }}
                    <p data-no-i18n>{{ approvalRestoredFeedback[plan.id]?.text || approvalRecordsForDisplay(plan).find(feedback => feedback.author === 'user')?.text }}</p>
                  </v-alert>
                  <div v-if="approvalRestoredFeedback[plan.id] && (approvalRestoredFeedback[plan.id]?.attachments?.length || approvalRestoredFeedback[plan.id]?.planAttachments?.length)">
                    <v-checkbox v-model="approvalReuseAttachments[plan.id]" :label="t('保留原审批附件')" :disabled="!canEditApprovalFeedback(plan)" hide-details density="compact" />
                    <ul><li v-for="(attachment, index) in [...(approvalRestoredFeedback[plan.id]?.attachments || []), ...(approvalRestoredFeedback[plan.id]?.planAttachments || [])]" :key="index" data-no-i18n>{{ attachment.name }}</li></ul>
                  </div>
                  <PlanFeedbackComposer
                    :composer-id="`approval-${plan.id}`"
                    :actions-target="feedbackFocusActive(plan) ? '#feedback-focus-submit' : undefined"
                    :footer-only="false"
                    :model-value="approvalDrafts[plan.id] || ''"
                    :plan-attachments="plan.attachments"
                    :attachments="approvalAttachmentsFor(plan.id)"
                    :attachment-url="(attachmentId) => planAttachmentUrl(plan.id, attachmentId)"
                    :label="approvalFeedbackLabel(plan)"
                    :placeholder="approvalFeedbackPlaceholder(plan)"
                    :hint="approvalFeedbackHint(plan)"
                    :disabled="!canEditApprovalFeedback(plan)"
                    :submit-disabled="!canSubmitApproval(plan)"
                    :pending="Boolean(approvalPending[plan.id])"
                    :notice="approvalNotices[plan.id]"
                    :submit-label="t('提交并投递')"
                    :submit-record-only-label="t('提交')"
                    :record-only-disabled="!canSubmitApproval(plan, false)"
                    submit-icon="mdi-send-check-outline"
                    footer-text="提交仅保存；提交并投递会通知 Agent。"
                    @update:model-value="approvalDrafts[plan.id] = $event"
                    @add-files="addApprovalFiles(plan.id, $event.files, $event.fromClipboard)"
                    @remove-attachment="removeApprovalAttachment(plan.id, $event)"
                    @submit="sendApprovalSuggestion(plan, true)"
                    @submit-record-only="sendApprovalSuggestion(plan, false)"
                  />
                  </div>
                  </Teleport>
                  </div>
                    </section>
                </div>
                <section class="knowledge-work-history" :data-expanded="Boolean(planWorkHistoryExpanded[plan.id])">
                  <button
                    class="knowledge-work-history-toggle"
                    type="button"
                    :aria-expanded="Boolean(planWorkHistoryExpanded[plan.id])"
                    :aria-controls="`plan-work-history-${plan.id}`"
                    @click="togglePlanWorkHistory(plan)"
                  >
                    <span>
                      <v-icon size="18">mdi-history</v-icon>
                      <b>{{ t("工作留痕") }}</b>
                      <small>
                        {{ plan.approval.count }} {{ t("条反馈") }}
                        <template v-if="planHistoryRecords[plan.id]"> · {{ planHistoryRecords[plan.id].length }} {{ t("次计划记录") }}</template>
                      </small>
                    </span>
                    <v-icon size="18">{{ planWorkHistoryExpanded[plan.id] ? "mdi-chevron-up" : "mdi-chevron-down" }}</v-icon>
                  </button>
                  <div v-if="planWorkHistoryExpanded[plan.id]" :id="`plan-work-history-${plan.id}`" class="knowledge-work-history-body">
                    <p>{{ t("这里保留整个计划的引导、审批意见、Agent 回复和计划版本；计划完成或归档后仍可查看。") }}</p>
                    <div class="knowledge-work-history-groups">
                      <section class="knowledge-work-history-group">
                        <h4>{{ t("计划引导记录") }}</h4>
                        <div v-if="guidanceRecordsForDisplay(plan).length" class="knowledge-approval-history">
                          <article
                            v-for="feedback in guidanceRecordsForDisplay(plan)"
                            :key="`work-guidance-${feedback.id}`"
                            class="knowledge-approval-record"
                            :data-author="feedback.author"
                          >
                            <span>{{ feedbackRecordLabel(feedback) }} · <time data-no-i18n>{{ formatDate(feedback.createdAt) }}</time></span>
                            <b data-no-i18n>{{ feedback.text }}</b>
                            <small data-no-i18n>{{ feedback.deliveryStatus }}</small>
                          </article>
                        </div>
                        <p v-else>{{ t("还没有计划引导记录。") }}</p>
                      </section>
                      <section class="knowledge-work-history-group">
                        <h4>{{ t("审批意见记录") }}</h4>
                        <div v-if="approvalRecordsForDisplay(plan).length" class="knowledge-approval-history">
                          <article
                            v-for="feedback in approvalRecordsForDisplay(plan)"
                            :key="`work-approval-${feedback.id}`"
                            class="knowledge-approval-record"
                            :data-author="feedback.author"
                          >
                            <span>{{ feedbackRecordLabel(feedback) }} · <time data-no-i18n>{{ formatDate(feedback.createdAt) }}</time></span>
                            <b data-no-i18n>{{ feedback.text }}</b>
                            <small v-if="feedback.stepTitle || feedback.stepId" data-no-i18n>{{ feedback.stepTitle || feedback.stepId }}</small>
                            <small data-no-i18n>{{ feedback.deliveryStatus }}</small>
                          </article>
                        </div>
                        <p v-else>{{ t("还没有审批意见记录。") }}</p>
                      </section>
                    </div>
                    <section class="knowledge-work-history-group knowledge-current-approval-history">
                      <h4>{{ t("步骤审批合同") }}</h4>
                      <p>{{ t("当前计划中的审批合同会保留在对应步骤；计划完成后仍可在这里查看。") }}</p>
                      <div v-if="planApprovalContractsForHistory(plan).length" class="knowledge-plan-history-records">
                        <details v-for="step in planApprovalContractsForHistory(plan)" :key="`current-contract-${step.id}`" class="knowledge-plan-history-record">
                          <summary>
                            <span>{{ step.title }}</span>
                            <span>{{ approvalResponseStatusLabel(step.approvalRequest?.responseStatus) }}</span>
                          </summary>
                          <section class="knowledge-plan-history-approval">
                            <p><b>{{ t("审批请求") }}：</b><span data-no-i18n>{{ step.approvalRequest?.request }}</span></p>
                            <p><b>{{ t("推荐方案") }}：</b><span data-no-i18n>{{ step.approvalRequest?.recommendation || t("未填写") }}</span></p>
                            <p><b>{{ t("审批原因") }}：</b><span data-no-i18n>{{ step.approvalRequest?.reason }}</span></p>
                            <p><b>{{ t("审批回执") }}：</b><span>{{ approvalResponseStatusLabel(step.approvalRequest?.responseStatus) }}</span></p>
                            <div class="knowledge-plan-history-contract-lists">
                              <div v-if="step.approvalRequest?.validation.length"><b>{{ t("验证方式") }}</b><ul><li v-for="item in step.approvalRequest?.validation || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                              <div v-if="step.approvalRequest?.rollback.length"><b>{{ t("回退方案") }}</b><ul><li v-for="item in step.approvalRequest?.rollback || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                              <div v-if="step.approvalRequest?.outOfScope.length"><b>{{ t("范围外内容") }}</b><ul><li v-for="item in step.approvalRequest?.outOfScope || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                            </div>
                          </section>
                        </details>
                      </div>
                      <p v-else>{{ t("当前计划没有步骤审批合同。") }}</p>
                    </section>
                    <section class="knowledge-work-history-group knowledge-plan-version-history">
                      <h4>{{ t("计划版本记录") }}</h4>
                      <div v-if="planHistoryLoading[plan.id]" class="knowledge-plan-history-loading" role="status">
                        <v-progress-circular indeterminate size="16" width="2" color="primary" />
                        <span>{{ t("正在读取工作留痕…") }}</span>
                      </div>
                      <div v-else-if="planHistoryRecords[plan.id]?.length" class="knowledge-plan-history-records">
                        <details v-for="record in planHistoryRecords[plan.id]" :key="record.id" class="knowledge-plan-history-record">
                          <summary>
                            <button v-if="historyActorCanOpen(record)" type="button" class="knowledge-history-actor" data-no-i18n
                              :title="record.actor?.sessionId" :disabled="historyAgentPending[`${plan.id}/${record.id}`]"
                              @click.stop.prevent="openHistoryActor(plan, record)">{{ historyActorLabel(record) }}</button>
                            <span v-else class="knowledge-history-actor-label" data-no-i18n>{{ historyActorLabel(record) }}</span>
                            <span>{{ planHistoryLabel(record) }}</span>
                            <time data-no-i18n>{{ formatDate(record.recordedAt) }}</time>
                            <span v-if="historyAgentErrors[`${plan.id}/${record.id}`]" class="knowledge-history-error" role="status" data-no-i18n>{{ historyAgentErrors[`${plan.id}/${record.id}`] }}</span>
                          </summary>
                          <div class="knowledge-plan-history-summary">
                            <span v-if="record.actor?.sessionId" data-no-i18n>{{ record.actor.agentType }} · {{ record.actor.sessionId }}</span>
                            <span>{{ t("计划状态") }}：{{ record.after.status }}</span>
                            <span v-if="planHistoryCurrentStep(record)">{{ t("当前步骤") }}：{{ planHistoryCurrentStep(record)?.title }}</span>
                            <span v-if="record.before">{{ t("变更前") }}：{{ record.before.status }}</span>
                          </div>
                          <section
                            v-for="step in planHistoryApprovalSteps(record)"
                            :key="`${record.id}-${step.id}`"
                            class="knowledge-plan-history-approval"
                          >
                            <h5>{{ step.title }}</h5>
                            <p><b>{{ t("审批请求") }}：</b><span data-no-i18n>{{ step.approvalRequest?.request }}</span></p>
                            <p><b>{{ t("推荐方案") }}：</b><span data-no-i18n>{{ step.approvalRequest?.recommendation || t("未填写") }}</span></p>
                            <p><b>{{ t("审批原因") }}：</b><span data-no-i18n>{{ step.approvalRequest?.reason }}</span></p>
                            <p><b>{{ t("审批回执") }}：</b><span>{{ approvalResponseStatusLabel(step.approvalRequest?.responseStatus) }}</span></p>
                            <div v-if="step.approvalRequest?.files.length || step.approvalRequest?.commands.length || step.approvalRequest?.changes.length" class="knowledge-plan-history-actions">
                              <b>{{ t("涉及改动") }}</b>
                              <ul>
                                <li v-for="file in step.approvalRequest?.files || []" :key="`${file.action}-${file.path}`" data-no-i18n>{{ approvalFileAction(file.action) }} · {{ file.path }} · {{ file.change }}</li>
                                <li v-for="command in step.approvalRequest?.commands || []" :key="command.command" data-no-i18n>{{ command.command }} · {{ command.purpose }}</li>
                                <li v-for="change in step.approvalRequest?.changes || []" :key="change.target" data-no-i18n>{{ change.target }} · {{ change.change }}</li>
                              </ul>
                            </div>
                            <div class="knowledge-plan-history-contract-lists">
                              <div v-if="step.approvalRequest?.validation.length"><b>{{ t("验证方式") }}</b><ul><li v-for="item in step.approvalRequest?.validation || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                              <div v-if="step.approvalRequest?.rollback.length"><b>{{ t("回退方案") }}</b><ul><li v-for="item in step.approvalRequest?.rollback || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                              <div v-if="step.approvalRequest?.outOfScope.length"><b>{{ t("范围外内容") }}</b><ul><li v-for="item in step.approvalRequest?.outOfScope || []" :key="item" data-no-i18n>{{ item }}</li></ul></div>
                            </div>
                          </section>
                        </details>
                      </div>
                      <p v-else>{{ t("当前计划没有可读取的版本记录。") }}</p>
                    </section>
                  </div>
                </section>
              </div>
            </div>
              </div>
            </article>
        </div>

        <div
          v-if="!feedbackFocusOpen && (hasMorePlans || hasMoreRenderedPlans)"
          ref="planLoadMoreSentinel"
          class="knowledge-load-more"
          aria-live="polite"
        >
          <v-progress-circular v-if="loadingMorePlans" indeterminate size="20" width="2" color="primary" />
          <span>{{ t(loadingMorePlans ? "正在加载更多…" : "继续向下滚动加载更多计划") }}</span>
          <v-btn v-if="!loadingMorePlans" size="small" variant="text" @click="hasMoreRenderedPlans ? loadMoreRenderedPlans() : retryPlanPages()">{{ t("加载更多") }}</v-btn>
        </div>

        <div v-if="planListReady && !planError && !planPageError && !loading && !loadingMorePlans && !hasMorePlans && !visiblePlansForView.length && !planCollectionPartial" class="knowledge-empty">
          <v-icon size="32">mdi-clipboard-text-off-outline</v-icon>
          <b>没有匹配的计划</b>
          <span>{{ planListHasFilters ? t("可以调整筛选条件，恢复其它计划。") : activeView === "archived" ? t("当前没有匹配的已归档计划。") : t("可以清空搜索，或等待 Agent 通过 Manager 写入计划。") }}</span>
        </div>
      </div>

      </div>

      <div v-if="roleId && showsMemoryList" class="knowledge-memory-grid">
        <v-list v-if="!visibleMemoryForView.length && memoryPreviewRows.length" density="compact" :aria-label="t('上次读取')">
          <v-list-subheader>{{ t('上次读取') }}</v-list-subheader>
          <v-list-item v-for="row in memoryPreviewRows" :key="row.id" :title="row.title" :subtitle="formatDate(row.updatedAt)" data-no-i18n />
        </v-list>
        <div v-if="activeView === 'archived'" class="knowledge-subsection-heading knowledge-memory-heading">
          <v-icon size="20">mdi-archive-outline</v-icon>
          <b>{{ t("已归档记忆") }}</b>
        </div>
        <div v-if="activeView === 'recent_memory' && recentMemoryConsolidationNotice" class="knowledge-memory-consolidation-panel">
          <div class="knowledge-memory-consolidation-icon">
            <v-icon size="22">mdi-timer-sand</v-icon>
          </div>
          <div>
            <small>{{ t("近期记忆沉淀") }}</small>
            <b>{{ recentMemoryConsolidationNotice }}</b>
            <strong v-if="nextMemoryConsolidationTriggerMemory">
              {{ t("最不活跃记忆") }}：<span data-no-i18n>{{ nextMemoryConsolidationTriggerMemory.title }}</span>
            </strong>
            <em>{{ isEnglish ? `${memoryIdsEnteringNextConsolidation.size} memories will enter this consolidation` : `预计 ${memoryIdsEnteringNextConsolidation.size} 条记忆进入本次沉淀` }}</em>
          </div>
          <span>{{ t("24 / 72 小时规则") }}</span>
        </div>
        <article
          v-for="memory in renderedMemoryForView"
          :key="memory.id"
          class="knowledge-memory-card"
          :class="{ 'will-consolidate': memoryIdsEnteringNextConsolidation.has(memory.id) }"
        >
          <div class="knowledge-memory-icon">
            <v-icon>{{ activeView === "consolidated_memory" ? "mdi-bookshelf" : activeView === "archived" ? "mdi-archive-outline" : "mdi-memory" }}</v-icon>
          </div>
          <div class="knowledge-memory-copy">
            <div class="knowledge-memory-head">
              <div>
                <div class="knowledge-memory-kicker-row">
                  <div class="knowledge-kicker">{{ activeView === "consolidated_memory" ? "CONSOLIDATED" : activeView === "archived" ? "ARCHIVED" : "RECENT" }}</div>
                  <span v-if="memoryIdsEnteringNextConsolidation.has(memory.id)">{{ t("将进入本次沉淀") }}</span>
                </div>
                <h2 data-no-i18n>{{ memory.title }}</h2>
              </div>
              <div class="knowledge-memory-times">
                <span>
                  <small>{{ t("记录时间") }}</small>
                  <time data-no-i18n :datetime="memory.createdAt">{{ formatDate(memory.createdAt) }}</time>
                </span>
                <span v-if="activeView === 'archived'">
                  <small>{{ t("归档时间") }}</small>
                  <time v-if="memory.consolidatedAt" data-no-i18n :datetime="memory.consolidatedAt">{{ formatDate(memory.consolidatedAt) }}</time>
                  <b v-else>—</b>
                </span>
                <span v-else>
                  <small>{{ t("上次命中召回") }}</small>
                  <time v-if="memory.recalledAt" data-no-i18n :datetime="memory.recalledAt">{{ formatDate(memory.recalledAt) }}</time>
                  <b v-else>{{ t("尚未命中召回") }}</b>
                </span>
              </div>
            </div>
            <div class="knowledge-memory-body">
              <div class="knowledge-memory-markdown" data-no-i18n v-html="renderMemoryMarkdownPreview(memory.content)"></div>
              <div v-if="memory.source?.summary" class="knowledge-source" data-no-i18n>{{ memory.source.summary }}</div>
              <div v-if="memory.keywords.length" class="knowledge-keywords">
                <v-chip v-for="keyword in memory.keywords" :key="keyword" data-no-i18n size="x-small" variant="outlined">{{ keyword }}</v-chip>
              </div>
            </div>
            <div class="knowledge-memory-actions">
              <v-btn
                size="small"
                variant="text"
                prepend-icon="mdi-book-open-page-variant-outline"
                @click="openMemoryDetail(memory)"
              >{{ t("查看详情") }}</v-btn>
            </div>
          </div>
        </article>

        <div
          v-if="hasMoreMemory || hasMoreRenderedMemory"
          ref="memoryLoadMoreSentinel"
          class="knowledge-load-more memory"
          aria-live="polite"
        >
          <span v-if="memoryPageError && !hasMoreRenderedMemory" data-no-i18n>{{ memoryPageError }}</span>
          <span v-else>{{ t(memoryLoading && !hasMoreRenderedMemory ? "正在持续加载更多记忆…" : "继续向下滚动加载更多记忆") }}</span>
          <v-btn size="small" variant="text" :loading="memoryLoading && !hasMoreRenderedMemory"
            @click="hasMoreRenderedMemory ? loadMoreRenderedMemory() : loadMoreMemory()">
            {{ memoryPageError && !hasMoreRenderedMemory ? (isEnglish ? "Retry" : "重试") : t("加载更多") }}
          </v-btn>
        </div>

        <div
          v-if="!memoryLoading && !visibleMemoryForView.length && !memoryPreviewRows.length && !memoryError && !memoryPageError && !hasMoreMemory"
          class="knowledge-empty"
        >
          <v-icon size="32">mdi-book-open-blank-variant-outline</v-icon>
          <b>没有匹配的记忆</b>
          <span>当前视图只展示 Manager 返回的只读角色记忆。</span>
        </div>
      </div>
      </v-card>
    </div>

    <v-dialog
      :model-value="Boolean(memoryDetailPreview)"
      max-width="min(820px, 94vw)"
      @update:model-value="(open) => { if (!open) closeMemoryDetail(); }"
    >
      <v-card v-if="memoryDetailPreview" class="knowledge-memory-detail" variant="flat">
        <div class="knowledge-memory-detail-head">
          <div>
            <span>{{ t(memoryDetailPreview.kind === "consolidated" ? "沉淀记忆" : memoryDetailPreview.kind === "archived" ? "已归档记忆" : "近期记忆") }}</span>
            <b data-no-i18n>{{ memoryDetailPreview.memory.title }}</b>
          </div>
          <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭预览')" @click="closeMemoryDetail" />
        </div>
        <div class="knowledge-memory-detail-times">
          <span>
            <small>{{ t("记录时间") }}</small>
            <time data-no-i18n :datetime="memoryDetailPreview.memory.createdAt">{{ formatDate(memoryDetailPreview.memory.createdAt) }}</time>
          </span>
          <span v-if="memoryDetailPreview.kind === 'archived'">
            <small>{{ t("归档时间") }}</small>
            <time
              v-if="memoryDetailPreview.memory.consolidatedAt"
              data-no-i18n
              :datetime="memoryDetailPreview.memory.consolidatedAt"
            >{{ formatDate(memoryDetailPreview.memory.consolidatedAt) }}</time>
            <b v-else>—</b>
          </span>
          <span v-else>
            <small>{{ t("上次命中召回") }}</small>
            <time
              v-if="memoryDetailPreview.memory.recalledAt"
              data-no-i18n
              :datetime="memoryDetailPreview.memory.recalledAt"
            >{{ formatDate(memoryDetailPreview.memory.recalledAt) }}</time>
            <b v-else>{{ t("尚未命中召回") }}</b>
          </span>
        </div>
        <div class="knowledge-memory-detail-body">
          <div class="knowledge-memory-markdown" data-no-i18n v-html="renderMemoryMarkdownPreview(memoryDetailPreview.memory.content)"></div>
          <div v-if="memoryDetailPreview.memory.source?.summary" class="knowledge-source" data-no-i18n>{{ memoryDetailPreview.memory.source.summary }}</div>
          <div v-if="memoryDetailPreview.memory.keywords.length" class="knowledge-keywords">
            <v-chip
              v-for="keyword in memoryDetailPreview.memory.keywords"
              :key="keyword"
              data-no-i18n
              size="small"
              variant="outlined"
            >{{ keyword }}</v-chip>
          </div>
        </div>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="Boolean(planAttachmentPreview)"
      max-width="min(1120px, 94vw)"
      @update:model-value="(open) => { if (!open) closePlanMediaPreview(); }"
    >
      <v-card class="knowledge-plan-media-preview" variant="flat">
        <div class="knowledge-plan-media-preview-head">
          <div>
            <span>{{ t(planAttachmentPreview?.kind === "video" ? "视频预览" : "图片预览") }}</span>
            <b v-if="planAttachmentPreview" data-no-i18n>{{ planAttachmentPreview.name }}</b>
          </div>
          <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭预览')" @click="closePlanMediaPreview" />
        </div>
        <div class="knowledge-plan-media-preview-stage">
          <video
            v-if="planAttachmentPreview?.kind === 'video'"
            :src="planAttachmentPreview.url"
            :aria-label="planAttachmentPreview.name"
            controls
            playsinline
            preload="metadata"
            data-no-i18n
          ></video>
          <img
            v-else-if="planAttachmentPreview"
            :src="planAttachmentPreview.url"
            :alt="planAttachmentPreview.name"
            data-no-i18n
          >
        </div>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="Boolean(planMarkdownPreview)"
      max-width="min(1040px, 94vw)"
      @update:model-value="(open) => { if (!open) closePlanMarkdownPreview(); }"
    >
      <v-card class="knowledge-plan-media-preview knowledge-plan-markdown-preview" variant="flat">
        <div class="knowledge-plan-media-preview-head">
          <div>
            <span>{{ t("Markdown 预览") }}</span>
            <b v-if="planMarkdownPreview" data-no-i18n>{{ planMarkdownPreview.name }}</b>
          </div>
          <div class="knowledge-plan-preview-actions">
            <v-btn
              v-if="planMarkdownPreview"
              :href="planMarkdownPreview.url"
              :download="planMarkdownPreview.name"
              target="_blank"
              rel="noopener noreferrer"
              prepend-icon="mdi-download-outline"
              variant="text"
              size="small"
            >{{ t("下载原文件") }}</v-btn>
            <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭预览')" @click="closePlanMarkdownPreview" />
          </div>
        </div>
        <div class="knowledge-plan-markdown-preview-stage">
          <div v-if="planMarkdownPreview?.loading" class="knowledge-plan-markdown-loading">
            <v-progress-circular indeterminate color="primary" size="26" width="3" />
            <span>{{ t("正在加载 Markdown…") }}</span>
          </div>
          <v-alert
            v-else-if="planMarkdownPreview?.error"
            type="warning"
            variant="tonal"
            class="knowledge-plan-markdown-error"
            data-no-i18n
          >{{ planMarkdownPreview.error }}</v-alert>
          <article
            v-else-if="planMarkdownPreview"
            class="knowledge-plan-markdown-document"
            data-no-i18n
            v-html="planMarkdownPreview.html"
          ></article>
        </div>
      </v-card>
    </v-dialog>
  </div>
</template>


<style scoped>
.knowledge-page { container: knowledge-page / inline-size; }
.knowledge-page-toolbar {
  position: sticky;
  top: var(--v-layout-top, 64px);
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  background: rgb(var(--v-theme-background));
}

.knowledge-tabs {
  flex: 1 1 360px;
  border-bottom:1px solid var(--rr-border);
  min-width: 0;
}

.knowledge-page-actions {
  display: flex;
  flex: 1 1 410px;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  max-width: min(100%, 720px);
}

.knowledge-page-search {
  flex: 1 1 180px;
  min-width: min(180px, 100%);
}

.knowledge-quick-filters,
.knowledge-status-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.knowledge-quick-filters {
  flex: 1 0 100%;
  border-top: 1px solid var(--rr-border);
  padding-block: 8px;
}

.knowledge-status-options {
  flex: 1 1 360px;
}

.knowledge-status-options button {
  min-height: 38px;
  padding: 5px 10px;
  border-radius: var(--rr-radius-m);
  color: var(--rr-muted);
  font-size: var(--rr-text-sm);
  font-weight: var(--rr-weight-medium);
  transition: background-color var(--rr-duration-fast) var(--rr-ease-out);
}

.knowledge-status-options button span {
  font-size: var(--rr-text-xs);
  font-variant-numeric: tabular-nums;
}

.knowledge-status-options button:hover {
  background: var(--rr-subtle);
  color: var(--rr-text);
}

.knowledge-status-options button[aria-pressed="true"] {
  color: var(--rr-accent-text);
  background: var(--rr-accent-surface);
  font-weight: var(--rr-weight-strong);
}

.knowledge-status-options button:focus-visible {
  outline: 2px solid var(--rr-accent-text);
  outline-offset: -2px;
}

.knowledge-quick-sort {
  margin-inline-start: auto;
}

.knowledge-tabs :deep(.v-tab) { font-size:14px; letter-spacing:normal; }
.knowledge-tabs :deep(.v-tab--selected) { color:var(--rr-accent-text); font-weight:600; }
.knowledge-plan-directory-link.active { background:var(--rr-accent-surface); box-shadow:inset 3px 0 var(--rr-accent-strong); }
.knowledge-plan-directory-title { font-size:14px; line-height:1.5; }
.knowledge-plan-cards, .knowledge-memory-grid { gap:16px; }
.knowledge-plan-card {
  grid-template-columns:3px minmax(0,1fr);
  background:var(--rr-surface); border-color:var(--rr-border); border-radius:var(--rr-radius-m); box-shadow:none;
}
.knowledge-plan-card.expanded {
  border-color:color-mix(in srgb, var(--plan-tone) 45%, var(--rr-border));
  box-shadow:none;
}
.knowledge-plan-head { background:var(--rr-surface); }
.knowledge-plan-head h2, .knowledge-memory-head h2 { font-size:17px; line-height:1.45; }
.knowledge-plan-head-actions { flex-wrap:wrap; max-width:100%; }
.knowledge-plan-summary { border-radius:var(--rr-radius-m); }
.knowledge-memory-card { border-color:var(--rr-border); border-radius:var(--rr-radius-m); }
.knowledge-memory-icon { color:var(--rr-accent-text); background:var(--rr-accent-surface); }
.knowledge-memory-body { line-height:1.7; overflow-wrap:anywhere; }
@container knowledge-page (max-width: 620px) {
  .knowledge-status-options { gap:4px; }
  .knowledge-status-options button { padding-inline:7px; }
  .knowledge-plan-head-actions { justify-content:flex-start; }
  .knowledge-memory-card { padding:12px; gap:8px; }
}

.knowledge-plan-directory-progress {
  display: block;
  margin-top: 4px;
  color: var(--rr-muted);
  font-size: var(--rr-text-xs);
  font-variant-numeric: tabular-nums;
}

.knowledge-plan-card,
.knowledge-memory-card {
  border-radius: var(--rr-radius-l);
  box-shadow: none;
  background: var(--rr-surface);
}

@media (min-width: 961px) {
  .knowledge-browser-layout.has-plan-directory {
    grid-template-columns: minmax(0, 1fr) 1px var(--plan-directory-width, 360px);
  }

  .knowledge-browser-layout.has-plan-directory > .knowledge-browser {
    grid-column: 1;
    grid-row: 1;
    border-radius: var(--rr-radius-l) 0 0 var(--rr-radius-l);
  }

  .knowledge-browser-layout.has-plan-directory > .knowledge-plan-directory {
    grid-column: 3;
    border-radius: 0 var(--rr-radius-l) var(--rr-radius-l) 0;
    box-shadow: none;
  }

  .knowledge-plan-directory {
    top: max(80px, calc(var(--v-layout-top, 64px) + var(--knowledge-toolbar-height, 0px) + 8px));
    max-height: calc(100dvh - max(104px, var(--v-layout-top, 64px) + var(--knowledge-toolbar-height, 0px) + 24px));
  }

  .knowledge-plan-card {
    scroll-margin-top: max(152px, calc(var(--v-layout-top, 64px) + var(--knowledge-toolbar-height, 0px) + 12px));
  }
}

@media (max-width: 960px) {
  .knowledge-page-toolbar {
    position: static;
  }
}
</style>
