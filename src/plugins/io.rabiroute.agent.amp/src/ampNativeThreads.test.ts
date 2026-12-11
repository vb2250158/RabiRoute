import assert from "node:assert/strict";
import { test } from "node:test";
import { createAmpNativeThreadOperations } from "./ampNativeThreads.js";

const id = "T-123e4567-e89b-12d3-a456-426614174000";

test("Amp follows the native owner list, exact thread history and matching acceptance", async () => {
  const operations = createAmpNativeThreadOperations(() => false, {
    token: () => "fixture-token",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://ampcode.com");
      assert.equal(init?.redirect, "error");
      if (url.pathname.endsWith("/user/threads")) return Response.json({ threads: [{ id, title: "Amp native" }] });
      if (url.pathname.endsWith("/metadata")) return Response.json({ id, title: "Amp native" });
      assert.equal(url.pathname, `/api/v2/threads/${id}/messages`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        assert.equal(body.message, "fixture follow-up");
        assert.match(body.messageID, /^M-[a-zA-Z\d]{22}$/);
        return Response.json({ thread: { id }, messageID: body.messageID }, { status: 202 });
      }
      return url.searchParams.has("cursor") ? Response.json({ messages: [{ role: "assistant", content: [{ type: "text", text: "reply" }] }] })
        : Response.json({ messages: [{ role: "user", content: "question" }], nextCursor: "fixture-next" });
    }
  });
  const list = await operations["threads.list"]({ query: "native", allowedWorkspaces: [], offset: 0, limit: 5 });
  assert.equal((list as { id: string }[])[0].id, id);
  const history = await operations["threads.history"]({ sessionId: id, limit: 1 }) as { entries: { record: { content: string } }[]; nextCursor: string };
  assert.equal(history.entries[0].record.content, "reply");
  assert.ok(history.nextCursor);
  const receipt = await operations["threads.send"]({ threadId: id, prompt: "fixture follow-up" }) as { threadId: string; acceptedBy: string; nativeReceiptId: string };
  assert.equal(receipt.threadId, id);
  assert.equal(receipt.acceptedBy, "amp_native_api");
  assert.ok(receipt.nativeReceiptId);
  await assert.rejects(async () => operations["threads.send"]({ threadId: id, prompt: "fixture follow-up", cwd: "fixture-workspace" }), /does not accept a local workspace/);
});

test("Amp preserves the posted message ID when the native acknowledgement is lost", async () => {
  let postedId: string | undefined;
  const operations = createAmpNativeThreadOperations(() => false, {
    token: () => "fixture-token",
    fetch: async (_input, init) => {
      postedId = JSON.parse(String(init?.body)).messageID;
      return Response.json({ error: "not exposed" }, { status: 503 });
    }
  });
  await assert.rejects(async () => operations["threads.send"]({ threadId: id, prompt: "fixture follow-up" }), {
    code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: id
  });
  assert.ok(postedId);
});
