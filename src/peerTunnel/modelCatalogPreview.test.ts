import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { createManagerTransportIdentity } from "../manager/managerTransportIdentity.js";
import { createPeerModelCatalogPreview, PeerModelCatalogIdentityUnavailable } from "./modelCatalogPreview.js";

test("only the original credential and exact authenticated target can fill a reusable model preview", async t => {
  let current = "credential-one";
  let guid = "22222222-2222-4222-8222-222222222222";
  let managerInstanceId = "fixture-manager-one", applicationGenerationId = "fixture-generation-one", metadataRevision = "1";
  let legacy = false, denied = false, metaStatus = 200;
  let hold: (() => void) | undefined, received: (() => void) | undefined;
  const manager = createManagerTransportIdentity(() => ({ applicationGenerationId, managerInstanceId, metadataRevision }));
  const json = (response: ServerResponse, data: object, status = 200) => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
  };
  const remote = createServer(async (request, response) => {
    const context = legacy ? undefined : manager.capture(response);
    if (context && manager.rejectChanged(request, response, context)) return;
    if (request.url === "/meta") return json(response, { rabiGuid: guid, applicationGenerationId, managerInstanceId }, metaStatus);
    if (denied) return json(response, { error:"denied fixture" }, 403);
    if (received) {
      received();
      await new Promise<void>(resolve => { hold = resolve; });
    }
    return json(response, { data: [{ id: "fixture-model" }], name: request.url });
  });
  remote.listen(0, "127.0.0.1");
  await once(remote, "listening");
  t.after(() => { remote.closeAllConnections(); return new Promise<void>(resolve => remote.close(() => resolve())); });
  const { port } = remote.address() as { port: number };
  const seen: Array<{ device: string; path: string; headers: Headers }> = [];
  const owner = createPeerModelCatalogPreview(() => current || undefined, async device => ({
    fingerprint: device + "-fixture-authenticated-key",
    read(pathname, options) {
      seen.push({ device, path: pathname, headers: new Headers(options.headers) });
      return fetch("http://127.0.0.1:" + port + pathname, options);
    }
  }));
  const scope = (await owner.scope("node-one"))!;
  assert.match(scope, /^[0-9a-f]{64}$/);
  assert.equal(await owner.scope("node-one"), scope, "same stable identity across independent page reads");
  const ready = await owner.read("node-one", "cli", scope);
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body, { scope, data: { data: [{ id:"fixture-model" }], name: "/api/video/v2/cli" } });
  assert.equal(seen.at(-1)?.headers.get("x-rabiroute-expected-manager-instance-id"), managerInstanceId);
  assert.equal(seen.at(-1)?.headers.get("x-rabiroute-expected-application-generation-id"), applicationGenerationId);
  assert.equal((await owner.read("node-two", "cli", scope)).status, 409);
  assert.notEqual(await owner.scope("node-two"), scope);
  denied = true;
  assert.equal((await owner.read("node-one", "speech", scope)).status, 403);
  denied = false;
  current = "credential-two";
  await assert.rejects(owner.read("node-one", "cli", scope), /peer_service_denied/);
  const other = (await owner.scope("node-one"))!;
  assert.notEqual(other, scope);
  metadataRevision = "2";
  assert.equal((await owner.read("node-one", "antigravity", other)).status, 409, "changed target policy metadata cannot fill the earlier bucket");
  managerInstanceId = "fixture-manager-two";
  applicationGenerationId = "fixture-generation-two";
  guid = "33333333-3333-4333-8333-333333333333";
  assert.equal((await owner.read("node-one", "cli", other)).status, 409);
  const rebound = (await owner.scope("node-one"))!;
  assert.notEqual(rebound, other, "identifier reuse as another Manager goes to a new bucket");
  const arrived = new Promise<void>(resolve => { received = resolve; });
  const inFlight = assert.rejects(owner.read("node-one", "cli", rebound), /peer_service_denied/);
  await arrived;
  current = "";
  hold!();
  await inFlight;
  received = undefined;
  current = "credential-three";
  metaStatus = 503;
  await assert.rejects(owner.scope("node-one"), PeerModelCatalogIdentityUnavailable);
  metaStatus = 403;
  await assert.rejects(owner.scope("node-one"), /peer_service_denied/);
  metaStatus = 200;
  legacy = true;
  assert.equal(await owner.scope("node-one"), null, "legacy response without a trusted context never enables persistence");
});
