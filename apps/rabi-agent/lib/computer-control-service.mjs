import { computerCaptureFields, normalizeComputerCaptureSpec } from "./interactive-protocol.mjs";
import { isComputerSourceReference } from "./computer-image-view.mjs";
import {BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION as bootstrapDefinition} from "./computer-control-contract.mjs";
import { startDesktopVideo, startDesktopMp4, validDesktopOffer } from "./desktop-video.mjs";
import { bindDesktopInputChannel } from "./desktop-input-channel.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_COMPUTER_SETTINGS, normalizeComputerSettingsForAction, assertComputerActionEnabled, computerActionDefinition } from "./computer-control-contract.mjs";
import { redactCallValue } from "./call-observation.mjs";
import { resolveComputerCanvas } from "./computer-visual-canvas.mjs";

const stable = value => value && typeof value === "object" ? Array.isArray(value) ? value.map(stable) : Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const hash = value => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
const fault = (code, reason, extra = {}) => Object.assign(new Error(reason), { code, errorCode: code, reason, nextAction: "Query the original computer request or control status.", ...extra });
const clone = value => structuredClone(value);
const hasCaptureSelector = input => [input, input.source, input.captureSpec].some(value =>
  value?.scope !== undefined || value?.displayId !== undefined || value?.region !== undefined);
const desktopVideoGeometry = (spec, capture) => JSON.stringify([
  spec.scope, spec.displayId, capture.source?.layoutRevision, capture.desktopLayoutEpoch, capture.rawBounds, capture.width, capture.height
]);
const desktopMediaActivityIntervalMs = 1000;
const recovery = action => /\.(?:status|end|cancel|clear|stop|close)$/.test(action);
// The native executor samples without a second Agent request or an extra input lease.
const feedbackMode = input => input.action === "input.gamepad" || input.actions?.every(action => ["move", "text", "scroll", "wheel"].includes(action.type))
  ? "fast" : "standard";
const batchInputMode = input => input.inputMode ?? (input.action === "input.perform" ? "shared" : undefined);
const detachedActions = new Set(["input.background", "input.gamepad", "windows.activate"]);
const agentControl = context => Boolean(context.taskId && context.sourceId && !context.sourceId.startsWith("webgui:"));
const userExitReasons = new Set(["user-exit", "user-shortcut", "local-stop"]);
const recordedActions = new Set([...detachedActions, "input.perform", "input.execute"]);

function resolveAnnotationShapes(shapes, defaults) {
  const ids = new Set();
  function resolve(shape) {
    if (ids.has(shape.id)) throw fault("COMPUTER_ANNOTATION_DUPLICATE_ID", "Shape and target IDs must be unique within their annotation layer.", { field: "id" });
    ids.add(shape.id);
    const style = { ...defaults, ...shape.style };
    for (const field of ["glow", "outline", "shadow"]) {
      if (defaults?.[field] || shape.style?.[field]) style[field] = { ...defaults?.[field], ...shape.style?.[field] };
    }
    return { ...clone(shape), style, ...(shape.decorations && { decorations: shape.decorations.map(resolve) }) };
  }
  return (shapes ?? []).map(resolve);
}

function prepareAnnotationCanvas(canvas, targets) {
  if (canvas == null) return { canvas, nativeCanvas: canvas };
  let rendered;
  try { rendered = resolveComputerCanvas(canvas.document); }
  catch (error) {
    if (error.code !== "ASSISTANT_CANVAS_INVALID") throw error;
    const field = error.path ? `canvas.document.${error.path}` : "canvas.document";
    throw fault("COMPUTER_CANVAS_INVALID", error.reason ?? error.message, { field });
  }
  const { document, image } = rendered;
  const bounds = canvas.bounds;
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) {
    throw fault("COMPUTER_CANVAS_INVALID", "Canvas bounds must have finite coordinates and positive dimensions.", { field: "canvas.bounds" });
  }
  if (targets && !targets.some(target => target.id === canvas.targetId)) {
    throw fault("COMPUTER_CANVAS_INVALID", "The canvas must name a target in this tracking layer.", { field: "canvas.targetId" });
  }
  const placement = { bounds: clone(bounds), ...(targets && { targetId: canvas.targetId }) };
  return { canvas: { ...placement, document }, nativeCanvas: { ...placement, image } };
}

function verifyAnnotationPresentation(receipt) {
  if (receipt?.state === "unavailable") throw fault("COMPUTER_ANNOTATION_UNAVAILABLE", "The annotation surface is unavailable.");
  if (receipt?.state === "cleared" || receipt?.state === "stale") {
    throw fault("COMPUTER_LAYER_CHANGED", "The annotation layer ended or was replaced before it could draw.");
  }
}

