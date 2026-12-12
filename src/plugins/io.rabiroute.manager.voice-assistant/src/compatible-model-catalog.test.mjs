import assert from "node:assert/strict";
import test from "node:test";
import { compatibleModelsEndpoint, createCompatibleCatalog, isDiscoverableCompatibleConnection, normalizeCompatibleCatalog } from "./compatible-model-catalog.mjs";

test("derives the sibling models endpoint from a chat completions endpoint", () => {
  assert.equal(compatibleModelsEndpoint("http://127.0.0.1:18777/v1/chat/completions"), "http://127.0.0.1:18777/v1/models");
  assert.equal(compatibleModelsEndpoint("https://opencode.ai/inference/go/openai/v1/chat/completions"),
    "https://opencode.ai/inference/go/openai/v1/models");
  assert.equal(compatibleModelsEndpoint("https://api.example.test/v1/chat/completions/"), "https://api.example.test/v1/models");
  // Anything that is not an http(s) completion endpoint has no discoverable catalog.
  assert.equal(compatibleModelsEndpoint("codebuddy://cn"), undefined);
  assert.equal(compatibleModelsEndpoint("https://api.example.test/v1"), undefined);
  assert.equal(compatibleModelsEndpoint(undefined), undefined);
});

test("only llm compatible connections with a derivable catalog are discovered", () => {
  assert.equal(isDiscoverableCompatibleConnection({ kind: "llm", provider: "compatible", endpoint: "http://127.0.0.1:18777/v1/chat/completions" }), true);
  assert.equal(isDiscoverableCompatibleConnection({ kind: "tts", provider: "compatible", endpoint: "http://127.0.0.1:18777/v1/chat/completions" }), false);
  assert.equal(isDiscoverableCompatibleConnection({ kind: "llm", provider: "autodl-comfyui", endpoint: "https://autodl.art/v1/chat/completions" }), false);
});

test("keeps every chat model, drops non-chat entries and duplicates", () => {
  const rows = normalizeCompatibleCatalog({ data: [
    { id: "glm-5.3", type: "chat", name: "GLM 5.3" },
    { id: "glm-5.3", type: "chat" },
    { id: "embed-1", type: "embedding" },
    { id: "plain-model" },
    { id: "" },
  ] });
  assert.deepEqual(rows, [{ model: "glm-5.3", modelLabel: "GLM 5.3" }, { model: "plain-model", modelLabel: "plain-model" }]);
  assert.throws(() => normalizeCompatibleCatalog({ nope: true }), /COMPATIBLE_MODELS_INVALID/);
});

test("a connection lists its full catalog and reuses the cached result", async () => {
  let calls = 0;
  const rows = Array.from({ length: 31 }, (_, index) => ({ id: `model-${index}`, type: "chat" }));
  const catalog = createCompatibleCatalog({
    fetcher: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ data: rows }) }; },
  });
  const connection = { id: "c1", kind: "llm", provider: "compatible", endpoint: "http://127.0.0.1:18777/v1/chat/completions" };
  const first = await catalog.models(connection, () => "key");
  assert.equal(first.length, 31);
  const second = await catalog.models(connection, () => "key");
  assert.equal(second.length, 31);
  assert.equal(calls, 1, "a warm catalog must not re-query the service");
});

test("a failing catalog keeps the connection usable instead of throwing", async () => {
  const catalog = createCompatibleCatalog({
    fetcher: async () => ({ ok: false, status: 500, body: { cancel: async () => {} } }),
  });
  const connection = { id: "c2", kind: "llm", provider: "compatible", endpoint: "https://example.test/v1/chat/completions" };
  // The caller keeps its saved single-model row, so this must resolve as empty.
  assert.deepEqual(await catalog.models(connection, () => undefined), []);
});

test("a network failure resolves as empty and retries later without throwing", async () => {
  let calls = 0;
  const catalog = createCompatibleCatalog({
    now: () => 0,
    retryMs: 10_000,
    fetcher: async () => { calls += 1; throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); },
  });
  const connection = { id: "c4", kind: "llm", provider: "compatible", endpoint: "https://offline.test/v1/chat/completions" };
  assert.deepEqual(await catalog.models(connection, () => undefined), []);
  // Within the retry window a second read must not hit the network again.
  assert.deepEqual(await catalog.models(connection, () => undefined), []);
  assert.equal(calls, 1);
});

test("a public catalog is read even without a key", async () => {
  let authorization;
  const catalog = createCompatibleCatalog({
    fetcher: async (_url, options) => { authorization = options.headers.authorization; return { ok: true, status: 200, json: async () => ({ data: [{ id: "free-model" }] }) }; },
  });
  const connection = { id: "c3", kind: "llm", provider: "compatible", endpoint: "https://opencode.ai/inference/go/openai/v1/chat/completions" };
  assert.deepEqual(await catalog.models(connection, () => undefined), [{ model: "free-model", modelLabel: "free-model" }]);
  assert.equal(authorization, undefined, "no key means no authorization header");
});

test("reads the machine's existing OpenCode credential, and stays quiet when absent", async () => {
  const { readLocalOpenCodeCredential } = await import("./opencode-go.mjs");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = await mkdtemp(join(tmpdir(), "opencode-cred-"));
  try {
    // No client login on this machine: no credential, no throw.
    assert.equal(readLocalOpenCodeCredential(home), undefined);
    // A machine where OpenCode itself signed in must be usable without reconfiguring RabiRoute.
    await mkdir(join(home, ".local", "share", "opencode"), { recursive: true });
    await writeFile(join(home, ".local", "share", "opencode", "auth.json"),
      JSON.stringify({ "opencode-go": { type: "api", key: "oc_sk_fixture" } }));
    assert.equal(readLocalOpenCodeCredential(home), "oc_sk_fixture");
    // A malformed file is ignored instead of breaking model listing.
    await writeFile(join(home, ".local", "share", "opencode", "auth.json"), "{not json");
    assert.equal(readLocalOpenCodeCredential(home), undefined);
  } finally { await rm(home, { recursive: true, force: true }); }
});
