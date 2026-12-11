// Generated from the endpoint-owned sources. Shared owners enter through host ports.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const hostModules = ["agentAdapters/managerNativeOperations","agentAdapters/managerScanShared","agentAdapters/stateReporter","config","observability/dataMutationAudit","runtime/windowsProcessTree","shared/agentProviderControlContract","shared/filePersistence","shared/timeoutSettings"];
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

  // endpoint-host-owner:src/agentAdapters/managerNativeOperations.ts
  var owner = __endpointHostPorts.module("agentAdapters/managerNativeOperations");
  var filterNativeAgentThreads = owner["filterNativeAgentThreads"];
  var pageNativeAgentThreadMessages = owner["pageNativeAgentThreadMessages"];
  var nativeOperations = owner["nativeOperations"];
  var commonManagerOperations = owner["commonManagerOperations"];
  var createAgentScanOperations = owner["createAgentScanOperations"];
  var bridgeOperations = owner["bridgeOperations"];

  // endpoint-host-owner:src/agentAdapters/managerScanShared.ts
  var owner2 = __endpointHostPorts.module("agentAdapters/managerScanShared");
  var agentScanManifestFields = owner2["agentScanManifestFields"];
  var getRuntimeList = owner2["getRuntimeList"];
  var normalizeComparablePath = owner2["normalizeComparablePath"];
  var projectOptionsFromPaths = owner2["projectOptionsFromPaths"];
  var checkHttpEndpoint = owner2["checkHttpEndpoint"];
  var collectAgentCwdOptions = owner2["collectAgentCwdOptions"];

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorCliDiscovery.ts
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);
  var import_node_child_process = __require("node:child_process");
  var import_node_util = __require("node:util");

  // endpoint-host-owner:src/shared/filePersistence.ts
  var owner3 = __endpointHostPorts.module("shared/filePersistence");
  var acquireFileLockSync = owner3["acquireFileLockSync"];
  var withFileLockSync = owner3["withFileLockSync"];
  var renameFileWithRetry = owner3["renameFileWithRetry"];
  var atomicWriteFileSync = owner3["atomicWriteFileSync"];

  // endpoint-host-owner:src/shared/timeoutSettings.ts
  var owner4 = __endpointHostPorts.module("shared/timeoutSettings");
  var registerTimeoutCatalog = owner4["registerTimeoutCatalog"];
  var readRegisteredTimeoutCatalog = owner4["readRegisteredTimeoutCatalog"];
  var validateTimeoutOverrides = owner4["validateTimeoutOverrides"];
  var configureTimeouts = owner4["configureTimeouts"];
  var readTimeoutOverrides = owner4["readTimeoutOverrides"];
  var getTimeoutMs = owner4["getTimeoutMs"];

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorCliDiscovery.ts
  var execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
  var CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var CURSOR_INSTALL_COMMAND_WINDOWS = "irm 'https://cursor.com/install?win32=true' | iex";
  var CURSOR_INSTALL_COMMAND_POSIX = "curl https://cursor.com/install -fsS | bash";
  var CURSOR_LOGIN_COMMAND = "cursor-agent login";
  var CURSOR_DOCS_URL = "https://cursor.com/docs/cli";
  var CURSOR_DOWNLOAD_URL = "https://cursor.com/downloads";
  var SCRIPT_PROMPT = "Read the UTF-8 task at the file path in environment variable RABIROUTE_CURSOR_PROMPT_FILE, then follow every instruction in that file.";
  var DEFAULT_CURSOR_BASE_ARGS = ["-p", "--output-format", "json", "--force", "--trust"];
  function isCursorChatId(value) {
    return typeof value === "string" && CHAT_ID.test(value.trim());
  }
  function normalizeCursorWorkspace(value) {
    if (!value?.trim()) return "";
    try {
      const resolved = import_node_path.default.resolve(value.trim()).replace(/\\/g, "/").replace(/\/+$/, "");
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    } catch {
      return "";
    }
  }
  function cursorLedgerPath(dataDir) {
    return import_node_path.default.join(dataDir, "cursor-cli", "chats.json");
  }
  function emptyCursorLedger() {
    return { version: 1, workspaces: {} };
  }
  function parseCursorLedger(value) {
    const parsed = value;
    if (!parsed || parsed.version !== 1 || !parsed.workspaces || typeof parsed.workspaces !== "object") return emptyCursorLedger();
    const workspaces = {};
    for (const [key, raw] of Object.entries(parsed.workspaces)) {
      const entry = raw;
      if (!entry || !isCursorChatId(entry.chatId)) continue;
      workspaces[key] = {
        chatId: entry.chatId,
        name: typeof entry.name === "string" ? entry.name : void 0,
        workspace: typeof entry.workspace === "string" ? entry.workspace : void 0,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : (/* @__PURE__ */ new Date(0)).toISOString(),
        deliveries: Number.isSafeInteger(entry.deliveries) ? Number(entry.deliveries) : 0
      };
    }
    return { version: 1, workspaces };
  }
  async function readCursorLedger(dataDir) {
    try {
      return parseCursorLedger(JSON.parse(await import_node_fs.default.promises.readFile(cursorLedgerPath(dataDir), "utf8")));
    } catch {
      return emptyCursorLedger();
    }
  }
  async function writeCursorLedger(dataDir, ledger) {
    atomicWriteFileSync(cursorLedgerPath(dataDir), `${JSON.stringify(ledger, null, 2)}
`);
  }
  function cursorCliCandidatePaths(environment = __endpointEnvironment) {
    const platform = process.platform;
    const candidates = [];
    const push = (value) => {
      if (!value) return;
      const normalized = import_node_path.default.normalize(value);
      if (!candidates.some((item) => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
    };
    if (platform === "win32") {
      const localAppData = environment.LOCALAPPDATA?.trim();
      if (localAppData) {
        const root = import_node_path.default.join(localAppData, "cursor-agent");
        push(import_node_path.default.join(root, "cursor-agent.exe"));
        push(import_node_path.default.join(root, "cursor-agent.cmd"));
        push(import_node_path.default.join(root, "cursor-agent.ps1"));
        push(import_node_path.default.join(root, "agent.exe"));
        push(import_node_path.default.join(root, "agent.cmd"));
        push(import_node_path.default.join(root, "agent.ps1"));
        const versions2 = import_node_path.default.join(root, "versions");
        try {
          for (const entry of import_node_fs.default.readdirSync(versions2, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            push(import_node_path.default.join(versions2, entry.name, "cursor-agent.exe"));
            push(import_node_path.default.join(versions2, entry.name, "cursor-agent.cmd"));
          }
        } catch {
        }
      }
      return candidates;
    }
    const home = environment.HOME?.trim() || import_node_os.default.homedir();
    push(import_node_path.default.join(home, ".local", "bin", "cursor-agent"));
    push(import_node_path.default.join(home, ".local", "bin", "agent"));
    const versions = import_node_path.default.join(home, ".local", "share", "cursor-agent", "versions");
    try {
      const newest = import_node_fs.default.readdirSync(versions, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().at(-1);
      if (newest) push(import_node_path.default.join(versions, newest, "cursor-agent"));
    } catch {
    }
    push("/usr/local/bin/cursor-agent");
    push("/usr/bin/cursor-agent");
    return candidates;
  }
  function cursorDesktopInstallation(environment = __endpointEnvironment) {
    const platform = process.platform;
    const candidates = [];
    const home = environment.HOME?.trim() || import_node_os.default.homedir();
    if (platform === "win32") {
      const localAppData = environment.LOCALAPPDATA?.trim();
      const appData = environment.APPDATA?.trim();
      if (localAppData) {
        candidates.push(import_node_path.default.join(localAppData, "Programs", "cursor"));
        candidates.push(import_node_path.default.join(localAppData, "Programs", "Cursor"));
      }
      if (appData) candidates.push(import_node_path.default.join(appData, "Cursor"));
    } else if (platform === "darwin") {
      candidates.push("/Applications/Cursor.app");
      candidates.push(import_node_path.default.join(home, "Library", "Application Support", "Cursor"));
    } else {
      candidates.push(import_node_path.default.join(home, ".config", "Cursor"));
      candidates.push("/usr/share/cursor");
    }
    const found = candidates.find((candidate) => import_node_fs.default.existsSync(candidate));
    if (!found) return { installed: false };
    return {
      installed: true,
      path: found,
      cliConfigPath: import_node_path.default.join(environment.CURSOR_CONFIG_DIR?.trim() || home, ".cursor", "cli-config.json")
    };
  }
  function parseCreatedChatId(output) {
    return output.split(/\r?\n/).map((line) => line.trim()).find((line) => CHAT_ID.test(line));
  }
  function parseCursorCliArgs(raw) {
    if (!raw?.trim()) return [...DEFAULT_CURSOR_BASE_ARGS];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) return parsed;
    } catch {
    }
    const args = [];
    let current = "";
    let quote = null;
    let escaping = false;
    for (const char of raw) {
      if (escaping) {
        current += char;
        escaping = false;
        continue;
      }
      if (char === "\\") {
        escaping = true;
        continue;
      }
      if ((char === "'" || char === '"') && quote === null) {
        quote = char;
        continue;
      }
      if (quote === char) {
        quote = null;
        continue;
      }
      if (!quote && /\s/.test(char)) {
        if (current) {
          args.push(current);
          current = "";
        }
        continue;
      }
      current += char;
    }
    if (current) args.push(current);
    return args.length ? args : [...DEFAULT_CURSOR_BASE_ARGS];
  }
  function buildCursorDeliveryArgs(input) {
    const baseArgs = input.baseArgs ?? parseCursorCliArgs(__endpointEnvironment.CURSOR_CLI_ARGS);
    const prefix = [];
    if (input.workspace?.trim()) prefix.push("--workspace", input.workspace.trim());
    if (isCursorChatId(input.chatId)) prefix.push(`--resume=${input.chatId.trim()}`);
    const prompt = input.scriptLauncher || input.message.length > 2e3 ? SCRIPT_PROMPT : input.message;
    const args = [...prefix, ...baseArgs];
    if (args.some((arg) => arg.includes("{prompt}"))) {
      return { args: args.map((arg) => arg.replace(/\{prompt\}/g, () => prompt)), prompt };
    }
    return { args: [...args, prompt], prompt };
  }
  function classifyCursorCliFailure(input) {
    const detail = [input.stderr, input.stdout, input.message].filter(Boolean).join("\n");
    const trimmed = detail.trim();
    if (input.timedOut) {
      return { kind: "timeout", message: "Cursor CLI \u5728\u8D85\u65F6\u65F6\u95F4\u5185\u6CA1\u6709\u8FD4\u56DE\u7ED3\u679C\uFF0C\u672C\u6B21\u6295\u9012\u7ED3\u679C\u672A\u77E5\u3002", detail: trimmed || void 0 };
    }
    if (/Authentication required|Please run ['`"]?(?:cursor-)?agent'? login|CURSOR_API_KEY environment variable|Not logged in/i.test(trimmed)) {
      return {
        kind: "not-logged-in",
        message: "Cursor CLI \u672A\u767B\u5F55\u3002\u5148\u8FD0\u884C `cursor-agent login`\uFF08\u65E0\u684C\u9762\u73AF\u5883\u53EF\u5148\u8BBE NO_OPEN_BROWSER=1\uFF09\uFF0C\u6216\u8BBE\u7F6E CURSOR_API_KEY\u3002",
        detail: trimmed || void 0
      };
    }
    if (/(?:chat|conversation|session)[^.\n]{0,40}(?:not found|does not exist|unknown|invalid|expired)|(?:not found|unknown)[^.\n]{0,20}(?:chat|conversation|session)/i.test(trimmed)) {
      return { kind: "session-not-found", message: "\u6307\u5B9A\u7684 Cursor \u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u5DF2\u5931\u6548\uFF1B\u9700\u8981\u91CD\u65B0\u7ED1\u5B9A\u4F1A\u8BDD ID\u3002", detail: trimmed || void 0 };
    }
    if (/ENOENT|command not found|is not recognized as an internal or external command|cannot find the (?:path|file)/i.test(trimmed)) {
      return { kind: "not-installed", message: "\u672A\u627E\u5230 cursor-agent \u53EF\u6267\u884C\u6587\u4EF6\uFF1B\u8BF7\u5148\u5B89\u88C5 Cursor CLI \u5E76\u91CD\u542F Manager\u3002", detail: trimmed || void 0 };
    }
    return { kind: "cli-error", message: "Cursor CLI \u8FD4\u56DE\u4E86\u9519\u8BEF\u3002", detail: trimmed || "Cursor CLI exited with a non-zero status." };
  }
  function cursorFailureError(failure2) {
    const error = new Error(failure2.detail ? `${failure2.message}
${failure2.detail}` : failure2.message);
    return Object.assign(error, { code: failure2.kind, cursorFailure: failure2 });
  }
  async function whichCursor(platform) {
    try {
      const { stdout } = await execFileAsync(platform === "win32" ? "where.exe" : "which", ["cursor-agent"], {
        timeout: getTimeoutMs("backend.agentAdapters.cursorManagerApi.which.timeout", 2e3),
        windowsHide: true
      });
      return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }
  async function probeCursorCli(options = {}) {
    const platform = options.platform ?? process.platform;
    const environment = options.environment ?? __endpointEnvironment;
    const discovered = options.bins ?? [
      ...environment.CURSOR_CLI_BIN?.trim() ? [environment.CURSOR_CLI_BIN.trim()] : [],
      ...cursorCliCandidatePaths(environment),
      ...await whichCursor(platform)
    ];
    const binPath = discovered.find((candidate) => import_node_fs.default.existsSync(candidate));
    if (!binPath) {
      return {
        installed: false,
        loggedIn: false,
        message: "\u672A\u68C0\u6D4B\u5230 cursor-agent\u3002\u8BF7\u5148\u7528\u5B98\u65B9\u5B89\u88C5\u547D\u4EE4\u5B89\u88C5\uFF0C\u7136\u540E\u91CD\u542F Manager\u3002"
      };
    }
    const runner = options.run ?? (async (command, args, timeoutMs2) => {
      const { stdout, stderr } = await execFileAsync(command, args, { timeout: timeoutMs2, windowsHide: true });
      return { stdout, stderr };
    });
    const timeoutMs = getTimeoutMs("agent.cursor.probe", 8e3);
    let loggedIn = false;
    let cliVersion;
    let message;
    try {
      const { stdout } = await runner(binPath, ["status", "--format", "json"], timeoutMs);
      const parsed = JSON.parse(stdout.trim());
      loggedIn = parsed.isAuthenticated === true;
      if (!loggedIn) message = typeof parsed.message === "string" ? parsed.message : "Cursor CLI \u5C1A\u672A\u767B\u5F55\u3002";
    } catch (error) {
      const failure2 = classifyCursorCliFailure({ message: error instanceof Error ? error.message : String(error) });
      message = failure2.message;
    }
    try {
      const { stdout } = await runner(binPath, ["--version"], timeoutMs);
      cliVersion = stdout.trim().split(/\r?\n/)[0]?.trim() || void 0;
    } catch {
    }
    return { installed: true, loggedIn, binPath, cliVersion, message };
  }

  // src/plugins/io.rabiroute.agent.cursor-cli/src/agentAdapters/cursorManagerApi.ts
  async function getCursorStatus(options = {}) {
    const probe = options.probe ?? await probeCursorCli();
    const desktop = options.desktop ?? cursorDesktopInstallation();
    return {
      installed: probe.installed,
      binPath: probe.binPath ?? "",
      cliVersion: probe.cliVersion ?? "",
      loggedIn: probe.loggedIn,
      authMessage: probe.message ?? (probe.loggedIn ? "Cursor CLI \u5DF2\u767B\u5F55\u3002" : "Cursor CLI \u5C1A\u672A\u767B\u5F55\u3002"),
      cliConfigPath: options.cliConfigPath ?? desktop.cliConfigPath ?? "",
      desktopInstalled: desktop.installed,
      desktopPath: desktop.path ?? "",
      installCommands: { windows: CURSOR_INSTALL_COMMAND_WINDOWS, posix: CURSOR_INSTALL_COMMAND_POSIX },
      loginCommand: CURSOR_LOGIN_COMMAND,
      docsUrl: CURSOR_DOCS_URL,
      downloadUrl: CURSOR_DOWNLOAD_URL,
      restartManagerAfterInstall: true
    };
  }

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorNativeThreads.ts
  var import_node_fs3 = __toESM(__require("node:fs"), 1);
  var import_promises = __toESM(__require("node:fs/promises"), 1);
  var import_node_os2 = __toESM(__require("node:os"), 1);
  var import_node_path3 = __toESM(__require("node:path"), 1);
  var import_node_crypto = __require("node:crypto");
  var import_node_module = __require("node:module");

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorCli.ts
  var import_node_fs2 = __toESM(__require("node:fs"), 1);
  var import_node_path2 = __toESM(__require("node:path"), 1);
  var import_node_child_process2 = __require("node:child_process");

  // endpoint-host-owner:src/config.ts
  var owner5 = __endpointHostPorts.module("config");
  var runtimeLayout = owner5["runtimeLayout"];
  var defaultGroupNotificationTemplate = owner5["defaultGroupNotificationTemplate"];
  var defaultGroupAtNotificationTemplate = owner5["defaultGroupAtNotificationTemplate"];
  var defaultGroupDirectReplyNotificationTemplate = owner5["defaultGroupDirectReplyNotificationTemplate"];
  var defaultGroupIndirectReplyNotificationTemplate = owner5["defaultGroupIndirectReplyNotificationTemplate"];
  var defaultPrivateNotificationTemplate = owner5["defaultPrivateNotificationTemplate"];
  var defaultHeartbeatNotificationTemplate = owner5["defaultHeartbeatNotificationTemplate"];
  var defaultVoiceTranscriptNotificationTemplate = owner5["defaultVoiceTranscriptNotificationTemplate"];
  var parseMessageAdapterType = owner5["parseMessageAdapterType"];
  var parseMessageAdapterTypes = owner5["parseMessageAdapterTypes"];
  var normalizeRuntimeRouteProfiles = owner5["normalizeRuntimeRouteProfiles"];
  var config = owner5["config"];
  var setBotProfile = owner5["setBotProfile"];
  var rolePathsFor = owner5["rolePathsFor"];
  var rolePathsForRoute = owner5["rolePathsForRoute"];
  var isTargetGroup = owner5["isTargetGroup"];

  // endpoint-host-owner:src/agentAdapters/stateReporter.ts
  var owner6 = __endpointHostPorts.module("agentAdapters/stateReporter");
  var reportAgentState = owner6["reportAgentState"];

  // endpoint-host-owner:src/observability/dataMutationAudit.ts
  var owner7 = __endpointHostPorts.module("observability/dataMutationAudit");
  var createOperationContext = owner7["createOperationContext"];
  var runWithOperationContext = owner7["runWithOperationContext"];
  var currentOperationContext = owner7["currentOperationContext"];
  var installDataMutationAuditSink = owner7["installDataMutationAuditSink"];
  var recordDataMutationAudit = owner7["recordDataMutationAudit"];

  // endpoint-host-owner:src/runtime/windowsProcessTree.ts
  var owner8 = __endpointHostPorts.module("runtime/windowsProcessTree");
  var runWindowsTaskkill = owner8["runWindowsTaskkill"];
  var stopChildProcessTree = owner8["stopChildProcessTree"];

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorCli.ts
  var notificationQueue = Promise.resolve();
  var memoryState = baseState();
  function readState() {
    return memoryState;
  }
  function writeState(state) {
    memoryState = state;
    reportAgentState("cursorCli", state);
  }
  function cursorThreadName() {
    return __endpointEnvironment.CURSOR_THREAD_NAME?.trim() || "";
  }
  function cursorWorkspace() {
    return __endpointEnvironment.CURSOR_CWD?.trim() || config.codexCwd || "";
  }
  function cursorCommand() {
    const configured = __endpointEnvironment.CURSOR_CLI_BIN?.trim();
    if (configured) return configured;
    return cursorCliCandidatePaths()[0] ?? "cursor-agent";
  }
  function baseState() {
    return {
      agentAdapterType: "cursorCli",
      monitorThreadName: cursorThreadName() || "Cursor CLI",
      monitorThreadSource: cursorCommand(),
      monitorProjectPath: cursorWorkspace()
    };
  }
  function truncate(value, maxLength = 4e3) {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
  }
  function isWindowsScriptLauncher(command) {
    if (process.platform !== "win32") return false;
    const extension = import_node_path2.default.extname(command).toLowerCase();
    return extension === ".cmd" || extension === ".bat" || extension === ".ps1" || extension === "";
  }
  var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
  function commandScriptArgument(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  }
  function waitForCursorProcess(child, timeoutMs, stopProcessTree = stopChildProcessTree) {
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let processError;
      let timedOut = false;
      let termination;
      const timer = setTimeout(() => {
        timedOut = true;
        termination = Promise.resolve().then(() => stopProcessTree(child));
        void termination.catch(() => void 0);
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
            reject(new Error("Cursor CLI timed out and its process tree could not be stopped.", { cause }));
            return;
          }
        }
        if (processError) {
          const failure2 = classifyCursorCliFailure({ message: processError.message });
          reject(Object.assign(cursorFailureError(failure2), {
            message: `Cursor CLI \u542F\u52A8\u5931\u8D25\u3002\u8BF7\u68C0\u67E5 CURSOR_CLI_BIN \u662F\u5426\u6307\u5411 cursor-agent \u53EF\u6267\u884C\u6587\u4EF6\u3002${processError.message}`
          }));
          return;
        }
        resolve({ stdout, stderr, code, signal, timedOut });
      });
    });
  }
  function cursorDeliveryTimeoutMs() {
    const value = Number(__endpointEnvironment.CURSOR_CLI_TIMEOUT_MS);
    return getTimeoutMs("agent.cursor.command", Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1e3);
  }
  function cursorChatCreateTimeoutMs() {
    const value = Number(__endpointEnvironment.CURSOR_CLI_CHAT_TIMEOUT_MS);
    return getTimeoutMs("agent.cursor.createChat", Number.isFinite(value) && value > 0 ? value : 20 * 1e3);
  }
  function spawnCursorCli(command, args, workspace, extraEnvironment) {
    const extension = process.platform === "win32" ? import_node_path2.default.extname(command).toLowerCase() : "";
    if (extension === ".cmd" || extension === ".bat") {
      const commandLine = [command.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ");
      return (0, import_node_child_process2.spawn)(__endpointEnvironment.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
        cwd: workspace,
        env: { ...__endpointEnvironment, ...extraEnvironment },
        shell: false,
        windowsVerbatimArguments: true,
        windowsHide: true
      });
    }
    if (extension === ".ps1") {
      return (0, import_node_child_process2.spawn)(
        import_node_path2.default.join(__endpointEnvironment.SystemRoot || __endpointEnvironment.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", command, ...args],
        {
          cwd: workspace,
          env: { ...__endpointEnvironment, ...extraEnvironment },
          shell: false,
          windowsHide: true
        }
      );
    }
    return (0, import_node_child_process2.spawn)(command, args, {
      cwd: workspace,
      env: { ...__endpointEnvironment, ...extraEnvironment },
      shell: false,
      windowsHide: true
    });
  }
  async function createCursorChat(command, workspace, timeoutMs = cursorChatCreateTimeoutMs()) {
    const child = spawnCursorCli(command, ["create-chat"], workspace, { NO_OPEN_BROWSER: "1" });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (data) => {
      stdout += data.toString();
    });
    child.stderr?.on("data", (data) => {
      stderr += data.toString();
    });
    const outcome = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const scan = () => {
        const chatId = parseCreatedChatId(stdout);
        if (chatId) finish({ chatId });
      };
      child.stdout?.on("data", scan);
      const timer = setTimeout(() => finish({ error: cursorFailureError({
        kind: "timeout",
        message: `Cursor CLI \u672A\u5728 ${timeoutMs}ms \u5185\u8FD4\u56DE\u65B0\u7684\u4F1A\u8BDD ID\u3002`
      }) }), timeoutMs);
      timer.unref?.();
      child.once("error", (error) => {
        clearTimeout(timer);
        finish({ error: Object.assign(cursorFailureError(classifyCursorCliFailure({ message: error.message })), {
          message: `\u65E0\u6CD5\u542F\u52A8 cursor-agent create-chat\uFF1A${error.message}`
        }) });
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        finish({ error: cursorFailureError({
          kind: "cli-error",
          message: `cursor-agent create-chat \u5728\u8FD4\u56DE\u4F1A\u8BDD ID \u524D\u9000\u51FA\uFF08exit ${String(code)}\uFF09\u3002`,
          detail: truncate(stderr || stdout) || void 0
        }) });
      });
    });
    try {
      await stopChildProcessTree(child);
    } catch {
    }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once("close", () => resolve());
    }).catch(() => void 0);
    if (outcome.chatId) return outcome.chatId;
    throw outcome.error ?? cursorFailureError({ kind: "cli-error", message: "cursor-agent create-chat \u672A\u8FD4\u56DE\u4F1A\u8BDD ID\u3002" });
  }
  function appendJsonl(filePath, item) {
    try {
      import_node_fs2.default.mkdirSync(import_node_path2.default.dirname(filePath), { recursive: true });
      import_node_fs2.default.appendFileSync(filePath, `${JSON.stringify(item)}
`, "utf8");
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "agent-session",
        event: "cursor_cli_record_append_failed",
        owner: "cursor-cli",
        action: "append-record",
        target: { type: "cursor-cli-record", id: import_node_path2.default.basename(filePath) },
        dataSource: { kind: "ledger", id: import_node_path2.default.basename(filePath) },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "agent-session",
      event: "cursor_cli_record_appended",
      owner: "cursor-cli",
      action: "append-record",
      target: { type: "cursor-cli-record", id: import_node_path2.default.basename(filePath) },
      dataSource: { kind: "ledger", id: import_node_path2.default.basename(filePath) },
      outcome: "committed"
    });
  }
  async function runCursorCli(input) {
    const { args } = buildCursorDeliveryArgs({
      message: input.message,
      chatId: input.chatId,
      workspace: input.workspace,
      scriptLauncher: isWindowsScriptLauncher(input.command)
    });
    const child = spawnCursorCli(input.command, args, input.workspace, { RABIROUTE_CURSOR_PROMPT_FILE: input.promptPath });
    return waitForCursorProcess(child, input.timeoutMs ?? cursorDeliveryTimeoutMs());
  }
  function failureOf(error) {
    const stored = error?.cursorFailure;
    if (stored) return stored;
    return classifyCursorCliFailure({ message: error instanceof Error ? error.message : String(error) });
  }
  async function readLedger(dataDir) {
    try {
      return await readCursorLedger(dataDir);
    } catch {
      return emptyCursorLedger();
    }
  }
  async function bindChatId(ledger, input) {
    const key = normalizeCursorWorkspace(input.workspace);
    const previous = ledger.workspaces[key];
    const next = {
      version: 1,
      workspaces: {
        ...ledger.workspaces,
        [key]: {
          chatId: input.chatId,
          name: input.name ?? (cursorThreadName() || previous?.name),
          workspace: input.workspace,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
          deliveries: (previous?.deliveries ?? 0) + (input.countDelivery ? 1 : 0)
        }
      }
    };
    await writeCursorLedger(input.dataDir, next);
  }
  async function resolveChatId(input) {
    const configured = __endpointEnvironment.CURSOR_CHAT_ID?.trim();
    const requested = input.explicitChatId?.trim() || configured;
    if (requested) {
      if (!isCursorChatId(requested)) throw cursorFailureError({
        kind: "session-not-found",
        message: "Cursor \u4F1A\u8BDD ID \u65E0\u6548\u3002\u8BF7\u91CD\u65B0\u9009\u62E9\u4F1A\u8BDD\u3002"
      });
      return { chatId: requested, created: false, source: "route-config" };
    }
    const ledger = await readLedger(input.dataDir);
    const existing = ledger.workspaces[normalizeCursorWorkspace(input.workspace)];
    if (existing && isCursorChatId(existing.chatId)) return { chatId: existing.chatId, created: false, source: "ledger" };
    const chatId = await createCursorChat(input.command, input.workspace);
    await bindChatId(ledger, {
      dataDir: input.dataDir,
      chatId,
      workspace: input.workspace,
      name: cursorThreadName() || void 0,
      countDelivery: false
    });
    return { chatId, created: true, source: "created" };
  }
  async function notifyCursorCli(message, options = {}, assertCurrent) {
    notificationQueue = notificationQueue.catch(() => void 0).then(() => {
      assertCurrent?.();
      return notifyCursorCliInternal(message, options);
    });
    return notificationQueue;
  }
  async function notifyCursorCliInternal(message, options) {
    const state = readState();
    const command = cursorCommand();
    const workspace = options.workspace?.trim() || cursorWorkspace() || process.cwd();
    const dataDir = config.dataDir;
    const now = /* @__PURE__ */ new Date();
    const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
    const promptPath = import_node_path2.default.join(dataDir, "cursor-prompts", `${id}.txt`);
    const outputPath = import_node_path2.default.join(dataDir, "cursor-output.jsonl");
    import_node_fs2.default.mkdirSync(import_node_path2.default.dirname(promptPath), { recursive: true });
    import_node_fs2.default.writeFileSync(promptPath, message, "utf8");
    const base = {
      ...state,
      monitorThreadName: cursorThreadName() || state.monitorThreadName,
      monitorThreadSource: command,
      monitorProjectPath: workspace,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath
    };
    try {
      if (!import_node_fs2.default.existsSync(workspace) || !import_node_fs2.default.statSync(workspace).isDirectory()) {
        throw cursorFailureError({
          kind: "workspace-missing",
          message: `Cursor \u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${workspace}\u3002\u8BF7\u5728\u8DEF\u7531\u91CC\u6539\u6210\u5DF2\u5B58\u5728\u7684\u9879\u76EE\u76EE\u5F55\u3002`
        });
      }
      const resolved = await resolveChatId({ command, workspace, dataDir, explicitChatId: options.chatId });
      const { chatId } = resolved;
      const outcome = await runCursorCli({ command, message, chatId, workspace, promptPath });
      if (outcome.timedOut || outcome.code !== 0 || outcome.signal) {
        throw cursorFailureError(classifyCursorCliFailure({
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          timedOut: outcome.timedOut
        }));
      }
      await bindChatId(await readLedger(dataDir), {
        dataDir,
        chatId,
        workspace,
        name: cursorThreadName() || void 0,
        countDelivery: true
      }).catch(() => void 0);
      appendJsonl(outputPath, {
        id,
        time: now.toISOString(),
        cwd: workspace,
        chatId,
        chatIdSource: resolved.source,
        promptPath,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        code: outcome.code,
        signal: outcome.signal
      });
      writeState({
        ...base,
        monitorThreadId: chatId,
        monitorSessionSource: resolved.source,
        notificationCount: (state.notificationCount ?? 0) + 1,
        lastNotificationAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastNotificationError: void 0,
        lastNotificationErrorKind: void 0,
        lastNotificationErrorAt: void 0,
        lastExitCode: outcome.code,
        lastSignal: outcome.signal,
        lastStdoutPreview: truncate(outcome.stdout, 1200),
        lastStderrPreview: truncate(outcome.stderr, 1200)
      });
    } catch (error) {
      const failure2 = failureOf(error);
      writeState({
        ...base,
        lastNotificationError: failure2.message,
        lastNotificationErrorKind: failure2.kind,
        lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      throw error;
    }
  }

  // src/plugins/io.rabiroute.agent.cursor-cli/src/cursorNativeThreads.ts
  var require2 = (0, import_node_module.createRequire)(new URL("src/cursorNativeThreads.js", __endpointModuleUrl).href);
  function sessionRoot() {
    return __endpointEnvironment.CURSOR_CONFIG_DIR?.trim() || (__endpointEnvironment.XDG_CONFIG_HOME?.trim() ? import_node_path3.default.join(__endpointEnvironment.XDG_CONFIG_HOME.trim(), "cursor") : import_node_path3.default.join(import_node_os2.default.homedir(), ".cursor"));
  }
  function directories(directory) {
    try {
      return import_node_fs3.default.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (error) {
      if (error.code === "ENOENT")
        return [];
      throw error;
    }
  }
  function workspaceHashes(cwd) {
    if (!cwd || !import_node_path3.default.isAbsolute(cwd))
      return [];
    let physical = import_node_path3.default.resolve(cwd);
    try {
      physical = import_node_fs3.default.realpathSync.native(physical);
    } catch {
    }
    return [.../* @__PURE__ */ new Set([import_node_path3.default.resolve(cwd), physical])].map((value) => (0, import_node_crypto.createHash)("md5").update(value).digest("hex"));
  }
  function readCursorMetadata(file, id) {
    if (!import_node_fs3.default.existsSync(file))
      return;
    let database;
    try {
      const { DatabaseSync } = require2("node:sqlite");
      database = new DatabaseSync(file, { readOnly: true });
      const raw = database.prepare("SELECT value FROM meta WHERE key = ?").get("0")?.value;
      if (typeof raw !== "string" || !/^(?:[a-f0-9]{2})+$/i.test(raw))
        return;
      const metadata = JSON.parse(Buffer.from(raw, "hex").toString("utf8"));
      if (metadata?.agentId !== id)
        return;
      const updatedAt = import_node_fs3.default.statSync(file).mtime.toISOString();
      return { id, title: typeof metadata.name === "string" && metadata.name.trim() ? metadata.name : id, updatedAt };
    } catch (error) {
      if (error.code === "ERR_UNKNOWN_BUILTIN_MODULE") {
        throw new Error("Cursor native session listing needs the SQLite support of the RabiRoute runtime.");
      }
      return;
    } finally {
      database?.close();
    }
  }
  function listCursorNativeThreads(configRoot, workspaces) {
    const workspaceByHash = /* @__PURE__ */ new Map();
    for (const cwd of workspaces) {
      for (const hash of workspaceHashes(cwd))
        workspaceByHash.set(hash, cwd);
    }
    const chats = import_node_path3.default.join(configRoot, "chats");
    return directories(chats).filter((hash) => /^[a-f0-9]{32}$/.test(hash)).flatMap((hash) => directories(import_node_path3.default.join(chats, hash)).flatMap((id) => {
      if (!isCursorChatId(id))
        return [];
      const summary = readCursorMetadata(import_node_path3.default.join(chats, hash, id, "store.db"), id);
      return summary ? [{ summary: { ...summary, cwd: workspaceByHash.get(hash) }, hash }] : [];
    }));
  }
  async function findCursorTranscript(id, roots) {
    const matches = /* @__PURE__ */ new Set();
    for (const root of roots) {
      const projects = import_node_path3.default.join(root, "projects");
      for (const project of directories(projects)) {
        const transcripts = import_node_path3.default.join(projects, project, "agent-transcripts");
        for (const file of [import_node_path3.default.join(transcripts, id, `${id}.jsonl`), import_node_path3.default.join(transcripts, `${id}.jsonl`)]) {
          try {
            if ((await import_promises.default.lstat(file)).isFile())
              matches.add(await import_promises.default.realpath(file));
          } catch (error) {
            if (error.code !== "ENOENT")
              throw error;
          }
        }
      }
    }
    if (matches.size !== 1)
      throw new Error("Cursor Agent CLI has no unambiguous readable transcript for this local session.");
    return [...matches][0];
  }
  async function readCursorNativeMessages(id, roots, signal) {
    if (!isCursorChatId(id) || id.trim() !== id)
      throw new Error("Cursor Agent CLI requires the original full chat ID.");
    const text = await import_promises.default.readFile(await findCursorTranscript(id, roots), { encoding: "utf8", signal });
    const lines = text.split(/\r?\n/);
    return lines.flatMap((line, index) => {
      if (!line.trim())
        return [];
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        if (index === lines.length - 1)
          return [];
        throw error;
      }
      const role = row?.role ?? row?.message?.role;
      if (role !== "user" && role !== "assistant")
        return [];
      const parts = row?.message?.content ?? row?.content;
      const content = typeof parts === "string" ? parts : Array.isArray(parts) ? parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n") : "";
      if (!content.trim())
        return [];
      return [{ sequence: index + 1, record: { type: "message", role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : void 0 } }];
    });
  }
  function createCursorNativeThreadOperations(readOnly, knownWorkspaces) {
    const list = (extras = []) => {
      const records = listCursorNativeThreads(sessionRoot(), [...knownWorkspaces(), ...extras]);
      const counts = /* @__PURE__ */ new Map();
      for (const { summary } of records)
        counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
      return records.filter(({ summary }) => counts.get(summary.id) === 1);
    };
    const find = (id, extras) => list(extras).find((thread) => thread.summary.id === id);
    return {
      "threads.list": (input) => filterNativeAgentThreads(list(input.allowedWorkspaces).map((thread) => thread.summary), input),
      "threads.read": ({ threadId }) => find(threadId)?.summary,
      "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
        if (!find(sessionId))
          throw Object.assign(new Error("Cursor Agent CLI native session is unavailable."), { statusCode: 404 });
        const roots = [.../* @__PURE__ */ new Set([sessionRoot(), import_node_path3.default.join(import_node_os2.default.homedir(), ".cursor")])];
        const entries = await readCursorNativeMessages(sessionId, roots, invocation?.signal);
        return pageNativeAgentThreadMessages(sessionId, "cursor-agent-native-transcript", entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
        if (imagePaths?.length)
          throw new Error("Cursor Agent CLI session delivery currently accepts text.");
        const assertTarget = () => {
          invocation?.signal?.throwIfAborted();
          invocation?.assertCurrent?.();
          if (readOnly())
            throw new Error("Manager is read-only.");
          const thread = find(threadId, [cwd]);
          if (!thread || !workspaceHashes(cwd).includes(thread.hash) || normalizeCursorWorkspace(thread.summary.cwd) !== normalizeCursorWorkspace(cwd)) {
            throw new Error("Cursor Agent CLI did not find this native session in the selected workspace.");
          }
        };
        assertTarget();
        await notifyCursorCli(prompt, { chatId: threadId, workspace: cwd }, assertTarget);
        return { threadId, acceptedBy: "cursor_agent_cli", transport: "process" };
      }
    };
  }

  // endpoint-host-owner:src/shared/agentProviderControlContract.ts
  var owner9 = __endpointHostPorts.module("shared/agentProviderControlContract");
  var createAgentProviderControlOperationContract = owner9["createAgentProviderControlOperationContract"];

  // src/plugins/io.rabiroute.agent.cursor-cli/src/manager/cursorStatusOperations.ts
  var json = (schema) => ({
    mediaType: "application/json",
    schema
  });
  var statusSchema = {
    type: "object",
    additionalProperties: false,
    required: [
      "installed",
      "binPath",
      "cliVersion",
      "loggedIn",
      "authMessage",
      "cliConfigPath",
      "desktopInstalled",
      "desktopPath",
      "installCommands",
      "loginCommand",
      "docsUrl",
      "downloadUrl",
      "restartManagerAfterInstall"
    ],
    properties: {
      installed: { type: "boolean" },
      binPath: { type: "string" },
      cliVersion: { type: "string" },
      loggedIn: { type: "boolean" },
      authMessage: { type: "string" },
      cliConfigPath: { type: "string" },
      desktopInstalled: { type: "boolean" },
      desktopPath: { type: "string" },
      installCommands: {
        type: "object",
        additionalProperties: false,
        required: ["windows", "posix"],
        properties: { windows: { type: "string" }, posix: { type: "string" } }
      },
      loginCommand: { type: "string" },
      docsUrl: { type: "string" },
      downloadUrl: { type: "string" },
      restartManagerAfterInstall: { type: "boolean" }
    }
  };
  var failure = {
    type: "object",
    additionalProperties: false,
    required: ["ok"],
    properties: { ok: { const: false }, error: { type: "string" } }
  };
  function createCursorStatusOperations(context) {
    return [{
      contract: createAgentProviderControlOperationContract(
        "manager.agent.cursor.status",
        "GET",
        "/api/agent/cursor-status",
        "Read Cursor CLI installation, version, login state, desktop-install boundary and the official install/login commands without starting the CLI runtime.",
        { "200": json(statusSchema), "500": json(failure) },
        {
          mode: "read",
          description: "Reads local executable candidates, the Cursor CLI config path and, when the CLI is present, `cursor-agent status --format json`."
        },
        {
          strategy: "repeatable-read",
          description: "Read the same native status again. A detected executable or a saved login flag does not prove a delivery turn ran."
        }
      ),
      handler: async () => {
        try {
          return { status: 200, body: await context.getCursorStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    }];
  }

  // src/plugins/io.rabiroute.agent.cursor-cli/src/agentAdapters/cursorManagerProvider.ts
  function createManager(options, descriptor, _signal) {
    return {
      operations: {
        ...createCursorNativeThreadOperations(() => options.host.readOnly(), () => [
          __endpointEnvironment.CURSOR_CWD ?? "",
          ...options.host.getRuntimes().map((runtime) => runtime.definition.cursorCwd ?? "")
        ]),
        ...commonManagerOperations(options, descriptor, _signal),
        status: () => getCursorStatus()
      },
      apiOperations: (invoke) => [
        ...createAgentScanOperations(descriptor.type, {}, invoke),
        ...createCursorStatusOperations({ getCursorStatus: () => invoke("status", {}) })
      ],
      dispose: async () => void 0
    };
  }
  return __toCommonJS(endpoint_entry_exports);
})();

return endpointImplementation;
}
