import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import ts from "typescript";
// The build compiler is a JavaScript-only tool and has no declaration file.
// @ts-expect-error No TypeScript declarations for the build tool.
import { compileAutomaticCode } from "../../scripts/lib/automatic-code-compiler.mjs";

test("instrumented RTC gives slow signaling a separate channel-open deadline", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rtc-automatic-regression-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const source = fs.readFileSync(new URL("./rtc.ts", import.meta.url), "utf8");
  let javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  javascript = javascript
    .replace("../shared/timeoutSettings.js", "./timeout.mjs")
    .replace('"werift"', '"./rtc-fake.mjs"')
    .replace("./channel.js", "./channel-fake.mjs");
  const runtimeUrl = new URL("../plugin-kernel/automaticCodeRuntime.ts", import.meta.url).href;
  const compiled = compileAutomaticCode(javascript, "peerTunnel/rtc.js", runtimeUrl);
  assert.ok(compiled?.definition?.implementations["TunnelRtc.connect"]);
  fs.writeFileSync(path.join(directory, "rtc.mjs"), compiled.output);
  fs.writeFileSync(path.join(directory, "timeout.mjs"), "export const getTimeoutMs = () => 40;");
  fs.writeFileSync(path.join(directory, "channel-fake.mjs"), "export const rtcChannel = () => ({});");
  fs.writeFileSync(path.join(directory, "rtc-fake.mjs"), `
    const event = () => {
      let subscriber;
      return {
        subscribe(callback) { subscriber = callback; return { unSubscribe() { subscriber = undefined; } }; },
        emit(...args) { subscriber?.(...args); }
      };
    };
    export class RTCPeerConnection {
      connectionStateChange = event();
      localDescription = { sdp: "v=0\\r\\nm=application 1\\r\\n" };
      createDataChannel() {
        return this.channel = { label: "rabi.tunnel.v1", ordered: true, readyState: "connecting", stateChange: event() };
      }
      async createOffer() { return {}; }
      async setLocalDescription() {}
      async setRemoteDescription(answer) {
        if (answer.sdp.includes("a=fixture-open")) {
          this.channel.readyState = "open";
          this.channel.stateChange.emit("open");
        }
      }
      async close() {}
    }
  `);
  fs.writeFileSync(path.join(directory, "run.mjs"), `
    import { TunnelRtc } from "./rtc.mjs";
    const rtc = new TunnelRtc([]);
    const assert = (await import("node:assert/strict")).default;
    const answer = "v=0\\r\\nm=application 1\\r\\n";
    const slowAnswer = () => new Promise(resolve => setTimeout(() => {
      resolve({ sdp: answer + "a=fixture-open\\r\\n" });
    }, 250));
    await rtc.connect(slowAnswer, AbortSignal.timeout(2000));
    await assert.rejects(
      rtc.connect(async () => ({ sdp: answer }), AbortSignal.timeout(2000)),
      { message: "Tunnel channel open timed out." }
    );
    let producerFinished = false;
    const controller = new AbortController();
    const cancelled = rtc.connect(async () => {
      controller.abort();
      const result = await slowAnswer();
      producerFinished = true;
      return result;
    }, controller.signal);
    await assert.rejects(cancelled, { message: "Tunnel attempt cancelled." });
    await rtc.stop();
    assert.equal(producerFinished, true);
    console.log("slow answer connected; unopened channel timed out");
  `);
  const child = spawnSync(process.execPath, [
    "--unhandled-rejections=strict", "--import", "tsx", path.join(directory, "run.mjs")
  ], { cwd: process.cwd(), encoding: "utf8", timeout: 20000 });
  assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
  assert.match(child.stdout, /slow answer connected; unopened channel timed out/);
});
