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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/manager/geminiControlService.ts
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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/geminiCliContract.ts
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);
  var ANTIGRAVITY_OWNED_DIRS = ["antigravity", "antigravity-cli", "config"];
  var GEMINI_CLI_OWNED_ENTRIES = [
    "settings.json",
    "projects.json",
    "oauth_creds.json",
    "google_accounts.json",
    "installation_id",
    "trustedFolders.json",
    "tmp",
    "history",
    "commands",
    "skills",
    "agents",
    "extensions",
    "policies",
    ".env"
  ];
  var GEMINI_CLI_PACKAGE = "@google/gemini-cli";
  var GEMINI_CLI_INSTALL_COMMAND = `npm install -g ${GEMINI_CLI_PACKAGE}`;
  var GEMINI_CLI_DOC_URL = "https://github.com/google-gemini/gemini-cli#readme";
  var GEMINI_CLI_API_KEY_URL = "https://aistudio.google.com/app/apikey";
  var GEMINI_CLI_EXIT_CODES = {
    SUCCESS: 0,
    FATAL_AUTHENTICATION_ERROR: 41,
    FATAL_INPUT_ERROR: 42,
    FATAL_CONFIG_ERROR: 52,
    FATAL_CANCELLATION_ERROR: 130
  };
  var MAX_INLINE_PROMPT_LENGTH = 2e3;
  function resolveGeminiHome(_env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    return import_node_path.default.join(home, ".gemini");
  }
  function normalizeProjectPath(value) {
    const trimmed = value?.trim();
    if (!trimmed) return "";
    const resolved = import_node_path.default.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
      }
      return void 0;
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
  function detectAntigravityDirectories(geminiHome) {
    return ANTIGRAVITY_OWNED_DIRS.filter((name) => {
      try {
        return import_node_fs.default.statSync(import_node_path.default.join(geminiHome, name)).isDirectory();
      } catch {
        return false;
      }
    });
  }
  function detectGeminiCliEntries(geminiHome) {
    const present = [];
    for (const name of GEMINI_CLI_OWNED_ENTRIES) {
      try {
        import_node_fs.default.statSync(import_node_path.default.join(geminiHome, name));
        present.push(name);
      } catch {
      }
    }
    return present;
  }
  function readProjectsRegistry(geminiHome) {
    const registry = safeReadJson(import_node_path.default.join(geminiHome, "projects.json"));
    if (!registry || typeof registry.projects !== "object" || registry.projects === null) return {};
    const projects = {};
    for (const [projectPath, slug] of Object.entries(registry.projects)) {
      if (typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug)) continue;
      projects[projectPath] = slug;
    }
    return projects;
  }
  function readProjectRootMarker(geminiHome, slug) {
    const text = safeReadText(import_node_path.default.join(geminiHome, "tmp", slug, ".project_root"));
    const trimmed = text?.trim();
    return trimmed ? trimmed : void 0;
  }
  function sessionTimestamp(metadata, filePath) {
    for (const key of ["lastUpdated", "startTime"]) {
      const value = metadata[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    try {
      return import_node_fs.default.statSync(filePath).mtime.toISOString();
    } catch {
      return void 0;
    }
  }
  function firstUserText(metadata) {
    const summary = metadata.summary;
    if (typeof summary === "string" && summary.trim()) return summary.trim();
    const messages = metadata.messages;
    if (Array.isArray(messages)) {
      for (const message of messages) {
        if (!message || typeof message !== "object") continue;
        const record = message;
        if (record.type !== "user") continue;
        const text = contentToText(record.content).trim();
        if (text) return text;
      }
    }
    return "";
  }
  function contentToText(content) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) {
      if (content && typeof content === "object") {
        const text = content.text;
        if (typeof text === "string") return text;
      }
      return "";
    }
    const parts = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part && typeof part === "object") {
        const text = part.text;
        if (typeof text === "string") parts.push(text);
      }
    }
    return parts.join(" ");
  }
  function trimSessionName(value, fallback) {
    const collapsed = value.replace(/\s+/g, " ").trim();
    if (!collapsed) return fallback;
    return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
  }
  function readGeminiSessions(geminiHome, options = {}) {
    const warnings = [];
    const registry = readProjectsRegistry(geminiHome);
    const slugToProjectPath = /* @__PURE__ */ new Map();
    for (const [projectPath, slug] of Object.entries(registry)) slugToProjectPath.set(slug, projectPath);
    const tmpDir = import_node_path.default.join(geminiHome, "tmp");
    const slugDirs = listDirectory(tmpDir).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const sessions = [];
    const seen = /* @__PURE__ */ new Set();
    for (const slug of slugDirs) {
      const projectPath = readProjectRootMarker(geminiHome, slug) ?? slugToProjectPath.get(slug);
      const chatsDir = import_node_path.default.join(tmpDir, slug, "chats");
      for (const entry of listDirectory(chatsDir)) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith(".jsonl") && !entry.name.endsWith(".json")) continue;
        const filePath = import_node_path.default.join(chatsDir, entry.name);
        const metadata = entry.name.endsWith(".json") ? safeReadJson(filePath) : safeReadFirstJsonLine(filePath);
        if (!metadata) continue;
        const sessionId = typeof metadata.sessionId === "string" ? metadata.sessionId.trim() : "";
        if (!sessionId) continue;
        if (metadata.kind === "subagent") continue;
        if (!options.includeConflicts && seen.has(sessionId)) continue;
        seen.add(sessionId);
        sessions.push({
          id: sessionId,
          name: trimSessionName(firstUserText(metadata), sessionId.slice(0, 8)),
          projectPath: projectPath || void 0,
          projectSlug: slug,
          transcriptPath: filePath,
          updatedAt: sessionTimestamp(metadata, filePath),
          userNamed: false
        });
      }
    }
    sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
    if (slugDirs.length > 0 && sessions.length === 0) {
      warnings.push("\u5DF2\u53D1\u73B0 Gemini CLI \u9879\u76EE\u4E34\u65F6\u76EE\u5F55\uFF0C\u4F46\u5176\u4E2D\u6CA1\u6709\u53EF\u7EED\u6295\u7684\u4F1A\u8BDD\u8BB0\u5F55\u3002");
    }
    const withoutProject = sessions.filter((session) => !session.projectPath);
    if (withoutProject.length > 0) {
      warnings.push(`\u6709 ${withoutProject.length} \u4E2A\u4F1A\u8BDD\u7F3A\u5C11\u9879\u76EE\u76EE\u5F55\u8BB0\u5F55\uFF0C\u65E0\u6CD5\u786E\u5B9A --resume \u7684\u5DE5\u4F5C\u76EE\u5F55\uFF1B\u8BF7\u91CD\u65B0\u626B\u63CF\u6216\u6539\u7528\u5DF2\u767B\u8BB0\u7684\u9879\u76EE\u76EE\u5F55\u3002`);
    }
    return { sessions, warnings };
  }
  function readGeminiProjects(geminiHome, sessions) {
    const registry = readProjectsRegistry(geminiHome);
    const byPath = /* @__PURE__ */ new Map();
    for (const [projectPath, slug] of Object.entries(registry)) {
      byPath.set(normalizeProjectPath(projectPath), {
        label: import_node_path.default.basename(projectPath) || projectPath,
        path: projectPath,
        slug,
        exists: import_node_fs.default.existsSync(projectPath),
        sessionCount: 0
      });
    }
    for (const entry of listDirectory(import_node_path.default.join(geminiHome, "tmp"))) {
      if (!entry.isDirectory()) continue;
      const marker = readProjectRootMarker(geminiHome, entry.name);
      if (!marker) continue;
      const normalized = normalizeProjectPath(marker);
      if (!normalized || byPath.has(normalized)) continue;
      byPath.set(normalized, {
        label: import_node_path.default.basename(marker.replace(/\\/g, "/")) || marker,
        path: marker,
        slug: entry.name,
        exists: import_node_fs.default.existsSync(marker),
        sessionCount: 0
      });
    }
    for (const session of sessions) {
      if (!session.projectPath) continue;
      const project = byPath.get(normalizeProjectPath(session.projectPath));
      if (project) project.sessionCount += 1;
    }
    return [...byPath.values()].sort((left, right) => right.sessionCount - left.sessionCount || left.label.localeCompare(right.label));
  }
  function isTruthyFlag(value) {
    const normalized = value?.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes";
  }
  function readGeminiAuthState(geminiHome, env = __endpointEnvironment) {
    const details = [];
    const loginUrl = GEMINI_CLI_API_KEY_URL;
    if (env.GEMINI_API_KEY?.trim()) {
      details.push("\u5DF2\u4ECE\u73AF\u5883\u53D8\u91CF GEMINI_API_KEY \u53D6\u5F97 Gemini API Key\u3002");
      return { required: true, loggedIn: true, method: "gemini-api-key", loginUrl, message: "\u901A\u8FC7 Gemini API Key \u8BA4\u8BC1\uFF08\u73AF\u5883\u53D8\u91CF\uFF09\u3002", details };
    }
    if (isTruthyFlag(env.GOOGLE_GENAI_USE_VERTEXAI)) {
      const hasProject = Boolean(env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim());
      const hasCredential = Boolean(env.GOOGLE_API_KEY?.trim() || env.GOOGLE_APPLICATION_CREDENTIALS?.trim());
      details.push(hasProject ? "\u5DF2\u542F\u7528 Vertex AI \u5E76\u8BBE\u7F6E\u4E91\u9879\u76EE\u3002" : "\u5DF2\u542F\u7528 Vertex AI\uFF0C\u4F46\u672A\u8BBE\u7F6E GOOGLE_CLOUD_PROJECT\u3002");
      if (hasCredential) details.push("\u5DF2\u53D1\u73B0 Vertex AI \u51ED\u636E\u73AF\u5883\u53D8\u91CF\u3002");
      return {
        required: true,
        loggedIn: hasProject && hasCredential,
        method: "vertex-ai",
        loginUrl: "https://cloud.google.com/vertex-ai/docs/authentication",
        message: hasProject && hasCredential ? "\u901A\u8FC7 Vertex AI \u8BA4\u8BC1\uFF08\u73AF\u5883\u53D8\u91CF\uFF09\u3002" : "\u5DF2\u9009\u62E9 Vertex AI\uFF0C\u4F46\u7F3A\u5C11 GOOGLE_CLOUD_PROJECT \u6216\u51ED\u636E\u53D8\u91CF\u3002",
        details
      };
    }
    if (isTruthyFlag(env.GOOGLE_GENAI_USE_GCA)) {
      details.push("\u5DF2\u542F\u7528 Google Cloud Assist\uFF08GOOGLE_GENAI_USE_GCA\uFF09\u3002");
      const project = env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim();
      if (project) details.push("\u5DF2\u8BBE\u7F6E GOOGLE_CLOUD_PROJECT\u3002");
      return {
        required: true,
        loggedIn: Boolean(project),
        method: "google-cloud-assist",
        loginUrl: "https://cloud.google.com/gemini/docs/discover/set-up-gemini",
        message: project ? "\u901A\u8FC7 Google Cloud Assist \u8BA4\u8BC1\u3002" : "\u5DF2\u9009\u62E9 Google Cloud Assist\uFF0C\u4F46\u7F3A\u5C11 GOOGLE_CLOUD_PROJECT\u3002",
        details
      };
    }
    if (env.GOOGLE_API_KEY?.trim()) {
      details.push("\u5DF2\u4ECE\u73AF\u5883\u53D8\u91CF GOOGLE_API_KEY \u53D6\u5F97\u4E91\u7AEF API Key\u3002");
      return { required: true, loggedIn: true, method: "google-api-key", loginUrl, message: "\u901A\u8FC7 GOOGLE_API_KEY \u8BA4\u8BC1\uFF08\u73AF\u5883\u53D8\u91CF\uFF09\u3002", details };
    }
    const oauthPath = import_node_path.default.join(geminiHome, "oauth_creds.json");
    const oauth = safeReadJson(oauthPath);
    if (oauth) {
      const hasRefresh = typeof oauth.refresh_token === "string" && oauth.refresh_token.trim().length > 0;
      const hasAccess = typeof oauth.access_token === "string" && oauth.access_token.trim().length > 0;
      if (hasRefresh || hasAccess) {
        details.push("\u5DF2\u53D1\u73B0\u7F13\u5B58\u7684 Google \u8D26\u53F7\u51ED\u636E\uFF08oauth_creds.json\uFF09\u3002");
        const accounts = safeReadJson(import_node_path.default.join(geminiHome, "google_accounts.json"));
        const active = typeof accounts?.active === "string" ? accounts.active.trim() : "";
        if (active) details.push(`\u5F53\u524D Google \u8D26\u53F7\uFF1A${active}`);
        return {
          required: true,
          loggedIn: true,
          method: "google-oauth",
          loginUrl: "https://accounts.google.com/",
          message: active ? `\u5DF2\u7528 Google \u8D26\u53F7 ${active} \u767B\u5F55\u3002` : "\u5DF2\u53D1\u73B0\u7F13\u5B58\u7684 Google \u8D26\u53F7\u767B\u5F55\u51ED\u636E\u3002",
          details
        };
      }
      details.push("oauth_creds.json \u5B58\u5728\u4F46\u6CA1\u6709\u53EF\u7528\u7684\u5237\u65B0\u4EE4\u724C\uFF0C\u53EF\u80FD\u9700\u8981\u91CD\u65B0\u767B\u5F55\u3002");
    }
    const settings = safeReadJson(import_node_path.default.join(geminiHome, "settings.json"));
    const selectedType = settings?.security?.auth?.selectedType;
    if (typeof selectedType === "string" && selectedType.trim()) {
      details.push(`settings.json \u8BB0\u5F55\u7684\u8BA4\u8BC1\u65B9\u5F0F\u4E3A ${selectedType.trim()}\uFF0C\u4F46\u6CA1\u6709\u53EF\u7528\u7684\u767B\u5F55\u51ED\u636E\u3002`);
      return {
        required: true,
        loggedIn: false,
        method: "none",
        loginUrl,
        message: "\u5DF2\u6709\u8BA4\u8BC1\u65B9\u5F0F\u914D\u7F6E\uFF0C\u4F46\u672A\u53D1\u73B0\u53EF\u7528\u767B\u5F55\u51ED\u636E\u3002",
        details
      };
    }
    details.push("\u672A\u53D1\u73B0\u7F13\u5B58\u7684 Google \u8D26\u53F7\u51ED\u636E\uFF0C\u4E5F\u6CA1\u6709\u53EF\u7528\u7684\u8BA4\u8BC1\u73AF\u5883\u53D8\u91CF\u3002");
    return {
      required: true,
      loggedIn: false,
      method: "none",
      loginUrl,
      message: "\u672A\u767B\u5F55\u3002\u8FD0\u884C\u4E00\u6B21 gemini \u5B8C\u6210 Google \u8D26\u53F7\u767B\u5F55\uFF0C\u6216\u8BBE\u7F6E GEMINI_API_KEY\u3002",
      details
    };
  }
  function defaultIsFile(filePath) {
    try {
      return import_node_fs.default.statSync(filePath).isFile();
    } catch {
      return false;
    }
  }
  function resolveGeminiLaunch(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const execPath = options.execPath ?? process.execPath;
    const configured = env.GEMINI_CLI_BIN?.trim();
    if (configured) {
      if (isFile(configured)) return { kind: "command", command: configured };
      const nearbyEntry = import_node_path.default.join(import_node_path.default.dirname(import_node_path.default.dirname(configured)), "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js");
      if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
      return { kind: "command", command: configured };
    }
    const candidates = [];
    if (platform === "win32") {
      const appData = env.APPDATA?.trim();
      if (appData) {
        candidates.push(import_node_path.default.join(appData, "npm", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
        candidates.push(import_node_path.default.join(appData, "npm", "gemini.cmd"));
      }
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        candidates.push(import_node_path.default.join(localAppData, "npm", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
      }
    } else {
      const prefix = env.npm_config_prefix?.trim();
      if (prefix) candidates.push(import_node_path.default.join(prefix, "lib", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
      candidates.push("/usr/local/lib/node_modules/" + GEMINI_CLI_PACKAGE + "/bundle/gemini.js");
      candidates.push("/opt/homebrew/lib/node_modules/" + GEMINI_CLI_PACKAGE + "/bundle/gemini.js");
      candidates.push(import_node_path.default.join(env.HOME?.trim() || import_node_os.default.homedir(), ".npm-global", "lib", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
    }
    for (const candidate of candidates) {
      if (candidate.endsWith(".js") && isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
    }
    for (const candidate of candidates) {
      if (!candidate.endsWith(".js") && isFile(candidate)) return { kind: "command", command: candidate };
    }
    return { kind: "command", command: platform === "win32" ? "gemini.cmd" : "gemini" };
  }
  function findGeminiOnPath(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    const names = platform === "win32" ? ["gemini.cmd", "gemini.exe", "gemini.bat", "gemini"] : ["gemini"];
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
  function buildGeminiArgs(input) {
    const sessionId = input.sessionId?.trim();
    const newSessionId2 = input.newSessionId?.trim();
    if (sessionId && newSessionId2) {
      throw new Error("--resume and --session-id are mutually exclusive; provide only one session address.");
    }
    const args = [];
    const outputFormat = input.outputFormat?.trim() || "json";
    args.push("--output-format", outputFormat);
    const approvalMode = input.approvalMode?.trim();
    if (approvalMode) args.push(`--approval-mode=${approvalMode}`);
    if (input.skipTrust !== false) args.push("--skip-trust");
    const model = input.model?.trim();
    if (model) args.push("--model", model);
    if (sessionId) args.push("--resume", sessionId);
    else if (newSessionId2) args.push("--session-id", newSessionId2);
    args.push("--prompt", input.prompt);
    return { args, mode: sessionId ? "resume" : "create" };
  }
  function parseGeminiHeadlessOutput(stdout) {
    const text = stdout.trim();
    if (!text) return {};
    const attempt = (candidate) => {
      try {
        const parsed = JSON.parse(candidate);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return void 0;
        const record = parsed;
        const response = typeof record.response === "string" ? record.response : void 0;
        const sessionIdValue = record.session_id ?? record.sessionId;
        const sessionId = typeof sessionIdValue === "string" && sessionIdValue.trim() ? sessionIdValue.trim() : void 0;
        const errorValue = record.error;
        let error;
        let errorCode;
        if (typeof errorValue === "string") error = errorValue;
        else if (errorValue && typeof errorValue === "object") {
          const message = errorValue.message;
          error = typeof message === "string" ? message : JSON.stringify(errorValue);
          const code = errorValue.code;
          if (typeof code === "number") errorCode = code;
          else if (typeof code === "string" && /^\d+$/.test(code.trim())) errorCode = Number(code.trim());
        }
        return { response, error, errorCode, sessionId, stats: record.stats };
      } catch {
        return void 0;
      }
    };
    const whole = attempt(text);
    if (whole) return whole;
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = attempt(lines[index]);
      if (parsed) return parsed;
    }
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const parsed = attempt(text.slice(start, end + 1));
      if (parsed) return parsed;
    }
    return { unparsedText: text };
  }
  function classifyGeminiFailure(input) {
    if (input.timedOut) {
      return {
        class: "timeout",
        message: "Gemini CLI \u5728\u8D85\u65F6\u65F6\u95F4\u5185\u6CA1\u6709\u7ED3\u675F\u3002",
        repair: "\u786E\u8BA4\u8BE5\u4F1A\u8BDD\u6CA1\u6709\u5361\u5728\u7B49\u5F85\u786E\u8BA4\u7684\u4EA4\u4E92\u63D0\u793A\uFF1B\u5FC5\u8981\u65F6\u63D0\u9AD8\u8D85\u65F6\u65F6\u95F4\u6216\u6539\u7528 --approval-mode=yolo\u3002"
      };
    }
    const detail = `${input.stderr ?? ""}`.trim() || `${input.stdout ?? ""}`.trim();
    const lowered = detail.toLowerCase();
    const code = input.errorCode ?? input.exitCode;
    if (code === GEMINI_CLI_EXIT_CODES.SUCCESS) return void 0;
    if (code === GEMINI_CLI_EXIT_CODES.FATAL_AUTHENTICATION_ERROR) {
      return {
        class: "auth",
        message: "Gemini CLI \u6CA1\u6709\u53EF\u7528\u7684\u767B\u5F55\u51ED\u636E\u3002",
        repair: "\u8FD0\u884C\u4E00\u6B21 gemini \u5B8C\u6210 Google \u8D26\u53F7\u767B\u5F55\uFF0C\u6216\u5728\u8FD0\u884C Rabi \u7684\u73AF\u5883\u91CC\u8BBE\u7F6E GEMINI_API_KEY\u3002"
      };
    }
    if (code === GEMINI_CLI_EXIT_CODES.FATAL_INPUT_ERROR) {
      if (lowered.includes("session")) {
        return {
          class: "session",
          message: "Gemini CLI \u65E0\u6CD5\u5B9A\u4F4D\u8BE5\u4F1A\u8BDD ID\u3002",
          repair: "\u5728\u8BBE\u7F6E\u91CC\u91CD\u65B0\u626B\u63CF\u4F1A\u8BDD\u5E76\u91CD\u65B0\u9009\u62E9\uFF1B\u4F1A\u8BDD\u6587\u4EF6\u53EF\u80FD\u5DF2\u88AB\u6E05\u7406\uFF08\u9ED8\u8BA4\u4FDD\u7559 30 \u5929\uFF09\u3002"
        };
      }
      return {
        class: "input",
        message: "Gemini CLI \u8BA4\u4E3A\u672C\u6B21\u53C2\u6570\u65E0\u6548\u3002",
        repair: "\u68C0\u67E5\u6A21\u578B\u540D\u3001\u5BA1\u6279\u6A21\u5F0F\u548C\u4F1A\u8BDD ID \u7684\u53D6\u503C\uFF1B\u91CD\u65B0\u626B\u63CF\u540E\u518D\u8BD5\u3002"
      };
    }
    if (code === GEMINI_CLI_EXIT_CODES.FATAL_CONFIG_ERROR) {
      return {
        class: "config",
        message: "Gemini CLI \u914D\u7F6E\u65E0\u6CD5\u52A0\u8F7D\u3002",
        repair: "\u68C0\u67E5 ~/.gemini/settings.json \u662F\u5426\u4E3A\u5408\u6CD5 JSON\uFF0C\u5FC5\u8981\u65F6\u5728 CLI \u4E2D\u8FD0\u884C /settings \u4FEE\u590D\u3002"
      };
    }
    if (code === GEMINI_CLI_EXIT_CODES.FATAL_CANCELLATION_ERROR) {
      return { class: "cancelled", message: "Gemini CLI \u88AB\u53D6\u6D88\u3002", repair: "\u786E\u8BA4\u53D6\u6D88\u6765\u6E90\u540E\u91CD\u65B0\u6295\u9012\u3002" };
    }
    if (lowered.includes("resuming session") || lowered.includes("no previous sessions found") || lowered.includes("invalid session identifier")) {
      return {
        class: "session",
        message: "Gemini CLI \u65E0\u6CD5\u6062\u590D\u8BE5\u4F1A\u8BDD\uFF1A\u8BE5\u76EE\u5F55\u4E0B\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD\u8BB0\u5F55\u3002",
        repair: "\u786E\u8BA4\u5DE5\u4F5C\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u6240\u5C5E\u9879\u76EE\u4E00\u81F4\uFF0C\u91CD\u65B0\u626B\u63CF\u540E\u91CD\u65B0\u7ED1\u5B9A\uFF1B\u5FC5\u8981\u65F6\u5148\u5728 CLI \u91CC\u65B0\u5EFA\u4F1A\u8BDD\u3002"
      };
    }
    if (lowered.includes("enoent") || lowered.includes("not found") || lowered.includes("\u4E0D\u662F\u5185\u90E8\u6216\u5916\u90E8\u547D\u4EE4")) {
      return {
        class: "not-installed",
        message: "\u627E\u4E0D\u5230 Gemini CLI \u53EF\u6267\u884C\u5165\u53E3\u3002",
        repair: `\u6267\u884C ${GEMINI_CLI_INSTALL_COMMAND}\uFF0C\u6216\u5728\u8BBE\u7F6E\u91CC\u586B\u5199 gemini.cmd \u7684\u5B8C\u6574\u8DEF\u5F84\u3002`
      };
    }
    return {
      class: "turn",
      message: detail || `Gemini CLI \u4EE5\u9000\u51FA\u7801 ${input.exitCode ?? "\u672A\u77E5"} \u7ED3\u675F\u3002`,
      repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u8BB0\u5F55\u7684 stderr \u6458\u8981\uFF0C\u786E\u8BA4\u767B\u5F55\u3001\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002"
    };
  }
  function newSessionId() {
    return globalThis.crypto.randomUUID();
  }
  function describeAntigravityOnlyHome(discovery) {
    if (!discovery.geminiHomeExists) return void 0;
    if (discovery.geminiCliEntries.length > 0) return void 0;
    if (discovery.antigravityDirs.length === 0) return void 0;
    return `~/.gemini \u4E0B\u53EA\u6709 Antigravity \u7684\u6570\u636E\uFF08${discovery.antigravityDirs.join("\u3001")}\uFF09\uFF0C\u6CA1\u6709 Gemini CLI \u7684\u914D\u7F6E\u3001\u9879\u76EE\u6216\u4F1A\u8BDD\u8BB0\u5F55\u3002\u8FD9\u4E9B\u76EE\u5F55\u5C5E\u4E8E\u5DF2\u5355\u72EC\u9002\u914D\u7684 Antigravity\uFF0C\u4E0D\u4F1A\u88AB\u5F53\u4F5C Gemini CLI \u4F1A\u8BDD\u3002`;
  }
  function discoverGemini(geminiHome) {
    const geminiHomeExists = import_node_fs.default.existsSync(geminiHome);
    const antigravityDirs = detectAntigravityDirectories(geminiHome);
    const geminiCliEntries = detectGeminiCliEntries(geminiHome);
    const warnings = [];
    let sessions = [];
    if (geminiHomeExists) {
      const scanned = readGeminiSessions(geminiHome);
      sessions = scanned.sessions;
      warnings.push(...scanned.warnings);
    }
    const projects = readGeminiProjects(geminiHome, sessions);
    const antigravityOnly = describeAntigravityOnlyHome({ geminiHomeExists, antigravityDirs, geminiCliEntries });
    if (antigravityOnly) warnings.push(antigravityOnly);
    return { geminiHome, geminiHomeExists, antigravityDirs, geminiCliEntries, looksLikeAntigravityOnly: Boolean(antigravityOnly), projects, sessions, warnings };
  }

  // src/plugins/io.rabiroute.agent.gemini-cli/src/manager/geminiControlService.ts
  function resolveGeminiInstallNpmCli(options = {}) {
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
    throw new Error("npm CLI was not found beside Node or on the configured PATH. Repair the local Node/npm installation before installing Gemini CLI.");
  }
  var GeminiControlProcessScope = class {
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
        throw new Error("Gemini provider control plugin is stopping.");
      }
      return child;
    }
    assertAccepting() {
      if (!this.accepting) throw new Error("Gemini provider control plugin is stopping.");
    }
    join(child) {
      const closed = this.closures.get(child);
      if (!closed) throw new Error("Gemini provider process is not owned by this scope.");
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
        if (failures.length) throw new AggregateError(failures, "Gemini provider process cleanup failed.");
      }
    }
  };
  var GeminiControlService = class {
    constructor(dependencies = {}) {
      this.dependencies = dependencies;
      this.scope = dependencies.scope ?? new GeminiControlProcessScope();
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
            const npmCli = resolveGeminiInstallNpmCli({ execPath: executable, env: environment });
            this.scope.assertAccepting();
            return (0, import_node_child_process.execFile)(executable, [npmCli, "install", "-g", GEMINI_CLI_PACKAGE], {
              shell: false,
              windowsHide: true,
              timeout: getTimeoutMs("backend.manager.geminiControlService.install.execFile.timeout", 18e4),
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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/manager/geminiControlOperations.ts
  var json = (schema) => ({ mediaType: "application/json", schema });
  var failure = {
    type: "object",
    additionalProperties: false,
    required: ["ok"],
    properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
  };
  function createGeminiControlOperations(context) {
    return [
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.gemini.install",
          "POST",
          "/api/agent/gemini-install",
          `Install the existing global ${GEMINI_CLI_INSTALL_COMMAND} package through its native process owner.`,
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
            receiptPath: "/api/agent/gemini-status",
            description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
          },
          true
        ),
        handler: async (input) => {
          try {
            input.signal?.throwIfAborted();
            const { stdout = "", stderr = "" } = await context.installGeminiCli();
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
          "manager.agent.gemini.status",
          "GET",
          "/api/agent/gemini-status",
          "Read the existing Gemini CLI executable discovery, cached credential state and session inventory without starting the CLI.",
          {
            "200": json({
              type: "object",
              additionalProperties: true,
              required: ["installed", "geminiHome", "auth"],
              properties: {
                installed: { type: "boolean" },
                launchKind: { type: "string" },
                executablePath: { type: "string" },
                geminiHome: { type: "string" },
                auth: { type: "object", additionalProperties: true },
                projectCount: { type: "integer", minimum: 0 },
                sessionCount: { type: "integer", minimum: 0 },
                antigravityDirs: { type: "array", items: { type: "string" } },
                geminiCliEntries: { type: "array", items: { type: "string" } },
                looksLikeAntigravityOnly: { type: "boolean" },
                warnings: { type: "array", items: { type: "string" } }
              }
            }),
            "500": json(failure)
          },
          {
            mode: "read",
            description: "Read native executable discovery, existing Gemini CLI credential files and session inventory; does not install packages, log in or execute prompts."
          },
          {
            strategy: "repeatable-read",
            description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${GEMINI_CLI_INSTALL_COMMAND}; see ${GEMINI_CLI_DOC_URL}.`
          }
        ),
        handler: async () => {
          try {
            return { status: 200, body: await context.getGeminiCliStatus() };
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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/agentAdapters/geminiCliManagerApi.ts
  function detectGeminiLaunch(env = __endpointEnvironment) {
    const launch = resolveGeminiLaunch({ env });
    if (launch.kind === "node-entry") {
      return { launch, executablePath: launch.entryPath };
    }
    const onPath = findGeminiOnPath({ env });
    return { launch, ...onPath ? { executablePath: onPath } : {} };
  }
  function getGeminiCliStatus() {
    const env = __endpointEnvironment;
    const geminiHome = resolveGeminiHome(env);
    const discovery = discoverGemini(geminiHome);
    const { launch, executablePath } = detectGeminiLaunch(env);
    const auth = readGeminiAuthState(geminiHome, env);
    return {
      installed: launch.kind === "node-entry" || Boolean(executablePath),
      launchKind: launch.kind,
      executablePath: executablePath ?? (launch.kind === "node-entry" ? launch.entryPath : launch.command),
      geminiHome,
      auth,
      projectCount: discovery.projects.length,
      sessionCount: discovery.sessions.length,
      antigravityDirs: discovery.antigravityDirs,
      geminiCliEntries: discovery.geminiCliEntries,
      looksLikeAntigravityOnly: discovery.looksLikeAntigravityOnly,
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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/geminiNativeThreads.ts
  var import_promises = __toESM(__require("node:fs/promises"), 1);
  var import_node_path4 = __toESM(__require("node:path"), 1);

  // src/plugins/io.rabiroute.agent.gemini-cli/src/geminiCli.ts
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

  // src/plugins/io.rabiroute.agent.gemini-cli/src/geminiCli.ts
  var notificationQueue = Promise.resolve();
  var memoryState = baseState();
  var SCRIPT_PROMPT = "Read the UTF-8 task at the file path in environment variable RABIROUTE_GEMINI_PROMPT_FILE, then follow all instructions in that file.";
  function runtimeConfig() {
    return config;
  }
  function resolveGeminiSessionId(envValue, configuredValue) {
    return envValue?.trim() || configuredValue?.trim() || "";
  }
  function resolveGeminiSessionName(envValue, configuredValue) {
    return envValue?.trim() || configuredValue?.trim() || "";
  }
  function geminiSessionId() {
    return resolveGeminiSessionId(__endpointEnvironment.GEMINI_CLI_SESSION_ID, runtimeConfig().geminiSessionId);
  }
  function geminiSessionName() {
    return resolveGeminiSessionName(__endpointEnvironment.GEMINI_CLI_SESSION_NAME, runtimeConfig().geminiSessionName);
  }
  function geminiCwd() {
    return __endpointEnvironment.GEMINI_CLI_CWD?.trim() || runtimeConfig().geminiCwd?.trim() || config.codexCwd;
  }
  function geminiApprovalMode() {
    return __endpointEnvironment.GEMINI_CLI_APPROVAL_MODE?.trim() || "yolo";
  }
  function geminiModel() {
    return __endpointEnvironment.GEMINI_CLI_MODEL?.trim() || "";
  }
  function geminiTimeoutMs() {
    const configured = Number(__endpointEnvironment.GEMINI_CLI_TIMEOUT_MS);
    return getTimeoutMs("agent.gemini.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1e3);
  }
  function readState() {
    return memoryState;
  }
  function writeState(state) {
    memoryState = state;
    reportAgentState("geminiCli", state);
  }
  function baseState() {
    return {
      agentAdapterType: "geminiCli",
      monitorSessionName: geminiSessionName() || "Gemini CLI",
      monitorSessionSource: sourceDescription(resolveGeminiLaunch()),
      monitorProjectPath: geminiCwd()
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
        event: "gemini_cli_record_append_failed",
        owner: "gemini-cli",
        action: "append-record",
        target: { type: "gemini-cli-record", id: import_node_path3.default.basename(filePath) },
        dataSource: { kind: "ledger", id: import_node_path3.default.basename(filePath) },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "agent-session",
      event: "gemini_cli_record_appended",
      owner: "gemini-cli",
      action: "append-record",
      target: { type: "gemini-cli-record", id: import_node_path3.default.basename(filePath) },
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
  function waitForGeminiProcess(child, timeoutMs, stopProcessTree = stopChildProcessTree) {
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
            reject(new Error(`Gemini CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause }));
            return;
          }
        }
        if (processError) {
          reject(new Error(`Gemini CLI failed to start. Set GEMINI_CLI_BIN to the CLI executable path. ${processError.message}`));
          return;
        }
        if (signal && !timedOut) {
          reject(new Error(`Gemini CLI terminated by ${signal}.`));
          return;
        }
        resolve({ stdout, stderr, code, signal, timedOut });
      });
    });
  }
  function planGeminiDelivery(message, promptPath, launch, target) {
    const script = launch.kind === "command" && isWindowsCommandScript(launch.command);
    const existing = target ? target.sessionId : geminiSessionId();
    const created = existing ? "" : newSessionId();
    const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
    const childPrompt = script ? SCRIPT_PROMPT : longMessage ? `\u6D88\u606F\u5185\u5BB9\u5DF2\u5199\u5165\u6587\u4EF6\uFF0C\u8BF7\u4F7F\u7528\u6587\u4EF6\u8BFB\u53D6\u5DE5\u5177\u8BFB\u53D6\u4EE5\u4E0B\u8DEF\u5F84\u7684\u5B8C\u6574\u5185\u5BB9\uFF0C\u7136\u540E\u5B8C\u5168\u6309\u7167\u6587\u4EF6\u5185\u7684\u6307\u4EE4\u6267\u884C\uFF08\u4E0D\u8981\u8DF3\u8FC7\u8BFB\u53D6\u6B65\u9AA4\uFF0C\u6587\u4EF6\u4E2D\u6709\u5B8C\u6574\u7684\u4EFB\u52A1\u8BF4\u660E\uFF09\uFF1A
${promptPath}` : message;
    const plan = buildGeminiArgs({
      prompt: childPrompt,
      ...existing ? { sessionId: existing } : { newSessionId: created },
      model: geminiModel(),
      approvalMode: geminiApprovalMode()
    });
    return {
      launch,
      args: plan.args,
      mode: plan.mode,
      sessionId: existing || created,
      cwd: target ? target.workspace : geminiCwd(),
      script,
      childPrompt
    };
  }
  function runGeminiCli(plan, promptPath) {
    const cwd = plan.cwd;
    if (plan.script && plan.launch.kind === "command") {
      const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
      const child2 = (0, import_node_child_process2.spawn)(__endpointEnvironment.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
        cwd,
        env: { ...__endpointEnvironment, RABIROUTE_GEMINI_PROMPT_FILE: promptPath },
        shell: false,
        windowsVerbatimArguments: true,
        windowsHide: true
      });
      const output2 = waitForGeminiProcess(child2, geminiTimeoutMs());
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
    const output = waitForGeminiProcess(child, geminiTimeoutMs());
    child.stdin.end();
    return output;
  }
  async function notifyGeminiCli(message, target, assertCurrent) {
    notificationQueue = notificationQueue.catch(() => void 0).then(() => {
      assertCurrent?.();
      return notifyGeminiCliInternal(message, target);
    });
    return notificationQueue;
  }
  async function notifyGeminiCliInternal(message, target) {
    const state = readState();
    const now = /* @__PURE__ */ new Date();
    const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
    const promptPath = import_node_path3.default.join(config.dataDir, "gemini-prompts", `${id}.txt`);
    const outputPath = import_node_path3.default.join(config.dataDir, "gemini-output.jsonl");
    import_node_fs3.default.mkdirSync(import_node_path3.default.dirname(promptPath), { recursive: true });
    import_node_fs3.default.writeFileSync(promptPath, message, "utf8");
    const launch = resolveGeminiLaunch();
    const plan = planGeminiDelivery(message, promptPath, launch, target);
    try {
      const result = await runGeminiCli(plan, promptPath);
      const parsed = parseGeminiHeadlessOutput(result.stdout);
      const reportedSessionId = parsed.sessionId;
      const sessionMismatch = Boolean(reportedSessionId && reportedSessionId !== plan.sessionId);
      const classified = classifyGeminiFailure({
        exitCode: result.code,
        stderr: result.stderr,
        stdout: result.stdout,
        timedOut: result.timedOut,
        ...parsed.errorCode === void 0 ? {} : { errorCode: parsed.errorCode }
      });
      const reportedFailure = parsed.error ? classified ?? {
        class: "turn",
        message: parsed.error,
        repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u7684 stderr \u6458\u8981\uFF0C\u786E\u8BA4\u767B\u5F55\u3001\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002"
      } : classified;
      const sessionFailure = sessionMismatch ? {
        class: "session",
        message: `Gemini CLI \u8FD4\u56DE\u7684\u4F1A\u8BDD ID ${reportedSessionId} \u4E0E\u8BF7\u6C42\u7684 ${plan.sessionId} \u4E0D\u4E00\u81F4\uFF0C\u65E0\u6CD5\u4FDD\u8BC1\u7EED\u6295\u540C\u4E00\u4F1A\u8BDD\u3002`,
        repair: "\u8BF7\u5148\u5230\u539F\u4F1A\u8BDD\u6838\u5BF9\u672C\u8F6E\u6D88\u606F\u3002"
      } : !reportedSessionId ? {
        class: "session",
        message: "Gemini CLI \u5DF2\u9000\u51FA\uFF0C\u672A\u8FD4\u56DE\u672C\u8F6E\u4F1A\u8BDD ID\uFF0C\u6295\u9012\u7ED3\u679C\u5F85\u786E\u8BA4\u3002",
        repair: "\u8BF7\u5148\u5230\u539F\u4F1A\u8BDD\u6838\u5BF9\u672C\u8F6E\u6D88\u606F\u3002"
      } : void 0;
      const failure2 = reportedFailure ?? sessionFailure;
      const summary = parsed.response ?? parsed.unparsedText ?? result.stdout;
      appendJsonl(outputPath, {
        id,
        time: now.toISOString(),
        cwd: plan.cwd,
        sessionId: reportedSessionId ?? null,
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
        failure: failure2 ?? null
      });
      if (failure2) {
        const message2 = `${failure2.message} ${failure2.repair}`;
        writeState({
          ...state,
          monitorSessionId: plan.sessionId,
          monitorSessionName: geminiSessionName() || state.monitorSessionName,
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
          lastNotificationError: message2,
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        throw Object.assign(new Error(message2), failure2 === sessionFailure || result.timedOut ? { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.sessionId } : {});
      }
      writeState({
        ...state,
        monitorSessionId: reportedSessionId,
        monitorSessionName: geminiSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: plan.cwd,
        notificationCount: (state.notificationCount ?? 0) + 1,
        lastNotificationAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastNotificationError: void 0,
        lastNotificationErrorAt: void 0,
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
          monitorSessionId: plan.sessionId,
          monitorSessionName: geminiSessionName() || state.monitorSessionName,
          monitorSessionSource: sourceDescription(launch),
          monitorProjectPath: plan.cwd,
          lastPromptPath: promptPath,
          lastNotificationError: message_,
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
          lastSessionMode: plan.mode
        });
      }
      throw error;
    }
  }

  // src/plugins/io.rabiroute.agent.gemini-cli/src/geminiNativeThreads.ts
  var uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function listGeminiNativeThreads(home = resolveGeminiHome()) {
    const sessions = readGeminiSessions(home, { includeConflicts: true }).sessions;
    return sessions.filter((session) => uuid.test(session.id)).map((session) => ({
      summary: { id: session.id, title: session.name, cwd: session.projectPath, updatedAt: session.updatedAt },
      transcriptPath: session.transcriptPath
    }));
  }
  function object(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
  }
  async function readGeminiNativeMessages(thread, signal) {
    const text = await import_promises.default.readFile(thread.transcriptPath, { encoding: "utf8", signal });
    const rows = import_node_path4.default.extname(thread.transcriptPath) === ".json" ? [JSON.parse(text)] : [];
    if (!rows.length) {
      const lines = text.split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch (error) {
          if (index !== lines.length - 1) throw error;
        }
      }
    }
    const header = object(rows.shift());
    if (header?.sessionId !== thread.summary.id || header.kind === "subagent") throw new Error("Gemini CLI session record changed.");
    let sequence = 0;
    let messages = [];
    const append = (value) => {
      const row = object(value);
      if (!row || typeof row.id !== "string" || typeof row.type !== "string") return;
      messages.push({ sequence: ++sequence, id: row.id, row });
    };
    if (Array.isArray(header.messages)) header.messages.forEach(append);
    for (const value of rows) {
      const row = object(value);
      if (!row) continue;
      const patch = object(row.$patch);
      const checkpoint = object(row.$set);
      if (typeof row.$rewindTo === "string") {
        const index = messages.findIndex((message) => message.id === row.$rewindTo);
        if (index >= 0) messages.splice(index);
      } else if (checkpoint && Array.isArray(checkpoint.messages)) {
        const preceding = new Map(messages.map((message) => [message.id, message.sequence]));
        messages = [];
        for (const value2 of checkpoint.messages) {
          const record = object(value2);
          if (!record || typeof record.id !== "string") continue;
          messages.push({ sequence: preceding.get(record.id) ?? ++sequence, id: record.id, row: record });
        }
      } else if (patch) {
        if (Array.isArray(patch.removeIds)) {
          const removed = new Set(patch.removeIds);
          messages = messages.filter((message) => !removed.has(message.id));
        }
        for (const item of Array.isArray(patch.updates) ? patch.updates : [patch]) {
          const update = object(item);
          if (!update || update.content === void 0) continue;
          const message = messages.find((message2) => message2.id === update.id);
          if (message) message.row = { ...message.row, content: update.content };
        }
      } else {
        append(row);
      }
    }
    return messages.flatMap(({ sequence: position, row }) => {
      const role = row.type === "user" ? "user" : row.type === "gemini" ? "assistant" : void 0;
      const content = contentToText(row.displayContent ?? row.content);
      if (!role || !content.trim()) return [];
      return [{ sequence: position, record: { type: "message", role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : void 0 } }];
    });
  }
  function createGeminiNativeThreadOperations(readOnly) {
    const list = () => {
      const records = listGeminiNativeThreads();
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
        if (!thread) throw Object.assign(new Error("Gemini CLI session is unavailable or has conflicting records."), { statusCode: 404 });
        const entries = await readGeminiNativeMessages(thread, invocation?.signal);
        return pageNativeAgentThreadMessages(sessionId, "gemini-cli-native-transcript", entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
        if (imagePaths?.length) throw new Error("Gemini CLI session delivery currently accepts text.");
        const assertTarget = () => {
          invocation?.signal?.throwIfAborted();
          invocation?.assertCurrent?.();
          if (readOnly()) throw new Error("Manager is read-only.");
          const target = find(threadId)?.summary;
          if (!target?.cwd || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
            throw new Error("Gemini CLI session is unavailable in the selected workspace.");
          }
        };
        assertTarget();
        await notifyGeminiCli(prompt, { sessionId: threadId, workspace: cwd }, assertTarget);
        return { threadId, acceptedBy: "gemini_cli", transport: "process" };
      }
    };
  }

  // src/plugins/io.rabiroute.agent.gemini-cli/src/agentAdapters/geminiCliManagerProvider.ts
  function createManager(options, descriptor, signal) {
    const service = new GeminiControlService();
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
        ...createGeminiNativeThreadOperations(options.host.readOnly),
        ...commonManagerOperations(options, descriptor, signal, {
          model: "geminiModel"
        }),
        "status": () => getGeminiCliStatus(),
        "install": () => service.install()
      },
      apiOperations: (invoke) => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createGeminiControlOperations({
        installGeminiCli: () => invoke("install", {}),
        getGeminiCliStatus: () => invoke("status", {})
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
