import assert from "node:assert/strict";
import test from "node:test";
import { computed, effectScope, ref, watch } from "vue";
import { codexRemainingPercent, type QuotaAccount } from "../src/components/modelQuotaPresentation";
import { applyPelicanFrame, comparePelicanDuration, pelicanFrames, usePelicanJob } from "../src/components/pelicanJob";
import { pelicanServiceId } from "../src/components/pelicanTest";
import type { PelicanResult } from "../src/components/pelicanHistory";

const t = (zh: string) => zh;
const row = (): PelicanResult => ({
  name: "demo", account: "a", service: "test", start: 5, phase: "waiting", text: "", html: "", tools: [],
});

test("only completed CSS animations count as previews, with their original duration and source", () => {
  const text = "<html><style>@keyframes roll{}.wheel{animation:roll 1s infinite}</style><body><div class=wheel></div></body></html>";
  for (const state of ["complete", "stopped", "error"]) {
    const item = row();
    applyPelicanFrame(item, { index: 0, state: "output", text }, String, t);
    assert.equal(item.html, "");
    applyPelicanFrame(item, { index: 0, state, code: "TIMEOUT", end: 63705 }, String, t);
    assert.equal(item.text, text);
    assert.equal(item.phase, state === "complete" ? "css" : state);
    assert.equal(!!item.html, state === "complete");
    if (item.html) assert.ok(comparePelicanDuration(item, { ...row(), phase: "ready", end: 80005 }) < 0);
  }
});

test("prose or a comment mentioning SVG does not grant scripts to a CSS-only animation", () => {
  const doc = "<html><style>@keyframes ride{}.bike{animation:ride 1s infinite}</style><body><div class=bike></div></body></html>";
  const mention = "CSS only, without the <svg> element.";
  for (const text of [mention + "\n" + doc, doc.replace("<body>", "<body><!-- " + mention + " -->")]) {
    const item = row();
    applyPelicanFrame(item, { index: 0, state: "complete", text, end: 35 }, String, t);
    assert.equal(item.phase, "css");
    assert.equal(item.reason, "未找到 SVG");
    assert.match(item.html, /script-src 'none'/);
    assert.doesNotMatch(item.html, /script-src 'unsafe-inline'/);
    assert.equal(item.text, text);
  }
});

test("last results rank by generation duration, then failures and stops, then untested accounts", () => {
  const attempts = [
    { state: "error", end: 6, code: "HTTP_502" },
    { state: "complete", end: 250905, text: "<svg></svg>" },
    { state: "complete", end: 64305, text: "<svg></svg>" },
    { state: "stopped", end: 7, text: "partial" },
    { state: "complete", end: 64905, text: "<html>CSS</html>" },
    { state: "error", end: 74605, code: "INCOMPLETE", text: "<svg></svg>" },
    { state: "complete", end: 58605, text: "<html>CSS</html>" },
    { state: "error", end: 8, code: "TIMEOUT", text: "partial" },
  ].map((frame, i) => {
    const item = row();
    applyPelicanFrame(item, { index: i, ...frame }, String, i === 6 ? (_, en) => en : t);
    return item;
  });
  const tie = { ...attempts[2], start: 900000, end: 964300 };
  const choices = [undefined, ...attempts, tie, undefined].map((last, id) => ({ id, last }));
  choices.sort((a, b) => comparePelicanDuration(a.last, b.last));
  assert.deepEqual(choices.map(a => a.id), [7, 3, 9, 5, 6, 2, 1, 4, 8, 0, 10]);
});

test("100s bands outrank quota, then higher remaining quota wins, then shorter elapsed time", () => {
  const samples = [
    [99999, 0], [100000, 1], [199999, 100], [200000, null],
    [200900, 0], [207100, 23], [222600, 93], [227700, 0],
    [235000, 100], [237500, 100], [250900, 97], [300000, 100],
  ] as const;
  const quotas = new Map(samples.map(([ms, quota]) => [String(ms), quota]));
  const rows = samples.map(([ms], i) => ({
    ...row(), phase: "ready", account: String(ms), start: 1000 * i, end: 1000 * i + ms,
  }));
  rows.reverse().sort((a, b) => comparePelicanDuration(a, b, quotas));
  assert.deepEqual(rows.map(r => r.end - r.start), [
    99999, 199999, 100000, 235000, 237500, 250900, 222600, 207100, 200900, 227700, 200000, 300000,
  ]);
});

test("quota ranking uses the lowest current main window and keeps missing readings distinct from zero", () => {
  const window = (remainingPercent: number) => ({ remainingPercent, resetsAt: null, durationMinutes: null });
  const account: QuotaAccount = { number: 1, buckets: [
    { id: "feature", name: null, windows: [window(0)] },
    { id: "codex", name: null, windows: [window(100), window(93)] },
  ] };
  assert.equal(codexRemainingPercent(account), 93);
  for (const override of [{ authorizationRequired: true }, { unavailable: true }, { stale: true }, { buckets: [] }]) {
    assert.equal(codexRemainingPercent({ ...account, ...override }), null);
  }
  account.buckets[1].windows[0].remainingPercent = 0;
  assert.equal(codexRemainingPercent(account), 0);
});

