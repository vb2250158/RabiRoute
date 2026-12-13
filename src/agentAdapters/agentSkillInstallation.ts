import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";

/**
 * Rabi 拥有的一组技能，投影到某个 Agent 端自己的技能目录。
 *
 * 每个 Agent 端插件只声明「我的技能目录在哪」，投影细节由这里统一负责：
 * 真实文件复制（不建 junction / 符号链接）、逐文件回读、源与安装哈希记录、
 * 以及只清理本机制自己写过的文件。
 */
export const RABI_SKILL_LOCK = ".rabi-skill-lock.json";

/**
 * Agent Skills 生态的跨客户端共享根：`~/.agents/skills`。
 *
 * 这是 agentskills.io 规范里的约定位置（用户级 cross-client interoperability）：
 * 客户端除了自己的原生目录，还会扫一份 `.agents/skills`，于是别的合规客户端装进去的
 * 技能对它自动可见。规范点名的实现包括 Codex、Cursor 与 Copilot。
 *
 * 因此这个根由 Manager 投一次即可覆盖一批端，不需要把同一份技能往每个端各复制一遍；
 * 只有不读 `.agents` 的端（warp、windsurf、gemini-cli 等）才需要各自的 `*SkillInstallation`。
 *
 * 只能由 Manager 级调用一次。挂到各 adapter 的 `start()` 上会让多个 adapter 互相覆盖同一目录。
 */
export function rabiSharedSkillRoot(env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = os.homedir()): string {
  const configured = env.AGENTS_HOME?.trim();
  return path.join(configured ? path.resolve(configured) : path.join(home, ".agents"), "skills");
}

export type AgentSkillReceipt = Readonly<{
  type: string;
  targetRoot: string;
  installed: readonly string[];
  unchanged: readonly string[];
  removed: readonly string[];
  skippedSymlinks: readonly string[];
}>;

type SourceCatalog = { skills: readonly { name: string; source: string }[] };
type FileChange = { file: string; before?: Buffer; after?: Buffer };
type SkillProjectionOptions = Readonly<{
  type: string;
  packageRoot: string;
  targetRoot: string;
  names?: readonly string[];
}>;
type SkillProjectionMessage =
  | { type: "ready" }
  | { type: "complete"; receipt: AgentSkillReceipt }
  | { type: "failed"; message: string };

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const fileKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;

/** 只做越界判断：路径（可能尚未存在）解析后必须仍在根内。 */
function withinRoot(scope: string, value: string, label: string): string {
  const resolved = path.resolve(value);
  const relative = path.relative(scope, resolved);
  if (relative === "" || path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
    throw new Error(`${label} escapes its root: ${resolved}`);
  }
  return resolved;
}

function assertDirectory(directory: string): void {
  const parent = path.dirname(directory);
  if (parent !== directory) assertDirectory(parent);
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) {
    throw new Error("Skill directory must be a real directory, not a link or file: " + directory);
  }
}

function readFile(file: string): Buffer | undefined {
  assertDirectory(path.dirname(file));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink > 1) throw new Error("Skill path must be a regular, unlinked file: " + file);
  return fs.readFileSync(file);
}

