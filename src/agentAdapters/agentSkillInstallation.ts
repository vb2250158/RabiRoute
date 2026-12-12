import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";

/**
 * Rabi 拥有的一组技能，投影到某个 Agent 端自己的技能目录。
 *
 * 每个 Agent 端插件只声明「我的技能目录在哪」，投影细节由这里统一负责：
 * 真实文件复制（不建 junction / 符号链接）、逐文件回读、源与安装哈希记录、
 * 以及只清理本机制自己写过的文件。
 */
export const RABI_SKILL_LOCK = ".rabi-skill-lock.json";

export type AgentSkillReceipt = Readonly<{
  type: string;
  targetRoot: string;
  installed: readonly string[];
  unchanged: readonly string[];
  removed: readonly string[];
  skippedSymlinks: readonly string[];
}>;

type SkillPlan = { name: string; sourceDir: string; destination: string; desired: Map<string, Buffer>; current: Map<string, Buffer> };
type SourceCatalog = { skills: readonly { name: string; source: string }[] };

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** 只做越界判断：路径（可能尚未存在）解析后必须仍在根内。 */
function withinRoot(scope: string, value: string, label: string): string {
  const resolved = path.resolve(value);
  const relative = path.relative(scope, resolved);
  if (relative === "" || path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
    throw new Error(`${label} escapes its root: ${resolved}`);
  }
  return resolved;
}

/** 已存在的条目不能被链接顶替，避免写穿到别的目录。 */
function assertNotLink(resolved: string, label: string): string {
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a link: ${resolved}`);
  }
  return resolved;
}

/** 显式登记一个已经过校验的目标根：它本身必须是真实目录，不能被链接顶替。 */
function assertRealRoot(value: string, label: string): string {
  const resolved = path.resolve(value);
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a link: ${resolved}`);
  }
  return resolved;
}

