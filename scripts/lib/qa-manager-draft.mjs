import assert from "node:assert/strict";

// All configuration writes are acknowledged inside this browser only.
// Hold a copy of the read at request time so the response can actually be stale.
export function draftFixture(initial) {
  let data = structuredClone(initial);
  const read = Promise.withResolvers(), write = Promise.withResolvers();
  const saves = [];
  return {
    saves,
    read,
    write,
    async respond(request, holdRead) {
      if (request.method() === "GET") {
        const snapshot = structuredClone(data);
        if (holdRead) await read.promise;
        return { json: { code: 0, data: snapshot } };
      }
      assert.equal(request.method(), "PUT");
      const body = request.postDataJSON();
      const number = saves.push({
        keywords: body.config?.speechTriggerKeywords,
        revision: body.expectedRevision === data.revision,
        key: Boolean(request.headers()["idempotency-key"])
      });
      if (number === 1) await write.promise;
      if (body.expectedRevision !== data.revision) return { status: 409, json: { code: -1, message: "Revision conflict" } };
      data = { ...data, config: body.config, revision: "qa-revision-" + number };
      return { json: { code: 0, data } };
    }
  };
}

export async function exerciseDraft(page, state, capture, ready) {
  const { draft, endpoint } = state;
  const matches = method => req => req.method() === method && new URL(req.url()).pathname === endpoint;
  const keywords = ["小白", "小蓝", "小绿"];
  await page.getByRole("tab", { name: "表达与语音", exact: true }).click();
  await page.getByRole("tab", { name: "语音", exact: true }).click();
  const field = page.locator(".v-combobox:visible").filter({ hasText: "语音唤醒关键词" }).first();
  const input = field.locator("input:visible").first();
  const verify = async words => {
    for (const word of words) await field.getByText(word, { exact: true }).first().waitFor();
  };
  const add = async word => {
    await input.fill(word);
    await input.press("Enter");
    await verify([word]);
  };
  const refresh = page.locator('main.shell-main button[aria-label="刷新状态"]:visible').first();
  await input.waitFor();
  await refresh.waitFor();
  await ready(input);
  assert.ok(await input.isEditable(), "Speech keywords are read-only");
  await capture("01-initial");
  state.phase = "delayed";
  await Promise.all([page.waitForRequest(matches("GET")), refresh.click()]);
  await add(keywords[0]);
  await add(keywords[1]);
  await capture("02-before-read");
  assert.equal(draft.saves.length, 0, "A write bypassed the pending read");
  state.phase = "saving";
  const first = page.waitForRequest(matches("PUT"));
  draft.read.resolve();
  await first;
  await verify(keywords.slice(0, 2));
  await add(keywords[2]);
  await capture("03-before-save");
  const next = page.waitForResponse(r => matches("PUT")(r.request())
    && r.request().postDataJSON().expectedRevision === "qa-revision-1");
  draft.write.resolve();
  assert.equal((await next).status(), 200);
  await verify(keywords);
  state.phase = "recover";
  const [response] = await Promise.all([page.waitForResponse(r => matches("GET")(r.request())), refresh.click()]);
  const { data } = await response.json();
  assert.equal(data.revision, "qa-revision-2");
  assert.deepEqual(data.config.speechTriggerKeywords, keywords);
  await verify(keywords);
  await capture("04-after-read");
  assert.deepEqual(draft.saves, [
    { keywords: keywords.slice(0, 2), revision: true, key: true },
    { keywords, revision: true, key: true }
  ]);
}
