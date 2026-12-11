// Generated from the endpoint-owned sources. Shared owners enter through host ports.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const hostModules = ["agentAdapters/managerNativeOperations","agentAdapters/managerScanShared","agentAdapters/stateReporter","config","observability/dataMutationAudit","runtime/windowsProcessTree","shared/agentProviderControlContract","shared/npmCli","shared/timeoutSettings"];
export function createImplementation(__endpointHostPorts) {
const __endpointModuleUrl = import.meta.url;
const __endpointEnvironment = Object.freeze({ ...process.env, ...__endpointHostPorts.environment });
var endpointImplementation = (() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
    get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
  }) : x)(function(x) {
    if (typeof require !== "undefined") return require.apply(this, arguments);
    throw Error('Dynamic require of "' + x + '" is not supported');
  });
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // endpoint-entry.ts
  var endpoint_entry_exports = {};
  __export(endpoint_entry_exports, {
    createManager: () => createManager
  });

  // endpoint-host-owner:src/shared/timeoutSettings.ts
  var owner = __endpointHostPorts.module("shared/timeoutSettings");
  var registerTimeoutCatalog = owner["registerTimeoutCatalog"];
  var readRegisteredTimeoutCatalog = owner["readRegisteredTimeoutCatalog"];
  var validateTimeoutOverrides = owner["validateTimeoutOverrides"];
  var configureTimeouts = owner["configureTimeouts"];
  var readTimeoutOverrides = owner["readTimeoutOverrides"];
  var getTimeoutMs = owner["getTimeoutMs"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/manager/qwenControlService.ts
  var import_node_child_process = __require("node:child_process");
  var import_node_fs2 = __toESM(__require("node:fs"), 1);
  var import_node_path2 = __toESM(__require("node:path"), 1);

  // endpoint-host-owner:src/shared/npmCli.ts
  var owner2 = __endpointHostPorts.module("shared/npmCli");
  var resolveNpmCli = owner2["resolveNpmCli"];

  // endpoint-host-owner:src/runtime/windowsProcessTree.ts
  var owner3 = __endpointHostPorts.module("runtime/windowsProcessTree");
  var runWindowsTaskkill = owner3["runWindowsTaskkill"];
  var stopChildProcessTree = owner3["stopChildProcessTree"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/qwenCodeContract.ts
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);
  var QWEN_CODE_PACKAGE = "@qwen-code/qwen-code";
  var QWEN_CODE_ENTRY_BASENAME = "cli-entry.js";
  var QWEN_CODE_INSTALL_COMMAND = `npm install -g ${QWEN_CODE_PACKAGE}`;
  var QWEN_CODE_DOC_URL = "https://github.com/QwenLM/qwen-code#readme";
  var QWEN_CODE_AUTH_DOC_URL = "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/";
  var QWEN_AUTH_ENV_BY_TYPE = {
    openai: "OPENAI_API_KEY",
    "openai-responses": "OPENAI_API_KEY",
    anthropic: "ANTHROPIC_API_KEY",
    gemini: "GEMINI_API_KEY",
    "vertex-ai": "GOOGLE_API_KEY",
    "qwen-oauth": "",
    "qwen-subscription": ""
  };
  var MAX_INLINE_PROMPT_LENGTH = 2e3;
  var QWEN_CODE_OWNED_ENTRIES = [
    "settings.json",
    "oauth_creds.json",
    "google_accounts.json",
    "installation_id",
    "projects",
    "tmp",
    "debug",
    "history",
    "commands",
    "skills",
    "extensions",
    "workflows",
    "memory.md"
  ];
  function resolveQwenHome(env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    const configured = env.QWEN_HOME?.trim();
    if (configured) {
      const expanded = configured === "~" ? home : configured.startsWith("~/") || configured.startsWith("~\\") ? import_node_path.default.join(home, configured.slice(2)) : configured;
      return import_node_path.default.isAbsolute(expanded) ? import_node_path.default.resolve(expanded) : import_node_path.default.resolve(expanded);
    }
    return import_node_path.default.join(home, ".qwen");
  }
  function resolveQwenRuntimeBaseDir(env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    const configured = env.QWEN_RUNTIME_DIR?.trim();
    if (configured) {
      const expanded = configured === "~" ? home : configured.startsWith("~/") || configured.startsWith("~\\") ? import_node_path.default.join(home, configured.slice(2)) : configured;
      return import_node_path.default.resolve(expanded);
    }
    return resolveQwenHome(env, home);
  }
  function sanitizeProjectPath(projectRoot, platform = process.platform) {
    const normalized = platform === "win32" ? projectRoot.toLowerCase() : projectRoot;
    return normalized.replace(/[^a-zA-Z0-9]/g, "-");
  }
  function normalizeProjectPath(value) {
    const trimmed = value?.trim();
    if (!trimmed) return "";
    const resolved = import_node_path.default.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
  function isValidSessionId(value) {
    const trimmed = value?.trim();
    if (!trimmed) return false;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
  }
  function newSessionId() {
    return globalThis.crypto.randomUUID();
  }
  function safeReadText(filePath) {
    try {
      return import_node_fs.default.readFileSync(filePath, "utf8");
    } catch {
      return void 0;
    }
  }
  function safeReadJson(filePath) {
    const text = safeReadText(filePath);
    if (text === void 0 || !text.trim()) return void 0;
    try {
      return JSON.parse(text);
    } catch {
      return void 0;
    }
  }
  function safeReadFirstJsonLine(filePath) {
    const text = safeReadText(filePath);
    if (text === void 0) return void 0;
    const firstBreak = text.indexOf("\n");
    const firstLine = (firstBreak >= 0 ? text.slice(0, firstBreak) : text).trim();
    if (!firstLine) return void 0;
    try {
      const parsed = JSON.parse(firstLine);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
    }
    return void 0;
  }
  function listDirectory(directory) {
    try {
      return import_node_fs.default.readdirSync(directory, { withFileTypes: true });
    } catch {
      return [];
    }
  }
  function isDirectory(candidate) {
    try {
      return import_node_fs.default.statSync(candidate).isDirectory();
    } catch {
      return false;
    }
  }
  function detectQwenCliEntries(qwenHome) {
    const present = [];
    for (const name of QWEN_CODE_OWNED_ENTRIES) {
      try {
        import_node_fs.default.statSync(import_node_path.default.join(qwenHome, name));
        present.push(name);
      } catch {
      }
    }
    return present;
  }
  function trimSessionName(value, fallback) {
    const collapsed = value.replace(/\s+/g, " ").trim();
    if (!collapsed) return fallback;
    return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
  }
  function readSessionTitleSidecar(chatsDir, sessionId) {
    return safeReadJson(import_node_path.default.join(chatsDir, `${sessionId}.title.json`));
  }
  function chatsDirectories(runtimeBaseDir) {
    const directories = [];
    for (const entry of listDirectory(import_node_path.default.join(runtimeBaseDir, "projects"))) {
      if (!entry.isDirectory()) continue;
      directories.push(import_node_path.default.join(runtimeBaseDir, "projects", entry.name, "chats"));
    }
    for (const entry of listDirectory(import_node_path.default.join(runtimeBaseDir, "tmp"))) {
      if (!entry.isDirectory()) continue;
      directories.push(import_node_path.default.join(runtimeBaseDir, "tmp", entry.name, "chats"));
    }
    return directories;
  }
  function readSessionFile(chatsDir, projectSlug, fileName) {
    const filePath = import_node_path.default.join(chatsDir, fileName);
    const candidates = [fileName.replace(/\.jsonl$/i, ""), fileName.replace(/\.json$/i, "")];
    const header = safeReadFirstJsonLine(filePath);
    const recordedId = typeof header?.sessionId === "string" ? header.sessionId.trim() : "";
    const sessionId = recordedId || candidates[0] || "";
    if (!sessionId) return void 0;
    const sidecar = readSessionTitleSidecar(chatsDir, sessionId);
    const cwd = typeof header?.cwd === "string" ? header.cwd.trim() : "";
    const prompt = typeof header?.prompt === "string" ? header.prompt.trim() : "";
    const startTime = typeof header?.startTime === "string" ? header.startTime.trim() : "";
    const sidecarUpdated = typeof sidecar?.updatedAt === "string" ? sidecar.updatedAt.trim() : "";
    let mtime = "";
    try {
      mtime = import_node_fs.default.statSync(filePath).mtime.toISOString();
    } catch {
      mtime = "";
    }
    return {
      sessionId,
      chatsDir,
      projectSlug,
      filePath,
      name: trimSessionName(sidecar?.displayName ?? prompt, sessionId.slice(0, 8)),
      ...cwd ? { projectPath: cwd } : {},
      ...sidecarUpdated || startTime || mtime ? { updatedAt: sidecarUpdated || startTime || mtime } : {},
      userNamed: sidecar?.source === "manual",
      archived: import_node_path.default.basename(chatsDir) === "archive" || chatsDir.includes(`${import_node_path.default.sep}archive${import_node_path.default.sep}`)
    };
  }
  function readQwenSessions(runtimeBaseDir, options = {}) {
    const warnings = [];
    const sessions = [];
    const seen = /* @__PURE__ */ new Set();
    const chatsRoots = chatsDirectories(runtimeBaseDir);
    const allDirectories = [...chatsRoots, ...chatsRoots.map((directory) => import_node_path.default.join(directory, "archive"))];
    for (const chatsDir of allDirectories) {
      const projectSlug = import_node_path.default.basename(import_node_path.default.dirname(chatsDir));
      for (const entry of listDirectory(chatsDir)) {
        if (!entry.isFile()) continue;
        if (!entry.name.toLowerCase().endsWith(".jsonl")) continue;
        const facts = readSessionFile(chatsDir, projectSlug, entry.name);
        if (!facts) continue;
        if (!options.includeConflicts && seen.has(facts.sessionId)) continue;
        seen.add(facts.sessionId);
        if (facts.archived && !options.includeArchived) continue;
        sessions.push({
          id: facts.sessionId,
          name: facts.name,
          ...facts.projectPath ? { projectPath: facts.projectPath } : {},
          projectSlug: facts.projectSlug,
          transcriptPath: facts.filePath,
          ...facts.archived ? { archived: true } : {},
          ...facts.updatedAt ? { updatedAt: facts.updatedAt } : {},
          userNamed: facts.userNamed
        });
      }
    }
    sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
    if (allDirectories.some((directory) => listDirectory(directory).length > 0) && sessions.length === 0) {
      warnings.push("\u5DF2\u53D1\u73B0 Qwen Code \u4F1A\u8BDD\u76EE\u5F55\uFF0C\u4F46\u5176\u4E2D\u6CA1\u6709\u53EF\u7EED\u6295\u7684\u4F1A\u8BDD\u8BB0\u5F55\uFF08\u53EF\u80FD\u5168\u90E8\u4F4D\u4E8E archive\uFF09\u3002");
    }
    const withoutProject = sessions.filter((session) => !session.projectPath);
    if (withoutProject.length > 0) {
      warnings.push(`\u6709 ${withoutProject.length} \u4E2A\u4F1A\u8BDD\u7F3A\u5C11\u9879\u76EE\u76EE\u5F55\u8BB0\u5F55\uFF0C\u65E0\u6CD5\u786E\u5B9A --resume \u7684\u5DE5\u4F5C\u76EE\u5F55\uFF1B\u8BF7\u91CD\u65B0\u626B\u63CF\u6216\u6539\u7528\u5DF2\u767B\u8BB0\u7684\u9879\u76EE\u76EE\u5F55\u3002`);
    }
    return { sessions, warnings };
  }
  function isSessionArchived(runtimeBaseDir, sessionId) {
    if (!isValidSessionId(sessionId)) return false;
    for (const chatsDir of chatsDirectories(runtimeBaseDir)) {
      const archiveDir = import_node_path.default.join(chatsDir, "archive");
      if (import_node_fs.default.existsSync(import_node_path.default.join(archiveDir, `${sessionId}.jsonl`))) return true;
    }
    return false;
  }
  function readQwenProjects(runtimeBaseDir, sessions) {
    const byPath = /* @__PURE__ */ new Map();
    for (const session of sessions) {
      if (!session.projectPath) continue;
      const key = normalizeProjectPath(session.projectPath);
      if (!key) continue;
      const existing = byPath.get(key);
      if (existing) {
        existing.sessionCount += 1;
        continue;
      }
      byPath.set(key, {
        label: import_node_path.default.basename(session.projectPath.replace(/\\/g, "/")) || session.projectPath,
        path: session.projectPath,
        slug: session.projectSlug ?? sanitizeProjectPath(session.projectPath),
        exists: import_node_fs.default.existsSync(session.projectPath),
        sessionCount: 1
      });
    }
    void runtimeBaseDir;
    return [...byPath.values()].sort(
      (left, right) => right.sessionCount - left.sessionCount || left.label.localeCompare(right.label)
    );
  }
  function authResult(method, message, details, loggedIn = true) {
    return {
      required: true,
      loggedIn,
      method,
      loginUrl: QWEN_CODE_AUTH_DOC_URL,
      message,
      details
    };
  }
  function readQwenAuthState(qwenHome, env = __endpointEnvironment) {
    const details = [];
    for (const [authType, variable] of Object.entries(QWEN_AUTH_ENV_BY_TYPE)) {
      if (!variable) continue;
      if (!env[variable]?.trim()) continue;
      details.push(`\u5DF2\u4ECE\u73AF\u5883\u53D8\u91CF ${variable} \u53D6\u5F97 ${authType} \u8BA4\u8BC1\u6240\u9700\u51ED\u636E\u3002`);
      if (authType === "vertex-ai") {
        const hasProject = Boolean(env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim());
        details.push(hasProject ? "\u5DF2\u8BBE\u7F6E GOOGLE_CLOUD_PROJECT\u3002" : "\u5DF2\u542F\u7528 Vertex AI\uFF0C\u4F46\u672A\u8BBE\u7F6E GOOGLE_CLOUD_PROJECT\u3002");
        return authResult("vertex-ai", hasProject ? "\u901A\u8FC7 Vertex AI \u8BA4\u8BC1\uFF08\u73AF\u5883\u53D8\u91CF\uFF09\u3002" : "\u5DF2\u9009\u62E9 Vertex AI\uFF0C\u4F46\u7F3A\u5C11 GOOGLE_CLOUD_PROJECT\u3002", details, hasProject);
      }
      const method = authType === "openai" || authType === "openai-responses" ? "openai" : authType === "anthropic" ? "anthropic" : "gemini";
      return authResult(method, `\u901A\u8FC7 ${authType} \u8BA4\u8BC1\uFF08\u73AF\u5883\u53D8\u91CF ${variable}\uFF09\u3002`, details);
    }
    const oauth = safeReadJson(import_node_path.default.join(qwenHome, "oauth_creds.json"));
    if (oauth) {
      const hasRefresh = typeof oauth.refresh_token === "string" && oauth.refresh_token.trim().length > 0;
      const hasAccess = typeof oauth.access_token === "string" && oauth.access_token.trim().length > 0;
      if (hasRefresh || hasAccess) {
        details.push("\u5DF2\u53D1\u73B0\u7F13\u5B58\u7684 Qwen \u8D26\u53F7\u51ED\u636E\uFF08oauth_creds.json\uFF09\u3002");
        const accounts = safeReadJson(import_node_path.default.join(qwenHome, "google_accounts.json"));
        const active = typeof accounts?.active === "string" ? accounts.active.trim() : "";
        if (active) details.push(`\u5F53\u524D\u8D26\u53F7\uFF1A${active}`);
        return authResult("qwen-oauth", active ? `\u5DF2\u7528 Qwen \u8D26\u53F7 ${active} \u767B\u5F55\u3002` : "\u5DF2\u53D1\u73B0\u7F13\u5B58\u7684 Qwen \u8D26\u53F7\u767B\u5F55\u51ED\u636E\u3002", details);
      }
      details.push("oauth_creds.json \u5B58\u5728\u4F46\u6CA1\u6709\u53EF\u7528\u7684\u8BBF\u95EE\u4EE4\u724C\uFF0C\u53EF\u80FD\u9700\u8981\u91CD\u65B0\u767B\u5F55\u3002");
    }
    const settings = safeReadJson(
      import_node_path.default.join(qwenHome, "settings.json")
    );
    const selectedType = settings?.security?.auth?.selectedType;
    const enforcedType = settings?.security?.auth?.enforcedType;
    const configured = typeof selectedType === "string" && selectedType.trim() ? selectedType.trim() : typeof enforcedType === "string" && enforcedType.trim() ? enforcedType.trim() : "";
    if (configured) {
      details.push(`settings.json \u8BB0\u5F55\u7684\u8BA4\u8BC1\u65B9\u5F0F\u4E3A ${configured}\uFF0C\u4F46\u6CA1\u6709\u53EF\u7528\u7684\u767B\u5F55\u51ED\u636E\u3002`);
      return authResult("none", "\u5DF2\u6709\u8BA4\u8BC1\u65B9\u5F0F\u914D\u7F6E\uFF0C\u4F46\u672A\u53D1\u73B0\u53EF\u7528\u767B\u5F55\u51ED\u636E\u3002", details, false);
    }
    details.push("\u672A\u53D1\u73B0\u7F13\u5B58\u7684 Qwen \u8D26\u53F7\u51ED\u636E\uFF0C\u4E5F\u6CA1\u6709\u53EF\u7528\u7684\u8BA4\u8BC1\u73AF\u5883\u53D8\u91CF\uFF08OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY / GOOGLE_API_KEY\uFF09\u3002");
    return authResult("none", "\u672A\u767B\u5F55\u3002\u8FD0\u884C\u4E00\u6B21 qwen \u5B8C\u6210 Qwen \u8D26\u53F7\u767B\u5F55\uFF0C\u6216\u8BBE\u7F6E\u8BA4\u8BC1\u6240\u9700\u7684\u73AF\u5883\u53D8\u91CF\u3002", details, false);
  }
  function defaultIsFile(filePath) {
    try {
      return import_node_fs.default.statSync(filePath).isFile();
    } catch {
      return false;
    }
  }
  function globalInstallRoots(env, platform, home) {
    const roots = [];
    if (platform === "win32") {
      const appData = env.APPDATA?.trim();
      if (appData) roots.push(import_node_path.default.join(appData, "npm", "node_modules"));
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        roots.push(import_node_path.default.join(localAppData, "npm", "node_modules"));
        roots.push(import_node_path.default.join(localAppData, "qwen-code", "node_modules"));
      }
    } else {
      const prefix = env.npm_config_prefix?.trim();
      if (prefix) roots.push(import_node_path.default.join(prefix, "lib", "node_modules"));
      roots.push("/usr/local/lib/node_modules");
      roots.push("/opt/homebrew/lib/node_modules");
      roots.push(import_node_path.default.join(home, ".npm-global", "lib", "node_modules"));
    }
    return roots;
  }
  function resolveQwenLaunch(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const execPath = options.execPath ?? process.execPath;
    const home = options.home ?? import_node_os.default.homedir();
    const configured = env.QWEN_CODE_BIN?.trim();
    if (configured) {
      if (isFile(configured)) {
        return configured.toLowerCase().endsWith(".js") ? { kind: "node-entry", executable: execPath, entryPath: configured } : { kind: "command", command: configured };
      }
      const nearbyEntry = import_node_path.default.join(
        import_node_path.default.dirname(import_node_path.default.dirname(configured)),
        "node_modules",
        "@qwen-code",
        "qwen-code",
        QWEN_CODE_ENTRY_BASENAME
      );
      if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
      return { kind: "command", command: configured };
    }
    const entryCandidates = [];
    const shimCandidates = [];
    for (const root of globalInstallRoots(env, platform, home)) {
      entryCandidates.push(import_node_path.default.join(root, "@qwen-code", "qwen-code", QWEN_CODE_ENTRY_BASENAME));
      entryCandidates.push(import_node_path.default.join(root, QWEN_CODE_PACKAGE, QWEN_CODE_ENTRY_BASENAME));
    }
    if (platform === "win32") {
      const appData = env.APPDATA?.trim();
      if (appData) shimCandidates.push(import_node_path.default.join(appData, "npm", "qwen.cmd"));
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        shimCandidates.push(import_node_path.default.join(localAppData, "npm", "qwen.cmd"));
        shimCandidates.push(import_node_path.default.join(localAppData, "qwen-code", "qwen.cmd"));
      }
    }
    for (const candidate of entryCandidates) {
      if (isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
    }
    for (const candidate of shimCandidates) {
      if (isFile(candidate)) return { kind: "command", command: candidate };
    }
    return { kind: "command", command: platform === "win32" ? "qwen.cmd" : "qwen" };
  }
  function findQwenOnPath(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    const names = platform === "win32" ? ["qwen.cmd", "qwen.exe", "qwen.bat", "qwen"] : ["qwen"];
    for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
      const trimmed = directory.trim().replace(/^"(.*)"$/, "$1");
      if (!trimmed) continue;
      for (const name of names) {
        const candidate = import_node_path.default.join(trimmed, name);
        if (isFile(candidate)) return candidate;
      }
    }
    return void 0;
  }
  function buildQwenArgs(input) {
    const sessionId = input.sessionId?.trim();
    const newSessionId2 = input.newSessionId?.trim();
    if (sessionId && newSessionId2) {
      throw new Error("--resume and --session-id are mutually exclusive; provide only one session address.");
    }
    if (newSessionId2 && !isValidSessionId(newSessionId2)) {
      throw new Error("--session-id requires a UUID; generate the first session ID with a UUID v4.");
    }
    const args = [];
    args.push("--output-format", input.outputFormat?.trim() || "json");
    const approvalMode = input.approvalMode?.trim();
    if (approvalMode) {
      args.push(`--approval-mode=${approvalMode}`);
    }
    const model = input.model?.trim();
    if (model) args.push("--model", model);
    if (sessionId) args.push("--resume", sessionId);
    else if (newSessionId2) args.push("--session-id", newSessionId2);
    args.push("--prompt", input.prompt);
    return { args, mode: sessionId ? "resume" : "create" };
  }
  function asFrames(value) {
    if (Array.isArray(value)) {
      const frames = value.filter((item) => Boolean(item) && typeof item === "object" && !Array.isArray(item));
      return frames.length ? frames : void 0;
    }
    if (value && typeof value === "object") return [value];
    return void 0;
  }
  function parseQwenHeadlessOutput(stdout) {
    const text = stdout.trim();
    if (!text) return {};
    const collect = (candidate) => {
      let parsed;
      try {
        parsed = JSON.parse(candidate);
      } catch {
        return void 0;
      }
      const frames = asFrames(parsed);
      if (!frames) return void 0;
      const resultFrame = [...frames].reverse().find((frame) => frame.type === "result") ?? void 0;
      const sessionIdValue = resultFrame?.session_id ?? frames.find((frame) => typeof frame.session_id === "string")?.session_id;
      const sessionId = typeof sessionIdValue === "string" && sessionIdValue.trim() ? sessionIdValue.trim() : void 0;
      if (!resultFrame) {
        return sessionId ? { sessionId } : void 0;
      }
      const subtype = typeof resultFrame.subtype === "string" ? resultFrame.subtype : void 0;
      const isError = resultFrame.is_error === true || subtype?.startsWith("error") ? true : resultFrame.is_error === false || subtype === "success" ? false : void 0;
      const errorValue = resultFrame.error;
      let error;
      if (typeof errorValue === "string") error = errorValue;
      else if (errorValue && typeof errorValue === "object") {
        const message = errorValue.message;
        error = typeof message === "string" ? message : JSON.stringify(errorValue);
      }
      const resultText = typeof resultFrame.result === "string" ? resultFrame.result : void 0;
      return {
        ...resultText === void 0 ? {} : { response: resultText },
        ...error === void 0 ? {} : { error },
        ...subtype === void 0 ? {} : { errorSubtype: subtype },
        ...sessionId === void 0 ? {} : { sessionId },
        ...isError === void 0 ? {} : { isError },
        stats: resultFrame.usage
      };
    };
    const whole = collect(text);
    if (whole) return whole;
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = collect(lines[index]);
      if (parsed) return parsed;
    }
    const arrayStart = text.indexOf("[");
    const arrayEnd = text.lastIndexOf("]");
    if (arrayStart >= 0 && arrayEnd > arrayStart) {
      const parsed = collect(text.slice(arrayStart, arrayEnd + 1));
      if (parsed) return parsed;
    }
    const objectStart = text.indexOf("{");
    const objectEnd = text.lastIndexOf("}");
    if (objectStart >= 0 && objectEnd > objectStart) {
      const parsed = collect(text.slice(objectStart, objectEnd + 1));
      if (parsed) return parsed;
    }
    return { unparsedText: text };
  }
  function classifyQwenFailure(input) {
    if (input.timedOut) {
      return {
        class: "timeout",
        message: "Qwen Code \u5728\u8D85\u65F6\u65F6\u95F4\u5185\u6CA1\u6709\u7ED3\u675F\u3002",
        repair: "\u5148\u67E5\u770B\u539F\u4F1A\u8BDD\u662F\u5426\u7B49\u5F85\u5BA1\u6279\u6216\u4ECD\u5728\u6267\u884C\uFF0C\u518D\u6309\u5F53\u524D\u5BA1\u6279\u914D\u7F6E\u5904\u7406\uFF1B\u786E\u9700\u7B49\u5F85\u66F4\u4E45\u65F6\u8C03\u6574\u8D85\u65F6\u3002"
      };
    }
    const detail = `${input.errorMessage ?? ""} ${input.stderr ?? ""}`.trim() || `${input.stdout ?? ""}`.trim();
    const lowered = detail.toLowerCase();
    const failed = input.isError === true || (input.exitCode ?? 0) !== 0;
    if (!failed) return void 0;
    if (lowered.includes("no auth type is selected") || lowered.includes("please configure an auth type")) {
      return {
        class: "auth",
        message: "Qwen Code \u6CA1\u6709\u53EF\u7528\u7684\u8BA4\u8BC1\u65B9\u5F0F\u3002",
        repair: "\u8FD0\u884C\u4E00\u6B21 qwen \u5B8C\u6210 Qwen \u8D26\u53F7\u767B\u5F55\uFF0C\u6216\u5728\u8FD0\u884C Rabi \u7684\u73AF\u5883\u91CC\u8BBE\u7F6E\u8BA4\u8BC1\u6240\u9700 API Key\uFF08\u4F8B\u5982 OPENAI_API_KEY\uFF09\uFF0C\u4E5F\u53EF\u7528 --auth-type \u6307\u5B9A provider\u3002"
      };
    }
    if (lowered.includes("the configured auth type is") || lowered.includes("re-authenticate")) {
      return {
        class: "auth",
        message: "Qwen Code \u7684\u5F3A\u5236\u8BA4\u8BC1\u65B9\u5F0F\u4E0E\u5F53\u524D\u8BA4\u8BC1\u65B9\u5F0F\u4E0D\u4E00\u81F4\u3002",
        repair: "\u68C0\u67E5 ~/.qwen/settings.json \u7684 security.auth.enforcedType\uFF0C\u4F7F\u5176\u4E0E\u5F53\u524D\u767B\u5F55\u6216 API Key \u65B9\u5F0F\u4E00\u81F4\u3002"
      };
    }
    if (lowered.includes("401") || lowered.includes("unauthorized") || lowered.includes("invalid api key") || lowered.includes("api key is not set")) {
      return {
        class: "auth",
        message: "Qwen Code \u7684\u51ED\u636E\u88AB\u62D2\u7EDD\u6216\u7F3A\u5931\u3002",
        repair: "\u786E\u8BA4\u5BF9\u5E94 provider \u7684 API Key \u4ECD\u6709\u6548\uFF0C\u5E76\u5728\u8FD0\u884C Rabi \u7684\u73AF\u5883\u91CC\u91CD\u65B0\u8BBE\u7F6E\uFF1BQwen \u8D26\u53F7\u767B\u5F55\u8FC7\u671F\u65F6\u91CD\u65B0\u8FD0\u884C\u4E00\u6B21 qwen\u3002"
      };
    }
    if (lowered.includes("no saved session found with id") || lowered.includes("no previous sessions found") || lowered.includes("session not found") || lowered.includes("invalid session identifier")) {
      return {
        class: "session",
        message: "Qwen Code \u65E0\u6CD5\u6062\u590D\u8BE5\u4F1A\u8BDD\uFF1A\u8BE5\u5DE5\u4F5C\u76EE\u5F55\u4E0B\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD\u8BB0\u5F55\u3002",
        repair: "\u786E\u8BA4\u5DE5\u4F5C\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u6240\u5C5E\u9879\u76EE\u4E00\u81F4\uFF08Qwen Code \u6309\u9879\u76EE\u76EE\u5F55\u5206\u7EC4\u4F1A\u8BDD\uFF09\uFF0C\u91CD\u65B0\u626B\u63CF\u540E\u91CD\u65B0\u7ED1\u5B9A\uFF1B\u5FC5\u8981\u65F6\u5148\u5728 CLI \u91CC\u65B0\u5EFA\u4F1A\u8BDD\u3002"
      };
    }
    if (lowered.includes("chat recording") || lowered.includes("history is not saved")) {
      return {
        class: "recording",
        message: "Qwen Code \u7684\u4F1A\u8BDD\u8BB0\u5F55\u88AB\u5173\u95ED\uFF0C\u65E0\u6CD5 --resume \u5230\u540C\u4E00\u4F1A\u8BDD\u3002",
        repair: "\u5728 ~/.qwen/settings.json \u6216\u672C\u6B21\u8FD0\u884C\u53C2\u6570\u91CC\u542F\u7528\u4F1A\u8BDD\u8BB0\u5F55\uFF08--chat-recording\uFF09\uFF0C\u5426\u5219\u6BCF\u6B21\u6295\u9012\u90FD\u53EA\u80FD\u65B0\u5EFA\u4F1A\u8BDD\u3002"
      };
    }
    if (lowered.includes("no input provided via stdin")) {
      return {
        class: "input",
        message: "Qwen Code \u6CA1\u6709\u6536\u5230\u63D0\u793A\u8BCD\uFF1A\u672C\u6B21\u53C2\u6570\u5F62\u6001\u6CA1\u6709\u628A\u6B63\u6587\u4EA4\u7ED9\u5B83\u3002",
        repair: "\u7528 --prompt \u4F20\u6B63\u6587\uFF08\u4E0D\u8981\u4F9D\u8D56\u4F4D\u7F6E\u53C2\u6570\uFF09\uFF0C\u6216\u628A\u6D88\u606F\u5199\u5165\u6587\u4EF6\u540E\u7531\u6587\u4EF6\u53D6\u4EF6\u6307\u4EE4\u8BFB\u53D6\uFF1B\u786E\u8BA4\u6CA1\u6709\u540C\u65F6\u4F20 --yolo \u4E0E --approval-mode\u3002"
      };
    }
    if (lowered.includes("cannot use both") || lowered.includes("must be a valid uuid") || lowered.includes("invalid --session-id") || lowered.includes("unknown argument") || lowered.includes("not enough arguments")) {
      return {
        class: "input",
        message: "Qwen Code \u8BA4\u4E3A\u672C\u6B21\u53C2\u6570\u65E0\u6548\u3002",
        repair: "\u68C0\u67E5\u4F1A\u8BDD ID \u662F\u5426\u4E3A\u5408\u6CD5 UUID\u3001\u5BA1\u6279\u6A21\u5F0F\u662F\u5426\u4E3A plan/default/auto-edit/auto/yolo\uFF0C\u4EE5\u53CA\u662F\u5426\u540C\u65F6\u4F20\u4E86\u4E92\u65A5\u53C2\u6570\u3002"
      };
    }
    if (lowered.includes("enotdir") || lowered.includes("no such file or directory, chdir") || lowered.includes("cwd")) {
      return {
        class: "workspace",
        message: "Qwen Code \u65E0\u6CD5\u8FDB\u5165\u6307\u5B9A\u7684\u5DE5\u4F5C\u76EE\u5F55\u3002",
        repair: "\u786E\u8BA4\u8BE5\u76EE\u5F55\u5B58\u5728\u4E14\u662F\u76EE\u5F55\uFF1B\u4FEE\u6B63\u8DEF\u7531\u91CC\u7684\u5DE5\u4F5C\u76EE\u5F55\u540E\u91CD\u65B0\u6295\u9012\u3002"
      };
    }
    if (lowered.includes("fatalconfigerror") || lowered.includes("failed to load settings") || lowered.includes("failed to initialize session service") || lowered.includes("invalid settings")) {
      return {
        class: "config",
        message: "Qwen Code \u914D\u7F6E\u65E0\u6CD5\u52A0\u8F7D\u3002",
        repair: "\u68C0\u67E5 ~/.qwen/settings.json \u662F\u5426\u4E3A\u5408\u6CD5 JSON\uFF0C\u5FC5\u8981\u65F6\u5728 CLI \u4E2D\u8FD0\u884C /settings \u6216 /doctor \u4FEE\u590D\u3002"
      };
    }
    if (lowered.includes("enoent") || lowered.includes("not found") || lowered.includes("\u4E0D\u662F\u5185\u90E8\u6216\u5916\u90E8\u547D\u4EE4") || lowered.includes("eacces")) {
      return {
        class: "not-installed",
        message: "\u627E\u4E0D\u5230 Qwen Code \u53EF\u6267\u884C\u5165\u53E3\u3002",
        repair: `\u6267\u884C ${QWEN_CODE_INSTALL_COMMAND}\uFF0C\u6216\u5728\u8BBE\u7F6E\u91CC\u586B\u5199 qwen.cmd / cli-entry.js \u7684\u5B8C\u6574\u8DEF\u5F84\u3002`
      };
    }
    if (lowered.includes("cancelled") || lowered.includes("aborted by user")) {
      return { class: "cancelled", message: "Qwen Code \u88AB\u53D6\u6D88\u3002", repair: "\u786E\u8BA4\u53D6\u6D88\u6765\u6E90\u540E\u91CD\u65B0\u6295\u9012\u3002" };
    }
    return {
      class: "turn",
      message: detail || `Qwen Code \u4EE5\u9000\u51FA\u7801 ${input.exitCode ?? "\u672A\u77E5"} \u7ED3\u675F\u3002`,
      repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u8BB0\u5F55\u7684 stderr \u6458\u8981\uFF0C\u786E\u8BA4\u767B\u5F55\u3001\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002"
    };
  }
  function discoverQwen(env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    const qwenHome = resolveQwenHome(env, home);
    const runtimeBaseDir = resolveQwenRuntimeBaseDir(env, home);
    const qwenHomeExists = isDirectory(qwenHome);
    const qwenCliEntries = detectQwenCliEntries(qwenHome);
    const warnings = [];
    let sessions = [];
    if (qwenHomeExists) {
      const scanned = readQwenSessions(runtimeBaseDir);
      sessions = scanned.sessions;
      warnings.push(...scanned.warnings);
    }
    const projects = readQwenProjects(runtimeBaseDir, sessions);
    return { qwenHome, qwenHomeExists, runtimeBaseDir, qwenCliEntries, projects, sessions, warnings };
  }
  function describeSessionState(runtimeBaseDir, sessionId) {
    if (!sessionId.trim()) return "absent";
    if (!isValidSessionId(sessionId)) return "invalid";
    if (isSessionArchived(runtimeBaseDir, sessionId)) return "archived";
    for (const chatsDir of chatsDirectories(runtimeBaseDir)) {
      if (import_node_fs.default.existsSync(import_node_path.default.join(chatsDir, `${sessionId}.jsonl`))) return "bound";
    }
    return "absent";
  }

  // src/plugins/io.rabiroute.agent.qwen-code/src/manager/qwenControlService.ts
  function resolveQwenInstallNpmCli(options = {}) {
    const execPath = options.execPath ?? process.execPath;
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = (filename) => {
      try {
        return import_node_fs2.default.statSync(filename).isFile();
      } catch {
        return false;
      }
    };
    try {
      return resolveNpmCli({ execPath, env, platform, isFile });
    } catch (error) {
      if (env.npm_execpath?.trim()) throw error;
    }
    const paths = platform === "win32" ? import_node_path2.default.win32 : import_node_path2.default.posix;
    const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    for (const entry of configuredPath.split(platform === "win32" ? /;(?=(?:[^"]*"[^"]*")*[^"]*$)/ : ":")) {
      const directory = entry.trim().replace(/^"(.*)"$/, "$1");
      if (!directory) continue;
      for (const name of platform === "win32" ? ["npm.cmd", "npm"] : ["npm"]) {
        const shim = paths.resolve(directory, name);
        if (!isFile(shim)) continue;
        let actual;
        try {
          actual = import_node_fs2.default.realpathSync(shim);
        } catch {
          continue;
        }
        if (paths.basename(actual) === "npm-cli.js" && isFile(actual)) return actual;
        if (platform === "win32") {
          try {
            return resolveNpmCli({ execPath: paths.join(paths.dirname(actual), "node.exe"), env: {}, platform, isFile });
          } catch {
          }
        }
      }
    }
    throw new Error("npm CLI was not found beside Node or on the configured PATH. Repair the local Node/npm installation before installing Qwen Code.");
  }
  var QwenControlProcessScope = class {
    constructor(stopProcessTree = stopChildProcessTree) {
      this.stopProcessTree = stopProcessTree;
    }
    stopProcessTree;
    children = /* @__PURE__ */ new Map();
    closures = /* @__PURE__ */ new WeakMap();
    accepting = true;
    stopFlight;
    track(child) {
      const closed = new Promise((resolve) => child.once("close", () => {
        this.children.delete(child);
        resolve();
      }));
      this.children.set(child, closed);
      this.closures.set(child, closed);
      if (!this.accepting) {
        void this.terminate(child).catch(() => {
        });
        throw new Error("Qwen provider control plugin is stopping.");
      }
      return child;
    }
    assertAccepting() {
      if (!this.accepting) throw new Error("Qwen provider control plugin is stopping.");
    }
    join(child) {
      const closed = this.closures.get(child);
      if (!closed) throw new Error("Qwen provider process is not owned by this scope.");
      return closed;
    }
    async terminate(child) {
      try {
        await this.stopProcessTree(child);
      } catch (error) {
        if (child.exitCode === null && !child.kill()) throw error;
      }
      await this.join(child);
    }
    stop() {
      this.accepting = false;
      return this.stopFlight ??= this.stopOwnedProcesses();
    }
    async stopOwnedProcesses() {
      while (this.children.size) {
        const outcomes = await Promise.allSettled([...this.children.keys()].map((child) => this.terminate(child)));
        const failures = outcomes.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : []);
        if (failures.length) throw new AggregateError(failures, "Qwen provider process cleanup failed.");
      }
    }
  };
  var QwenControlService = class {
    constructor(dependencies = {}) {
      this.dependencies = dependencies;
      this.scope = dependencies.scope ?? new QwenControlProcessScope();
    }
    dependencies;
    scope;
    async install() {
      this.scope.assertAccepting();
      let child;
      try {
        return await new Promise((resolve, reject) => {
          const execute = this.dependencies.execInstall ?? ((callback) => {
            const environment = { ...__endpointEnvironment };
            const executable = process.execPath;
            const npmCli = resolveQwenInstallNpmCli({ execPath: executable, env: environment });
            this.scope.assertAccepting();
            return (0, import_node_child_process.execFile)(executable, [npmCli, "install", "-g", QWEN_CODE_PACKAGE], {
              shell: false,
              windowsHide: true,
              timeout: getTimeoutMs("backend.manager.qwenControlService.install.execFile.timeout", 18e4),
              env: environment
            }, callback);
          });
          this.scope.assertAccepting();
          child = execute((error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }));
          this.scope.track(child);
          child.once("error", reject);
        });
      } finally {
        if (child) await this.scope.join(child);
      }
    }
    async stop() {
      await this.scope.stop();
    }
  };

  // endpoint-host-owner:src/shared/agentProviderControlContract.ts
  var owner4 = __endpointHostPorts.module("shared/agentProviderControlContract");
  var createAgentProviderControlOperationContract = owner4["createAgentProviderControlOperationContract"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/manager/qwenControlOperations.ts
  var json = (schema) => ({ mediaType: "application/json", schema });
  var failure = {
    type: "object",
    additionalProperties: false,
    required: ["ok"],
    properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
  };
  function createQwenControlOperations(context) {
    return [
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.qwen.install",
          "POST",
          "/api/agent/qwen-install",
          `Install the existing global ${QWEN_CODE_INSTALL_COMMAND} package through its native process owner.`,
          {
            "200": json({
              type: "object",
              additionalProperties: false,
              required: ["ok", "stdout", "stderr"],
              properties: { ok: { const: true }, stdout: { type: "string" }, stderr: { type: "string" } }
            }),
            "500": json(failure)
          },
          {
            mode: "global-package-install",
            description: "Run the native npm global installation once, with its existing 180-second process timeout; wait for actual process and stdio close before completing or retiring."
          },
          {
            strategy: "inspect-installation-no-replay",
            receiptPath: "/api/agent/qwen-status",
            description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
          },
          true
        ),
        handler: async (input) => {
          try {
            input.signal?.throwIfAborted();
            const { stdout = "", stderr = "" } = await context.installQwenCode();
            return { status: 200, body: { ok: true, stdout: stdout.trim(), stderr: stderr.trim() } };
          } catch (error) {
            const detail = error;
            return {
              status: 500,
              body: {
                ok: false,
                ...detail?.message === void 0 ? {} : { error: detail.message },
                ...detail?.stderr === void 0 ? {} : { stderr: detail.stderr }
              }
            };
          }
        }
      },
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.qwen.status",
          "GET",
          "/api/agent/qwen-status",
          "Read the existing Qwen Code executable discovery, cached credential state and session inventory without starting the CLI.",
          {
            "200": json({
              type: "object",
              additionalProperties: true,
              required: ["installed", "qwenHome", "auth"],
              properties: {
                installed: { type: "boolean" },
                launchKind: { type: "string" },
                executablePath: { type: "string" },
                qwenHome: { type: "string" },
                runtimeBaseDir: { type: "string" },
                auth: { type: "object", additionalProperties: true },
                projectCount: { type: "integer", minimum: 0 },
                sessionCount: { type: "integer", minimum: 0 },
                qwenCliEntries: { type: "array", items: { type: "string" } },
                boundSessionState: { type: "string" },
                warnings: { type: "array", items: { type: "string" } }
              }
            }),
            "500": json(failure)
          },
          {
            mode: "read",
            description: "Read native executable discovery, existing Qwen Code credential files and session inventory; does not install packages, log in or execute prompts."
          },
          {
            strategy: "repeatable-read",
            description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${QWEN_CODE_INSTALL_COMMAND}; see ${QWEN_CODE_DOC_URL}.`
          }
        ),
        handler: async () => {
          try {
            return { status: 200, body: await context.getQwenCodeStatus() };
          } catch (error) {
            return { status: 500, body: { ok: false, error: String(error) } };
          }
        }
      }
    ];
  }

  // endpoint-host-owner:src/agentAdapters/managerScanShared.ts
  var owner5 = __endpointHostPorts.module("agentAdapters/managerScanShared");
  var agentScanManifestFields = owner5["agentScanManifestFields"];
  var getRuntimeList = owner5["getRuntimeList"];
  var normalizeComparablePath = owner5["normalizeComparablePath"];
  var projectOptionsFromPaths = owner5["projectOptionsFromPaths"];
  var checkHttpEndpoint = owner5["checkHttpEndpoint"];
  var collectAgentCwdOptions = owner5["collectAgentCwdOptions"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/agentAdapters/qwenCodeManagerApi.ts
  function detectQwenLaunch(env = __endpointEnvironment) {
    const launch = resolveQwenLaunch({ env });
    if (launch.kind === "node-entry") {
      return { launch, executablePath: launch.entryPath };
    }
    const onPath = findQwenOnPath({ env });
    return { launch, ...onPath ? { executablePath: onPath } : {} };
  }
  function getQwenCodeStatus() {
    const env = __endpointEnvironment;
    const qwenHome = resolveQwenHome(env);
    const runtimeBaseDir = resolveQwenRuntimeBaseDir(env);
    const discovery = discoverQwen(env);
    const { launch, executablePath } = detectQwenLaunch(env);
    const auth = readQwenAuthState(qwenHome, env);
    const boundSessionId = env.QWEN_CODE_SESSION_ID?.trim() ?? "";
    return {
      installed: launch.kind === "node-entry" || Boolean(executablePath),
      launchKind: launch.kind,
      executablePath: executablePath ?? (launch.kind === "node-entry" ? launch.entryPath : launch.command),
      qwenHome,
      runtimeBaseDir,
      auth,
      projectCount: discovery.projects.length,
      sessionCount: discovery.sessions.length,
      qwenCliEntries: discovery.qwenCliEntries,
      boundSessionState: boundSessionId ? describeSessionState(runtimeBaseDir, boundSessionId) : "absent",
      warnings: discovery.warnings
    };
  }

  // endpoint-host-owner:src/agentAdapters/managerNativeOperations.ts
  var owner6 = __endpointHostPorts.module("agentAdapters/managerNativeOperations");
  var filterNativeAgentThreads = owner6["filterNativeAgentThreads"];
  var pageNativeAgentThreadMessages = owner6["pageNativeAgentThreadMessages"];
  var nativeOperations = owner6["nativeOperations"];
  var commonManagerOperations = owner6["commonManagerOperations"];
  var createAgentScanOperations = owner6["createAgentScanOperations"];
  var bridgeOperations = owner6["bridgeOperations"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/qwenNativeThreads.ts
  var import_promises = __toESM(__require("node:fs/promises"), 1);

  // src/plugins/io.rabiroute.agent.qwen-code/src/qwenCode.ts
  var import_node_fs3 = __toESM(__require("node:fs"), 1);
  var import_node_path3 = __toESM(__require("node:path"), 1);
  var import_node_child_process2 = __require("node:child_process");

  // endpoint-host-owner:src/config.ts
  var owner7 = __endpointHostPorts.module("config");
  var runtimeLayout = owner7["runtimeLayout"];
  var defaultGroupNotificationTemplate = owner7["defaultGroupNotificationTemplate"];
  var defaultGroupAtNotificationTemplate = owner7["defaultGroupAtNotificationTemplate"];
  var defaultGroupDirectReplyNotificationTemplate = owner7["defaultGroupDirectReplyNotificationTemplate"];
  var defaultGroupIndirectReplyNotificationTemplate = owner7["defaultGroupIndirectReplyNotificationTemplate"];
  var defaultPrivateNotificationTemplate = owner7["defaultPrivateNotificationTemplate"];
  var defaultHeartbeatNotificationTemplate = owner7["defaultHeartbeatNotificationTemplate"];
  var defaultVoiceTranscriptNotificationTemplate = owner7["defaultVoiceTranscriptNotificationTemplate"];
  var parseMessageAdapterType = owner7["parseMessageAdapterType"];
  var parseMessageAdapterTypes = owner7["parseMessageAdapterTypes"];
  var normalizeRuntimeRouteProfiles = owner7["normalizeRuntimeRouteProfiles"];
  var config = owner7["config"];
  var setBotProfile = owner7["setBotProfile"];
  var rolePathsFor = owner7["rolePathsFor"];
  var rolePathsForRoute = owner7["rolePathsForRoute"];
  var isTargetGroup = owner7["isTargetGroup"];

  // endpoint-host-owner:src/agentAdapters/stateReporter.ts
  var owner8 = __endpointHostPorts.module("agentAdapters/stateReporter");
  var reportAgentState = owner8["reportAgentState"];

  // endpoint-host-owner:src/observability/dataMutationAudit.ts
  var owner9 = __endpointHostPorts.module("observability/dataMutationAudit");
  var createOperationContext = owner9["createOperationContext"];
  var runWithOperationContext = owner9["runWithOperationContext"];
  var currentOperationContext = owner9["currentOperationContext"];
  var installDataMutationAuditSink = owner9["installDataMutationAuditSink"];
  var recordDataMutationAudit = owner9["recordDataMutationAudit"];

  // src/plugins/io.rabiroute.agent.qwen-code/src/qwenCode.ts
  var notificationQueue = Promise.resolve();
  var memoryState = baseState();
  var SCRIPT_PROMPT = "Read the UTF-8 task at the file path in environment variable RABIROUTE_QWEN_PROMPT_FILE, then follow all instructions in that file.";
  function runtimeConfig() {
    return config;
  }
  function resolveQwenSessionId(envValue, configuredValue) {
    return envValue?.trim() || configuredValue?.trim() || "";
  }
  function resolveQwenSessionName(envValue, configuredValue) {
    return envValue?.trim() || configuredValue?.trim() || "";
  }
  function qwenSessionId() {
    return resolveQwenSessionId(__endpointEnvironment.QWEN_CODE_SESSION_ID, runtimeConfig().qwenSessionId);
  }
  function qwenSessionName() {
    return resolveQwenSessionName(__endpointEnvironment.QWEN_CODE_SESSION_NAME, runtimeConfig().qwenSessionName);
  }
  function qwenCwd() {
    return __endpointEnvironment.QWEN_CODE_CWD?.trim() || runtimeConfig().qwenCwd?.trim() || config.codexCwd;
  }
  function qwenApprovalMode() {
    return __endpointEnvironment.QWEN_CODE_APPROVAL_MODE?.trim() || "";
  }
  function qwenModel() {
    return __endpointEnvironment.QWEN_CODE_MODEL?.trim() || "";
  }
  function qwenTimeoutMs() {
    const configured = Number(__endpointEnvironment.QWEN_CODE_TIMEOUT_MS);
    return getTimeoutMs("agent.qwen.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1e3);
  }
  function readState() {
    return memoryState;
  }
  function writeState(state) {
    memoryState = state;
    reportAgentState("qwenCode", state);
  }
  function baseState() {
    return {
      agentAdapterType: "qwenCode",
      monitorSessionName: qwenSessionName() || "Qwen Code",
      monitorSessionSource: sourceDescription(resolveQwenLaunch()),
      monitorProjectPath: qwenCwd()
    };
  }
  function sourceDescription(launch) {
    return launch.kind === "node-entry" ? `${launch.executable} ${launch.entryPath}` : launch.command;
  }
  function truncate(value, maxLength = 4e3) {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
  }
  function appendJsonl(filePath, item) {
    try {
      import_node_fs3.default.mkdirSync(import_node_path3.default.dirname(filePath), { recursive: true });
      import_node_fs3.default.appendFileSync(filePath, `${JSON.stringify(item)}
`, "utf8");
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "agent-session",
        event: "qwen_code_record_append_failed",
        owner: "qwen-code",
        action: "append-record",
        target: { type: "qwen-code-record", id: import_node_path3.default.basename(filePath) },
        dataSource: { kind: "ledger", id: import_node_path3.default.basename(filePath) },
        outcome: "failed",
        error
      });
      return;
    }
    recordDataMutationAudit({
      group: "agent-session",
      event: "qwen_code_record_appended",
      owner: "qwen-code",
      action: "append-record",
      target: { type: "qwen-code-record", id: import_node_path3.default.basename(filePath) },
      dataSource: { kind: "ledger", id: import_node_path3.default.basename(filePath) },
      outcome: "committed"
    });
  }
  function isWindowsCommandScript(command) {
    if (process.platform !== "win32") return false;
    const extension = import_node_path3.default.extname(command).toLowerCase();
    return extension === ".cmd" || extension === ".bat";
  }
  var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
  function commandScriptArgument(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  }
  function waitForQwenProcess(child, timeoutMs, stopProcessTree = stopChildProcessTree) {
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let processError;
      let termination;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        termination = Promise.resolve().then(() => stopProcessTree(child));
        void termination.catch(() => {
        });
      }, timeoutMs);
      child.stdout?.on("data", (data) => {
        stdout += data.toString();
      });
      child.stderr?.on("data", (data) => {
        stderr += data.toString();
      });
      child.once("error", (error) => {
        processError = error;
      });
      child.once("close", async (code, signal) => {
        clearTimeout(timer);
        if (termination) {
          try {
            await termination;
          } catch (cause) {
            reject(new Error(`Qwen Code timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause }));
            return;
          }
        }
        if (processError) {
          reject(new Error(`Qwen Code failed to start. Set QWEN_CODE_BIN to the CLI executable path. ${processError.message}`));
          return;
        }
        if (signal && !timedOut) {
          reject(new Error(`Qwen Code terminated by ${signal}.`));
          return;
        }
        resolve({ stdout, stderr, code, signal, timedOut });
      });
    });
  }
  function planQwenDelivery(message, promptPath, launch, options = {}) {
    const script = launch.kind === "command" && isWindowsCommandScript(launch.command);
    const existing = options.threadId?.trim() || qwenSessionId();
    if (existing && !isValidSessionId(existing)) {
      throw new Error(
        `\u5DF2\u7ED1\u5B9A\u7684\u4F1A\u8BDD ID "${existing}" \u4E0D\u662F\u5408\u6CD5 UUID\uFF0CQwen Code \u7684 --session-id/--resume \u90FD\u4E0D\u63A5\u53D7\u3002\u8BF7\u91CD\u65B0\u626B\u63CF\u4F1A\u8BDD\u540E\u91CD\u65B0\u9009\u62E9\u3002`
      );
    }
    const created = existing ? "" : newSessionId();
    const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
    const childPrompt = script ? SCRIPT_PROMPT : longMessage ? `\u6D88\u606F\u5185\u5BB9\u5DF2\u5199\u5165\u6587\u4EF6\uFF0C\u8BF7\u4F7F\u7528\u6587\u4EF6\u8BFB\u53D6\u5DE5\u5177\u8BFB\u53D6\u4EE5\u4E0B\u8DEF\u5F84\u7684\u5B8C\u6574\u5185\u5BB9\uFF0C\u7136\u540E\u5B8C\u5168\u6309\u7167\u6587\u4EF6\u5185\u7684\u6307\u4EE4\u6267\u884C\uFF08\u4E0D\u8981\u8DF3\u8FC7\u8BFB\u53D6\u6B65\u9AA4\uFF0C\u6587\u4EF6\u4E2D\u6709\u5B8C\u6574\u7684\u4EFB\u52A1\u8BF4\u660E\uFF09\uFF1A
${promptPath}` : message;
    const plan = buildQwenArgs({
      prompt: childPrompt,
      ...existing ? { sessionId: existing } : { newSessionId: created },
      model: qwenModel(),
      approvalMode: qwenApprovalMode()
    });
    return {
      launch,
      args: plan.args,
      mode: plan.mode,
      sessionId: existing || created,
      cwd: options.workspace?.trim() || qwenCwd(),
      script,
      childPrompt
    };
  }
  function runQwenCli(plan, promptPath) {
    const cwd = plan.cwd;
    if (plan.script && plan.launch.kind === "command") {
      const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
      const child2 = (0, import_node_child_process2.spawn)(__endpointEnvironment.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
        cwd,
        env: { ...__endpointEnvironment, RABIROUTE_QWEN_PROMPT_FILE: promptPath },
        shell: false,
        windowsVerbatimArguments: true,
        windowsHide: true
      });
      const output2 = waitForQwenProcess(child2, qwenTimeoutMs());
      child2.stdin.end();
      return output2;
    }
    const child = plan.launch.kind === "node-entry" ? (0, import_node_child_process2.spawn)(plan.launch.executable, [plan.launch.entryPath, ...plan.args], {
      cwd,
      env: __endpointEnvironment,
      shell: false,
      windowsHide: true
    }) : (0, import_node_child_process2.spawn)(plan.launch.command, plan.args, {
      cwd,
      env: __endpointEnvironment,
      shell: false,
      windowsHide: true
    });
    const output = waitForQwenProcess(child, qwenTimeoutMs());
    child.stdin.end();
    return output;
  }
  async function notifyQwenCode(message, options = {}, assertCurrent) {
    notificationQueue = notificationQueue.catch(() => void 0).then(() => {
      assertCurrent?.();
      return notifyQwenCodeInternal(message, options);
    });
    return notificationQueue;
  }
  async function notifyQwenCodeInternal(message, options) {
    const state = readState();
    const now = /* @__PURE__ */ new Date();
    const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
    const promptPath = import_node_path3.default.join(config.dataDir, "qwen-prompts", `${id}.txt`);
    const outputPath = import_node_path3.default.join(config.dataDir, "qwen-output.jsonl");
    let launch;
    let plan;
    try {
      launch = resolveQwenLaunch();
      plan = planQwenDelivery(message, promptPath, launch, options);
      import_node_fs3.default.mkdirSync(import_node_path3.default.dirname(promptPath), { recursive: true });
      import_node_fs3.default.writeFileSync(promptPath, message, "utf8");
      const result = await runQwenCli(plan, promptPath);
      const parsed = parseQwenHeadlessOutput(result.stdout);
      const reportedSessionId = parsed.sessionId;
      const sessionMismatch = Boolean(reportedSessionId && reportedSessionId !== plan.sessionId);
      const classified = classifyQwenFailure({
        exitCode: result.code,
        stderr: result.stderr,
        stdout: result.stdout,
        timedOut: result.timedOut,
        ...parsed.isError === void 0 ? {} : { isError: parsed.isError },
        ...parsed.error === void 0 ? {} : { errorMessage: parsed.error }
      });
      const reportedFailure = parsed.error ? classified ?? {
        class: "turn",
        message: parsed.error,
        repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u7684 stderr \u6458\u8981\uFF0C\u786E\u8BA4\u767B\u5F55\u3001\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002"
      } : classified;
      const sessionFailure = sessionMismatch ? {
        class: "session",
        message: `Qwen Code \u8FD4\u56DE\u7684\u4F1A\u8BDD ID ${reportedSessionId} \u4E0E\u8BF7\u6C42\u7684 ${plan.sessionId} \u4E0D\u4E00\u81F4\uFF0C\u65E0\u6CD5\u4FDD\u8BC1\u7EED\u6295\u540C\u4E00\u4F1A\u8BDD\u3002`,
        repair: "\u91CD\u65B0\u626B\u63CF\u4F1A\u8BDD\u540E\u91CD\u65B0\u7ED1\u5B9A\uFF1B\u82E5\u6301\u7EED\u51FA\u73B0\uFF0C\u8BB0\u5F55\u8BE5\u6B21\u8F93\u51FA\u5E76\u5411 Qwen Code \u53CD\u9988\u3002"
      } : void 0;
      const missingReceipt = !reportedFailure && !sessionFailure && (parsed.isError !== false || !reportedSessionId);
      const failure2 = reportedFailure ?? sessionFailure ?? (missingReceipt ? {
        class: "result",
        message: "Qwen Code \u672A\u8FD4\u56DE\u5305\u542B\u4F1A\u8BDD ID \u7684\u7EC8\u6001\u6210\u529F\u56DE\u6267\u3002",
        repair: "\u8BF7\u5728\u539F\u4F1A\u8BDD\u6838\u5BF9\u8FD9\u6B21\u6D88\u606F\u53CA\u7ED3\u679C\u540E\u51B3\u5B9A\u662F\u5426\u91CD\u8BD5\u3002"
      } : void 0);
      const uncertain = missingReceipt || sessionMismatch || result.timedOut;
      const summary = parsed.response ?? parsed.unparsedText ?? result.stdout;
      appendJsonl(outputPath, {
        id,
        time: now.toISOString(),
        cwd: plan.cwd,
        sessionId: reportedSessionId,
        requestedSessionId: plan.sessionId,
        sessionMode: plan.mode,
        source: sourceDescription(launch),
        promptPath,
        response: parsed.response,
        stats: parsed.stats,
        stdout: truncate(result.stdout),
        stderr: truncate(result.stderr),
        code: result.code,
        signal: result.signal,
        failure: failure2 ?? null,
        ...uncertain ? { uncertain: true } : {}
      });
      if (failure2) {
        writeState({
          ...state,
          monitorSessionId: plan.sessionId,
          monitorSessionName: qwenSessionName() || state.monitorSessionName,
          monitorSessionSource: sourceDescription(launch),
          monitorProjectPath: plan.cwd,
          lastPromptPath: promptPath,
          lastOutputPath: outputPath,
          lastExitCode: result.code,
          lastSignal: result.signal,
          lastStdoutPreview: truncate(result.stdout, 1200),
          lastStderrPreview: truncate(result.stderr, 1200),
          lastResponsePreview: parsed.response ? truncate(parsed.response, 1200) : void 0,
          lastSessionMode: plan.mode,
          lastNotificationError: `${failure2.message} ${failure2.repair}`,
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
          lastDeliveryUncertain: uncertain || void 0
        });
        throw Object.assign(new Error(`${failure2.message} ${failure2.repair}`), {
          code: uncertain ? "AGENT_DELIVERY_UNCONFIRMED" : `QWEN_${failure2.class.toUpperCase().replaceAll("-", "_")}`,
          sessionId: plan.sessionId
        });
      }
      writeState({
        ...state,
        monitorSessionId: plan.sessionId,
        monitorSessionName: qwenSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: plan.cwd,
        notificationCount: (state.notificationCount ?? 0) + 1,
        lastNotificationAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastNotificationError: void 0,
        lastNotificationErrorAt: void 0,
        lastDeliveryUncertain: void 0,
        lastPromptPath: promptPath,
        lastOutputPath: outputPath,
        lastExitCode: result.code,
        lastSignal: result.signal,
        lastStdoutPreview: truncate(result.stdout, 1200),
        lastStderrPreview: truncate(result.stderr, 1200),
        lastResponsePreview: truncate(summary, 1200),
        lastSessionMode: plan.mode
      });
    } catch (error) {
      const message_ = error instanceof Error ? error.message : String(error);
      if (!readState().lastNotificationErrorAt || readState().lastNotificationError !== message_) {
        writeState({
          ...state,
          monitorSessionId: plan?.sessionId || options.threadId || qwenSessionId() || void 0,
          monitorSessionName: qwenSessionName() || state.monitorSessionName,
          monitorSessionSource: launch ? sourceDescription(launch) : state.monitorSessionSource,
          monitorProjectPath: plan?.cwd || options.workspace || qwenCwd(),
          lastPromptPath: promptPath,
          lastNotificationError: message_,
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
          lastSessionMode: plan?.mode,
          lastDeliveryUncertain: void 0
        });
      }
      throw error;
    }
  }

  // src/plugins/io.rabiroute.agent.qwen-code/src/qwenNativeThreads.ts
  function listQwenNativeThreads(home = resolveQwenRuntimeBaseDir()) {
    const sessions = readQwenSessions(home, { includeConflicts: true, includeArchived: true }).sessions;
    return sessions.filter((session) => isValidSessionId(session.id)).map((session) => ({
      summary: { id: session.id, title: session.name, cwd: session.projectPath, updatedAt: session.updatedAt, archived: session.archived },
      transcriptPath: session.transcriptPath
    }));
  }
  async function readQwenNativeMessages(thread, signal) {
    const text = await import_promises.default.readFile(thread.transcriptPath, { encoding: "utf8", signal });
    const lines = text.split(/\r?\n/);
    return lines.flatMap((line, index) => {
      if (!line.trim()) return [];
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        if (index === lines.length - 1) return [];
        throw error;
      }
      if (!row || row.sessionId !== thread.summary.id || row.type !== "user" && row.type !== "assistant") return [];
      const parts = row.message?.parts;
      if (!Array.isArray(parts)) return [];
      const content = parts.map((part) => typeof part?.text === "string" && part.thought !== true ? part.text : "").join("");
      if (!content.trim()) return [];
      const role = row.type;
      return [{ sequence: index + 1, record: { type: "message", role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : void 0 } }];
    });
  }
  function createQwenNativeThreadOperations(readOnly) {
    const list = () => {
      const records = listQwenNativeThreads();
      const counts = /* @__PURE__ */ new Map();
      for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
      return records.filter(({ summary }) => counts.get(summary.id) === 1);
    };
    const find = (id) => list().find((thread) => thread.summary.id === id);
    return {
      "threads.list": (input) => filterNativeAgentThreads(list().map((thread) => thread.summary), input),
      "threads.read": ({ threadId }) => find(threadId)?.summary,
      "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
        const thread = find(sessionId);
        if (!thread) throw Object.assign(new Error("Qwen Code session is unavailable or has conflicting records."), { statusCode: 404 });
        const entries = await readQwenNativeMessages(thread, invocation?.signal);
        return pageNativeAgentThreadMessages(sessionId, "qwen-code-native-transcript", entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
        if (imagePaths?.length) throw new Error("Qwen Code session delivery currently accepts text.");
        const assertTarget = () => {
          invocation?.signal?.throwIfAborted();
          invocation?.assertCurrent?.();
          if (readOnly()) throw new Error("Manager is read-only.");
          const target = find(threadId)?.summary;
          if (!target?.cwd || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
            throw new Error("Qwen Code session is unavailable in the selected workspace.");
          }
        };
        assertTarget();
        await notifyQwenCode(prompt, { threadId, workspace: cwd }, assertTarget);
        return { threadId, acceptedBy: "qwen_code_cli", transport: "process" };
      }
    };
  }

  // src/plugins/io.rabiroute.agent.qwen-code/src/agentAdapters/qwenCodeManagerProvider.ts
  function createManager(options, descriptor, signal) {
    const service = new QwenControlService();
    let stopping;
    const stop = () => stopping ??= service.stop();
    const abort = () => {
      void stop().catch(() => {
      });
    };
    signal.addEventListener("abort", abort, {
      once: true
    });
    return {
      operations: {
        ...createQwenNativeThreadOperations(options.host.readOnly),
        ...commonManagerOperations(options, descriptor, signal, {
          model: "qwenModel"
        }),
        "status": () => getQwenCodeStatus(),
        "install": () => service.install()
      },
      apiOperations: (invoke) => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createQwenControlOperations({
        installQwenCode: () => invoke("install", {}),
        getQwenCodeStatus: () => invoke("status", {})
      })],
      dispose: async () => {
        signal.removeEventListener("abort", abort);
        await stop();
      }
    };
  }
  return __toCommonJS(endpoint_entry_exports);
})();

return endpointImplementation;
}
