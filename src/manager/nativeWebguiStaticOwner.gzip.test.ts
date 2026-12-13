import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { NativeWebguiStaticOwner } from "./nativeWebguiStaticOwner.js";
import type { ApiHttpProxyInput } from "./apiOperationContract.js";
import { buildWebPatch, type WebPatchManifest } from "./webPatchCatalog.js";
import type { WebPatchService } from "./webPatchService.js";

const assetName = "main-abcdef12.js";
const published = Buffer.from("export const fixture = 'static';\n".repeat(1000));
const compressed = gzipSync(published);

async function fixture(t: TestContext) {
  const temporary = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temporary, "rabi-static-gzip-test-"));
  assert.equal(path.dirname(await fs.realpath(directory)), temporary);
  let listener: http.Server | undefined;
  t.after(async () => {
    if (listener) {
      listener.closeAllConnections();
      await new Promise<void>(resolve => listener!.close(() => resolve()));
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  const webuiDistPath = path.join(directory, "ribiwebgui", "dist");
  const candidates = path.join(directory, "candidates");
  const rawAsset = path.join(webuiDistPath, "assets", assetName);
  await fs.mkdir(path.dirname(rawAsset), { recursive: true });
  for (const root of ["dist/plugins/packages", "assets", "docs"]) await fs.mkdir(path.join(directory, root), { recursive: true });
  await fs.writeFile(rawAsset, published);
  await fs.writeFile(rawAsset + ".gz", compressed);
  await fs.writeFile(path.join(webuiDistPath, "index.html"), "<html></html>");
  await fs.writeFile(path.join(directory, "docs", "fixture.md"), "Web release fixture.");
  const revision = await buildWebPatch(directory, candidates);
  const patchAsset = path.join(candidates, revision, "web", "assets", assetName);
  const manifest: WebPatchManifest = JSON.parse(await fs.readFile(path.join(candidates, revision, "manifest.json"), "utf8"));
  assert.ok(manifest.files.some(file => file.path === "web/assets/" + assetName + ".gz" && file.size === compressed.length));
  const owner = new NativeWebguiStaticOwner({
    packageRoot: directory, webuiDistPath, isControlPath: () => false,
    patches: { candidates, status: () => ({ backend: manifest.backend }) as ReturnType<WebPatchService["status"]>,
      staticManifest: async () => manifest }
  });
  let completion: Promise<void> = Promise.resolve();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    const controller = new AbortController();
    response.once("close", () => { if (!response.writableFinished) controller.abort(); });
    const input: ApiHttpProxyInput = {
      request, response, url, path: {}, query: {}, signal: controller.signal,
      assertCurrent() { controller.signal.throwIfAborted(); }, prepareResponse() {}
    };
    completion = (url.pathname.startsWith("/_rabiroute/web/") ? owner.patch(input) : owner.fallback(input)).catch(error => {
      if (!response.headersSent) response.writeHead(500).end(String(error));
      else response.destroy(error);
    });
  });
  listener = server;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  async function get(resource: string, accept: string, method = "GET") {
    const result = await new Promise<{ status?: number; encoding?: string; vary?: string; body: Buffer }>((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, path: resource, method, headers: { "accept-encoding": accept } }, response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode, encoding: response.headers["content-encoding"],
          vary: response.headers.vary, body: Buffer.concat(chunks) }));
      });
      request.on("error", reject);
      request.end();
    });
    await completion;
    assert.equal(owner.activeFileCount(), 0);
    return result;
  }
  return { get, rawAsset, patchAsset, manifest, revision };
}

test("native distribution gzip requires the current original and ignores a stale optional sidecar", async t => {
  const { get, rawAsset } = await fixture(t);
  const resource = "/assets/" + assetName;
  const gzip = await get(resource, "gzip");
  assert.deepEqual(gzip, { status: 200, encoding: "gzip", vary: "Accept-Encoding", body: compressed });
  const original = await get(resource, "gzip;q=0, *;q=1");
  assert.deepEqual(original, { status: 200, encoding: undefined, vary: "Accept-Encoding", body: published });
  await fs.writeFile(rawAsset + ".gz", gzipSync("stale fixture"));
  assert.deepEqual(await get(resource, "gzip"), original);
  await fs.unlink(rawAsset);
  assert.equal((await get(resource, "gzip")).status, 503);
});

test("an invalid immutable gzip variant falls back to the verified original", async t => {
  const { get, patchAsset, manifest, revision } = await fixture(t);
  const resource = `/_rabiroute/web/${revision}/web/assets/${assetName}`;
  const gzip = await get(resource, "gzip", "HEAD");
  assert.deepEqual(gzip, { status: 200, encoding: "gzip", vary: "Accept-Encoding", body: Buffer.alloc(0) });
  await fs.writeFile(patchAsset + ".gz", gzipSync("invalid fixture"));
  assert.deepEqual(await get(resource, "gzip"), { status: 200, encoding: undefined, vary: "Accept-Encoding", body: published });
  manifest.files = manifest.files.filter(file => file.path !== "web/assets/" + assetName);
  assert.equal((await get(resource, "gzip")).status, 404);
});
