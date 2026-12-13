import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { resolveTaskWorkspace } from "./cwd-policy.mjs";
import { normalizeDshBinding } from "../../../src/plugins/io.rabiroute.agent.dsh/apps/rabi-agent/lib/dsh.mjs";

// The node can only attest to known local launchers, never a name supplied by a profile.
const launchers = new Map(Object.entries({ codex: 'codex', copilotCli: 'copilot', claudeCode: 'claude',
  dsh: 'dsh', minimaxCode: 'mcode', opencode: 'opencode', geminiCli: 'gemini', codebuddy: 'codebuddy',
  aider: 'aider', amp: 'amp', goose: 'goose', qwenCode: 'qwen', cline: 'cline', kiro: 'kiro-cli' }));

export async function nodeLauncherPresent(type, signal, env = process.env) {
  const command = launchers.get(type);
  if (!command) return false;
  const windows = process.platform === 'win32';
  const roots = (env.PATH || env.Path || '').split(path.delimiter).map(entry => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(entry => path.isAbsolute(entry) && !/^[\\/]{2}/.test(entry) && (!windows || /^[a-z]:[\\/]/i.test(entry))).slice(0, 96);
  for (const root of new Set(roots)) {
    if (windows && type === 'claudeCode' && /[\\/]AnthropicClaude$/i.test(root)) continue;
    for (const suffix of windows ? ['.exe', '.cmd', '.bat'] : ['']) {
      signal.throwIfAborted();
      const target = path.join(root, command + suffix);
      try {
        const file = await stat(target);
        if (!file.isFile() || !file.size) continue;
        await access(target, constants.X_OK);
        return true;
      } catch { /* An inaccessible entry proves nothing. */ }
    }
  }
  return false;
}

export async function verifiedNodeAgents(agents, getProviders, signal, present = nodeLauncherPresent) {
  const owners = new Map(getProviders().map(owner => [owner.type, owner]));
  const checks = new Map();
  const ids = new Map();
  for (const row of agents) ids.set(row.agentId, (ids.get(row.agentId) || 0) + 1);
  const rows = await Promise.all(agents.map(async ({ agentId, provider }) => {
    const type = provider === 'codex-desktop' ? 'codex' : provider;
    if (ids.get(agentId) !== 1 || typeof agentId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(agentId)
        || !owners.get(type)?.identity?.activationId) return;
    if (!checks.has(type)) checks.set(type, Promise.resolve().then(() => present(type, signal)).catch(() => false));
    if (await checks.get(type) === true) return { agentId, provider, type };
  }));
  signal.throwIfAborted();
  const current = new Set(getProviders());
  return rows.filter(row => row && current.has(owners.get(row.type))).map(({ agentId, provider }) => ({ agentId, provider }));
}

const isProfileRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** Optional execution backend settings contain no saved sessions or API grants. */
export function instanceAgents(config) {
  return Array.isArray(config.agents) ? config.agents.filter(isProfileRecord).map(({ sessionId, managedSessionIds, enabled, ...profile }) => ({ ...profile, ...(profile.dsh ? { dsh: { baseUrl: profile.dsh.baseUrl } } : {}) })) : [];
}

export function agentCatalog(config) {
  return instanceAgents(config).map(({ agentId, name, provider, enabled, workspace, model, reasoningEffort, dsh }) => ({ agentId, name, provider, enabled: true, workspace, model, reasoningEffort, dshBaseUrl: dsh?.baseUrl }));
}

export function configureInstanceAgent(config, input, providers) {
  if (!input || typeof input !== "object") throw new Error("Agent configuration is required.");
  const agents = instanceAgents(config);
  const agentId = input.agentId || randomUUID();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(agentId)) throw new Error("Invalid Agent identity.");
  const current = agents.find(agent => agent.agentId === agentId);
  const provider = input.provider || current?.provider;
  if (!providers?.some(owner => owner.type === (provider === "codex-desktop" ? "codex" : provider))) throw new Error("Unsupported or unavailable Agent provider.");
  if (current && current.provider !== provider) throw new Error("Create a new Agent when changing providers.");
  const workspace = resolveTaskWorkspace(input.workspace || current?.workspace, config);
  if (input.sessionId !== undefined || input.managedSessionIds !== undefined) throw new Error("Saved session bindings were removed; pass the full session ID in each request.");
  const agent = {
    agentId, provider, workspace, name: String(input.name || current?.name || "Agent").slice(0, 160),
    model: String(input.model ?? current?.model ?? "").trim() || undefined,
    reasoningEffort: String(input.reasoningEffort ?? current?.reasoningEffort ?? "medium").trim(),
    dsh: provider === "dsh" ? { baseUrl: normalizeDshBinding({ baseUrl: input.dshBaseUrl || current?.dsh?.baseUrl || config.dsh?.baseUrl, sessionId: "configuration" }).baseUrl } : undefined
  };

  // Preserve unrecognized raw entries when editing an unrelated healthy backend.
  const rawAgents = Array.isArray(config.agents) ? config.agents : [];
  return { ...config, agents: current ? rawAgents.map(item => isProfileRecord(item) && item.agentId === agentId ? agent : item) : [...rawAgents, agent] };
}

export function resolveInstanceAgent(config, task, providers) {
  const agents = instanceAgents(config);
  if (typeof task.targetAgent !== "string" || !task.targetAgent.trim()) throw new Error("Explicit targetAgent is required.");
  if (typeof task.threadId !== "string" || !task.threadId || task.threadId !== task.threadId.trim()
    || task.threadId.length > 4096 || /[\0\r\n\u2028\u2029]/u.test(task.threadId)) throw new Error("Explicit full threadId is required; query the Agent thread list.");
  const targetProvider = task.targetAgent === "codex-desktop" ? "codex" : task.targetAgent;
  if (!providers?.some(owner => owner.type === targetProvider)) throw new Error("This computer does not implement the requested active Agent type.");
  if (task.agentId !== undefined && typeof task.agentId !== "string") throw new Error("Explicit backend identity must be a string.");
  const matches = agents.filter(agent => (agent.provider === "codex-desktop" ? "codex" : agent.provider) === targetProvider && (!task.agentId || agent.agentId === task.agentId));
  if (task.agentId && matches.length === 0) throw new Error("The explicitly selected backend is unavailable; restore or select the original backend configuration.");
  if (matches.length > 1) throw new Error("Multiple backend configurations exist; explicitly select the backend connection.");
  const agent = matches[0] || { agentId: task.targetAgent, provider: task.targetAgent, workspace: config.defaultWorkspace, dsh: config.dsh };
  return agent;
}

export function withoutSessionBindings(config) {
  const next = structuredClone(config);
  const invalidRows = Array.isArray(config.agents) ? config.agents.flatMap((row, index) => isProfileRecord(row) ? [] : [index]) : [];
  if (invalidRows.length) {
    console.warn(`Rabi Agent configuration: ignored invalid optional backend entries at agents[${invalidRows.join(", ")}]; original configuration is retained. Repair those entries in the configuration file.`);
    // readConfig persists session retirement only when this value changes. Keep
    // the original raw document until it can be migrated without losing rows;
    // execution/catalog projections still remove saved sessions below.
    return next;
  }
  delete next.agentType;
  next.agents = instanceAgents(config);
  if (next.dsh) delete next.dsh.sessionId;
  if (next.codexDesktop) delete next.codexDesktop.threadId;
  return next;
}
