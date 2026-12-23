import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createBilibiliRemoval, createVerifiedDeletion } from "./bilibiliDeletion.mjs";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";

const target = { expectedUid: "101", aid: 439, bvid: "BV1234567890", title: "Test video" };
const list = (archives = [target]) => ({ available: true, exhaustive: true, accountId: "101",
  scanned: archives.length, total: archives.length, archives });
const success = { state: "accepted", code: 0 };

test("only delete the exact archive of the current user, then require both a platform receipt and full absence", async () => {
  let writes = 0, reads = 0;
  const operations = createSocialMediaOperations({
    bilibiliInventory: async query => {
      assert.equal(query.expectedUid, target.expectedUid);
      assert(query.exhaustive && query.status === "all");
      return ++reads === 1 ? list() : list([]);
    },
    bilibiliRemoval: async input => { assert.deepEqual(input, target); writes++; return success; }
  });
  const op = operations.find(o => o.contract.operationId === "manager.social-media.bilibili.video.delete");
  assert.equal(op.contract.effects.mode, "write");
  assert.equal(op.contract.pathTemplate, "/api/social-media/bilibili/videos/delete");
  const reply = await op.handler({ body: target });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.deleted, true);
  assert.equal(reply.body.bvid, target.bvid);
  assert.equal(reply.body.platformCode, 0);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
  assert.equal((await op.handler({ body: target })).body.deleted, false);
  assert.equal(writes, 1);
});

test("never write after a missing, ambiguous, partial, wrong-account or mismatched inventory", async () => {
  let writes = 0;
  for (const result of [list([]), list([target,target]), { ...list(), exhaustive: false },
    { ...list(), available: false }, { ...list(), total: 2 }, { ...list(), accountId: "102" },
    list([{ ...target, title: "another" }]), list([{ ...target, bvid: "BV0000000000" }]), list([{ ...target, aid: 1 }])]) {
    const action = createVerifiedDeletion({ inventory: async () => result, remove: async () => { writes++; } });
    assert.equal((await action(target)).deleted, false);
  }
  assert.equal(writes, 0);
});

test("no blind second write on verification, refusal, stale post-read, timeout or concurrent request", async () => {
  for (const [result,uncertain,verify] of [
    [success,true,false], [{ state: "verification" },false,true],
    [{ state: "refused", code: 1234 },false,false], [null,true,false]
  ]) {
    let writes = 0;
    const submit = createVerifiedDeletion({ inventory: async () => list(),
      remove: async () => { writes++; if (result === null) throw Error("private failure"); return result; } });
    const first = submit(target);
    assert.equal((await submit(target)).uncertain, true);
    const reply = await first;
    assert.equal(reply.uncertain, uncertain);
    assert.equal(reply.verificationRequired, verify);
    assert.equal(reply.deleted, false);
    assert(!JSON.stringify(reply).includes("private failure"));
    assert.equal(writes, 1);
  }
});

test("credential rotation stops deletion and the SDK receives the bound identity on stdin only", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-bili-removal-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root,"test.json");
  const env = { RABIROUTE_BILIBILI_PYTHON: process.execPath, RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL: file };
  let calls = 0;
  const remove = createBilibiliRemoval({ dataRoot: root, env, runScript: async (_,args,payload) => {
    calls++;
    assert.equal(JSON.parse(payload).uid, "101");
    assert.equal(JSON.parse(payload).aid, target.aid);
    assert(!args.join(" ").includes("fake-session"));
    if (process.env.RABIROUTE_BILIBILI_TEST_PYTHON) {
      const fixture = `
import types,sys
from unittest.mock import AsyncMock, Mock
sys.modules["bilibili_api"]=types.SimpleNamespace(Credential=Mock(),user=types.SimpleNamespace(get_self_info=AsyncMock(return_value={"mid":101})))
transport=Mock()
transport.get.return_value.json.return_value={"code":0,"data":True}
transport.post.return_value.json.return_value={"code":0}
sys.modules["curl_cffi"]=types.SimpleNamespace(requests=transport)
` + args.at(-1) + `
transport.post.assert_called_once()
assert transport.post.call_args.kwargs["data"]["aid"] == "439"
assert transport.post.call_args.kwargs["allow_redirects"] is False
`;
      const r = spawnSync(process.env.RABIROUTE_BILIBILI_TEST_PYTHON, ["-X","utf8","-c",fixture], { input: payload, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout),success);
    }
    return { ok: true, stdout: JSON.stringify(success) };
  } });
  fs.writeFileSync(file, JSON.stringify({ sessdata: "fake-session", bili_jct: "fake-csrf", dedeuserid: "101" }));
  assert.equal((await remove({ ...target, expectedUid: "999" })).state, "identity");
  assert.deepEqual(await remove(target),success);
  assert.equal(calls,1);
});

test("posting through Rabi can pin the creator UID and reject duplicates before upload", async () => {
  let uploads=0;
  const ops=createSocialMediaOperations({ bilibiliInventory: async () => ({...list(),matches:1,duplicate:true}),
    bilibiliSubmission: async () => { uploads++; return {submitted:true, ...target}; } });
  const submit=ops.find(o=>o.contract.operationId==="manager.social-media.bilibili.video.submit");
  assert.equal((await submit.handler({body:target})).body.submitted,false);
  assert.equal(uploads,0);
  const publish=ops.find(o=>o.contract.operationId==="manager.social-media.publish");
  const {body}=await publish.handler({body:{platform:"bilibili",kind:"video",title:target.title}});
  for (const key of ["bvid","aid","title"]) assert.equal(body[key],target[key]);
});
