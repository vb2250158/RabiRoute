import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInboxReader } from "./inboxAdapter.js";
import { credentialInput, verifyIdentity } from "./credentials.js";

test("Bilibili verifies login ownership before accepting a session", async () => {
  assert.throws(() => credentialInput({uid:"10",sessdata:"fake; other=value"}));
  const input = credentialInput({uid:"10",sessdata:"test-only"});
  await assert.rejects(verifyIdentity(input, new AbortController().signal, async (url, init) => {
    assert.equal(String(url), "https://api.bilibili.com/x/web-interface/nav");
    assert.equal(init?.redirect, "error");
    return Response.json({code:0,data:{isLogin:true,mid:11}});
  }), /校验失败/);
});

test("Inbox keeps a partial cursor and avoids replay across activation and authorization changes", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-inbox-"));
  fs.mkdirSync(path.join(dataDir, ".bilibili-inbox"));
  t.after(() => fs.rmSync(dataDir, {recursive:true, force:true}));
  const start = Date.now() - 180000;
  const account = { uid:"10",sessdata:"test-only",accountLabel:"example",verifiedAt:new Date(start).toISOString(),endpointAccountId:"example" };
  let current = account, partial = true;
  const calls: string[] = [], cursors: number[] = [];
  const reader = () => createInboxReader({ dataDir, credentials:{resolve:async () => account,summary:()=>current},
    verify:async () => "example", writeStatus: () => {},
    poll:async ({since}) => {
      cursors.push(since);
      return { events: (["dm","like","at","reply"] as const).map(kind=>({kind, senderId:"42", senderName:"example", time:start+1200, id:"42", text:"ok"})),
        failures:partial?["at"]:[] };
    },
    forward:async (kind, record) => {
      assert.equal(kind,"endpoint_message");
      assert.equal((record as {adapterType:string}).adapterType,"bilibili");
      assert.match((record as {conversationId:string}).conversationId,/^bilibili-inbox:10:/);
      calls.push(String((record as {messageId:string}).messageId));
    }
  });
  const signal = new AbortController().signal;
  await reader()(signal);
  partial=false;
  await reader()(signal);
  await reader()(signal);
  assert.equal(cursors[0],start);
  assert.equal(cursors[1],start);
  assert.ok(cursors[2]! > start);
  assert.deepEqual(calls,["10:dm:42","10:like:42","10:at:42","10:reply:42"]);
  current={...account,endpointAccountId:"changed"};
  await assert.rejects(reader()(signal), /授权已变更/);
  assert.equal(calls.length,4);
});
