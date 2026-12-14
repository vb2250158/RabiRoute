import { open } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import path from "node:path";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentNativeOperation, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { qoderVariantSelection, runQoderNativeTurn } from "./qoderCli.js";
import { normalizeComparablePath, resolveQoderHomeCandidates, resolveQoderCli, qoderVariantProfiles, qoderSessionDisplayName, type QoderProbe, type QoderVariantProbe } from "./qoderDiscovery.js";
import { createNodeQoderProbe } from "./qoderProbe.js";

type SessionOwner = Pick<QoderVariantProbe, "home" | "variant">;
type Session = { id: string; title: string; cwd: string; updatedAt: string; transcript: string; owner: SessionOwner; parentThreadId?: string; childAgentId?: string };
type NativeRow = { sessionId?: string; session_id?: string; cwd?: string; uuid?: string; timestamp?: string; type?: string; subtype?: string;
  isSidechain?: boolean; isSynthetic?: boolean; isMeta?: boolean; is_error?: boolean; message?: { role?: string; content?: unknown } };

function isNativeId(value: string): boolean { return /^[A-Za-z0-9][\w-]*$/.test(value); }

function parseRow(line: string): NativeRow | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" ? value as NativeRow : undefined;
  } catch { return undefined; }
}

function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n");
}

async function inspectTranscript(probe: QoderProbe, owner: SessionOwner, transcript: string, id: string, updatedAt: number): Promise<Session | undefined> {
  const head = await (probe.sessionHead ?? probe.readTextFile)(transcript, 32 * 1024);
  if (!head) return;
  const rows = head.split(/\r?\n/).flatMap(line => {
    const row = parseRow(line);
    return row && (row.sessionId ?? row.session_id) === id ? [row] : [];
  });
  const cwd = rows.find(row => !row.isSidechain && typeof row.cwd === "string" && path.isAbsolute(row.cwd))?.cwd;
  if (!cwd) return;
  const user = rows.find(row => row.type === "user" && !row.isSidechain && !row.isSynthetic && textContent(row.message?.content).trim());
  const title = textContent(user?.message?.content).trim().replace(/\s+/g, " ").slice(0, 120) || qoderSessionDisplayName(cwd, id);
  return { id, title, cwd, updatedAt: new Date(updatedAt).toISOString(), transcript, owner };
}

async function discoverSessions(probe: QoderProbe, signal?: AbortSignal, exact?: string,
  count = Infinity, accepts: (session: Session) => boolean = () => true): Promise<Session[]> {
  if (exact !== undefined && !isNativeId(exact)) return [];
  const selection = qoderVariantSelection(probe.env.QODER_VARIANT);
  const options = { probe, selection, configuredHome: probe.env.QODER_DATA_HOME?.trim() };
  const candidates = new Map<string, { owner: SessionOwner; transcript: string; updatedAt: number }[]>();
  for (const owner of resolveQoderHomeCandidates(options)) {
    if (!owner.exists) continue;
    const root = path.join(owner.home, "projects");
    for (const project of (probe.sessionFiles ? await probe.sessionFiles(root, true) : probe.listDirectory(root)) ?? []) {
      signal?.throwIfAborted();
      if (!project.isDirectory) continue;
      await setImmediate(undefined, { signal });
      const projectDir = path.join(root, project.name);
      for (const stored of [projectDir, path.join(projectDir, "transcript")]) {
        const exactName = exact ? `${exact}.jsonl` : undefined;
        const exactUpdatedAt = exactName && probe.fileUpdatedAt ? probe.fileUpdatedAt(path.join(stored, exactName)) : undefined;
        const files = exactName && probe.fileUpdatedAt
          ? exactUpdatedAt === undefined ? [] : [{ name: exactName, mtimeMs: exactUpdatedAt, isDirectory: false }]
          : (probe.sessionFiles ? await probe.sessionFiles(stored, false) : probe.listDirectory(stored)) ?? [];
        for (const file of files) {
          if (file.isDirectory || !file.name.endsWith(".jsonl") || (exact && file.name !== `${exact}.jsonl`)) continue;
          const id = file.name.slice(0, -6);
          if (!isNativeId(id)) continue;
          const candidate = { owner, transcript: path.join(stored, file.name), updatedAt: file.mtimeMs };
          const previous = candidates.get(id);
          if (previous) previous.push(candidate);
          else candidates.set(id, [candidate]);
        }
      }
    }
  }
  for (const files of candidates.values()) files.sort((left, right) => right.updatedAt - left.updatedAt);
  const ordered = [...candidates].sort(([leftId, left], [rightId, right]) =>
    right[0].updatedAt - left[0].updatedAt || leftId.localeCompare(rightId));
  const sessions: Session[] = [];
  let inspected = 0;
  for (const [id, files] of ordered) {
    signal?.throwIfAborted();
    if (++inspected % 16 === 0) await setImmediate(undefined, { signal });
    const owners = new Map<string, Session>();
    for (const file of files) {
      const session = await inspectTranscript(probe, file.owner, file.transcript, id, file.updatedAt);
      if (!session) continue;
      const key = JSON.stringify([file.owner.variant, normalizeComparablePath(file.owner.home), normalizeComparablePath(session.cwd)]);
      if (!owners.has(key)) owners.set(key, session);
    }
    if (exact) return [...owners.values()];
    if (owners.size !== 1) continue;
    const [session] = owners.values();
    if (!accepts(session)) continue;
    sessions.push(session);
    if (sessions.length >= count) break;
  }
  return sessions;
}

