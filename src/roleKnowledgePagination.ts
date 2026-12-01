import { planWorkspaceIdentity, type PlanBindingScope } from "./planWorkspaceQuery.js";
import { planBindingTargetKey } from "./shared/planBindingOwner.js";
import type { AgentInstanceBinding } from "./shared/agentInstance.js";

export type RolePlanPageCounts = {
  total: number;
  current: number;
  plans: number;
  archived: number;
  blocked: number;
  qa: number;
  active: number;
  stages: {
    byStatus: Record<string, number>;
    archived: number;
  };
};

export type RolePlanPage<T> = {
  items: T[];
  partial?: true;
  diagnostics?: import("./roleKnowledge.js").PlanCatalogDiagnostic[];
  total: number;
  nextCursor: string;
  counts: RolePlanPageCounts;
  facets: {
    statuses: Array<{
      status: string;
      label: string;
      labelEn: string;
      description: string;
      descriptionEn: string;
      tone: string;
      statusLevel: number;
      count: number;
      palette: {
        accent: string;
        background: string;
        foreground: string;
      };
    }>;
    tags: Array<{
      tag: string;
      count: number;
    }>;
  };
};

export type RoleMemoryPageCounts = {
  recent: number;
  consolidated: number;
  archived: number;
  consolidationRuns: number;
};

export type RoleMemoryPage<T> = {
  items: T[];
  total: number;
  nextCursor: string;
  counts: RoleMemoryPageCounts;
};

type RolePlanSummarySource = PresentedPlanItem;

export type RolePlanSummary = ReturnType<typeof summarizeRolePlan>;
export type RolePlanPreview = ReturnType<typeof previewRolePlan>;

type PresentedPlanLike = {
  taskBinding?: { agentType?: string; sessionId?: string; workspace?: string; instanceBinding?: AgentInstanceBinding };
  secretaryBinding?: { agentType?: string; sessionId?: string; workspace?: string; instanceBinding?: AgentInstanceBinding };
  status: string;
  updatedAt: string;
  dueAt?: string;
  importance?: number;
  urgency?: number;
  priority?: string;
  keywords: string[];
  presentation: {
    status: string;
    label: string;
    labelEn: string;
    description: string;
    descriptionEn: string;
    tone: string;
    statusLevel: number;
    views: string[];
    roles: string[];
    palette: {
      accent: string;
      background: string;
      foreground: string;
    };
    importance: {
      level: number;
    };
    urgency: {
      level: number;
    };
    approval: {
      state: "none" | "incomplete" | "ready" | "approved";
    };
  };
};

export type RolePlanPageFilter = {
  bindingScope?: PlanBindingScope;
  view?: string;
  query?: string;
  sort?: "status" | "updated" | "importance" | "urgency";
  statuses?: string[];
  tags?: string[];
  includeFacets?: boolean;
};

export const DEFAULT_ROLE_PLAN_PAGE_SIZE = 12;
export const MAX_ROLE_PLAN_PAGE_SIZE = 250;
export const DEFAULT_ROLE_MEMORY_PAGE_SIZE = 24;
export const MAX_ROLE_MEMORY_PAGE_SIZE = 100;

function cursorOffset(cursor: string): number {
  if (!cursor) return 0;
  if (!/^\d+$/.test(cursor)) throw new Error("Invalid plan page cursor.");
  return Number(cursor);
}

export function normalizeRolePlanPageLimit(value: string | null): number {
  if (!value) return DEFAULT_ROLE_PLAN_PAGE_SIZE;
  if (!/^\d+$/.test(value)) throw new Error("Invalid plan page limit.");
  return Math.min(MAX_ROLE_PLAN_PAGE_SIZE, Math.max(1, Number(value)));
}

export function normalizeRoleMemoryPageLimit(value: string | null): number {
  if (!value) return DEFAULT_ROLE_MEMORY_PAGE_SIZE;
  if (!/^\d+$/.test(value)) throw new Error("Invalid memory page limit.");
  return Math.min(MAX_ROLE_MEMORY_PAGE_SIZE, Math.max(1, Number(value)));
}

