import { readRelatedItems, type RelatedItem } from "./shared/knowledgeRelations.js";
import { normalizeSearchEvidence } from './shared/searchEvidence.js';
import { createPlanUpdatePreparation } from "./plugins/io.rabiroute.manager.persona/worker/plan-update.mjs";
import type { PlanUpdatePreparation } from "./manager/planUpdateExecutor.js";
import { normalizePlanHistoryActor, type PlanHistoryActor } from "./shared/planHistoryActor.js";
import { normalizeAgentInstanceBinding, type AgentInstanceBinding } from "./shared/agentInstance.js";
import { RoleStorageValidationError } from "./shared/roleStorageValidationError.js";
import { normalizePlanStepResources } from "./shared/planStepResources.js";
import { planActivationStatus, planState, planStateForWrite, planCanAutoAdvance } from "./planState.js";
import { publishKnowledgeChange, type KnowledgeChange, type KnowledgeKind } from "./roleKnowledgeSearch.js";
import { readPlanIdentityAsync } from "./planIdentityReadCache.js";
import { loadPlanPageCheckpoint, savePlanPageCheckpoint } from "./planPageCatalogCheckpoint.js";
import { invalidatePlanReads, type PlanReadFence } from "./planReadInvalidation.js";
import { normalizePlanQuestions, type PlanQuestion } from "./shared/planQuestions.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { normalizePlanMessageChannels, validatePlanMessageChannels, type AgentHookDestination } from "./shared/agentHookAutomation.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  measurePerformanceOperation,
  recordPerformanceOperation
} from "./performance/performanceInstrumentation.js";
import { PERFORMANCE_OPERATIONS } from "./shared/performanceOperations.js";
import {
  normalizeStoredPlanAttachments,
  preparePlanAttachments,
  type PreparedPlanAttachment
} from "./planAttachments.js";
import {
  isPlanAssistantAgentType,
  normalizePlanBindingAgentType,
  type PlanAssistantAgentType
} from "./shared/agentAdapterCapabilities.js";
import type { PlanAttachment } from "./shared/planAttachmentContract.js";
import type { PlanImportanceLevel, PlanUrgencyLevel } from "./shared/planSortContract.js";
import { resolveRuntimeLayout } from "./shared/runtimeLayout.js";
import { atomicWriteFileSync } from "./shared/filePersistence.js";
import {
  createStorageRevision,
  storageInventoryRevisionToken,
  storageRevisionToken,
  type StorageMutationStamp
} from "./shared/storageRevision.js";
import { requiresWorkerFilesystemAccess } from "./shared/pathPolicy.js";
import { canonicalLogicalPlanId } from "./planStorageIdentity.js";
import {
  capturePlanStoragePackageRecoveryConflicts, capturePlanStoragePackageRecoveryConflictsAsync,
  assertPlanStoragePackageRecoveryReady, assertPlanStoragePackageRecoveryReadyAsync,
  assertPlanStoragePackageRecoverySnapshot, PlanStoragePackageRecoveryPendingError, type PlanPackageRecoverySnapshot
} from "./planStoragePackageFence.js";
import { appendPlanHistoryRecord, isPlanHistoryPath, orderedPlanHistoryPaths, preparePlanHistoryAppend, readPlanHistoryDigestsAsync, setPlanHistoryCommitment, setPlanHistoryCommitmentFromDigests, validatePlanHistoryCommitmentDigests, visitPlanHistoryDirectory, planHistoryTransactionFence, planHistoryTransactionFenceAsync, PLAN_HISTORY_FILE_LIMIT, PlanStorageCapacityError } from "./planHistoryShards.js";
import {
  memoryStorageCaseFold,
  memoryStorageCollisionKey,
  safeMemoryStorageSegment
} from "./memoryStorageIdentity.js";
import {
  assertPlanStorageIdentityAvailable,
  commitPlanLifecycleTransitionUnderLease,
  readCanonicalPlanStoragePackageUnderLease,
  resolveCanonicalPlanStorageLocation,
  subscribePlanStorageBeforeMutation,
  withPlanStorageLease as withPlanStorageLock,
  type PlanStorageLease,
  type PlanStoragePackageFile
} from "./planStorageRepository.js";
import {
  planAttachmentDirectory,
  planBucketForArchiveStatus,
  planDirectory,
  planFeedbackAttachmentDirectory,
  planFeedbackFile as planStorageFeedbackFile,
  planHistoryFile as planStorageHistoryFile,
  planJsonFile,
  type PlanStorageBucket
} from "./planStorageLayout.js";
import {
  assertWritablePlanStatus,
  ensurePersonaPlanWorkflow,
  loadDefaultPersonaPlanWorkflow,
  planStatusDefinition,
  planStatusKeyForRole,
  readPersonaPlanWorkflow,
  resolvePersonaPlanStatus,
  validatePersonaPlanWorkflow,
  type PersonaPlanWorkflow,
  type PersonaPlanWorkflowRole
} from "./personaPlanWorkflow.js";

const packageRoot = resolveRuntimeLayout(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
).packageRoot;

/** Stable key from the owning persona's personaConfig.planWorkflow.statuses. */
export type PlanStatus = string;
export type PlanArchiveStatus = "未归档" | "已归档";

export type PlanApprovalFileAction = "create" | "modify" | "delete" | "move";

export type PlanApprovalFileChange = {
  path: string;
  action: PlanApprovalFileAction;
  change: string;
  destination?: string;
};

export type PlanApprovalCommand = {
  command: string;
  purpose: string;
  expectedEffect?: string;
};

export type PlanApprovalExternalChange = {
  target: string;
  change: string;
  impact?: string;
};

export type PlanApprovalRequest = {
  approver?: string;
  request: string;
  recommendation?: string;
  alternatives?: string[];
  reason: string;
  files: PlanApprovalFileChange[];
  commands: PlanApprovalCommand[];
  changes: PlanApprovalExternalChange[];
  validation: string[];
  rollback: string[];
  outOfScope: string[];
  requestedAt?: string;
  sourceMessageId?: string;
  feedbackId?: string;
  responseStatus?: "pending" | "approved" | "rejected" | "changes_requested" | "cancelled";
};

export type PlanApprovalGateState = "none" | "preparing" | "pending";

export type PlanApprovalGate = {
  state: PlanApprovalGateState;
  stepId?: string;
  missing: string[];
  contract?: PlanApprovalRequest;
};

export type PlanStep = {
  resourceRecords?: import('./shared/planStepResources.js').PlanStepResourceRecord[];
  id: string;
  title: string;
  detail?: string;
  waitingFor?: string;
  /** Compatibility projection. Manager derives this from a complete pending approvalRequest. */
  isBlocked?: boolean;
  /** Human-readable explanation only; it does not decide blocked state. */
  blockedBy?: string;
  startedAt?: string;
  completedAt?: string;
  approvalRequest?: PlanApprovalRequest;
  questions?: PlanQuestion[];
};

export type KnowledgeSource = {
  kind?: string;
  summary?: string;
};

export type PlanTaskCompletionHook = {
  enabled: boolean;
  gatewayId?: string;
};

export type PlanTaskBinding = {
  agentType: PlanAssistantAgentType;
  sessionId: string;
  /** Exact computer/Agent owner; omitted for an existing local task. */
  instanceBinding?: AgentInstanceBinding;
  sessionTitle?: string;
  /** Last model confirmed for this business task; not a permanent owner setting. */
  modelSnapshot?: string;
  workspace?: string;
  /** DSH apiproxy origin used to read and open this DSH session. */
  baseUrl?: string;
  completionHook?: PlanTaskCompletionHook;
};

export type PlanSecretaryBinding = {
  agentTargetId?: string;
  agentType: PlanAssistantAgentType;
  sessionId: string;
  sessionTitle?: string;
  workspace: string;
  /** DSH apiproxy origin used to read and open this DSH session. */
  baseUrl?: string;
  assignedAt?: string;
};

export type PlanItem = {
  relatedItems?: RelatedItem[];
  searchEvidence?: import('./shared/searchEvidence.js').SearchEvidence;
  activationStatus?: import("./planState.js").PlanActivationStatus;
  markerStatus?: string;
  /** Optional final-result destinations. Persona event rules still apply when omitted. */
  messageChannels?: AgentHookDestination[];
  id: string;
  title: string;
  focus: string;
  status: PlanStatus;
  archiveStatus: PlanArchiveStatus;
  /** Integer sort value. 0 is highest; 4 means unset. */
  importance?: PlanImportanceLevel;
  /** Integer sort value. 0 is most urgent; 4 means unset. */
  urgency?: PlanUrgencyLevel;
  /** Legacy compatibility input. New writers should use importance. */
  priority?: string;
  kind?: string;
  currentStep?: string;
  currentStepId?: string;
  nextAction?: string;
  waitingFor?: string;
  /** Compatibility projection. Manager derives this from the current approval gate. */
  isBlocked?: boolean;
  /** Human-readable explanation only; it does not decide blocked state. */
  blockedBy?: string;
  attachments: PlanAttachment[];
  steps: PlanStep[];
  project?: {
    name?: string;
    path?: string;
  };
  source?: KnowledgeSource;
  /** Control-plane owner. This is separate from the business taskBinding. */
  secretaryBinding?: PlanSecretaryBinding;
  taskBinding?: PlanTaskBinding;
  dueAt?: string;
  completedAt?: string;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
  storageRevision?: string;
  storageMutationRequestId?: string;
  keywords: string[];
};

export type PlanHistoryRecord = {
  actor?: import("./shared/planHistoryActor.js").PlanHistoryActor;
  id: string;
  planId: string;
  kind: "created" | "updated" | "archived";
  recordedAt: string;
  before?: PlanItem;
  after: PlanItem;
};

export type PlanUpdatedEvent = {
  roleDir: string;
  before: PlanItem;
  after: PlanItem;
};

const planUpdatedListeners = new Set<(event: PlanUpdatedEvent) => void>();

export function subscribePlanUpdates(listener: (event: PlanUpdatedEvent) => void): () => void {
  planUpdatedListeners.add(listener);
  return () => planUpdatedListeners.delete(listener);
}

function notifyPlanUpdated(event: PlanUpdatedEvent): void {
  for (const listener of planUpdatedListeners) {
    try {
      listener(event);
    } catch {
      // Plan persistence already succeeded. Observers report their own delivery failures.
    }
  }
}

export type RecentMemoryItem = {
  relatedItems?: RelatedItem[];
  searchEvidence?: import('./shared/searchEvidence.js').SearchEvidence;
  id: string;
  title: string;
  focus: string;
  content: string;
  source?: KnowledgeSource;
  createdAt: string;
  updatedAt: string;
  storageRevision?: string;
  storageMutationRequestId?: string;
  viewedAt?: string;
  recalledAt?: string;
  consolidatedAt?: string;
  consolidationRunId?: string;
  keywords: string[];
};

export type ConsolidatedMemoryItem = {
  relatedItems?: RelatedItem[];
  searchEvidence?: import('./shared/searchEvidence.js').SearchEvidence;
  id: string;
  title: string;
  focus: string;
  content: string;
  source?: KnowledgeSource;
  createdAt: string;
  updatedAt: string;
  storageRevision?: string;
  storageMutationRequestId?: string;
  viewedAt?: string;
  recalledAt?: string;
  inputMemoryIds?: string[];
  consolidationRunId?: string;
  keywords: string[];
};

export type RoleSkillStatus = "active" | "draft" | "archived";

export type RoleSkillItem = {
  id: string;
  title: string;
  summary: string;
  source?: KnowledgeSource;
  updatedAt: string;
  status: RoleSkillStatus;
  keywords: string[];
  path: string;
};

export type RoleSkillDetail = RoleSkillItem & {
  content: string;
};

export type MemoryConsolidationRun = {
  id: string;
  roleDir: string;
  requestedAt: string;
  storageRevision?: string;
  storageMutationRequestId?: string;
  deliveredAt?: string;
  completedAt?: string;
  trigger: "auto" | "manual" | "api";
  recentEditableHours: number;
  recentConsolidationHours: number;
  triggerMemoryId?: string;
  triggerAt?: string;
  candidateCutoffAt?: string;
  inputMemoryIds: string[];
  outputMemoryIds?: string[];
  status: "requested" | "completed";
  instruction: string;
};

export type MemoryConsolidationRequest = {
  run: MemoryConsolidationRun;
  memories: RecentMemoryItem[];
};

export type RoleKnowledgeItemType = "plan" | "recent_memory" | "consolidated_memory" | "role_skill";

export type RoleKnowledgeIndexItem = {
  id: string;
  title: string;
  type: RoleKnowledgeItemType;
  summary?: string;
};

export type RequiredReadItem = RoleKnowledgeIndexItem & {
  endpoint: string;
  score: number;
  revisionAt: string;
};

export type CreateMemoryConsolidationRequestOptions = {
  roleId?: string;
  triggerSource?: "auto" | "manual" | "api";
  triggerOlderThanHours?: number;
  includeOlderThanHours?: number;
  force?: boolean;
};

export type RoleKnowledgeSnapshot = {
  roleDir: string;
  plansDir: string;
  memoryDir: string;
  agentInterfaceDocPath: string;
  activePlans: PlanItem[];
  activeSkills: RoleSkillItem[];
  recentMemories: RecentMemoryItem[];
  matchedItems: RoleKnowledgeIndexItem[];
  matchedSkills: RoleSkillItem[];
  requiredReadItems: RequiredReadItem[];
  contextInjection: RoleContextInjectionPolicy;
  pendingConsolidation?: MemoryConsolidationRequest;
};

export type RoleContextInjectionMode = "focused" | "legacy";

export type RoleContextInjectionPolicy = {
  mode: RoleContextInjectionMode;
  requiredReadLimit: number;
  matchedItemLimit: number;
  personaMaxChars: number;
};

export const DEFAULT_FOCUSED_CONTEXT_INJECTION: RoleContextInjectionPolicy = {
  mode: "focused",
  requiredReadLimit: 3,
  matchedItemLimit: 3,
  personaMaxChars: 1600
};

export const DEFAULT_LEGACY_CONTEXT_INJECTION: RoleContextInjectionPolicy = {
  mode: "legacy",
  requiredReadLimit: 5,
  matchedItemLimit: 12,
  personaMaxChars: 3200
};

export type RoleKnowledgeSnapshotOptions = {
  roleId?: string;
  includePendingConsolidation?: boolean;
  consolidationTrigger?: "auto" | "manual" | "api";
  forceConsolidation?: boolean;
  requiredReadLimit?: number;
  archiveCompletedPlans?: boolean;
  touchViewedAt?: boolean;
  touchRequiredRead?: (item: RequiredReadItem) => boolean;
  /** When set, recall only these recent-memory inputs for one verified consolidation run. */
  consolidationInputMemoryIds?: readonly string[];
};

export const DEFAULT_PLAN_ARCHIVE_AFTER_HOURS = 72;
export const DEFAULT_RECENT_EDITABLE_HOURS = 24;
export const DEFAULT_RECENT_CONSOLIDATION_HOURS = 72;

export type PlanWriteLimits = {
  titleChars: number;
  focusChars: number;
  currentStepChars: number;
  stepTitleChars: number;
  stepDetailChars: number;
  stepWaitingForChars: number;
  stepBlockedByChars: number;
  approvalRequestChars: number;
  approvalReasonChars: number;
  approvalPathChars: number;
  approvalDetailChars: number;
  approvalCommandChars: number;
  approvalListItemChars: number;
  maxSteps: number;
  nextActionChars: number;
  waitingForChars: number;
  blockedByChars: number;
  sourceSummaryChars: number;
  keywordChars: number;
  maxKeywords: number;
  totalChars: number;
};

export type MemoryWriteLimits = {
  titleChars: number;
  focusChars: number;
  contentChars: number;
  sourceSummaryChars: number;
  keywordChars: number;
  maxKeywords: number;
  totalChars: number;
};

export type RoleKnowledgeWriteLimits = {
  plan: PlanWriteLimits;
  memory: MemoryWriteLimits;
};

export const DEFAULT_ROLE_KNOWLEDGE_WRITE_LIMITS: RoleKnowledgeWriteLimits = {
  plan: {
    titleChars: Number.MAX_SAFE_INTEGER,
    focusChars: Number.MAX_SAFE_INTEGER,
    currentStepChars: Number.MAX_SAFE_INTEGER,
    stepTitleChars: Number.MAX_SAFE_INTEGER,
    stepDetailChars: Number.MAX_SAFE_INTEGER,
    stepWaitingForChars: Number.MAX_SAFE_INTEGER,
    stepBlockedByChars: Number.MAX_SAFE_INTEGER,
    approvalRequestChars: Number.MAX_SAFE_INTEGER,
    approvalReasonChars: Number.MAX_SAFE_INTEGER,
    approvalPathChars: Number.MAX_SAFE_INTEGER,
    approvalDetailChars: Number.MAX_SAFE_INTEGER,
    approvalCommandChars: Number.MAX_SAFE_INTEGER,
    approvalListItemChars: Number.MAX_SAFE_INTEGER,
    maxSteps: Number.MAX_SAFE_INTEGER,
    nextActionChars: Number.MAX_SAFE_INTEGER,
    waitingForChars: Number.MAX_SAFE_INTEGER,
    blockedByChars: Number.MAX_SAFE_INTEGER,
    sourceSummaryChars: Number.MAX_SAFE_INTEGER,
    keywordChars: Number.MAX_SAFE_INTEGER,
    maxKeywords: Number.MAX_SAFE_INTEGER,
    totalChars: Number.MAX_SAFE_INTEGER
  },
  memory: {
    titleChars: Number.MAX_SAFE_INTEGER,
    focusChars: Number.MAX_SAFE_INTEGER,
    contentChars: Number.MAX_SAFE_INTEGER,
    sourceSummaryChars: Number.MAX_SAFE_INTEGER,
    keywordChars: Number.MAX_SAFE_INTEGER,
    maxKeywords: Number.MAX_SAFE_INTEGER,
    totalChars: Number.MAX_SAFE_INTEGER
  }
};

export type RoleKnowledgeValidationIssue = {
  type: "plan" | "plan_storage" | "recent_memory" | "consolidated_memory";
  id: string;
  message: string;
};

export type RoleKnowledgeValidationResult = {
  ok: boolean;
  limits: RoleKnowledgeWriteLimits;
  issues: RoleKnowledgeValidationIssue[];
};

export class RoleKnowledgeCacheUnavailableError extends Error {
  readonly code = "cache_unavailable";

  constructor(readonly roleDir: string) {
    super(`Role knowledge catalog is not published for ${path.resolve(roleDir)}.`);
    this.name = "RoleKnowledgeCacheUnavailableError";
  }
}

/**
 * Rebuildable read projection loaded by a bounded Manager read worker.
 * Physical role storage remains authoritative; the parent process only
 * publishes a normalized clone for request/event hot paths.
 */
export type RoleKnowledgeCatalogSnapshot = {
  plans: PlanItem[];
  planRecovery?: PlanPackageRecoverySnapshot;
  planWorkflow: PersonaPlanWorkflow;
  recentMemories: RecentMemoryItem[];
  consolidatedMemories: ConsolidatedMemoryItem[];
  skills: RoleSkillItem[];
  limits: RoleKnowledgeWriteLimits;
  contextInjection: RoleContextInjectionPolicy;
};

function nowIso(): string {
  return new Date().toISOString();
}

function safeIdPart(value: string): string {
  return safeMemoryStorageSegment(value);
}