function summary({ id, title, cwd, updatedAt, parentThreadId }: Session) {
  return { id, title, cwd, updatedAt, ...(parentThreadId ? { parentThreadId, readOnly: true } : {}) };
}

const childPrefix = "qoder-subagent:";

/** Qoder's SDK finds `agent-<id>.jsonl` recursively in the session's `subagents` directory. */
async function nativeMembers(probe: QoderProbe, parent: Session, signal: AbortSignal): Promise<Session[]> {
  const roots = [path.join(path.dirname(parent.transcript), parent.id, "subagents")];
  const sessions = new Map<string, Session | undefined>();
  while (roots.length) {
    signal.throwIfAborted();
    await setImmediate(undefined, { signal });
    const directory = roots.pop()!;
    for (const item of probe.listDirectory(directory) ?? []) {
      const transcript = path.join(directory, item.name);
      if (item.isDirectory) { roots.push(transcript); continue; }
      if (item.isFile === false || !item.name.startsWith("agent-") || !item.name.endsWith(".jsonl")) continue;
      const childId = item.name.slice(6, -6);
      if (!isNativeId(childId)) continue;
      const id = `${childPrefix}${parent.id}:${childId}`;
      sessions.set(id, sessions.has(id) ? undefined : { ...parent, id, title: childId, transcript,
        updatedAt: new Date(item.mtimeMs).toISOString(), parentThreadId: parent.id, childAgentId: childId });
    }
  }
  return [...sessions.values()].flatMap(item => item ? [item] : []);
}

async function history(session: Session, cursor: string | undefined, limit: number | undefined, signal: AbortSignal) {
  const source = `qoder_${session.owner.variant}`;
  const size = Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.trunc(limit!))) : 50;
  pageNativeAgentThreadMessages(session.id, source, [], { cursor, limit: size });
  const file = await open(session.transcript, "r");
  const entries: NativeThreadMessageEntry[] = [];
  const maxRecordBytes = 4 * 1024 * 1024;
  let length = 0;
  let parts: Buffer[] = [];
  let partial = false;
  function append(part: Buffer) {
    length += part.byteLength;
    if (length <= maxRecordBytes) parts.push(part);
  }
  function addRecord(byteOffset: number) {
    if (length > maxRecordBytes) partial = true;
    const row = length > 0 && length <= maxRecordBytes ? parseRow(Buffer.concat(parts.reverse(), length).toString("utf8")) : undefined;
    parts = [];
    length = 0;
    const nativeId = row?.sessionId ?? row?.session_id;
    // The native SDK inherits the enclosing parent ID for child rows that omit it.
    if (!row || (session.parentThreadId ? nativeId !== undefined && nativeId !== session.parentThreadId && nativeId !== session.childAgentId
      : nativeId !== session.id || row.isSidechain) || row.isSynthetic || row.isMeta) return;
    if (row.type !== "user" && row.type !== "assistant" || row.message?.role !== row.type) return;
    const content = textContent(row.message.content);
    if (!content.trim()) return;
    entries.push({ sequence: byteOffset + 1, record: { type: "message", role: row.type, content, timestamp: row.timestamp, id: row.uuid } });
  }
  try {
    const stat = await file.stat();
    let end = cursor ? (JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))[2] as number) - 1 : stat.size;
    if (!stat.isFile() || end > stat.size) throw new Error("Qoder 原生历史已经变化，请从最新一页重新读取。");
    while (end > 0 && entries.length <= size) {
      signal.throwIfAborted();
      const start = Math.max(0, end - 65_536);
      const bytes = Buffer.allocUnsafe(end - start);
      if ((await file.read(bytes, 0, bytes.length, start)).bytesRead !== bytes.length) throw new Error("Qoder 原生历史在读取时已被替换。");
      let right = bytes.length;
      for (let split = bytes.lastIndexOf(10); split >= 0 && entries.length <= size;
        split = split > 0 ? bytes.lastIndexOf(10, split - 1) : -1) {
        append(bytes.subarray(split + 1, right));
        addRecord(start + split + 1);
        right = split;
      }
      append(bytes.subarray(0, right));
      end = start;
    }
    if (end === 0 && entries.length <= size) addRecord(0);
    signal.throwIfAborted();
    const page = pageNativeAgentThreadMessages(session.id, source, entries, { cursor, limit: size });
    return partial ? { ...page, coverage: { partial: true } } : page;
  } finally { await file.close(); }
}

