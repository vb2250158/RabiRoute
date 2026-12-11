import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createManager } from "./traeManagerProvider.js";

test("Agent Sessions starts TRAE ACP and continues the selected original session", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trae-acp-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, "fixture.cjs");
  const launcher = path.join(dir, process.platform === "win32" ? "trae-fixture.cmd" : "trae-fixture");
  await fs.writeFile(script, `const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
assert.deepEqual(process.argv.slice(2),['acp','serve']);
const cwd=${JSON.stringify(dir)};
const id='native-trae-session';
const emit=(body)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\\n');
createInterface({input:process.stdin}).on('line',(line)=>{
  const frame=JSON.parse(line);
  const {method,params}=frame;
  let result;
  if(method==='initialize') result={protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}};
  if(method==='session/list') result={sessions:[{sessionId:id,cwd,title:'Original TRAE session'}]};
  if(method==='session/load') {
    assert.equal(params.sessionId,id);
    assert.equal(params.cwd,cwd);
    emit({method:'session/update',params:{sessionId:id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'native answer'}}}});
    result={};
  }
  if(method==='session/prompt') {
    assert.equal(params.sessionId,id);
    assert.deepEqual(params.prompt,[{type:'text',text:'continue here'}]);
    result={stopReason:'end_turn'};
  }
  assert.ok(result,method);
  emit({id:frame.id,result});
});`);
  const executable = JSON.stringify(process.execPath.replaceAll("\\", "/"));
  const runtimeScript = JSON.stringify(script.replaceAll("\\", "/"));
  const command = process.platform === "win32" ? `@${executable} ${runtimeScript} %*\r\n` : `#!/bin/sh\nexec ${executable} ${runtimeScript} "$@"\n`;
  await fs.writeFile(launcher, command, { mode: 0o700 });
  const oldBin = process.env.TRAE_CLI_BIN;
  t.after(() => { if (oldBin === undefined) delete process.env.TRAE_CLI_BIN; else process.env.TRAE_CLI_BIN = oldBin; });
  process.env.TRAE_CLI_BIN = launcher;
  const { operations } = createManager({} as Parameters<typeof createManager>[0], { type: "trae", manifest: { capabilities: {} } } as Parameters<typeof createManager>[1], new AbortController().signal);
  const [thread] = await operations["threads.list"]({ query: "Original", offset: 0, limit: 10, allowedWorkspaces: [] }) as { id: string }[];
  assert.equal(thread.id, "native-trae-session");
  const history = await operations["threads.history"]({ sessionId: thread.id });
  assert.match(JSON.stringify(history), /native answer/);
  await assert.rejects(async () => operations["threads.send"]({ threadId: "other", cwd: dir, prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  const receipt = await operations["threads.send"]({ threadId: thread.id, cwd: dir, prompt: "continue here" });
  assert.deepEqual(receipt, { threadId: thread.id, action: "started", openedThread: false, transport: "acp", acceptedBy: "trae_acp_session" });
});
