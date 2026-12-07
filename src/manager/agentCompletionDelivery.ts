import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "../vendor/marked.esm.js";
import { promisify } from "node:util";
import type { AgentCompletionDeliveryRule } from "../shared/gatewayConfigModel.js";
import type { CodexHookContextRequest } from "./codexHookContext.js";
import { handleAgentSend, inspectAgentSendDelivery, type AgentSendRequest } from "../agentSend.js";
import { completionConversationFields } from "../shared/agentHookAutomation.js";
import type { AgentReplyOptions } from "../outbox.js";
import type { PlanItem } from "../roleKnowledge.js";
import { agentHookDeviceMatches, agentHookEventsFor, agentHookRuleErrors, agentHookRuleEvents } from "../shared/agentHookAutomation.js";
import { agentAdapterManifest, isAgentAdapterType, agentAdapterSupportsLifecycleHooks as supportsHooks } from "../shared/agentAdapterCapabilities.js";

import { mermaidDiagramSource, renderMarkdownFileToPngPages } from "../markdownImage.js";
import { planBindingDeliveryIdentity, planBindingMatchesSource, planBindingSourceKey, type PlanBindingSource } from "../shared/planBindingOwner.js";

const execute = promisify(execFile);
import type { OriginalChat } from "../automation/originalChat.js";
import { originalChatChannel } from "../shared/agentHookAutomation.js";

export type CompletionDeliveryResult = { ruleId: string; status: "sent" | "failed" | "skipped"; reason?: string };
export type CompletionRuleOwner = { roleId: string; rule: AgentCompletionDeliveryRule; personaAutomation?: true };
export function planCompletionDeliveryRules(roleId: string, plans: readonly Pick<PlanItem, "id" | "taskBinding" | "messageChannels">[], sessionId: string, source?: PlanBindingSource): CompletionRuleOwner[] {
  return plans.filter(plan => source ? planBindingMatchesSource(plan.taskBinding, source, true)
    : plan.taskBinding?.sessionId === sessionId && !plan.taskBinding.instanceBinding)
    .flatMap(plan => (plan.messageChannels ?? []).map((destination, index) => ({ roleId, rule: {
      id: `plan-${plan.id}-${index}`, enabled: true, event: "task_completed", conditions: [{ type: "bound_plan" }], destination,
      ...(source?.sourceInstance ? { sourceDevice: { instanceId: source.sourceInstance.instanceId,
        ...(source.sourceInstance.ownerDeviceId ? { ownerDeviceId: source.sourceInstance.ownerDeviceId } : {}) } } : {})
    } })));
}
export type CompletionTaskContext = { taskName?: string; plans: Array<{ id: string; title: string }>; images?: string[]; imageReadError?: boolean; originalChat?: OriginalChat };

/** Only a complete control envelope is interpreted; quoted examples and other XML remain content. */
function completionNotification(text: string): { text: string; heartbeat: boolean } {
  const heartbeat = /^\s*<heartbeat>\s*<automation_id>[^<>]+<\/automation_id>\s*<decision>\s*(DONT_NOTIFY|NOTIFY)\s*<\/decision>\s*<message>([\s\S]*?)<\/message>\s*<\/heartbeat>\s*$/.exec(text);
  if (!heartbeat || /<\/?(?:heartbeat|automation_id|decision|message)>/.test(heartbeat[2])) return { text, heartbeat: false };
  return { text: heartbeat[1] === "DONT_NOTIFY" ? "" : heartbeat[2].trim(), heartbeat: true };
}

/** Preserve every character and Unicode code point across transport-sized messages. */
export function splitCompletionMessage(text: string, maxChars = 3000): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 2) throw new Error("Invalid message chunk size.");
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let end = remaining.lastIndexOf("\n", maxChars - 1) + 1;
    if (!end) end = maxChars;
    const last = remaining.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end);
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function completionTaskContextFromPlans(sessionId: string,
  plans: readonly Pick<PlanItem, "id" | "title" | "taskBinding">[], currentTitle?: string, source?: PlanBindingSource): CompletionTaskContext {
  const bound = plans.filter(plan => source ? planBindingMatchesSource(plan.taskBinding, source, true)
    : plan.taskBinding?.sessionId === sessionId && !plan.taskBinding.instanceBinding);
  return {
    taskName: currentTitle?.trim() || undefined,
    plans: bound.map(plan => ({ id: plan.id, title: plan.title }))
  };
}

