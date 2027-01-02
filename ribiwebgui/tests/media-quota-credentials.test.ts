import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";

const source = readFileSync(new URL("../src/components/MediaQuotaCredentials.vue", import.meta.url), "utf8");
const script = compileScript(parse(source).descriptor, { id: "quota-credentials" });
const code = transformSync(script.content, { loader: "ts", format: "cjs" }).code;

function form(provider: string, credentialSource = "none", fail = false) {
  const props = vue.reactive({ provider, connectionId: "billable", credentialSource });
  const writes: RequestInit[] = [];
  const events: string[] = [];
  const mod = { exports: {} as { default?: { setup: Function } } };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, AbortController, AbortSignal, crypto,
    fetch: async (path: string) => {
      assert.equal(path, "/meta");
      return Response.json({ applicationGenerationId: "generation", managerInstanceId: "manager" });
    },
    require: (name: string) => {
      if (name === "vue") return { ...vue, onBeforeUnmount() {} };
      if (name === "../i18n/index") return { useI18n: () => ({ isEnglish: vue.ref(false) }) };
      if (name === "./apiModelCatalog") return {
        requestApiModel: async (path: string, init: RequestInit) => {
          assert.equal(path, "/api/model-services/provider-quota/credentials");
          writes.push(init);
          if (fail) throw Error("private fixture detail");
          return { credentialSource: JSON.parse(String(init.body)).clear ? "environment" : "saved" };
        }
      };
      throw Error(name);
    },
  });
  const dialog = mod.exports.default!.setup(props, { expose() {}, emit: (event: string) => events.push(event) });
  dialog.open.value = true;
  return { props, dialog, events, writes };
}

test("quota settings bind one write to the current Manager and discard the developer token", async () => {
  const { dialog, events, writes } = form("autodl-comfyui");
  dialog.token.value = " fixture ";
  await Promise.all([dialog.submit(), dialog.submit()]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, "POST");
  assert.equal(writes[0].redirect, "error");
  const headers = new Headers(writes[0].headers);
  assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), "generation");
  assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), "manager");
  assert.ok(headers.get("x-rabiroute-request-id"));
  assert.deepEqual(JSON.parse(String(writes[0].body)), { provider: "autodl-comfyui", connectionId: "billable", token: "fixture" });
  assert.deepEqual(events, ["saved"]);
  assert.equal(dialog.token.value, "");
  assert.equal(dialog.open.value, false);
});

test("speech quota requires a key pair, defaults the project and hides server error details", async () => {
  const { dialog, events, writes } = form("volcengine", "none", true);
  dialog.accessKeyId.value = "id";
  await dialog.submit();
  assert.equal(writes.length, 0);
  dialog.secretAccessKey.value = "private";
  await dialog.submit();
  assert.deepEqual(JSON.parse(String(writes[0].body)), {
    provider: "volcengine", connectionId: "billable", accessKeyId: "id", secretAccessKey: "private", project: "default"
  });
  assert.equal(dialog.accessKeyId.value + dialog.secretAccessKey.value, "");
  assert.ok(dialog.warning.value);
  assert.doesNotMatch(dialog.warning.value, /private/);
  assert.deepEqual(events, []);
});

test("changing connection while reading identity drops the draft and never posts it to another account", async () => {
  const { props, dialog, writes } = form("autodl-comfyui");
  dialog.token.value = "draft";
  const pending = dialog.submit();
  props.connectionId = "other";
  await pending;
  assert.equal(dialog.token.value, "");
  assert.equal(dialog.open.value, false);
  assert.equal(writes.length, 0);
});

test("removal is restricted to saved credentials and never transmits the draft", async () => {
  for (const source of ["none", "environment", "saved"]) {
    const { dialog, writes } = form("autodl-comfyui", source);
    dialog.token.value = "unsaved";
    dialog.confirming.value = true;
    await dialog.submit();
    if (source !== "saved") assert.equal(writes.length, 0);
    else assert.deepEqual(JSON.parse(String(writes[0].body)), { provider: "autodl-comfyui", connectionId: "billable", clear: true });
  }
});
