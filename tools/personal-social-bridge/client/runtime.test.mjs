import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { adapter, conversation, egress, settings } from "./runtime.mjs";
import { createInboxBridge } from "./inbox.mjs";
import { startPersonalSocialBridge } from "../bridge.mjs";

for (const platform of ["douyin", "xiaohongshu"]) {
  test(platform + " personal inbox hands off once and keeps unconfirmed replies separate from sent ones", async t => {
    const type = platform + "-personal";
    const accountId = "账号_A";
    const directory = await mkdtemp(path.join(os.tmpdir(), "personal-inbox-"));
    const token = randomUUID(), operatorToken = randomUUID();
    const service = await startPersonalSocialBridge({ port:0, token, operatorToken, databasePath:":memory:" });
    const port = new URL(service.origin).port;
    const envKey = "RABIROUTE_PERSONAL_" + platform.toUpperCase() + "_FIXTURE";
    process.env[envKey + "_PORT"] = port;
    process.env[envKey + "_TOKEN"] = token;
    t.after(async () => {
      delete process.env[envKey + "_PORT"];
      delete process.env[envKey + "_TOKEN"];
      await service.close();
      await rm(directory, { recursive:true, force:true });
    });
    const prefix = platform + "Personal";
    const route = { dataDir: directory, [prefix+"Account"]:accountId, [prefix+"Port"]:Number(port), [prefix+"CredentialRef"]:"FIXTURE" };
    const scope = { platform:type, accountId, conversationId:"thread-123" };
    async function submit(url, body) {
      const r = await fetch(service.origin + "/operator/" + url, { method:"POST", headers:{
        "content-type":"application/json", authorization:"Bearer " + operatorToken },body:JSON.stringify(body) });
      assert.equal(r.ok, true, await r.text());
    }
    await submit("inbox", { ...scope, text:"test", senderId:"sender", time:1760000000123, isSelf:false,
      importKey:"fixture", nativeId:"incoming-1" });
    const calls = [];
    const endpoint = adapter(platform, route, async (...args) => calls.push(args));
    const stop = await endpoint.start();
    try {
      for(let i=0;i<50&&!calls.length;i++) await pause(30);
    } finally { await stop(); }
    assert.equal(calls.length, 1);
    const [kind, record] = calls[0];
    assert.equal(kind, "endpoint_message");
    assert.equal(record.time, 1760000000);
    assert.equal(record.instanceId, accountId);
    assert.equal(record.conversationId, conversation(type,accountId,scope.conversationId));
    const bridge = createInboxBridge(settings(platform,route,directory).options);
    assert.equal((await bridge.poll({onEvent:assert.fail})).received, 0);
    const binding = egress(platform, () => ({route,directory}));
    const reply = binding.operations[binding.sendVariants[0].operation];
    const input = { deliveryId:"reply-1", target:{target:"private",conversationId:record.conversationId}, data:{text:"reply"} };
    await assert.rejects(reply({...input,target:{...input.target,conversationId:conversation(type,"other","thread-123")}}), /原账号/);
    await assert.rejects(reply(input), /待确认/);
    await submit("reply",{ ...scope, deliveryId:input.deliveryId, decision:"observed", messageId:"native-1" });
    assert.equal((await bridge.readReply({deliveryId:input.deliveryId})).status,"sent");
    assert.equal((await reply(input)).messageId,"native-1");
    assert.throws(() => settings(platform,{...route,[prefix+"Port"]:1},directory));
    assert.throws(() => settings(platform,{...route,[prefix+"Account"]:"../secret"},directory));
  });
}
