import { computerRequestUsesImageView, isComputerSourceReference } from "./computer-image-view.mjs";
import { ComputerQtClient } from "./computer-qt-client.mjs";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const heldActions = new Set(["press", "release", "wait", "keyDown", "keyUp"]);
const nativeHost = fileURLToPath(new URL("../dist/native/RabiAgent.Computer.exe", import.meta.url));
const fallbackSource = fileURLToPath(new URL("../desktop/computer-native.cs", import.meta.url));
const fallbackScript = fileURLToPath(new URL("../desktop/computer.ps1", import.meta.url));

function componentMissing() {
  return Object.assign(new Error("Install the Remote Controller component in Windows Setup to control this computer's desktop."),
    { code: "COMPUTER_DESKTOP_COMPONENT_MISSING" });
}

// Keep the local WinForms renderer independent from wallpaper/media, paths
// and unselected themes. Use stable token order for same-ID palette edits.
function nativePresentationTheme(snapshot) {
  const theme = snapshot?.theme;
  if (theme === "light" || theme === "dark") return { theme };
  if (typeof theme !== "string" || !/^custom:[a-z0-9][a-z0-9-]{5,63}$/.test(theme)) return { theme: "system" };
  const item = snapshot.customTheme?.id === theme ? snapshot.customTheme
    : Array.isArray(snapshot.customThemes) && snapshot.customThemes.find(entry => entry?.id === theme);
  if (!item?.colors) return { theme: "system" };
  const colors = {}, styles = {};
  for (const key of ["canvas", "surface", "text", "accent", "error", "warning"]) {
    const value = item.colors[key];
    if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) colors[key] = value.toLowerCase();
  }
  for (const key of ["cornerRadius", "glassOpacity"]) {
    if (Number.isFinite(item.styles?.[key])) styles[key] = item.styles[key];
  }
  return { theme, customTheme: { id: theme, colors, styles } };
}