function readTree(root: string, files = new Map<string, Buffer>(), prefix = ""): Map<string, Buffer> {
  assertDirectory(root);
  if (!fs.existsSync(root)) return files;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Installed Skill content must not be a link: ${full}`);
    if (fileKey(entry.name) === RABI_SKILL_LOCK) continue;
    if (entry.isDirectory()) readTree(full, files, relative + "/");
    else {
      const bytes = readFile(full);
      if (bytes !== undefined) files.set(relative, bytes);
    }
  }
  return files;
}

function skillFile(directory: string, relative: string): string {
  return withinRoot(directory, path.join(directory, ...relative.split("/")), "Skill file");
}

/** 读取 Rabi 权威技能目录：安装包的 skills/ 优先，其次源码 checkout 的 skills/。 */
export function resolveRabiSkillSource(packageRoot: string): { root: string; catalog: SourceCatalog } {
  const candidates = [path.resolve(packageRoot, "skills"), path.resolve(packageRoot, "..", "..", "skills"), path.resolve(packageRoot, "..", "skills")];
  const root = candidates.find(candidate => fs.existsSync(path.join(candidate, "tts-router", "SKILL.md")))
    ?? candidates.find(candidate => fs.existsSync(candidate));
  if (!root) throw new Error("Rabi Skill source directory is unavailable in this installation.");
  assertDirectory(root);
  const skills = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "SKILL.md")))
    .map(entry => ({ name: entry.name, source: entry.name }));
  if (!skills.length) throw new Error("Rabi Skill source directory contains no installable Skill.");
  return { root, catalog: { skills } };
}

/**
 * 把仓库相对的 Markdown 链接投影成本机可用的形式。
 *
 * 技能正文里的跨技能与文档链接是相对源仓库写的，直接复制到别处会全部断掉。
 * 跨出本技能目录的链接改写成源仓库的绝对路径；技能内部的相对链接保持不动，
 * 因为它们是随技能一起复制过去的。与 `scripts/sync-agent-skills.mjs` 同一语义。
 */
function projectLinks(files: Map<string, Buffer>, sourceDir: string): Map<string, Buffer> {
  const projected = new Map<string, Buffer>();
  for (const [name, bytes] of files) {
    if (!name.endsWith(".md")) { projected.set(name, bytes); continue; }
    let text = bytes.toString("utf8").replace(/\]\(([^\s)]+)\)/g, (whole, link: string) => {
      if (/^(?:[a-z]+:|#|\/|<)/i.test(link)) return whole;
      const [relative, anchor] = link.split("#");
      const target = path.resolve(sourceDir, path.dirname(name), relative);
      const distributionRoot = path.dirname(path.dirname(sourceDir));
      if (target !== distributionRoot) withinRoot(distributionRoot, target, "Skill source reference");
      assertDirectory(path.dirname(target));
      if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("Skill source reference must not be a link: " + target);
      }
      if (!fs.existsSync(target)) throw new Error(`Broken source reference: ${name} -> ${link}`);
      if (target.startsWith(sourceDir + path.sep)) return whole;
      return `](<${target.replaceAll("\\", "/")}${anchor ? "#" + anchor : ""}>)`;
    });
    if (name === "SKILL.md") {
      const provenance = `\n本机来源：[权威技能](<${path.join(sourceDir, "SKILL.md").replaceAll("\\", "/")}>)。仓库相对命令在源仓库执行；插件相对命令按源技能所在插件目录解析。此行为安装元数据，不回流公开源文件。\n`;
      text = text.replace(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)/, `$1${provenance}`);
    }
    projected.set(name, Buffer.from(text));
  }
  return projected;
}

function ownedFiles(lock: Buffer | undefined, type: string, name: string): Map<string, string> {
  if (!lock) return new Map();
  const record = JSON.parse(lock.toString("utf8"));
  const current = record?.type === type && Array.isArray(record?.installed) && objectRecord(record.hashes);
  const legacy = record?.type === undefined && typeof record?.sourceRoot === "string"
    && record.source === "skills/" + name && objectRecord(record.sourceHashes) && objectRecord(record.installedHashes);
  if (record?.schemaVersion !== 1 || record.name !== name || (!current && !legacy)) {
    throw new Error("Unrecognized Skill ownership record: " + name);
  }
  const hashes = legacy ? record.installedHashes : record.hashes;
  const installed: unknown[] = legacy ? Object.keys(record.sourceHashes) : record.installed;
  const owned = new Map<string, string>();
  for (const file of installed) {
    if (typeof file === "string" && fileKey(file) !== RABI_SKILL_LOCK
        && file.split("/").every(part => part && part !== "." && part !== ".." && !/[:\\]/.test(part))
        && Object.hasOwn(hashes, file) && validDigest(hashes[file])
        && (!legacy || validDigest(record.sourceHashes[file]))) {
      owned.set(file, hashes[file]);
    }
  }
  return owned;
}

function objectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function applyFileChange({ file, before, after }: FileChange): void {
  const actual = readFile(file);
  if (actual ? !before?.equals(actual) : before !== undefined) throw new Error("Skill file changed during installation: " + file);
  if (!after) { fs.unlinkSync(file); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!before) { fs.writeFileSync(file, after, { flag: "wx" }); return; }
  const temporary = path.join(path.dirname(file), ".rabi-skill-" + randomUUID() + ".tmp");
  fs.writeFileSync(temporary, after, { flag: "wx" });
  try {
    const latest = readFile(file);
    if (!latest?.equals(before)) throw new Error("Skill file changed during installation: " + file);
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

/**
 * 把 Rabi 技能真实复制进一个 Agent 端的技能目录。
 *
 * - 只写 `catalog` 中列出的技能，不动该目录里其他来源的技能。
 * - 目标已存在且内容一致时不重写，避免无谓改动时间戳。
 * - 目标目录出现链接时直接失败，不尝试穿过它写。
 */
export function installRabiSkills(options: SkillProjectionOptions): AgentSkillReceipt {
  const { root, catalog } = resolveRabiSkillSource(options.packageRoot);
  const targetRoot = path.resolve(options.targetRoot);
  assertDirectory(targetRoot);
  const contains = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  };
  if (contains(root, targetRoot) || contains(targetRoot, root)) throw new Error("Skill source and target roots overlap");
  const selected = catalog.skills.filter(skill => options.names === undefined || options.names.includes(skill.name));
  if (options.names !== undefined && selected.length !== options.names.length) {
    const known = new Set(catalog.skills.map(skill => skill.name));
    throw new Error(`Unknown Skill: ${options.names.filter(name => !known.has(name)).join(", ")}`);
  }
  const installed: string[] = [];
  const unchanged: string[] = [];
  const removed: string[] = [];
  try {
    const plans = selected.map(({ name, source }) => {
      const sourceDir = skillFile(root, source);
      const destination = skillFile(targetRoot, name);
      const desired = projectLinks(readTree(sourceDir), sourceDir);
      if (!desired.size) throw new Error("Source Skill is empty: " + name);
      const lockPath = skillFile(destination, RABI_SKILL_LOCK);
      const previousLock = readFile(lockPath);
      const owned = ownedFiles(previousLock, options.type, name);
      const changes: FileChange[] = [];
      const retired: string[] = [];
      const hashes = new Map<string, string>();
      // On Windows, match the existing physical file independently of its spelling in the lock.
      const desiredPaths = new Map([...desired.keys()].map(relative => [fileKey(relative), relative]));
      const ownedPaths = new Map([...owned.keys()].map(relative => [fileKey(relative), relative]));
      if (desiredPaths.size !== desired.size || ownedPaths.size !== owned.size) {
        throw new Error("Multiple Skill paths resolve to the same file: " + name);
      }
      for (const [relative, after] of desired) {
        const file = skillFile(destination, relative);
        const before = readFile(file);
        const previousName = ownedPaths.get(fileKey(relative));
        const previousHash = previousName === undefined ? undefined : owned.get(previousName);
        if (before && previousHash && digest(before) !== previousHash) {
          throw new Error("Locally edited Skill file: " + name + "/" + relative);
        }
        if (before && !previousHash && !before.equals(after)) {
          throw new Error("Unowned Skill file conflicts with projection: " + name + "/" + relative);
        }
        if (!before || previousHash) hashes.set(relative, digest(after));
        if (!before?.equals(after)) changes.push({ file, before, after });
      }
      for (const [relative, previousHash] of owned) {
        if (desiredPaths.has(fileKey(relative))) continue;
        const file = skillFile(destination, relative);
        const before = readFile(file);
        if (!before) continue;
        if (digest(before) !== previousHash) throw new Error("Locally edited Skill file: " + name + "/" + relative);
        changes.push({ file, before });
        retired.push(relative);
      }
      const nextLock = previousLock || hashes.size ? Buffer.from(JSON.stringify({
        schemaVersion: 1, name, type: options.type, sourceRoot: root,
        installed: [...hashes.keys()], hashes: Object.fromEntries(hashes)
      }, null, 2) + "\n") : undefined;
      const lock = nextLock && !previousLock?.equals(nextLock)
        ? { file: lockPath, before: previousLock, after: nextLock } : undefined;
      return { name, destination, desired, changes, retired, lock };
    });
    for (const plan of plans) {
      if (!plan.changes.length && !plan.lock) { unchanged.push(plan.name); continue; }
      const applied: FileChange[] = [];
      try {
        for (const change of plan.changes) {
          applyFileChange(change);
          applied.push(change);
        }
        for (const [relative, bytes] of plan.desired) {
          if (!readFile(skillFile(plan.destination, relative))?.equals(bytes)) {
            throw new Error("Skill readback mismatch: " + plan.name + "/" + relative);
          }
        }
        if (plan.lock) applyFileChange(plan.lock);
      } catch (error) {
        const rollbackErrors: unknown[] = [];
        for (const { file, before, after } of applied.reverse()) {
          try { applyFileChange({ file, before: after, after: before }); }
          catch (rollbackError) { rollbackErrors.push(rollbackError); }
        }
        if (rollbackErrors.length) {
          throw new AggregateError([error, ...rollbackErrors], "Skill installation and rollback failed: " + plan.name);
        }
        throw error;
      }
      if (plan.retired.length) removed.push(plan.name + ":" + plan.retired.join(","));
      installed.push(plan.name);
    }
  } catch (error) {
    recordDataMutationAudit({ group: "config", event: "agent_skills_install_failed", owner: "agent-skill-installer", action: "install-skills",
      dataSource: { kind: "file", id: root }, target: { type: "agent", id: options.type }, outcome: "failed", error });
    throw error;
  }
  recordDataMutationAudit({ group: "config", event: "agent_skills_installed", owner: "agent-skill-installer", action: "install-skills",
    dataSource: { kind: "file", id: root }, target: { type: "agent", id: options.type }, outcome: "committed" });
  return Object.freeze({
    type: options.type, targetRoot, installed: Object.freeze(installed), unchanged: Object.freeze(unchanged),
    removed: Object.freeze(removed), skippedSymlinks: Object.freeze([])
  });
}

/** 报告某个 Agent 端当前是否已与 Rabi 权威技能一致，不写盘。 */
export function inspectRabiSkills(options: Readonly<{ packageRoot: string; targetRoot: string }>): Readonly<{
  targetRoot: string; present: readonly string[]; missing: readonly string[]; stale: readonly string[];
}> {
  const { root, catalog } = resolveRabiSkillSource(options.packageRoot);
  const targetRoot = path.resolve(options.targetRoot);
  const present: string[] = [], missing: string[] = [], stale: string[] = [];
  for (const skill of catalog.skills) {
    const destination = path.join(targetRoot, skill.name);
    try {
      if (!readFile(skillFile(destination, "SKILL.md"))) { missing.push(skill.name); continue; }
      present.push(skill.name);
      readFile(skillFile(destination, RABI_SKILL_LOCK));
      const sourceDir = path.join(root, skill.source);
      const desired = projectLinks(readTree(sourceDir), sourceDir);
      if (![...desired].every(([relative, bytes]) => readFile(skillFile(destination, relative))?.equals(bytes))) stale.push(skill.name);
    }
    catch { stale.push(skill.name); }
  }
  return Object.freeze({ targetRoot, present: Object.freeze(present), missing: Object.freeze(missing), stale: Object.freeze(stale) });
}

/**
 * 插件启动后自动把技能投影到本端技能目录。
 *
 * 安装与升级都会走到这里，因此用户不需要再手动触发一次同步。
 * 技能安装失败不能让 Agent 端不可用：记录真实错误后返回 null，插件继续发布。
 * 设置 `RABI_AGENT_SKILLS = off` 可在这台机器上关闭自动同步。
 */
export async function autoSyncRabiSkills(options: Readonly<{
  type: string;
  packageRoot: string;
  targetRoot: string;
  signal?: AbortSignal;
}>): Promise<AgentSkillReceipt | null> {
  if ((process.env.RABI_AGENT_SKILLS ?? "").trim().toLowerCase() === "off" || options.signal?.aborted) return null;
  const { signal, ...input } = options;
  try {
    const receipt = await runSkillProjectionProcess(input, signal);
    if (receipt) {
      recordDataMutationAudit({ group: "config", event: "agent_skills_autosynced", owner: "agent-skill-installer", action: "auto-sync-skills",
        dataSource: { kind: "file", id: options.packageRoot }, target: { type: "agent", id: options.type }, outcome: "committed" });
    }
    return receipt;
  } catch (error) {
    recordDataMutationAudit({ group: "config", event: "agent_skills_autosync_failed", owner: "agent-skill-installer", action: "auto-sync-skills",
      dataSource: { kind: "file", id: options.packageRoot }, target: { type: "agent", id: options.type }, outcome: "failed", error });
    return null;
  }
}

function runSkillProjectionProcess(input: SkillProjectionOptions, signal?: AbortSignal): Promise<AgentSkillReceipt | null> {
  return new Promise((resolve, reject) => {
    const source = import.meta.url.endsWith(".ts");
    const entry = fileURLToPath(new URL(source ? "./agentSkillInstallationWorker.ts" : "./agentSkillInstallationWorker.js", import.meta.url));
    const child = fork(entry, [], { execArgv: source ? ["--import", "tsx"] : [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let dispatched = false;
    let receipt: AgentSkillReceipt | null = null;
    let error: Error | undefined;
    child.on("message", (message: SkillProjectionMessage) => {
      if (message.type === "ready") {
        if (!child.connected || dispatched) return;
        // Wait for the child's IPC listener before acknowledging a pending cancellation.
        // Once dispatched, allow the original install and any rollback to settle.
        dispatched = !signal?.aborted;
        child.send(dispatched ? { input } : {}, failure => {
          if (failure) {
            error = failure;
            if (child.connected) child.disconnect();
          }
        });
      } else if (message.type === "complete") receipt = message.receipt;
      else if (message.type === "failed") error = new Error(message.message);
    });
    child.once("error", failure => { error = failure; });
    child.once("close", (code, terminationSignal) => {
      if (error) reject(error);
      else if (receipt) resolve(receipt);
      else if (signal?.aborted && !dispatched) resolve(null);
      else reject(new Error("Skill projection process exited without a receipt: " + (terminationSignal ?? code)));
    });
  });
}
