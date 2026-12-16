import { isDeepStrictEqual } from "node:util";
import Ajv from "ajv";
import { computerControlRequestBranches } from "./interactive-protocol.mjs";

const channelLabel = "rabi.desktop.input.v1";
const maxMessageBytes = 16 * 1024;
const moveWindow = 4;
const inputSchema = computerControlRequestBranches.find(branch => branch.properties.action.const === "input.execute");
let validate;

// The schema already rejects unknown action fields. Timed moves and unbound
// screenshots must keep their original one-command-at-a-time semantics.
function isBoundMove({ actions, source }) {
  const [point] = actions;
  return actions.length === 1 && point.type === "move" && point.durationMs === undefined
    && source?.kind === "desktop" && source.coordinateSpace === "capture" && source.coordinateVariant === "image"
    && (source.scope === "virtual" || (source.scope === "display" && source.displayId))
    && !source.imageView && source.instanceId && source.frameId && source.imageItemId
    && typeof source.desktopCoordinateId === "string" && source.desktopCoordinateId.length > 0
    && typeof source.layoutRevision === "string" && source.layoutRevision.length > 0
    && Number.isSafeInteger(source.width) && Number.isSafeInteger(source.height)
    && Number.isSafeInteger(point.x) && point.x >= 0 && point.x < source.width
    && Number.isSafeInteger(point.y) && point.y >= 0 && point.y < source.height;
}

/** Only the authenticated desktop-video owner supplies execute and its control lease. */
export function bindDesktopInputChannel(channel, controlSessionId, signal, execute) {
  if (channel.label !== channelLabel || !channel.ordered || channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
    channel.close();
    return false;
  }
  // Do the one-time schema setup before advertising input readiness.
  const validateCommand = validate ??= new Ajv({ strict: false }).compile(inputSchema);
  let active, latest;
  let ready = false, windowed = false, failed = false;
  const open = () => !signal.aborted && channel.readyState === "open";
  const close = () => {
    failed = true;
    latest = undefined;
    channel.close();
  };
  const send = message => {
    if (!open()) return;
    try { channel.send(JSON.stringify(message)); } catch { close(); }
  };
  const stopWindow = () => {
    if (!windowed) return;
    failed = true;
    if (latest) send({ type: "result", requestId: latest.requestId, state: "cancelled" });
    latest = undefined;
  };
  const hello = () => send({ type: "hello" });
  if (channel.readyState === "open") hello();
  else channel.stateChange.subscribe(state => { if (state === "open") hello(); });
  channel.onMessage.subscribe(async raw => {
    if (!open()) return;
    if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > maxMessageBytes) {
      close();
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch { close(); return; }
    if (!ready) {
      if (message?.type !== "probe") { close(); return; }
      ready = true;
      windowed = message.moveWindow === moveWindow;
      send(windowed ? { type: "ready", moveWindow } : { type: "ready" });
      return;
    }
    const { requestId, source, actions } = message ?? {};
    const command = { action: "input.execute", controlSessionId, requestId, source, actions, inputMode: "shared" };
    if (!validateCommand(command) || failed) {
      close();
      return;
    }
    if (active) {
      if (windowed && (requestId === active.requestId || requestId === latest?.requestId)) { close(); return; }
      if (windowed && isBoundMove(active) && isBoundMove(command) && isDeepStrictEqual(active.source, source)) {
        // The client limits unacknowledged moves. Only the newest waiting
        // point occupies a slot here, even while native execution is stalled.
        const replaced = latest;
        latest = command;
        if (replaced) send({ type: "result", requestId: replaced.requestId, state: "superseded" });
        return;
      }
      send({ type: "result", requestId, state: "failed", reason: "The previous desktop input has not completed." });
      stopWindow();
      return;
    }
    active = command;
    try {
      while (active && open() && !failed) {
        const result = await execute({ ...active, webLiveInput: true });
        send({ type: "result", requestId: active.requestId, state: result.state, reason: result.reason,
          ...(result.errorCode === "COMPUTER_DESKTOP_LAYOUT_CHANGED"
            ? { errorCode: result.errorCode, releaseState: result.releaseState } : {}) });
        if (result.state !== "injected" && result.state !== "completed") stopWindow();
        active = latest;
        latest = undefined;
      }
    } catch (error) {
      if (error.uncertain === true || error.code === "COMPUTER_RESULT_UNCERTAIN") close();
      else {
        send({ type: "result", requestId: active.requestId, state: "failed", reason: error.message });
        stopWindow();
      }
    } finally { active = latest = undefined; }
  });
  return true;
}