export function qoderNativeReceipt(stdout: string, sessionId: string): { nativeReceiptId?: string } {
  const rows = stdout.split(/\r?\n/).flatMap(line => { const row = parseRow(line); return row ? [row] : []; });
  const terminal = rows.filter(row => row.type === "result").at(-1);
  if (!terminal || (terminal.session_id ?? terminal.sessionId) !== sessionId || terminal.subtype !== "success" || terminal.is_error === true) {
    throw new Error("Qoder CLI 未返回原会话的正式完成回执。");
  }
  return terminal.uuid ? { nativeReceiptId: terminal.uuid } : {};
}

export function createQoderNativeThreads(lifecycle: AbortSignal, probe = createNodeQoderProbe(), run = runQoderNativeTurn): Record<string, AgentNativeOperation> {
  function signalFor(signal?: AbortSignal) { return signal ? AbortSignal.any([signal, lifecycle]) : lifecycle; }
  async function readMain(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const sessions = await discoverSessions(probe, signal, id);
    if (sessions.length !== 1) throw Object.assign(new Error(sessions.length
      ? "多个 Qoder 端持有相同的会话 ID，请从原端核对目标。" : "没有找到该 Qoder 会话的原生记录。"),
    { code: sessions.length ? "AGENT_SESSION_AMBIGUOUS" : "AGENT_SESSION_NOT_FOUND", statusCode: sessions.length ? 409 : 404 });
    return sessions[0];
  }
  async function read(id: string, signal: AbortSignal) {
    if (!id.startsWith(childPrefix)) return readMain(id, signal);
    const [parentId, childId, extra] = id.slice(childPrefix.length).split(":");
    if (isNativeId(parentId ?? "") && isNativeId(childId ?? "") && extra === undefined) {
      const parent = await readMain(parentId, signal);
      const child = (await nativeMembers(probe, parent, signal)).find(item => item.id === id);
      if (child) return child;
    }
    throw Object.assign(new Error("Qoder 原会话中找不到此子 Agent。"), { code: "AGENT_SESSION_NOT_FOUND", statusCode: 404 });
  }
  async function send({ threadId, prompt, cwd, imagePaths }: { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] },
    signal: AbortSignal, authorize?: () => void | Promise<void>) {
    let started = false;
    try {
      if (threadId.startsWith(childPrefix)) throw new Error("Qoder 子 Agent 会话只提供记录读取。请向主会话发送消息。");
      const session = await readMain(threadId, signal);
      if (imagePaths?.length) throw new Error("Qoder 会话入口当前支持文本消息。");
      if (cwd && normalizeComparablePath(cwd) !== normalizeComparablePath(session.cwd) || !probe.directoryExists(session.cwd)) {
        throw new Error("Qoder 原会话工作目录与请求不一致或在本机不可用。");
      }
      const configured = qoderVariantSelection(probe.env.QODER_VARIANT) === "auto" ? undefined : probe.env.QODER_CLI_BIN?.trim();
      const cliPath = resolveQoderCli(probe, session.owner.variant, session.owner.home, configured)?.path;
      if (!cliPath) throw new Error(`请安装 ${qoderVariantProfiles[session.owner.variant].label} CLI 后继续此会话。`);
      const result = await run({ cliPath, workspace: session.cwd, sessionId: threadId, home: session.owner.home,
        variant: session.owner.variant, prompt, signal, async beforeWrite() { await authorize?.(); started = true; } });
      return { threadId, action: "started" as const, openedThread: false, acceptedBy: "qoder_cli_session", transport: "process" as const,
        ...qoderNativeReceipt(result.stdout, threadId) };
    } catch (error) {
      if (!started || (error as { code?: unknown })?.code === "QODER_SPAWN_FAILED") throw new EndpointDeliveryNotSentError(error);
      const detail = (error as { code?: unknown })?.code === "QODER_EXIT_ERROR"
        ? "Qoder CLI 异常退出，请在原端核对登录状态和是否已记录本轮（QODER_EXIT_ERROR）。"
        : error instanceof Error ? error.message : "";
      throw Object.assign(new Error(`Qoder 投递待确认，请核对原会话 ${threadId}。${detail}`, { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED" });
    }
  }
  return {
    "threads.list": async (input, invocation) => {
      const criteria = { ...input, offset: 0, limit: 1 };
      const items = await discoverSessions(probe, signalFor(invocation?.signal), undefined, input.offset + input.limit,
        item => filterNativeAgentThreads([item], criteria).length === 1);
      return items.slice(input.offset).map(summary);
    },
    "threads.members": async (input, invocation) => {
      const signal = signalFor(invocation?.signal);
      const parent = await readMain(input.parentThreadId, signal);
      return filterNativeAgentThreads((await nativeMembers(probe, parent, signal)).map(summary), input);
    },
    "threads.read": async ({ threadId }, invocation) => summary(await read(threadId, signalFor(invocation?.signal))),
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      const signal = signalFor(invocation?.signal);
      return history(await read(sessionId, signal), cursor, limit, signal);
    },
    "threads.send": (input, invocation) => send(input, signalFor(invocation?.signal), invocation?.assertCurrent),
    "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("Qoder 缺少原会话投递上下文。");
      const [delivery, , authorize] = args;
      const { cwd, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
        imagePaths: localImages?.map(image => image.path) }, signalFor(invocation?.signal), authorize);
    }
  };
}