function generatedId(prefix: string, title: string): string {
  const suffix = safeIdPart(title) || Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${suffix}`;
}

function readJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(filePath: string, data: unknown): void {
  atomicWriteFileSync(filePath, JSON.stringify(data, null, 2));
}

function jsonFiles(dir: string): string[] {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function markdownFiles(dir: string): string[] {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * A persona skill is either a flat markdown file or a directory holding `SKILL.md`.
 * The directory form is what lets a skill keep its own `references/`, `scripts/`
 * and `agents/` files next to the entry instead of being flattened into one body.
 * Only the entry file is indexed here; sibling files stay on-demand reads.
 */
function skillEntryFiles(dir: string): string[] {
  try {
    if (!fs.existsSync(dir)) return [];
    const root = fs.realpathSync(dir);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const flat = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => path.join(dir, entry.name));
    const isWithinRoot = (resolved: string): boolean => {
      // path.relative uses the platform's path/case rules and rejects sibling
      // prefixes such as skills-other; string startsWith is not containment.
      const relative = path.relative(root, resolved);
      return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    };
    const nested = entries.filter((entry) => entry.isDirectory()).flatMap((entry) => {
      const directory = path.join(dir, entry.name);
      const filePath = path.join(directory, "SKILL.md");
      try {
        const directoryStat = fs.lstatSync(directory);
        if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) return [];
        if (!isWithinRoot(fs.realpathSync(directory))) return [];
        const fileStat = fs.lstatSync(filePath);
        if (fileStat.isSymbolicLink() || !fileStat.isFile()) return [];
        if (!isWithinRoot(fs.realpathSync(filePath))) return [];
        return [filePath];
      } catch {
        // Missing/unreadable entries remain absent, as with flat Skill reads.
        return [];
      }
    });
    return [...flat, ...nested].sort();
  } catch {
    return [];
  }
}

export type RoleKnowledgeFileCounts = {
  activePlans: number;
  archivedPlans: number;
  recentMemory: number;
  consolidatedMemory: number;
  consolidationRuns: number;
};

/**
 * Counts the files that own the role-knowledge categories without parsing their JSON or Markdown bodies.
 * Listing and filtering content remain separate, on-demand operations.
 */
function planJsonFilesInBucket(roleDir: string, bucket: PlanStorageBucket): string[] {
  const directory = path.join(plansDir(roleDir), bucket);
  try {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(directory, entry.name, "plan.json"))
      .filter((filePath) => fs.existsSync(filePath))
      .sort();
  } catch {
    return [];
  }
}

function roleKnowledgeNonPlanFileCounts(roleDir: string) {
  return {
    recentMemory: markdownFiles(path.join(memoryDir(roleDir), "recent")).length,
    consolidatedMemory: markdownFiles(path.join(memoryDir(roleDir), "consolidated")).length,
    consolidationRuns: jsonFiles(path.join(memoryDir(roleDir), "consolidation-runs")).length
  };
}

export function roleKnowledgeFileCounts(roleDir: string): RoleKnowledgeFileCounts {
  return {
    activePlans: planJsonFilesInBucket(roleDir, "active").length,
    archivedPlans: planJsonFilesInBucket(roleDir, "archive").length,
    ...roleKnowledgeNonPlanFileCounts(roleDir)
  };
}

/** Metadata-only counterpart for interactive counts in an isolated reader. */
export async function roleKnowledgeFileCountsInWorker(roleDir: string): Promise<RoleKnowledgeFileCounts> {
  const files = await allPlanFilesAsync(roleDir);
  const activePrefix = `${path.resolve(plansDir(roleDir),"active")}${path.sep}`;
  let cursor = 0, activePlans = 0, archivedPlans = 0;
  await Promise.all(Array.from({length:Math.min(16,files.length)},async()=>{
    while(cursor < files.length) {
      const file=files[cursor++]!;
      try { await fs.promises.stat(file); }
      catch(error) { if((error as NodeJS.ErrnoException).code==="ENOENT") continue; throw error; }
      if(path.resolve(file).startsWith(activePrefix)) activePlans++; else archivedPlans++;
    }
  }));
  return {
    activePlans, archivedPlans,
    ...roleKnowledgeNonPlanFileCounts(roleDir)
  };
}

function ageHours(updatedAt: string, now = Date.now()): number {
  const parsed = Date.parse(updatedAt);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, (now - parsed) / 3_600_000);
}

function laterIso(left?: string, right?: string): string {
  const leftMs = Date.parse(left || "");
  const rightMs = Date.parse(right || "");
  if (!Number.isFinite(leftMs)) return right || left || nowIso();
  if (!Number.isFinite(rightMs)) return left || right || nowIso();
  return rightMs > leftMs ? right as string : left as string;
}

function memoryActivityAt(memory: { updatedAt: string; viewedAt?: string }): string {
  return laterIso(memory.updatedAt, memory.viewedAt);
}

function parseMemoryMarkdownSource(source: string): Record<string, unknown> | null {
  source = source.replace(/^\uFEFF/, "");
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  const metadata: Record<string, unknown> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!pair) continue;
    const rawValue = pair[2].trim();
    try {
      metadata[pair[1]] = JSON.parse(rawValue);
    } catch {
      metadata[pair[1]] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
  metadata.content = source.slice(match[0].length).trim();
  return metadata;
}

function parseMemoryMarkdown(filePath: string): Record<string, unknown> | null {
  try { return parseMemoryMarkdownSource(fs.readFileSync(filePath, "utf8")); }
  catch (error) { return null; /* Malformed or unreadable catalog entries are excluded. */ }
}

function memoryMarkdown(value: RecentMemoryItem | ConsolidatedMemoryItem): string {
  const { content, ...metadata } = value;
  const frontmatter = Object.entries(metadata)
    .filter(([, field]) => field !== undefined)
    .map(([key, field]) => `${key}: ${JSON.stringify(field)}`)
    .join("\n");
  return `---\n${frontmatter}\n---\n\n${content.trim()}\n`;
}

function writeMemoryMarkdown(filePath: string, value: RecentMemoryItem | ConsolidatedMemoryItem): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFileSync(filePath, memoryMarkdown(value));
}

function memoryConsolidationActivityAt(memory: { updatedAt: string; recalledAt?: string }): string {
  return laterIso(memory.updatedAt, memory.recalledAt);
}

export type MemoryLifecyclePresentation = {
  kind: "recent" | "consolidated";
  state: "active" | "eligible" | "trigger_due" | "consolidated_source" | "consolidated";
  activityAt: string;
  consolidationEligibleAt?: string;
  consolidationTriggerAt?: string;
  triggersNextConsolidation?: boolean;
  willEnterNextConsolidation?: boolean;
};

type RecentMemoryConsolidationProjectionItem = {
  activityAt: string;
  consolidationEligibleAt: string;
  consolidationTriggerAt: string;
  triggersNextConsolidation: boolean;
  willEnterNextConsolidation: boolean;
};

type RecentMemoryConsolidationProjection = Map<string, RecentMemoryConsolidationProjectionItem>;

type RecentMemoryConsolidationScheduleItem = {
  memory: RecentMemoryItem;
  activityAt: string;
  consolidationEligibleAt: string;
  consolidationTriggerAt: string;
};

type RecentMemoryConsolidationCohort = {
  schedule: RecentMemoryConsolidationScheduleItem[];
  trigger?: RecentMemoryConsolidationScheduleItem;
  candidateCutoffAt?: string;
  candidates: RecentMemoryItem[];
};

type RecentMemoryConsolidationProjectionCacheEntry = {
  validUntil: number;
  projection: RecentMemoryConsolidationProjection;
};

const recentMemoryConsolidationProjectionCache = new Map<string, RecentMemoryConsolidationProjectionCacheEntry>();

function isoAfterHours(value: string, hours: number): string {
  const parsed = Date.parse(value);
  return new Date((Number.isFinite(parsed) ? parsed : Date.now()) + hours * 3_600_000).toISOString();
}

function recentMemoryConsolidationCohort(
  memories: RecentMemoryItem[],
  recentEditableHours = DEFAULT_RECENT_EDITABLE_HOURS,
  recentConsolidationHours = DEFAULT_RECENT_CONSOLIDATION_HOURS
): RecentMemoryConsolidationCohort {
  const schedule = memories
    .filter((memory) => !memory.consolidatedAt)
    .map((memory) => {
      const activityAt = memoryConsolidationActivityAt(memory);
      return {
        memory,
        activityAt,
        consolidationEligibleAt: isoAfterHours(activityAt, recentEditableHours),
        consolidationTriggerAt: isoAfterHours(activityAt, recentConsolidationHours)
      };
    })
    .sort((left, right) => {
      const timeDifference = Date.parse(left.consolidationTriggerAt) - Date.parse(right.consolidationTriggerAt);
      return timeDifference || left.memory.id.localeCompare(right.memory.id);
    });
  const trigger = schedule[0];
  const triggerAt = Date.parse(trigger?.consolidationTriggerAt || "");
  if (!Number.isFinite(triggerAt)) return { schedule, trigger, candidates: [] };
  const candidateCutoffAt = new Date(triggerAt - recentEditableHours * 3_600_000).toISOString();
  return {
    schedule,
    trigger,
    candidateCutoffAt,
    candidates: schedule
      .filter((item) => Date.parse(item.activityAt) < Date.parse(candidateCutoffAt))
      .map((item) => item.memory)
  };
}

export function presentRoleMemory<T extends RecentMemoryItem | ConsolidatedMemoryItem>(
  memory: T,
  kind: "recent" | "consolidated",
  now = Date.now(),
  consolidationProjection?: RecentMemoryConsolidationProjection
): T & { lifecycle: MemoryLifecyclePresentation } {
  const activityAt = kind === "recent"
    ? memoryConsolidationActivityAt(memory)
    : memoryActivityAt(memory);
  if (kind === "consolidated") {
    return {
      ...memory,
      lifecycle: { kind, state: "consolidated", activityAt }
    };
  }
  if ("consolidatedAt" in memory && memory.consolidatedAt) {
    return {
      ...memory,
      lifecycle: { kind, state: "consolidated_source", activityAt }
    };
  }
  const projection = consolidationProjection?.get(memory.id);
  const consolidationEligibleAt = projection?.consolidationEligibleAt
    ?? isoAfterHours(activityAt, DEFAULT_RECENT_EDITABLE_HOURS);
  const consolidationTriggerAt = projection?.consolidationTriggerAt
    ?? isoAfterHours(activityAt, DEFAULT_RECENT_CONSOLIDATION_HOURS);
  const state = now >= Date.parse(consolidationTriggerAt)
    ? "trigger_due"
    : now >= Date.parse(consolidationEligibleAt)
      ? "eligible"
      : "active";
  return {
    ...memory,
    lifecycle: {
      kind,
      state,
      activityAt,
      consolidationEligibleAt,
      consolidationTriggerAt,
      triggersNextConsolidation: projection?.triggersNextConsolidation,
      willEnterNextConsolidation: projection?.willEnterNextConsolidation
    }
  };
}

function recentMemoryConsolidationProjection(
  roleDir: string,
  memories: RecentMemoryItem[]
): RecentMemoryConsolidationProjection {
  const cacheKey = memoryCatalogDirectory(roleDir, "recent");
  const cached = recentMemoryConsolidationProjectionCache.get(cacheKey);
  if (cached && cached.validUntil > Date.now()) return cached.projection;

  const cohort = recentMemoryConsolidationCohort(memories);
  const nextTrigger = cohort.trigger;
  const candidateIds = new Set(cohort.candidates.map((memory) => memory.id));
  const projection = new Map<string, RecentMemoryConsolidationProjectionItem>();
  for (const item of cohort.schedule) {
    projection.set(item.memory.id, {
      activityAt: item.activityAt,
      consolidationEligibleAt: item.consolidationEligibleAt,
      consolidationTriggerAt: item.consolidationTriggerAt,
      triggersNextConsolidation: item.memory.id === nextTrigger?.memory.id,
      willEnterNextConsolidation: candidateIds.has(item.memory.id)
    });
  }
  recentMemoryConsolidationProjectionCache.set(cacheKey, {
    validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS,
    projection
  });
  return projection;
}

export function presentRoleMemories<T extends RecentMemoryItem | ConsolidatedMemoryItem>(
  roleDir: string,
  memories: T[],
  kind: "recent" | "consolidated",
  now = Date.now()
): Array<T & { lifecycle: MemoryLifecyclePresentation }> {
  const projection = kind === "recent"
    ? recentMemoryConsolidationProjection(roleDir, memories as RecentMemoryItem[])
    : undefined;
  return memories.map((memory) => presentRoleMemory(memory, kind, now, projection));
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item || "").trim()).filter(Boolean))];
}

function parseKeywordValue(value: unknown): string[] {
  if (Array.isArray(value)) return normalizeKeywords(value);
  const text = String(value || "").trim();
  if (!text) return [];
  const inner = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  return normalizeKeywords(inner.split(",").map((item) => item.trim().replace(/^["']|["']$/g, "")));
}

function requireKeywords(keywords: string[], label: string): void {
  if (keywords.length === 0) {
    throw new RoleStorageValidationError(`${label} keywords are required.`);
  }
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function positiveLimit(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(parsed));
}

function boundedContextLimit(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(parsed)));
}

export function normalizeRoleContextInjection(value: unknown): RoleContextInjectionPolicy {
  const raw = recordValue(value);
  const defaults = raw.mode === "legacy"
    ? DEFAULT_LEGACY_CONTEXT_INJECTION
    : DEFAULT_FOCUSED_CONTEXT_INJECTION;
  const relevantKnowledgeLimit = raw.relevantKnowledgeLimit == null
    ? undefined
    : boundedContextLimit(raw.relevantKnowledgeLimit, defaults.requiredReadLimit, 1, 12);
  return {
    mode: defaults.mode,
    requiredReadLimit: relevantKnowledgeLimit ?? defaults.requiredReadLimit,
    matchedItemLimit: relevantKnowledgeLimit ?? defaults.matchedItemLimit,
    personaMaxChars: boundedContextLimit(raw.personaMaxChars, defaults.personaMaxChars, 800, 6000)
  };
}

export function roleContextInjectionPolicy(roleDir: string): RoleContextInjectionPolicy {
  const config = readJson<Record<string, unknown>>(path.join(roleDir, "personaConfig.json")) ?? {};
  return normalizeRoleContextInjection(config.contextInjection);
}

function mergeLimits<T extends Record<string, number>>(defaults: T, raw: unknown): T {
  const source = recordValue(raw);
  const output = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    output[key] = positiveLimit(source[String(key)], defaults[key]) as T[keyof T];
  }
  return output;
}

export function roleKnowledgeWriteLimits(roleDir: string): RoleKnowledgeWriteLimits {
  const config = readJson<Record<string, unknown>>(path.join(roleDir, "personaConfig.json")) ?? {};
  const knowledgeLimits = recordValue(config.knowledgeLimits);
  return {
    plan: mergeLimits(DEFAULT_ROLE_KNOWLEDGE_WRITE_LIMITS.plan, knowledgeLimits.plan),
    memory: mergeLimits(DEFAULT_ROLE_KNOWLEDGE_WRITE_LIMITS.memory, knowledgeLimits.memory)
  };
}

function textChars(value: unknown): number {
  return Array.from(String(value || "")).length;
}

function assertTextLimit(label: string, value: unknown, maximum: number): void {
  if (maximum === Number.MAX_SAFE_INTEGER) return;
  const actual = textChars(value);
  if (actual > maximum) {
    throw new RoleStorageValidationError(`${label} exceeds ${maximum} characters (received ${actual}). Split it into focused items.`);
  }
}

function assertKeywordLimits(label: string, keywords: string[], maximumItems: number, maximumChars: number): void {
  if (keywords.length > maximumItems) {
    throw new RoleStorageValidationError(`${label} has ${keywords.length} keywords; maximum is ${maximumItems}. Keep one focused subject.`);
  }
  for (const keyword of keywords) {
    assertTextLimit(`${label} keyword`, keyword, maximumChars);
  }
}

function approvalRequestText(contract: PlanApprovalRequest | undefined): unknown[] {
  if (!contract) return [];
  return [
    contract.approver,
    contract.request,
    contract.recommendation,
    ...(contract.alternatives || []),
    contract.reason,
    ...contract.files.flatMap((item) => [item.path, item.action, item.change, item.destination]),
    ...contract.commands.flatMap((item) => [item.command, item.purpose, item.expectedEffect]),
    ...contract.changes.flatMap((item) => [item.target, item.change, item.impact]),
    ...contract.validation,
    ...contract.rollback,
    ...contract.outOfScope,
    contract.requestedAt,
    contract.sourceMessageId,
    contract.feedbackId,
    contract.responseStatus
  ];
}

function planTextTotal(plan: PlanItem): number {
  return [
    plan.title,
    plan.focus,
    plan.currentStep,
    plan.currentStepId,
    plan.nextAction,
    plan.waitingFor,
    plan.blockedBy,
    plan.project?.name,
    plan.project?.path,
    plan.source?.kind,
    plan.source?.summary,
    plan.secretaryBinding?.agentType,
    plan.secretaryBinding?.sessionId,
    plan.secretaryBinding?.sessionTitle,
    plan.secretaryBinding?.workspace,
    plan.secretaryBinding?.baseUrl,
    plan.secretaryBinding?.assignedAt,
    plan.taskBinding?.agentType,
    plan.taskBinding?.sessionId,
    plan.taskBinding?.instanceBinding?.instanceId,
    plan.taskBinding?.instanceBinding?.agentId,
    plan.taskBinding?.instanceBinding?.ownerDeviceId,
    plan.taskBinding?.sessionTitle,
    plan.taskBinding?.modelSnapshot,
    plan.taskBinding?.workspace,
    plan.taskBinding?.baseUrl,
    plan.taskBinding?.completionHook?.gatewayId,
    ...plan.steps.flatMap((step) => [
      step.id,
      step.title,
      step.detail,
      step.waitingFor,
      step.blockedBy,
      step.startedAt,
      step.completedAt,
      ...approvalRequestText(step.approvalRequest)
    ]),
    ...plan.keywords
  ].reduce<number>((total, value) => total + textChars(value), 0);
}

export function currentPlanStep(plan: PlanItem): PlanStep | undefined {
  return plan.currentStepId
    ? plan.steps.find((step) => step.id === plan.currentStepId)
    : undefined;
}

export function planStepIsCompleted(step: PlanStep): boolean {
  return Boolean(step.completedAt);
}

function planHasApprovalIntent(plan: PlanItem): boolean {
  const step = currentPlanStep(plan);
  if (step?.approvalRequest) {
    const responseStatus = step.approvalRequest.responseStatus;
    if (responseStatus === "approved" || responseStatus === "rejected" || responseStatus === "changes_requested" || responseStatus === "cancelled") return false;
    return true;
  }
  if (/human-gate/i.test(String(plan.kind || ""))) return true;
  const explicitGate = [
    step?.id,
    step?.title,
    step?.waitingFor,
    step?.blockedBy,
    plan.waitingFor,
    plan.blockedBy
  ];
  return explicitGate.some((signal) => {
    const normalized = String(signal || "").replace(/\s+/g, "");
    return /(等待|待|需要|未经).*(审批|批准|授权|审核|人工决策)|^(审批|批准|授权|审核|人工决策)/i.test(normalized);
  });
}

export function approvalRequestMissingFields(contract: PlanApprovalRequest | undefined): string[] {
  if (!contract) return [
    "approver",
    "request",
    "recommendation",
    "reason",
    "affectedActions",
    "validation",
    "rollback",
    "outOfScope",
    "requestedAt",
    "source",
    "responseStatus"
  ];
  const missing: string[] = [];
  if (!contract.approver?.trim()) missing.push("approver");
  if (!contract.request.trim()) missing.push("request");
  if (!contract.recommendation?.trim()) missing.push("recommendation");
  if (!contract.reason.trim()) missing.push("reason");
  const hasFile = contract.files.some((item) => item.path.trim() && item.change.trim() && (item.action !== "move" || item.destination?.trim()));
  const hasCommand = contract.commands.some((item) => item.command.trim() && item.purpose.trim());
  const hasChange = contract.changes.some((item) => item.target.trim() && item.change.trim());
  if (!hasFile && !hasCommand && !hasChange) missing.push("affectedActions");
  if (contract.validation.length === 0) missing.push("validation");
  if (contract.rollback.length === 0) missing.push("rollback");
  if (contract.outOfScope.length === 0) missing.push("outOfScope");
  if (!contract.requestedAt?.trim()) missing.push("requestedAt");
  if (!contract.sourceMessageId?.trim() && !contract.feedbackId?.trim()) missing.push("source");
  if (!contract.responseStatus) missing.push("responseStatus");
  return missing;
}

export function planApprovalGate(plan: PlanItem): PlanApprovalGate {
  if (planActivationStatus(plan) !== "进行中") return { state: "none", missing: [] };
  if (!planHasApprovalIntent(plan)) return { state: "none", missing: [] };
  const step = currentPlanStep(plan);
  const contract = step?.approvalRequest;
  const missing = approvalRequestMissingFields(contract);
  return {
    state: missing.length === 0 ? "pending" : "preparing",
    stepId: step?.id,
    missing,
    contract
  };
}

export function planRequiresApproval(plan: PlanItem): boolean {
  return planApprovalGate(plan).state !== "none";
}

export function planAcceptsGuidance(plan: PlanItem, workflow: PersonaPlanWorkflow): boolean {
  return planCanAutoAdvance(plan, workflow)
    && planStatusDefinition(workflow, plan.status, { allowRetired: true })?.acceptsGuidance === true
    && planApprovalGate(plan).state === "none";
}

function validateApprovalRequest(contract: PlanApprovalRequest, limits: PlanWriteLimits): void {
  assertTextLimit("Plan approvalRequest.approver", contract.approver, limits.approvalDetailChars);
  assertTextLimit("Plan approvalRequest.request", contract.request, limits.approvalRequestChars);
  assertTextLimit("Plan approvalRequest.recommendation", contract.recommendation, limits.approvalRequestChars);
  assertTextLimit("Plan approvalRequest.reason", contract.reason, limits.approvalReasonChars);
  for (const item of contract.files) {
    assertTextLimit("Plan approvalRequest file path", item.path, limits.approvalPathChars);
    assertTextLimit("Plan approvalRequest file destination", item.destination, limits.approvalPathChars);
    assertTextLimit("Plan approvalRequest file change", item.change, limits.approvalDetailChars);
  }
  for (const item of contract.commands) {
    assertTextLimit("Plan approvalRequest command", item.command, limits.approvalCommandChars);
    assertTextLimit("Plan approvalRequest command purpose", item.purpose, limits.approvalDetailChars);
    assertTextLimit("Plan approvalRequest command expectedEffect", item.expectedEffect, limits.approvalDetailChars);
  }
  for (const item of contract.changes) {
    assertTextLimit("Plan approvalRequest change target", item.target, limits.approvalPathChars);
    assertTextLimit("Plan approvalRequest change", item.change, limits.approvalDetailChars);
    assertTextLimit("Plan approvalRequest impact", item.impact, limits.approvalDetailChars);
  }
  for (const [label, items] of [
    ["alternatives", contract.alternatives || []],
    ["validation", contract.validation],
    ["rollback", contract.rollback],
    ["outOfScope", contract.outOfScope]
  ] as const) {
    for (const item of items) assertTextLimit(`Plan approvalRequest.${label} item`, item, limits.approvalListItemChars);
  }
  assertTextLimit("Plan approvalRequest.requestedAt", contract.requestedAt, 80);
  assertTextLimit("Plan approvalRequest.sourceMessageId", contract.sourceMessageId, 240);
  assertTextLimit("Plan approvalRequest.feedbackId", contract.feedbackId, 240);
}

function memoryTextTotal(memory: RecentMemoryItem | ConsolidatedMemoryItem): number {
  return [
    memory.title,
    memory.focus,
    memory.content,
    memory.source?.kind,
    memory.source?.summary,
    ...memory.keywords
  ].reduce((total, value) => total + textChars(value), 0);
}

function validatePlanSteps(
  plan: PlanItem,
  limits: PlanWriteLimits,
  requireSteps: boolean,
  workflow: PersonaPlanWorkflow
): void {
  const status = assertWritablePlanStatus(workflow, plan.status);
  if (requireSteps && plan.steps.length === 0) {
    throw new RoleStorageValidationError("Plan steps are required. List every ordered step and identify the current step when work is in progress.");
  }
  if (plan.steps.length > limits.maxSteps) {
    throw new RoleStorageValidationError(`Plan has ${plan.steps.length} steps; maximum is ${limits.maxSteps}. Split the plan into focused plans.`);
  }

  const ids = new Set<string>();
  for (const step of plan.steps) {
    if (!step.id.trim()) throw new RoleStorageValidationError("Plan step id is required.");
    if (ids.has(step.id)) throw new RoleStorageValidationError(`Plan step id must be unique: ${step.id}`);
    ids.add(step.id);
    assertTextLimit("Plan step id", step.id, 80);
    assertTextLimit("Plan step title", step.title, limits.stepTitleChars);
    assertTextLimit("Plan step detail", step.detail, limits.stepDetailChars);
    assertTextLimit("Plan step waitingFor", step.waitingFor, limits.stepWaitingForChars);
    assertTextLimit("Plan step blockedBy", step.blockedBy, limits.stepBlockedByChars);
    if (step.isBlocked === true && !step.blockedBy?.trim()) {
      throw new RoleStorageValidationError("A blocked plan step must provide blockedBy.");
    }
    if (step.isBlocked === true && step.id !== plan.currentStepId) {
      throw new RoleStorageValidationError("Only the current plan step can be blocked.");
    }
    if (step.approvalRequest) validateApprovalRequest(step.approvalRequest, limits);
  }

  if (plan.currentStepId && !ids.has(plan.currentStepId)) {
    throw new RoleStorageValidationError(`Plan currentStepId does not match a step: ${plan.currentStepId}`);
  }
  if (planActivationStatus(plan) === "进行中" && plan.steps.length > 0 && status.currentStep === "required") {
    if (!plan.currentStepId) throw new RoleStorageValidationError("An active plan must provide currentStepId.");
  }
  if (planActivationStatus(plan) === "进行中" && status.currentStep === "forbidden" && plan.currentStepId) {
    throw new RoleStorageValidationError(`Plan status ${status.key} forbids currentStepId.`);
  }
  const approvalGate = planApprovalGate(plan);
  if (planActivationStatus(plan) === "进行中" && status.requiresApproval && approvalGate.state !== "pending") {
    throw new RoleStorageValidationError(`Plan status ${status.key} requires one complete pending approvalRequest on its current step.`);
  }
  // Approval is a workflow/display concern and must not lock the lifecycle.
  // Only statuses that explicitly require approval are gated above.
}

function validatePlanWrite(
  roleDir: string,
  plan: PlanItem,
  requireSteps = false,
  limits = roleKnowledgeWriteLimits(roleDir).plan
): void {
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  const status = assertWritablePlanStatus(workflow, plan.status);
  assertTextLimit("Plan title", plan.title, limits.titleChars);
  assertTextLimit("Plan focus", plan.focus, limits.focusChars);
  assertTextLimit("Plan currentStep", plan.currentStep, limits.currentStepChars);
  assertTextLimit("Plan nextAction", plan.nextAction, limits.nextActionChars);
  assertTextLimit("Plan waitingFor", plan.waitingFor, limits.waitingForChars);
  assertTextLimit("Plan blockedBy", plan.blockedBy, limits.blockedByChars);
  if (plan.isBlocked === true && !plan.blockedBy?.trim()) {
    throw new RoleStorageValidationError("A blocked plan must provide blockedBy.");
  }
  // The compatibility blocking projection follows the retained approval contract,
  // not the marker: recorded feedback and confirmed delivery retain that evidence.
  assertTextLimit("Plan source.summary", plan.source?.summary, limits.sourceSummaryChars);
  assertTextLimit("Plan taskBinding.sessionId", plan.taskBinding?.sessionId, 240);
  assertTextLimit("Plan taskBinding.sessionTitle", plan.taskBinding?.sessionTitle, 240);
  assertTextLimit("Plan taskBinding.workspace", plan.taskBinding?.workspace, 1000);
  assertTextLimit("Plan taskBinding.completionHook.gatewayId", plan.taskBinding?.completionHook?.gatewayId, 120);
  assertKeywordLimits("Plan", plan.keywords, limits.maxKeywords, limits.keywordChars);
  validatePlanSteps(plan, limits, requireSteps, workflow);
  const approvalGate = planApprovalGate(plan);
  if (approvalGate.state === "pending") {
    const step = currentPlanStep(plan);
    if (plan.isBlocked !== true || step?.isBlocked !== true) {
      throw new RoleStorageValidationError("Manager must derive isBlocked=true from a complete pending approval contract.");
    }
    if (!planBlockingReason(plan)) {
      throw new RoleStorageValidationError("An approval-blocked plan must identify the approver and requested decision.");
    }
  } else if (plan.isBlocked === true || plan.steps.some((step) => step.isBlocked === true)) {
    throw new RoleStorageValidationError("isBlocked is Manager-derived and is only valid for a complete pending approval contract.");
  }
  const total = limits.totalChars === Number.MAX_SAFE_INTEGER ? 0 : planTextTotal(plan);
  if (total > limits.totalChars) {
    throw new RoleStorageValidationError(`Plan text exceeds ${limits.totalChars} characters in total (received ${total}). Split it into one plan per subject.`);
  }
}

function validateMemoryWrite(
  roleDir: string,
  memory: RecentMemoryItem | ConsolidatedMemoryItem,
  label = "Memory",
  limits = roleKnowledgeWriteLimits(roleDir).memory
): void {
  assertTextLimit(`${label} title`, memory.title, limits.titleChars);
  assertTextLimit(`${label} focus`, memory.focus, limits.focusChars);
  assertTextLimit(`${label} content`, memory.content, limits.contentChars);
  assertTextLimit(`${label} source.summary`, memory.source?.summary, limits.sourceSummaryChars);
  assertKeywordLimits(label, memory.keywords, limits.maxKeywords, limits.keywordChars);
  const total = limits.totalChars === Number.MAX_SAFE_INTEGER ? 0 : memoryTextTotal(memory);
  if (total > limits.totalChars) {
    throw new RoleStorageValidationError(`${label} text exceeds ${limits.totalChars} characters in total (received ${total}). Split it into one memory per subject.`);
  }
}

function normalizedStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item || "").trim()).filter(Boolean);
}

function normalizeApprovalRequest(value: unknown): PlanApprovalRequest | undefined {
  if (value == null) return undefined;
  const raw = recordValue(value);
  const files = Array.isArray(raw.files) ? raw.files.flatMap<PlanApprovalFileChange>((value) => {
    const item = recordValue(value);
    const action = item.action === "create" || item.action === "delete" || item.action === "move" ? item.action : "modify";
    return [{
      path: String(item.path || "").trim(),
      action,
      change: String(item.change || item.summary || "").trim(),
      destination: typeof item.destination === "string" ? item.destination.trim() || undefined : undefined
    }];
  }) : [];
  const commands = Array.isArray(raw.commands) ? raw.commands.flatMap<PlanApprovalCommand>((value) => {
    const item = recordValue(value);
    return [{
      command: String(item.command || "").trim(),
      purpose: String(item.purpose || "").trim(),
      expectedEffect: typeof item.expectedEffect === "string" ? item.expectedEffect.trim() || undefined : undefined
    }];
  }) : [];
  const changes = Array.isArray(raw.changes) ? raw.changes.flatMap<PlanApprovalExternalChange>((value) => {
    const item = recordValue(value);
    return [{
      target: String(item.target || "").trim(),
      change: String(item.change || item.summary || "").trim(),
      impact: typeof item.impact === "string" ? item.impact.trim() || undefined : undefined
    }];
  }) : [];
  return {
    approver: typeof raw.approver === "string" ? raw.approver.trim() || undefined : undefined,
    request: String(raw.request || "").trim(),
    recommendation: typeof raw.recommendation === "string" ? raw.recommendation.trim() || undefined : undefined,
    alternatives: normalizedStringList(raw.alternatives),
    reason: String(raw.reason || "").trim(),
    files,
    commands,
    changes,
    validation: normalizedStringList(raw.validation),
    rollback: normalizedStringList(raw.rollback),
    outOfScope: normalizedStringList(raw.outOfScope),
    requestedAt: typeof raw.requestedAt === "string" ? raw.requestedAt.trim() || undefined : undefined,
    sourceMessageId: typeof raw.sourceMessageId === "string" ? raw.sourceMessageId.trim() || undefined : undefined,
    feedbackId: typeof raw.feedbackId === "string" ? raw.feedbackId.trim() || undefined : undefined,
    responseStatus: raw.responseStatus === "approved"
      || raw.responseStatus === "rejected"
      || raw.responseStatus === "changes_requested"
      || raw.responseStatus === "cancelled"
      ? raw.responseStatus
      : raw.responseStatus === "pending"
        ? "pending"
        : undefined
  };
}

function normalizePlanSteps(value: unknown, legacyCompletedAt: string): PlanStep[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<PlanStep>((rawStep, index) => {
    if (typeof rawStep === "string") {
      const title = rawStep.trim();
      return title ? [{ id: `step-${index + 1}`, title }] : [];
    }
    const raw = recordValue(rawStep);
    const title = String(raw.title || raw.name || raw.label || "").trim();
    if (!title) return [];
    const rawStatus = String(raw.status || "").trim();
    const completedAt = typeof raw.completedAt === "string" && raw.completedAt
      ? raw.completedAt
      : rawStatus === "已完成" || raw.completed === true
        ? legacyCompletedAt
        : undefined;
    return [{
      id: String(raw.id || raw.stepId || `step-${index + 1}`).trim(),
      title,
      detail: typeof raw.detail === "string" ? raw.detail : typeof raw.description === "string" ? raw.description : undefined,
      waitingFor: typeof raw.waitingFor === "string" ? raw.waitingFor : undefined,
      isBlocked: typeof raw.isBlocked === "boolean" ? raw.isBlocked : undefined,
      blockedBy: typeof raw.blockedBy === "string" ? raw.blockedBy : undefined,
      startedAt: typeof raw.startedAt === "string" ? raw.startedAt : completedAt,
      completedAt,
      approvalRequest: normalizeApprovalRequest(raw.approvalRequest),
      questions: raw.questions == null ? undefined : normalizePlanQuestions(raw.questions),
      resourceRecords: normalizePlanStepResources(raw.resourceRecords)
    }];
  });
}

function planStepIdsWithClearedTime(value: unknown, field: "startedAt" | "completedAt"): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.flatMap((rawStep, index) => {
    const raw = recordValue(rawStep);
    if (!Object.prototype.hasOwnProperty.call(raw, field) || raw[field]) return [];
    const id = String(raw.id || raw.stepId || `step-${index + 1}`).trim();
    return id ? [id] : [];
  }));
}

export function planIsBlocked(plan: PlanItem): boolean {
  return planApprovalGate(plan).state === "pending";
}

export function planBlockingReason(plan: PlanItem): string {
  const step = currentPlanStep(plan);
  const explicit = step?.blockedBy?.trim() || plan.blockedBy?.trim();
  if (explicit) return explicit;
  const contract = planApprovalGate(plan).contract;
  if (!contract) return "";
  const approver = contract.approver?.trim() || "审批人";
  return `等待${approver}审批：${contract.request.trim()}`;
}

function withDerivedPlanBlockingState(plan: PlanItem): PlanItem {
  const blocked = planIsBlocked(plan);
  const currentStepId = currentPlanStep(plan)?.id;
  const derivedReason = blocked ? planBlockingReason(plan) : "";
  return {
    ...plan,
    isBlocked: blocked ? true : undefined,
    blockedBy: blocked && !plan.blockedBy?.trim() ? derivedReason : plan.blockedBy,
    steps: plan.steps.map((step) => ({
      ...step,
      isBlocked: blocked && step.id === currentStepId ? true : undefined,
      blockedBy: blocked && step.id === currentStepId && !step.blockedBy?.trim()
        ? derivedReason
        : step.blockedBy
    }))
  };
}

function recordPlanStepTimes(
  steps: PlanStep[],
  previousSteps: PlanStep[],
  currentStepId: string | undefined,
  recordedAt: string,
  clearedStartedAt = new Set<string>(),
  clearedCompletedAt = new Set<string>()
): PlanStep[] {
  const previousById = new Map(previousSteps.map((step) => [step.id, step]));
  return steps.map((step) => {
    const previous = previousById.get(step.id);
    if (step.id === currentStepId) {
      return {
        ...step,
        startedAt: step.startedAt || (clearedStartedAt.has(step.id) ? undefined : previous?.startedAt) || recordedAt,
        completedAt: undefined
      };
    }
    const completedAt = step.completedAt || (clearedCompletedAt.has(step.id) ? undefined : previous?.completedAt);
    if (!completedAt) return {
      ...step,
      startedAt: step.startedAt || (clearedStartedAt.has(step.id) ? undefined : previous?.startedAt),
      completedAt: undefined
    };
    return {
      ...step,
      startedAt: step.startedAt || (clearedStartedAt.has(step.id) ? undefined : previous?.startedAt) || completedAt,
      completedAt
    };
  });
}

function validatePlanBindingBaseUrl(value: unknown, label: string): void {
  if (value == null) return;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}.baseUrl must be a non-empty HTTP URL when provided.`);
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported protocol");
  } catch {
    throw new Error(`${label}.baseUrl must be a non-empty HTTP URL when provided.`);
  }
}