for (const running of [true, false]) {
  test(`only sort a ${running ? "live" : "resumed"} batch when all frames have arrived`, {timeout:5000}, async ctx => {
    const names = computed(() => new Map([["alice", "Alice"], ["bob", "Bob"]]));
    const ids = [...names.value.keys()].map(id => pelicanServiceId(id, "demo"));
    const job = { id: "batch", ids, model: "demo", reasoningEffort: "low", start: 1, running };
    const frames = new ReadableStream<Uint8Array>({ start(controller) {
      for (const index of [1, 0]) {
        const frame = { index, state: "complete", text: "<svg></svg>", end: index ? 10 : 20 };
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(frame) + "\n"));
      }
      controller.close();
    } });
    ctx.mock.method(globalThis, "fetch", async (url: string) =>
      url.endsWith("/current") ? Response.json({ code: 0, data: { job } }) : new Response(frames));
    const scope = effectScope();
    ctx.after(() => scope.stop());
    const seen: string[][] = [];
    const alice = ref(20);
    const quotas = computed(() => new Map([["alice", alice.value], ["bob", 50]]));
    const state = scope.run(() => usePelicanJob(names, t, String, () => {
      seen.push(state.rows.value.map(r => r.account));
    }, quotas))!;
    const finished = new Promise<void>(resolve => scope.run(() => watch(state.saved, () => resolve())));
    await state.sync();
    await finished;
    assert.deepEqual(seen, [["alice", "bob"], ["alice", "bob"]]);
    assert.deepEqual(state.rows.value.map(r => r.account), ["bob", "alice"]);
    assert.deepEqual(state.rows.value.map(r => r.service), [ids[1], ids[0]]);
    alice.value = 75;
    assert.deepEqual(state.rows.value.map(r => r.account), ["alice", "bob"]);
    assert.deepEqual(state.rows.value.map(r => r.service), ids);
  });
}

test("resumed output uses byte-safe SSE decoding and replaces a partial preview by offset", async () => {
  const frames = [
    { index: 0, state: "output", text: "<svg>测试" },
    { index: 0, state: "complete", text: "结果</svg>", offset: 5, end: 12 },
    { index: 0, state: "error", code: "late" },
  ];
  const bytes = new TextEncoder().encode(frames.map(data => "data: " + JSON.stringify({ data })).join("\r\n\r\n"));
  const stream = new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  const result = row();
  for await (const frame of pelicanFrames(stream)) applyPelicanFrame(result, frame, String, t);
  assert.equal(result.text, "<svg>结果</svg>");
  assert.equal(result.phase, "ready");
  assert.equal(result.end, 12);
  assert.match(result.html, /Content-Security-Policy/);
});

test("gaps never generate a false preview and stopping retains partial text without rendering it", () => {
  const result = row();
  assert.throws(() => applyPelicanFrame(result, { index: 0, state: "output", text: "x", offset: 1 }, String, t), /STREAM_GAP/);
  applyPelicanFrame(result, { index: 0, state: "stopped", text: "<svg></svg>", end: 10 }, String, t);
  assert.equal(result.phase, "stopped");
  assert.equal(result.html, "");
  assert.equal(result.text, "<svg></svg>");
});

test("retry keeps the interrupted source until the first replacement, then applies only the new offsets", () => {
  const item = row();
  const old = "<svg>interrupted";
  const tools = [{ index: 0, name: "demo", state: "completed" }];
  applyPelicanFrame(item, { index: 0, state: "output", retrying: true, text: old, tools, code: "INCOMPLETE" }, String, t);
  assert.equal(item.phase, "retry-wait");
  assert.equal(item.reason, "INCOMPLETE");
  assert.equal(item.text, old);
  assert.deepEqual(item.tools, tools);
  assert.equal(item.end, undefined);
  const retry = { index: 0, state: "output", attempt: 2, offset: 0 };
  applyPelicanFrame(item, { ...retry, text: "", tools: [] }, String, t);
  assert.equal(item.phase, "output");
  assert.equal(item.attempt, 2);
  assert.equal(item.reason, undefined);
  assert.equal(item.text, old);
  assert.deepEqual(item.tools, []);
  applyPelicanFrame(item, { ...retry, text: "<svg>new" }, String, t);
  assert.equal(item.text, "<svg>new");
  applyPelicanFrame(item, { ...retry, state: "complete", text: "</svg>", offset: 8, end: 21 }, String, t);
  assert.equal(item.text, "<svg>new</svg>");
  assert.equal(item.phase, "ready");
  assert.equal(item.start, 5);
  assert.equal(item.end, 21);
});

