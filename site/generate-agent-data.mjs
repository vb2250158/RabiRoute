#!/usr/bin/env node
// 生成官网消息入口和 Agent 适配器使用的发布数据。
// 数量与兼容列表共用这一份输出，页面不另外维护计数。
//
// 数据来源（全部是仓库内已有真源，不手写数字）：
//   plugins/profiles/desktop.json          已启用的消息入口、Agent 适配器与版本
//   src/plugins/<package>/agent-adapter.json  名称、成熟度、宿主、传输方式、会话绑定
//   src/plugins/<package>/rabi.plugin.json     消息入口名称和说明
//   <release tag>:plugins/profiles/desktop.json  访客实际下载的发行版是否已含该适配器
//
// 用法：
//   node site/generate-agent-data.mjs [--release v0.15.175] [--source <ref>] [--out site/agents-data.js]
//
// --release  访客实际下载的正式发行标签。默认查 GitHub，断网时复用上次生成的发行标签。
// --source   主线待发布部分读取的 ref，默认读当前工作区。发布前可用 --source HEAD 固定到已提交状态。

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const profilePath = "plugins/profiles/desktop.json";
const desktopProfile = join(repoRoot, profilePath);

// 需求指定优先展示的代表项，按此顺序排在列表前面。
const featured = [
  "codex",
  "claude-code",
  "opencode",
  "cursor-cli",
  "gemini-cli",
  "dsh",
  "workbuddy",
];