function validatePlanTaskBindingInput(value: unknown): void {
  if (value == null) return;
  const raw = recordValue(value);
  if (Object.keys(raw).length === 0) throw new Error("Plan taskBinding must be an object with an Agent sessionId.");
  if (raw.agentType != null && !isPlanAssistantAgentType(raw.agentType)) {
    throw new Error(`Unsupported plan taskBinding agentType: ${String(raw.agentType)}`);
  }
  if (!String(raw.sessionId || "").trim()) throw new Error("Plan taskBinding.sessionId is required.");
  try {
    normalizeAgentInstanceBinding(raw.instanceBinding);
  } catch (error) {
    throw new RoleStorageValidationError(`Plan taskBinding.instanceBinding: ${error instanceof Error ? error.message : String(error)} Discover the exact instanceId/agentId with GET /api/lan-agent/instances; read the original session through POST /api/agent/threads with action=read and that instanceBinding.`);
  }
  validatePlanBindingBaseUrl(raw.baseUrl, "Plan taskBinding");
  if (raw.completionHook != null) {
    const hook = recordValue(raw.completionHook);
    if (Object.keys(hook).length === 0) throw new Error("Plan taskBinding.completionHook must be an object.");
    if (typeof hook.enabled !== "boolean") throw new Error("Plan taskBinding.completionHook.enabled must be boolean.");
  }
}

function validatePlanSecretaryBindingInput(value: unknown): void {
  if (value == null) return;
  const raw = recordValue(value);
  if (Object.keys(raw).length === 0) throw new Error("Plan secretaryBinding must identify a configured secretary session.");
  if (raw.agentType != null && !isPlanAssistantAgentType(raw.agentType)) {
    throw new Error(`Unsupported plan secretaryBinding agentType: ${String(raw.agentType)}`);
  }
  if (!String(raw.sessionId || "").trim()) throw new Error("Plan secretaryBinding.sessionId is required.");
  if (!String(raw.workspace || "").trim()) throw new Error("Plan secretaryBinding.workspace is required.");
  validatePlanBindingBaseUrl(raw.baseUrl, "Plan secretaryBinding");
}

function normalizePlanSecretaryBinding(value: unknown): PlanSecretaryBinding | undefined {
  if (value == null) return undefined;
  const raw = recordValue(value);
  const sessionId = String(raw.sessionId || "").trim();
  const workspace = String(raw.workspace || "").trim();
  if (!sessionId || !workspace) return undefined;
  return {
    agentType: normalizePlanBindingAgentType(raw.agentType),
    sessionId,
    sessionTitle: typeof raw.sessionTitle === "string" ? raw.sessionTitle.trim() || undefined : undefined,
    workspace,
    ...(typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? { baseUrl: raw.baseUrl.trim() } : {}),
    agentTargetId: typeof raw.agentTargetId === "string" ? raw.agentTargetId.trim() || undefined : undefined,
    assignedAt: typeof raw.assignedAt === "string" ? raw.assignedAt.trim() || undefined : undefined
  };
}

function normalizePlanTaskBinding(value: unknown): PlanTaskBinding | undefined {
  if (value == null) return undefined;
  const raw = recordValue(value);
  const sessionId = String(raw.sessionId || "").trim();
  if (!sessionId) return undefined;
  const hook = recordValue(raw.completionHook);
  const instanceBinding = normalizeAgentInstanceBinding(raw.instanceBinding);
  return {
    agentType: normalizePlanBindingAgentType(raw.agentType),
    sessionId,
    ...(instanceBinding ? { instanceBinding } : {}),
    sessionTitle: typeof raw.sessionTitle === "string" ? raw.sessionTitle.trim() || undefined : undefined,
    ...(typeof raw.modelSnapshot === "string" && raw.modelSnapshot.trim() ? { modelSnapshot: raw.modelSnapshot.trim() } : {}),
    workspace: typeof raw.workspace === "string" ? raw.workspace.trim() || undefined : undefined,
    ...(typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? { baseUrl: raw.baseUrl.trim() } : {}),
    completionHook: {
      enabled: hook.enabled !== false,
      gatewayId: typeof hook.gatewayId === "string" ? hook.gatewayId.trim() || undefined : undefined
    }
  };
}

function validatePlanStatusInput(workflow: PersonaPlanWorkflow, value: unknown): void {
  if (value === undefined) return;
  assertWritablePlanStatus(workflow, value);
}

function normalizePlan(raw: Partial<PlanItem> & Record<string, unknown>, fallbackId?: string): PlanItem | null {
  let taskBinding: PlanTaskBinding | undefined;
  try { taskBinding = normalizePlanTaskBinding(raw.taskBinding); }
  catch (error) {
    // Stored plan projections isolate invalid bindings to this record. The
    // mutation owner validates explicit bindings before writing any bytes.
    console.warn("[rabi] Stored plan has an invalid task binding; its original file is retained.", {
      planId: raw.id || fallbackId, error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
  const title = String(raw.title || "").trim();
  if (!title) return null;
  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : nowIso();
  const state = planState(raw);
  const steps = normalizePlanSteps(raw.steps, updatedAt);
  const explicitCurrentStepId = typeof raw.currentStepId === "string" ? raw.currentStepId.trim() : "";
  const legacyCurrentStepId = Array.isArray(raw.steps)
    ? raw.steps.flatMap((rawStep, index) => {
        const value = recordValue(rawStep);
        const isCurrent = value.status === "进行中" || value.current === true;
        return isCurrent ? [String(value.id || value.stepId || `step-${index + 1}`).trim()] : [];
      })[0]
    : undefined;
  const currentStepId = explicitCurrentStepId || legacyCurrentStepId;
  const { archiveStatus } = state;
  return withDerivedPlanBlockingState({
    id: canonicalLogicalPlanId(raw.id || fallbackId || generatedId("plan", title)),
    title,
    focus: String(raw.focus || title).trim(),
    ...state,
    importance: typeof raw.importance === "number" && Number.isInteger(raw.importance) && raw.importance >= 0 && raw.importance <= 4
      ? raw.importance as PlanImportanceLevel
      : undefined,
    urgency: typeof raw.urgency === "number" && Number.isInteger(raw.urgency) && raw.urgency >= 0 && raw.urgency <= 4
      ? raw.urgency as PlanUrgencyLevel
      : undefined,
    priority: typeof raw.priority === "string" ? raw.priority : undefined,
    kind: typeof raw.kind === "string" ? raw.kind : undefined,
    currentStep: typeof raw.currentStep === "string" ? raw.currentStep : undefined,
    currentStepId: currentStepId || undefined,
    nextAction: typeof raw.nextAction === "string" ? raw.nextAction : undefined,
    waitingFor: typeof raw.waitingFor === "string" ? raw.waitingFor : undefined,
    isBlocked: typeof raw.isBlocked === "boolean" ? raw.isBlocked : undefined,
    blockedBy: typeof raw.blockedBy === "string" ? raw.blockedBy : undefined,
    attachments: normalizeStoredPlanAttachments(raw.attachments),
    steps,
    project: raw.project && typeof raw.project === "object" && !Array.isArray(raw.project) ? raw.project as PlanItem["project"] : undefined,
    source: raw.source && typeof raw.source === "object" && !Array.isArray(raw.source) ? raw.source as KnowledgeSource : undefined,
    secretaryBinding: normalizePlanSecretaryBinding(raw.secretaryBinding),
    taskBinding,
    messageChannels: raw.messageChannels === undefined ? undefined : normalizePlanMessageChannels(raw.messageChannels),
    dueAt: typeof raw.dueAt === "string" ? raw.dueAt : undefined,
    completedAt: typeof raw.completedAt === "string" ? raw.completedAt : undefined,
    archivedAt: archiveStatus === "已归档" && typeof raw.archivedAt === "string" ? raw.archivedAt : undefined,
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : updatedAt,
    updatedAt,
    storageRevision: typeof raw.storageRevision === "string" && raw.storageRevision
      ? raw.storageRevision
      : undefined,
    storageMutationRequestId: typeof raw.storageMutationRequestId === "string" && raw.storageMutationRequestId
      ? raw.storageMutationRequestId
      : undefined,
    relatedItems: readRelatedItems(raw.relatedItems),
    searchEvidence: normalizeSearchEvidence(raw.searchEvidence),
    keywords: normalizeKeywords(raw.keywords)
  });
}

function normalizeRecentMemory(raw: Partial<RecentMemoryItem> & Record<string, unknown>, fallbackId?: string): RecentMemoryItem | null {
  const title = String(raw.title || "").trim();
  const content = String(raw.content || "").trim();
  if (!title || !content) return null;
  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : nowIso();
  return {
    id: String(raw.id || fallbackId || generatedId("memory", title)),
    title,
    focus: String(raw.focus || title).trim(),
    content,
    source: raw.source && typeof raw.source === "object" && !Array.isArray(raw.source) ? raw.source as KnowledgeSource : undefined,
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : updatedAt,
    updatedAt,
    storageRevision: typeof raw.storageRevision === "string" && raw.storageRevision
      ? raw.storageRevision
      : undefined,
    storageMutationRequestId: typeof raw.storageMutationRequestId === "string" && raw.storageMutationRequestId
      ? raw.storageMutationRequestId
      : undefined,
    viewedAt: typeof raw.viewedAt === "string" ? raw.viewedAt : undefined,
    recalledAt: typeof raw.recalledAt === "string" ? raw.recalledAt : undefined,
    consolidatedAt: typeof raw.consolidatedAt === "string" ? raw.consolidatedAt : undefined,
    consolidationRunId: typeof raw.consolidationRunId === "string" ? raw.consolidationRunId : undefined,
    relatedItems: readRelatedItems(raw.relatedItems),
    searchEvidence: normalizeSearchEvidence(raw.searchEvidence),
    keywords: normalizeKeywords(raw.keywords)
  };
}

function normalizeConsolidatedMemory(raw: Partial<ConsolidatedMemoryItem> & Record<string, unknown>, fallbackId?: string): ConsolidatedMemoryItem | null {
  const title = String(raw.title || "").trim();
  const content = String(raw.content || "").trim();
  if (!title || !content) return null;
  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : nowIso();
  return {
    id: String(raw.id || fallbackId || generatedId("consolidated-memory", title)),
    title,
    focus: String(raw.focus || title).trim(),
    content,
    source: raw.source && typeof raw.source === "object" && !Array.isArray(raw.source) ? raw.source as KnowledgeSource : undefined,
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : updatedAt,
    updatedAt,
    storageRevision: typeof raw.storageRevision === "string" && raw.storageRevision
      ? raw.storageRevision
      : undefined,
    storageMutationRequestId: typeof raw.storageMutationRequestId === "string" && raw.storageMutationRequestId
      ? raw.storageMutationRequestId
      : undefined,
    viewedAt: typeof raw.viewedAt === "string" ? raw.viewedAt : undefined,
    recalledAt: typeof raw.recalledAt === "string" ? raw.recalledAt : undefined,
    inputMemoryIds: Array.isArray(raw.inputMemoryIds) ? raw.inputMemoryIds.map(String) : undefined,
    consolidationRunId: typeof raw.consolidationRunId === "string" ? raw.consolidationRunId : undefined,
    relatedItems: readRelatedItems(raw.relatedItems),
    searchEvidence: normalizeSearchEvidence(raw.searchEvidence),
    keywords: normalizeKeywords(raw.keywords)
  };
}

function parseSkillMarkdown(filePath: string): RoleSkillDetail | null {
  return parseRoleSkillMarkdown(fs.readFileSync(filePath, "utf8"), filePath, () => fs.statSync(filePath).mtime.toISOString());
}

/** Parse bytes already read by the caller; archive readers supply their checked-handle timestamp. */
export function parseRoleSkillMarkdown(raw: string, filePath: string, fallbackUpdatedAt: () => string): RoleSkillDetail | null {
  const metadata: Record<string, string> = {};
  let content = raw.trim();
  const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (frontmatter) {
    content = raw.slice(frontmatter[0].length).trim();
    for (const line of frontmatter[1].split(/\r?\n/)) {
      const pair = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
      if (pair) {
        metadata[pair[1]] = pair[2].trim().replace(/^["']|["']$/g, "");
      }
    }
  }

  // Directory-form skills are indexed by their folder name, not the literal "SKILL".
  const baseName = path.basename(filePath, ".md");
  const fallbackId = baseName.toLowerCase() === "skill" ? path.basename(path.dirname(filePath)) : baseName;
  const title = String(metadata.title || metadata.name || content.match(/^#\s+(.+)$/m)?.[1] || fallbackId).trim();
  const summary = String(metadata.summary || metadata.description || content.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("#")) || "").trim();
  const keywords = parseKeywordValue(metadata.keywords);
  const standardSkill = Boolean(metadata.name?.trim() && metadata.description?.trim());
  if (!title || !summary || (!standardSkill && keywords.length === 0)) return null;

  const statusText = String(metadata.status || "active").trim();
  const status: RoleSkillStatus = statusText === "draft" || statusText === "archived" ? statusText : "active";
  const sourceSummary = String(metadata.source || "").trim();
  return {
    id: String(metadata.id || fallbackId).trim(),
    title,
    summary,
    source: sourceSummary ? { kind: "skill", summary: sourceSummary } : undefined,
    updatedAt: String(metadata.updatedAt || "").trim() || fallbackUpdatedAt(),
    status,
    keywords,
    path: filePath,
    content
  };
}

function plansDir(roleDir: string): string {
  return path.join(roleDir, "plans");
}

/**
 * A role that has never written a plan simply has no plan storage yet. Creating
 * the empty layout is idempotent and makes the first real write land in the
 * canonical buckets instead of failing a read that expects them to exist.
 */
export function ensurePlanStorageLayout(roleDir: string): void {
  for (const bucket of ["active", "archive"] as const) {
    fs.mkdirSync(path.join(plansDir(roleDir), bucket), { recursive: true });
  }
}

function memoryDir(roleDir: string): string {
  return path.join(roleDir, "memory");
}

function skillsDir(roleDir: string): string {
  return path.join(roleDir, "skills");
}

function planFile(roleDir: string, plan: PlanItem): string {
  return planJsonFile(roleDir, plan.id, planBucketForArchiveStatus(plan.archiveStatus));
}

function visitPlanHistoryContents(roleDir: string, planId: string, visit: (content: Buffer) => void): void {
  const fence = planHistoryTransactionFence(roleDir, planId);
  for (const bucket of ["active", "archive"] as const) {
    const directory = planDirectory(roleDir, planId, bucket);
    const files = visitPlanHistoryDirectory(directory, (_file, content) => visit(content));
    if (files.length || fs.existsSync(path.join(directory, "plan.json"))) {
      const plan = JSON.parse(fs.readFileSync(path.join(directory, "plan.json"), "utf8")) as Record<string, unknown>;
      validatePlanHistoryCommitmentDigests(plan, files);
    }
  }
  if (planHistoryTransactionFence(roleDir, planId) !== fence) throw new Error(`Plan history transaction changed during read: ${planId}`);
}

function planLifecycleTransactionId(kind: "plan-create" | "plan-update" | "plan-archive", ...identity: string[]): string {
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return `${kind}-${digest.slice(0, 48)}`;
}

function planHistoryFile(roleDir: string, plan: Pick<PlanItem, "id" | "archiveStatus">): string {
  return planStorageHistoryFile(roleDir, plan.id, planBucketForArchiveStatus(plan.archiveStatus));
}

function planHistoryKind(before: PlanItem | undefined, after: PlanItem): PlanHistoryRecord["kind"] {
  if (!before) return "created";
  if (before.archiveStatus !== "已归档" && after.archiveStatus === "已归档") return "archived";
  return "updated";
}

function createPlanHistoryRecord(before: PlanItem | undefined, after: PlanItem, actor?: PlanHistoryActor): PlanHistoryRecord {
  const recordedAt = after.updatedAt || nowIso();
  return {
    id: generatedId("plan-history", `${after.id}-${recordedAt}`),
    planId: after.id,
    kind: planHistoryKind(before, after),
    actor: normalizePlanHistoryActor(actor) ?? { kind: "unknown" },
    recordedAt,
    ...(before ? { before } : {}),
    after
  };
}

export function listPlanHistory(roleDir: string, planId: string): PlanHistoryRecord[] {
  const canonicalPlanId = canonicalLogicalPlanId(planId);
  const records = new Map<string, PlanHistoryRecord>();
  visitPlanHistoryContents(roleDir, canonicalPlanId, content => {
    for (const line of content.toString("utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const value = JSON.parse(line) as Partial<PlanHistoryRecord>;
        if (!value.id || value.planId !== canonicalPlanId || !value.recordedAt || !value.after || typeof value.after !== "object") continue;
        if (value.kind !== "created" && value.kind !== "updated" && value.kind !== "archived") continue;
        records.set(value.id, {
          id: value.id,
          planId: canonicalPlanId,
          kind: value.kind,
          recordedAt: value.recordedAt,
          ...(normalizePlanHistoryActor(value.actor) ? { actor: normalizePlanHistoryActor(value.actor) } : {}),
          ...(value.before && typeof value.before === "object" ? { before: value.before as PlanItem } : {}),
          after: value.after as PlanItem
        });
      } catch {
        // A damaged audit line must not hide later valid history entries.
      }
    }
  });
  return [...records.values()];
}

function recentMemoryFile(roleDir: string, memory: RecentMemoryItem): string {
  return path.join(memoryDir(roleDir), "recent", `${safeIdPart(memory.id) || "memory"}.md`);
}

function consolidatedMemoryFile(roleDir: string, memory: ConsolidatedMemoryItem): string {
  return path.join(memoryDir(roleDir), "consolidated", `${safeIdPart(memory.id) || "consolidated-memory"}.md`);
}

function consolidationRunFile(roleDir: string, runId: string): string {
  return path.join(memoryDir(roleDir), "consolidation-runs", `${safeIdPart(runId) || "run"}.json`);
}

function allPlanFiles(roleDir: string): string[] {
  return [
    ...planJsonFilesInBucket(roleDir, "active"),
    ...planJsonFilesInBucket(roleDir, "archive")
  ].sort();
}

export type PlanCatalogDiagnostic = {
  code: "duplicate_plan_identity" | "unreadable_plan" | "invalid_plan_record" | "package_recovery_pending" | "package_recovery_unknown";
  file?: string;
  files?: string[];
  planId?: string;
  errorCode?: string;
  message: string;
};

type PlanListCacheEntry = {
  signature: string;
  validUntil: number;
  plans: PlanItem[];
  diagnostics?: PlanCatalogDiagnostic[];
};

function deepFreeze<T>(value: T): T {
  // Keep traversal within one instrumentation boundary, including deep records.
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || Object.isFrozen(current)) continue;
    const nested = Object.values(current as Record<string, unknown>);
    Object.freeze(current);
    for (const child of nested) pending.push(child);
  }
  return value;
}

function immutablePublication<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function immutablePlanCatalog(plans: PlanItem[]): PlanItem[] {
  return immutablePublication(plans);
}

type PlanFileCacheEntry = {
  size: number;
  mtimeMs: number;
  ctimeMs?: number;
  ino?: number;
  plan: PlanItem | null;
  diagnostic?: PlanCatalogDiagnostic;
  historyCommitted?: boolean;
};

function samePlanFileMetadata(entry: Pick<PlanFileCacheEntry, "size" | "mtimeMs" | "ctimeMs" | "ino">, stat: fs.Stats): boolean {
  return Number.isFinite(stat.ctimeMs) && stat.ctimeMs > 0 && Number.isFinite(stat.ino) && stat.ino > 0
    && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs && entry.ctimeMs === stat.ctimeMs && entry.ino === stat.ino;
}

function planFileSignature(file: string, entry: Pick<PlanFileCacheEntry,"size"|"mtimeMs"|"ctimeMs"|"ino">): string {
  return `${file}\u001f${entry.size}\u001f${entry.mtimeMs}\u001f${entry.ctimeMs ?? "unknown"}\u001f${entry.ino ?? "unknown"}`;
}

const PLAN_LIST_CACHE_TTL_MS = 500;
const PLAN_LIST_WATCH_DEBOUNCE_MS = 120;
const planListCache = new Map<string, PlanListCacheEntry>();
const planFileCache = new Map<string, Map<string, PlanFileCacheEntry>>();
const planListWatchers = new Map<string, Map<string, fs.FSWatcher>>();
const planListDirtyAt = new Map<string, number>();
const planListDirtyFiles = new Map<string, Set<string> | null>();
const planListRefreshTimers = new Map<string, NodeJS.Timeout>();
const planListRefreshInFlight = new Set<string>();
const planListLoadInFlight = new Map<string, Promise<PlanItem[]>>();
const planListGeneration = new Map<string, number>();

function planListCacheKey(roleDir: string): string {
  return path.resolve(roleDir);
}

function clearPlanListCache(roleDir: string): void {
  const cacheKey = planListCacheKey(roleDir);
  planListGeneration.set(cacheKey, (planListGeneration.get(cacheKey) ?? 0) + 1);
  planListCache.delete(cacheKey);
  planFileCache.delete(cacheKey);
  planListDirtyAt.delete(cacheKey);
  planListDirtyFiles.delete(cacheKey);
  const timer = planListRefreshTimers.get(cacheKey);
  if (timer) clearTimeout(timer);
  planListRefreshTimers.delete(cacheKey);
  const watchers = planListWatchers.get(cacheKey);
  for (const watcher of watchers?.values() || []) watcher.close();
  planListWatchers.delete(cacheKey);
}

subscribePlanStorageBeforeMutation(({ roleDir, planId }) => {
  clearPlanListCache(roleDir);
  // Conservative invalidation before direct in-process writes is safe even if
  // the transaction subsequently fails; it does not publish a successful value.
  invalidatePlanReads(roleDir, planId);
});

function markPlanListCacheDirty(roleDir: string, filePath?: string): void {
  const cacheKey = planListCacheKey(roleDir);
  planListDirtyAt.set(cacheKey, Date.now());
  if (!filePath) {
    planListDirtyFiles.set(cacheKey, null);
    schedulePlanListCacheRefresh(roleDir);
    return;
  }
  const current = planListDirtyFiles.get(cacheKey);
  if (current === null) {
    schedulePlanListCacheRefresh(roleDir);
    return;
  }
  const dirtyFiles = current || new Set<string>();
  dirtyFiles.add(path.resolve(filePath));
  planListDirtyFiles.set(cacheKey, dirtyFiles);
  schedulePlanListCacheRefresh(roleDir);
}

function readPlansWithFileCache(roleDir: string, files: string[]): { signature: string; items: PlanItem[] } {
  const cacheKey = planListCacheKey(roleDir);
  let cachedFiles = planFileCache.get(cacheKey);
  if (!cachedFiles) {
    cachedFiles = new Map<string, PlanFileCacheEntry>();
    planFileCache.set(cacheKey, cachedFiles);
  }
  const resolvedFiles = files.map((filePath) => path.resolve(filePath));
  const currentFiles = new Set(resolvedFiles);
  for (const filePath of cachedFiles.keys()) {
    if (!currentFiles.has(filePath)) cachedFiles.delete(filePath);
  }
  const signatureParts: string[] = [];
  const items: PlanItem[] = [];
  for (const filePath of resolvedFiles) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      cachedFiles.delete(filePath);
      signatureParts.push(`${filePath}\u001fmissing`);
      continue;
    }
    signatureParts.push(planFileSignature(filePath,stat));
    let cachedFile = cachedFiles.get(filePath);
    if (!cachedFile || cachedFile.diagnostic || cachedFile.historyCommitted || !samePlanFileMetadata(cachedFile,stat)) {
      const raw = readJson<Record<string, unknown>>(filePath);
      let diagnostic: PlanCatalogDiagnostic | undefined;
      if (raw?.historyCommitment !== undefined) {
        try {
          const id = canonicalLogicalPlanId(raw.id), fence = planHistoryTransactionFence(roleDir, id);
          validatePlanHistoryCommitmentDigests(raw, visitPlanHistoryDirectory(path.dirname(filePath)));
          if (planHistoryTransactionFence(roleDir, id) !== fence) throw new Error("Plan changed during feedback transaction.");
        } catch (error) {
          diagnostic = { code: "invalid_plan_record", file: path.relative(roleDir, filePath).replaceAll(path.sep, "/"),
            ...(typeof raw.id === "string" ? { planId: raw.id } : {}), message: error instanceof Error ? error.message : String(error) };
        }
      }
      cachedFile = {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs:stat.ctimeMs, ino:stat.ino,
        plan: raw && !diagnostic ? normalizePlan(raw) : null,
        historyCommitted: raw?.historyCommitment !== undefined,
        ...(diagnostic ? { diagnostic } : {})
      };
      cachedFiles.set(filePath, cachedFile);
    }
    if (cachedFile.plan && !cachedFile.diagnostic) items.push(cachedFile.plan);
  }
  return { signature: signatureParts.join("\u001e"), items };
}

function plansFromFileCache(roleDir: string): { signature: string; items: PlanItem[] } | null {
  const cachedFiles = planFileCache.get(planListCacheKey(roleDir));
  if (!cachedFiles) return null;
  const activePrefix = `${path.resolve(path.join(plansDir(roleDir), "active"))}${path.sep}`;
  const entries = [...cachedFiles.entries()].sort(([left], [right]) => {
    const priorityDelta = Number(!left.startsWith(activePrefix)) - Number(!right.startsWith(activePrefix));
    return priorityDelta || left.localeCompare(right);
  });
  return {
    signature: entries.map(([filePath, entry]) => planFileSignature(filePath,entry)).join("\u001e"),
    items: entries.flatMap(([, entry]) => entry.plan ? [entry.plan] : [])
  };
}

/** Diagnostics belong to the existing read projection, never to plan mutation truth. */
export function readPlanCatalogDiagnostics(roleDir: string): PlanCatalogDiagnostic[] {
  const diagnostics = [...(planListCache.get(planListCacheKey(roleDir))?.diagnostics ?? [])];
  const recovery = publishedRolePlanPackageRecoverySnapshot(roleDir);
  for (const conflict of recovery?.conflicts ?? []) diagnostics.push({
    code: "package_recovery_pending", planId: conflict.planId,
    file: path.relative(roleDir, conflict.transactionPath).replaceAll(path.sep, "/"),
    message: "This plan package has an unresolved transaction; its original files are retained."
  });
  for (const conflict of recovery?.unknown ?? []) diagnostics.push({
    code: "package_recovery_unknown", file: path.relative(roleDir, conflict.transactionPath).replaceAll(path.sep, "/"),
    message: "A package recovery record has no verified plan identity; collection completeness is unknown."
  });
  return structuredClone(diagnostics);
}

/** Partial list evidence narrows cached routing candidates; it never publishes a complete catalog. */
export function publishRolePlanCollectionDiagnostics(roleDir: string, diagnostics: readonly PlanCatalogDiagnostic[]): void {
  const key = planListCacheKey(roleDir), cached = planListCache.get(key);
  if (cached) planListCache.set(key, { ...cached, diagnostics: structuredClone([...diagnostics]) });
}

function planDiagnosticAffects(roleDir: string, diagnostic: PlanCatalogDiagnostic, planId: string): boolean {
  if (diagnostic.planId === planId) return true;
  const candidates = new Set(planCandidateFiles(roleDir, planId).map(file => path.resolve(file)));
  return [diagnostic.file, ...(diagnostic.files ?? [])].some(file => file !== undefined && candidates.has(path.resolve(roleDir, file)));
}

function planCollectionProjection(roleDir: string, files: ReadonlyMap<string, PlanFileCacheEntry>): PlanListCacheEntry {
  const groups = new Map<string, string[]>(), diagnostics: PlanCatalogDiagnostic[] = [];
  for (const [file, entry] of files) {
    if (entry.diagnostic) diagnostics.push(entry.diagnostic);
    if (entry.plan) {
      const members = groups.get(entry.plan.id) ?? [];
      members.push(file); groups.set(entry.plan.id, members);
    }
  }
  const duplicate = new Set<string>();
  for (const [planId, members] of groups) if (members.length > 1) {
    duplicate.add(planId);
    diagnostics.push({ code: "duplicate_plan_identity", planId,
      files: members.map(file => path.relative(roleDir, file).replaceAll(path.sep, "/")),
      message: "The plan identity occurs in multiple physical files; none is selected." });
  }
  const plans = [...files.values()].flatMap(entry => entry.plan && !entry.diagnostic && !duplicate.has(entry.plan.id) ? [entry.plan] : []);
  const signature = [...files].map(([file, entry]) => planFileSignature(file, entry)).join("\u001e") + JSON.stringify(diagnostics);
  // Reconciliation can read a different body while the filesystem still reports identical metadata.
  return { signature, validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
    plans: immutablePlanCatalog(plans), diagnostics };
}

async function readPlanCollectionFile(roleDir: string, file: string, previous?: PlanFileCacheEntry, force = false): Promise<PlanFileCacheEntry | undefined> {
  try {
    const stat = await fs.promises.stat(file);
    if (!force && previous && !previous.diagnostic && samePlanFileMetadata(previous, stat)) return previous;
    const text = await fs.promises.readFile(file, "utf8"), after = await fs.promises.stat(file);
    if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs || stat.ino !== after.ino) {
      const refreshed = await readPlanFileForCatalog(file);
      if (refreshed.missing) return undefined;
      if (refreshed.entry?.plan) return refreshed.entry;
      throw Object.assign(new Error("Plan file changed while reading its collection."), { code: "ESTALE" });
    }
    let plan: PlanItem | null = null;
    let historyCommitted = false;
    try {
      const raw = JSON.parse(text) as Record<string, unknown> | null;
      historyCommitted = raw?.historyCommitment !== undefined;
      plan = raw && typeof raw === "object" && !Array.isArray(raw) ? normalizePlan(raw) : null;
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    return { size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs, ino: after.ino, plan, historyCommitted,
      ...(!plan ? { diagnostic: { code: "invalid_plan_record" as const,
        file: path.relative(roleDir, file).replaceAll(path.sep, "/"),
        message: "This plan file cannot be projected; its original bytes are retained." } } : {}) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    return { ...(previous ?? { size: -1, mtimeMs: 0, plan: null }), diagnostic: {
      code: "unreadable_plan", file: path.relative(roleDir, file).replaceAll(path.sep, "/"),
      ...(previous?.plan ? { planId: previous.plan.id } : {}),
      ...(typeof code === "string" && /^E[A-Z0-9_]+$/.test(code) ? { errorCode: code } : {}),
      message: "This plan file is unreadable or changed during projection; its current value is not assumed." } };
  }
}

function uniquePlans(items: PlanItem[]): PlanItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) {
      throw new Error(`Plan storage conflict for ${item.id}: the stable plan id exists in more than one storage bucket.`);
    }
    seen.add(item.id);
    return true;
  });
}