/** Authoritative ephemeral input/layer ownership; the Manager supplies trusted settings and source. */
export class ComputerControlService {
  constructor({ native, onChange = () => {}, receiptRoot, instanceId, startRecording, startVideo = startDesktopVideo, startMp4 = startDesktopMp4, now = () => performance.now() } = {}) {
    Object.assign(this, { native, onChange, receiptRoot, instanceId, startRecording, startVideo, startMp4, now });
    this.exits = new Map();
    this.session = null; this.endedSessions = new Map(); this.receipts = new Map(); this.layers = new Map(); this.trackers = new Map();
    this.activeLayers = new Map(); this.activeTrackers = new Map(); this.notified = new WeakMap();
    this.inputQueue = Promise.resolve(); this.inflight = new Map(); this.agentPresentations = new Map(); this.stopped = false;
    native.on?.("presentation", event => {
      const rows = Array.isArray(event.activities) ? event.activities : [];
      const windowPointers = Array.isArray(event.windowPointers) ? event.windowPointers : [];
      const value = event.phase === null && !rows.length && !windowPointers.length ? undefined : Object.fromEntries(["phase", "requestId", "controlSessionId", "observerLabel", "sourceDisplay", "observedRegion", "returnState"]
        .filter(key => event[key] !== undefined).map(key => [key, clone(event[key])]));
      if (value && rows.length) value.activities = rows.map(({ id, mode, phase, label, windowTitle, stopAction }) => ({ id, mode, phase, label, windowTitle, canStop: stopAction?.action === "input.detached.cancel" }));
      if (value && windowPointers.length) value.windowPointers = clone(windowPointers);
      // Foreground pointer motion stays on the target; window previews need their window-relative points.
      if (JSON.stringify(value) === JSON.stringify(this.activity)) return;
      this.activity = value;
      this.notifyItem(this, [value]);
    });
    native.on?.("control-ended", event => this.nativeEnded(event));
    native.on?.("desktop-layout-changed", event => this.desktopLayoutChanged(event));
    native.on?.("tracking", event => { const item = this.trackers.get(event.trackingId); if (item) {
      Object.assign(item, event); const layer = this.layers.get(item.layerId);
      if (layer?.trackingId === event.trackingId && layer.state === "visible") { if (event.source) layer.source = clone(event.source); if (event.objects) layer.objects = clone(event.objects); }
      if (layer?.canvas && layer.trackingId === event.trackingId && Object.hasOwn(event,"canvasBounds")) layer.canvasBounds = clone(event.canvasBounds);
      this.notifyTracker(item);
    } });
    native.on?.("annotation-ended", event => {
      const layer = this.layers.get(event.layerId); if (!layer || layer.version > event.version) return;
      clearTimeout(layer.timer); layer.version = event.version; layer.state = "cleared"; delete layer.objects; delete layer.canvas; this.notifyLayer(layer);
    });
    native.on?.("annotation-source", event => { const layer = this.layers.get(event.layerId); if (layer?.version === event.version) layer.source = clone(event.source); });
    native.on?.("annotation-static", event => {
      const layer = this.layers.get(event.layerId); if (!layer || layer.version !== event.version || ["cleared", "clearing"].includes(layer.state)) return;
      Object.assign(layer, { source: clone(event.source), objects: clone(event.objects), expiresAt: event.expiresAt, trackingState: "stopped" });
      clearTimeout(layer.timer);
      if (event.expiresAt) { layer.timer = setTimeout(() => { void this.clearLayer(layer.layerId, { layer, version: layer.version }).catch(() => {}); }, Math.max(0, Date.parse(event.expiresAt) - Date.now())); layer.timer.unref?.(); }
      this.notifyLayer(layer);
    });
    native.on?.("retired", () => {
      this.closeDesktopVideo();
      this.desktopLayoutChange = undefined;
      this.agentPresentations.clear();
      this.activity = undefined; this.notifyItem(this, [null]);
      for (const layer of [...this.activeLayers.values()]) { clearTimeout(layer.timer); layer.state = "cleared"; delete layer.objects; this.notifyLayer(layer); }
      for (const item of [...this.activeTrackers.values()]) { item.state = "stopped"; item.stopped = true; this.notifyTracker(item); }
    });
    native.on?.("closed", () => {
      this.closeDesktopVideo();
      this.desktopLayoutChange = undefined;
      if (this.activity) { this.activity = { ...this.activity, phase: "failed", returnState: undefined, observerLabel: undefined, activities: undefined, windowPointers: undefined }; this.notifyItem(this, [this.activity]); }
      if (this.session?.state === "active") {
        for (const [key, member] of this.session.participants ?? []) this.dropMember(this.session, key, member, "native-helper-closed");
        this.session.state = "uncertain"; this.session.reason = "native-helper-closed"; }
      for (const requestId of this.inflight.keys()) { const item = this.receipts.get(requestId); if (item && ["running", "submitted"].includes(item.state)) { item.state = "uncertain"; item.uncertain = true; void this.save(item).catch(() => {}); this.notifyItem(item, [item.state, Boolean(item.cancelled)]); } }
      this.notifyControl();
    });
  }
  notifyItem(item, tuple) {
    const signature = JSON.stringify(tuple);
    if (this.notified.get(item) === signature) return;
    this.notified.set(item, signature);
    if (this.notificationPending) return;
    this.notificationPending = true;
    queueMicrotask(() => { this.notificationPending = false; this.onChange(); });
  }
  notifyControl() { if (this.session) this.notifyItem(this.session, [this.session.controlSessionId, this.session.state, this.session.reason, this.session.source.label]); }
  notifyLayer(layer) {
    if (layer.state === "cleared") { if (this.activeLayers.get(layer.layerId) === layer) this.activeLayers.delete(layer.layerId); }
    else this.activeLayers.set(layer.layerId, layer);
    this.notifyItem(layer, [layer.version, layer.state, layer.expiresAt, layer.trackingState]);
  }
  notifyTracker(item) {
    if (item.stopped || ["stopped", "paused", "absent"].includes(item.state)) this.activeTrackers.delete(item.trackingId);
    else this.activeTrackers.set(item.trackingId, item);
    this.notifyItem(item, [item.state, Boolean(item.stopped), item.effective?.reason, item.effective?.rateHz, item.effective?.maxAnalysisWidth, item.targets?.map(target => [target.id, target.state])]);
  }
  notifyIntent(entry, input) {
    this.notifyItem(entry, [entry.state, Boolean(entry.cancelled)]);
    if (input.action === "control.begin") this.notifyControl();
    const layer = this.layers.get(input.layerId); if (layer) this.notifyLayer(layer);
    const tracker = this.trackers.get(entry.result?.trackingId); if (tracker) this.notifyTracker(tracker);
  }
  get activeCount() { return Number(Boolean(this.session && this.session.state !== "ended")) + this.inflight.size + this.activeLayers.size + this.activeTrackers.size; }
    definition(context) { return context.definitionSnapshot ?? context.getDefinition?.() ?? bootstrapDefinition; }
  settings(context, action) {
    if(!context.definitionSnapshot){
      context.definitionSnapshot=context.getDefinition?.()??bootstrapDefinition;
      context.settingsSnapshot=context.definitionSnapshot.materialize(context.getSettings?.()??context.settings??DEFAULT_COMPUTER_SETTINGS);
      context.settingsProjections=new Map();
    }
    if(context.settingsProjections.has(action))return context.settingsProjections.get(action);
    const value=context.definitionSnapshot.normalizeForAction(context.settingsSnapshot,action,undefined,context.operationInput??{});
    context.settingsProjections.set(action,value);return value;
  }
  source(context) { return { id: context.sourceId ?? "local-service", ...(context.sourceLabel ? { label: context.sourceLabel } : {}), ...(context.taskId ? { taskId: context.taskId } : {}), ...(context.connectionId ? { connectionId: context.connectionId } : {}) }; }
  trackAgentPresentation(context) {
    const id = context.agentPresentationId;
    if (typeof id !== "string" || !id || this.agentPresentations.has(id)) return;
    while (this.agentPresentations.size >= 128) this.agentPresentations.delete(this.agentPresentations.keys().next().value);
    this.agentPresentations.set(id, { expires: this.now() + 10_000 });
    void context.agentPresentation?.then(value => this.updateAgentPresentation(id, value)).catch(() => undefined);
  }
  updateAgentPresentation(id, value) {
    const entry = this.agentPresentations.get(id);
    if (this.stopped || !entry || this.now() >= entry.expires || typeof value?.label !== "string" || !value.label.trim()) return;
    const { label, agentIcon } = value;
    entry.value = { label, agentIcon };
    const current = this.session;
    for (const member of current?.participants?.values() ?? []) {
      if (member.presentation.presentationId !== id) continue;
      Object.assign(member.presentation, entry.value);
      member.source.label = label;
      this.publishParticipants();
    }
    if (current?.agentPresentationId === id && current.state === "active") {
      current.source.label = label;
      this.notifyControl();
    }
    // A lookup may finish before the native command is dispatched, or after it has ended.
    // The current pipe accepts only the exact presentation ticket on its visible operation.
    if (this.native.child) {
      void this.native.request("control.presentation.update", { presentationId: id, label, agentIcon }).catch(() => undefined);
    }
  }
  presentationSource(context) {
    const id = context.agentPresentationId;
    const resolved = this.agentPresentations.get(id)?.value;
    return { ...this.source(context), agentIcon: context.agentIcon, ...(id ? { presentationId: id, ...resolved } : {}) };
  }
  target(context) { return (typeof this.instanceId === "function" ? this.instanceId() : this.instanceId) ?? context.instanceId; }
    check(action, context) {
    if (this.stopped && !recovery(action)) throw fault("COMPUTER_STOPPED", "Computer owner is stopping.");
    context.signal?.throwIfAborted(); context.guard?.();
    if (computerActionDefinition(action)?.recovery) return;
    this.definition(context).assertAction(context.getSettings?.()??context.settings??DEFAULT_COMPUTER_SETTINGS,action,this.target(context));
  }
  async save(item) {
    if (!this.receiptRoot) return;
    await fs.mkdir(this.receiptRoot, { recursive: true });
    const destination = path.join(this.receiptRoot, hash(item.requestId) + ".json"), temporary = destination + "." + randomUUID() + ".tmp";
    const stored = Object.fromEntries(Object.entries(item).filter(([key]) => !["promise", "cancelled"].includes(key)));
    await fs.writeFile(temporary, JSON.stringify(stored), { flag: "wx", mode: 0o600 });
    try { await fs.rename(temporary, destination); } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
  }
  async receipt(requestId) {
    if (this.receipts.has(requestId)) return this.receipts.get(requestId);
    if (!this.receiptRoot || typeof requestId !== "string") return;
    let entry;
    try { entry = JSON.parse(await fs.readFile(path.join(this.receiptRoot, hash(requestId) + ".json"), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (entry.requestId !== requestId) throw fault("COMPUTER_RECEIPT_INVALID", "The original computer receipt cannot be read.");
    if (["submitted", "running"].includes(entry.state)) { entry.state = "uncertain"; entry.uncertain = true; }
    this.receipts.set(requestId, entry); return entry;
  }
  viewReceipt(entry) {
    if (!entry) return { state: "absent" };
    const { promise, bodyHash, sourceId, cancelled, sharedControlSessionId, ...value } = entry; return clone(value);
  }
  once(input, context, run) {
    if (typeof input.requestId !== "string" || !input.requestId) return Promise.reject(fault("COMPUTER_REQUEST_ID_REQUIRED", "A stable requestId is required."));
    const signature = hash({ input, sourceId: this.source(context).id });
    const current = this.inflight.get(input.requestId);
    if (current) return current.signature === signature ? current.promise : Promise.reject(fault("COMPUTER_REQUEST_CONFLICT", "The original requestId belongs to different content or source."));
    const claim = { signature, action: input.action, sourceId: this.source(context).id, taskId: context.taskId, connectionId: context.connectionId, cancelled: false };
    context.claim = claim;
    const promise = Promise.resolve().then(() => this.runOnce(input, context, run, claim)); claim.promise = promise;
    this.inflight.set(input.requestId, claim);
    void promise.then(() => this.inflight.delete(input.requestId), () => this.inflight.delete(input.requestId));
    return promise;
  }
  async runOnce(input, context, run, claim) {
    if (typeof input.requestId !== "string" || !input.requestId) throw fault("COMPUTER_REQUEST_ID_REQUIRED", "A stable requestId is required.");
    const bodyHash = hash(input), sourceId = this.source(context).id;
    const old = await this.receipt(input.requestId);
    if (old) {
      if (old.bodyHash !== bodyHash || old.sourceId !== sourceId) throw fault("COMPUTER_REQUEST_CONFLICT", "The original requestId belongs to different content or source.");
      if (old.promise) return old.promise;
      if (input.action === "control.begin" && old.controlSessionId) {
        const current = this.controlStatus(old.controlSessionId);
        if (current.state !== "absent") return current;
        if (old.result?.state === "active") return { ...clone(old.result), state: "uncertain", reason: "The original control owner is not present in this runtime." };
      }
      return old.result ? clone(old.result) : this.viewReceipt(old);
    }
    if (claim.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original source connection ended before this work was admitted.");
    context.definitionSnapshot=context.getDefinition?.()??bootstrapDefinition;
    context.settingsSnapshot=context.definitionSnapshot.materialize(context.getSettings?.()??context.settings??DEFAULT_COMPUTER_SETTINGS);
    context.settingsProjections=new Map();
    const entry = { requestId: input.requestId, action: input.action, bodyHash, sourceId, connectionId: context.connectionId, state: "submitted", createdAt: new Date().toISOString() };
    if (this.startRecording && recordedActions.has(input.action)) entry.operationData = redactCallValue(input);
    // Reserve synchronously before the first persistence await: concurrent same-ID calls join this owner.
    this.receipts.set(input.requestId, entry);
    entry.promise = (async () => {
      await this.save(entry);
      try {
        if (claim.cancelled || entry.cancelled) { entry.cancelled = true; throw fault("COMPUTER_SOURCE_CLOSED", "The original source connection ended before execution."); }
        this.check(input.action, context);
        const result = await run(entry);
        entry.result = clone(result);
        if (entry.result.capture?.data) { delete entry.result.capture.data; entry.result.capture.state = "not-retained"; }
        entry.state = result.state ?? "completed";
        await this.save(entry); this.notifyIntent(entry, input); return result;
      } catch (error) {
        const layer = input.layerId ? this.layers.get(input.layerId) : undefined;
        if (layer?.requestId === input.requestId && layer.state === "submitted") {
          try { await this.clearLayer(input.layerId, { layer, version: layer.version }); }
          catch (cleanup) { error.uncertain = true; entry.cleanupError = cleanup.message; }
        }
        entry.state = error.uncertain || error.code === "COMPUTER_RESULT_UNCERTAIN" ? "uncertain" : entry.cancelled ? "cancelled" : "failed";
        entry.uncertain = entry.state === "uncertain";
        entry.error = { code: error.code ?? "COMPUTER_ACTION_FAILED", reason: error.message };
        await this.save(entry); this.notifyIntent(entry, input); throw error;
      } finally { delete entry.promise; }
    })();
    return entry.promise;
  }
  controlStatus(id, context) {
    const group = this.session;
    const member = id ? this.memberById(id) : group?.participants?.get(this.gamepadOwner(context ?? {}));
    if (member) {
      const { controlSessionId, requestId, source, createdAt, lastActivityAt } = member;
      return { controlSessionId, requestId, source: clone(source), createdAt, lastActivityAt, state: "active",
        participantCount: group.participants.size, remainingMs: this.remaining(member), presentation: group.presentation };
    }
    if (!id && agentControl(context ?? {}) && group?.participants) return {state:"absent"};
    const session = this.session && (!id || this.session.controlSessionId === id) ? this.session : this.endedSessions.get(id);
    const activity = this.activity && (!id || this.activity.controlSessionId === id) ? { activity: clone(this.activity) } : {};
    if (!session) return { state: "absent", ...(id ? { controlSessionId: id } : {}), ...activity };
    const { lastActivityMono, context: _context, settingsSnapshot, agentPresentationId, browserLease, participants, ...value } = session;
    const settings = settingsSnapshot;
    const video = this.desktopVideo;
    const desktopVideoInputEpoch = video?.owner === session && video.ready && video.inputSource ? video.layoutEpoch : undefined;
    return { ...clone(value), ...(participants ? { participantCount: participants.size } : {}), ...activity, ...(desktopVideoInputEpoch === undefined ? {} : { desktopVideoInputEpoch }),
      remainingMs: session.state !== "active" || !settings || !settings.control.idleExitEnabled ? null : Math.max(0, settings.control.idleTimeoutSeconds * 1000 - (this.now() - lastActivityMono)) };
  }
  ownedSession(id, context) {
    const item = this.session;
    if (!item || item.state !== "active" || (item.controlSessionId !== id && !this.memberById(id))) throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "Enter control before submitting native input.");
    if (item.participants && !context.sourceId?.startsWith("webgui:")) {
      const member = item.participants.get(this.gamepadOwner(context));
      if (!agentControl(context) || !member || (id !== item.controlSessionId && id !== member.controlSessionId)) throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "Join this computer with control.begin first.");
      return item;
    }
    if (item.source.id !== this.source(context).id || item.source.connectionId && context.connectionId && item.source.connectionId !== context.connectionId) throw fault("COMPUTER_CONTROL_BUSY", "Another source currently controls this target.", { current: this.controlStatus() });
    return item;
  }
  // One physical keyboard, independent Agent leases. The native ID never authorizes an Agent request.
  memberById(id) {
    for (const member of this.session?.participants?.values() ?? []) if (member.controlSessionId === id) return member;
  }
  remaining(member) {
    const settings = this.session.settingsSnapshot.control;
    return settings.idleExitEnabled ? Math.max(0, settings.idleTimeoutSeconds * 1000 - (this.now() - member.lastActivityMono)) : null;
  }
  scheduleIdle(member) {
    clearTimeout(member.timer);
    const ms = this.remaining(member);
    if (ms === null) return;
    member.timer = setTimeout(() => {
      if (this.memberById(member.controlSessionId) !== member) return;
      if (this.remaining(member) > 0) return this.scheduleIdle(member);
      this.leaveAgents(source => source === member.source, "idle").catch(error => this.native.emit?.("diagnostic", error));
    }, Math.max(1, Math.min(ms, 2147483647)));
    member.timer.unref?.();
  }
  publishParticipants() {
    const item = this.session;
    if (!item?.participants || item.state !== "active") return;
    const participants = Array.from(item.participants.values(), member => ({
      controlSessionId: member.controlSessionId, source: member.presentation, remainingMs: this.remaining(member)
    }));
    void this.native.request("control.presentation.update", { controlSessionId: item.controlSessionId, participants })
      .catch(error => this.native.emit?.("diagnostic", error));
    this.notifyItem(item, [item.controlSessionId, ...participants.map(row => row.controlSessionId)]);
  }
  rememberExit(source) {
    const exit = { until: this.now() + 30000 };
    this.exits.set(source.id, exit);
    for (const claim of this.inflight.values()) if (claim.sourceId === source.id) claim.userExited = true;
    setTimeout(() => { if (this.exits.get(source.id) === exit) this.exits.delete(source.id); }, 30000).unref?.();
  }
  checkAutoEnter(context) {
    const remainingMs = Math.ceil((this.exits.get(context.sourceId)?.until ?? 0) - this.now());
    if (context.claim?.userExited || remainingMs > 0) {
      const wait = remainingMs > 0 ? "，" + Math.ceil(remainingMs / 1000) + " 秒后可自动进入" : "，此前的操作已取消";
      throw fault("COMPUTER_USER_EXITED", "用户退出了你的设备操控" + wait + "。可调用 control.begin 手动进入。", {
        remainingMs: Math.max(0, remainingMs), nextAction: "control.begin", mutationOutcome: "not_started"
      });
    }
  }
  async joinAgent(input, context, entry) {
    const manual = input.action === "control.begin";
    if (!manual || context.claim?.userExited) this.checkAutoEnter(context);
    this.check("control.begin", context);
    let item = this.session;
    if (!item || item.state === "ended") {
      const opened = await this.beginControl(input, context, entry);
      if (opened.state !== "active") throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "Control ended before admission.");
      item = this.session;
    }
    if (item?.webLiveInput) {
      if (!item.presentation?.sharedWebInput || input.inputMode === "exclusive")
        throw fault("COMPUTER_CONTROL_BUSY", "This target already has a control source.");
      item.participants ??= new Map();
    }
    if (!item?.participants || item.state !== "active") throw fault("COMPUTER_CONTROL_BUSY", "This target already has a control source.");
    if (entry.cancelled || context.claim?.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "Control was cancelled.");
    const key = this.gamepadOwner(context);
    let member = item.participants.get(key);
    if (!member) {
      member = { controlSessionId: randomUUID(), source: this.source(context), presentation: this.presentationSource(context),
        requestId: input.requestId, createdAt: new Date().toISOString() };
      item.participants.set(key, member);
    }
    if (manual) {
      this.exits.delete(context.sourceId);
      this.touch(item);
      if (item.requestId !== input.requestId) {
        void this.native.request("control.activity", { controlSessionId: item.controlSessionId })
          .catch(error => this.native.emit?.("diagnostic", error));
      }
    }
    this.touch(member);
    this.scheduleIdle(member);
    entry.controlSessionId = member.controlSessionId;
    this.publishParticipants();
    return item;
  }
  dropMember(item, key, member, reason) {
    clearTimeout(member.timer);
    member.recording?.release();
    item.participants.delete(key);
    if (userExitReasons.has(reason)) this.rememberExit(member.source);
    if (this.desktopVideo?.participant === key) this.closeDesktopVideo();
    this.endedSessions.set(member.controlSessionId, { state: "ended", controlSessionId: member.controlSessionId, source: member.source, reason });
    for (const [requestId, claim] of this.inflight) {
      if (claim.sourceId !== member.source.id || claim.action === "control.begin") continue;
      const entry = this.receipts.get(requestId);
      if (!entry || entry.controlSessionId !== member.controlSessionId || !["submitted", "running"].includes(entry.state)) continue;
      entry.cancelled = true;
      if (entry.state === "running") void this.native.request(detachedActions.has(entry.action) ? "input.detached.cancel" : "input.cancel",
        { requestId, controlSessionId: item.controlSessionId }).catch(error => this.native.emit?.("diagnostic", error));
    }
  }
  async leaveAgents(matches, reason) {
    const item = this.session;
    if (!item?.participants || item.state !== "active") return;
    for (const [key, member] of item.participants) if (matches(member.source)) this.dropMember(item, key, member, reason);
    if (!item.webLiveInput) {
      if (!item.participants.size) return this.end(item.controlSessionId, reason);
      item.source = item.participants.values().next().value.source;
    }
    this.publishParticipants();
  }
  touch(item) { item.lastActivityMono = this.now(); item.lastActivityAt = new Date().toISOString(); }
  renewWebDesktop(item) {
    clearTimeout(item.browserLease);
    item.browserLease = setTimeout(() => {
      if (this.session !== item || item.state !== "active") return;
      void this.end(item.controlSessionId, "browser-disconnected").catch(error => {
        item.state = "uncertain";
        this.notifyControl();
        this.native.emit?.("diagnostic", { code: error.code, message: error.message });
      });
    }, 20000);
    item.browserLease.unref?.();
  }
  nativeEnded(event) {
    const member = this.memberById(event.controlSessionId);
    if (member) {
      void this.leaveAgents(source => source === member.source, event.reason ?? "user-exit").catch(error => this.native.emit?.("diagnostic", error));
      return;
    }
    if (this.session?.controlSessionId !== event.controlSessionId || this.session.state === "ended") return;
    this.closeDesktopVideo();
    clearTimeout(this.session.browserLease);
    this.session.state = "ended"; this.session.reason = event.reason ?? "user-exit";
    for (const [key, member] of this.session.participants ?? []) this.dropMember(this.session, key, member, this.session.reason);
    this.cancelControlInputs(event.controlSessionId);
    this.endedSessions.set(event.controlSessionId, { ...this.session }); this.notifyControl();
  }
  cancelControlInputs(id) {
    for (const requestId of this.inflight.keys()) {
      const entry = this.receipts.get(requestId);
      if (entry && (entry.controlSessionId ?? entry.sharedControlSessionId) === id
        && ["submitted", "running"].includes(entry.state)) entry.cancelled = true;
    }
  }
  async end(id, reason = "requested") {
    const item = this.session;
    if (!item || item.controlSessionId !== id) return this.controlStatus(id);
    if (item.state === "ended" && (!this.native.child || this.native.stopping)) { this.session = null; return this.controlStatus(id); }
    this.cancelControlInputs(id);
    this.closeDesktopVideo();
    item.state = "ending"; this.notifyControl();
    const result = await this.native.request("control.end", { controlSessionId: id, reason });
    this.nativeEnded({ controlSessionId: id, reason });
    for (const layer of [...this.activeLayers.values()]) if (layer.controlSessionId === id) await this.clearLayer(layer.layerId);
    item.presentation = result.presentation ?? item.presentation;
    if (this.session === item) this.session = null; return this.controlStatus(id);
  }
  async beginControl(input, context, entry) {
    this.check("control.begin", context);
    if (this.session && this.session.state !== "ended") throw fault("COMPUTER_CONTROL_BUSY", "This target already has a control source.", { current: this.controlStatus() });
    const id = randomUUID(), settings = this.settings(context, "control.begin"); entry.controlSessionId = id;
    const source = this.presentationSource(context);
    const item = { controlSessionId: id, requestId: input.requestId, source: { ...this.source(context), ...(source.label ? { label: source.label } : {}) }, agentPresentationId: context.agentPresentationId, state: "starting", createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), lastActivityMono: this.now(), context, settingsSnapshot: settings };
    if (agentControl(context)) item.participants = new Map();
    this.session = item;
    const webDesktop = context.sourceId?.startsWith("webgui:");
    try { item.presentation = await this.native.request("control.begin", { requestId: input.requestId, controlSessionId: id, source, settings, owner: this.gamepadOwner(context),
      ...(webDesktop ? { webDesktop: true } : item.participants ? { inputMode: "shared" } : input.action === "input.perform" ? { inputMode: batchInputMode(input) } : {}) }, { beforeSend: () => { if (this.session !== item || item.state !== "starting" || entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original control intent ended before native admission."); this.check("control.begin", context); } }); }
    catch (error) { item.state = error.uncertain ? "uncertain" : "ended"; if (item.state === "ended") this.endedSessions.set(id, { ...item }); throw error; }
    if (item.state === "ended" || entry.cancelled || this.session !== item) return this.controlStatus(id);
    if (item.presentation?.state === "ended") this.nativeEnded({ controlSessionId: id, reason: item.presentation.reason });
    else {
      item.state = "active";
      if (webDesktop) {
        this.renewWebDesktop(item);
        if (item.presentation?.webLiveInput === true) {
          item.webLiveInput = true;
          if (typeof context.desktopInputGuard === "function") item.webInputChannel = true;
        }
      }
      const resolved = this.agentPresentations.get(item.agentPresentationId)?.value;
      if (resolved) item.source.label = resolved.label;
      this.touch(item);
    }
    return this.controlStatus(id);
  }
  async injectInput(input, context, entry, session, sharedWithBrowser = false) {
    const verify = () => {
      this.check(input.action, context);
      if (sharedWithBrowser) {
        if (this.session !== session || session.state !== "active") {
          throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "The shared desktop closed before this batch could run.");
        }
      } else this.ownedSession(entry.controlSessionId, context);
    };
    verify();
    let captureIssue;
    if (input.captureAfter === true) {
      try { this.check("screen.capture", context); }
      catch (error) { captureIssue = { state: "unavailable", reason: error.message }; }
    }
    const inputMode = session.participants && agentControl(context) ? "shared" : batchInputMode(input);
    const webLiveInput = session.webLiveInput === true && input.webLiveInput === true;
    const useFrameScope = isComputerSourceReference(input.source) && input.captureSpec === undefined
      && Object.keys(computerCaptureFields).every(field => input[field] === undefined);
    const result = await this.native.request("input.execute", {
      requestId: input.requestId, controlSessionId: session.controlSessionId, actions: input.actions,
      source: input.source, captureSpec: useFrameScope ? undefined : normalizeComputerCaptureSpec(input),
      maxWidth: input.maxWidth, captureAfter: input.captureAfter === true && !captureIssue,
      ...(agentControl(context) && input.captureAfter === true && !captureIssue
        ? {agentSampling: feedbackMode(input), sampleControl: session.controlSessionId} : {}),
      instanceId: this.target(context), settings: this.settings(context, input.action), ...(inputMode === undefined ? {} : { inputMode }),
      ...(input.action === "input.perform" && input.source?.frameId && !context.sourceId?.startsWith("webgui:")
        ? { requireFreshSource: true } : {}),
      ...(webLiveInput ? { webLiveInput: true } : {}),
      ...(sharedWithBrowser ? { sharedWithBrowser: true } : {})
    }, { beforeSend: () => {
      verify();
      if (entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original input intent ended before native admission.");
    } });
    if (session.participants && agentControl(context) && input.captureAfter === true && !result.capture && !captureIssue && ["completed", "injected"].includes(result.state)) {
      captureIssue = { state: "unavailable", reason: "No frame returned by the executor." };
    }
    if (captureIssue) result.capture = captureIssue;
    if (entry.cancelled && result.capture) result.capture = { state: "cancelled" };
    entry.results = result.results ?? [];
    entry.completedActions = result.completedActions ?? entry.results.filter(item => item.state === "injected").length;
    entry.releaseState = result.releaseState;
    entry.returnState = result.returnState;
    if (result.state === "cancelled" || result.state === "yielded") entry.cancelled = true;
    if (entry.completedActions && !sharedWithBrowser) {
      this.touch(session);
      const member = this.memberById(entry.controlSessionId);
      if (member) { this.touch(member); this.scheduleIdle(member); this.publishParticipants(); }
    }
    if (session.participants && agentControl(context)) {
      result.controlSessionId = entry.controlSessionId;
      if (result.returnState) result.returnState.controlSessionId = entry.controlSessionId;
    }
    return { ...this.viewReceipt(entry), ...result, state: entry.cancelled ? "cancelled" : result.state };
  }
  async performInput(input, context, entry) {
    let result, cleanup;
    const cancel = () => { void this.execute({ action: "input.cancel", requestId: input.requestId }).catch(() => {}); };
    context.signal?.addEventListener("abort", cancel, { once: true });
    try {
      const browser = this.session;
      if (agentControl(context)) this.checkAutoEnter(context);
      if (browser?.state === "active" && browser.source.id.startsWith("webgui:") && batchInputMode(input) === "shared"
        && (!browser.webLiveInput || browser.presentation?.sharedWebInput === true)) {
        entry.sharedControlSessionId = browser.controlSessionId;
        result = await this.injectInput(input, context, entry, browser, true);
      } else {
        const opened = agentControl(context) ? this.ownedSession(entry.controlSessionId, context) : await this.beginControl(input, context, entry);
        result = opened.state !== "active" || entry.cancelled
          ? { ...this.viewReceipt(entry), state: "cancelled", reason: opened.reason }
          : await this.injectInput(input, context, entry, this.ownedSession(opened.controlSessionId, context));
      }
      // Settle the batch before releasing transient non-Agent input.
      entry.state = result.state ?? "completed";
    } finally {
      context.signal?.removeEventListener("abort", cancel);
      if (entry.controlSessionId && agentControl(context)) {
        cleanup = { state: this.controlStatus(entry.controlSessionId).state };
      } else if (entry.controlSessionId) {
        try {
          const status = this.controlStatus(entry.controlSessionId);
          const ended = status.state === "ended" ? status : await this.end(entry.controlSessionId, "input-performed");
          cleanup = { state: ended.state, reason: ended.reason };
          if (ended.state === "ended") {
            if (this.session?.controlSessionId === entry.controlSessionId) this.session = null;
            this.endedSessions.delete(entry.controlSessionId);
          }
        } catch (error) {
          cleanup = { state: "uncertain", reason: error.message };
          entry.cleanupError = error.message;
        }
      }
    }
    return { ...result, controlCleanup: cleanup };
  }
  async capture(input, context = {}, agentSampling) {
    const action = input.action === "screen.capture.background" ? input.action : "screen.capture";
    this.check(action, context);
    const normalized = normalizeComputerCaptureSpec(input);
    const captureSpec = input.captureSpec !== undefined || hasCaptureSelector(input) || normalized.layoutRevision !== undefined ? normalized : undefined;
    const { desktopVideoOffer, desktopVideoMetadata, desktopPreviousFrameHash, desktopStream, desktopImageFormat, ...captureInput } = input;
    const desktopJpeg = desktopImageFormat === "jpeg" && action === "screen.capture"
      && context.sourceId?.startsWith("webgui:") === true && ["virtual", "display"].includes(normalized.scope);
    const video = this.desktopVideo;
    const ownsVideo = () => action === "screen.capture" && this.session?.state === "active"
      && this.session.controlSessionId === input.controlSessionId && this.session.source.id === this.source(context).id
      && context.sourceId?.startsWith("webgui:") && this.session.webLiveInput;
    const metadataOnly = desktopVideoMetadata === true && !desktopVideoOffer && video?.ready && ownsVideo();
    if (metadataOnly) {
      this.ownedSession(input.controlSessionId, context);
      this.renewDesktopVideo();
    }
    // Only the WebGUI device list requests this bounded whole-desktop thumbnail.
    // A normal screenshot, even one with the same width, still announces its viewer.
    const cardPreview = context.sourceId?.startsWith("webgui:device-card:") === true
      && input.action === "screen.capture" && input.maxWidth === 320 && Object.keys(input).length === 2;
    const readCapture = (omitImage = false) => this.native.request(action, {
      ...captureInput, captureSpec, maxWidth: input.maxWidth, action: undefined, desktopVideoMetadataOnly: omitImage,
      desktopJpeg,
      agentSampling, sampleControl: agentSampling ? this.session?.controlSessionId : undefined,
      instanceId: this.target(context), settings: this.settings(context, action),
      observerLabel: this.source(context).label, observerOwner: this.gamepadOwner(context), inlineObservation: cardPreview || context.operationInput?.action === "input.perform"
    });
    if (desktopStream) {
      if (process.platform === "darwin") throw fault("COMPUTER_DESKTOP_STREAM_UNAVAILABLE", "Use JPEG frames for this Mac desktop.");
      const agentViewer = agentControl(context) && this.session?.participants?.has(this.gamepadOwner(context));
      if ((!ownsVideo() && !agentViewer) || !["virtual", "display"].includes(normalized.scope)) {
        throw fault("COMPUTER_DESKTOP_STREAM_OWNER_REQUIRED", "Join the active desktop control session before starting video.");
      }
      if (agentViewer) {
        if (!this.memberById(input.controlSessionId)) throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "Use your controlSessionId.");
        this.ownedSession(input.controlSessionId, context);
        this.check("input.execute", context);
        if (video && video.participant !== this.gamepadOwner(context)) throw fault("COMPUTER_CONTROL_BUSY", "Another participant is already streaming this desktop.");
      }
      return this.desktopStreamCommand(desktopStream, input.controlSessionId, normalized, readCapture, context);
    }
    let result = await readCapture(Boolean(metadataOnly));
    context.guard?.();
    if (metadataOnly && result.data === "" && (this.desktopVideo !== video || !ownsVideo()
      || video.key !== desktopVideoGeometry(normalized, result))) {
      if (this.desktopVideo === video) this.closeDesktopVideo();
      result = await readCapture();
      context.guard?.();
    }
    if (action === "screen.capture" && input.controlSessionId && input.background !== true && this.session?.controlSessionId === input.controlSessionId && this.session.source.id === this.source(context).id) {
      this.touch(this.session); await this.native.request("control.activity", { controlSessionId: input.controlSessionId });
    }
    if (action === "screen.capture" && this.session?.state === "active" && this.session.source.id === this.source(context).id
      && context.sourceId?.startsWith("webgui:") && this.session.webLiveInput && (this.desktopVideo || desktopVideoOffer)) {
      const owner = this.ownedSession(this.session.controlSessionId, context);
      const { width, height, source, rawBounds } = result;
      const key = desktopVideoGeometry(normalized, result);
      if (this.desktopVideo && (input.controlSessionId !== owner.controlSessionId || desktopVideoOffer
        || (this.desktopVideo.key !== undefined && this.desktopVideo.key !== key))) this.closeDesktopVideo();
      if (process.platform !== "darwin" && desktopVideoOffer && input.controlSessionId === owner.controlSessionId && validDesktopOffer(desktopVideoOffer)
        && source?.kind === "desktop" && rawBounds && ["virtual", "display"].includes(normalized.scope)) {
        const abort = new AbortController();
        const stream = { key, abort, owner, layoutEpoch: result.desktopLayoutEpoch };
        this.desktopVideo = stream;
        this.renewDesktopVideo();
        try {
          const displays = await this.native.request("displays.list", { desktopLayoutEpoch: true });
          this.assertDesktopMediaLayout(owner, result, displays);
          const single = displays.displays?.length === 1 && displays.displays[0].nativeBounds;
          const singleDisplay = !!single && ["x", "y", "width", "height"].every(field => single[field] === rawBounds[field]);
          let inputChannelBound = false;
          const inputGuard = () => {
            context.guard?.();
            context.desktopInputGuard?.();
            abort.signal.throwIfAborted();
            if (this.desktopVideo?.abort !== abort || this.session !== owner) {
              throw fault("COMPUTER_SOURCE_CLOSED", "The original desktop input stream has ended.");
            }
          };
          const mediaSent = () => this.noteDesktopMedia(stream, owner, context);
          const answer = await this.startVideo(desktopVideoOffer, { bounds: rawBounds, width, height, singleDisplay }, abort.signal, mediaSent, channel => {
            if (!owner.webInputChannel || inputChannelBound) { channel.close(); return; }
            inputChannelBound = bindDesktopInputChannel(channel, owner.controlSessionId, abort.signal,
              command => this.execute(command, { ...context, guard: inputGuard, signal: abort.signal, desktopInputPeer: true }));
          });
          const inputSource = await this.bindDesktopMediaSource(stream, result, context);
          this.check(action, context);
          this.ownedSession(owner.controlSessionId, context);
          abort.signal.throwIfAborted();
          stream.ready = true;
          result.desktopVideoAnswer = answer;
          result.desktopVideoMetadataSupported = true;
          if (inputSource) {
            stream.inputSource = inputSource;
            result.desktopVideoInputSource = inputSource;
          }
        } catch {
          if (this.desktopVideo?.abort === abort) this.closeDesktopVideo();
          this.check(action, context);
        }
      }
      if (!metadataOnly || this.desktopVideo !== video) this.renewDesktopVideo();
      if (desktopVideoMetadata === true && !desktopVideoOffer && this.desktopVideo && !this.desktopVideo.abort.signal.aborted) {
        return { ...result, data: "", desktopVideoMetadata: true };
      }
    }
    if (action === "screen.capture" && context.sourceId?.startsWith("webgui:") && this.session?.state === "active"
      && this.session.source.id === this.source(context).id && this.session.webLiveInput
      && ["virtual", "display"].includes(normalized.scope) && typeof result.data === "string" && result.data) {
      const desktopFrameHash = createHash("sha256").update(result.data).digest("hex");
      if (desktopFrameHash === desktopPreviousFrameHash) {
        return { ...result, desktopFrameHash, desktopFrameUnchanged: true, data: "" };
      }
      return { ...result, desktopFrameHash };
    }
    return result;
  }

  async desktopStreamCommand(command, controlSessionId, spec, readCapture, context) {
    const { streamId, action } = command;
    const current = this.desktopVideo;
    const matches = current?.stream?.id === streamId && current.stream.controlSessionId === controlSessionId;
    if (action === "close") {
      if (matches) this.closeDesktopVideo();
      return { state: "closed", streamId };
    }
    if (action === "open" && !matches) {
      this.closeDesktopVideo();
      const owner = this.ownedSession(controlSessionId, context);
      const video = { abort: new AbortController(), owner, participant: agentControl(context) ? this.gamepadOwner(context) : undefined, ready: false, stream: { id: streamId, controlSessionId, sequence: 0 } };
      this.desktopVideo = video;
      this.renewDesktopVideo();
      video.stream.open = (async () => {
        try {
          const capture = await readCapture(true);
          const { width, height, source, rawBounds } = capture;
          if (source?.kind !== "desktop" || !rawBounds) throw fault("COMPUTER_DESKTOP_STREAM_UNAVAILABLE", "No desktop capture source is available.");
          const displays = await this.native.request("displays.list", { desktopLayoutEpoch: true });
          this.assertDesktopMediaLayout(owner, capture, displays);
          video.layoutEpoch = capture.desktopLayoutEpoch;
          context.guard?.(); this.ownedSession(controlSessionId, context); video.abort.signal.throwIfAborted();
          const single = displays.displays?.length === 1 && displays.displays[0].nativeBounds;
          const singleDisplay = !!single && ["x", "y", "width", "height"].every(field => single[field] === rawBounds[field]);
          video.stream.reader = await this.startMp4({ bounds: rawBounds, width, height, singleDisplay }, command.fps, video.abort.signal);
          const inputSource = video.participant ? undefined : await this.bindDesktopMediaSource(video, capture, context);
          context.guard?.(); this.ownedSession(controlSessionId, context); video.abort.signal.throwIfAborted();
          video.key = desktopVideoGeometry(spec, capture);
          video.ready = true;
          return { state: "streaming", streamId, mimeType: "video/mp4",
            source: inputSource ? { ...source, desktopVideoInputSource: inputSource } : source, width, height };
        } catch (error) {
          if (this.desktopVideo === video) this.closeDesktopVideo();
          throw error;
        }
      })();
      return video.stream.open;
    }
    if (!matches) throw fault("COMPUTER_DESKTOP_STREAM_NOT_OPEN", "The original desktop stream has ended.");
    const stream = current.stream;
    const opened = await stream.open;
    context.guard?.(); const owner = this.ownedSession(controlSessionId, context); current.abort.signal.throwIfAborted();
    if (action === "open") return opened;
    const { sequence } = command;
    if (stream.last?.sequence === sequence) return stream.last;
    if (action !== "read" || sequence !== stream.sequence || stream.last?.eof) {
      throw fault("COMPUTER_DESKTOP_STREAM_SEQUENCE", "Read the next sequence or retry the last accepted sequence.");
    }
    stream.pending ??= (async () => {
      try {
        const bytes = await stream.reader.read();
        current.abort.signal.throwIfAborted();
        stream.last = { state: "chunk", streamId, sequence, data: bytes?.toString("base64") ?? "", eof: bytes === null };
        stream.sequence++;
        return stream.last;
      } catch (error) {
        if (this.desktopVideo === current) this.closeDesktopVideo();
        throw error;
      } finally { stream.pending = undefined; }
    })();
    const result = await stream.pending;
    context.guard?.(); this.ownedSession(controlSessionId, context); current.abort.signal.throwIfAborted();
    if (result.data) this.noteDesktopMedia(current, owner, context);
    current.abort.signal.throwIfAborted();
    return result;
  }
  async bindDesktopMediaSource(video, capture, context) {
    if (!Number.isSafeInteger(capture.desktopLayoutEpoch)) return;
    const signal = video.abort.signal;
    const owner = video.owner;
    const verify = () => {
      this.check("screen.capture", context);
      this.check("input.execute", context);
      context.desktopInputGuard?.();
      signal.throwIfAborted();
      if (this.desktopVideo !== video || this.ownedSession(owner.controlSessionId, context) !== owner) {
        throw fault("COMPUTER_SOURCE_CLOSED", "The original desktop stream has ended.");
      }
    };
    try {
      verify();
      const capabilities = this.native.capabilities ?? await this.native.request("capabilities", {}, { signal, beforeSend: verify });
      if (capabilities?.desktopCoordinateSourceVersion !== 1) return;
      verify();
      const id = video.coordinateId = randomUUID();
      const bound = await this.native.request("desktop.source.bind", {
        controlSessionId: owner.controlSessionId, desktopCoordinateId: id, desktopLayoutEpoch: capture.desktopLayoutEpoch,
        source: capture.source, instanceId: this.target(context),
      }, { signal, beforeSend: verify });
      verify();
      if (bound?.state === "bound" && bound.source?.desktopCoordinateId === id) return bound.source;
    } catch {
      // The legacy screenshot coordinate path is available until negotiation succeeds.
    }
  }
  assertDesktopMediaLayout(owner, capture, displays) {
    const epoch = capture.desktopLayoutEpoch;
    const change = this.desktopLayoutChange;
    if (displays.layoutRevision !== capture.source?.layoutRevision || displays.desktopLayoutEpoch !== epoch ||
        (change?.owner === owner && change.epoch > epoch)) {
      throw fault("COMPUTER_DESKTOP_STREAM_UNAVAILABLE", "Desktop layout changed.");
    }
  }
  desktopLayoutChanged(event) {
    const owner = this.session, epoch = event?.desktopLayoutEpoch;
    if (!(owner?.webLiveInput || this.desktopVideo?.participant && owner) || owner.state !== "active" || event?.controlSessionId !== owner.controlSessionId ||
        !Number.isSafeInteger(epoch) || epoch < 0) return;
    const change = this.desktopLayoutChange;
    if (change?.owner === owner && change.epoch >= epoch) return;
    this.desktopLayoutChange = { owner, epoch };
    if (this.desktopVideo?.owner === owner && this.desktopVideo.layoutEpoch < epoch) this.closeDesktopVideo();
    this.notifyItem(this.desktopLayoutChange, [epoch]);
  }
  noteDesktopMedia(video, owner, originalContext) {
    const current = () => this.desktopVideo === video && this.session === owner && owner.state === "active" && !video.abort.signal.aborted;
    if (!video.ready || !current()) return;
    const now = this.now();
    if (now - (video.lastMediaActivityAt ?? -Infinity) < desktopMediaActivityIntervalMs) return;
    const signal = video.abort.signal;
    // A negotiated producer outlives the capture request, while the original
    // connection, owner and current policy remain required.
    const context = { ...originalContext, signal };
    const verify = () => {
      this.check("screen.capture", context);
      this.check("input.execute", context);
      context.desktopInputGuard?.();
      if (!current()) throw fault("COMPUTER_SOURCE_CLOSED", "The original desktop stream has ended.");
      this.ownedSession(owner.controlSessionId, context);
    };
    const close = () => { if (this.desktopVideo === video) this.closeDesktopVideo(); };
    try { verify(); }
    catch { close(); return; }
    video.lastMediaActivityAt = now;
    this.renewDesktopVideo();
    if (video.participant) return; // Passive viewing never extends an Agent control session.
    this.renewWebDesktop(owner);
    // Compatibility snapshots already touch the same native lease. Renew it
    // here only when a stream has no recent capture or input activity.
    if (video.nativeActivity || now - (owner.lastActivityMono ?? -Infinity) < desktopMediaActivityIntervalMs) return;
    video.nativeActivity = this.native.request("control.activity", { controlSessionId: owner.controlSessionId },
      { signal, beforeSend: verify }).then(result => {
        if (result?.state !== "active") close();
        else if (current()) this.touch(owner);
      }, close).finally(() => { video.nativeActivity = undefined; });
  }
  renewDesktopVideo() {
    const video = this.desktopVideo;
    if (!video) return;
    clearTimeout(video.timer);
    // The media and control paths are independent. A slow coordinate poll must
    // not tear down working video while the original control session is active.
    video.timer = setTimeout(() => this.closeDesktopVideo(), 25000);
    video.timer.unref();
  }
  closeDesktopVideo() {
    const video = this.desktopVideo;
    if (!video) return;
    this.desktopVideo = undefined;
    clearTimeout(video.timer);
    video.abort.abort();
    if (video.coordinateId && this.native.child) {
      void this.native.request("desktop.source.release", {
        controlSessionId: video.owner.controlSessionId, desktopCoordinateId: video.coordinateId,
      }).catch(() => { /* Native session end and layout changes also release the original grant. */ });
    }
  }
  async waitForScreen(input, context) {
    this.check("screen.wait", context);
    const result = await this.native.request("screen.wait", {
      source: input.source, waitMs: input.waitMs, condition: input.condition, instanceId: this.target(context),
      settings: this.settings(context, "screen.wait"), observerLabel: this.source(context).label,
      observerOwner: this.gamepadOwner(context), inlineObservation: context.operationInput?.action === "input.perform"
    }, { signal: context.signal, beforeSend: () => this.check("screen.wait", context) });
    this.check("screen.wait", context);
    return result;
  }
  async captureAfterChange(result, observation, context, sharedWithBrowser) {
    const inputReleased = result.controlCleanup?.state === "ended" || (sharedWithBrowser && result.releaseState === "released");
    if (!["injected", "completed"].includes(result.state) || !inputReleased) {
      return { ...result, capture: { state: "unavailable", reason: "input-or-cleanup-incomplete" } };
    }
    try {
      const { state, capture } = await this.waitForScreen(observation, context);
      return { ...result, capture: capture ? (state === "matched" ? { ...capture, state } : capture) : { state } };
    } catch (error) {
      const capture = context.signal?.aborted ? { state: "cancelled" } : { state: "unavailable", reason: error.message };
      return { ...result, capture };
    }
  }
  async recoverStaleInputSource(result, context, sharedWithBrowser) {
    const { observationScope, ...receipt } = result;
    const released = receipt.controlCleanup?.state === "ended" || (sharedWithBrowser && receipt.releaseState === "released");
    if (!observationScope || !released || context.signal?.aborted) {
      return { ...receipt, capture: { state: "unavailable", reason: "Observe the target again before sending new input." } };
    }
    try {
      return { ...receipt, capture: await this.capture({ action: "screen.capture", captureSpec: observationScope }, context) };
    } catch (error) {
      return { ...receipt, capture: { state: "unavailable", reason: error.message } };
    }
  }
  gamepadOwner(context) {
    const source = this.source(context);
    return hash({ source: source.id, task: source.taskId, connection: source.connectionId });
  }
  async detachedInput(input, context, entry) {
    const action = input.action;
    if (action === "input.background" && (!Array.isArray(input.actions) || !input.actions.length ||
      input.actions.length > (this.settings(context, action).input?.maxActions ?? 128))) {
      throw fault("COMPUTER_INPUT_BATCH_INVALID", "Background actions exceed the configured batch limit.");
    }
    entry.state = "running";
    let agentFeedback, captureIssue;
    if (agentControl(context) && input.captureAfter !== false) {
      const background = action === "input.background";
      const observe = background ? "screen.capture.background" : "screen.capture";
      try {
        this.check(observe, context);
        agentFeedback = { action: observe, instanceId: this.target(context), settings: this.settings(context, observe),
          agentSampling: feedbackMode(input), sampleControl: this.session.controlSessionId,
          ...(background ? { windowId: input.windowId, pid: input.pid } : {}) };
      } catch (error) { captureIssue = { state: "unavailable", reason: error.message }; }
    }
    const result = await this.native.request(action, { ...input, agentFeedback, owner: this.gamepadOwner(context), source: this.presentationSource(context),
      instanceId: this.target(context), settings: this.settings(context, action) }, { signal: context.signal, beforeSend: () => {
      this.check(action, context);
      if (entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original input intent ended before native admission.");
      if (action === "input.gamepad" && !this.gamepadContext) this.gamepadContext = context;
    } });
    if (action === "input.gamepad" && result.connected && result.state !== "busy") this.gamepadContext = context;
    return captureIssue ? { ...result, capture: captureIssue } : result;
  }
  async withOperationRecording(input, context, entry, run) {
    if (agentControl(context)) {
      if (input.action === "input.execute") {
        if (!this.memberById(input.controlSessionId)) throw fault("COMPUTER_CONTROL_NOT_ACTIVE", "Use the current Agent control session.");
        this.ownedSession(input.controlSessionId, context);
      }
      await this.joinAgent(input, context, entry);
    }
    if (!this.startRecording) return run();
    const member = this.memberById(entry.controlSessionId);
    if (member?.recording?.current && !member.recording.current(input)) {
      member.recording.release();
      member.recording = undefined;
    }
    const capture = (input.recordingGroupId ? undefined : member?.recording) ?? await this.startRecording(input, this.source(context).label).catch(() => undefined);
    if (member && this.memberById(entry.controlSessionId) === member && !input.recordingGroupId && capture?.evidence?.coverage !== "unavailable")
      member.recording = capture;
    entry.recording = { ...(capture?.evidence ?? { coverage: "unavailable" }), operationStartedAt: Date.now() };
    try {
      this.check(input.action, context);
      if (entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original input intent ended before native admission.");
      const result = await run();
      entry.recording.operationEndedAt = Date.now();
      return { ...result, recording: entry.recording };
    } finally {
      entry.recording.operationEndedAt ??= Date.now();
      if (!member || member.recording !== capture) capture?.release();
    }
  }
  async closeOwnedGamepad(context) {
    const owner = this.gamepadOwner(context);
    const result = await this.native.request("input.gamepad.close", { owner });
    if (this.gamepadContext && this.gamepadOwner(this.gamepadContext) === owner) this.gamepadContext = undefined;
    return result;
  }
  async withCapture(result, input, context) {
    if (!input.captureAfter) return result;
    const captureInput = { ...(input.source ?? {}), source: input.source, controlSessionId: result.controlSessionId };
    for (const field of ["scope", "displayId", "layoutRevision", "region", "windowId", "pid", "captureSpec", "maxWidth"]) {
      if (input[field] !== undefined) captureInput[field] = input[field];
    }
    try { return { ...result, capture: await this.capture(captureInput, context, agentControl(context) ? (input.action === "control.begin" ? "initial" : feedbackMode(input)) : undefined) }; }
    catch (error) { return { ...result, capture: { state: "unavailable", reason: error.message } }; }
  }
  async clearLayer(id, expected) {
    let layer = this.layers.get(id);
    if (expected && (layer !== expected.layer || layer?.version !== expected.version)) return { layerId: id, state: "superseded" };
    if (layer?.state === "cleared") return { layerId: id, version: layer.version, state: "cleared" };
    if (!layer) { layer = { layerId: id, version: 1, state: "cleared" }; this.layers.set(id, layer); return { layerId: id, version: 1, state: "cleared" }; }
    if (layer.state === "cleared") return { layerId: id, version: layer.version, state: "cleared" };
    const trackingId = layer.trackingId;
    layer.version++; layer.state = "clearing"; clearTimeout(layer.timer);
    const version = layer.version;
    try {
      if (trackingId) { const stopped = await this.native.request("annotation.track.stop", { trackingId, clear: true });
        const tracker = this.trackers.get(trackingId); if (tracker) { Object.assign(tracker, stopped, { stopped: stopped.state === "stopped" || stopped.state === "absent" }); this.notifyTracker(tracker); } }
      await this.native.request("annotation.clear", { layerId: id, version });
      if (this.layers.get(id) === layer && layer.version === version) { layer.state = "cleared"; delete layer.objects; delete layer.canvas; }
      this.notifyLayer(layer); return { layerId: id, version, state: "cleared" };
    } catch (error) { if (this.layers.get(id) === layer && layer.version === version) { layer.state = "uncertain"; this.notifyLayer(layer); } throw error; }
  }
  setLayerExpiry(layer, duration) {
    clearTimeout(layer.timer);
    layer.expiresAt = duration === null ? null : new Date(Date.now() + duration).toISOString();
    if (duration !== null) {
      layer.timer = setTimeout(() => {
        void this.clearLayer(layer.layerId).catch(error => this.onChange({ code: error.code, message: error.message }));
      }, duration);
      layer.timer.unref?.();
    }
  }
  async execute(input, context = {}) {
    context = {...context};

    if (agentControl(context) && ["control.begin", "input.perform", "input.execute"].includes(input.action) && input.captureAfter === undefined)
      input = { ...input, captureAfter: true };
    context.operationInput=input;

    const acceptedIntent = computerActionDefinition(input.action)?.receipt === true;
    if (acceptedIntent) { context.signal?.throwIfAborted(); context.guard?.(); }
    else this.check(input.action, context);
    if (this.desktopChanging && this.desktopRetirement && recovery(input.action) && !input.action.endsWith(".status")) {
      // This owner already sent EOF to the old worker; join that cleanup rather
      // than starting the replacement worker to cancel an old request.
      await this.desktopRetirement;
      context.signal?.throwIfAborted(); context.guard?.();
    }
    const initialLayerVersion = this.layers.get(input.layerId)?.version ?? 0;
    if (!context.desktopInputPeer && ["screen.capture", "control.status", "input.execute"].includes(input.action) && context.sourceId?.startsWith("webgui:")
      && this.session?.state === "active" && this.session.source.id === context.sourceId) this.renewWebDesktop(this.session);
    if (input.action === "displays.list") return this.native.request("displays.list", { instanceId: this.target(context) });
    if (input.action === "control.status") return this.controlStatus(input.controlSessionId, context);
    if (input.action === "control.end") {
      const id = input.controlSessionId ?? (agentControl(context)
        ? this.session?.participants?.get(this.gamepadOwner(context))?.controlSessionId
        : this.session?.controlSessionId);
      if (!id) return { state: "absent" };
      if (context.sourceId?.startsWith("webgui:") && this.session?.controlSessionId === id && this.session?.source.id !== context.sourceId) {
        throw fault("COMPUTER_SOURCE_MISMATCH", "This browser did not open the selected control session.");
      }
      const member = this.memberById(id);
      if (member) {
        if (agentControl(context)) this.ownedSession(id, context);
        await this.leaveAgents(source => source === member.source, agentControl(context) ? "requested" : "user-exit");
        return this.controlStatus(id);
      }
      if (this.session?.participants && agentControl(context)) return this.controlStatus(id);
      return this.end(id, "requested");
    }
    if (input.action === "input.status") return this.viewReceipt(await this.receipt(input.requestId));
    if (input.action === "input.gamepad.status") return this.native.request(input.action, { owner: this.gamepadOwner(context) });
    if (input.action === "input.gamepad.close") return this.closeOwnedGamepad(context);
    if (input.action === "input.cancel") {
      const entry = await this.receipt(input.requestId); if (!entry) return { requestId: input.requestId, state: "absent" };
      if (entry.action === "input.perform" && !["submitted", "running"].includes(entry.state)) return this.viewReceipt(entry);
      entry.cancelled = true; this.notifyItem(entry, [entry.state, true]);
      if (detachedActions.has(entry.action)) {
        if (entry.state === "running") await this.native.request("input.detached.cancel", { requestId: input.requestId });
        return this.viewReceipt(entry);
      }
      const controlSessionId = entry.controlSessionId ?? entry.sharedControlSessionId;
      if (entry.action === "input.perform" && !controlSessionId) return this.viewReceipt(entry);
      if (controlSessionId && this.endedSessions.has(controlSessionId)) { await this.save(entry); return this.viewReceipt(entry); }
      await this.native.request("input.cancel", { requestId: input.requestId, controlSessionId: this.memberById(controlSessionId) ? this.session.controlSessionId : controlSessionId });
      return this.viewReceipt(entry);
    }
    if (input.action === "annotation.status") {
      const layers = [...this.activeLayers.values()].map(({ timer, sourceId, ...layer }) => clone(layer));
      return input.layerId ? layers.find(layer => layer.layerId === input.layerId) ?? { layerId: input.layerId, state: "absent" } : { state: "ready", layers };
    }
    if (input.action === "annotation.clear") return input.layerId ? this.clearLayer(input.layerId) : { state: "cleared", layers: await Promise.all([...this.activeLayers.keys()].map(id => this.clearLayer(id))) };
    if (input.action === "annotation.track.status") return clone(this.trackers.get(input.trackingId) ?? { trackingId: input.trackingId, state: "absent" });
    if (input.action === "annotation.track.stop") {
      const item = this.trackers.get(input.trackingId); if (!item) return { trackingId: input.trackingId, state: "absent" };
      if (item.stopped || item.state === "stopped") return clone(item);
      const result = await this.native.request(input.action, { trackingId: input.trackingId }); Object.assign(item, result); this.notifyTracker(item); return clone(item);
    }
    if (input.action === "annotation.update") {
      const layer = this.layers.get(input.layerId);
      if (!layer || layer.state === "cleared" || layer.state === "clearing" || layer.version !== input.expectedVersion) throw fault("COMPUTER_LAYER_CHANGED", "Read the current layer version; a cleared or newer layer cannot be overwritten.");
      const version = layer.version + 1;
      if (layer.trackingId && input.canvas !== undefined) {
        throw fault("COMPUTER_LAYER_CHANGED", "Replace the tracking request to change its attached canvas.");
      }
      const objects = input.objects === undefined ? clone(layer.objects) : resolveAnnotationShapes(input.objects, this.settings(context, input.action).annotation?.style);
      const source = clone(input.source ?? layer.source);
      const { canvas, nativeCanvas } = layer.trackingId ? { canvas: layer.canvas } : prepareAnnotationCanvas(input.canvas === undefined ? layer.canvas : input.canvas);
      layer.version = version;
      try {
        verifyAnnotationPresentation(await this.native.request(input.action, { ...input, canvas: nativeCanvas, objects, source, version, instanceId: this.target(context) }));
      } catch (error) {
        if (layer.version === version) {
          if (error.uncertain) { layer.state = "uncertain"; this.notifyLayer(layer); }
          else layer.version = input.expectedVersion;
        }
        throw error;
      }
      if (this.layers.get(layer.layerId) !== layer || layer.version !== version || layer.state === "clearing" || layer.state === "cleared") return { layerId: layer.layerId, version: layer.version, state: "cleared" };
      Object.assign(layer, { objects, source, canvas, state: "visible" });
      if (input.durationMs !== undefined) this.setLayerExpiry(layer, input.durationMs);
      this.notifyLayer(layer); return this.execute({ action: "annotation.status", layerId: layer.layerId }, context);
    }
    this.trackAgentPresentation(context);
    return this.once(input, context, async entry => {
      if (detachedActions.has(input.action)) {
        const run = async () => {
          if (!agentControl(context)) return this.detachedInput(input, context, entry);
          this.checkAutoEnter(context);
          const item = this.session?.webLiveInput ? this.session : this.ownedSession(entry.controlSessionId, context);
          const result = await this.detachedInput(input, context, entry);
          if (item !== this.session || item.state !== "active" || entry.cancelled)
            return { ...result, controlSessionId: entry.controlSessionId, capture: { state: "cancelled" } };
          this.touch(item);
          void this.native.request("control.activity", { controlSessionId: item.controlSessionId }).catch(() => {});
          if (!result.capture && input.captureAfter !== false) result.capture = { state: "unavailable", reason: "No frame returned by the executor." };
          return { ...result, controlSessionId: entry.controlSessionId };
        };
        if (!agentControl(context)) return this.withOperationRecording(input, context, entry, run);
        const work = this.inputQueue.then(() => this.withOperationRecording(input, context, entry, run));
        this.inputQueue = work.catch(() => {});
        return work;
      }
      if (input.action === "control.begin") {
        let opening;
        if (agentControl(context)) {
          opening = this.inputQueue.then(async () => {
            await this.joinAgent(input, context, entry);
            return { ...this.controlStatus(entry.controlSessionId), requestId: input.requestId };
          });
          this.inputQueue = opening.catch(() => {});
        } else if (context.sourceId?.startsWith("webgui:")) {
          // An existing Agent batch finishes in the same order as other foreground input.
          opening = this.inputQueue.then(() => this.beginControl(input, context, entry));
          this.inputQueue = opening.catch(() => {});
        } else opening = this.beginControl(input, context, entry);
        const opened = await opening;
        return opened.state === "active" ? this.withCapture(opened, input, context) : opened;
      }
      if (input.action === "input.execute" || input.action === "input.perform") {
        if (agentControl(context) && input.action === "input.execute") this.checkAutoEnter(context);
        const session = input.action === "input.execute" ? this.ownedSession(input.controlSessionId, context) : undefined;
        let observation;
        if (!session && input.captureAfter && typeof input.captureAfter === "object") {
          const { waitMs, source = input.source, condition } = input.captureAfter;
          if (!Number.isInteger(waitMs) || waitMs < 100 || waitMs > 5000 || !source?.frameId || !source?.imageItemId || !source?.kind) {
            throw fault("COMPUTER_CAPTURE_AFTER_INVALID", "Change-aware capture requires waitMs from 100 to 5000 and a complete screenshot source.");
          }
          if (source.instanceId && this.target(context) && source.instanceId !== this.target(context)) {
            throw fault("COMPUTER_SOURCE_MISMATCH", "The observation source belongs to another computer instance.");
          }
          observation = { source, waitMs, condition };
        }
        if (session) entry.controlSessionId = input.controlSessionId;
        if (input.source?.instanceId && this.target(context) && input.source.instanceId !== this.target(context)) throw fault("COMPUTER_SOURCE_MISMATCH", "The coordinate source belongs to another computer instance.");
        const maximum = this.settings(context, input.action).input?.maxActions ?? 128;
        if (!Array.isArray(input.actions) || !input.actions.length || input.actions.length > maximum) throw fault("COMPUTER_INPUT_BATCH_INVALID", `Input actions must contain 1..${maximum} entries.`);
        entry.completedActions = 0; entry.totalActions = input.actions.length; entry.results = []; entry.releaseState = "released";
        const queued = this.inputQueue.then(async () => {
          entry.state = "running";
          if (entry.cancelled) return { ...this.viewReceipt(entry), state: "cancelled" };
          return this.withOperationRecording(input, context, entry, () => session
            ? this.injectInput(input, context, entry, session) : this.performInput(input, context, entry));
        });
        this.inputQueue = queued.catch(() => {});
        if (session) return queued;
        return queued.then(result => {
          const sharedWithBrowser = Boolean(entry.sharedControlSessionId || result.controlCleanup?.state === "active");
          if (result.errorCode === "COMPUTER_INPUT_SOURCE_STALE") return this.recoverStaleInputSource(result, context, sharedWithBrowser);
          return observation ? this.captureAfterChange(result, observation, context, sharedWithBrowser) : result;
        });
      }
      if (input.action === "annotation.show") {
        const previous = this.layers.get(input.layerId);
        if ((previous?.version ?? 0) !== initialLayerVersion) return { layerId: input.layerId, version: previous?.version, state: "cleared" };
        if (previous && previous.state !== "cleared") throw fault("COMPUTER_LAYER_EXISTS", "Update the existing layer with its version.");
        const settings = this.settings(context, input.action);
        const duration = input.durationMs === undefined ? settings.annotation.staticDurationMs : input.durationMs;
        const objects = resolveAnnotationShapes(input.objects, settings.annotation?.style);
        const { canvas, nativeCanvas } = prepareAnnotationCanvas(input.canvas);
        const layer = { layerId: input.layerId, requestId: input.requestId, version: initialLayerVersion + 1, state: "submitted", connectionId: context.connectionId, taskId: context.taskId, sourceId: this.source(context).id, source: clone(input.source), objects, ...(canvas && { canvas }), controlSessionId: input.controlSessionId };
        this.layers.set(input.layerId, layer); this.activeLayers.set(input.layerId, layer);
        const version = layer.version;
        const receipt = await this.native.request(input.action, { ...input, canvas: nativeCanvas, objects, version, instanceId: this.target(context), durationMs: duration }, { beforeSend: () => { if (this.layers.get(input.layerId) !== layer || layer.version !== version || layer.state !== "submitted" || entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original annotation intent ended before native admission."); this.check("annotation.show", context); } });
        if (this.layers.get(input.layerId) !== layer || layer.version !== version || layer.state !== "submitted") {
          await this.native.request("annotation.clear", { layerId: input.layerId, version });
          return { layerId: input.layerId, version: layer.version, state: "cleared" };
        }
        verifyAnnotationPresentation(receipt);
        layer.state = "visible";
        this.setLayerExpiry(layer, duration);
        return this.execute({ action: "annotation.status", layerId: layer.layerId }, context);
      }
      if (input.action === "annotation.track.start") {
        const settings = this.settings(context, input.action), trackingId = randomUUID();
        const previous = this.layers.get(input.layerId);
        if ((previous?.version ?? 0) !== initialLayerVersion) return { trackingId, layerId: input.layerId, state: "stopped" };
        if (previous && previous.state !== "cleared") throw fault("COMPUTER_LAYER_EXISTS", "Clear or stop the original tracking layer before replacing it.");
        const targets = resolveAnnotationShapes(input.targets, settings.annotation?.style);
        const { canvas, nativeCanvas } = prepareAnnotationCanvas(input.canvas, targets);
        const layer = { layerId: input.layerId, requestId: input.requestId, version: initialLayerVersion + 1, state: "submitted", connectionId: context.connectionId, sourceId: this.source(context).id, source: clone(input.source), objects: [], ...(canvas && {canvas}), trackingId, taskId: context.taskId, expiresAt: input.expiresAt ?? null };
        this.layers.set(input.layerId, layer); this.activeLayers.set(input.layerId, layer); const version = layer.version;
        const result = await this.native.request(input.action, { ...input, canvas: nativeCanvas, targets, version, trackingId, instanceId: this.target(context), overrides: { backend: input.backend !== undefined, rateHz: input.rateHz !== undefined }, backend: input.backend ?? settings.annotation.backend, rateHz: input.rateHz ?? settings.annotation.rateHz, settings }, { beforeSend: () => { if (this.layers.get(input.layerId) !== layer || layer.version !== version || layer.state !== "submitted" || entry.cancelled) throw fault("COMPUTER_SOURCE_CLOSED", "The original tracking intent ended before native admission."); this.check("annotation.track.start", context); } });
        if (this.layers.get(input.layerId) !== layer || layer.version !== version || layer.state !== "submitted") {
          await this.native.request("annotation.track.stop", { trackingId, clear: true });
          await this.native.request("annotation.clear", { layerId: input.layerId, version });
          return { trackingId, layerId: input.layerId, state: "stopped" };
        }
        const item = { ...result, trackingId, layerId: input.layerId, connectionId: context.connectionId, sourceId: this.source(context).id, taskId: context.taskId };
        this.trackers.set(trackingId, item); layer.state = "visible"; layer.source = clone(result.source ?? input.source); layer.objects = clone(result.objects ?? []);
        if (canvas) layer.canvasBounds = clone(result.canvasBounds ?? null);
        return clone(item);
      }
      throw fault("COMPUTER_ACTION_UNSUPPORTED", "Read the current computer action contract.");
    });
  }
  async reconcile(context = {}) {
    const definition = context.getDefinition?.() ?? bootstrapDefinition;
    const raw = context.getSettings?.() ?? context.settings;
    const failures = [];
    const readPolicy = feature => {
      try { return definition.projectFeaturePolicy(raw, feature); }
      catch (error) { failures.push(error); return undefined; }
    };
    if (this.desktopVideo) {
      const observation = readPolicy("observation");
      if (!observation?.enabled || !observation.allowed) this.closeDesktopVideo();
    }
    const input = readPolicy("input");
    const annotation = readPolicy("annotation");
    if (input && (!input.enabled || !input.allowed)) {
      await this.end(this.session?.controlSessionId, "settings-disabled");
    }
    const disabledClaims = [];
    const detachedPolicies = new Map();
    for (const claim of this.inflight.values()) {
      if (!detachedActions.has(claim.action)) continue;
      if (!detachedPolicies.has(claim.action)) {
        const feature = definition.actionDefinition(claim.action)?.feature;
        detachedPolicies.set(claim.action, feature ? readPolicy(feature) : undefined);
      }
      const policy = detachedPolicies.get(claim.action);
      if (policy && (!policy.enabled || !policy.allowed)) disabledClaims.push(claim);
    }
    if (disabledClaims.length) await this.retireScope(null, [], disabledClaims, "settings-disabled");
    if (this.gamepadContext) {
      const gamepad = readPolicy("gamepad");
      if (gamepad && (!gamepad.enabled || !gamepad.allowed)) await this.closeOwnedGamepad(this.gamepadContext);
    }
    if (annotation && (!annotation.enabled || !annotation.allowed)) {
      await Promise.all([...this.activeLayers.keys()].map(id => this.clearLayer(id)));
    } else if (this.activeTrackers.size) {
      const observation = readPolicy("observation");
      let dynamicEnabled;
      try { dynamicEnabled = definition.selectPatch(raw, ["annotation.dynamicEnabled"]).annotation.dynamicEnabled; }
      catch (error) { failures.push(error); }
      if (observation && (!observation.enabled || !observation.allowed) || dynamicEnabled === false) {
        for (const item of [...this.activeTrackers.values()]) {
          if (item.state !== "stopped") await this.execute({ action: "annotation.track.stop", trackingId: item.trackingId }, context);
        }
      }
    }
    const actions = [];
    if (this.session?.state === "active") actions.push("control.begin");
    if (this.activeTrackers.size) actions.push("annotation.track.start");
    if (actions.length) {
      try {
        const paths = [...new Set(actions.flatMap(action => definition.actionDefinition(action)?.settingsPaths ?? []))];
        const patch = definition.selectPatch(raw, paths);
        await this.native.request("settings.patch", { patch });
        if (this.session?.state === "active") {
          this.session.settingsSnapshot = definition.normalizeForAction(raw, "control.begin");
          for (const member of this.session.participants?.values() ?? []) this.scheduleIdle(member);
          this.publishParticipants();
        }
      } catch (error) { failures.push(error); }
    }
    if (failures.length) {
      throw new AggregateError(failures, "Settings were saved and explicitly disabled resources were closed. Some active parameters could not be applied.");
    }
  }
  async endTask(taskId, sourceId) {
    if (!sourceId) return { state: "unknown", reason: "The original sourceId is needed to identify this task's resources without affecting another source." };
    if (this.session?.participants) await this.leaveAgents(source => source.taskId === taskId && source.id === sourceId, "task-ended");
    else if (this.session?.source.taskId === taskId && this.session.source.id === sourceId) await this.end(this.session.controlSessionId, "task-ended");
    const claims = [...this.inflight.values()].filter(claim => claim.taskId === taskId && claim.sourceId === sourceId
      && (detachedActions.has(claim.action) || ["control.begin", "input.execute", "input.perform"].includes(claim.action)));
    if (claims.length) await this.retireScope(null, [], claims, "task-ended");
    if (this.gamepadContext?.taskId === taskId && this.source(this.gamepadContext).id === sourceId) await this.closeOwnedGamepad(this.gamepadContext);
    for (const layer of [...this.activeLayers.values()]) if (layer.taskId === taskId && layer.sourceId === sourceId) await this.clearLayer(layer.layerId);
    return { state: "ended", taskId, sourceId };
  }
  async retireScope(session, layers, claims, reason) {
    for (const claim of claims) claim.cancelled = true;
    const selected = new Set(claims);
    const pendingCancellations = [];
    for (const [requestId, claim] of this.inflight) if (selected.has(claim)) {
      const entry = this.receipts.get(requestId);
      if (!entry) continue;
      entry.cancelled = true;
      if (entry.state === "running" && detachedActions.has(entry.action)) {
        pendingCancellations.push(this.native.request("input.detached.cancel", { requestId }));
      } else if (entry.state === "running" && (entry.sharedControlSessionId || entry.controlSessionId)) {
        pendingCancellations.push(this.native.request("input.cancel", { requestId, controlSessionId: entry.sharedControlSessionId ?? entry.controlSessionId }));
      }
    }
    const outcomes = await Promise.allSettled([
      ...(session ? [this.end(session.controlSessionId, reason)] : []),
      ...layers.map(original => this.clearLayer(original.id, original)),
      ...pendingCancellations,
      ...claims.map(claim => claim.promise)
    ]);
    // The original call retains its business cancellation; only cleanup failures affect retirement.
    const failures = outcomes.slice(0, Number(Boolean(session)) + layers.length + pendingCancellations.length).filter(item => item.status === "rejected").map(item => item.reason);
    if (failures.length) throw new AggregateError(failures, "Original computer source cleanup remains unconfirmed.");
    return { state: "ended" };
  }
  async connectionClosed() {
    const session = this.session;
    const layers = [...this.activeLayers.values()].map(layer => ({ id: layer.layerId, layer, version: layer.version }));
    const result = await this.retireScope(session, layers, [...this.inflight.values()], "connection-closed");
    if (this.gamepadContext) await this.closeOwnedGamepad(this.gamepadContext);
    return result;
  }
  async endSource(connectionId) {
    if (!connectionId) return { state: "absent" };
    if (this.session?.participants) await this.leaveAgents(source => source.connectionId === connectionId, "source-connection-closed");
    const session = (!this.session?.participants || this.session.webLiveInput) && this.session?.source.connectionId === connectionId ? this.session : null;
    const layers = [...this.activeLayers.values()].filter(layer => layer.connectionId === connectionId).map(layer => ({ id: layer.layerId, layer, version: layer.version }));
    const claims = [...this.inflight.values()].filter(claim => claim.connectionId === connectionId);
    const result = await this.retireScope(session, layers, claims, "source-connection-closed");
    if (this.gamepadContext?.connectionId === connectionId) await this.closeOwnedGamepad(this.gamepadContext);
    return result;
  }
  async retireNativeGeneration(native) {
    if (this.desktopRetirement) return this.desktopRetirement;
    this.desktopChanging = true;
    const claims = [...this.inflight.values()];
    for (const claim of claims) claim.cancelled = true;
    const retirement = (async () => {
      // EOF/native close releases physical input and joins its Qt owner first.
      await native.close();
      await Promise.allSettled([this.inputQueue, ...claims.map(claim => claim.promise)]);
      if (this.session) {
        this.session.state = "ended"; this.session.reason = "native-release-updated";
        this.endedSessions.set(this.session.controlSessionId, { ...this.session });
        this.notifyControl(); this.session = null;
      }
      for (const layer of this.layers.values()) {
        clearTimeout(layer.timer); delete layer.timer;
        layer.state = "cleared"; delete layer.objects; this.notifyLayer(layer);
      }
      for (const tracker of this.trackers.values()) {
        tracker.state = "stopped"; tracker.stopped = true; this.notifyTracker(tracker);
      }
      this.activeLayers.clear(); this.activeTrackers.clear();
      // Original receipts/body hashes and ended-session observations stay on this owner.
      this.inputQueue = Promise.resolve();
      this.gamepadContext = undefined;
    })();
    this.desktopRetirement = retirement;
    try { await retirement; }
    finally { if (this.desktopRetirement === retirement) this.desktopRetirement = undefined; }
  }
  resumeNativeGeneration() { this.desktopChanging = false; }
  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopped = true;
    this.stopPromise = (async () => {
      const failures = [];
      try { await this.end(this.session?.controlSessionId, "owner-stopped"); } catch (error) { failures.push(error); }
      for (const item of [...this.activeTrackers.values()]) if (item.state !== "stopped") {
        try { await this.native.request("annotation.track.stop", { trackingId: item.trackingId, clear: true }); } catch (error) { failures.push(error); }
      }
      for (const id of [...this.activeLayers.keys()]) { try { await this.clearLayer(id); } catch (error) { failures.push(error); } }
      await this.inputQueue;
      try { await this.native.close(); } catch (error) { failures.push(error); }
      if (failures.length) throw new AggregateError(failures, "Computer control cleanup remains unconfirmed.");
    })(); return this.stopPromise;
  }
}
