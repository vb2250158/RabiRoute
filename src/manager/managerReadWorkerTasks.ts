import { planReadFence } from "../planReadInvalidation.js";

import { buildRoleSkillArchive, RoleSkillArchiveError } from "../plugins/io.rabiroute.manager.persona/src/manager/roleSkillArchive.js";
import type { KnowledgeInventory } from "./knowledgeSearchStorage.js";
import fs from "node:fs";
import path from "node:path";
import {
  queryPersonaVoiceTranscriptViews,
  type PersonaVoiceTranscriptQuery
} from "../plugins/io.rabiroute.manager.persona/src/personaVoiceTranscriptView.js";
import { readPersonaPlanWorkflow, readPersonaPlanWorkflowAsync } from "../personaPlanWorkflow.js";
import {
  getPlan,
  getPlanAsync,
  readPlanPointCandidateHint,
  validatePlanPointCandidateHint,
  getRoleSkill,
  listActiveRecentMemories,
  listArchivedMemories,
  listConsolidatedMemories,
  listConsolidationRuns,
  listPlanHistory,
  listRoleSkills,
  readPlanCatalogDiagnostics,
  readPlanPageCatalogInWorker,
  readRoleKnowledgeCatalogSnapshot,
  roleKnowledgeFileCountsInWorker,
  roleMemoryCounts,
  presentRoleMemories,
  readRecentMemoryFromStorageInWorker,
  readRoleMemoryCatalogsInWorker,
  readRecentMemoryCatalogInWorker,
  readRoleMemoryCatalogDiagnostics,
  publishedRolePlanPackageRecoverySnapshot,
  type RoleMemoryCatalogs,
  type RoleKnowledgeCatalogSnapshot
} from "../roleKnowledge.js";
import { listPlanFeedback, planFeedbackSummary } from "../planFeedback.js";
import { listPlanFeedbackFromSnapshot } from "../planFeedbackStore.js";
import { readPlanStorageInventoryHash, readPlanStoragePackageSnapshot } from "../planStorageRepository.js";
import { readRolePanelTimeline } from "../rolePanelTimeline.js";
import { readRoleChat, type RoleChatPageOptions } from "../roleChatLedger.js";
import type { RecentMessageContextQuery } from "../messageContextStore.js";
import { readMessageProcessingProjection, type MessageProcessingReadInput } from "./messageProcessingReadProjection.js";
import { roleFolderPath } from "../shared/routePaths.js";
import { sanitizeRoleId } from "../shared/routeIdentity.js";
import { storageInventoryRevisionToken, storageRevisionToken } from "../shared/storageRevision.js";
import { paginateRoleMemory, paginateRolePlans, summarizeRolePlan } from "../roleKnowledgePagination.js";
import { presentPlans, sortKnowledgeByUpdatedAt } from "../roleKnowledgePresentation.js";
import type { PlanReadFence } from "../planReadInvalidation.js";
const planPagePresentations = new WeakMap<object, { workflow: string; plans: ReturnType<typeof presentPlans> }>();
import type {
  PerformanceMonitoringConfig,
  PerformanceSample,
  PerformanceStoreStatus
} from "../shared/performanceContract.js";
import { buildPerformanceSummary, isPerformanceSample } from "./performanceStore.js";
import { listOpenPlanFeedbackRecoveryCandidates } from "./planFeedbackRecoveryDiscovery.js";
import type { GatewayDiagnosticsWorkerInput } from "./gatewayDiagnosticsSnapshot.js";
import { readGatewayStatusInWorker } from "./gatewayStatusSnapshot.js";

import { verifyCriticalProjectFactRecord, type CriticalProjectFactRecordVerificationInput } from "../messageProcessing/criticalFactRecord.js";
import { readCodexHookContextInputAsync, readCodexHookKnowledgeBatch, readCodexHookPlanCatalog,
  type CodexHookContextReadRequest, type CodexHookKnowledgeBatch, type CodexHookRoleStorageFailure } from "./codexHookContextRead.js";
import { RoleLifecycleError } from "../roleLifecycle.js";