type AsyncPlanFileCacheResult = {
  filePath: string;
  entry?: PlanFileCacheEntry;
  missing?: boolean;
  retry?: boolean;
  hookText?: HookPlanFileText;
};

type HookPlanFileText = Pick<PlanFileCacheEntry, "size" | "mtimeMs" | "ctimeMs" | "ino"> & { text: string };
type HookPlanFileRead = { previous?: HookPlanFileText };

async function readChangedPlanFile(filePath: string, retryOnTransient = true, hookRead?: HookPlanFileRead): Promise<AsyncPlanFileCacheResult> {
  try {
    const stat = await fs.promises.stat(filePath);
    const previous = hookRead?.previous;
    const cached = previous && samePlanFileMetadata(previous, stat) ? previous : undefined;
    const text = cached?.text ?? await fs.promises.readFile(filePath, "utf8");
    const after = cached ? stat : await fs.promises.stat(filePath);
    if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs || stat.ino !== after.ino) {
      return { filePath, retry: true };
    }
    let raw: Record<string, unknown> | null = null;
    try {
      raw = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (retryOnTransient) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return readChangedPlanFile(filePath, false, hookRead);
      }
    }
    let diagnostic: PlanCatalogDiagnostic | undefined;
    if (raw?.historyCommitment !== undefined) {
      const roleDir = path.dirname(path.dirname(path.dirname(path.dirname(filePath))));
      try {
        const id = canonicalLogicalPlanId(raw.id), fence = await planHistoryTransactionFenceAsync(roleDir, id);
        validatePlanHistoryCommitmentDigests(raw, await readPlanHistoryDigestsAsync(path.dirname(filePath)));
        if (await planHistoryTransactionFenceAsync(roleDir, id) !== fence) throw new Error("Plan changed during feedback transaction.");
      } catch (error) {
        diagnostic = { code: "invalid_plan_record", file: path.relative(roleDir, filePath).replaceAll(path.sep, "/"),
          ...(typeof raw.id === "string" ? { planId: raw.id } : {}), message: error instanceof Error ? error.message : String(error) };
      }
    }
    const metadata = { size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs, ino: after.ino };
    const plan = raw && !diagnostic ? normalizePlan(raw) : null;
    const historyCommitted = raw?.historyCommitment !== undefined;
    return {
      filePath,
      entry: {
        ...metadata,
        plan,
        historyCommitted,
        ...(diagnostic ? { diagnostic } : {})
      },
      ...(hookRead && plan ? { hookText: cached ?? { ...metadata, text } } : {})
    };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code === "ENOENT" ? { filePath, missing: true } : { filePath, retry: true };
  }
}

function awaitAbortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    void operation.then(
      value => {
        signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      }
    );
  });
}

async function allPlanFilesAsync(roleDir: string, signal?: AbortSignal, buckets: readonly PlanStorageBucket[] = ["active", "archive"]): Promise<string[]> {
  const storageGroups = await Promise.all(buckets.map(async (bucket) => {
    const directory = path.join(plansDir(roleDir), bucket);
    try {
      const entries = await awaitAbortable(
        fs.promises.readdir(directory, { withFileTypes: true }),
        signal
      );
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(directory, entry.name, "plan.json"))
        .sort((left, right) => left.localeCompare(right));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }));
  return storageGroups.flat().sort((left, right) => left.localeCompare(right));
}

async function readPlanFileForCatalog(filePath: string, hookRead?: HookPlanFileRead): Promise<AsyncPlanFileCacheResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await readChangedPlanFile(filePath, true, hookRead);
    if (!result.retry) return result;
    await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
  }
  return { filePath, retry: true };
}

function schedulePlanListCacheRefresh(roleDir: string): void {
  const cacheKey = planListCacheKey(roleDir);
  // Page workers consume invalidations before replying, never stale-while-revalidate.
  if (planPageWorkerRoles.has(cacheKey)) return;
  const current = planListRefreshTimers.get(cacheKey);
  if (current) clearTimeout(current);
  const timer = setTimeout(() => {
    planListRefreshTimers.delete(cacheKey);
    void refreshPlanListCacheFromDirtyFiles(roleDir);
  }, PLAN_LIST_WATCH_DEBOUNCE_MS);
  timer.unref?.();
  planListRefreshTimers.set(cacheKey, timer);
}

async function refreshPlanListCacheFromDirtyFiles(roleDir: string): Promise<void> {
  const cacheKey = planListCacheKey(roleDir);
  if (planListRefreshInFlight.has(cacheKey)) return;
  const dirtyFiles = planListDirtyFiles.get(cacheKey);
  const cachedFiles = planFileCache.get(cacheKey);
  if (dirtyFiles === undefined || !cachedFiles || !planListCache.has(cacheKey)) return;
  planListDirtyFiles.delete(cacheKey);
  planListDirtyAt.delete(cacheKey);
  planListRefreshInFlight.add(cacheKey);
  await measurePerformanceOperation(PERFORMANCE_OPERATIONS.managerPlanCatalogRefresh, async () => {
    if (dirtyFiles === null) {
      const files = await allPlanFilesAsync(roleDir);
      const results = await Promise.all(files.map((filePath) => readPlanFileForCatalog(filePath)));
      if (results.some((result) => result.retry)) {
        markPlanListCacheDirty(roleDir);
        return;
      }
      const refreshedFiles = new Map<string, PlanFileCacheEntry>();
      for (const result of results) {
        if (result.entry) refreshedFiles.set(path.resolve(result.filePath), result.entry);
      }
      planFileCache.set(cacheKey, refreshedFiles);
      const refreshed = plansFromFileCache(roleDir) ?? { signature: "", items: [] };
      planListCache.set(cacheKey, {
        signature: refreshed.signature,
        validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
        plans: immutablePlanCatalog(uniquePlans(refreshed.items))
      });
      return;
    }
    if (!dirtyFiles.size) return;
    const results = await Promise.all([...dirtyFiles].map((filePath) => readChangedPlanFile(filePath)));
    for (const result of results) {
      if (result.missing) cachedFiles.delete(result.filePath);
      else if (result.entry) cachedFiles.set(result.filePath, result.entry);
      else if (result.retry) markPlanListCacheDirty(roleDir, result.filePath);
    }
    const refreshed = plansFromFileCache(roleDir);
    if (refreshed) {
      planListCache.set(cacheKey, {
        signature: refreshed.signature,
        validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
        plans: immutablePlanCatalog(uniquePlans(refreshed.items))
      });
    }
  }).finally(() => {
    planListRefreshInFlight.delete(cacheKey);
    if (planListDirtyFiles.has(cacheKey) && !planListRefreshTimers.has(cacheKey)) {
      schedulePlanListCacheRefresh(roleDir);
    }
  });
}

function updatePlanListCacheAfterWrite(
  roleDir: string,
  destination: string,
  plan: PlanItem,
  relatedFiles: string[],
  previousCache?: {
    catalog?: PlanListCacheEntry;
    files?: Map<string, PlanFileCacheEntry>;
  }
): void {
  const cacheKey = planListCacheKey(roleDir);
  invalidatePlanReads(roleDir, plan.id);
  const cachedFiles = planFileCache.get(cacheKey) ?? previousCache?.files;
  const cachedCatalog = planListCache.get(cacheKey) ?? previousCache?.catalog;
  if (!cachedCatalog) {
    clearPlanListCache(roleDir);
    return;
  }
  if (!cachedFiles) {
    const plans = immutablePlanCatalog(uniquePlans([
      ...cachedCatalog.plans.filter((item) => item.id !== plan.id),
      structuredClone(plan)
    ]));
    planListCache.set(cacheKey, {
      signature: JSON.stringify(plans.map((item) => [item.id, item.status, item.updatedAt])),
      validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
      plans,
      ...(cachedCatalog.diagnostics?.length ? { diagnostics: cachedCatalog.diagnostics.filter(issue => !planDiagnosticAffects(roleDir, issue, plan.id)) } : {})
    });
    planListDirtyAt.delete(cacheKey);
    planListDirtyFiles.delete(cacheKey);
    return;
  }
  const resolvedFiles = [...new Set(relatedFiles.map((filePath) => path.resolve(filePath)))];
  for (const filePath of resolvedFiles) cachedFiles.delete(filePath);
  const resolvedDestination = path.resolve(destination);
  try {
    const stat = fs.statSync(resolvedDestination);
    cachedFiles.set(resolvedDestination, { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs:stat.ctimeMs, ino:stat.ino, plan });
  } catch {
    clearPlanListCache(roleDir);
    return;
  }
  planFileCache.set(cacheKey, cachedFiles);
  const refreshed = plansFromFileCache(roleDir);
  if (!refreshed) {
    clearPlanListCache(roleDir);
    return;
  }
  // Updating the derived cache after a successful target write cannot turn an
  // unrelated read-projection conflict into a post-durable mutation failure.
  planListCache.set(cacheKey, cachedCatalog.diagnostics?.length ? planCollectionProjection(roleDir, cachedFiles) : {
    signature: refreshed.signature,
    validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
    plans: immutablePlanCatalog(uniquePlans(refreshed.items))
  });
  const dirtyFiles = planListDirtyFiles.get(cacheKey);
  if (dirtyFiles instanceof Set) {
    for (const filePath of resolvedFiles) dirtyFiles.delete(filePath);
    dirtyFiles.delete(resolvedDestination);
    if (!dirtyFiles.size) {
      planListDirtyFiles.delete(cacheKey);
      planListDirtyAt.delete(cacheKey);
    }
  }
}

function ensurePlanListWatchers(roleDir: string): boolean {
  const cacheKey = planListCacheKey(roleDir);
  const directory = plansDir(roleDir);
  // fs.watch() itself is a synchronous Windows call. Never invoke it against
  // shared persona storage: an unavailable SMB server would block Manager's
  // health event loop before a Promise or timeout could run. UNC catalogs use
  // the existing async read + bounded TTL fallback instead.
  if (requiresWorkerFilesystemAccess(directory)) return false;
  if (!fs.existsSync(directory)) return false;
  let watchers = planListWatchers.get(cacheKey);
  if (!watchers) {
    watchers = new Map<string, fs.FSWatcher>();
    planListWatchers.set(cacheKey, watchers);
  }
  if (watchers.has(directory)) return true;
  try {
    const watcher = fs.watch(directory, { persistent: false, recursive: true }, (_eventType, fileName) => {
      if (planListWatchers.get(cacheKey)?.get(directory) !== watcher) return;
      if (!fs.existsSync(directory)) {
        planPageStrongInvalidations.add(cacheKey);
        watcher.close();
        watchers?.delete(directory);
        markPlanListCacheDirty(roleDir);
        return;
      }
      if (!fileName) {
        if (planPageWorkerRoles.has(cacheKey)) {
          planPageWatchEvents.set(cacheKey,[`${_eventType}:<unknown>`]);
          // An unnamed event cannot identify which file to reread, and timestamps can collide.
          planPageStrongInvalidations.add(cacheKey);
        }
        markPlanListCacheDirty(roleDir);
        return;
      }
      const relativeName = fileName.toString();
      const parts = relativeName.split(/[\\/]/);
      const bucket = parts[0]?.toLowerCase();
      if (bucket !== "active" && bucket !== "archive") return;
      const isPlanFile = parts.length === 3 && parts[2]?.toLowerCase() === "plan.json";
      const isPlanDirectory = parts.length <= 2;
      const isHistory = parts.length >= 3 && (parts[2]?.toLowerCase() === "history.jsonl" || parts[2]?.toLowerCase() === "history");
      if (isHistory && parts[1]) {
        markPlanListCacheDirty(roleDir, path.join(directory, parts[0]!, parts[1], "plan.json"));
        return;
      }
      // Recovery leases, transaction manifests and plan attachments do not
      // change the catalog. Only canonical plan files or bucket/directory
      // replacement events can invalidate a page under construction.
      if (!isPlanFile && !isPlanDirectory) return;
      if (planPageWorkerRoles.has(cacheKey)) {
        const events = planPageWatchEvents.get(cacheKey) ?? [];
        events.push(`${_eventType}:${relativeName}`);
        if (events.length > 16) events.shift();
        planPageWatchEvents.set(cacheKey,events);
      }
      if (!isPlanFile) {
        // Atomic directory replacement/deletion may not name plan.json.
        if (_eventType === "rename") {
          planPageStrongInvalidations.add(cacheKey);
          markPlanListCacheDirty(roleDir);
        }
        return;
      }
      markPlanListCacheDirty(roleDir, path.join(directory, relativeName));
    });
    watcher.unref();
    watcher.on("error", () => {
      if (planListWatchers.get(cacheKey)?.get(directory) !== watcher) return;
      planPageStrongInvalidations.add(cacheKey);
      watcher.close();
      watchers?.delete(directory);
      markPlanListCacheDirty(roleDir);
    });
    watchers.set(directory, watcher);
    return true;
  } catch {
    // Recursive watching is unavailable on this filesystem. The 500 ms TTL below is the fallback.
    return false;
  }
}

type PlanRecord = {
  filePath: string;
  plan: PlanItem;
  historyCommitted?: boolean;
  historyRaw?: Record<string, unknown>;
};

function planCandidateFiles(roleDir: string, planId: string): string[] {
  return [
    planJsonFile(roleDir, planId, "active"),
    planJsonFile(roleDir, planId, "archive")
  ];
}

function planRecordFromFile(filePath: string, planId: string): PlanRecord | null {
  const raw = readJson<Record<string, unknown>>(filePath);
  const plan = raw ? normalizePlan(raw) : null;
  return plan?.id === planId ? { filePath, plan } : null;
}

function verifyPointPlanHistory(record: PlanRecord): void {
  const files = visitPlanHistoryDirectory(path.dirname(record.filePath));
  const raw = readJson<Record<string, unknown>>(record.filePath);
  if (!raw || raw.id !== record.plan.id) throw new Error(`Plan changed during history verification: ${record.plan.id}`);
  validatePlanHistoryCommitmentDigests(raw, files);
}

async function verifyPointPlanHistoryAsync(record: PlanRecord, signal?: AbortSignal): Promise<void> {
  const files = await readPlanHistoryDigestsAsync(path.dirname(record.filePath), signal);
  const raw = record.historyRaw ?? JSON.parse(await fs.promises.readFile(record.filePath, { encoding: "utf8", signal })) as Record<string, unknown>;
  if (raw.id !== record.plan.id) throw new Error(`Plan changed during history verification: ${record.plan.id}`);
  validatePlanHistoryCommitmentDigests(raw, files);
}

function findPlanRecord(roleDir: string, planId: string): PlanRecord | null {
  // The repository owns canonical identity, bucket/case/NFC collisions and legacy admission.
  // A point lookup must not read every other plan's JSON again under its mutation lease.
  const location = resolveCanonicalPlanStorageLocation(roleDir, planId);
  return location ? planRecordFromFile(location.planFile, planId) : null;
}

const publishedPlanPackageRecovery = new Map<string, PlanPackageRecoverySnapshot>();

export function publishRolePlanPackageRecoverySnapshot(roleDir: string, snapshot: PlanPackageRecoverySnapshot): void {
  publishedPlanPackageRecovery.set(planListCacheKey(roleDir), immutablePublication(snapshot));
}

export function publishedRolePlanPackageRecoverySnapshot(roleDir: string): PlanPackageRecoverySnapshot | undefined {
  return publishedPlanPackageRecovery.get(planListCacheKey(roleDir));
}

function readablePlanCatalog(roleDir: string, plans: PlanItem[], collection = false): PlanItem[] {
  const diagnostics = planListCache.get(planListCacheKey(roleDir))?.diagnostics;
  const readable = diagnostics?.length ? plans.filter(plan => !diagnostics.some(issue => planDiagnosticAffects(roleDir, issue, plan.id))) : plans;
  const recovery = publishedRolePlanPackageRecoverySnapshot(roleDir);
  if (!recovery) return readable;
  if (!collection && recovery.unknown.length) assertPlanStoragePackageRecoverySnapshot({ conflicts: [], unknown: recovery.unknown });
  if (!recovery.conflicts.length) return readable;
  const blocked = new Set(recovery.conflicts.map(item => item.planId));
  return Object.freeze(readable.filter(plan => !blocked.has(plan.id))) as PlanItem[];
}

export function listPlans(roleDir: string): PlanItem[] {
  const cacheKey = planListCacheKey(roleDir);
  const cached = planListCache.get(cacheKey);
  if (cached) return readablePlanCatalog(roleDir, cached.plans);
  throw new RoleKnowledgeCacheUnavailableError(roleDir);
}

/**
 * Authoritative synchronous storage scan for a bounded child/startup worker.
 * Manager request and event paths must use listPlans()/publishedRolePlans()
 * and treat RoleKnowledgeCacheUnavailableError as an explicit cold state.
 */
export function readPlansFromStorageInWorker(roleDir: string): PlanItem[] {
  const cacheKey = planListCacheKey(roleDir);
  const now = Date.now();
  try {
    publishRolePlanPackageRecoverySnapshot(roleDir, capturePlanStoragePackageRecoveryConflicts(roleDir));
    readablePlanCatalog(roleDir, []);
    const files = allPlanFiles(roleDir);
    const { signature, items } = readPlansWithFileCache(roleDir, files);
    const previous = planListCache.get(cacheKey);
    const plans = previous?.signature === signature ? previous.plans : immutablePlanCatalog(uniquePlans(items));
    const diagnostics = [...(planFileCache.get(cacheKey)?.values() ?? [])].flatMap(entry => entry.diagnostic ? [entry.diagnostic] : []);
    planListCache.set(cacheKey, { signature, validUntil: now + PLAN_LIST_CACHE_TTL_MS, plans, ...(diagnostics.length ? { diagnostics } : {}) });
    planListDirtyAt.delete(cacheKey);
    planListDirtyFiles.delete(cacheKey);
    return readablePlanCatalog(roleDir, plans);
  } catch (error) {
    clearPlanListCache(roleDir);
    throw error;
  }
}

function isPlanCheckpointEntry(value: unknown): value is PlanFileCacheEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<PlanFileCacheEntry>;
  // Older checkpoints do not record whether the physical plan carries a commitment.
  if (typeof entry.historyCommitted !== "boolean") return false;
  // A prior process cannot certify current shard bytes from plan.json metadata alone.
  if (entry.historyCommitted) return false;
  if (!Number.isSafeInteger(entry.size) || entry.size! < 0
    || !Number.isFinite(entry.mtimeMs) || !Number.isFinite(entry.ctimeMs)
    || !Number.isFinite(entry.ino) || !entry.ino || !entry.ctimeMs || !entry.plan) return false;
  // Re-normalization validates the complete current schema, not a summary DTO.
  // Reject rather than silently repairing obsolete checkpoint content.
  const normalized = normalizePlan(entry.plan);
  if (JSON.stringify(normalized) !== JSON.stringify(entry.plan)) return false;
  entry.plan = normalized;
  return true;
}

const planPageReconcileTimings = new Map<string, Record<string, number>>();
async function reconcilePlanPageFiles(roleDir: string, forceReadPaths: ReadonlySet<string> = new Set(), restoreCheckpoint = false, forceAll = false): Promise<void> {
  const started = performance.now(), key = planListCacheKey(roleDir);
  // Enumerating the namespace is an operation-wide failure, distinct from one unreadable row.
  const files = (await allPlanFilesAsync(roleDir)).map(file => path.resolve(file)).sort();
  const previousFiles = planFileCache.get(key)
    ?? (restoreCheckpoint ? await loadPlanPageCheckpoint(roleDir, isPlanCheckpointEntry) : undefined);
  const nextFiles = new Map<string, PlanFileCacheEntry>();
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(16, files.length) }, async () => {
    while (cursor < files.length) {
      const file = files[cursor++]!;
      const entry = await readPlanCollectionFile(roleDir, file, previousFiles?.get(file), forceAll || forceReadPaths.has(file));
      if (entry) nextFiles.set(file, entry);
    }
  }));
  // Hydration completion order is not catalog order.
  const ordered = new Map(files.flatMap(file => nextFiles.has(file) ? [[file, nextFiles.get(file)!] as const] : []));
  const catalog = planCollectionProjection(roleDir, ordered);
  planFileCache.set(key, ordered); planListCache.set(key, catalog);
  planPageReconcileTimings.set(key, { scanMs: performance.now() - started });
}


const planPageWorkerRoles = new Set<string>();
const planPageWorkerState = new Map<string, { epoch: string; revision: number; checkedAt: number }>();
const planPageReadReasons = new Map<string, string[]>();
const planPageWatchEvents = new Map<string,string[]>();
const planPageStrongInvalidations = new Set<string>();
/** Read-only diagnostics for isolated performance acceptance. */
export function planPageReadDiagnostics(roleDir: string): { reasons: string[]; revision?: number; checkedAt?: number; reconciliation?:Record<string,number>; watchEvents:string[] } {
  const key = planListCacheKey(roleDir);
  const state = planPageWorkerState.get(key);
  return { reasons: [...(planPageReadReasons.get(key) ?? [])], revision: state?.revision, checkedAt: state?.checkedAt, reconciliation:planPageReconcileTimings.get(key), watchEvents:[...(planPageWatchEvents.get(key)??[])] };
}

/** Runs on the same serial reader after this role's last page or hint. */
export function releasePlanPageCatalogInWorker(roleDir: string): void {
  const key = planListCacheKey(roleDir);
  clearPlanListCache(roleDir);
  planListGeneration.delete(key);
  planPageWorkerRoles.delete(key);
  planPageWorkerState.delete(key);
  planPageReadReasons.delete(key);
  planPageWatchEvents.delete(key);
  planPageStrongInvalidations.delete(key);
  planPageReconcileTimings.delete(key);
  publishedPlanPackageRecovery.delete(key);
}