/** Parse actual Markdown links, excluding code examples, and retain local absolute file targets. */
export function completionLocalFiles(message: string): string[] {
  const markdown = new Marked();
  const files = new Map<string, string>();
  markdown.walkTokens(markdown.lexer(message), token => {
    if (token.type !== "link") return;
    let value = token.href;
    try {
      value = /^file:/i.test(value) ? fileURLToPath(value) : decodeURIComponent(value);
    } catch { return; }
    value = value.replace(/^\/([a-z]:[\\/])/i, "$1").replace(/#.*$/, "").replace(/:\d+(?::\d+)?$/, "");
    if (!path.isAbsolute(value) && !/^[a-z]:[\\/]/i.test(value)) return;
    const resolved = path.normalize(value);
    files.set(process.platform === "win32" ? resolved.toLowerCase() : resolved, resolved);
  });
  return [...files.values()];
}

type CompletionSegment = { type: "text" | "markdown"; text: string } | { type: "image"; path: string } | { type: "image"; url: string };
type RawToken = { type: string; raw: string; href?: string; tokens?: RawToken[]; items?: RawToken[] };

function imageSegment(href: string, cwd?: string): CompletionSegment | undefined {
  if (/^(?:https?:|base64:)\/\//i.test(href)) return { type: "image", url: href };
  try {
    const file = (/^file:/i.test(href) ? fileURLToPath(href) : decodeURIComponent(href)).replace(/^\/([a-z]:[\\/])/i, "$1");
    if (/^[a-z][a-z0-9+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) return;
    if (path.isAbsolute(file) || /^[a-z]:[\\/]/i.test(file)) return { type: "image", path: path.normalize(file) };
    if (cwd) return { type: "image", path: path.resolve(cwd, file) };
  } catch { /* Preserve the original text when the image reference cannot be resolved. */ }
}

export function completionMessagePayloads(text: string, renderDiagrams: boolean, cwd?: string, images: string[] = [], renderTables = true): Array<Record<string, unknown>> {
  const batches: Array<Record<string, unknown>> = [];
  let segments: CompletionSegment[] = [], chars = 0;
  const flush = () => {
    if (!segments.length) return;
    batches.push(segments.some(segment => segment.type !== "text") ? { type: "image", segments }
      : { type: "text", text: segments.map(segment => "text" in segment ? segment.text : "").join("") });
    segments = []; chars = 0;
  };
  let prose = "";
  const appendProse = () => {
    for (const chunk of splitCompletionMessage(prose)) {
      if (chars + chunk.length > 3000) flush();
      segments.push({ type: "text", text: chunk }); chars += chunk.length;
    }
    prose = "";
  };
  const visit = (token: RawToken) => {
    if (renderTables && token.type === "table") {
      appendProse(); segments.push({ type: "markdown", text: token.raw }); return;
    }
    if (renderDiagrams && token.type === "code" && mermaidDiagramSource(token.raw) !== undefined) {
      appendProse(); segments.push({ type: "markdown", text: token.raw }); return;
    }
    if (token.type === "image" && token.href) {
      const image = imageSegment(token.href, cwd);
      if (image) { appendProse(); segments.push(image); return; }
    }
    const children = token.tokens ?? token.items;
    if (!children?.length) { prose += token.raw; return; }
    let offset = 0;
    for (const child of children) {
      const at = token.raw.indexOf(child.raw, offset);
      if (at < 0) continue;
      prose += token.raw.slice(offset, at); visit(child); offset = at + child.raw.length;
    }
    prose += token.raw.slice(offset);
  };
  for (const token of new Marked().lexer(text)) visit(token as unknown as RawToken);
  appendProse();
  for (const source of images) {
    const image = imageSegment(source, cwd);
    if (image && !segments.some(segment => JSON.stringify(segment) === JSON.stringify(image))) segments.push(image);
  }
  flush(); return batches;
}

export async function deliverCompletionToEndpoint(rule: AgentCompletionDeliveryRule, hook: CodexHookContextRequest,
  deliveryId: string, routeId: string, options: AgentReplyOptions, context: CompletionTaskContext = { plans: [] },
  assertRuleCurrent?: () => void): Promise<void> {
  const taskName = context.taskName?.trim() || "未命名任务";
  const agent = isAgentAdapterType(hook.agentType) ? agentAdapterManifest(hook.agentType).label : "Codex";
  const { params } = rule.destination;
  const original = context.originalChat;
  const channel = original?.channel ?? rule.destination.channel;
  const heading = [
    params.includeAgentType !== "false" ? `${agent} ${hook.eventName === "AssistantProgress" ? "任务过程" : "本轮结果"}` : "",
    params.includeTaskName !== "false" ? `任务：${taskName}` : ""
  ].filter(Boolean).join("\n");
  const conversation = completionConversationFields[channel];
  if (channel !== "napcat" && channel !== "speech" && !conversation) throw new Error("不支持的消息端。");
  const fullText = hook.lastAssistantMessage!.trim();
  const characters = params.content === "excerpt" ? Array.from(fullText) : undefined;
  const body = characters && characters.length > 500 ? characters.slice(0, 500).join("") + "…" : fullText;
  const text = heading ? heading + "\n\n" + body : body;
  const request: AgentSendRequest = {
    deliveryId, sender: { agentType: original ? hook.agentType || "codex" : "codex_hook", sessionId: hook.sessionId }, routeId,
    channel, params: original ? original.params : channel === "napcat"
      ? { target: params.target, ...(params.target === "group" ? { groupId: params.targetId } : { userId: params.targetId }), instanceId: params.instanceId, replyToMessageId: "" }
      : conversation ? { [conversation.field]: params[conversation.field] } : { sessionId: params.sessionId || "" },
    payload: { type: "text", text },
    styleValidation: 0
  };
  const localSource = !hook.sourceInstance && !hook.peerEndpoint;
  let images = localSource ? context.images ?? [] : [];
  if (channel === "napcat" && images.length) {
    const linked = completionMessagePayloads(text, false, hook.cwd).flatMap(payload => Array.isArray(payload.segments) ? payload.segments : [])
      .filter((segment): segment is { type: "image"; path: string } => segment.type === "image" && typeof segment.path === "string");
    const embedded = new Set<string>();
    for (const segment of linked) {
      try { embedded.add(`base64://${(await fs.promises.readFile(segment.path)).toString("base64")}`); }
      catch { /* The regular send boundary reports missing or unreadable linked images. */ }
    }
    images = images.filter(image => !embedded.has(image));
  }
  const payloads: Array<Record<string, unknown>> = channel === "napcat" && !original && localSource
    ? completionMessagePayloads(text, params.renderDiagrams !== "false", hook.cwd, images, params.renderTables !== "false")
    : channel === "napcat" && !original ? splitCompletionMessage(text).map(text => ({ type: "text", text })) : [{ type: "text", text }];
  const displayedImageFiles = new Set(payloads.flatMap(payload => Array.isArray(payload.segments) ? payload.segments : [])
    .filter((segment): segment is { type: "image"; path: string } => segment.type === "image" && typeof segment.path === "string")
    .map(segment => canonicalPath(segment.path)));
  for (const [index, payload] of payloads.entries()) {
    const part: AgentSendRequest = { ...request,
      deliveryId: index === 0 ? deliveryId : `${deliveryId}-part-${index + 1}`,
      payload
    };
    const inspection = await inspectAgentSendDelivery(part, options);
    if (inspection.state === "uncertain") throw new Error(inspection.reason);
    if (inspection.state !== "completed") assertRuleCurrent?.();
    const result = inspection.state === "completed" ? inspection.result : await handleAgentSend(part, options);
    if (result.status !== "sent" || (channel === "napcat" && !result.sentMessageId)) throw new Error(result.reason || "完成消息未取得发送回执。");
  }
  if (channel === "napcat" && !original && localSource && params.includeFiles !== "false") {
    const failures: string[] = [];
    for (const file of completionLocalFiles(hook.lastAssistantMessage!)) {
      assertRuleCurrent?.();
      const part: AgentSendRequest = { ...request,
        deliveryId: `${deliveryId}-file-${createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex")}`,
        payload: { type: "file", path: file, fileName: path.basename(file) }
      };
      try {
        const originalInspection = await inspectAgentSendDelivery(part, options);
        if (originalInspection.state === "completed") {
          const result = originalInspection.result;
          if (result.status !== "sent" || !(result.sentFileId || result.sentMessageId)) failures.push(`${path.basename(file)}: ${result.reason || "Attachment receipt was not confirmed."}`);
          continue;
        }
        const preparedPath = path.join(options.rootDir, "data", "completion-attachments", createHash("sha256").update(String(part.deliveryId)).digest("hex") + ".json");
        let prepared = false;
        try { part.payload = JSON.parse(await fs.promises.readFile(preparedPath, "utf8")); prepared = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        const inspection = prepared ? await inspectAgentSendDelivery(part, options) : originalInspection;
        if (inspection.state === "uncertain") { failures.push(inspection.reason); continue; }
        // Inspect before reading or transforming: a confirmed attachment must keep its original receipt.
        let result = inspection.state === "completed" ? inspection.result : undefined;
        if (!result && !prepared) {
          const extension = path.extname(file).toLowerCase();
          if ([".md", ".markdown"].includes(extension) && params.markdownFilesAsImages !== "false") {
            const pages = await renderMarkdownFileToPngPages(file);
            part.payload = { type: "image", segments: [
              { type: "text", text: path.basename(file) + "\n" },
              ...pages.map(page => ({ type: "image", url: `base64://${page.toString("base64")}` }))
            ] };
          } else if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"].includes(extension) && params.imageFilesAsImages !== "false") {
            if (displayedImageFiles.has(canonicalPath(file))) continue;
            if (!(await fs.promises.stat(file)).isFile()) throw new Error("图片附件不是普通文件。");
            const bytes = await fs.promises.readFile(file);
            if (images.includes(`base64://${bytes.toString("base64")}`)) continue;
            const snapshot = preparedPath.replace(/\.json$/, extension);
            await fs.promises.mkdir(path.dirname(snapshot), { recursive: true });
            await fs.promises.writeFile(snapshot, bytes);
            part.payload = { type: "image", path: snapshot };
          } else if ([".html", ".htm"].includes(extension) && params.htmlFilesAsLinks !== "false") {
            if (!options.publishHtmlAttachment) throw new Error("HTML 分享服务尚未就绪；请检查 RabiLink 连接或关闭“HTML转换为链接”后发送原文件。");
            const { url, thumbnail } = await options.publishHtmlAttachment(file, String(part.deliveryId));
            const name = path.basename(file);
            part.payload = thumbnail ? { type: "image", segments: [
              { type: "text", text: name + "\n" },
              { type: "image", url: `base64://${thumbnail.toString("base64")}` },
              { type: "text", text: "\n" + url }
            ] } : { type: "text", text: `${name}\n${url}` };
          }
          await fs.promises.mkdir(path.dirname(preparedPath), { recursive: true });
          const tempPath = preparedPath + "." + process.pid + ".tmp";
          await fs.promises.writeFile(tempPath, JSON.stringify(part.payload));
          await fs.promises.rename(tempPath, preparedPath);
          recordDataMutationAudit({ group: "agent.completion", event: "completion_attachment_prepared", owner: "agentCompletionDelivery", action: "write", target: { type: "completion-attachment", id: String(part.deliveryId) }, dataSource: { kind: "file", id: preparedPath }, outcome: "committed" });
        }
        if (!result) { assertRuleCurrent?.(); result = await handleAgentSend(part, options); }
        if (result.status !== "sent" || !(result.sentFileId || result.sentMessageId)) {
          failures.push(`${path.basename(file)}: ${result.reason || "文件未取得发送回执。"}`);
        }
      } catch (error) { failures.push(`${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (failures.length) throw new Error(`正文已发送，部分附件未确认：${failures.join("；")}`);
  }
  if (context.imageReadError) throw new Error("正文已发送，但部分原生图片读取失败。");
}

function canonicalPath(value: string): string {
  const result = path.resolve(value);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

/** A path from another device must never be opened on the Manager. */
function remoteProjectPath(value: string): string {
  const directory = value.trim();
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(directory)) {
    const windows = directory.replaceAll("\\", "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "");
    return path.win32.normalize(windows).replace(/\\+$/, "").toLowerCase();
  }
  return directory.startsWith("/") ? path.posix.normalize(directory).replace(/\/$/, "") || "/" : "";
}

/** Git's common directory identifies all worktrees of one project without prefix matching unrelated projects. */
export async function completionProjectIdentity(directory: string): Promise<string> {
  if (!path.isAbsolute(directory)) throw new Error("项目目录必须是绝对路径。");
  const real = await fs.promises.realpath(directory);
  try {
    const { stdout } = await execute("git", ["-C", real, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
      { windowsHide: true, timeout: getTimeoutMs("backend.manager.agentCompletionDelivery.completionProjectIdentity.execute.timeout", 5000), maxBuffer: 64 * 1024 });
    const [commonDirectory, topLevel] = stdout.trim().split(/\r?\n/);
    const relativeProject = path.relative(canonicalPath(await fs.promises.realpath(topLevel)), canonicalPath(real));
    return `git:${canonicalPath(await fs.promises.realpath(commonDirectory))}:${relativeProject}`;
  } catch {
    return `folder:${canonicalPath(real)}`;
  }
}

type ProgressTurn = {
  turnId: string;
  closed: boolean;
  seen: Set<string>;
  waiting: Array<{ request: CodexHookContextRequest; owners: CompletionRuleOwner[] }>;
};

export class AgentCompletionDeliveryService {
  private readonly pending = new Map<string, Promise<CompletionDeliveryResult[]>>();
  private readonly progress = new Map<string, ProgressTurn>();
  constructor(private readonly options: {
    rules(request: CodexHookContextRequest, roleIds?: readonly string[]): CompletionRuleOwner[];
    projectIdentity?: typeof completionProjectIdentity;
    readLocalCodexTask?(sessionId: string): Promise<{ cwd: string } | null | undefined>;
    readRemoteTask?(request: CodexHookContextRequest): Promise<{ cwd: string } | null | undefined>;
    resolveRemoteSource?(request: CodexHookContextRequest): PlanBindingSource["sourceInstance"];
    isPrimaryAgentSession?(source: PlanBindingSource): boolean;
    hasBoundPlan?(owner: CompletionRuleOwner, request: CodexHookContextRequest): boolean;
    resolveOriginalChat?(owner: CompletionRuleOwner, request: CodexHookContextRequest): OriginalChat | undefined;
    taskContext?(owner: CompletionRuleOwner, request: CodexHookContextRequest): CompletionTaskContext | Promise<CompletionTaskContext>;
    deliver(owner: CompletionRuleOwner, request: CodexHookContextRequest, deliveryId: string, context: CompletionTaskContext,
      assertRuleCurrent: () => void): Promise<void>;
  }) {}

  private acceptsPrimaryAgentSession(rule: AgentCompletionDeliveryRule, source: PlanBindingSource): boolean {
    return !rule.conditions.some(condition => condition.type === "exclude_primary_agent")
      || !this.options.isPrimaryAgentSession?.(source);
  }

  private observesProgress(request: CodexHookContextRequest, roleIds?: readonly string[]): boolean {
    const sourceInstance = this.options.resolveRemoteSource?.(request) ?? request.sourceInstance;
    const source = { ...request, sourceInstance };
    return this.options.rules({ ...request, eventName: "AssistantProgress" }, roleIds)
      .some(({ rule }) => rule.enabled && agentHookDeviceMatches(rule.sourceDevice, sourceInstance)
        && agentHookRuleEvents(rule).includes("task_progress") && this.acceptsPrimaryAgentSession(rule, source));
  }

  beginCodexProgress(request: CodexHookContextRequest): boolean {
    if (request.agentType !== "codex" || request.sourceInstance || !request.turnId?.trim() || !this.observesProgress(request)) return false;
    const source = this.progressSource(request);
    const existing = this.progress.get(source);
    if (existing?.turnId === request.turnId) return !existing.closed;
    this.progress.set(source, { turnId: request.turnId, closed: false, seen: new Set(), waiting: [] });
    return true;
  }

  private progressSource(request: CodexHookContextRequest): string {
    return JSON.stringify([request.agentType || "codex", planBindingSourceKey(request)]);
  }

  handle(request: CodexHookContextRequest, roleIds?: readonly string[], originalOnly = false): Promise<CompletionDeliveryResult[]> {
    const agent = request.agentType || "codex";
    const event = agentHookEventsFor(agent).find(item => item.hookEvent === request.eventName);
    if (!event || !supportsHooks(agent) || !request.sessionId?.trim() || !request.turnId?.trim()) return Promise.resolve([]);
    if (request.eventName === "AssistantProgress" && agent === "codex" && !request.nativeProgress) return Promise.resolve([]);
    const notification = completionNotification(request.lastAssistantMessage ?? "");
    const supportedProgress = !originalOnly && agentHookEventsFor(agent).some(item => item.hookEvent === "AssistantProgress");
    const source = this.progressSource(request);
    const key = JSON.stringify([source, request.turnId, event.value, request.eventName === "AssistantProgress" ? request.messageId : null, originalOnly]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const matches = (currentRequest: CodexHookContextRequest, eventType: string) => {
      const deviceSource = this.options.resolveRemoteSource?.(currentRequest) ?? currentRequest.sourceInstance;
      const hookSource = { ...currentRequest, sourceInstance: deviceSource };
      return this.options.rules(currentRequest, roleIds).filter(({ rule }) => rule.enabled && agentHookRuleEvents(rule).includes(eventType)
        && agentHookDeviceMatches(rule.sourceDevice, deviceSource)
        && (!originalOnly || rule.destination.channel === originalChatChannel)
        && this.acceptsPrimaryAgentSession(rule, hookSource));
    };
    const currentRule = (owner: CompletionRuleOwner, currentRequest: CodexHookContextRequest, eventType: string) =>
      matches(currentRequest, eventType).some(candidate => candidate.roleId === owner.roleId && JSON.stringify(candidate.rule) === JSON.stringify(owner.rule));
    const received = async () => {
      if (request.eventName === "AssistantProgress") {
        if (!notification.text.trim() || !request.messageId?.trim()) return [];
        const owners = matches(request, event.value);
        if (!owners.length) return [];
        const turn = this.progressTurn(request, source);
        if (!turn || turn.seen.has(request.messageId)) return [];
        turn.seen.add(request.messageId);
        const message = { ...request, lastAssistantMessage: notification.text };
        const guarded = owners.filter(({ rule }) => rule.conditions.some(item => item.type === "exclude_heartbeat"));
        if (guarded.length && !notification.heartbeat) turn.waiting.push({ request: message, owners: guarded });
        return this.deliverMatches(message, owners.filter(owner => !guarded.includes(owner)), false, owner => currentRule(owner, request, event.value));
      }

      const results: CompletionDeliveryResult[] = [];
      if (supportedProgress && (this.progress.has(source) || agent === "dsh" && this.observesProgress(request, roleIds))) {
        const turn = this.progressTurn(request, source);
        if (turn) {
          const waiting = turn.waiting.splice(0);
          turn.seen.clear();
          turn.closed = true;
          if (waiting.length && !notification.heartbeat && notification.text.trim()) {
            // A removed, disabled or changed rule must not send staged text.
            const progressRequest = { ...request, eventName: "AssistantProgress" as const };
            for (const item of waiting) {
              const isCurrent = (owner: CompletionRuleOwner) => currentRule(owner, progressRequest, "task_progress");
              results.push(...await this.deliverMatches({ ...item.request, cwd: request.cwd }, item.owners.filter(isCurrent), false, isCurrent));
            }
          }
        }
      }
      if (notification.text.trim()) results.push(...await this.deliverMatches(
        { ...request, lastAssistantMessage: notification.text }, matches(request, event.value), notification.heartbeat,
        owner => currentRule(owner, request, event.value)));
      return results;
    };
    const operation = received().finally(() => this.pending.delete(key));
    this.pending.set(key, operation);
    return operation;
  }

  private progressTurn(request: CodexHookContextRequest, source: string) {
    const turnId = request.turnId!;
    const previous = this.progress.get(source);
    if (request.agentType !== "dsh") return previous?.turnId === turnId && !previous.closed ? previous : undefined;
    // DSH's native turn number is monotonic within its original session, including across machines.
    const turn = Number(turnId);
    if (!Number.isSafeInteger(turn) || turn < 1 || previous && Number(previous.turnId) > turn) return;
    if (previous?.turnId === turnId) return previous.closed ? undefined : previous;
    const entry: ProgressTurn = { turnId, closed: false, seen: new Set(), waiting: [] };
    this.progress.set(source, entry);
    return entry;
  }

  private async deliverMatches(request: CodexHookContextRequest, owners: CompletionRuleOwner[], heartbeat: boolean,
    isCurrent: (owner: CompletionRuleOwner) => boolean): Promise<CompletionDeliveryResult[]> {
    if (!owners.length) return [];
    const identify = this.options.projectIdentity ?? completionProjectIdentity;
    const results: CompletionDeliveryResult[] = [];
    let project: string | undefined;
    let codexTaskProject: Promise<string> | undefined;
    let remoteTask: Promise<{ cwd: string } | null | undefined> | undefined;
    const targets = new Set<string>();
    for (const owner of owners) {
      const { rule } = owner;
      try {
        const errors = agentHookRuleErrors(rule, request.agentType ?? "codex");
        if (errors.length) throw new Error(errors.join(" "));
        if (heartbeat && rule.conditions.some(condition => condition.type === "exclude_heartbeat")) continue;
        if (rule.conditions.some(condition =>
          (condition.type === "include_sessions" && !condition.sessions?.some(session => session.id === request.sessionId))
          || (condition.type === "exclude_sessions" && condition.sessions?.some(session => session.id === request.sessionId)))) continue;
        const projectCondition = rule.conditions.find(condition => condition.type === "project");
        if (projectCondition) {
          if (!request.cwd?.trim()) continue;
          if (request.sourceInstance) {
            if (rule.sourceDevice === undefined) throw new Error("旧规则的项目条件仅在本机核对。在规则中选择触发设备后，可核对该设备的项目。");
            const expected = remoteProjectPath(projectCondition.path!);
            if (!expected || remoteProjectPath(request.cwd) !== expected) continue;
            remoteTask ??= this.options.readRemoteTask?.(request);
            const task = await remoteTask;
            if (!task?.cwd) throw new Error("无法在所选设备核对会话所属项目。");
            if (remoteProjectPath(task.cwd) !== expected) continue;
          } else {
            project ??= await identify(request.cwd);
            if (await identify(projectCondition.path!) !== project) continue;
          }
          if (!request.sourceInstance && (request.agentType ?? "codex") === "codex" && this.options.readLocalCodexTask) {
            // A turn can run outside the project that owns its chat.
            codexTaskProject ??= this.options.readLocalCodexTask(request.sessionId).then(task => {
              const cwd = task?.cwd?.trim();
              if (!cwd) throw new Error("无法核对 Codex 会话所属项目，已跳过限定项目的投递。");
              return cwd === request.cwd ? project! : identify(cwd);
            });
            if (await codexTaskProject !== project) continue;
          }
        }
        let context = await this.options.taskContext?.(owner, request) ?? { plans: [] };
        const requiresPlan = rule.conditions.some(condition => condition.type === "bound_plan");
        const ruleApplies = () => isCurrent(owner) && (!requiresPlan
          || (this.options.hasBoundPlan?.(owner, request) ?? context.plans.length > 0));
        if (!ruleApplies()) continue;
        let { channel, gatewayId, params } = rule.destination;
        if (channel === originalChatChannel) {
          const original = this.options.resolveOriginalChat?.(owner, request);
          if (!original) {
            results.push({ ruleId: rule.id, status: "skipped", reason: "本轮没有可核对的原聊天来源。" });
            continue;
          }
          context = { ...context, originalChat: original };
          ({ channel, gatewayId, params } = original);
          if (channel === "napcat") params = { ...params, targetId: params.groupId || params.userId };
        }
        // Preserve group delivery identities when migrating existing rules.
        const target = JSON.stringify(channel === "napcat" && params.target === "group"
          ? [gatewayId, params.instanceId, params.targetId]
          : [gatewayId, channel, params.target || "", params.instanceId || "", params.targetId || params.sessionId || params.chatId || params.sourceMessageId || ""]);
        if (targets.has(target)) continue;
        targets.add(target);
        const identity = request.eventName === "AssistantProgress"
          ? [request.agentType, planBindingDeliveryIdentity(request), request.turnId, request.messageId, target]
          : [planBindingDeliveryIdentity(request), request.turnId, target];
        const kind = request.eventName === "AssistantProgress" ? "progress" : "completion";
        const deliveryId = `agent-${kind}-${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
        await this.options.deliver(owner, request, deliveryId, context, () => {
          if (!ruleApplies()) throw new Error("规则或计划绑定已更改，已停止尚未发送的投递。");
        });
        results.push({ ruleId: rule.id, status: "sent" });
      } catch (error) {
        results.push({ ruleId: rule.id, status: "failed", reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return results;
  }
}