function parseArgs(argv) {
  const options = { release: "", source: "", out: join(repoRoot, "site", "agents-data.js") };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--release") options.release = argv[++index] ?? "";
    else if (arg === "--source") options.source = argv[++index] ?? "";
    else if (arg === "--out") options.out = resolve(argv[++index] ?? "");
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function git(args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

// 探测性调用：失败只返回 null，不把 git 的错误输出混进脚本自己的 stderr。
function tryGit(args) {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

const releaseTagPattern = /^v\d+\.\d+\.\d+$/;

// 发行版标签必须带一份可读的桌面端清单，否则后面的读取必然失败，
// 这样的标签不算「取到了发行版」。
function requireReleaseRef(tag) {
  if (!releaseTagPattern.test(tag)) throw new Error("正式发行标签应为 vX.Y.Z。");
  const ref = `refs/tags/${tag}`;
  if (tryGit(["cat-file", "-e", `${ref}:${profilePath}`]) === null) {
    throw new Error(`本地缺少 ${tag} 的桌面端清单。先获取该发行标签，再重新生成。`);
  }
  return ref;
}

async function latestReleaseTagFromGitHub() {
  const response = await fetch("https://api.github.com/repos/vb2250158/RabiRoute/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("无法读取 GitHub 最新正式发行：" + response.status);
  const release = await response.json();
  if (release.draft || release.prerelease || !releaseTagPattern.test(release.tag_name)) {
    throw new Error("GitHub 最新发行没有可用的稳定版本标签");
  }
  return release.tag_name;
}

function lastGeneratedReleaseTag() {
  try {
    const raw = readFileSync(join(repoRoot, "site", "agents-data.js"), "utf8");
    const payload = raw.match(/^export const agentData = ([\s\S]+);\s*$/m)?.[1];
    if (!payload) return null;
    const tag = JSON.parse(payload)?.release?.tag;
    return typeof tag === "string" && releaseTagPattern.test(tag) ? tag : null;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function resolveReleaseTag() {
  try {
    const tag = await latestReleaseTagFromGitHub();
    console.log(`[数据源] GitHub 最新正式发行 ${tag}`);
    return tag;
  } catch (error) {
    console.warn(`[数据源] 无法查询 GitHub 最新发行：${error.message}`);
  }

  const cachedTag = lastGeneratedReleaseTag();
  if (!cachedTag) {
    throw new Error("没有可复用的发行数据。联网后重试，或通过 --release 指定已正式发布的标签。");
  }
  console.log(`[数据源] 沿用上次生成的正式发行 ${cachedTag}`);
  return cachedTag;
}

function readProfileFromTree(ref) {
  const raw = ref ? git(["cat-file", "-p", `${ref}:${profilePath}`]) : readFileSync(desktopProfile, "utf8");
  return JSON.parse(raw);
}

// ref 为空时读工作区；给定 ref 时读该提交里的清单，读取失败返回 null 由调用方回退。
function readManifest(packageName, ref, filename = "agent-adapter.json") {
  const relativePath = `src/plugins/${packageName}/${filename}`;
  if (ref) {
    try {
      return JSON.parse(git(["cat-file", "-p", `${ref}:${relativePath}`]));
    } catch {
      return null;
    }
  }
  const manifestPath = join(repoRoot, relativePath);
  if (!existsSync(manifestPath)) return null;
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

function enabledAgentInstances(profile) {
  return (profile.instances ?? []).filter(instance => instance.id?.startsWith("agent:") && instance.enabled === true);
}

const options = parseArgs(process.argv.slice(2));

const releaseTag = options.release || (await resolveReleaseTag());
const releaseRef = requireReleaseRef(releaseTag);

const mainProfile = readProfileFromTree(options.source);
const releaseProfile = readProfileFromTree(releaseRef);
const mainAgents = enabledAgentInstances(mainProfile);
const releaseAgents = new Map(enabledAgentInstances(releaseProfile).map(instance => [instance.id, instance.version]));

const agents = mainAgents.map(instance => {
  const type = instance.id.slice("agent:".length);
  const releaseVersion = releaseAgents.get(instance.id) ?? null;
  // 发行版已含的适配器以发行版内的清单为准，保证官网展示与访客下载的版本一致。
  const manifest = (releaseVersion !== null && readManifest(instance.package, releaseRef)) || readManifest(instance.package, options.source);
  if (!manifest) throw new Error(`缺少适配器清单：${instance.package}`);
  const { manifest: meta = {}, sessionBinding = {} } = manifest;
  return {
    id: instance.id,
    type,
    package: instance.package,
    label: meta.label ?? type,
    maturity: meta.maturity ?? "experimental",
    host: meta.host?.name ?? null,
    hostRequired: meta.host?.required === true,
    transport: meta.transport?.protocol ?? null,
    transportMode: meta.transport?.mode ?? null,
    // 会话绑定非空表示可以续接既有会话；为空表示每次投递都是新会话或只做人工接力。
    resumesSessions: Object.keys(sessionBinding).length > 0,
    capabilities: meta.capabilities?.managedTasks ?? {},
    featured: featured.includes(type),
    // 访客下载的发行版是否已包含该适配器，以及发行版内的实际版本。
    inRelease: releaseVersion !== null,
    version: releaseVersion ?? instance.version,
    mainVersion: instance.version,
  };
});

const maturityOrder = { verified: 0, experimental: 1, stub: 2 };
agents.sort((a, b) => {
  if (a.featured !== b.featured) return a.featured ? -1 : 1;
  if (a.featured && b.featured) return featured.indexOf(a.type) - featured.indexOf(b.type);
  if (a.inRelease !== b.inRelease) return a.inRelease ? -1 : 1;
  if (maturityOrder[a.maturity] !== maturityOrder[b.maturity]) return maturityOrder[a.maturity] - maturityOrder[b.maturity];
  return a.label.localeCompare(b.label, "en");
});

// 米家和穿戴消息从 Manager 插件接入，桌面清单里的 ID 不以 endpoint: 开头。
const chatMessageSources = [
  "endpoint:napcat",
  "endpoint:qqbot",
  "endpoint:weixin",
  "endpoint:wecom",
  "endpoint:feishu",
  "endpoint:rabilink",
];
const otherMessageSources = new Set([
  "endpoint:speech",
  "endpoint:webhook",
  "endpoint:heartbeat",
  "manager:xiaomi-home",
  "manager:wearable-companion",
]);
const messageSourceOrder = [...chatMessageSources, ...otherMessageSources];

function enabledMessageSources(profile) {
  return (profile.instances ?? []).filter(instance => instance.enabled === true
    && (instance.id?.startsWith("endpoint:") || otherMessageSources.has(instance.id)));
}

const releaseSources = new Map(enabledMessageSources(releaseProfile).map(instance => [instance.id, instance.version]));
const sourceRank = id => messageSourceOrder.includes(id) ? messageSourceOrder.indexOf(id) : messageSourceOrder.length;
const messageSources = enabledMessageSources(mainProfile).map(instance => {
  const releaseVersion = releaseSources.get(instance.id) ?? null;
  const ref = releaseVersion === null ? options.source : releaseRef;
  const manifest = readManifest(instance.package, ref, "rabi.plugin.json");
  if (!manifest) throw new Error(`缺少消息入口清单：${instance.package}`);
  return {
    id: instance.id,
    type: instance.id.split(":")[1],
    group: otherMessageSources.has(instance.id) ? "other" : "chat",
    label: manifest.displayName,
    description: manifest.description ?? "",
    // 带 egress 能力的入口既能接收消息也能回发。
    egress: Array.isArray(manifest.provides) && manifest.provides.some(capability =>
      typeof capability === "string" && capability.startsWith(`endpoint.${instance.id.split(":")[1]}.egress`)),
    inRelease: releaseVersion !== null,
  };
});
messageSources.sort((a, b) => sourceRank(a.id) - sourceRank(b.id) || a.id.localeCompare(b.id, "en"));

/* ---------- 图标 ----------
   图标和清单一起生成，页面代码不维护名单：新增适配器或消息端后重新运行本脚本即可。 */

const brandDir = join(repoRoot, "site", "media", "brands");
const imageExtensions = [".svg", ".png", ".jpg", ".jpeg", ".webp"];

function readJsonFile(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function toRepoPath(absolutePath) {
  return relative(repoRoot, absolutePath).split(sep).join("/");
}

// 个别适配器的图形不在插件目录里，或需要沿用别的插件的图形，登记在 site/media/brands/agent-logos.json。
const agentLogoOverrides = readJsonFile(join(brandDir, "agent-logos.json"), {});
// 没有第三方品牌的入口用通用图形，登记在 site/media/brands/endpoints/endpoints.json。
const endpointIconConfig = readJsonFile(join(brandDir, "endpoints", "endpoints.json"), { neutral: [] });

function findPluginAsset(packageName, baseName) {
  const directory = join(repoRoot, "src", "plugins", packageName, "web", "assets");
  for (const extension of imageExtensions) {
    const candidate = join(directory, baseName + extension);
    if (existsSync(candidate)) return toRepoPath(candidate);
  }
  return null;
}

function agentLogo(agent) {
  if (Object.hasOwn(agentLogoOverrides, agent.type)) {
    const override = agentLogoOverrides[agent.type];
    if (override && !existsSync(join(repoRoot, override))) throw new Error(`登记的 Agent 端图标不存在：${override}`);
    return override || null;
  }
  // 常见情况是文件名与适配器类型相同；带 -cli、-bot 后缀的适配器沿用去掉后缀的图形。
  const candidates = [agent.type];
  const stripped = agent.type.replace(/-(cli|bot)$/, "");
  if (stripped !== agent.type) candidates.push(stripped);
  for (const candidate of candidates) {
    const asset = findPluginAsset(agent.package, candidate);
    if (asset) return asset;
  }
  return null;
}

const endpointIconDir = join(brandDir, "endpoints");
const endpointIconFiles = existsSync(endpointIconDir) ? readdirSync(endpointIconDir).filter(name => name.endsWith(".svg")) : [];
const endpointIcons = Object.fromEntries(endpointIconFiles.map(name => [name.slice(0, -4), `site/media/brands/endpoints/${name}`]));
if (!Object.hasOwn(endpointIcons, "fallback")) throw new Error("缺少通用消息端图标：site/media/brands/endpoints/fallback.svg");

const count = list => list.length;
const data = {
  release: { tag: releaseTag },
  counts: {
    total: count(agents),
    inRelease: count(agents.filter(agent => agent.inRelease)),
    mainOnly: count(agents.filter(agent => !agent.inRelease)),
    verified: count(agents.filter(agent => agent.maturity === "verified")),
    experimental: count(agents.filter(agent => agent.maturity === "experimental")),
    stub: count(agents.filter(agent => agent.maturity === "stub")),
  },
  agents,
  messageSources,
};

const banner = `// 由 site/generate-agent-data.mjs 生成，请勿手改。\n// 发行版 ${releaseTag} · 共 ${data.counts.total} 个已启用 Agent 适配器（发行版已含 ${data.counts.inRelease} 个）\n`;
writeFileSync(options.out, `${banner}export const agentData = ${JSON.stringify(data, null, 2)};\n`);

console.log(`已写入 ${options.out}`);
console.log(`发行版 ${releaseTag}：共 ${data.counts.total} 个已启用 Agent 适配器，发行版已含 ${data.counts.inRelease} 个，主线待发布 ${data.counts.mainOnly} 个`);
console.log(`成熟度：已验证 ${data.counts.verified} · 实验支持 ${data.counts.experimental} · 人工接力 ${data.counts.stub}`);

// 图标模块与清单写在同一目录，页面只导入这个模块。
const agentLogoEntries = agents.map(agent => [agent.type, agentLogo(agent)]).filter(([, file]) => file);
const endpointIconEntries = Object.entries(endpointIcons);
const assetsOut = join(dirname(options.out), "brand-assets.js");
const assetsBanner = "// 由 site/generate-agent-data.mjs 生成，请勿手改。\n";
const assetsSource = [
  ...agentLogoEntries.map(([, file], index) => `import agentLogo${index} from "../${file}";`),
  ...endpointIconEntries.map(([, file], index) => `import endpointIcon${index} from "../${file}";`),
  `export const agentLogos = { ${agentLogoEntries.map(([type], index) => `${JSON.stringify(type)}: agentLogo${index}`).join(", ")} };`,
  `export const endpointIcons = { ${endpointIconEntries.map(([type], index) => `${JSON.stringify(type)}: endpointIcon${index}`).join(", ")} };`,
  `export const neutralEndpointIcons = new Set(${JSON.stringify(endpointIconConfig.neutral ?? [])});`,
].join("\n");
writeFileSync(assetsOut, `${assetsBanner}${assetsSource}\n`);

const agentsWithoutLogo = agents.filter(agent => !agentLogoEntries.some(([type]) => type === agent.type)).map(agent => agent.type);
const sourcesWithoutIcon = messageSources.filter(source => !Object.hasOwn(endpointIcons, source.type)).map(source => source.type);
console.log(`已写入 ${assetsOut}`);
console.log(`图标：Agent 端 ${agentLogoEntries.length}/${agents.length}，消息端 ${messageSources.length - sourcesWithoutIcon.length}/${messageSources.length}`);
if (agentsWithoutLogo.length) console.log(`  Agent 端没有图标，显示首字母：${agentsWithoutLogo.join("、")}`);
if (sourcesWithoutIcon.length) console.log(`  消息端没有图标，显示通用图形：${sourcesWithoutIcon.join("、")}`);