/** Resident read-worker only. Managed commit fences are consumed before reply. */
export async function readPlanPageCatalogInWorker(roleDir: string, fence: PlanReadFence, authoritative = false, attempt = 0): Promise<PlanItem[]> {
  publishRolePlanPackageRecoverySnapshot(roleDir, await capturePlanStoragePackageRecoveryConflictsAsync(roleDir));
  const key = planListCacheKey(roleDir);
  planPageWorkerRoles.add(key);
  const watchBacked = ensurePlanListWatchers(roleDir);
  // Drain queued native watch callbacks. Managed fences and watcher changes
  // drive refresh; watcher failure, restart and explicit refresh reconcile sources.
  await new Promise<void>(resolve => setImmediate(resolve));
  const previous = planPageWorkerState.get(key);
  const cached = planListCache.get(key);
  const reasons = [
    authoritative && "authoritative", !watchBacked && "watch-unavailable", !cached && "catalog-cold", !previous && "worker-cold",
    previous && previous.epoch !== fence.epoch && "epoch-changed",
    previous && previous.revision > fence.revision && "older-fence",
    previous && previous.revision < fence.fullRevision && "fence-gap",
    cached?.diagnostics?.some(issue => issue.code === "unreadable_plan") && "row-unreadable",
    planListDirtyFiles.get(key) === null && "unknown-watch-change"
  ].filter((reason): reason is string => typeof reason === "string");
  planPageReadReasons.set(key,reasons);
  const full = reasons.length > 0;
  try {
    if (full) {
      // Recovery reconciles metadata without discarding unchanged JSON.
      // Explicit refresh, strong invalidation or a fence gap rehydrates bodies.
      // Silent external changes without a watcher notification require explicit
      // refresh or restart, matching the watcher-backed incremental contract.
      const forceAll = authoritative || planPageStrongInvalidations.has(key)
        || Boolean(previous && (previous.epoch !== fence.epoch || previous.revision < fence.fullRevision));
      const forceReadPaths = new Set(planListDirtyFiles.get(key) ?? []);
      for (const change of fence.changes) if (change.revision > (previous?.revision ?? -1)) {
        for (const file of planCandidateFiles(roleDir, change.planId)) forceReadPaths.add(path.resolve(file));
      }
      const restoreCheckpoint = !previous && !authoritative && watchBacked && !planPageStrongInvalidations.has(key);
      planPageStrongInvalidations.delete(key);
      planListDirtyFiles.delete(key);
      planListDirtyAt.delete(key);
      await reconcilePlanPageFiles(roleDir, forceReadPaths, restoreCheckpoint, forceAll);
    } else {
      const dirty = new Set(planListDirtyFiles.get(key) ?? []);
      for (const change of fence.changes) if (change.revision > (previous?.revision ?? -1)) {
        for (const file of planCandidateFiles(roleDir, change.planId)) dirty.add(path.resolve(file));
      }
      if (dirty.size) {
        const previousFiles = planFileCache.get(key);
        const files = previousFiles ? new Map(previousFiles) : undefined;
        if (!files) return await readPlanPageCatalogInWorker(roleDir, fence, true);
        // Clear only the batch being read; callbacks arriving during async reads
        // remain queued for the subsequent request rather than being discarded.
        planListDirtyFiles.delete(key);
        planListDirtyAt.delete(key);
        for (const filePath of dirty) {
          if (path.basename(filePath) !== "plan.json" && !files.has(filePath)) {
            return await readPlanPageCatalogInWorker(roleDir, fence, true);
          }
          const entry = await readPlanCollectionFile(roleDir, filePath, files.get(filePath), true);
          if (entry) files.set(filePath, entry); else files.delete(filePath);
        }
        const catalog = planCollectionProjection(roleDir, files);
        planFileCache.set(key, files); planListCache.set(key, catalog);
      }
    }
    planPageWorkerState.set(key, { epoch: fence.epoch, revision: fence.revision, checkedAt: full ? Date.now() : previous!.checkedAt });
    await new Promise<void>(resolve => setImmediate(resolve));
    if (planListDirtyFiles.has(key)) {
      if (attempt >= 2) throw new Error("PLAN_CATALOG_REFRESH_UNAVAILABLE");
      return await readPlanPageCatalogInWorker(roleDir, fence, false, attempt + 1);
    }
    if (!previous && !readPlanCatalogDiagnostics(roleDir).length) {
      // Cold preparation owns checkpoint publication. Hot requests never rewrite
      // the entire projection; restart always reconciles source metadata.
      try { await savePlanPageCheckpoint(roleDir, planFileCache.get(key)!); }
      catch { planPageReadReasons.set(key, [...reasons, "checkpoint-write-failed"]); }
      if (planListDirtyFiles.has(key)) {
        if (attempt >= 2) throw new Error("PLAN_CATALOG_REFRESH_UNAVAILABLE");
        return await readPlanPageCatalogInWorker(roleDir, fence, false, attempt + 1);
      }
    }
    return readablePlanCatalog(roleDir, planListCache.get(key)!.plans, true);
  } catch (error) {
    planPageWorkerState.delete(key);
    // A whole query failure keeps the last published view but invalidates hint completeness.
    if (!cached) clearPlanListCache(roleDir);
    markPlanListCacheDirty(roleDir);
    throw error;
  }
}

export async function listPlansAsync(
  roleDir: string,
  options: { watch?: boolean } = {}
): Promise<PlanItem[]> {
  publishRolePlanPackageRecoverySnapshot(roleDir, await capturePlanStoragePackageRecoveryConflictsAsync(roleDir));
  readablePlanCatalog(roleDir, []);
  const cacheKey = planListCacheKey(roleDir);
  const cached = planListCache.get(cacheKey);
  const watchBacked = options.watch !== false && ensurePlanListWatchers(roleDir);
  const dirtyAt = planListDirtyAt.get(cacheKey);
  if (cached && watchBacked && dirtyAt === undefined) {
    recordPerformanceOperation(PERFORMANCE_OPERATIONS.managerPlanCatalogCacheHit, 0);
    return readablePlanCatalog(roleDir, cached.plans);
  }
  if (cached && watchBacked && dirtyAt !== undefined) {
    if (!planListRefreshTimers.has(cacheKey)) schedulePlanListCacheRefresh(roleDir);
    recordPerformanceOperation(PERFORMANCE_OPERATIONS.managerPlanCatalogCacheHit, 0);
    return readablePlanCatalog(roleDir, cached.plans);
  }
  if (cached && !watchBacked && cached.validUntil > Date.now()) {
    recordPerformanceOperation(PERFORMANCE_OPERATIONS.managerPlanCatalogCacheHit, 0);
    return readablePlanCatalog(roleDir, cached.plans);
  }

  const existingLoad = planListLoadInFlight.get(cacheKey);
  if (existingLoad) return existingLoad;
  let load!: Promise<PlanItem[]>;
  load = measurePerformanceOperation(PERFORMANCE_OPERATIONS.managerPlanCatalogColdLoad, async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const generation = planListGeneration.get(cacheKey) ?? 0;
      const loadStartedAt = Date.now();
      const files = await allPlanFilesAsync(roleDir);
      const results = await Promise.all(files.map((filePath) => readPlanFileForCatalog(filePath)));
      const retry = results.find((result) => result.retry);
      if (retry || generation !== (planListGeneration.get(cacheKey) ?? 0)) continue;
      const cachedFiles = new Map<string, PlanFileCacheEntry>();
      for (const result of results) {
        if (result.entry) cachedFiles.set(path.resolve(result.filePath), result.entry);
      }
      planFileCache.set(cacheKey, cachedFiles);
      const refreshed = plansFromFileCache(roleDir) ?? { signature: "", items: [] };
      const plans = immutablePlanCatalog(uniquePlans(refreshed.items));
      planListCache.set(cacheKey, {
        signature: refreshed.signature,
        validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
        plans
      });
      const changedDuringLoad = (planListDirtyAt.get(cacheKey) ?? 0) > loadStartedAt;
      if (changedDuringLoad) {
        if (planListDirtyFiles.get(cacheKey) instanceof Set && !planListRefreshTimers.has(cacheKey)) {
          schedulePlanListCacheRefresh(roleDir);
        }
      } else {
        planListDirtyAt.delete(cacheKey);
        planListDirtyFiles.delete(cacheKey);
      }
      return readablePlanCatalog(roleDir, plans);
    }
    throw new Error("Plan catalog kept changing while loading; retry shortly.");
  }).catch((error) => {
    if (!cached) clearPlanListCache(roleDir);
    throw error;
  }).finally(() => {
    if (planListLoadInFlight.get(cacheKey) === load) planListLoadInFlight.delete(cacheKey);
  });
  planListLoadInFlight.set(cacheKey, load);
  return load;
}

export function getPlan(roleDir: string, planId: string): PlanItem | null {
  const canonicalPlanId = canonicalLogicalPlanId(planId);
  const recovery = publishedRolePlanPackageRecoverySnapshot(roleDir);
  if (recovery) assertPlanStoragePackageRecoverySnapshot(recovery, canonicalPlanId);
  const cacheKey = planListCacheKey(roleDir);
  const cached = planListCache.get(cacheKey);
  const dirtyFiles = planListDirtyFiles.get(cacheKey);
  if (cached && dirtyFiles !== null) {
    const candidateFiles = planCandidateFiles(roleDir, canonicalPlanId).map((filePath) => path.resolve(filePath));
    const targetIsDirty = (dirtyFiles instanceof Set && candidateFiles.some((filePath) => dirtyFiles.has(filePath)))
      || cached.diagnostics?.some(issue => planDiagnosticAffects(roleDir, issue, canonicalPlanId));
    if (!targetIsDirty) {
      const cachedPlan = cached.plans.find((plan) => plan.id === canonicalPlanId);
      if (cachedPlan) return cachedPlan;
    }
  }
  const before = planHistoryTransactionFence(roleDir, canonicalPlanId);
  assertPlanStoragePackageRecoveryReady(roleDir, canonicalPlanId);
  const record = findPlanRecord(roleDir, canonicalPlanId);
  if (record) verifyPointPlanHistory(record);
  if (planHistoryTransactionFence(roleDir, canonicalPlanId) !== before) throw new Error("Plan changed during feedback transaction.");
  return record?.plan ?? null;
}

const PLAN_BY_ID_ASYNC_READ_CONCURRENCY = 32;

async function readPlanRecordAsync(
  filePath: string,
  planId: string,
  signal?: AbortSignal
): Promise<PlanRecord | null> {
  signal?.throwIfAborted();
  let text: string;
  try {
    text = await fs.promises.readFile(filePath, { encoding: "utf8", signal });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  signal?.throwIfAborted();
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const plan = normalizePlan(raw);
    return plan?.id === planId ? { filePath, plan, historyCommitted: raw.historyCommitment !== undefined, historyRaw: raw } : null;
  } catch {
    return null;
  }
}

export type PlanPointCandidateHint = { token: string; paths: string[] };
const planPointCandidates = new WeakMap<readonly PlanItem[], {
  token: string; index: ReadonlyMap<string, readonly string[]>;
}>();

/** Memory-only evidence from this worker's complete, clean physical page inventory. */
export function readPlanPointCandidateHint(roleDir: string, planId: string, fence: PlanReadFence): PlanPointCandidateHint | undefined {
  const key = planListCacheKey(roleDir), state = planPageWorkerState.get(key);
  const catalog = planListCache.get(key), files = planFileCache.get(key);
  if (!state || state.epoch !== fence.epoch || state.revision !== fence.revision
    || state.revision < fence.fullRevision || !catalog || !files || readPlanCatalogDiagnostics(roleDir).length > 0
    || !planListWatchers.get(key)?.has(plansDir(roleDir))
    || planListDirtyFiles.has(key) || planListDirtyAt.has(key) || planPageStrongInvalidations.has(key)) return undefined;
  let snapshot = planPointCandidates.get(catalog.plans);
  if (!snapshot) {
    const index = new Map<string, string[]>();
    for (const [file, entry] of files) {
      if (!entry.plan) continue;
      const paths = index.get(entry.plan.id) ?? [];
      paths.push(file);
      index.set(entry.plan.id, paths);
    }
    snapshot = { token: randomUUID(), index };
    planPointCandidates.set(catalog.plans, snapshot);
  }
  return { token: snapshot.token, paths: [...(snapshot.index.get(planId) ?? [])] };
}

export function validatePlanPointCandidateHint(roleDir: string, planId: string, fence: PlanReadFence, token: string): boolean {
  return readPlanPointCandidateHint(roleDir, planId, fence)?.token === token;
}

/**
 * Reads one plan without synchronous filesystem work. Recovery workers use
 * this path so a slow UNC role root remains cancellable and cannot pin an
 * event loop while resolving feedback ledgers back to their owning plans.
 */
export async function getPlanAsync(
  roleDir: string,
  planId: string,
  options: { signal?: AbortSignal; candidateFiles?: readonly string[]; onHintRejected?: () => void } = {}
): Promise<PlanItem | null> {
  const canonicalPlanId = canonicalLogicalPlanId(planId);
  const { signal } = options;
  const before = await planHistoryTransactionFenceAsync(roleDir, canonicalPlanId, signal);
  signal?.throwIfAborted();
  await awaitAbortable(assertPlanStoragePackageRecoveryReadyAsync(roleDir, canonicalPlanId, signal), signal);
  const hint = options.candidateFiles;
  if (hint) {
    // Only the advisory path yields; direct/transaction reads retain their original path.
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const canonicalCandidates = planCandidateFiles(roleDir, canonicalPlanId);
  const canonicalSet = new Set(canonicalCandidates.map(file => path.resolve(file)));
  const candidates = hint ?? canonicalCandidates;
  const matches: PlanRecord[] = [];
  const candidateRecords = await Promise.all(
    candidates.map(async filePath => {
      // Original noncanonical lookup accepts only a physical raw identity match.
      if (hint && !canonicalSet.has(path.resolve(filePath))
        && await readPlanIdentityAsync(filePath, signal) !== canonicalPlanId) return null;
      return readPlanRecordAsync(filePath, canonicalPlanId, signal);
    })
  );
  matches.push(...candidateRecords.filter((record): record is PlanRecord => record !== null));

  if (hint && candidateRecords.some(record => record === null)) {
    options.onHintRejected?.();
    return getPlanAsync(roleDir, canonicalPlanId, { signal });
  }
  const candidateSet = new Set(candidates.map(filePath => path.resolve(filePath)));
  const fallbackFiles = hint ? [] : (await allPlanFilesAsync(roleDir, signal))
    .filter(filePath => !candidateSet.has(path.resolve(filePath)));
  signal?.throwIfAborted();
  for (let offset = 0; offset < fallbackFiles.length; offset += PLAN_BY_ID_ASYNC_READ_CONCURRENCY) {
    const records = await Promise.all(
      fallbackFiles
        .slice(offset, offset + PLAN_BY_ID_ASYNC_READ_CONCURRENCY)
        .map(async filePath => await readPlanIdentityAsync(filePath, signal) === canonicalPlanId
          ? readPlanRecordAsync(filePath, canonicalPlanId, signal)
          : null)
    );
    matches.push(...records.filter((record): record is PlanRecord => record !== null));
    signal?.throwIfAborted();
  }
  if (matches.length > 1) {
    throw new Error(`Plan storage conflict for ${canonicalPlanId}: the stable plan id exists in more than one storage bucket.`);
  }
  if (matches[0]?.historyCommitted) await verifyPointPlanHistoryAsync(matches[0], signal);
  if (await planHistoryTransactionFenceAsync(roleDir, canonicalPlanId, signal) !== before) throw new Error("Plan changed during feedback transaction.");
  return matches[0]?.plan ?? null;
}

type MemoryCatalogItem = RecentMemoryItem | ConsolidatedMemoryItem;
type MemoryCatalogIssue = { file: string; message: string };
type MemoryCatalogCacheEntry = { validUntil: number; items: MemoryCatalogItem[]; issues?: MemoryCatalogIssue[]; invalidated?: boolean };
const MEMORY_CATALOG_CACHE_TTL_MS = 500;
const memoryCatalogCache = new Map<string, MemoryCatalogCacheEntry>();
const physicalMemoryFiles = new Map<string, Map<string, {
  size: number; mtimeMs: number; ctimeMs: number; ino: number; raw: Record<string, unknown> | null;
}>>();
const memoryCatalogWatchers = new Map<string, fs.FSWatcher>();
const roleKnowledgeCatalogMetadataCache = new Map<string, {
  skills: RoleSkillItem[];
  limits: RoleKnowledgeWriteLimits;
  contextInjection: RoleContextInjectionPolicy;
  planWorkflow: PersonaPlanWorkflow;
}>();

function memoryCatalogDirectory(roleDir: string, kind: "recent" | "consolidated"): string {
  return path.resolve(memoryDir(roleDir), kind);
}

function invalidateMemoryCatalog(directory: string): void {
  const cacheKey = path.resolve(directory);
  const previous = memoryCatalogCache.get(cacheKey);
  if (previous) memoryCatalogCache.set(cacheKey, { ...previous, validUntil: 0, invalidated: true });
  recentMemoryConsolidationProjectionCache.delete(cacheKey);
}

function ensureMemoryCatalogWatcher(directory: string): boolean {
  const cacheKey = path.resolve(directory);
  if (memoryCatalogWatchers.has(cacheKey)) return true;
  // See ensurePlanListWatchers(): UNC storage is refreshed in worker-backed
  // reads and must never be passed to a synchronous fs.watch() call here.
  if (requiresWorkerFilesystemAccess(directory)) return false;
  if (!fs.existsSync(cacheKey)) return false;
  try {
    const watcher = fs.watch(cacheKey, { persistent: false }, (_eventType, fileName) => {
      if (!fs.existsSync(cacheKey)) {
        watcher.close();
        memoryCatalogWatchers.delete(cacheKey);
        invalidateMemoryCatalog(cacheKey);
        return;
      }
      if (fileName && !/\.(?:json|md)$/i.test(fileName.toString())) return;
      invalidateMemoryCatalog(cacheKey);
    });
    watcher.unref();
    watcher.on("error", () => {
      watcher.close();
      memoryCatalogWatchers.delete(cacheKey);
      invalidateMemoryCatalog(cacheKey);
    });
    memoryCatalogWatchers.set(cacheKey, watcher);
    return true;
  } catch {
    return false;
  }
}

function listMemoryCatalog<T extends MemoryCatalogItem>(
  directory: string,
  normalize: (raw: Record<string, unknown>, fallbackId: string) => T | null
): T[] {
  const cacheKey = path.resolve(directory);
  const cached = memoryCatalogCache.get(cacheKey);
  const watchBacked = ensureMemoryCatalogWatcher(cacheKey);
  if (cached && (watchBacked && !cached.invalidated || cached.validUntil > Date.now())) return cached.items as T[];
  const items: T[] = [];
  const issues: MemoryCatalogIssue[] = [];
  const seen = new Set<string>();
  let names: string[];
  try {
    const entries = fs.readdirSync(cacheKey, { withFileTypes: true });
    const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
    names = [...files.filter(name => name.endsWith('.md')), ...files.filter(name => name.endsWith('.json'))];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') names = [];
    else {
      const code = (error as NodeJS.ErrnoException).code;
      const issues = [{ file: '.', message: typeof code === 'string' ? code : 'directory_unreadable' }];
      const retained = cached?.items ?? [];
      memoryCatalogCache.set(cacheKey, { items: retained, issues, validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS, invalidated: true });
      return retained as T[];
    }
  }
  for (const name of names) {
    const file = path.join(cacheKey, name);
    try {
      const markdown = file.toLowerCase().endsWith(".md");
      const raw = markdown ? parseMemoryMarkdown(file) : readJson<Record<string, unknown>>(file);
      const item = raw ? normalize(raw, path.basename(file, path.extname(file))) : null;
      if (!item) { issues.push({ file: path.basename(file), message: "invalid_record" }); continue; }
      if (seen.has(item.id)) continue;
      seen.add(item.id); items.push(item);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      issues.push({ file: path.basename(file), message: typeof code === "string" && /^E[A-Z0-9_]+$/.test(code) ? code : "unreadable_or_invalid" });
    }
  }
  memoryCatalogCache.set(cacheKey, { validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS, items, issues });
  return items;
}

/** Diagnostics of the same published synchronous read; never rescans storage. */
export function readRoleMemoryCatalogDiagnostics(roleDir: string): Array<MemoryCatalogIssue & { kind: "recent" | "consolidated" }> {
  return (["recent", "consolidated"] as const).flatMap(kind => (memoryCatalogCache.get(memoryCatalogDirectory(roleDir, kind))?.issues ?? []).map(issue => ({ ...issue, kind })));
}

async function readMemoryCatalogAsync<T extends MemoryCatalogItem>(
  directory: string, normalize: (raw: Record<string, unknown>, fallbackId: string) => T | null,
  issues?: Array<{ file: string; message: string }>
): Promise<T[]> {
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
  const names = [...files.filter(name => /\.md$/i.test(name)), ...files.filter(name => /\.json$/i.test(name))];
  const cachedFiles = physicalMemoryFiles.get(directory) ?? new Map();
  physicalMemoryFiles.set(directory, cachedFiles);
  const current = new Set(names);
  for (const name of cachedFiles.keys()) if (!current.has(name)) cachedFiles.delete(name);
  const values: Array<T | null> = new Array(names.length).fill(null);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
    while (cursor < names.length) {
      const index = cursor++;
      const name = names[index];
      try {
        const file = path.join(directory, name);
        const before = await fs.promises.stat(file);
        let cached = cachedFiles.get(name);
        if (!cached || !samePlanFileMetadata(cached, before)) {
          const source = await fs.promises.readFile(file, "utf8");
          const after = await fs.promises.stat(file);
          if (before.size !== after.size || before.mtimeMs !== after.mtimeMs
            || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino) {
            throw new Error("Memory changed while reading its context index.");
          }
          const raw = /\.md$/i.test(name) ? parseMemoryMarkdownSource(source) : JSON.parse(source) as Record<string, unknown>;
          cached = { size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs, ino: after.ino, raw };
          cachedFiles.set(name, cached);
        }
        const raw = cached.raw;
        values[index] = raw ? normalize(raw, path.basename(name, path.extname(name))) : null;
        if (!values[index]) issues?.push({ file: name, message: "invalid_record" });
      } catch (error) {
        cachedFiles.delete(name);
        const code = (error as NodeJS.ErrnoException)?.code;
        issues?.push({ file: name, message: error instanceof SyntaxError ? "invalid_json"
          : typeof code === "string" && /^E[A-Z0-9_]+$/.test(code) ? code : "unreadable_or_changed" });
      }
    }
  }));
  const seen = new Set<string>();
  return values.filter((item): item is T => {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id); return true;
  });
}

export type RecentMemoryCatalogRead = {
  memories: Pick<RecentMemoryItem, "id" | "title" | "focus" | "updatedAt" | "consolidatedAt">[];
  issues: Array<{ file: string; message: string }>;
};

/** Companion reads only its memory dependency; plan recovery cannot gate this worker task. */
export async function readRecentMemoryCatalogInWorker(roleDir: string): Promise<RecentMemoryCatalogRead> {
  const issues: RecentMemoryCatalogRead["issues"] = [];
  const memories = await readMemoryCatalogAsync(memoryCatalogDirectory(roleDir, "recent"), normalizeRecentMemory, issues);
  return { memories: memories.filter(memory => !memory.consolidatedAt)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
    .slice(0, 3).map(({ id, title, focus, updatedAt }) => ({ id, title, focus, updatedAt })), issues };
}

/** One physical memory read supplies context, page rows and counts. */
export type RoleMemoryCatalogs = {
  roleDir: string;
  recent: RecentMemoryItem[]; consolidated: ConsolidatedMemoryItem[]; counts: ReturnType<typeof roleMemoryCounts>;
};

/** Fresh read-worker catalogs shared by page rows and counts; no second synchronous scan. */
export async function readRoleMemoryCatalogsInWorker(roleDir: string): Promise<RoleMemoryCatalogs> {
  const [recent, consolidated] = await Promise.all([
    readMemoryCatalogAsync(memoryCatalogDirectory(roleDir, "recent"), normalizeRecentMemory),
    readMemoryCatalogAsync(memoryCatalogDirectory(roleDir, "consolidated"), normalizeConsolidatedMemory)
  ]);
  let runs: fs.Dirent[];
  try { runs = await fs.promises.readdir(path.join(memoryDir(roleDir), "consolidation-runs"), { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; runs = []; }
  return { roleDir: path.resolve(roleDir), recent, consolidated, counts: {
    recent: recent.filter(item => !item.consolidatedAt).length,
    archived: recent.filter(item => Boolean(item.consolidatedAt)).length,
    consolidated: consolidated.length,
    consolidationRuns: runs.filter(entry => entry.isFile() && entry.name.endsWith(".json")).length
  } };
}

/** Bounded read-worker entry; never used on a Manager request event loop. */
export function readKnowledgeSearchFileInWorker(filePath: string, kind: KnowledgeKind): KnowledgeChange {
  const raw = kind !== "plan" && filePath.toLowerCase().endsWith(".md")
    ? parseMemoryMarkdown(filePath) : JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  if (!raw) throw new Error("Knowledge file is incomplete or invalid");
  const fallback = path.basename(filePath, path.extname(filePath));
  const item = kind === "plan" ? normalizePlan(raw)
    : kind === "recent" ? normalizeRecentMemory(raw, fallback) : normalizeConsolidatedMemory(raw, fallback);
  if (!item) throw new Error("Knowledge file is incomplete or invalid");
  return { kind, item };
}

/** A point result updates a published projection, but never warms an incomplete catalog. */
export function publishCommittedRoleMemory(roleDir: string, rawMemory: RecentMemoryItem): Readonly<RecentMemoryItem> {
  const memory = immutablePublication(rawMemory);
  const key = memoryCatalogDirectory(roleDir, "recent");
  const cached = memoryCatalogCache.get(key);
  if (cached) {
    const found = cached.items.some(item => item.id === memory.id);
    memoryCatalogCache.set(key, { ...cached, validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS,
      items: found ? cached.items.map(item => item.id === memory.id ? memory : item) : [...cached.items, memory] });
    recentMemoryConsolidationProjectionCache.delete(key);
  }
  publishKnowledgeChange(roleDir, { kind: "recent", item: memory });
  return memory;
}

function memoryCatalogPathIdentity(filePath: string): string {
  return memoryStorageCaseFold(path.resolve(filePath));
}

function memoryCatalogFallback(directory: string): string {
  return path.basename(directory).toLocaleLowerCase("en-US") === "consolidated"
    ? "consolidated-memory"
    : "memory";
}

function memoryCatalogRaw(filePath: string): Record<string, unknown> | null {
  return filePath.toLocaleLowerCase("en-US").endsWith(".md")
    ? parseMemoryMarkdown(filePath)
    : readJson<Record<string, unknown>>(filePath);
}

function memoryCatalogStorageFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:md|json)$/i.test(entry.name))
    .map(entry => path.join(directory, entry.name))
    .sort();
}

function assertMemoryCatalogWriteAvailable(
  filePath: string,
  value: RecentMemoryItem | ConsolidatedMemoryItem,
  allowExistingLogicalId: boolean
): void {
  const directory = path.resolve(path.dirname(filePath));
  const fallback = memoryCatalogFallback(directory);
  const desiredId = String(value.id);
  const desiredKey = memoryStorageCollisionKey(desiredId, fallback);
  const targetIdentity = memoryCatalogPathIdentity(filePath);

  for (const existingPath of memoryCatalogStorageFiles(directory)) {
    const raw = memoryCatalogRaw(existingPath);
    const sameTarget = memoryCatalogPathIdentity(existingPath) === targetIdentity;
    if (!raw && sameTarget) {
      throw new Error(
        `Memory storage target already exists but its logical id cannot be verified: ${JSON.stringify(desiredId)}`
      );
    }
    const fallbackId = path.basename(existingPath, path.extname(existingPath));
    const existingId = raw && raw.id ? String(raw.id) : fallbackId;
    const existingKey = memoryStorageCollisionKey(existingId, fallback);
    if ((sameTarget || existingKey === desiredKey) && existingId !== desiredId) {
      throw new Error(
        `Memory storage key already exists for a different logical id: requested=${JSON.stringify(desiredId)}; existing=${JSON.stringify(existingId)}.`
      );
    }
    if (existingId === desiredId && !allowExistingLogicalId) {
      throw new Error(`Memory already exists: ${JSON.stringify(desiredId)}`);
    }
  }
}

