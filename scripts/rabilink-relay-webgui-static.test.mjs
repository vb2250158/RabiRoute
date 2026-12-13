import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`relay exited with code ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // Relay is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("relay did not become healthy");
}

test("remote WebGUI serves authenticated reports and caches versioned assets per PC", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-relay-webgui-static-"));
  const dataDirectory = path.join(directory, "data");
  const webguiDirectory = path.join(directory, "webgui");
  fs.mkdirSync(path.join(webguiDirectory, "reports"), { recursive: true });
  fs.mkdirSync(path.join(webguiDirectory, "assets"));
  fs.writeFileSync(path.join(webguiDirectory, "index.html"), "<!doctype html><html><head></head><body>WebGUI</body></html>");
  fs.writeFileSync(path.join(webguiDirectory, "reports", "sample.html"), "<!doctype html><title>Speech report</title>");
  const source = `const logo = '/assets/logo.svg';\n${"/* original fixture bytes */\n".repeat(1200)}`;
  const css = ".fixture { line-height: 1.25; color: currentColor; }\n".repeat(700);
  fs.writeFileSync(path.join(webguiDirectory, "assets", "app-abcdefgh.js"), source);
  fs.writeFileSync(path.join(webguiDirectory, "assets", "app-abcdefgh.css"), css);
  const compressedCss = gzipSync(css, { level: 1 });
  fs.writeFileSync(path.join(webguiDirectory, "assets", "app-abcdefgh.css.gz"), compressedCss);
  fs.writeFileSync(path.join(webguiDirectory, "assets", "status.js"), "const state = 'before';");

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RABILINK_RELAY_DATA_DIR: dataDirectory,
      RABILINK_RELAY_WEBGUI_DIST_DIR: webguiDirectory
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  try {
    await waitForHealth(baseUrl, child);
    const accountResponse = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "docs-test", password: "strong-test-password" })
    });
    assert.equal(accountResponse.status, 200);
    const cookie = String(accountResponse.headers.get("set-cookie") || "").split(";")[0];

    const appResponse = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Docs app" })
    });
    assert.equal(appResponse.status, 200);
    const token = (await appResponse.json()).app.token;

    const workerResponse = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-docs&deviceGuid=guid-docs&deviceName=Docs%20PC&capabilities=webgui&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal(workerResponse.status, 200);
    const secondWorker = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-other&deviceGuid=guid-other&deviceName=Other%20PC&capabilities=webgui&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal(secondWorker.status, 200);

    const remotePrefix = `${baseUrl}/manage/docs-test/guid-docs`;
    const indexResponse = await fetch(`${remotePrefix}/`, { headers: { cookie } });
    assert.equal(indexResponse.status, 200);
    assert.equal(indexResponse.headers.get("cache-control"), "no-store");
    assert.match(await indexResponse.text(), /<base href="\/manage\/docs-test\/guid-docs\/">/);

    const asset = `${remotePrefix}/assets/app-abcdefgh.js`;
    const gzipHeaders = { cookie, "accept-encoding": "gzip" };
    const requests = await Promise.all([fetch(asset, { headers: gzipHeaders }), fetch(asset, { headers: gzipHeaders })]);
    for (const response of requests) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-cache");
      assert.equal(response.headers.get("content-encoding"), "gzip");
      assert.equal(response.headers.get("vary"), "Cookie, Authorization, X-RabiLink-Admin-Auth, Accept-Encoding");
      assert.equal(await response.text(), source.replace("/assets/logo.svg", "/manage/docs-test/guid-docs/assets/logo.svg"));
    }
    const otherAsset = await fetch(`${baseUrl}/manage/docs-test/guid-other/assets/app-abcdefgh.js`, { headers: gzipHeaders });
    assert.equal(otherAsset.status, 200);
    assert.equal(await otherAsset.text(), source.replace("/assets/logo.svg", "/manage/docs-test/guid-other/assets/logo.svg"));
    const rawAsset = await fetch(asset, { headers: { cookie, "accept-encoding": "gzip;q=0, identity" } });
    assert.equal(rawAsset.headers.get("content-encoding"), null);
    assert.match(await rawAsset.text(), /\/manage\/docs-test\/guid-docs\/assets\/logo\.svg/);
    const fontStyle = await fetch(`${remotePrefix}/assets/app-abcdefgh.css`, { headers: gzipHeaders });
    assert.equal(fontStyle.headers.get("content-encoding"), "gzip");
    assert.equal(Number(fontStyle.headers.get("content-length")), compressedCss.length);
    assert.equal(await fontStyle.text(), css);
    const assetHead = await fetch(asset, { method: "HEAD", headers: gzipHeaders });
    assert.equal(assetHead.headers.get("content-encoding"), "gzip");
    assert.equal(await assetHead.text(), "");
    const anonymousAsset = await fetch(asset, { redirect: "manual" });
    assert.equal(anonymousAsset.status, 302);
    const otherAccount = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "other-test", password: randomUUID() })
    });
    assert.equal(otherAccount.status, 200);
    const otherCookie = otherAccount.headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(asset, { method: "HEAD", headers: { cookie: otherCookie } })).status, 403);
    const mutablePath = `${remotePrefix}/assets/status.js`;
    const mutable = await fetch(mutablePath, { headers: gzipHeaders });
    assert.equal(mutable.headers.get("cache-control"), "no-store");
    assert.equal(await mutable.text(), "const state = 'before';");
    fs.writeFileSync(path.join(webguiDirectory, "assets", "status.js"), "const state = 'after';");
    assert.equal(await (await fetch(mutablePath, { headers: gzipHeaders })).text(), "const state = 'after';");

    const reportResponse = await fetch(`${remotePrefix}/reports/sample.html`, { headers: { cookie } });
    assert.equal(reportResponse.status, 200);
    assert.equal(reportResponse.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(reportResponse.headers.get("cache-control"), "no-store");
    assert.match(await reportResponse.text(), /Speech report/);

    const reportHead = await fetch(`${remotePrefix}/reports/sample.html`, { method: "HEAD", headers: { cookie } });
    assert.equal(reportHead.status, 200);
    assert.equal(await reportHead.text(), "");

    const missingResponse = await fetch(`${remotePrefix}/reports/missing.html`, { headers: { cookie } });
    assert.equal(missingResponse.status, 404);
    const traversalResponse = await fetch(`${remotePrefix}/reports/%252e%252e%252findex.html`, { headers: { cookie } });
    assert.equal(traversalResponse.status, 404);
    const anonymousResponse = await fetch(`${remotePrefix}/reports/sample.html`, { redirect: "manual" });
    assert.equal(anonymousResponse.status, 302);
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode != null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2000);
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
  assert.equal(stderr.includes("SyntaxError"), false, stderr);
});