test("retry snapshots can skip waiting or all intermediate frames and restore the server's final source", () => {
  for (const state of ["error", "stopped", "complete"]) {
    const item = row();
    const retry = { index: 0, attempt: 2, offset: 0 };
    if (state !== "complete") {
      applyPelicanFrame(item, { ...retry, state: "output", text: "short" }, String, t);
      assert.equal(item.attempt, 2);
      assert.equal(item.text, "short");
    }
    const text = state === "complete" ? "<svg></svg>" : "<svg>original";
    applyPelicanFrame(item, { ...retry, state, text, code: "HTTP_502", end: 16 }, String, t);
    assert.equal(item.attempt, 2);
    assert.equal(item.phase, state === "complete" ? "ready" : state);
    assert.equal(item.text, text);
    assert.equal(item.reason, state === "error" ? "HTTP_502" : undefined);
    applyPelicanFrame(item, { ...retry, state: "output", text: "late" }, String, t);
    assert.equal(item.text, text);
  }
});

for (const [capability, checked] of [[undefined, true], [false, true], ["true", true], [true, false], [true, true]] as const) {
  test(`retry option requires advertised boolean support (${typeof capability} ${capability}) and consent (${checked})`, async ctx => {
    const scope = effectScope();
    ctx.after(() => scope.stop());
    const state = scope.run(() => usePelicanJob(computed(() => new Map()), t, String, () => {}))!;
    const posts: Record<string, unknown>[] = [];
    ctx.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/current")) return Response.json({ code: 0, data: { job: null, retrySupported: capability } });
      if (url.endsWith("/events")) return new Response("");
      const input = JSON.parse(String(init.body));
      posts.push(input);
      const job = { id: input.id, ids: input.ids, model: input.model, start: 1, running: false };
      return Response.json({ code: 0, data: { job, retrySupported: true } });
    });
    await state.sync();
    assert.equal(state.retrySupported.value, capability === true);
    assert.equal(state.retryTransient.value, true);
    if (!checked) state.retryTransient.value = false;
    await state.sync({ ids: ["test"], trials: [], model: "demo", reasoningEffort: "medium" });
    assert.equal(posts.length, 1);
    if (capability === true && checked) assert.equal(posts[0].retryTransient, true);
    else assert.equal("retryTransient" in posts[0], false);
    assert.equal(state.retrySupported.value, true);
  });
}

test("a blocked batch keeps the original proxy code after localization and does not replay the request", async ctx => {
  let posts = 0;
  ctx.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/current")) return Response.json({ code: 0, data: { job: null } });
    assert.ok(url.endsWith("/start"));
    posts++;
    const response = Response.json({ code: -1, message: "MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE" }, { status: 503 });
    response.json = async () => ({ code: -1, message: "操作失败，详情见日志" });
    return response;
  });
  const scope = effectScope();
  ctx.after(() => scope.stop());
  const state = scope.run(() => usePelicanJob(computed(() => new Map([["a", "Alice"]])), t, String, () => {}))!;
  await state.sync({ ids: ["test"], trials: [], model: "demo", reasoningEffort: "medium" });
  assert.equal(state.warning.value, "MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE");
  assert.equal(state.running.value, false);
  assert.equal(posts, 1);
});

test("a lost start receipt reconnects once by job ID and unmount only disconnects the reader", async ctx => {
  const names = computed(() => new Map([["a", "Alice"]]));
  const ids = [await pelicanServiceId("removed", "demo"), await pelicanServiceId("a", "demo")];
  const selection = { ids, trials: [], model: "demo", reasoningEffort: "medium" };
  const paths: string[] = [];
  let id: string | undefined;
  let reader: AbortSignal | undefined;
  ctx.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    paths.push((init.method ?? "GET") + " " + url.split("/").pop());
    if (url.endsWith("/start")) {
      id = JSON.parse(String(init.body)).id;
      throw Error("lost");
    }
    if (url.endsWith("/current")) return Response.json({ code: 0, data: { job: { ...selection, id, start: 1, running: true } } });
    assert.ok(url.endsWith("/" + id + "/events"));
    reader = init.signal!;
    return new Response(new ReadableStream({ start(controller) {
      reader!.addEventListener("abort", () => controller.close());
    } }));
  });
  const scope = effectScope();
  const state = scope.run(() => usePelicanJob(names, t, String, () => {}))!;
  await Promise.all([state.sync(selection), state.sync(selection)]);
  assert.equal(state.running.value, true);
  assert.deepEqual(state.rows.value.map(r => r.name), ["Alice"]);
  assert.equal(state.rows.value[0]?.service, ids[1]);
  state.markViewed(id!);
  assert.equal(state.unseen.value, true);
  scope.stop();
  assert.equal(reader?.aborted, true);
  assert.deepEqual(paths, ["POST start", "GET current", "GET events"]);
});