function writeMemoryCatalog(
  filePath: string,
  value: RecentMemoryItem | ConsolidatedMemoryItem,
  allowExistingLogicalId = true,
  checkpoint?: () => void
): void {
  assertMemoryCatalogWriteAvailable(filePath, value, allowExistingLogicalId);
  try {
    checkpoint?.();
    writeMemoryMarkdown(filePath, value);
    checkpoint?.();
  } finally {
    invalidateMemoryCatalog(path.dirname(filePath));
  }
}

type MemoryCatalogWrite = {
  filePath: string;
  value: RecentMemoryItem | ConsolidatedMemoryItem;
  /** Consolidated outputs are immutable after their first atomic publication. */
  existingLogicalIdPolicy?: "update" | "idempotent_only";
};

type MemoryCatalogBatchOptions = Readonly<{
  /** Deterministic fault boundary used only by the exported recovery regression helper. */
  failAfterPublishedEntries?: number;
  /** Synchronous lease/fence proof immediately before and after every publication. */
  checkpoint?: () => void;
}>;

function normalizedMemoryCatalogItem(
  directory: string,
  raw: Record<string, unknown>,
  fallbackId: string
): MemoryCatalogItem | null {
  return path.basename(directory).toLocaleLowerCase("en-US") === "consolidated"
    ? normalizeConsolidatedMemory(raw, fallbackId)
    : normalizeRecentMemory(raw, fallbackId);
}

function matchingStoredMemoryItems(
  directory: string,
  logicalId: string
): Array<{ filePath: string; value: MemoryCatalogItem }> {
  return memoryCatalogStorageFiles(directory).flatMap(filePath => {
    const raw = memoryCatalogRaw(filePath);
    const value = raw
      ? normalizedMemoryCatalogItem(directory, raw, path.basename(filePath, path.extname(filePath)))
      : null;
    return value?.id === logicalId ? [{ filePath, value }] : [];
  });
}

function assertImmutableMemoryWriteIsIdempotent(entry: MemoryCatalogWrite): boolean {
  const directory = path.resolve(path.dirname(entry.filePath));
  const matches = matchingStoredMemoryItems(directory, entry.value.id);
  if (matches.length === 0) return false;
  const expected = memoryMarkdown(entry.value);
  for (const existing of matches) {
    if (!entry.value.storageMutationRequestId
      || existing.value.storageMutationRequestId !== entry.value.storageMutationRequestId
      || existing.value.consolidationRunId !== entry.value.consolidationRunId
      || memoryMarkdown(existing.value) !== expected) {
      throw new Error(
        `Consolidated memory already exists and is immutable: ${JSON.stringify(entry.value.id)}.`
      );
    }
  }
  return true;
}

async function writeMemoryCatalogBatch(
  entries: MemoryCatalogWrite[],
  options: MemoryCatalogBatchOptions = {}
): Promise<void> {
  if (entries.length === 0) return;
  options.checkpoint?.();
  const batchStorageKeys = new Map<string, string>();
  const batchLogicalIds = new Set<string>();
  for (const entry of entries) {
    const directoryIdentity = memoryCatalogPathIdentity(path.dirname(entry.filePath));
    const logicalIdentity = `${directoryIdentity}\u0000${entry.value.id}`;
    if (batchLogicalIds.has(logicalIdentity)) {
      throw new Error(`Memory catalog batch repeats a logical id: ${JSON.stringify(entry.value.id)}.`);
    }
    batchLogicalIds.add(logicalIdentity);
  }
  const pendingWrites: MemoryCatalogWrite[] = [];
  for (const entry of entries) {
    const directory = path.resolve(path.dirname(entry.filePath));
    const storageKey = `${memoryCatalogPathIdentity(directory)}\u0000${memoryStorageCollisionKey(
      entry.value.id,
      memoryCatalogFallback(directory)
    )}`;
    const existingId = batchStorageKeys.get(storageKey);
    if (existingId !== undefined && existingId !== entry.value.id) {
      throw new Error(
        `Memory storage key already exists for a different logical id: requested=${JSON.stringify(entry.value.id)}; existing=${JSON.stringify(existingId)}.`
      );
    }
    batchStorageKeys.set(storageKey, entry.value.id);
    const alreadyPublished = entry.existingLogicalIdPolicy === "idempotent_only"
      ? assertImmutableMemoryWriteIsIdempotent(entry)
      : false;
    assertMemoryCatalogWriteAvailable(entry.filePath, entry.value, true);
    if (!alreadyPublished) pendingWrites.push(entry);
  }
  const directories = [...new Set(entries.map((entry) => path.dirname(entry.filePath)))];
  let published = 0;
  try {
    for (const entry of pendingWrites) {
      // Each bounded memory file is published atomically. Yield between files so
      // large consolidations do not monopolize the storage child's event loop.
      await new Promise<void>(resolve => setImmediate(resolve));
      options.checkpoint?.();
      atomicWriteFileSync(entry.filePath, memoryMarkdown(entry.value));
      options.checkpoint?.();
      published += 1;
      if (options.failAfterPublishedEntries !== undefined
        && published >= options.failAfterPublishedEntries) {
        throw new Error(`Injected memory catalog batch failure after ${published} atomic publication(s).`);
      }
    }
    options.checkpoint?.();
  } finally {
    for (const directory of directories) invalidateMemoryCatalog(directory);
  }
}

export function listRecentMemories(roleDir: string): RecentMemoryItem[] {
  return listMemoryCatalog(memoryCatalogDirectory(roleDir, "recent"), normalizeRecentMemory);
}

/** Refreshes mutation fencing reads after a cross-process catalog lease is acquired. */
export function invalidateRoleMemoryCatalogForMutation(roleDir: string): void {
  invalidateMemoryCatalog(memoryCatalogDirectory(roleDir, "recent"));
  invalidateMemoryCatalog(memoryCatalogDirectory(roleDir, "consolidated"));
}

export function listActiveRecentMemories(roleDir: string): RecentMemoryItem[] {
  return listRecentMemories(roleDir).filter((memory) => !memory.consolidatedAt);
}

/** Bypasses the resident read-worker cache for optimistic mutation fencing. */
export function readRecentMemoryFromStorageInWorker(
  roleDir: string,
  memoryId: string
): RecentMemoryItem | undefined {
  const directory = memoryCatalogDirectory(roleDir, "recent");
  // Canonical Markdown reads are point reads; the catalog fallback is only for legacy filenames.
  const canonical = path.join(directory, `${safeIdPart(memoryId) || "memory"}.md`);
  if (fs.existsSync(canonical)) {
    const raw = parseMemoryMarkdown(canonical);
    const memory = raw ? normalizeRecentMemory(raw, memoryId) : null;
    if (!memory || memory.id !== memoryId) throw new Error("Memory identity could not be verified");
    return memory.consolidatedAt ? undefined : memory;
  }
  invalidateMemoryCatalog(directory);
  return listActiveRecentMemories(roleDir).find((memory) => memory.id === memoryId);
}

export function listArchivedMemories(roleDir: string): RecentMemoryItem[] {
  return listRecentMemories(roleDir).filter((memory) => Boolean(memory.consolidatedAt));
}

export function getRecentMemory(roleDir: string, memoryId: string): RecentMemoryItem | undefined {
  const memory = listRecentMemories(roleDir).find((item) => item.id === memoryId);
  if (!memory) return undefined;
  const viewed = { ...memory, viewedAt: nowIso(), storageRevision: createStorageRevision() };
  writeMemoryCatalog(recentMemoryFile(roleDir, viewed), viewed);
  return viewed;
}

/**
 * Persists one explicit recent-memory view event. The caller-owned mutation
 * stamp is the durable exactly-once proof; content activity (`updatedAt`) is
 * deliberately unchanged.
 */
export function touchRecentMemory(
  roleDir: string,
  memoryId: string,
  mutation: StorageMutationStamp,
  viewedAt = nowIso(),
  checkpoint?: () => void
): RecentMemoryItem {
  const memory = listRecentMemories(roleDir).find((item) => item.id === memoryId);
  if (!memory) throw new Error(`Memory not found: ${memoryId}`);
  const touchedAt = new Date(viewedAt).toISOString();
  const viewed = {
    ...memory,
    viewedAt: touchedAt,
    storageRevision: mutation.revision,
    storageMutationRequestId: mutation.requestId
  };
  writeMemoryCatalog(recentMemoryFile(roleDir, viewed), viewed, true, checkpoint);
  return viewed;
}

function touchRecentMemoryView(roleDir: string, memory: RecentMemoryItem, viewedAt = nowIso()): RecentMemoryItem {
  return touchMemoryCatalogView(recentMemoryFile(roleDir, memory), memory, normalizeRecentMemory, viewedAt);
}

/** Existing-file view metadata cannot introduce another storage key. Read the
 * target again so a cached recall never overwrites newer content. */
function touchMemoryCatalogView<T extends MemoryCatalogItem>(
  filePath: string,
  memory: T,
  normalize: (raw: Record<string, unknown>, fallbackId: string) => T | null,
  viewedAt: string
): T {
  if (!fs.existsSync(filePath)) {
    // Legacy JSON catalogs still migrate through the complete collision check.
    const viewed = { ...memory, viewedAt, recalledAt: viewedAt, storageRevision: createStorageRevision() };
    writeMemoryCatalog(filePath, viewed);
    return viewed;
  }
  const raw = memoryCatalogRaw(filePath);
  const current = raw ? normalize(raw, memory.id) : null;
  if (!current || current.id !== memory.id) throw new Error("Memory storage target logical id could not be verified");
  const viewed = { ...current, viewedAt, recalledAt: viewedAt, storageRevision: createStorageRevision() };
  try {
    writeMemoryMarkdown(filePath, viewed);
  } finally {
    invalidateMemoryCatalog(path.dirname(filePath));
  }
  return viewed;
}

export function listConsolidatedMemories(roleDir: string): ConsolidatedMemoryItem[] {
  return listMemoryCatalog(memoryCatalogDirectory(roleDir, "consolidated"), normalizeConsolidatedMemory);
}

export function listRoleSkillDetails(roleDir: string): RoleSkillDetail[] {
  return skillEntryFiles(skillsDir(roleDir)).flatMap((file) => {
    try {
      const item = parseSkillMarkdown(file);
      return item ? [item] : [];
    } catch {
      return [];
    }
  });
}

export function listRoleSkills(roleDir: string): RoleSkillItem[] {
  return listRoleSkillDetails(roleDir).map(({ content: _content, ...item }) => item);
}