/** One pipe owner per target. Native input, drawing and capture have separate executors. */
export class NativeComputerClient extends EventEmitter {
  constructor({ timeout = (_key, fallback) => fallback, children = new Set(), launch = spawn, executable, args, qtPresentation, getPresentationTheme, presentationIssue } = {}) {
    super(); Object.assign(this, { timeout, children, launch, executable, args, getPresentationTheme });
    this.qt = qtPresentation ? new ComputerQtClient({ ...qtPresentation, timeout, children, getPresentationTheme, onStop: operation => this.stopOperation(operation), onExit: controlSessionId => this.stopOperation({ action: "control.end", controlSessionId }) }) : null;
    this.qtAvailable = false; this.qtStartup = null; this.pending = new Map(); this.child = null; this.closed = null; this.stopping = false;
    this.presentationIssue = presentationIssue;
  }
  get available() {
    return Boolean(this.child || this.executable) || fs.existsSync(nativeHost) || (fs.existsSync(fallbackScript) && fs.existsSync(fallbackSource));
  }
  start() {
    if (this.stopping) throw new Error("Computer native owner is stopping.");
    if (this.child) return;
    if (!this.available) throw componentMissing();
    const sourceHash = fs.existsSync(fallbackSource) ? createHash("sha256").update(fs.readFileSync(fallbackSource, "utf8").replaceAll("\r\n", "\n")).digest("hex") : null;
    const compiledMatches = fs.existsSync(nativeHost) && (!sourceHash || fs.existsSync(path.join(path.dirname(nativeHost), `computer-${sourceHash}.dll`)));
    const executable = this.executable ?? (compiledMatches ? nativeHost : path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"));
    const args = this.args ?? (executable === nativeHost ? [] : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fallbackScript]);
    // Never pass business credentials into the native desktop helper.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RABI_|RABIROUTE_|CODEX_)/i.test(key)));
    const child = this.launch(executable, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env });
    this.child = child; this.children.add(child); let fragments = [];
    this.nativeThemeKey = undefined;
    this.closed = new Promise((resolve, reject) => child.once("close", (code, signal) => {
      this.children.delete(child); if (this.child === child) { this.child = null; this.nativeCapabilities = null; }
      const error = Object.assign(new Error(`Native computer helper closed (${signal ?? code}); query the original request.`), { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true });
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
      this.pending.clear(); this.emit("closed", error);
      void Promise.resolve(this.qt?.close()).then(() => { this.emit("retired"); resolve(); }, cause => {
        this.emit("diagnostic", { code: "COMPUTER_QT_CLOSE_UNCONFIRMED", message: cause.message }); reject(cause);
      });
    }));
    void this.closed.catch(() => {});
    child.on("error", cause => {
      const error = Object.assign(new Error("Native computer helper could not start.", { cause }), { code: "COMPUTER_NATIVE_START_FAILED", uncertain: Boolean(child.pid) });
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
      this.pending.clear(); this.emit("diagnostic", { code: error.code, message: error.message });
    });
    child.stdin.on("error", () => {}); child.stderr.resume(); child.stdout.setEncoding("utf8");
    child.stdout.on("data", data => {
      let offset = 0;
      for (;;) {
        const end = data.indexOf("\n", offset);
        if (end < 0) { if (offset < data.length) fragments.push(data.slice(offset)); break; }
        const tail = data.slice(offset, end); offset = end + 1;
        const line = fragments.length ? fragments.concat(tail).join("") : tail; fragments = [];
        if (!line.trim()) continue;
        let message; try { message = JSON.parse(line); } catch { this.emit("diagnostic", { code: "COMPUTER_NATIVE_INVALID_FRAME" }); continue; }
        if (message.event) {
          if (message.event === "presentation" && this.qtAvailable && !this.stopping) {
            const state = message.data.renderer === "native"
              ? { ...message.data, layers: [], pointer: null, pointers: [], nativeControlBar: true }
              : { ...message.data, nativeControlBar: message.data.controlRenderer === "native" };
            void this.qt.update(state).catch(error => { this.qtAvailable = false; this.emit("diagnostic", { code: "COMPUTER_QT_UNAVAILABLE", message: error.message }); });
          }
          this.emit(message.event, message.data); continue;
        }
        const entry = this.pending.get(message.id); if (!entry) continue;
        this.pending.delete(message.id); clearTimeout(entry.timer);
        if (message.error) entry.reject(Object.assign(new Error(message.error.message ?? String(message.error)), { code: message.error.code, uncertain: message.error.uncertain === true }));
        else if (message.result?.renderRevision && entry.renderer === "qt" && this.qt && !this.stopping) {
          if (entry.action === "control.begin" || entry.action.startsWith("input.")) {
            const { visible, ...accepted } = message.result;
            entry.resolve(this.qt.revision >= accepted.renderRevision ? message.result : accepted);
            if (this.qtAvailable) void this.qt.shown(accepted.renderRevision).catch(error => {
              this.emit("diagnostic", { code: "COMPUTER_QT_UNAVAILABLE", message: error.message });
            });
          } else {
            void this.qt.shown(message.result.renderRevision).then(shown => {
              if (entry.action.startsWith("annotation.") && shown.nativeVisible === false) {
                entry.reject(Object.assign(new Error("The Qt annotation surface is not visible."), { code: "COMPUTER_ANNOTATION_UNAVAILABLE", uncertain: true }));
              } else if (entry.canvas && (entry.action !== "annotation.track.start" || message.result.canvasBounds) &&
                         !shown.canvasLayerIds?.includes(entry.layerId)) {
                entry.reject(Object.assign(new Error("The Qt annotation canvas could not be rendered."), { code: "COMPUTER_CANVAS_UNAVAILABLE", uncertain: true }));
              } else entry.resolve(message.result);
            }, cause => entry.reject(Object.assign(new Error(cause.message, { cause }), { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true })));
          }
        }
        else entry.resolve(message.result);
      }
    });
    this.syncNativeTheme();
  }
  async request(action, body = {}, options = {}) {
    if (action === "control.presentation.update" && Array.isArray(body.participants)) {
      this.agentSessions = new Set(body.participants.map(row => row.controlSessionId));
    } else if (action === "control.begin" || action === "control.end") {
      this.agentSessions = undefined;
    }
    if (this.stopping) throw new Error("Computer native owner is stopping.");
    if (!this.available) throw componentMissing();
    const waitingForScreen = action === "screen.wait";
    const observation = action === "screen.capture" || action === "screen.capture.background" || waitingForScreen;
    const detachedInput = action === "input.background" || action === "input.gamepad";
    const detached = detachedInput || action === "windows.activate";
    const usesWindowInput = detached || action.startsWith("input.gamepad.") || action === "screen.capture.background" || action === "windows.list" && body.parent !== undefined;
    options.signal?.throwIfAborted();
    if (this.presentationIssue && ["annotation.show", "annotation.update", "annotation.track.start"].includes(action)) throw Object.assign(new Error(this.presentationIssue.message), { code: "COMPUTER_ANNOTATION_UNAVAILABLE", field: "qtPackageRef" });
    if (this.qt && !this.presentationIssue) {
      const annotation = ["annotation.show", "annotation.update", "annotation.track.start"].includes(action);
      if (action === "control.begin" || detachedInput || observation) void this.warmQt().catch(() => undefined);
      if (annotation) {
        try { await this.warmQt(); }
        catch (cause) {
          throw Object.assign(new Error("Qt screen annotation is unavailable; terminal, files and native input remain usable.", { cause }), { code: "COMPUTER_ANNOTATION_UNAVAILABLE" });
        }
      }
    }
    if (body.canvas && (!this.qtAvailable || this.qt?.capabilities?.annotationCanvasVersion !== 1 ||
        action === "annotation.track.start" && (await this.readNativeCapabilities()).annotationAppearanceVersion !== 1)) {
      throw Object.assign(new Error("This target needs the updated Qt desktop annotation resource to display a canvas."), { code: "COMPUTER_CANVAS_UNAVAILABLE", field: "canvas" });
    }
    const requiresAppearance = shape => Boolean(shape.animation || shape.style?.glow?.opacity || shape.style?.outline?.opacity ||
      shape.style?.shadow?.opacity || shape.decorations?.length || action === "annotation.track.start" && shape.type && shape.type !== "rect");
    if ((body.objects ?? body.targets ?? []).some(requiresAppearance) &&
        ((await this.readNativeCapabilities()).annotationAppearanceVersion !== 1 ||
         this.qtAvailable && this.qt?.capabilities?.annotationAppearanceVersion !== 1)) {
      throw Object.assign(new Error("This target needs an updated desktop annotation resource for this shape, style or animation."), { code: "COMPUTER_ANNOTATION_UNAVAILABLE", field: "objects" });
    }
    if (computerRequestUsesImageView(action, body)) {
      const capabilities = await this.readNativeCapabilities();
      if (capabilities.imageViewVersion !== 1) throw Object.assign(new Error("The selected native desktop worker does not support resized image coordinates. Select an updated desktop resource."), { code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "imageViewVersion" });
    }
    const scopedCapture = action === "screen.capture" && (body.captureSpec || [body, body.source].some(value => value?.scope !== undefined || value?.displayId !== undefined || value?.region !== undefined));
    const batch = action === "input.execute" && Array.isArray(body.actions);
    const sharedControl = action === "control.begin" && body.inputMode === "shared";
    if (action === "windows.inspect" && (await this.readNativeCapabilities()).windowInspectionVersion !== 1) {
      throw Object.assign(new Error("The selected desktop worker does not support UI Automation queries."), {
        code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "windowInspectionVersion"
      });
    }
    if (usesWindowInput && (await this.readNativeCapabilities()).windowInputVersion !== 1) {
      throw Object.assign(new Error("Select an updated Windows desktop resource for this action."), {
        code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "windowInputVersion"
      });
    }
    if (action === "screen.capture.background" && body.receiverWindowId !== undefined && (await this.readNativeCapabilities()).windowClientPreviewVersion !== 1) {
      throw Object.assign(new Error("Select an updated Windows desktop resource to map a child receiver in the window preview."), {
        code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "windowClientPreviewVersion"
      });
    }
    if (waitingForScreen && (await this.readNativeCapabilities()).screenWaitVersion !== 1) {
      throw Object.assign(new Error("The selected native desktop worker does not support waiting for a screen change."), {
        code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "screenWaitVersion"
      });
    }
    if (batch || sharedControl || action === "displays.list" || scopedCapture) {
      const capabilities = await this.readNativeCapabilities();
      if (batch && isComputerSourceReference(body.source) && capabilities.captureSourceReferenceVersion !== 1) {
        throw Object.assign(new Error("This desktop worker requires the complete source returned with the image."), {
          code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "captureSourceReferenceVersion"
        });
      }
      const input = batch || sharedControl;
      const extended = body.inputMode === "shared" || batch && body.actions.some(item => heldActions.has(item?.type) || item?.type === "move" && item.durationMs !== undefined);
      const supported = input ? capabilities.inputBatchVersion === 2 || capabilities.inputBatchVersion === 1 && !extended
        : capabilities.captureSpecVersion === 1;
      if (!supported) throw Object.assign(new Error("The selected native desktop worker does not support " + (input ? extended ? "shared or held input batches" : "input batches and native return" : "display/region capture") + ". Select an updated desktop resource."), { code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: input ? "inputBatchVersion" : "captureSpecVersion" });
    }
    options.beforeSend?.();
    options.signal?.throwIfAborted();
    this.start(); const id = randomUUID();
    const timeoutMs = this.timeout("agent.computer.process", 30000);
    const renderer = this.qtAvailable ? "qt" : "native";
    // A skin update must not switch the owner of an active presentation.
    if (action !== "control.presentation.update" || !body.presentationTheme) {
      body = { ...body, ...(action === "input.execute" || detached ? { deadlineUtcMs: Date.now() + timeoutMs } : {}), renderer, controlRenderer: renderer };
    }
    const cancelDetached = () => {
      if (!this.child || this.stopping) return;
      void this.request("input.detached.cancel", { requestId: body.requestId }).catch(error => this.emit("diagnostic", { code: error.code, message: error.message }));
    };
    const cancelScreenWait = () => {
      if (!this.child || this.stopping) return;
      void this.request("screen.wait.cancel", { captureId: id }).catch(error => this.emit("diagnostic", { code: error.code, message: error.message }));
    };
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Cancel the original native intent through its independent recovery executor.
        // Its deadline also stops segmented input if the recovery write cannot reach it.
        if (action === "input.execute" && this.child && !this.stopping) {
          void this.request("input.cancel", { requestId: body.requestId, controlSessionId: body.controlSessionId, reason: "deadline" })
            .catch(error => this.emit("diagnostic", { code: error.code, message: error.message }));
        }
        if (detached) cancelDetached();
        if (waitingForScreen) {
          cancelScreenWait();
          reject(Object.assign(new Error("Waiting for a screen change timed out."), { code: "COMPUTER_SCREEN_WAIT_TIMEOUT" }));
          return;
        }
        reject(Object.assign(new Error(action === "input.execute" ? "Native computer result remains unconfirmed; cancellation was requested for the original input intent." : "Native computer result remains unconfirmed; query the original request before continuing."), { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true, requestId: body.requestId, cancellationRequested: action === "input.execute" }));
      }, timeoutMs);
      this.pending.set(id, { action, renderer, resolve, reject, timer, canvas: Boolean(body.canvas), layerId: body.layerId });
      if (waitingForScreen) options.signal?.addEventListener("abort", cancelScreenWait, { once: true });
      if (detached) options.signal?.addEventListener("abort", cancelDetached, { once: true });
      this.child.stdin.write(JSON.stringify({ ...body, id, action }) + "\n", error => {
        if (!error || !this.pending.delete(id)) return;
        clearTimeout(timer); reject(Object.assign(error, { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true }));
      });
    });
    if (!waitingForScreen && !detached) return result;
    try { return await result; }
    finally {
      if (waitingForScreen) options.signal?.removeEventListener("abort", cancelScreenWait);
      if (detached) options.signal?.removeEventListener("abort", cancelDetached);
    }
  }
  readNativeCapabilities() {
    if (!this.nativeCapabilities) {
      const pending = this.request("capabilities");
      this.nativeCapabilities = pending;
      void pending.catch(() => { if (this.nativeCapabilities === pending) this.nativeCapabilities = null; });
    }
    return this.nativeCapabilities;
  }
  stopOperation(operation = {}) {
    const fields = {
      "input.cancel": ["requestId", "controlSessionId"],
      "input.detached.cancel": ["requestId"],
      "control.end": ["controlSessionId"],
      "annotation.track.stop": ["trackingId"]
    }[operation.action];
    if (!fields || fields.some(field => typeof operation[field] !== "string" || !operation[field])) return;
    const body = Object.fromEntries(fields.map(field => [field, operation[field]]));
    if (operation.action === "control.end") {
      body.reason = "user-exit";
      if (this.agentSessions?.has(body.controlSessionId)) {
        this.emit("control-ended", body);
        return;
      }
    }
    void this.request(operation.action, body).then(() => {
      if (operation.action === "control.end") this.emit("control-ended", body);
    }).catch(error => this.emit("diagnostic", { code: error.code, message: error.message }));
  }
  syncNativeTheme() {
    const child = this.child;
    if (!child || this.stopping) return;
    const presentationTheme = nativePresentationTheme(this.presentationTheme ?? this.getPresentationTheme?.());
    // New helpers already follow Windows until a non-system theme is selected.
    if (!this.nativeThemeKey && presentationTheme.theme === "system") return;
    const key = JSON.stringify(presentationTheme);
    if (key === this.nativeThemeKey) return;
    this.nativeThemeKey = key;
    // Older helpers ignore a presentation update without an agent ID or participants.
    // Send independently; theme acknowledgement never gates desktop operations.
    void this.request("control.presentation.update", { presentationTheme }).catch(error => {
      if (child !== this.child || this.stopping || this.nativeThemeKey !== key) return;
      this.nativeThemeKey = undefined;
      this.emit("diagnostic", { code: "COMPUTER_PRESENTATION_THEME_FAILED", message: error.message });
    });
  }
  setPresentationTheme(snapshot) {
    this.presentationTheme = snapshot;
    this.syncNativeTheme();
    return this.qt?.setTheme(snapshot) ?? Promise.resolve();
  }
  warmQt() {
    this.qtStartup ??= this.qt.start().then(() => {
      this.qtAvailable = !this.stopping;
    }, error => {
      this.qtAvailable = false;
      this.emit("diagnostic", { code: "COMPUTER_QT_UNAVAILABLE", message: error.message });
      throw error;
    });
    return this.qtStartup;
  }
  async preparePresentation() {
    if (this.stopping) throw new Error("Computer native owner is stopping.");
    if (this.qt) await this.warmQt();
    if (this.stopping) throw new Error("Computer presentation was stopped during preparation.");
  }
  async markPresentationUnavailable(issue) {
    this.presentationIssue = issue; this.qtAvailable = false;
    try { await this.qt?.close(); this.qt = null; }
    catch (error) { this.presentationIssue = Object.freeze({ ...issue, cleanupIssue: error.message, uncertain: true }); }
    return this.presentationIssue;
  }
  async close() {
    if (this.stopping) return Promise.all([this.closed, this.qt?.close()]);
    this.stopping = true;
    const child = this.child; if (!child) { await this.qt?.close(); return; }
    // EOF is the native cleanup instruction. It releases its own keys before UI/process teardown.
    child.stdin.end();
    let timer;
    try { await Promise.all([this.qt?.close(), Promise.race([this.closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Native computer close remains unconfirmed.")), this.timeout("agent.computer.process", 30000)); })])]); }
    finally { clearTimeout(timer); }
  }
}