function readTree(root: string, files = new Map<string, Buffer>(), directories = new Set<string>(), prefix = ""): Map<string, Buffer> {
  if (!fs.existsSync(root)) return files;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === RABI_SKILL_LOCK) continue;
    const full = path.join(root, entry.name);
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Installed Skill content must not be a link: ${full}`);
    if (entry.isDirectory()) { directories.add(relative); readTree(full, files, directories, `${relative}/`); }
    else if (entry.isFile()) files.set(relative, fs.readFileSync(full));
  }
  return files;
}

function sameHashes(left: Map<string, Buffer>, right: Map<string, Buffer>): boolean {
  if (left.size !== right.size) return false;
  for (const [name, bytes] of left) {
    const other = right.get(name);
    if (!other || digest(other) !== digest(bytes)) return false;
  }
  return true;
}

/** 读取 Rabi 权威技能目录：安装包的 skills/ 优先，其次源码 checkout 的 skills/。 */
export function resolveRabiSkillSource(packageRoot: string): { root: string; catalog: SourceCatalog } {
  const candidates = [path.join(packageRoot, "skills"), path.join(packageRoot, "..", "..", "skills"), path.join(packageRoot, "..", "skills")];
  const root = candidates.find(candidate => fs.existsSync(path.join(candidate, "tts-router", "SKILL.md")))
    ?? candidates.find(candidate => fs.existsSync(candidate));
  if (!root) throw new Error("Rabi Skill source directory is unavailable in this installation.");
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

/**
 * 把 Rabi 技能真实复制进一个 Agent 端的技能目录。
 *
 * - 只写 `catalog` 中列出的技能，不动该目录里其他来源的技能。
 * - 目标已存在且内容一致时不重写，避免无谓改动时间戳。
 * - 目标目录出现链接时直接失败，不尝试穿过它写。
 */
export function installRabiSkills(options: Readonly<{
  type: string;
  packageRoot: string;
  targetRoot: string;
  names?: readonly string[];
}>): AgentSkillReceipt {
  const { root, catalog } = resolveRabiSkillSource(options.packageRoot);
  let targetRoot = path.resolve(options.targetRoot);
  if (fs.existsSync(targetRoot) && fs.lstatSync(targetRoot).isSymbolicLink()) {
    throw new Error(`${options.type} Skill directory is a link and is not supported: ${targetRoot}`);
  }
  fs.mkdirSync(targetRoot, { recursive: true });
  targetRoot = assertRealRoot(targetRoot, "Skill target root");
  if (fs.realpathSync.native(targetRoot) !== targetRoot) targetRoot = fs.realpathSync.native(targetRoot);
  const selected = catalog.skills.filter(skill => options.names === undefined || options.names.includes(skill.name));
  if (options.names !== undefined && selected.length !== options.names.length) {
    const known = new Set(catalog.skills.map(skill => skill.name));
    throw new Error(`Unknown Skill: ${options.names.filter(name => !known.has(name)).join(", ")}`);
  }
  const plans: SkillPlan[] = selected.map(skill => {
    const sourceDir = path.join(root, skill.source);
    const destination = assertNotLink(withinRoot(targetRoot, path.join(targetRoot, skill.name), "Skill destination"), "Skill destination");
    return { name: skill.name, sourceDir, destination, desired: projectLinks(readTree(sourceDir), sourceDir), current: readTree(destination) };
  });
  for (const plan of plans) {
    if (!plan.desired.size) throw new Error(`Source Skill is empty: ${plan.name}`);
  }
  const installed: string[] = [];
  const unchanged: string[] = [];
  const removed: string[] = [];
  try {
    for (const plan of plans) {
      const before = readTree(plan.destination);
      if (sameHashes(before, plan.desired)) { unchanged.push(plan.name); continue; }
      fs.mkdirSync(plan.destination, { recursive: true });
      for (const [relative, bytes] of plan.desired) {
        const file = withinRoot(plan.destination, path.join(plan.destination, ...relative.split("/")), "Skill file");
        // 先拒绝已存在的链接，再创建目录；顺序反了会先穿过链接建好再检查。
        assertNotLink(path.dirname(file), "Skill file directory");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);
      }
      // 只删除本机制此前安装、这次投影已不再包含的文件，且必须在锁文件中出现过。
      const lockPath = path.join(plan.destination, RABI_SKILL_LOCK);
      let owned: string[] = [];
      try { owned = (JSON.parse(fs.readFileSync(lockPath, "utf8")) as { installed?: string[] }).installed ?? []; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") owned = []; }
      const retired = Object.keys(Object.fromEntries(before)).filter(relative => !plan.desired.has(relative) && owned.includes(relative));
      for (const relative of retired) fs.unlinkSync(path.join(plan.destination, ...relative.split("/")));
      if (retired.length) removed.push(`${plan.name}:${retired.join(",")}`);
      // 回读只校验本次投影的每个文件：目标目录中其他来源的文件既不属于本次写入，也不该让安装判失败。
      const readback = readTree(plan.destination);
      for (const [relative, bytes] of plan.desired) {
        const written = readback.get(relative);
        if (!written || digest(written) !== digest(bytes)) throw new Error(`Skill readback mismatch: ${plan.name}/${relative}`);
      }
      const installedFiles = Object.keys(Object.fromEntries(readback));
      fs.writeFileSync(lockPath, `${JSON.stringify({
        schemaVersion: 1, name: plan.name, type: options.type, sourceRoot: root,
        installed: installedFiles, hashes: Object.fromEntries([...plan.desired].map(([name, bytes]) => [name, digest(bytes)]))
      }, null, 2)}\n`);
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
    if (!fs.existsSync(path.join(destination, "SKILL.md"))) { missing.push(skill.name); continue; }
    present.push(skill.name);
    try {
      const sourceDir = path.join(root, skill.source);
      if (!sameHashes(readTree(destination), projectLinks(readTree(sourceDir), sourceDir))) stale.push(skill.name);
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
  if ((process.env.RABI_AGENT_SKILLS ?? "").trim().toLowerCase() === "off") return null;
  try {
    options.signal?.throwIfAborted();
    return installRabiSkills(options);
  } catch (error) {
    recordDataMutationAudit({ group: "config", event: "agent_skills_autosync_failed", owner: "agent-skill-installer", action: "auto-sync-skills",
      dataSource: { kind: "file", id: options.packageRoot }, target: { type: "agent", id: options.type }, outcome: "failed", error });
    return null;
  }
}