export type ManagerReadWorkerTask =
  | { type: "role_recent_memory_catalog"; roleDir: string }
  | { type: "role_memory_catalogs"; roleDir: string }
  | { type: "codex_hook_context_read"; input: CodexHookContextReadRequest }
  | { type: "codex_hook_plan_catalog"; roleDir: string; archive: boolean }
  | { type: "codex_hook_knowledge_batch"; batch: CodexHookKnowledgeBatch }
  | { type: "critical_fact_record_verify"; input: CriticalProjectFactRecordVerificationInput }
  | { type: "all_day_recording_read"; input: import("./allDayRecordingReadStorage.js").AllDayReadJob }
  | { type: "gateway_status_snapshot"; statusPath: string }
  | { type: "desktop_pet_catalog"; roleId: string; roleDir: string; cacheRoot: string; options: import("../plugins/io.rabiroute.manager.desktop-pet/src/manager/desktopPetRoutes.js").DesktopPetPackCatalogOptions }
  | { type: "message_history_search"; roleDir: string; query: RecentMessageContextQuery; indexPath?: string;
    target?: import("../messageHistorySearchIndex.js").MessageHistorySearchTarget;
    proof?: import("../messageHistorySourceVersion.js").MessageHistoryAppendProof; visibilityDeadlineAt?: number;
    ownerTarget?: import("../messageHistorySourceVersion.js").MessageHistoryOwnerTarget }
  | { type: "message_history_index"; roleDir: string; indexPath?: string }
  | { type: "conversation_window"; dataDir: string; filter: import("../conversationMessageQuery.js").ConversationWindowFilter; query: { afterSequence?: number; limit: number } }
  | { type: "message_processing_send_context"; input: MessageProcessingReadInput }
  | { type: "knowledge_search_delta"; roleDir: string; previous: KnowledgeInventory }
  | {
      type: "gateway_diagnostics_snapshot";
      input: GatewayDiagnosticsWorkerInput;
    }
  | {
      type: "persona_voice_transcripts";
      roleDir: string;
      query: PersonaVoiceTranscriptQuery;
    }
  | {
      type: "plan_feedback_recovery_candidates";
      rolesRoot: string;
    }
  | {
      type: "role_directories";
      rolesRoot: string;
    }
  | {
      type: "role_panel_timeline_read";
      rolesRoot: string;
      roleId: string;
      limit: number;
    }
  | {
      type: "role_chat_read";
      roleDir: string;
      query: RoleChatPageOptions;
    }
  | {
      type: "role_knowledge_catalog_snapshot";
      roleDir: string;
    }
  | {
      type: "role_plan_catalog";
      roleDir: string;
      fence?: import("../planReadInvalidation.js").PlanReadFence;
    }
  | {
      type: "role_plan_workflow";
      roleDir: string;
    }
  | {
      type: "role_plan_page";
      bindingScope?: import("../planWorkspaceQuery.js").PlanBindingScope;
      roleDir: string;
      fence: PlanReadFence;
      authoritative?: boolean;
      cursor: string;
      limit: number;
      view?: "current" | "plans" | "archived";
      query: string;
      sort: "status" | "updated" | "importance" | "urgency";
      statuses: string[];
      tags: string[];
      includeFacets: boolean;
      summary: boolean;
    }
  | {
      type: "role_plan_detail" | "role_plan_history" | "role_plan_feedback";
      roleDir: string;
      planId: string;
    }
  | {
      type: "role_storage_plan_projection" | "role_storage_plan_feedback_projection";
      roleDir: string;
      planId: string;
      /** Private physical candidates, never an HTTP input or cached PlanItem. */
      candidateFiles?: string[];
    }
  | { type: "role_plan_point_hint"; roleDir: string; planId: string; fence: PlanReadFence; token?: string }
  | {
      type: "role_knowledge_file_counts";
      roleDir: string;
    }
  | {
      type: "role_skill_catalog";
      roleDir: string;
      skillId?: string;
    }
  | {
      type: "role_skill_archive";
      roleDir: string;
      skillId: string;
      /** Parent-owned private lease, never taken from HTTP input. */
      outputPath: string;
    }
  | {
      type: "role_consolidation_runs";
      roleDir: string;
      runId?: string;
    }
  | {
      type: "role_storage_consolidation_projection";
      roleDir: string;
      runId: string;
    }
  | {
      type: "role_memory_catalog";
      roleDir: string;
      kind: "recent" | "consolidated" | "archived";
      memoryId?: string;
    }
  | {
      type: "role_storage_memory_projection";
      roleDir: string;
      memoryId: string;
      fresh?: boolean;
    }
  | {
      type: "role_memory_page";
      catalogs?: RoleMemoryCatalogs;
      roleDir: string;
      kind: "recent" | "consolidated" | "archived";
      cursor: string;
      limit: number;
      query: string;
    }
  | {
      type: "role_memory_overview";
      roleDir: string;
    }
  | {
      type: "role_memory_counts";
      roleDir: string;
    }
  | {
      type: "performance_summary";
      logDirectory: string;
      rangeMs: number;
      config: PerformanceMonitoringConfig;
      status: PerformanceStoreStatus;
    }
  | {
      type: "performance_logs";
      logDirectory: string;
      limit: number;
      status: PerformanceStoreStatus;
    };

