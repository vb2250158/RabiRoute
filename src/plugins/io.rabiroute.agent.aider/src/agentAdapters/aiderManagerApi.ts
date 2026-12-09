import fs from "node:fs";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanProject,
  AgentScanResult
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  agentScanManifestFields,
  collectAgentCwdOptions,
  getRuntimeList,
  projectOptionsFromPaths
} from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  AIDER_KEYS_DOC_URL,
  AIDER_OPTIONS_DOC_URL,
  AIDER_SCRIPTING_DOC_URL,
  AIDER_INSTALL_DOC_URL,
  AIDER_INSTALL_COMMANDS,
  aiderManualCommands,
  discoverAiderEnvironment,
  type AiderDeliveryCapabilities,
  type AiderEnvironment
} from "../aiderDiscovery.js";
import { redactAiderArgs } from "../aiderContract.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type AiderScanDetail = Readonly<{
  cli: AiderEnvironment["cli"];
  credentials: AiderEnvironment["credentials"];
  model: string;
  modelSource: AiderEnvironment["modelSource"];
  gitMode: AiderEnvironment["gitMode"];
  extraArgs: readonly string[];
  extraArgsError?: string;
  capabilities: AiderDeliveryCapabilities;
  paths: Readonly<{
    stateRoot: string;
    cacheDir: string;
    configFiles: readonly { path: string; exists: boolean }[];
    envFiles: readonly { path: string; exists: boolean }[];
  }>;
  projects: readonly {
    path: string;
    updatedAt?: string;
    insideGitRepository: boolean;
    hasChatHistory: boolean;
    hasInputHistory: boolean;
  }[];
  install: Readonly<{
    docsUrl: string;
    keysUrl: string;
    scriptingUrl: string;
    optionsUrl: string;
    commands: Readonly<Record<string, string>>;
  }>;
}>;

export type AiderScanResult = AgentScanResult & Readonly<{ aider: AiderScanDetail }>;

export type AiderScanResponse = Readonly<{
  agents: { aider: AiderScanResult };
  cwdOptions: string[];
}>;

/** Test seam only: production always uses the native discovery above. */
export type AiderScanDeps = Readonly<{ discover?: typeof discoverAiderEnvironment }>;

function routeAiderBins(ctx: AgentManagerApiContext): string[] {
  const bins: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const bin = definition?.aiderBin;
    if (typeof bin === "string" && bin.trim()) bins.push(bin.trim());
  }
  return [...new Set(bins)];
}

function routeAiderField(ctx: AgentManagerApiContext, field: string): string {
  const values: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const value = definition?.[field];
    if (typeof value === "string" && value.trim()) values.push(value.trim());
  }
  return values[0] ?? "";
}

function missingRouteBinWarning(routeBins: readonly string[]): string[] {
  const missing = routeBins.filter(bin => !fs.existsSync(bin));
  return missing.length
    ? missing.map(bin => `当前 Route 指定的 aider 路径不存在：${bin}。请重新扫描并改回安装目录或 PATH 里的 aider。`)
    : [];
}

function candidateEntries(environment: AiderEnvironment, routeBins: readonly string[]): Array<{ label: string; path?: string; url?: string }> {
  const candidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (environment.cli.bin) {
    const label = environment.cli.binSource === "python-module" ? "通过 python -m aider 启动" : `已发现 ${environment.cli.binSource === "route" ? "Route 指定" : "本机"} aider`;
    candidates.push({ label, path: environment.cli.bin });
  }
  for (const bin of routeBins) candidates.push({ label: "Route 指定路径", path: bin });
  candidates.push({ label: "Aider 安装文档", url: AIDER_INSTALL_DOC_URL });
  candidates.push({ label: "模型与 API key 文档", url: AIDER_KEYS_DOC_URL });
  return candidates;
}

function authMessage(environment: AiderEnvironment): string {
  if (!environment.cli.detected) {
    return `未检测到 aider 可执行入口，无法投递；先执行 ${AIDER_INSTALL_COMMANDS.recommended} 与 ${AIDER_INSTALL_COMMANDS.recommendedStep2}。`;
  }
  return environment.credentials.message;
}

/**
 * Read-only scan owned by this package.
 *
 * Aider has no session surface, so `sessions` is always empty and the capability
 * block says so explicitly; the card must not render a session picker. Projects
 * are aggregated from real `.aider.chat.history.md` evidence and stay usable
 * because the working directory is what actually scopes each run.
 */
export async function scanAiderAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: AiderScanDeps = {}
): Promise<AiderScanResponse> {
  void options;
  const discover = deps.discover ?? discoverAiderEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeBins = routeAiderBins(ctx);
  const existingRouteBin = routeBins.find(bin => fs.existsSync(bin)) ?? "";
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["aiderCwd"]);
  const environment = await discover({
    stateRoot: ctx.rootDir,
    routeCwdOptions: cwdOptions,
    routeBin: existingRouteBin,
    routeModel: routeAiderField(ctx, "aiderModel"),
    routeGitMode: routeAiderField(ctx, "aiderGitMode"),
    routeExtraArgs: routeAiderField(ctx, "aiderExtraArgs")
  });
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([
    ...environment.projects.map(project => project.path),
    ...cwdOptions
  ]);
  const warnings = [...new Set([...environment.warnings, ...missingRouteBinWarning(routeBins), ...(environment.extraArgsError ? [environment.extraArgsError] : [])])];

  const result: AiderScanResult = {
    ...agentScanManifestFields("aider", ctx.manifest),
    installed: environment.cli.detected,
    installCandidates: candidateEntries(environment, routeBins),
    auth: {
      // Aider ships no login state: this is credential presence, not a verified session.
      required: true,
      loggedIn: environment.credentials.configured,
      loginUrl: AIDER_KEYS_DOC_URL,
      message: authMessage(environment)
    },
    projects,
    // Aider has no listable sessions: one-shot `--message-file` runs only.
    sessions: [],
    warnings,
    binPath: environment.cli.bin || undefined,
    transport: { protocol: "process", mode: "aider-cli-message-file" },
    aider: {
      cli: environment.cli,
      credentials: environment.credentials,
      model: environment.model,
      modelSource: environment.modelSource,
      gitMode: environment.gitMode,
      // Mask `--api-key provider=secret` style values before they leave the process.
      extraArgs: redactAiderArgs(environment.extraArgs),
      ...(environment.extraArgsError ? { extraArgsError: environment.extraArgsError } : {}),
      capabilities: environment.capabilities,
      paths: {
        stateRoot: environment.stateRoot,
        cacheDir: environment.downloadableCacheDir,
        configFiles: environment.configFiles,
        envFiles: environment.envFiles
      },
      projects: environment.projects.map(project => ({
        path: project.path,
        ...(project.updatedAt ? { updatedAt: project.updatedAt } : {}),
        insideGitRepository: project.insideGitRepository,
        hasChatHistory: Boolean(project.chatHistoryPath),
        hasInputHistory: Boolean(project.inputHistoryPath)
      })),
      install: {
        docsUrl: AIDER_INSTALL_DOC_URL,
        keysUrl: AIDER_KEYS_DOC_URL,
        scriptingUrl: AIDER_SCRIPTING_DOC_URL,
        optionsUrl: AIDER_OPTIONS_DOC_URL,
        commands: aiderManualCommands()
      }
    }
  };
  return { agents: { aider: result }, cwdOptions };
}
