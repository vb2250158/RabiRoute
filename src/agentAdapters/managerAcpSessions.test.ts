import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAcpSessionOperations } from "./managerAcpSessions.js";

const fakeOwner = String.raw`
import {createInterface} from 'node:readline';
const cwd = process.argv[1], behavior = process.argv[2];
const emit = (frame) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
function update(sessionId, sessionUpdate, messageId, text) {
  emit({method:'session/update',params:{sessionId,update:{sessionUpdate,messageId,content:{type:'text',text}}}});
}
for await(const line of createInterface({input:process.stdin})) {
  const {method,params,id,result}=JSON.parse(line);
  if(method==='initialize') emit({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:behavior==='old'?{}:{list:{},resume:{}}}}});
  if(method==='session/list') emit({id,result: params.cursor ? {sessions:[{sessionId:'original',cwd,title:'Original conversation'}]}:
    {sessions:[{sessionId:'another',cwd,title:'Different conversation'}],nextCursor:'next'}});
  if(method==='session/load') {
    if (params.sessionId !== 'original' || params.cwd !== cwd) process.exit(71);
    update('original','user_message_chunk','u1','Earlier question');
    update('original','agent_message_chunk','a1','Earlier reply');
    update('another','agent_message_chunk','bad','Different conversation');
    update('original','agent_message_chunk','a2','Newer ');
    update('original','agent_message_chunk','a2','reply');
    emit({id,result:behavior==='wrong-load'?{sessionId:'another'}:{}});
  }
  if(method==='session/resume') {
    if (params.sessionId !== 'original' || params.cwd !== cwd) process.exit(72);
    emit({id,result:behavior==='wrong-load'?{sessionId:'another'}:{sessionId:params.sessionId}});
  }
  if(method==='session/prompt') {
    if (params.sessionId !== 'original' || params.prompt[0].text !== 'exact prompt') process.exit(73);
    if (behavior==='disconnect') process.exit(74);
    process.promptId=id;
    emit({id:'ask',method:'session/request_permission',params:{sessionId:'original'}});
  }
  if(id==='ask') {
    if(result?.outcome?.outcome!=='cancelled') process.exit(75);
    emit({id:process.promptId,result:{stopReason:'end_turn',sessionId:'original'}});
  }
}`;

function operations(behavior = "normal") {
  return createAcpSessionOperations({ label: "Fixture ACP", source: "fixture", readTimeoutMs: 10_000, sendTimeoutMs: 10_000,
    launch: () => ({ executable: process.execPath, args: ["--input-type=module", "--eval", fakeOwner, "--", os.homedir(), behavior] }) }, new AbortController().signal);
}

test("standard ACP pages original native sessions and replays only requested history", async () => {
  const methods = operations();
  const rows = await methods["threads.list"]({ query: "", limit: 1, offset: 1, allowedWorkspaces: [os.homedir()] });
  assert.deepEqual(rows, [{ id: "original", title: "Original conversation", cwd: os.homedir(), updatedAt: undefined }]);
  const first = await methods["threads.history"]({ sessionId: "original", limit: 1 }) as { direction: string; nextCursor?: string; entries: { record: { content: string } }[] };
  assert.equal(first.direction, "older");
  assert.deepEqual(first.entries.map(item => item.record.content), ["Newer reply"]);
  const next = await methods["threads.history"]({ sessionId: "original", cursor: first.nextCursor, limit: 2 }) as typeof first;
  assert.deepEqual(next.entries.map(item => item.record.content), ["Earlier question", "Earlier reply"]);
  await assert.rejects(async () => operations("old")["threads.list"]({ query: "", limit: 1, offset: 0, allowedWorkspaces: [] }), /未发布 ACP/);
});

test("ACP prepared send guards the exact owner and keeps a disconnected dispatch uncertain", async () => {
  const input = { threadId: "original", prompt: "exact prompt", cwd: os.homedir() };
  let guards = 0;
  const receipt = await operations()["endpoint.execute"]({}, { nativeArgs: [{ target: { sessionId: input.threadId },
    prompt: input.prompt, executionOptions: { cwd: input.cwd } }, undefined, () => { ++guards; }] });
  assert.equal(guards, 1);
  assert.deepEqual(receipt, { threadId: "original", action: "started", openedThread: false, acceptedBy: "fixture_acp_session", transport: "acp" });
  await assert.rejects(async () => operations("wrong-load")["threads.send"](input), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(async () => operations()["threads.send"]({ ...input, cwd: path.join(os.homedir(), "another") }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(async () => operations("disconnect")["threads.send"](input), { code: "AGENT_DELIVERY_UNCONFIRMED" });
});