function normalizedPublishedPlans(rawPlans: unknown): PlanItem[] {
  if (!Array.isArray(rawPlans)) throw new Error("Role plan catalog snapshot must contain a plans array.");
  const plans = rawPlans.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Role plan catalog entry ${index} is invalid.`);
    }
    const source = structuredClone(raw) as Partial<PlanItem> & Record<string, unknown>;
    const plan = normalizePlan(source, typeof source.id === "string" ? source.id : undefined);
    if (!plan) throw new Error(`Role plan catalog entry ${index} is invalid.`);
    return plan;
  });
  const unique = uniquePlans(plans);
  if (unique.length !== plans.length) {
    throw new Error("Role plan catalog snapshot contains duplicate stable plan ids.");
  }
  return unique;
}

function normalizedPublishedMemories<T extends RecentMemoryItem | ConsolidatedMemoryItem>(
  rawMemories: unknown,
  normalize: (raw: Partial<T> & Record<string, unknown>, fallbackId?: string) => T | null,
  label: string
): T[] {
  if (!Array.isArray(rawMemories)) throw new Error(`Role knowledge snapshot must contain a ${label} array.`);
  const seen = new Set<string>();
  return rawMemories.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`${label} entry ${index} is invalid.`);
    }
    const source = structuredClone(raw) as Partial<T> & Record<string, unknown>;
    const memory = normalize(source, typeof source.id === "string" ? source.id : undefined);
    if (!memory) throw new Error(`${label} entry ${index} is invalid.`);
    if (seen.has(memory.id)) throw new Error(`${label} contains duplicate id ${memory.id}.`);
    seen.add(memory.id);
    return memory;
  });
}

/** Publishes a normalized worker result into the existing plan catalog cache. */
export function publishRolePlanCatalog(roleDir: string, rawPlans: unknown): readonly PlanItem[] {
  const plans = immutablePlanCatalog(normalizedPublishedPlans(rawPlans));
  return storePublishedPlanCatalog(roleDir, plans);
}

function storePublishedPlanCatalog(roleDir: string, plans: PlanItem[]): readonly PlanItem[] {
  // Read publication is not a managed write and must not advance its fence.
  const cacheKey = planListCacheKey(roleDir);
  planListCache.set(cacheKey, {
    signature: JSON.stringify(plans.map((plan) => [plan.id, plan.status, plan.updatedAt])),
    validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
    plans
  });
  // A worker snapshot has no trustworthy parent-process stat metadata. The
  // next physical refresh rebuilds this derived file cache when needed.
  planFileCache.delete(cacheKey);
  planListDirtyAt.delete(cacheKey);
  planListDirtyFiles.delete(cacheKey);
  return plans;
}

async function preparePublishedPlans(rawPlans: unknown, assertCurrent: () => void): Promise<PlanItem[]> {
  assertCurrent();
  if (!Array.isArray(rawPlans)) throw new Error("Role plan catalog snapshot must contain a plans array.");
  const plans: PlanItem[] = [];
  const seen = new Set<string>();
  for (const raw of rawPlans) {
    await new Promise<void>(resolve => setImmediate(resolve));
    assertCurrent();
    const [plan] = immutablePlanCatalog(normalizedPublishedPlans([raw]));
    if (seen.has(plan.id)) throw new Error("Role plan catalog snapshot contains duplicate stable plan ids.");
    seen.add(plan.id);
    plans.push(plan);
  }
  return Object.freeze(uniquePlans(plans)) as PlanItem[];
}

export async function publishRolePlanCatalogAsync(
  roleDir: string,
  rawPlans: unknown,
  assertCurrent: () => void
): Promise<readonly PlanItem[]> {
  const plans = await preparePublishedPlans(rawPlans, assertCurrent);
  assertCurrent();
  return storePublishedPlanCatalog(roleDir, plans);
}

/**
 * Publishes one committed plan into an already complete parent-process catalog.
 * A cold catalog stays cold: one committed item must never masquerade as a full
 * role catalog.
 */
export function publishCommittedRolePlan(roleDir: string, rawPlan: unknown): Readonly<PlanItem> {
  const [plan] = immutablePlanCatalog(normalizedPublishedPlans([rawPlan]));
  invalidatePlanReads(roleDir, plan.id);
  publishKnowledgeChange(roleDir, { kind: "plan", item: plan });
  const cacheKey = planListCacheKey(roleDir);
  const cached = planListCache.get(cacheKey);
  if (!cached) return plan;
  const replaced = cached.plans.some(item => item.id === plan.id);
  const plans = immutablePlanCatalog(uniquePlans(replaced
    ? cached.plans.map(item => item.id === plan.id ? plan : item)
    : [...cached.plans, plan]));
  planListCache.set(cacheKey, {
    signature: JSON.stringify(plans.map(item => [item.id, item.status, item.updatedAt])),
    validUntil: Date.now() + PLAN_LIST_CACHE_TTL_MS,
    plans,
    ...(cached.diagnostics?.length ? { diagnostics: cached.diagnostics.filter(issue => !planDiagnosticAffects(roleDir, issue, plan.id)) } : {})
  });
  // The child commit does not publish parent-process file stat metadata.
  planFileCache.delete(cacheKey);
  return plan;
}

/** Publishes a complete, rebuildable RoleKnowledge read projection. */
export function publishRoleKnowledgeCatalogSnapshot(
  roleDir: string,
  rawSnapshot: RoleKnowledgeCatalogSnapshot
): RoleKnowledgeCatalogSnapshot {
  if (!rawSnapshot || typeof rawSnapshot !== "object") {
    throw new Error("Role knowledge catalog snapshot is invalid.");
  }
  const plans = normalizedPublishedPlans(rawSnapshot.plans);
  const recentMemories = normalizedPublishedMemories(
    rawSnapshot.recentMemories,
    normalizeRecentMemory,
    "recentMemories"
  );
  const consolidatedMemories = normalizedPublishedMemories(
    rawSnapshot.consolidatedMemories,
    normalizeConsolidatedMemory,
    "consolidatedMemories"
  );
  const published = immutablePublication({
    plans,
    recentMemories,
    consolidatedMemories,
    ...normalizedPublishedKnowledgeMetadata(rawSnapshot)
  } satisfies RoleKnowledgeCatalogSnapshot);
  return storePublishedKnowledgeCatalog(roleDir, published);
}

function storePublishedKnowledgeCatalog(roleDir: string, published: RoleKnowledgeCatalogSnapshot): RoleKnowledgeCatalogSnapshot {
  if (published.planRecovery) publishRolePlanPackageRecoverySnapshot(roleDir, published.planRecovery);
  storePublishedPlanCatalog(roleDir, published.plans);
  memoryCatalogCache.set(memoryCatalogDirectory(roleDir, "recent"), {
    validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS,
    items: published.recentMemories,
    invalidated: memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "recent"))?.invalidated,
    issues: memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "recent"))?.issues
  });
  memoryCatalogCache.set(memoryCatalogDirectory(roleDir, "consolidated"), {
    validUntil: Date.now() + MEMORY_CATALOG_CACHE_TTL_MS,
    items: published.consolidatedMemories,
    invalidated: memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "consolidated"))?.invalidated,
    issues: memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "consolidated"))?.issues
  });
  roleKnowledgeCatalogMetadataCache.set(planListCacheKey(roleDir), {
    skills: published.skills,
    limits: published.limits,
    contextInjection: published.contextInjection,
    planWorkflow: published.planWorkflow
  });
  return published;
}

function normalizedPublishedKnowledgeMetadata(rawSnapshot: RoleKnowledgeCatalogSnapshot) {
  if (!Array.isArray(rawSnapshot.skills)) throw new Error("Role knowledge snapshot must contain a skills array.");
  return {
    ...(rawSnapshot.planRecovery ? { planRecovery: rawSnapshot.planRecovery } : {}),
    skills: rawSnapshot.skills,
    limits: {
      plan: mergeLimits(DEFAULT_ROLE_KNOWLEDGE_WRITE_LIMITS.plan, rawSnapshot.limits?.plan),
      memory: mergeLimits(DEFAULT_ROLE_KNOWLEDGE_WRITE_LIMITS.memory, rawSnapshot.limits?.memory)
    },
    contextInjection: normalizeRoleContextInjection(rawSnapshot.contextInjection),
    planWorkflow: validatePersonaPlanWorkflow(rawSnapshot.planWorkflow)
  };
}

export async function publishRoleKnowledgeCatalogSnapshotAsync(
  roleDir: string,
  rawSnapshot: RoleKnowledgeCatalogSnapshot,
  assertCurrent: () => void
): Promise<RoleKnowledgeCatalogSnapshot> {
  assertCurrent();
  const plans = await preparePublishedPlans(rawSnapshot.plans, assertCurrent);
  const memories = async <Memory extends RecentMemoryItem | ConsolidatedMemoryItem>(
    raw: unknown,
    normalize: (item: Partial<Memory> & Record<string, unknown>, fallbackId?: string) => Memory | null,
    label: string
  ): Promise<Memory[]> => {
    if (!Array.isArray(raw)) throw new Error(`Role knowledge snapshot must contain a ${label} array.`);
    const prepared: Memory[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      await new Promise<void>(resolve => setImmediate(resolve));
      assertCurrent();
      const [memory] = normalizedPublishedMemories([item], normalize, label);
      if (seen.has(memory.id)) throw new Error(`${label} contains duplicate id ${memory.id}.`);
      seen.add(memory.id);
      prepared.push(immutablePublication(memory));
    }
    return Object.freeze(prepared) as Memory[];
  };
  const recentMemories = await memories(rawSnapshot.recentMemories, normalizeRecentMemory, "recentMemories");
  const consolidatedMemories = await memories(rawSnapshot.consolidatedMemories, normalizeConsolidatedMemory, "consolidatedMemories");
  const metadata = immutablePublication(normalizedPublishedKnowledgeMetadata(rawSnapshot));
  assertCurrent();
  return storePublishedKnowledgeCatalog(roleDir, Object.freeze({ ...metadata, plans, recentMemories, consolidatedMemories }));
}

/** Reads physical storage; call this only inside a bounded read worker. */
export function readRoleKnowledgeCatalogSnapshot(roleDir: string): RoleKnowledgeCatalogSnapshot {
  // This API is executed by the bounded catalog worker specifically to
  // recapture physical truth after a storage-child commit. Resident TTL or
  // watcher caches must not turn read-after-write into a stale projection.
  invalidateMemoryCatalog(memoryCatalogDirectory(roleDir, "recent"));
  invalidateMemoryCatalog(memoryCatalogDirectory(roleDir, "consolidated"));
  return {
    plans: readPlansFromStorageInWorker(roleDir),
    planRecovery: publishedRolePlanPackageRecoverySnapshot(roleDir),
    planWorkflow: ensurePersonaPlanWorkflow(roleDir).workflow,
    recentMemories: listRecentMemories(roleDir),
    consolidatedMemories: listConsolidatedMemories(roleDir),
    skills: listRoleSkills(roleDir),
    limits: roleKnowledgeWriteLimits(roleDir),
    contextInjection: roleContextInjectionPolicy(roleDir)
  };
}

/** Returns undefined on a cold/invalidated cache and never probes the filesystem. */
export function publishedRoleKnowledgeCatalogSnapshot(
  roleDir: string
): Readonly<RoleKnowledgeCatalogSnapshot> | undefined {
  const cacheKey = planListCacheKey(roleDir);
  const plans = planListCache.get(cacheKey)?.plans;
  const recent = memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "recent"));
  const consolidated = memoryCatalogCache.get(memoryCatalogDirectory(roleDir, "consolidated"));
  const recentMemories = recent?.invalidated ? undefined : recent?.items;
  const consolidatedMemories = consolidated?.invalidated ? undefined : consolidated?.items;
  const metadata = roleKnowledgeCatalogMetadataCache.get(cacheKey);
  if (!plans || !recentMemories || !consolidatedMemories || !metadata) return undefined;
  return deepFreeze({
    plans: readablePlanCatalog(roleDir, plans),
    planRecovery: publishedRolePlanPackageRecoverySnapshot(roleDir),
    recentMemories: recentMemories as RecentMemoryItem[],
    consolidatedMemories: consolidatedMemories as ConsolidatedMemoryItem[],
    skills: metadata.skills,
    limits: metadata.limits,
    contextInjection: metadata.contextInjection,
    planWorkflow: metadata.planWorkflow
  });
}

/** Memory-only plan lookup for Manager routing/event decisions. */
export function getPublishedPlan(roleDir: string, planId: string): PlanItem | undefined {
  let canonicalPlanId: string;
  try {
    canonicalPlanId = canonicalLogicalPlanId(planId);
  } catch {
    return undefined;
  }
  const recovery = publishedRolePlanPackageRecoverySnapshot(roleDir);
  if (recovery) assertPlanStoragePackageRecoverySnapshot(recovery, canonicalPlanId);
  const cached = planListCache.get(planListCacheKey(roleDir));
  if (cached?.diagnostics?.some(issue => planDiagnosticAffects(roleDir, issue, canonicalPlanId))) return undefined;
  return cached?.plans.find((plan) => plan.id === canonicalPlanId);
}

/** Memory-only plan catalog lookup; undefined means the cache is not published. */
export function publishedRolePlans(roleDir: string): readonly PlanItem[] | undefined {
  const plans = planListCache.get(planListCacheKey(roleDir))?.plans;
  return plans ? readablePlanCatalog(roleDir, plans) : undefined;
}

export function getRoleSkill(roleDir: string, skillId: string): RoleSkillDetail | undefined {
  return listRoleSkillDetails(roleDir).find((item) => item.id === skillId);
}

export function getConsolidatedMemory(roleDir: string, memoryId: string): ConsolidatedMemoryItem | undefined {
  const memory = listConsolidatedMemories(roleDir).find((item) => item.id === memoryId);
  if (!memory) return undefined;
  const viewed = { ...memory, viewedAt: nowIso(), storageRevision: createStorageRevision() };
  writeMemoryCatalog(consolidatedMemoryFile(roleDir, viewed), viewed);
  return viewed;
}

function touchConsolidatedMemoryView(roleDir: string, memory: ConsolidatedMemoryItem, viewedAt = nowIso()): ConsolidatedMemoryItem {
  return touchMemoryCatalogView(consolidatedMemoryFile(roleDir, memory), memory, normalizeConsolidatedMemory, viewedAt);
}

export function listConsolidationRuns(roleDir: string): MemoryConsolidationRun[] {
  return jsonFiles(path.join(memoryDir(roleDir), "consolidation-runs")).flatMap((file) => {
    const raw = readJson<MemoryConsolidationRun>(file);
    return raw ? [raw] : [];
  });
}

export function roleMemoryCounts(roleDir: string): {
  recent: number;
  consolidated: number;
  archived: number;
  consolidationRuns: number;
} {
  const recentMemories = listRecentMemories(roleDir);
  return {
    recent: recentMemories.filter((memory) => !memory.consolidatedAt).length,
    consolidated: listConsolidatedMemories(roleDir).length,
    archived: recentMemories.filter((memory) => Boolean(memory.consolidatedAt)).length,
    consolidationRuns: jsonFiles(path.join(memoryDir(roleDir), "consolidation-runs")).length
  };
}

function remapManagedPath(filePath: string, mappings: Array<{ from: string; to: string }>): string {
  const candidate = path.resolve(filePath);
  for (const mapping of mappings) {
    const from = path.resolve(mapping.from);
    const relative = path.relative(from, candidate);
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) return path.join(mapping.to, relative);
  }
  return filePath;
}

function rewritePlanStoragePaths(value: unknown, mappings: Array<{ from: string; to: string }>): unknown {
  if (Array.isArray(value)) return value.map((item) => rewritePlanStoragePaths(item, mappings));
  if (!value || typeof value !== "object") return value;
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = key === "path" && typeof item === "string"
      ? remapManagedPath(item, mappings)
      : rewritePlanStoragePaths(item, mappings);
  }
  return output;
}

function rewriteJsonlContent(content: Buffer, mappings: Array<{ from: string; to: string }>): Buffer {
  const lines = content.toString("utf8").split(/\r?\n/);
  const rewritten = lines.map((line) => {
    if (!line) return line;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return JSON.stringify(rewritePlanStoragePaths(parsed, mappings));
    } catch {
      return line;
    }
  });
  return Buffer.from(rewritten.join("\n"), "utf8");
}

function remapPlanAttachmentPaths(
  roleDir: string,
  planId: string,
  attachments: PlanAttachment[],
  fromBucket: PlanStorageBucket,
  toBucket: PlanStorageBucket
): PlanAttachment[] {
  const from = planAttachmentDirectory(roleDir, planId, fromBucket);
  const to = planAttachmentDirectory(roleDir, planId, toBucket);
  return attachments.map((attachment) => ({ ...attachment, path: remapManagedPath(attachment.path, [{ from, to }]) }));
}

function remapPreparedPlanAttachments(
  roleDir: string,
  planId: string,
  prepared: PreparedPlanAttachment[],
  fromBucket: PlanStorageBucket,
  toBucket: PlanStorageBucket
): PreparedPlanAttachment[] {
  const from = planAttachmentDirectory(roleDir, planId, fromBucket);
  const to = planAttachmentDirectory(roleDir, planId, toBucket);
  return prepared.map((item) => ({
    ...item,
    metadata: { ...item.metadata, path: remapManagedPath(item.metadata.path, [{ from, to }]) }
  }));
}

function planStoragePackageFile(filePath: string, content: string | Buffer): PlanStoragePackageFile {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return {
    path: filePath.replace(/\\/g, "/"),
    size: body.byteLength,
    sha256: createHash("sha256").update(body).digest("hex"),
    content: body
  };
}

function planStoragePackageMap(files: PlanStoragePackageFile[]): Map<string, Buffer> {
  return new Map(files.filter(file => !isPlanHistoryPath(file.path))
    .map(file => [file.path, file.content]));
}

function planStoragePackageFiles(files: Map<string, Buffer>): PlanStoragePackageFile[] {
  return [...files.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([filePath, content]) => planStoragePackageFile(filePath, content));
}

function appendLifecyclePlanHistory(
  files: Map<string, Buffer>, existingHistory: PlanStoragePackageFile[],
  plan: PlanItem, record: PlanHistoryRecord
): PlanStoragePackageFile[] {
  const retained = new Map(existingHistory.map(file => [file.path, file]));
  for (const [filePath, content] of files) {
    if (isPlanHistoryPath(filePath)) retained.set(filePath, planStoragePackageFile(filePath, content));
  }
  const changed = preparePlanHistoryAppend([...retained.values()], record);
  retained.set(changed.path, planStoragePackageFile(changed.path, changed.content));
  const committed = setPlanHistoryCommitmentFromDigests(plan as unknown as Record<string, unknown>,
    [...retained.values()].map(file => ({ path: file.path, bytes: file.size, sha256: file.sha256 })));
  const current = planStoragePackageFile("plan.json", `${JSON.stringify(committed, null, 2)}\n`);
  return [
    ...planStoragePackageFiles(new Map([...files].filter(([filePath]) => filePath !== "plan.json" && !isPlanHistoryPath(filePath)))),
    ...retained.values(),
    current
  ];
}

function remapPlanStoragePackage(
  files: Map<string, Buffer>,
  history: PlanStoragePackageFile[],
  roleDir: string,
  planId: string,
  fromBucket: PlanStorageBucket,
  toBucket: PlanStorageBucket
): void {
  const source = planDirectory(roleDir, planId, fromBucket);
  const destination = planDirectory(roleDir, planId, toBucket);
  const mappings = [{ from: source, to: destination }];
  const feedback = files.get("feedback.jsonl");
  if (feedback) files.set("feedback.jsonl", rewriteJsonlContent(feedback, mappings));
  // A longer destination path can grow each serialized audit row. Repartition
  // complete rows inside the Repository transaction, never truncate an old row.
  const byPath = new Map(history.map(file => [file.path, file]));
  const historyPaths = orderedPlanHistoryPaths(byPath.keys());
  const shards: Buffer[] = [];
  let current: Buffer[] = [];
  let size = 0;
  for (const [index, relativePath] of historyPaths.entries()) {
    const rewritten = rewriteJsonlContent(byPath.get(relativePath)!.content, mappings).toString("utf8");
    for (const text of rewritten.split(/(?<=\n)/).filter(Boolean)) {
      const needsSeparator = index < historyPaths.length - 1 && !text.endsWith("\n");
      const row = Buffer.from(needsSeparator ? `${text}\n` : text, "utf8");
      if (row.byteLength > PLAN_HISTORY_FILE_LIMIT) throw new PlanStorageCapacityError("Plan history record exceeds the per-file limit after path migration.");
      if (size + row.byteLength > PLAN_HISTORY_FILE_LIMIT) {
        shards.push(Buffer.concat(current, size));
        current = [];
        size = 0;
      }
      current.push(row);
      size += row.byteLength;
    }
  }
  if (current.length) shards.push(Buffer.concat(current, size));
  if (shards.length > 1_000_000) throw new PlanStorageCapacityError("Plan history shard capacity exceeded after path migration.");
  shards.forEach((content, index) => {
    const relativePath = index === 0 ? "history.jsonl" : `history/${String(index).padStart(6, "0")}.jsonl`;
    files.set(relativePath, content);
  });
}

function applyPreparedPlanAttachments(
  files: Map<string, Buffer>,
  planRoot: string,
  prepared: PreparedPlanAttachment[]
): PlanAttachment[] {
  const before = new Map(files);
  for (const filePath of [...files.keys()]) {
    if (filePath === "attachments" || filePath.startsWith("attachments/")) files.delete(filePath);
  }
  for (const item of prepared) {
    // Retained metadata may predate a storage move. Resolve it within this
    // package; the existing byte/hash check below still owns acceptance.
    if (!item.content) {
      item.metadata = { ...item.metadata, path: path.join(planRoot, "attachments", path.basename(item.metadata.path)) };
    }
    const relative = path.relative(planRoot, item.metadata.path).replace(/\\/g, "/");
    if (!relative.startsWith("attachments/") || relative.includes("../")) {
      throw new Error(`Prepared plan attachment escaped its managed directory: ${item.metadata.name}.`);
    }
    const content = item.content ? Buffer.from(item.content) : before.get(relative);
    if (!content || createHash("sha256").update(content).digest("hex") !== item.metadata.sha256) {
      throw new Error(`Prepared plan attachment is missing or changed: ${item.metadata.name}.`);
    }
    files.set(relative, content);
  }
  return prepared.map((item) => item.metadata);
}

/** Startup-child adapter; runtime message and Gateway entry points never import migration code. */
export function normalizePlanForStartupMigration(
  raw: Record<string, unknown>,
  fallbackId: string
): Pick<PlanItem, "id" | "status" | "archiveStatus"> | null {
  return normalizePlan(raw, fallbackId);
}

export type PersonaPlanStatusStartupMigrationResult = {
  migrated: number;
  failures: Array<{ planId: string; error: string; packageRecoveryBlocked?: boolean }>;
};

function hasLegacyPlanStepState(value: unknown): boolean {
  return Array.isArray(value) && value.some((step) => {
    const raw = recordValue(step);
    return Object.prototype.hasOwnProperty.call(raw, "status")
      || Object.prototype.hasOwnProperty.call(raw, "completed")
      || Object.prototype.hasOwnProperty.call(raw, "current");
  });
}

/** Startup-only canonicalization of plan status keys and legacy step state fields. */
export function migratePersonaPlanStatusesAtStartup(roleDir: string): PersonaPlanStatusStartupMigrationResult {
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  const result: PersonaPlanStatusStartupMigrationResult = { migrated: 0, failures: [] };
  for (const filePath of allPlanFiles(roleDir)) {
    const stored = readJson<Record<string, unknown>>(filePath);
    const fallbackId = path.basename(path.dirname(filePath));
    if (!stored) {
      result.failures.push({ planId: fallbackId, error: `Cannot read plan JSON: ${filePath}` });
      continue;
    }
    const normalized = normalizePlan(stored, fallbackId);
    if (!normalized) {
      result.failures.push({ planId: fallbackId, error: `Cannot normalize plan JSON: ${filePath}` });
      continue;
    }
    const resolved = resolvePersonaPlanStatus(workflow, normalized.status, { includeLegacyAliases: true });
    if (!resolved) {
      result.failures.push({ planId: normalized.id, error: `PLAN_STATUS_CONFIG_INVALID: ${normalized.status}` });
      continue;
    }
    if (resolved.matchedBy === "key" && stored.activationStatus !== undefined && stored.markerStatus === resolved.key && !hasLegacyPlanStepState(stored.steps)) continue;
    try {
      withPlanStorageLock(roleDir, normalized.id, (lease) => {
        const sourcePackage = readCanonicalPlanStoragePackageUnderLease(lease);
        const rawPlanFile = sourcePackage.files.find((file) => file.path === "plan.json");
        if (!rawPlanFile) throw new Error("Canonical plan package has no plan.json.");
        const { historyCommitment: _historyCommitment, ...beforeRaw } = JSON.parse(rawPlanFile.content.toString("utf8")) as Record<string, unknown>;
        const latestStatus = resolvePersonaPlanStatus(workflow, beforeRaw.markerStatus ?? beforeRaw.status, { includeLegacyAliases: true });
        if (!latestStatus) throw new Error(`PLAN_STATUS_CONFIG_INVALID: ${String(beforeRaw.status)}`);
        if (latestStatus.matchedBy === "key" && beforeRaw.activationStatus !== undefined && beforeRaw.markerStatus === latestStatus.key && !hasLegacyPlanStepState(beforeRaw.steps)) return;
        const recordedAt = nowIso();
        const next = normalizePlan({
          ...beforeRaw,
          ...planState({ ...beforeRaw, markerStatus: latestStatus.key }, workflow),
          steps: Array.isArray(beforeRaw.steps)
            ? beforeRaw.steps.map((step) => {
                const { workPhase: _workPhase, discussionState: _discussionState, ...clean } = recordValue(step);
                return clean;
              }) as unknown as PlanStep[]
            : [],
          updatedAt: recordedAt,
          storageRevision: createStorageRevision()
        }, normalized.id);
        if (!next) throw new Error("Canonical status migration produced an invalid plan.");
        const destinationBucket = planBucketForArchiveStatus(next.archiveStatus);
        const sameBucket = destinationBucket === sourcePackage.bucket;
        const files = planStoragePackageMap(sourcePackage.files);
        const sourceHistory = sourcePackage.files.filter(file => isPlanHistoryPath(file.path));
        if (destinationBucket !== sourcePackage.bucket) {
          remapPlanStoragePackage(files, sourceHistory, roleDir, next.id, sourcePackage.bucket, destinationBucket);
          next.attachments = remapPlanAttachmentPaths(roleDir, next.id, next.attachments, sourcePackage.bucket, destinationBucket);
        }
        if (next.activationStatus === "已归档" && !next.archivedAt) next.archivedAt = recordedAt;
        const historyBefore = destinationBucket === sourcePackage.bucket ? beforeRaw : rewritePlanStoragePaths(beforeRaw, [{
          from: planDirectory(roleDir, next.id, sourcePackage.bucket),
          to: planDirectory(roleDir, next.id, destinationBucket)
        }]);
        const history = createPlanHistoryRecord(historyBefore as unknown as PlanItem, next);
        commitPlanLifecycleTransitionUnderLease(lease, {
          transactionId: planLifecycleTransactionId("plan-update", next.id, "plan-state-v3", sourcePackage.inventoryHash),
          kind: destinationBucket === sourcePackage.bucket ? "plan-update" : "plan-archive",
          fromBucket: sourcePackage.bucket,
          toBucket: destinationBucket,
          expectedSourceInventoryHash: sourcePackage.inventoryHash,
          files: appendLifecyclePlanHistory(files, sameBucket ? sourceHistory : [], next, history)
        });
        result.migrated += 1;
      });
    } catch (error) {
      result.failures.push({ planId: normalized.id, error: error instanceof Error ? error.message : String(error),
        ...(error instanceof PlanStoragePackageRecoveryPendingError && error.conflict.planId === normalized.id
          ? { packageRecoveryBlocked: true } : {}) });
    }
  }
  if (result.migrated > 0) clearPlanListCache(roleDir);
  return result;
}

/** Startup-child adapter; a completed migration invalidates any test/preflight cache. */
export function clearPlanCatalogAfterStartupMigration(roleDir: string): void {
  clearPlanListCache(roleDir);
}

export function createPlan(
  roleDir: string,
  input: Record<string, unknown>,
  mutation?: StorageMutationStamp
): PlanItem {
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  validatePlanStatusInput(workflow, input.status);
  const state = planStateForWrite(input, undefined, workflow);
  validatePlanStatusInput(workflow, state.markerStatus);
  if (input.archiveStatus !== undefined && input.archiveStatus !== "未归档" && input.archiveStatus !== "已归档") {
    throw new Error("Unsupported plan archiveStatus. Use 未归档 or 已归档.");
  }
  validatePlanSecretaryBindingInput(input.secretaryBinding);
  validatePlanTaskBindingInput(input.taskBinding);
  validatePlanMessageChannels(input.messageChannels);
  const id = typeof input.id === "string" && input.id.trim()
    ? canonicalLogicalPlanId(input.id)
    : generatedId("plan", String(input.title || ""));
  const cacheKey = planListCacheKey(roleDir);
  const previousCache = {
    catalog: planListCache.get(cacheKey),
    files: planFileCache.get(cacheKey)
  };
  return withPlanStorageLock(roleDir, id, (lease) => {
    assertPlanStorageIdentityAvailable(roleDir, id);
    if (findPlanRecord(roleDir, id)) throw new Error(`Plan already exists: ${id}`);
    const recordedAt = nowIso();
    const plan = normalizePlan({
      ...input,
      ...state,
      attachments: [],
      id,
      createdAt: recordedAt,
      completedAt: state.activationStatus === "已完成" ? recordedAt : undefined,
      archivedAt: state.activationStatus === "已归档" ? recordedAt : undefined,
      updatedAt: recordedAt,
      storageRevision: mutation?.revision ?? createStorageRevision(),
      storageMutationRequestId: mutation?.requestId
    });
    if (!plan) throw new Error("Plan title is required.");
    plan.steps = recordPlanStepTimes(plan.steps, [], plan.currentStepId, recordedAt);
    requireKeywords(plan.keywords, "Plan");
    validatePlanWrite(roleDir, plan, true);
    const files = new Map<string, Buffer>();
    if (Object.prototype.hasOwnProperty.call(input, "attachments")) {
      const prepared = preparePlanAttachments(roleDir, plan.id, input.attachments, [], planBucketForArchiveStatus(plan.archiveStatus));
      plan.attachments = applyPreparedPlanAttachments(
        files,
        planDirectory(roleDir, plan.id, planBucketForArchiveStatus(plan.archiveStatus)),
        prepared
      );
    }
    const history = createPlanHistoryRecord(undefined, plan, mutation?.actor);
    appendPlanHistoryRecord(files, history);
    files.set("plan.json", Buffer.from(`${JSON.stringify(setPlanHistoryCommitment(plan as unknown as Record<string, unknown>, files), null, 2)}\n`, "utf8"));
    commitPlanLifecycleTransitionUnderLease(lease, {
      transactionId: planLifecycleTransactionId("plan-create", plan.id, recordedAt),
      kind: "plan-create",
      fromBucket: null,
      toBucket: planBucketForArchiveStatus(plan.archiveStatus),
      files: planStoragePackageFiles(files)
    });
    const destination = planFile(roleDir, plan);
    updatePlanListCacheAfterWrite(roleDir, destination, plan, [destination], previousCache);
    return plan;
  });
}

export const planUpdatePrimitives = Object.freeze({
  validatePlanStatusInput, planStateForWrite, validatePlanSecretaryBindingInput, validatePlanTaskBindingInput,
  validatePlanMessageChannels, planStepIdsWithClearedTime, normalizePlan, createStorageRevision,
  recordPlanStepTimes, requireKeywords, validatePlanWrite, rewritePlanStoragePaths, planDirectory, createPlanHistoryRecord
});
const bootstrapPlanUpdatePreparation = createPlanUpdatePreparation(planUpdatePrimitives);

export function updatePlan(
  roleDir: string,
  planId: string,
  patch: Record<string, unknown>,
  expectedRevision?: string,
  mutation?: StorageMutationStamp
): PlanItem {
  return updatePlanPrepared(roleDir, planId, patch, bootstrapPlanUpdatePreparation, expectedRevision, mutation);
}

export function updatePlanPrepared(
  roleDir: string,
  planId: string,
  patch: Record<string, unknown>,
  preparation: PlanUpdatePreparation,
  expectedRevision?: string,
  mutation?: StorageMutationStamp
): PlanItem {
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  const canonicalPlanId = canonicalLogicalPlanId(planId);
  const cacheKey = planListCacheKey(roleDir);
  const previousCache = {
    catalog: planListCache.get(cacheKey),
    files: planFileCache.get(cacheKey)
  };
  return withPlanStorageLock(roleDir, canonicalPlanId, (lease) => {
    planHistoryTransactionFence(roleDir, canonicalPlanId);
    const record = findPlanRecord(roleDir, canonicalPlanId);
    if (!record) throw new Error(`Plan not found: ${canonicalPlanId}`);
    const sourcePackage = readCanonicalPlanStoragePackageUnderLease(lease);
    const currentRevision = storageInventoryRevisionToken(sourcePackage.inventoryHash);
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      throw new Error(`STORAGE_MUTATION_REVISION_CONFLICT: expected=${expectedRevision}; current=${currentRevision}.`);
    }
    const existing = record.plan;
    const recordedAt = nowIso();
    const next = preparation.prepare({ roleDir, existing, patch, workflow, recordedAt, mutation });
    const currentBucket = planBucketForArchiveStatus(existing.archiveStatus);
    const destinationBucket = planBucketForArchiveStatus(next.archiveStatus);
    if (sourcePackage.bucket !== currentBucket) {
      throw new Error(`Plan storage bucket changed while updating: ${canonicalPlanId}`);
    }
    const sameBucket = currentBucket === destinationBucket;
    const files = planStoragePackageMap(sourcePackage.files);
    const sourceHistory = sourcePackage.files.filter(file => isPlanHistoryPath(file.path));
    let preparedAttachments: PreparedPlanAttachment[] | undefined;
    if (Object.prototype.hasOwnProperty.call(patch, "attachments")) {
      preparedAttachments = preparePlanAttachments(
        roleDir,
        next.id,
        patch.attachments,
        existing.attachments,
        destinationBucket
      );
    }
    if (currentBucket !== destinationBucket) {
      remapPlanStoragePackage(files, sourceHistory, roleDir, next.id, currentBucket, destinationBucket);
      next.attachments = remapPlanAttachmentPaths(roleDir, next.id, next.attachments, currentBucket, destinationBucket);
      if (preparedAttachments) {
        preparedAttachments = remapPreparedPlanAttachments(
          roleDir,
          next.id,
          preparedAttachments,
          currentBucket,
          destinationBucket
        );
      }
    }
    if (preparedAttachments) {
      next.attachments = applyPreparedPlanAttachments(
        files,
        planDirectory(roleDir, next.id, destinationBucket),
        preparedAttachments
      );
    }
    const { historyCommitment: _historyCommitment, ...storedBefore } = JSON.parse(sourcePackage.files.find((file) => file.path === "plan.json")?.content.toString("utf8") || "{}") as PlanItem & { historyCommitment?: unknown };
    const historyRecord = preparation.projectHistory({ roleDir, sourcePlan: storedBefore, next, currentBucket, destinationBucket, mutation });
    commitPlanLifecycleTransitionUnderLease(lease, {
      transactionId: planLifecycleTransactionId(
        currentBucket === destinationBucket ? "plan-update" : "plan-archive",
        next.id,
        recordedAt,
        sourcePackage.inventoryHash
      ),
      kind: currentBucket === destinationBucket ? "plan-update" : "plan-archive",
      fromBucket: currentBucket,
      toBucket: destinationBucket,
      expectedSourceInventoryHash: sourcePackage.inventoryHash,
      files: appendLifecyclePlanHistory(files, sameBucket ? sourceHistory : [], next, historyRecord)
    });
    const destination = planFile(roleDir, next);
    updatePlanListCacheAfterWrite(
      roleDir,
      destination,
      next,
      [destination, record.filePath, ...planCandidateFiles(roleDir, canonicalPlanId)],
      previousCache
    );
    notifyPlanUpdated({ roleDir: path.resolve(roleDir), before: existing, after: next });
    return next;
  });
}

export function createRecentMemory(
  roleDir: string,
  input: Record<string, unknown>,
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): RecentMemoryItem {
  const id = typeof input.id === "string" && input.id.trim() ? input.id : generatedId("memory", String(input.title || ""));
  const memory = normalizeRecentMemory({
    ...input,
    id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    storageRevision: mutation?.revision ?? createStorageRevision(),
    storageMutationRequestId: mutation?.requestId
  });
  if (!memory) throw new Error("Memory title and content are required.");
  requireKeywords(memory.keywords, "Memory");
  validateMemoryWrite(roleDir, memory);
  writeMemoryCatalog(recentMemoryFile(roleDir, memory), memory, false, checkpoint);
  return memory;
}

export function updateRecentMemory(
  roleDir: string,
  memoryId: string,
  patch: Record<string, unknown>,
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): RecentMemoryItem {
  const existing = listRecentMemories(roleDir).find((item) => item.id === memoryId);
  if (!existing) throw new Error(`Memory not found: ${memoryId}`);
  if (ageHours(memoryActivityAt(existing)) > DEFAULT_RECENT_EDITABLE_HOURS) {
    throw new Error(
      `Recent memory is outside the ${DEFAULT_RECENT_EDITABLE_HOURS}-hour editable window. Read it by ID before updating or record a new correction.`
    );
  }
  const touchedAt = nowIso();
  const next = normalizeRecentMemory({
    ...existing,
    ...patch,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: touchedAt,
    viewedAt: touchedAt,
    storageRevision: mutation?.revision ?? createStorageRevision(),
    storageMutationRequestId: mutation?.requestId
  });
  if (!next) throw new Error("Memory title and content are required.");
  requireKeywords(next.keywords, "Memory");
  validateMemoryWrite(roleDir, next);
  writeMemoryCatalog(recentMemoryFile(roleDir, next), next, true, checkpoint);
  return next;
}

export function archiveCompletedPlans(roleDir: string, archiveAfterHours?: number): PlanItem[] {
  const archived: PlanItem[] = [];
  const plans = publishedRolePlans(roleDir);
  if (!plans) return archived;
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  const effectiveArchiveAfterHours = archiveAfterHours ?? workflow.archiveAfterHours;
  for (const plan of plans) {
    if (planActivationStatus(plan, workflow) !== "已完成" || ageHours(plan.updatedAt) <= effectiveArchiveAfterHours) continue;
    const next = {
      ...plan,
      activationStatus: "已归档" as const,
      archiveStatus: "已归档" as const,
      currentStepId: undefined,
      archivedAt: nowIso(),
      updatedAt: nowIso()
    };
    updatePlan(roleDir, plan.id, next);
    archived.push(next);
  }
  return archived;
}

function archiveCompletedPlansFromStorage(roleDir: string, archiveAfterHours: number, plans = readPlansFromStorageInWorker(roleDir)): PlanItem[] {
  const archived: PlanItem[] = [];
  const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
  for (const plan of plans) {
    if (!hookPlanNeedsArchive(plan, workflow, archiveAfterHours)) continue;
    const next = {
      ...plan,
      activationStatus: "已归档" as const,
      archiveStatus: "已归档" as const,
      currentStepId: undefined,
      archivedAt: nowIso(),
      updatedAt: nowIso()
    };
    updatePlan(roleDir, plan.id, next);
    archived.push(next);
  }
  return archived;
}

function hookPlanNeedsArchive(plan: PlanItem, workflow: PersonaPlanWorkflow, archiveAfterHours = workflow.archiveAfterHours): boolean {
  return planActivationStatus(plan, workflow) === "已完成" && ageHours(plan.updatedAt) > archiveAfterHours;
}

export type MemoryConsolidationScheduleInspection = Readonly<{
  pending: MemoryConsolidationRequest | null;
  due: boolean;
  dueOperationIdentity?: string;
  nextTriggerAt?: number;
  input: RecentMemoryItem[];
  triggerMemoryId?: string;
  triggerAt?: string;
  candidateCutoffAt?: string;
}>;

export function inspectMemoryConsolidationSchedule(
  roleDir: string,
  recentEditableHours = DEFAULT_RECENT_EDITABLE_HOURS,
  recentConsolidationHours = DEFAULT_RECENT_CONSOLIDATION_HOURS,
  force = false
): MemoryConsolidationScheduleInspection {
  const memories = listRecentMemories(roleDir).filter((item) => !item.consolidatedAt);
  const cohort = recentMemoryConsolidationCohort(memories, recentEditableHours, recentConsolidationHours);
  const triggerAt = Date.parse(cohort.trigger?.consolidationTriggerAt || "");
  const shouldTrigger = force || (Number.isFinite(triggerAt) && Date.now() >= triggerAt);
  const input = force
    ? memories.filter((item) => ageHours(memoryConsolidationActivityAt(item)) > recentEditableHours)
    : cohort.candidates;
  const inputIds = input.map((item) => item.id).sort();
  const existingRun = inputIds.length === 0 ? undefined : listConsolidationRuns(roleDir)
    .filter((run) => run.status === "requested")
    .find((run) => {
      const runIds = [...run.inputMemoryIds].sort();
      return runIds.length === inputIds.length && runIds.every((id, index) => id === inputIds[index]);
    });
  const nextTriggerAt = Number.isFinite(triggerAt) ? triggerAt : undefined;
  const due = shouldTrigger && input.length > 0;
  return Object.freeze({
    pending: existingRun ? { run: existingRun, memories: input } : null,
    due,
    ...(due && !existingRun
      ? {
          dueOperationIdentity: createHash("sha256").update(JSON.stringify({
            inputIds,
            triggerMemoryId: cohort.trigger?.memory.id ?? null,
            triggerAt: cohort.trigger?.consolidationTriggerAt ?? null,
            force
          }), "utf8").digest("hex")
        }
      : {}),
    ...(nextTriggerAt === undefined ? {} : { nextTriggerAt }),
    input,
    triggerMemoryId: cohort.trigger?.memory.id,
    triggerAt: cohort.trigger?.consolidationTriggerAt,
    candidateCutoffAt: force
      ? new Date(Date.now() - recentEditableHours * 3_600_000).toISOString()
      : cohort.candidateCutoffAt
  });
}

export function pendingMemoryConsolidation(
  roleDir: string,
  trigger: "auto" | "manual" | "api" = "auto",
  recentEditableHours = DEFAULT_RECENT_EDITABLE_HOURS,
  recentConsolidationHours = DEFAULT_RECENT_CONSOLIDATION_HOURS,
  force = false,
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): MemoryConsolidationRequest | null {
  const inspection = inspectMemoryConsolidationSchedule(
    roleDir,
    recentEditableHours,
    recentConsolidationHours,
    force
  );
  if (inspection.pending) return inspection.pending;
  if (!inspection.due) return null;
  const inputIds = inspection.input.map((item) => item.id).sort();

  const run: MemoryConsolidationRun = {
    id: generatedId("memory-consolidation", "run"),
    roleDir,
    requestedAt: nowIso(),
    storageRevision: mutation?.revision ?? createStorageRevision(),
    storageMutationRequestId: mutation?.requestId,
    trigger,
    recentEditableHours,
    recentConsolidationHours,
    triggerMemoryId: inspection.triggerMemoryId,
    triggerAt: inspection.triggerAt,
    candidateCutoffAt: inspection.candidateCutoffAt,
    inputMemoryIds: inputIds,
    status: "requested",
    instruction: "请将以下近期记忆整理为稳定、简洁、可长期保留的沉淀记忆，只返回沉淀记忆内容。"
  };
  checkpoint?.();
  writeJson(consolidationRunFile(roleDir, run.id), run);
  checkpoint?.();
  return { run, memories: inspection.input };
}

export function nextMemoryConsolidationTriggerAt(
  roleDir: string,
  recentEditableHours = DEFAULT_RECENT_EDITABLE_HOURS,
  recentConsolidationHours = DEFAULT_RECENT_CONSOLIDATION_HOURS
): number | undefined {
  const memories = listRecentMemories(roleDir).filter((item) => !item.consolidatedAt);
  const cohort = recentMemoryConsolidationCohort(memories, recentEditableHours, recentConsolidationHours);
  const triggerAt = Date.parse(cohort.trigger?.consolidationTriggerAt || "");
  return Number.isFinite(triggerAt) ? triggerAt : undefined;
}

export function memoryConsolidationRunRevision(run: MemoryConsolidationRun): string {
  return storageRevisionToken(run)!;
}

export function markMemoryConsolidationRunDelivered(
  roleDir: string,
  runId: string,
  deliveredAt = nowIso(),
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): MemoryConsolidationRun {
  const run = readJson<MemoryConsolidationRun>(consolidationRunFile(roleDir, runId));
  if (!run) throw new Error(`Memory consolidation run not found: ${runId}`);
  if (run.deliveredAt || run.status === "completed") return run;
  const delivered = {
    ...run,
    deliveredAt,
    storageRevision: mutation?.revision ?? createStorageRevision(),
    storageMutationRequestId: mutation?.requestId
  };
  checkpoint?.();
  writeJson(consolidationRunFile(roleDir, runId), delivered);
  checkpoint?.();
  return delivered;
}

export function createMemoryConsolidationRequest(
  roleDir: string,
  options: CreateMemoryConsolidationRequestOptions = {},
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): MemoryConsolidationRequest {
  const request = pendingMemoryConsolidation(
    roleDir,
    options.triggerSource ?? "api",
    options.includeOlderThanHours ?? DEFAULT_RECENT_EDITABLE_HOURS,
    options.triggerOlderThanHours ?? DEFAULT_RECENT_CONSOLIDATION_HOURS,
    options.force === true,
    mutation,
    checkpoint
  );
  if (!request) {
    throw new Error("No recent memories are eligible for consolidation.");
  }
  return request;
}

type MemoryConsolidationCompletionResult = {
  run: MemoryConsolidationRun;
  memories: ConsolidatedMemoryItem[];
};

const memoryConsolidationCompletions = new Map<string, Promise<MemoryConsolidationCompletionResult>>();

function storedConsolidatedMemoryForRetry(
  roleDir: string,
  memoryId: string,
  runId: string,
  mutation?: StorageMutationStamp
): ConsolidatedMemoryItem | undefined {
  if (!mutation) return undefined;
  return matchingStoredMemoryItems(memoryCatalogDirectory(roleDir, "consolidated"), memoryId)
    .map(item => item.value as ConsolidatedMemoryItem)
    .find(item => item.storageMutationRequestId === mutation.requestId && item.consolidationRunId === runId);
}

function partialConsolidationCompletedAt(
  roleDir: string,
  run: MemoryConsolidationRun,
  mutation?: StorageMutationStamp
): string | undefined {
  if (!mutation) return undefined;
  const inputIds = new Set(run.inputMemoryIds);
  const completedAt = new Set(
    matchingStoredMemoryItemsForIds(memoryCatalogDirectory(roleDir, "recent"), inputIds)
      .map(item => item.value as RecentMemoryItem)
      .filter(item => item.storageMutationRequestId === mutation.requestId
        && item.consolidationRunId === run.id
        && typeof item.consolidatedAt === "string")
      .map(item => item.consolidatedAt as string)
  );
  if (completedAt.size > 1) {
    throw new Error(`Memory consolidation retry found inconsistent completion timestamps: ${run.id}.`);
  }
  return completedAt.values().next().value as string | undefined;
}

function matchingStoredMemoryItemsForIds(
  directory: string,
  logicalIds: ReadonlySet<string>
): Array<{ filePath: string; value: MemoryCatalogItem }> {
  return memoryCatalogStorageFiles(directory).flatMap(filePath => {
    const raw = memoryCatalogRaw(filePath);
    const value = raw
      ? normalizedMemoryCatalogItem(directory, raw, path.basename(filePath, path.extname(filePath)))
      : null;
    return value && logicalIds.has(value.id) ? [{ filePath, value }] : [];
  });
}

async function completeMemoryConsolidationUnlocked(
  roleDir: string,
  runId: string,
  rawItems: unknown,
  mutation?: StorageMutationStamp,
  batchOptions: MemoryCatalogBatchOptions = {}
): Promise<MemoryConsolidationCompletionResult> {
  const run = readJson<MemoryConsolidationRun>(consolidationRunFile(roleDir, runId));
  if (!run) throw new Error(`Memory consolidation run not found: ${runId}`);
  if (run.status === "completed") {
    const memories = listConsolidatedMemories(roleDir)
      .filter((item) => item.consolidationRunId === run.id || run.outputMemoryIds?.includes(item.id));
    return { run, memories };
  }

  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const output = items.flatMap((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const source = item as Record<string, unknown>;
    const id = typeof source.id === "string" && source.id
      ? source.id
      : mutation
        ? `consolidated-${createHash("sha256").update(`${mutation.requestId}:${index}`, "utf8").digest("hex").slice(0, 32)}`
        : generatedId("consolidated-memory", String(source.title || `memory-${index + 1}`));
    const existingRetry = storedConsolidatedMemoryForRetry(roleDir, id, run.id, mutation);
    const generatedAt = nowIso();
    const memory = normalizeConsolidatedMemory({
      ...source,
      id,
      createdAt: existingRetry?.createdAt ?? generatedAt,
      updatedAt: existingRetry?.updatedAt ?? generatedAt,
      storageRevision: mutation?.revision ?? createStorageRevision(),
      storageMutationRequestId: mutation?.requestId,
      inputMemoryIds: Array.isArray(source.inputMemoryIds) ? source.inputMemoryIds : run.inputMemoryIds,
      consolidationRunId: run.id
    });
    if (!memory) return [];
    return [memory];
  });

  if (output.length === 0) {
    throw new Error("At least one consolidated memory is required.");
  }

  for (const memory of output) {
    requireKeywords(memory.keywords, "Consolidated memory");
    validateMemoryWrite(roleDir, memory, "Consolidated memory");
  }

  const completedAt = partialConsolidationCompletedAt(roleDir, run, mutation) ?? nowIso();
  const inputMemoryIds = new Set(run.inputMemoryIds);
  const recentWrites = listRecentMemories(roleDir)
    .filter((item) => inputMemoryIds.has(item.id))
    .map((memory) => ({
      filePath: recentMemoryFile(roleDir, memory),
      value: {
      ...memory,
      consolidatedAt: completedAt,
      consolidationRunId: run.id,
      storageRevision: mutation?.revision ?? createStorageRevision(),
      storageMutationRequestId: mutation?.requestId
      }
    } satisfies MemoryCatalogWrite));
  const outputWrites = output.map((memory) => ({
    filePath: consolidatedMemoryFile(roleDir, memory),
    value: memory,
    existingLogicalIdPolicy: "idempotent_only" as const
  } satisfies MemoryCatalogWrite));
  await writeMemoryCatalogBatch([...outputWrites, ...recentWrites], batchOptions);

  const completedRun: MemoryConsolidationRun = {
    ...run,
    completedAt,
    storageRevision: mutation?.revision ?? createStorageRevision(),
    storageMutationRequestId: mutation?.requestId,
    outputMemoryIds: output.map((item) => item.id),
    status: "completed"
  };
  batchOptions.checkpoint?.();
  writeJson(consolidationRunFile(roleDir, run.id), completedRun);
  batchOptions.checkpoint?.();

  return { run: completedRun, memories: output };
}

export function completeMemoryConsolidation(
  roleDir: string,
  runId: string,
  rawItems: unknown,
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): Promise<MemoryConsolidationCompletionResult> {
  const key = `${path.resolve(roleDir)}\u0000${runId}`;
  const active = memoryConsolidationCompletions.get(key);
  if (active) return active;
  const completion = completeMemoryConsolidationUnlocked(roleDir, runId, rawItems, mutation, { checkpoint })
    .finally(() => {
      if (memoryConsolidationCompletions.get(key) === completion) {
        memoryConsolidationCompletions.delete(key);
      }
    });
  memoryConsolidationCompletions.set(key, completion);
  return completion;
}

/** Exercises an actual post-rename batch failure without exposing a production route option. */
export function completeMemoryConsolidationWithAtomicBatchFaultForTest(
  roleDir: string,
  runId: string,
  rawItems: unknown,
  mutation: StorageMutationStamp,
  failAfterPublishedEntries: number
): Promise<MemoryConsolidationCompletionResult> {
  if (!Number.isSafeInteger(failAfterPublishedEntries) || failAfterPublishedEntries <= 0) {
    throw new Error("Memory catalog batch fault boundary must be a positive integer.");
  }
  return completeMemoryConsolidationUnlocked(roleDir, runId, rawItems, mutation, {
    failAfterPublishedEntries
  });
}

function validateRoleKnowledgeCatalog(
  roleDir: string,
  catalog: Pick<RoleKnowledgeCatalogSnapshot, "plans" | "recentMemories" | "consolidatedMemories" | "limits">
): RoleKnowledgeValidationResult {
  const issues: RoleKnowledgeValidationIssue[] = [];
  for (const plan of catalog.plans) {
    try {
      requireKeywords(plan.keywords, "Plan");
      validatePlanWrite(roleDir, plan, false, catalog.limits.plan);
    } catch (error) {
      issues.push({ type: "plan", id: plan.id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const memory of catalog.recentMemories) {
    try {
      requireKeywords(memory.keywords, "Memory");
      validateMemoryWrite(roleDir, memory, "Memory", catalog.limits.memory);
    } catch (error) {
      issues.push({ type: "recent_memory", id: memory.id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const memory of catalog.consolidatedMemories) {
    try {
      requireKeywords(memory.keywords, "Consolidated memory");
      validateMemoryWrite(roleDir, memory, "Consolidated memory", catalog.limits.memory);
    } catch (error) {
      issues.push({ type: "consolidated_memory", id: memory.id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: issues.length === 0, limits: catalog.limits, issues };
}

/** Memory-only validation. Undefined is an explicit cold/invalidated state. */
export function validatePublishedRoleKnowledge(roleDir: string): RoleKnowledgeValidationResult | undefined {
  const catalog = publishedRoleKnowledgeCatalogSnapshot(roleDir);
  return catalog ? validateRoleKnowledgeCatalog(roleDir, catalog) : undefined;
}

export function validateRoleKnowledge(roleDir: string): RoleKnowledgeValidationResult {
  let plans: PlanItem[] = [];
  const storageIssues: RoleKnowledgeValidationIssue[] = [];
  try {
    plans = readPlansFromStorageInWorker(roleDir);
  } catch (error) {
    storageIssues.push({
      type: "plan_storage",
      id: "*",
      message: error instanceof Error ? error.message : String(error)
    });
  }
  const limits = roleKnowledgeWriteLimits(roleDir);
  const result = validateRoleKnowledgeCatalog(roleDir, {
    plans,
    recentMemories: listRecentMemories(roleDir),
    consolidatedMemories: listConsolidatedMemories(roleDir),
    limits
  });
  return { ...result, ok: result.ok && storageIssues.length === 0, issues: [...storageIssues, ...result.issues] };
}

export function applyMemoryConsolidationResult(
  roleDir: string,
  runId: string,
  body: Record<string, unknown>,
  mutation?: StorageMutationStamp,
  checkpoint?: () => void
): Promise<{
  run: MemoryConsolidationRun;
  memories: ConsolidatedMemoryItem[];
}> {
  const items = Array.isArray(body.memories)
    ? body.memories
    : Array.isArray(body.consolidatedMemories)
      ? body.consolidatedMemories
      : Array.isArray(body.items)
        ? body.items
        : body;
  return completeMemoryConsolidation(roleDir, runId, items, mutation, checkpoint);
}

type ScoredKnowledgeCandidate = RoleKnowledgeIndexItem & {
  endpoint: string;
  score: number;
  activityAt: string;
  revisionAt: string;
  memory?: RecentMemoryItem | ConsolidatedMemoryItem;
  skill?: RoleSkillItem;
};

function normalizedText(value: string): string {
  return value.trim().toLowerCase();
}

function usefulKeyword(keyword: string): string {
  const normalized = normalizedText(keyword);
  if (normalized.length < 2) return "";
  if (/^[\s\p{P}\p{S}]+$/u.test(normalized)) return "";
  return normalized;
}

function scoreKnowledgeMatch(
  messageText: string,
  item: { id: string; title: string; keywords?: string[] },
  activeBoost = 0
): number {
  const normalized = normalizedText(messageText);
  if (!normalized) return 0;

  let baseScore = 0;
  const id = normalizedText(item.id);
  const title = normalizedText(item.title);
  if (id && normalized.includes(id)) baseScore += 100;
  if (title.length >= 2 && normalized.includes(title)) baseScore += 80;

  let keywordScore = 0;
  for (const keyword of item.keywords ?? []) {
    const normalizedKeyword = usefulKeyword(keyword);
    if (normalizedKeyword && normalized.includes(normalizedKeyword)) {
      keywordScore += 20;
    }
  }
  baseScore += Math.min(keywordScore, 60);

  return baseScore > 0 ? baseScore + activeBoost : 0;
}

export function scoreSkillMatch(messageText: string, skill: RoleSkillItem): number {
  return scoreKnowledgeMatch(messageText, {
    id: skill.id,
    title: skill.title,
    keywords: [skill.summary, ...skill.keywords]
  }, skill.status === "active" ? 5 : 0);
}

function roleApiBase(roleId: string): string {
  return `/api/roles/${encodeURIComponent(roleId)}`;
}

function requiredReadEndpoint(roleId: string, type: RoleKnowledgeItemType, id: string): string {
  const base = roleApiBase(roleId);
  const encodedId = encodeURIComponent(id);
  if (type === "plan") return `${base}/plans/${encodedId}`;
  if (type === "recent_memory") return `${base}/memory/recent/${encodedId}`;
  if (type === "role_skill") return `${base}/skills/${encodedId}`;
  return `${base}/memory/consolidated/${encodedId}`;
}

function sortScoredCandidates(left: ScoredKnowledgeCandidate, right: ScoredKnowledgeCandidate): number {
  if (right.score !== left.score) return right.score - left.score;
  const rightTime = Date.parse(right.activityAt);
  const leftTime = Date.parse(left.activityAt);
  if (Number.isFinite(rightTime) && Number.isFinite(leftTime) && rightTime !== leftTime) {
    return rightTime - leftTime;
  }
  return `${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`);
}

function buildRoleKnowledgeSnapshot(
  roleDir: string,
  messageText: string,
  options: RoleKnowledgeSnapshotOptions,
  catalog: Pick<
    RoleKnowledgeCatalogSnapshot,
    "plans" | "planWorkflow" | "recentMemories" | "consolidatedMemories" | "skills" | "contextInjection"
  >,
  allowPersistence: boolean
): RoleKnowledgeSnapshot {
  const consolidationInputIds = options.consolidationInputMemoryIds === undefined
    ? undefined
    : new Set(options.consolidationInputMemoryIds);
  const plans = consolidationInputIds ? [] : catalog.plans;
  const workflow = catalog.planWorkflow;
  const memories = consolidationInputIds
    ? catalog.recentMemories.filter((item) => consolidationInputIds.has(item.id))
    : catalog.recentMemories;
  const consolidatedMemories = consolidationInputIds ? [] : catalog.consolidatedMemories;
  const skills = consolidationInputIds ? [] : catalog.skills;
  const appearsInCurrent = (plan: PlanItem): boolean =>
    planCanAutoAdvance(plan, workflow)
      && planStatusDefinition(workflow, plan.status, { allowRetired: true })?.views.includes("current") === true;
  const activePlans = plans.filter(appearsInCurrent);
  const activeSkills = skills.filter((item) => item.status === "active");
  const recentMemories = memories.filter((item) => !item.consolidatedAt && ageHours(memoryActivityAt(item)) <= DEFAULT_RECENT_EDITABLE_HOURS);
  const roleId = options.roleId || path.basename(roleDir);
  const contextInjection = catalog.contextInjection;
  const recentMemoryIds = new Set(recentMemories.map((item) => item.id));
  const scoredCandidates: ScoredKnowledgeCandidate[] = [
    ...plans
      .filter((item) => item.archiveStatus !== "已归档")
      .map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.focus,
        type: "plan" as const,
        endpoint: requiredReadEndpoint(roleId, "plan", item.id),
        score: scoreKnowledgeMatch(messageText, item, appearsInCurrent(item) ? 5 : 0),
        activityAt: item.updatedAt,
        revisionAt: item.updatedAt
      })),
    ...memories
      .filter((item) => !item.consolidatedAt)
      .map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.focus,
        type: "recent_memory" as const,
        endpoint: requiredReadEndpoint(roleId, "recent_memory", item.id),
        score: scoreKnowledgeMatch(messageText, item, recentMemoryIds.has(item.id) ? 5 : 0),
        activityAt: memoryActivityAt(item),
        revisionAt: item.updatedAt,
        memory: item
      })),
    ...consolidatedMemories.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.focus,
      type: "consolidated_memory" as const,
      endpoint: requiredReadEndpoint(roleId, "consolidated_memory", item.id),
      score: scoreKnowledgeMatch(messageText, item),
      activityAt: memoryActivityAt(item),
      revisionAt: item.updatedAt,
      memory: item
    })),
    ...skills
      .filter((item) => item.status !== "archived")
      .map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.summary,
        type: "role_skill" as const,
        endpoint: requiredReadEndpoint(roleId, "role_skill", item.id),
        score: scoreSkillMatch(messageText, item),
        activityAt: item.updatedAt,
        revisionAt: item.updatedAt,
        skill: item
      }))
  ].filter((item) => item.score > 0).sort(sortScoredCandidates);

  const requiredReadItems = scoredCandidates
    .slice(0, options.requiredReadLimit ?? contextInjection.requiredReadLimit)
    .map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      type: item.type,
      endpoint: item.endpoint,
      score: item.score,
      revisionAt: item.revisionAt
    }));

  if (allowPersistence && options.touchViewedAt !== false) {
    const touchedAt = nowIso();
    for (const item of requiredReadItems.filter((item) => options.touchRequiredRead?.(item) !== false)) {
      const candidate = scoredCandidates.find((candidateItem) => candidateItem.type === item.type && candidateItem.id === item.id);
      if (candidate?.type === "recent_memory" && candidate.memory) {
        touchRecentMemoryView(roleDir, candidate.memory as RecentMemoryItem, touchedAt);
      }
      if (candidate?.type === "consolidated_memory" && candidate.memory) {
        touchConsolidatedMemoryView(roleDir, candidate.memory as ConsolidatedMemoryItem, touchedAt);
      }
    }
  }

  return {
    roleDir,
    plansDir: plansDir(roleDir),
    memoryDir: memoryDir(roleDir),
    agentInterfaceDocPath: path.join(packageRoot, "docs", "rabi-agent-interfaces.md"),
    activePlans,
    activeSkills,
    recentMemories,
    matchedItems: scoredCandidates.slice(0, contextInjection.matchedItemLimit).map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type
    })),
    matchedSkills: scoredCandidates
      .filter((item) => item.type === "role_skill" && item.skill)
      .slice(0, contextInjection.matchedItemLimit)
      .map((item) => item.skill as RoleSkillItem),
    requiredReadItems,
    contextInjection,
    pendingConsolidation: allowPersistence && options.includePendingConsolidation
      ? pendingMemoryConsolidation(
          roleDir,
          options.consolidationTrigger ?? "auto",
          DEFAULT_RECENT_EDITABLE_HOURS,
          DEFAULT_RECENT_CONSOLIDATION_HOURS,
          options.forceConsolidation === true
        ) ?? undefined
      : undefined
  };
}

export function roleKnowledgeSnapshot(
  roleDir: string,
  messageText: string,
  options: RoleKnowledgeSnapshotOptions = {}
): RoleKnowledgeSnapshot {
  const snapshot = roleKnowledgeSnapshotFromPublishedCatalog(roleDir, messageText, options);
  if (!snapshot) throw new RoleKnowledgeCacheUnavailableError(roleDir);
  return snapshot;
}

/**
 * Physical RoleKnowledge read for an isolated codex-hook process or bounded
 * storage worker. Manager request/event paths must use the published resolver.
 */
export function roleKnowledgeSnapshotFromStorage(
  roleDir: string,
  messageText: string,
  options: RoleKnowledgeSnapshotOptions = {}
): RoleKnowledgeSnapshot {
  if (options.archiveCompletedPlans === true) {
    const workflow = ensurePersonaPlanWorkflow(roleDir).workflow;
    archiveCompletedPlansFromStorage(roleDir, workflow.archiveAfterHours);
  }
  return buildRoleKnowledgeSnapshot(roleDir, messageText, options, {
    plans: readPlansFromStorageInWorker(roleDir),
    planWorkflow: ensurePersonaPlanWorkflow(roleDir).workflow,
    recentMemories: listRecentMemories(roleDir),
    consolidatedMemories: listConsolidatedMemories(roleDir),
    skills: listRoleSkills(roleDir),
    contextInjection: roleContextInjectionPolicy(roleDir)
  }, true);
}

/** Reads fresh memory files with bounded parallel I/O inside the owned context worker. */
export async function roleKnowledgeSnapshotFromStorageAsync(
  roleDir: string, messageText: string, options: RoleKnowledgeSnapshotOptions = {}, memories?: RoleMemoryCatalogs,
  planCatalog?: RoleHookPlanCatalog
): Promise<RoleKnowledgeSnapshot> {
  if (memories && memories.roleDir !== path.resolve(roleDir)) throw new Error("Physical memory catalog belongs to another persona.");
  if (planCatalog && planCatalog.roleDir !== path.resolve(roleDir)) throw new Error("Physical plan catalog belongs to another persona.");
  const dedicated = options.consolidationInputMemoryIds !== undefined;
  const [plans, recentMemories, consolidatedMemories] = await Promise.all([
    dedicated ? undefined : planCatalog ?? readRoleHookPlanCatalog(roleDir, false),
    memories ? memories.recent : readMemoryCatalogAsync(memoryCatalogDirectory(roleDir, "recent"), normalizeRecentMemory),
    dedicated ? [] : memories ? memories.consolidated : readMemoryCatalogAsync(memoryCatalogDirectory(roleDir, "consolidated"), normalizeConsolidatedMemory)
  ]);
  const currentPlans = plans && !planCatalog && options.archiveCompletedPlans === true
    ? archiveRoleHookPlanCatalog(plans) : plans;
  return buildRoleKnowledgeSnapshot(roleDir, messageText, options, {
    plans: currentPlans?.plans ?? [],
    planWorkflow: plans?.planWorkflow ?? readPersonaPlanWorkflow(roleDir)?.workflow ?? loadDefaultPersonaPlanWorkflow(),
    recentMemories, consolidatedMemories, skills: plans?.skills ?? [],
    contextInjection: plans?.contextInjection ?? roleContextInjectionPolicy(roleDir)
  }, true);
}

export type RoleHookPlanCatalog = {
  roleDir: string;
  plans: PlanItem[];
  planWorkflow: PersonaPlanWorkflow;
  skills: RoleSkillItem[];
  contextInjection: RoleContextInjectionPolicy;
  archiveDue: boolean;
};

/** Read an active plan collection once for concurrent Hook projections of the same role. */
export async function readRoleHookPlanCatalog(roleDir: string, archive: boolean): Promise<RoleHookPlanCatalog> {
  const plans = await readFreshHookPlans(roleDir);
  const planWorkflow = readPersonaPlanWorkflow(roleDir)?.workflow ?? loadDefaultPersonaPlanWorkflow();
  const catalog = { roleDir: path.resolve(roleDir), plans, planWorkflow,
    skills: listRoleSkills(roleDir), contextInjection: roleContextInjectionPolicy(roleDir),
    archiveDue: plans.some(plan => hookPlanNeedsArchive(plan, planWorkflow)) };
  return archive ? archiveRoleHookPlanCatalog(catalog) : catalog;
}

function archiveRoleHookPlanCatalog(catalog: RoleHookPlanCatalog): RoleHookPlanCatalog {
  if (!catalog.archiveDue) return catalog;
  const archived = archiveCompletedPlansFromStorage(catalog.roleDir, catalog.planWorkflow.archiveAfterHours, catalog.plans);
  if (!archived.length) return catalog;
  const byId = new Map(archived.map(plan => [plan.id, plan]));
  return { ...catalog, archiveDue: false, plans: catalog.plans.map(plan => byId.get(plan.id) ?? plan) };
}

const HOOK_PLAN_TEXT_CACHE_ROLE_LIMIT = 2;
const HOOK_PLAN_TEXT_CACHE_ROLE_FILES = 4096;
const HOOK_PLAN_TEXT_CACHE_ROLE_BYTES = 4 * 1024 * 1024;
const hookPlanTextCache = new Map<string, ReadonlyMap<string, HookPlanFileText>>();

async function readFreshHookPlans(roleDir: string): Promise<PlanItem[]> {
  const roleKey = planListCacheKey(roleDir);
  const files = await allPlanFilesAsync(roleKey, undefined, ["active"]);
  const previous = hookPlanTextCache.get(roleKey);
  const next = new Map<string, HookPlanFileText>();
  const plans: Array<PlanItem | null> = new Array(files.length).fill(null);
  let bytes = 0;
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    while (cursor < files.length) {
      const index = cursor++;
      const file = files[index];
      const result = await readPlanFileForCatalog(file, { previous: previous?.get(file) });
      if (result.retry) throw new Error("PLAN_CATALOG_REFRESH_UNAVAILABLE");
      plans[index] = result.entry?.plan ?? null;
      const text = result.hookText;
      if (text && next.size < HOOK_PLAN_TEXT_CACHE_ROLE_FILES && bytes + text.size <= HOOK_PLAN_TEXT_CACHE_ROLE_BYTES) {
        next.set(file, text);
        bytes += text.size;
      }
    }
  }));
  const catalog = uniquePlans(plans.filter((plan): plan is PlanItem => plan !== null));
  // Remember only checked, valid text. Parsing and history checks still run for
  // every reply, preserving legacy defaults and sidecar changes.
  hookPlanTextCache.delete(roleKey);
  if (next.size) hookPlanTextCache.set(roleKey, next);
  if (hookPlanTextCache.size > HOOK_PLAN_TEXT_CACHE_ROLE_LIMIT) {
    hookPlanTextCache.delete(hookPlanTextCache.keys().next().value!);
  }
  return catalog;
}

/** Memory-only recall projection. Undefined is an explicit cold state. */
export function roleKnowledgeSnapshotFromPublishedCatalog(
  roleDir: string,
  messageText: string,
  options: RoleKnowledgeSnapshotOptions = {}
): RoleKnowledgeSnapshot | undefined {
  const catalog = publishedRoleKnowledgeCatalogSnapshot(roleDir);
  if (!catalog) return undefined;
  return buildRoleKnowledgeSnapshot(roleDir, messageText, {
    ...options,
    archiveCompletedPlans: false,
    includePendingConsolidation: false,
    touchViewedAt: false
  }, catalog, false);
}

function indexTypeLabel(type: RoleKnowledgeItemType): string {
  if (type === "plan") return "计划";
  if (type === "recent_memory") return "近期记忆";
  if (type === "role_skill") return "角色技能";
  return "沉淀记忆";
}

export function indexLines<T extends { id: string; title: string }>(items: T[], empty = "- 暂无"): string {
  if (items.length === 0) return empty;
  return items.map((item) => {
    const type = "type" in item ? (item as T & { type?: RoleKnowledgeItemType }).type : undefined;
    const prefix = type ? `[${indexTypeLabel(type)}] ` : "";
    return `- ${prefix}${item.id}：${item.title}`;
  }).join("\n");
}
