import assert from "node:assert/strict";
import test from "node:test";
import { createSSRApp, h } from "vue";
import { renderToString } from "@vue/server-renderer";
import { createPersonaService, providePersonaService, usePersonaService } from "../src/roleClient/personaServiceClient";
import { useMessageReadSource } from "../src/messageServices/source";
import { createPersonaAvatarClient } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaAvatarClient";
import { createPersonaVoiceIdentityClient } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaVoiceIdentityClient";
import { createPersonaIdentityRelationClient } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaIdentityRelationClient";
import { createDesktopPetClient } from "../src/desktopPetClient";

test("shared role views and message history keep the mounted source without leaking it to siblings", async () => {
  const sources: string[] = [];
  const Reader = {
    setup() {
      const role = usePersonaService();
      const messages = useMessageReadSource();
      assert.equal(messages.deviceId, role.deviceId);
      if (role.deviceId) assert.equal(messages.fetch, role.fetch);
      sources.push(role.path("/api/roles/same/chat-history"));
      return () => null;
    }
  };
  function scoped(device: string) {
    return { setup() { providePersonaService(device); return () => h(Reader); } };
  }
  const app = createSSRApp({ render: () => h("main", [h(scoped("first")), h(Reader), h(scoped("second"))]) });
  await renderToString(app);
  assert.deepEqual(sources, [
    "/api/rabilink/peer/http/first/manager/api/roles/same/chat-history",
    "/api/roles/same/chat-history",
    "/api/rabilink/peer/http/second/manager/api/roles/same/chat-history"
  ]);
});

test("persona reads and every write method use the selected PC's full Manager transport", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ code: 0, data: { binding: {} } }), { headers: { "content-type": "application/json" } });
  };
  const service = createPersonaService("source:a", fetch);
  await createPersonaAvatarClient(service.fetch).upload("same-role", new File(["image"], "avatar.png", { type: "image/png" }));
  await createPersonaAvatarClient(service.fetch).remove("same-role");
  await createPersonaVoiceIdentityClient(service.fetch).identities("same-role");
  await createPersonaVoiceIdentityClient(service.fetch).update("same-role", {} as never);
  await createPersonaIdentityRelationClient(service.fetch).update("same-role", {} as never);
  await createDesktopPetClient(service.fetch).update("same-role", {});
  assert.deepEqual(calls.map(call => call.init?.method || "GET"), ["PUT", "DELETE", "GET", "PUT", "PUT", "PATCH"]);
  assert.ok(calls.every(call => call.url.startsWith("/api/rabilink/peer/http/source%3Aa/manager/api/")));
  assert.ok(calls.every(call => !call.url.includes("/persona/api/")));
  assert.equal(calls[0].init?.headers && (calls[0].init.headers as Record<string, string>)["content-type"], "image/png");
});

test("same-name personas retain independent source identities, cache keys and local request paths", async () => {
  const paths: string[] = [];
  const fetch: typeof globalThis.fetch = async input => { paths.push(String(input)); return new Response("{}"); };
  const a = createPersonaService("a", fetch), b = createPersonaService("b", fetch), local = createPersonaService("", fetch);
  for (const service of [a, b, local]) await service.fetch("/api/roles/same-role/configuration", { method: "PUT", body: "{}" });
  assert.deepEqual(paths, ["/api/rabilink/peer/http/a/manager/api/roles/same-role/configuration", "/api/rabilink/peer/http/b/manager/api/roles/same-role/configuration", "/api/roles/same-role/configuration"]);
  assert.equal(new Set([a.cacheKey("same-role"), b.cacheKey("same-role"), local.cacheKey("same-role")]).size, 3);
  assert.equal(a.path("/meta"), "/api/rabilink/peer/http/a/manager/meta");
  assert.equal(a.path("https://example.com/image.png"), "https://example.com/image.png");
  assert.equal(a.path("/api/rabilink/peer/http/b/manager/meta"), "/api/rabilink/peer/http/b/manager/meta");
});

test("a failed remote write never retries against the local same-name persona", async () => {
  const paths: string[] = [];
  const service = createPersonaService("offline", async input => { paths.push(String(input)); throw new Error("offline"); });
  await assert.rejects(createPersonaAvatarClient(service.fetch).remove("same-role"), /offline/);
  assert.deepEqual(paths, ["/api/rabilink/peer/http/offline/manager/api/roles/same-role/avatar"]);
});
