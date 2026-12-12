import Ajv from "ajv";
import { computerControlRequestBranches } from "./interactive-protocol.mjs";

const channelLabel = "rabi.desktop.input.v1";
const maxMessageBytes = 16 * 1024;
const inputSchema = computerControlRequestBranches.find(branch => branch.properties.action.const === "input.execute");
let validate;

/** Only the authenticated desktop-video owner supplies execute and its control lease. */
export function bindDesktopInputChannel(channel, controlSessionId, signal, execute) {
  if (channel.label !== channelLabel || !channel.ordered || channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
    channel.close();
    return false;
  }
  // Do the one-time schema setup before advertising input readiness.
  const validateCommand = validate ??= new Ajv({ strict: false }).compile(inputSchema);
  let busy = false;
  let ready = false;
  const send = message => {
    if (signal.aborted || channel.readyState !== "open") return;
    try { channel.send(JSON.stringify(message)); } catch { channel.close(); }
  };
  const hello = () => send({ type: "hello" });
  if (channel.readyState === "open") hello();
  else channel.stateChange.subscribe(state => { if (state === "open") hello(); });
  channel.onMessage.subscribe(async raw => {
    if (signal.aborted || channel.readyState !== "open") return;
    if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > maxMessageBytes) {
      channel.close();
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch { channel.close(); return; }
    if (!ready) {
      if (message?.type !== "probe") { channel.close(); return; }
      ready = true;
      send({ type: "ready" });
      return;
    }
    const { requestId, source, actions } = message ?? {};
    const command = { action: "input.execute", controlSessionId, requestId, source, actions, inputMode: "shared" };
    if (!validateCommand(command)) {
      channel.close();
      return;
    }
    if (busy) {
      send({ type: "result", requestId, state: "failed", reason: "The previous desktop input has not completed." });
      return;
    }
    busy = true;
    try {
      const result = await execute({ ...command, webLiveInput: true });
      send({ type: "result", requestId, state: result.state, reason: result.reason,
        ...(result.errorCode === "COMPUTER_DESKTOP_LAYOUT_CHANGED"
          ? { errorCode: result.errorCode, releaseState: result.releaseState } : {}) });
    } catch (error) {
      if (error.uncertain === true || error.code === "COMPUTER_RESULT_UNCERTAIN") channel.close();
      else send({ type: "result", requestId, state: "failed", reason: error.message });
    } finally { busy = false; }
  });
  return true;
}