function sortPlans<T extends PresentedPlanLike>(plans: T[], sort: RolePlanPageFilter["sort"]): T[] {
  if (sort === "updated") {
    return plans
      .map((plan, index) => ({ plan, index, value: new Date(plan.updatedAt).getTime() }))
      .sort((left, right) => {
        const leftTime = Number.isFinite(left.value) ? left.value : 0;
        const rightTime = Number.isFinite(right.value) ? right.value : 0;
        return rightTime - leftTime || left.index - right.index;
      })
      .map((item) => item.plan);
  }
  if (sort === "importance") {
    return plans
      .map((plan, index) => ({ plan, index, rank: plan.presentation.importance.level }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map((item) => item.plan);
  }
  if (sort === "urgency") {
    return plans
      .map((plan, index) => ({ plan, index, rank: plan.presentation.urgency.level }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map((item) => item.plan);
  }
  return plans;
}

export function paginateRolePlans<T extends PresentedPlanLike>(
  plans: T[],
  cursor: string,
  limit: number,
  filter: RolePlanPageFilter = {}
): RolePlanPage<T> {
  if (filter.bindingScope) {
    const scope = filter.bindingScope;
    const ids = new Set(scope.sessionIds);
    const workspace = planWorkspaceIdentity(scope.workspace);
    plans = plans.filter(plan => [plan.taskBinding, plan.secretaryBinding].some(binding =>
      binding?.agentType === scope.agentType && !!binding.sessionId && ids.has(binding.sessionId)
      && planBindingTargetKey({ instanceBinding: binding.instanceBinding }) === planBindingTargetKey({ instanceBinding: scope.instanceBinding })
      && !!binding.workspace && !!workspace && planWorkspaceIdentity(binding.workspace) === workspace));
  }
  const offset = cursorOffset(cursor);
  const normalizedQuery = String(filter.query || "").trim().toLowerCase();
  const viewAndQueryPlans = plans.filter((plan) => {
    if (filter.view && !plan.presentation.views.includes(filter.view)) return false;
    if (normalizedQuery && filter.view !== "archived" && plan.presentation.views.includes("archived")) return false;
    return !normalizedQuery || knowledgeMatchesQuery(plan, normalizedQuery);
  });
  const includeFacets = filter.includeFacets !== false;
  const statusFacets = new Map<string, RolePlanPage<T>["facets"]["statuses"][number]>();
  const tagFacets = new Map<string, RolePlanPage<T>["facets"]["tags"][number]>();
  if (includeFacets) {
    for (const plan of viewAndQueryPlans) {
      const status = plan.status;
      const current = statusFacets.get(status);
      if (current) current.count += 1;
      else statusFacets.set(status, {
        status,
        count: 1,
        label: plan.presentation.label,
        labelEn: plan.presentation.labelEn,
        description: plan.presentation.description,
        descriptionEn: plan.presentation.descriptionEn,
        tone: plan.presentation.tone,
        statusLevel: plan.presentation.statusLevel,
        palette: plan.presentation.palette
      });
    }
    for (const plan of viewAndQueryPlans) {
      const planTags = new Set<string>();
      for (const rawTag of plan.keywords || []) {
        const tag = String(rawTag || "").trim();
        const normalizedTag = tag.toLocaleLowerCase();
        if (!tag || planTags.has(normalizedTag)) continue;
        planTags.add(normalizedTag);
        const current = tagFacets.get(normalizedTag);
        if (current) current.count += 1;
        else tagFacets.set(normalizedTag, { tag, count: 1 });
      }
    }
  }
  const selectedStatuses = filter.statuses?.length ? new Set(filter.statuses) : undefined;
  const statusFilteredPlans = selectedStatuses
    ? viewAndQueryPlans.filter((plan) => selectedStatuses.has(plan.status))
    : viewAndQueryPlans;
  const selectedTags = filter.tags?.length
    ? new Set(filter.tags.map((tag) => tag.trim().toLocaleLowerCase()).filter(Boolean))
    : undefined;
  const filteredPlans = selectedTags
    ? statusFilteredPlans.filter((plan) => plan.keywords.some((tag) => selectedTags.has(tag.trim().toLocaleLowerCase())))
    : statusFilteredPlans;
  const orderedPlans = sortPlans(filteredPlans, filter.sort);
  const items = orderedPlans.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  // Counts cover the binding scope, not the selected view/query. Aggregate once
  // rather than rescanning the catalog for each configurable status and counter.
  const statusCounts = new Map<string, number>();
  const counts: RolePlanPageCounts = {
    total: plans.length, current: 0, plans: 0, archived: 0,
    blocked: 0, qa: 0, active: 0,
    stages: { byStatus: {}, archived: 0 }
  };
  for (const plan of plans) {
    statusCounts.set(plan.status, (statusCounts.get(plan.status) ?? 0) + 1);
    const { views, roles } = plan.presentation;
    if (views.includes("current")) counts.current++;
    if (views.includes("plans")) counts.plans++;
    if (views.includes("archived")) counts.archived++;
    if (roles.includes("approval")) counts.blocked++;
    if (roles.includes("waitingQa")) counts.qa++;
  }
  counts.active = counts.current;
  counts.stages.archived = counts.archived;
  counts.stages.byStatus = Object.fromEntries(statusCounts);
  return {
    items,
    total: orderedPlans.length,
    nextCursor: nextOffset < orderedPlans.length ? String(nextOffset) : "",
    counts,
    facets: {
      statuses: [...statusFacets.values()],
      tags: [...tagFacets.values()].sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag, "zh-CN"))
    }
  };
}

export function paginateRoleMemory<T>(
  items: T[],
  cursor: string,
  limit: number,
  query: string,
  counts: RoleMemoryPageCounts
): RoleMemoryPage<T> {
  const offset = cursorOffset(cursor);
  const normalizedQuery = String(query || "").trim().toLowerCase();
  const filteredItems = normalizedQuery
    ? items.filter((item) => knowledgeMatchesQuery(item, normalizedQuery))
    : items;
  const pageItems = filteredItems.slice(offset, offset + limit);
  const nextOffset = offset + pageItems.length;
  return {
    items: pageItems,
    total: filteredItems.length,
    nextCursor: nextOffset < filteredItems.length ? String(nextOffset) : "",
    counts
  };
}

function knowledgeMatchesQuery(value: unknown, query: string): boolean {
  // Match each string independently: concatenation would introduce false matches
  // across fields. Stop on the first hit without retaining every lowercase value.
  const seen = new WeakSet<object>();
  const pending: Iterator<unknown>[] = [[value][Symbol.iterator]()];
  while (pending.length) {
    const next = pending[pending.length - 1]!.next();
    if (next.done) {
      pending.pop();
      continue;
    }
    const current = next.value;
    if (typeof current === "string") {
      if (current.toLowerCase().includes(query)) return true;
      continue;
    }
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const children = Array.isArray(current) ? current : Object.values(current as Record<string, unknown>);
    pending.push(children[Symbol.iterator]());
  }
  return false;
}

function currentPlanStep(plan: RolePlanSummarySource) {
  return plan.steps.find((step) => step.id === plan.currentStepId);
}

function planStepSummary(plan: RolePlanSummarySource) {
  const step = currentPlanStep(plan);
  if (!step) return undefined;
  return {
    id: step.id,
    title: step.title
  };
}

function planStepPreview(plan: RolePlanSummarySource) {
  const step = currentPlanStep(plan);
  if (!step) return undefined;
  const { approvalRequest: _approvalRequest, ...preview } = step;
  return preview;
}

function planProgressSummary(plan: RolePlanSummarySource) {
  const currentStepId = currentPlanStep(plan)?.id;
  const currentIndex = plan.steps.findIndex((step) => step.id === currentStepId);
  return {
    attachmentCount: plan.attachments.length,
    stepCount: plan.steps.length,
    completedStepCount: plan.steps.filter((step) => Boolean(step.completedAt)).length,
    currentStepPosition: currentIndex >= 0 ? currentIndex + 1 : 0
  };
}

function planPresentationWithoutContract(plan: RolePlanSummarySource) {
  const { contract: _contract, ...approval } = plan.presentation.approval as RolePlanSummarySource["presentation"]["approval"] & { contract?: unknown };
  return {
    ...plan.presentation,
    approval
  };
}

export function summarizeRolePlan(plan: RolePlanSummarySource) {
  return {
    id: plan.id,
    title: plan.title,
    status: plan.status,
    markerStatus: plan.markerStatus,
    activationStatus: plan.activationStatus,
    archiveStatus: plan.archiveStatus,
    importance: plan.importance,
    urgency: plan.urgency,
    priority: plan.priority,
    kind: plan.kind,
    currentStep: plan.currentStep,
    currentStepId: plan.currentStepId,
    currentStepPreview: planStepSummary(plan),
    dueAt: plan.dueAt,
    project: plan.project ? { name: plan.project.name } : undefined,
    secretaryBinding: plan.secretaryBinding,
    taskBinding: plan.taskBinding,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    keywords: plan.keywords,
    ...(plan.relatedItems?.length ? { relatedItems: plan.relatedItems } : {}),
    ...planProgressSummary(plan),
    detailLevel: "summary" as const,
    presentation: planPresentationWithoutContract(plan)
  };
}

export function previewRolePlan(plan: RolePlanSummarySource) {
  return {
    ...plan,
    steps: [],
    currentStepPreview: planStepPreview(plan),
    ...planProgressSummary(plan),
    detailLevel: "preview" as const,
    presentation: planPresentationWithoutContract(plan)
  };
}
import type { PresentedPlanItem } from "./roleKnowledgePresentation.js";
