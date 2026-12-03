import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {getTimeoutMs} from '@rabiroute/host-api/shared/timeoutSettings';
import type {AgentManagerApiContext,AgentScanOptions,AgentScanResult,AgentScanSession,AgentSessionPage,AgentSessionPageQuery,AgentScanProject,AgentScanPerformanceOperation,CopilotSessionEntry,AstrbotSessionScan,AstrbotLoginTestRequest,MarvisOpenRequest} from '@rabiroute/host-api/agentAdapters/managerTypes';
import {resolvePersistedProjectPath} from '@rabiroute/host-api/shared/projectPaths';
import {agentScanManifestFields,getRuntimeList,projectOptionsFromPaths,normalizeComparablePath,checkHttpEndpoint,collectAgentCwdOptions} from '@rabiroute/host-api/agentAdapters/managerScanShared';
import {listDshModels,listDshAgentPresets,listDshSessions,type DshModelCatalogEntry} from '../dshSessionBridge.js';import {discoverLocalDsh,type DshLocalDiscovery} from '../dshDiscovery.js';
import { DshConnectionError } from "../dshConnectionStore.js";
export async function scanDshAgentAdapter(
  ctx: AgentManagerApiContext,
  options: Pick<AgentScanOptions, "dshLimit" | "dshOffset" | "dshQuery" | "dshBaseUrl"> = {}
): Promise<{ agents: { dsh: AgentScanResult }; cwdOptions: string[] }> {
  const dshLimit = Math.max(1, Math.min(500, Math.floor(options.dshLimit ?? 200)));
  const dshOffset = Math.max(0, Math.floor(options.dshOffset ?? 0));
  const dshQuery = String(options.dshQuery || "").trim() || undefined;
  const runtimes = getRuntimeList(ctx);
  const checkEndpoint = ctx.checkHttpEndpoint ?? checkHttpEndpoint;
  const discovery = ctx.discoverLocalDsh?.() ?? discoverLocalDsh();
  const selectedBaseUrl = options.dshBaseUrl?.trim().replace(/\/+$/, "");
  const configuredDshUrls = runtimes.flatMap((runtime) => {
    const url = runtime.definition.dshBaseUrl?.trim().replace(/\/+$/, "");
    return url ? [url] : [];
  });
  const dshUrls = [...new Set([
    selectedBaseUrl,
    ...discovery.discoveredBaseUrls,
    ...configuredDshUrls
  ].filter((url): url is string => Boolean(url)))];
  const dshEndpoints = await Promise.all(dshUrls.map(async (url) => ({
    label: url.includes("127.0.0.1") || url.includes("localhost") ? "本机 DSH apiproxy" : "DSH apiproxy",
    url,
    // DSH can be busy loading its catalog; a 1.2-second generic probe must not
    // prevent the authenticated session lookup from even attempting recovery.
    healthy: await checkEndpoint(url, getTimeoutMs("agent.dsh.probe", 10000))
  })));
  const healthyLocal = dshEndpoints.find((endpoint) => endpoint.healthy && discovery.discoveredBaseUrls.includes(endpoint.url));
  const dshBaseUrl = selectedBaseUrl || healthyLocal?.url || discovery.discoveredBaseUrls[0] || configuredDshUrls[0] || "";
  const selectedEndpoint = dshEndpoints.find((endpoint) => endpoint.url === dshBaseUrl);
  if (selectedEndpoint && !selectedEndpoint.healthy && discovery.discoveredBaseUrls.includes(dshBaseUrl)) {
    // The owner's launch log can become visible before its HTTP listener is ready.
    await new Promise((resolve) => setTimeout(resolve, 250));
    selectedEndpoint.healthy = await checkEndpoint(dshBaseUrl, getTimeoutMs("agent.dsh.recoveryProbe", 2000));
  }
  const dshEndpointHealthy = selectedEndpoint?.healthy === true;
  const shouldReadDshModels = dshEndpointHealthy && (
    ctx.listDshModels != null
    || (ctx.dshSessions == null && ctx.listDshSessions == null)
  );
  const modelCatalogPromise = shouldReadDshModels
    ? (ctx.listDshModels ?? listDshModels)(dshBaseUrl)
        .then((catalog) => ({ catalog, error: "" }))
        .catch((error) => ({ catalog: { models: [], warnings: [] }, error: error instanceof Error ? error.message : String(error) }))
    : Promise.resolve({ catalog: { models: [], warnings: [] }, error: "" });
  const presetCatalogPromise = dshEndpointHealthy && (ctx.listDshAgentPresets || (ctx.dshSessions == null && ctx.listDshSessions == null))
    ? (ctx.listDshAgentPresets ?? listDshAgentPresets)(dshBaseUrl)
        .then(presets => ({ presets, error: "" }))
        .catch(error => ({ presets: [], error: error instanceof Error ? error.message : String(error) }))
    : Promise.resolve({ presets: [], error: "" });
  const directoryWarnings: string[] = [];
  let dshSessionWarning = "";
  let sessionCatalogRead = ctx.dshSessions != null && dshEndpointHealthy;
  let auth: AgentScanResult["auth"];
  let rawDshSessions: AgentScanSession[] = ctx.dshSessions ?? [];
  if (dshBaseUrl && !ctx.dshSessions && (ctx.listDshSessions || dshEndpointHealthy)) {
    try {
      const listSessions = ctx.listDshSessions ?? (async (query: AgentSessionPageQuery & { baseUrl: string }) => (
        await listDshSessions({
          baseUrl: query.baseUrl,
          query: query.query,
          limit: query.limit,
          offset: query.offset,
          onWarning: warning => directoryWarnings.push(warning)
        })
      ).map((session) => ({
        id: session.id,
        name: session.title,
        projectPath: session.cwd,
        updatedAt: session.updatedAt
      })));
      const query = {
        baseUrl: dshBaseUrl,
        limit: dshLimit + 1,
        offset: dshOffset,
        query: dshQuery
      };
      try {
        rawDshSessions = await listSessions(query);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/HTTP 404\b/i.test(message)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 150));
        rawDshSessions = await listSessions(query);
      }
      sessionCatalogRead = true;
      auth = { required: true, loggedIn: true, message: "已读取当前 DSH 实例的会话目录。" };
    } catch (error) {
      if (error instanceof DshConnectionError && error.status === 401) {
        auth = { required: true, loggedIn: false, message: "请在连接设置中重新授权 DSH。" };
      }
      dshSessionWarning = `读取 DSH 会话失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const dshHasMore = rawDshSessions.length > dshLimit;
  const dshSessions = rawDshSessions.slice(0, dshLimit);
  const dshSessionPage: AgentSessionPage = {
    offset: dshOffset,
    limit: dshLimit,
    returned: dshSessions.length,
    hasMore: dshHasMore,
    ...(dshHasMore ? { nextOffset: dshOffset + dshSessions.length } : {})
  };
  const configuredDshCwds = runtimes
    .map((runtime) => resolvePersistedProjectPath(runtime.definition.dshCwd, ctx.rootDir))
    .filter((value): value is string => Boolean(value));
  const dshProjects = projectOptionsFromPaths([
    ...configuredDshCwds,
    ...dshSessions.map((session) => session.projectPath).filter((value): value is string => Boolean(value))
  ]);
  // Base connectivity belongs to the DSH owner API, not optional Rabi UI/tools.
  const modelRead = await modelCatalogPromise;
  const presetRead = await presetCatalogPromise;
  return {
    agents: { dsh: {
      ...agentScanManifestFields("dsh", ctx.manifest),
      installed: discovery.installed || dshEndpoints.some((endpoint) => endpoint.healthy),
      ...(auth ? { auth } : {}),
      ...(discovery.installCandidates.length ? { installCandidates: discovery.installCandidates } : {}),
      endpoints: dshEndpoints,
      projects: dshProjects,
      sessions: dshSessions,
      sessionPage: dshSessionPage,
      agentPresets: presetRead.presets,
      models: modelRead.catalog.models.map((model) => ({
        id: model.id,
        name: model.name,
        provider: model.provider,
        providerName: model.providerName,
        ...(model.description ? { description: model.description } : {}),
        ...(model.defaultReasoningEffort ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
        reasoningEfforts: model.reasoningEfforts
      })),
      warnings: [
        ...directoryWarnings,
        ...(presetRead.error ? [`读取 DSH 会话模式失败：${presetRead.error}`] : []),
        ...(modelRead.error ? [`读取 DSH 模型目录失败：${modelRead.error}`] : []),
        ...modelRead.catalog.warnings.map((warning) => `DSH 模型目录：${warning}`),
        ...(dshSessionWarning ? [dshSessionWarning] : []),
        ...discovery.warnings,
        ...(!dshBaseUrl ? ["未配置或发现 DSH owner 地址；请填写 dshBaseUrl，不猜测端口。"]
          : dshEndpointHealthy || auth?.loggedIn ? []
          : healthyLocal ? [`已保存的 DSH 地址 ${dshBaseUrl} 未响应；本机扫描到 ${healthyLocal.url}。请确认实例后选择地址并重新扫描。`]
          : [`DSH apiproxy 不可用：${dshBaseUrl} 未响应。请确认 DSH 的运行地址后重新扫描。`]),
        ...(sessionCatalogRead && dshOffset === 0 && !dshQuery && dshSessions.length === 0 && directoryWarnings.length === 0
          ? ["当前 DSH 会话目录为空；可按名称和工作目录创建会话。"] : [])
      ]
    } },
    cwdOptions: dshProjects.map((project) => project.path)
  };
}