export type ManagerReadWorkerResponse =
  | { ok: true; value: unknown }
  | { ok: false; message: string; stack?: string };

export type ManagerReadWorkerRequest = {
  timeoutOverrides?: Record<string, number>;
  requestId: string;
  task: ManagerReadWorkerTask;
};

export type ManagerReadWorkerMessage = { type: "ready" } | (ManagerReadWorkerResponse & {
  requestId: string;
});

function performanceShardStart(filename: string): number {
  const match = filename.match(/^performance-(\d{4})-(\d{2})-(\d{2})-(\d{2})\.jsonl$/);
  if (!match) return Number.NaN;
  return Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:00:00.000Z`);
}

function parsePerformanceLines(content: string): PerformanceSample[] {
  const samples: PerformanceSample[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as unknown;
      if (isPerformanceSample(value)) samples.push(value);
    } catch {
      // A partially written final line is ignored.
    }
  }
  return samples;
}

async function planStorageRevision(roleDir: string, plan: { id: string; status: string; archiveStatus: string }): Promise<string> {
  const inventoryHash = await readPlanStorageInventoryHash(
    roleDir,
    plan.id,
    plan.archiveStatus === "已归档" ? "archive" : "active"
  );
  return storageInventoryRevisionToken(inventoryHash);
}

async function performanceLogFiles(logDirectory: string): Promise<string[]> {
  const entries = await fs.promises.readdir(logDirectory, { withFileTypes: true });
  return entries
    .filter(entry => entry.isFile() && /^performance-\d{4}-\d{2}-\d{2}-\d{2}\.jsonl$/.test(entry.name))
    .map(entry => entry.name)
    .sort();
}

async function readPerformanceSummarySamples(logDirectory: string, rangeMs: number): Promise<PerformanceSample[]> {
  const safeRangeMs = Math.min(48 * 60 * 60 * 1_000, Math.max(60_000, rangeMs));
  const from = Date.now() - safeRangeMs;
  const filenames = (await performanceLogFiles(logDirectory))
    .filter(filename => performanceShardStart(filename) + 60 * 60 * 1_000 >= from);
  const samples: PerformanceSample[] = [];
  for (const filename of filenames) {
    const content = await fs.promises.readFile(path.join(logDirectory, filename), "utf8");
    for (const sample of parsePerformanceLines(content)) {
      if (Date.parse(sample.time) >= from) samples.push(sample);
    }
  }
  return samples.sort((left, right) => left.time.localeCompare(right.time));
}

async function readRecentPerformanceSamples(logDirectory: string, limit: number): Promise<PerformanceSample[]> {
  const safeLimit = Math.min(1_000, Math.max(1, Math.floor(limit) || 100));
  const filenames = (await performanceLogFiles(logDirectory)).reverse();
  let samples: PerformanceSample[] = [];
  for (const filename of filenames) {
    const content = await fs.promises.readFile(path.join(logDirectory, filename), "utf8");
    samples = [...parsePerformanceLines(content), ...samples];
    if (samples.length >= safeLimit) break;
  }
  return samples
    .sort((left, right) => left.time.localeCompare(right.time))
    .slice(-safeLimit);
}

export async function execute(task: Exclude<ManagerReadWorkerTask, { type: "message_history_search" | "message_history_index" | "knowledge_search_delta" | "conversation_window" }>): Promise<unknown> {
  switch (task.type) {
    case "all_day_recording_read": {
      const { readAllDayStorage } = await import("./allDayRecordingReadStorage.js");
      return readAllDayStorage(task.input);
    }
    case "gateway_status_snapshot":
      return readGatewayStatusInWorker(task.statusPath);
    case "desktop_pet_catalog": {
      const { listDesktopPetPacks } = await import("../plugins/io.rabiroute.manager.desktop-pet/src/manager/desktopPetRoutes.js");
      return listDesktopPetPacks(task.roleId, task.roleDir, task.cacheRoot, task.options);
    }
    case "gateway_diagnostics_snapshot": {
      const { buildGatewayDiagnosticsWorkerSnapshot } = await import("./controlPlaneRoutes.js");
      return buildGatewayDiagnosticsWorkerSnapshot(task.input);
    }
    case "persona_voice_transcripts":
      return queryPersonaVoiceTranscriptViews(task.roleDir, task.query);
    case "message_processing_send_context":
      return readMessageProcessingProjection(task.input);
    case "plan_feedback_recovery_candidates":
      return await listOpenPlanFeedbackRecoveryCandidates(task.rolesRoot);
    case "role_directories":
      return fs.readdirSync(task.rolesRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(task.rolesRoot, entry.name));
    case "role_panel_timeline_read": {
      const roleId = sanitizeRoleId(task.roleId);
      if (!roleId || roleId !== task.roleId) throw new Error("Role panel timeline roleId is invalid.");
      const limit = Math.min(5_000, Math.max(1, Math.floor(task.limit) || 120));
      return readRolePanelTimeline(roleFolderPath(task.rolesRoot, roleId), limit);
    }
    case "role_chat_read":
      return readRoleChat(task.roleDir, task.query);
    case "critical_fact_record_verify":
      verifyCriticalProjectFactRecord(task.input);
      return true;
    case "codex_hook_context_read":
    case "codex_hook_knowledge_batch":
    case "codex_hook_plan_catalog": {
      try {
        if (task.type === "codex_hook_context_read") return await readCodexHookContextInputAsync(task.input);
        if (task.type === "codex_hook_knowledge_batch") return await readCodexHookKnowledgeBatch(task.batch);
        return await readCodexHookPlanCatalog(task.roleDir, task.archive);
      }
      catch (error) {
        if (error instanceof RoleLifecycleError && (error.code === "ROLE_STORAGE_WAIT_TIMEOUT" || error.code === "ROLE_STORAGE_UNAVAILABLE")) {
          return { kind: "role_storage_failure", code: error.code } satisfies CodexHookRoleStorageFailure;
        }
        throw error;
      }
    }
    case "role_knowledge_catalog_snapshot":
      return readRoleKnowledgeCatalogSnapshot(task.roleDir) satisfies RoleKnowledgeCatalogSnapshot;
    case "role_plan_catalog": {
      const plans = await readPlanPageCatalogInWorker(task.roleDir, task.fence ?? planReadFence(task.roleDir));
      const diagnostics = readPlanCatalogDiagnostics(task.roleDir);
      return {
        plans,
        ...(diagnostics.length ? { partial: true as const, diagnostics } : {}),
        planRecovery: publishedRolePlanPackageRecoverySnapshot(task.roleDir),
        approvalByPlanId: Object.fromEntries(
          plans.map(plan => [plan.id, planFeedbackSummary(task.roleDir, plan.id)])
        )
      };
    }
    case "role_plan_workflow":
      return readPersonaPlanWorkflowAsync(task.roleDir);
    case "role_plan_page": {
      const workflow = readPersonaPlanWorkflow(task.roleDir)?.workflow;
      if (!workflow) throw new Error(`PLAN_STATUS_CONFIG_MISSING: ${task.roleDir}`);
      const catalog = await readPlanPageCatalogInWorker(task.roleDir, task.fence, task.authoritative);
      const workflowKey = JSON.stringify(workflow);
      let presentation = planPagePresentations.get(catalog);
      if (!presentation || presentation.workflow !== workflowKey) {
        presentation = { workflow: workflowKey, plans: presentPlans(catalog, workflow) };
        planPagePresentations.set(catalog, presentation);
      }
      const page = paginateRolePlans(
        presentation.plans,
        task.cursor,
        task.limit,
        {
          bindingScope: task.bindingScope,
          view: task.view,
          query: task.query,
          sort: task.sort,
          statuses: task.statuses,
          tags: task.tags,
          includeFacets: task.includeFacets
        }
      );
      return {
        ...page,
        ...(readPlanCatalogDiagnostics(task.roleDir).length ? { partial: true as const, diagnostics: readPlanCatalogDiagnostics(task.roleDir) } : {}),
        planRecovery: publishedRolePlanPackageRecoverySnapshot(task.roleDir),
        // The overview asks for summary rows. Do not touch every plan's feedback
        // directory before returning one eight-row page.
        items: task.summary
          ? page.items.map(summarizeRolePlan)
          : page.items.map(plan => ({ ...plan, approval: planFeedbackSummary(task.roleDir, plan.id) }))
      };
    }
    case "role_plan_detail": {
      const plan = getPlan(task.roleDir, task.planId);
      return plan ? { plan, approval: planFeedbackSummary(task.roleDir, plan.id) } : null;
    }
    case "role_plan_point_hint": {
      // Native watcher callbacks may invalidate the memory snapshot; this is not an OS flush guarantee.
      await new Promise<void>(resolve => setImmediate(resolve));
      return task.token === undefined
        ? readPlanPointCandidateHint(task.roleDir, task.planId, task.fence) ?? null
        : validatePlanPointCandidateHint(task.roleDir, task.planId, task.fence, task.token);
    }
    case "role_storage_plan_projection": {
      let hintAccepted = task.candidateFiles !== undefined;
      const plan = await getPlanAsync(task.roleDir, task.planId, {
        candidateFiles: task.candidateFiles, onHintRejected: () => { hintAccepted = false; }
      });
      let value = null;
      if (plan) {
        const storagePackage = readPlanStoragePackageSnapshot(task.roleDir, plan.id,
          plan.archiveStatus === "已归档" ? "archive" : "active");
        const feedback = storagePackage.files.find(file => file.path === "feedback.jsonl");
        const directory = path.dirname(path.join(task.roleDir, "plans", storagePackage.bucket,
          storagePackage.storageId, "plan.json"));
        const records = listPlanFeedbackFromSnapshot(feedback?.content.toString("utf8") ?? "", directory, plan.id);
        value = {
          plan,
          revision: storageInventoryRevisionToken(storagePackage.inventoryHash),
          approval: { count: records.length, latest: records[0] }
        };
      }
      return task.candidateFiles === undefined ? value : { value, hintAccepted };
    }
    case "role_plan_history": {
      const plan = getPlan(task.roleDir, task.planId);
      return plan ? { plan, records: listPlanHistory(task.roleDir, plan.id) } : null;
    }
    case "role_plan_feedback": {
      const plan = getPlan(task.roleDir, task.planId);
      if (!plan) return null;
      const records = listPlanFeedback(task.roleDir, plan.id);
      return { plan, records };
    }
    case "role_storage_plan_feedback_projection": {
      const plan = await getPlanAsync(task.roleDir, task.planId);
      if (!plan) return null;
      const records = listPlanFeedback(task.roleDir, plan.id);
      return {
        plan,
        planRevision: await planStorageRevision(task.roleDir, plan),
        records,
        recordRevisions: Object.fromEntries(records.map(record => [record.id, storageRevisionToken(record)]))
      };
    }
    case "role_knowledge_file_counts":
      return await roleKnowledgeFileCountsInWorker(task.roleDir);
    case "role_skill_catalog":
      return task.skillId ? getRoleSkill(task.roleDir, task.skillId) ?? null : listRoleSkills(task.roleDir);
    case "role_skill_archive": {
      try {
        return { ok: true, ...await buildRoleSkillArchive(task.roleDir, task.skillId, task.outputPath) };
      } catch (error) {
        if (error instanceof RoleSkillArchiveError) return { ok: false, code: error.code };
        throw error;
      }
    }
    case "role_consolidation_runs": {
      const runs = listConsolidationRuns(task.roleDir);
      return task.runId ? runs.find(run => run.id === task.runId) ?? null : runs;
    }
    case "role_storage_consolidation_projection": {
      const run = listConsolidationRuns(task.roleDir).find(item => item.id === task.runId) ?? null;
      return run ? { run, revision: storageRevisionToken(run) } : null;
    }
    case "role_memory_catalog": {
      if (task.kind === "recent" || task.kind === "archived") {
        const source = task.kind === "archived"
          ? listArchivedMemories(task.roleDir)
          : listActiveRecentMemories(task.roleDir);
        if (task.memoryId && !source.some(item => item.id === task.memoryId)) return null;
        const presented = presentRoleMemories(
          task.roleDir,
          sortKnowledgeByUpdatedAt(source),
          "recent"
        );
        return task.memoryId
          ? presented.find((item) => item.id === task.memoryId) ?? null
          : presented;
      }
      const source = listConsolidatedMemories(task.roleDir);
      if (task.memoryId && !source.some(item => item.id === task.memoryId)) return null;
      const presented = presentRoleMemories(
        task.roleDir,
        sortKnowledgeByUpdatedAt(source),
        "consolidated"
      );
      return task.memoryId
        ? presented.find((item) => item.id === task.memoryId) ?? null
        : presented;
    }
    case "role_storage_memory_projection": {
      const memory = (task.fresh
        ? readRecentMemoryFromStorageInWorker(task.roleDir, task.memoryId)
        : listActiveRecentMemories(task.roleDir).find(item => item.id === task.memoryId)) ?? null;
      if (!memory) return null;
      const projection = presentRoleMemories(task.roleDir, [memory], "recent")[0];
      return projection ? { memory: projection, revision: storageRevisionToken(memory) } : null;
    }
    case "role_memory_page": {
      const catalog = task.catalogs ?? await readRoleMemoryCatalogsInWorker(task.roleDir);
      if (catalog.roleDir !== path.resolve(task.roleDir)) throw new Error("Physical memory catalog belongs to another persona.");
      const items = task.kind === "consolidated"
        ? presentRoleMemories(task.roleDir, sortKnowledgeByUpdatedAt(catalog.consolidated), "consolidated")
        : presentRoleMemories(
          task.roleDir,
            sortKnowledgeByUpdatedAt(catalog.recent.filter(item => task.kind === "archived" ? Boolean(item.consolidatedAt) : !item.consolidatedAt)),
          "recent"
        );
      return paginateRoleMemory(items, task.cursor, task.limit, task.query, catalog.counts);
    }
    case "role_memory_overview": {
      const overview = {
        recent: presentRoleMemories(task.roleDir, sortKnowledgeByUpdatedAt(listActiveRecentMemories(task.roleDir)), "recent"),
        consolidated: presentRoleMemories(task.roleDir, sortKnowledgeByUpdatedAt(listConsolidatedMemories(task.roleDir)), "consolidated"),
        archived: presentRoleMemories(task.roleDir, sortKnowledgeByUpdatedAt(listArchivedMemories(task.roleDir)), "recent"),
        consolidationRuns: listConsolidationRuns(task.roleDir)
      };
      const issues = readRoleMemoryCatalogDiagnostics(task.roleDir);
      return { ...overview, partial: issues.length > 0, issues };
    }
    case "role_memory_counts":
      return (await readRoleMemoryCatalogsInWorker(task.roleDir)).counts;
    case "role_memory_catalogs":
      return readRoleMemoryCatalogsInWorker(task.roleDir);
    case "role_recent_memory_catalog":
      return readRecentMemoryCatalogInWorker(task.roleDir);
    case "performance_summary": {
      const samples = await readPerformanceSummarySamples(task.logDirectory, task.rangeMs);
      return JSON.stringify({
        code: 0,
        data: buildPerformanceSummary(samples, task.rangeMs, task.config, task.status)
      });
    }
    case "performance_logs": {
      const samples = await readRecentPerformanceSamples(task.logDirectory, task.limit);
      return JSON.stringify({ code: 0, data: samples, status: task.status });
    }
  }
  throw new Error("Unsupported Manager read task.");
}
