import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const folder = fileURLToPath(new URL("../src/plugins/io.rabiroute.manager.wearable-companion/resources/", import.meta.url));
const shell = process.platform === "win32" ? "pwsh.exe" : "pwsh";
const missing = spawnSync(shell, ["-Version"], { windowsHide: true }).error?.code === "ENOENT";

test("companion pauses on a failed local probe and still rejects changed Manager identities", { skip: missing }, async t => {
  const requests = [];
  const scenarios = ["timeout", 503, 429, "starting", "healthy", "degraded", "foreign", "address", 409, 403, "incomplete"];
  const server = http.createServer((req, res) => {
    const scenario = scenarios[requests.length];
    requests.push([req.method, req.url, req.headers["x-rabiroute-expected-application-generation-id"], req.headers["x-rabiroute-expected-manager-instance-id"]]);
    if (scenario === "timeout") return;
    res.setHeader("content-type", "application/json");
    if (typeof scenario === "number") { res.writeHead(scenario); res.end("{}"); return; }
    res.end(JSON.stringify({
      managerBaseUrl: scenario === "address" ? url + "/other" : url,
      applicationGenerationId: scenario === "foreign" ? "other" : "fixture-app",
      managerInstanceId: scenario === "incomplete" ? undefined : "fixture-manager",
      health: { live: scenario !== "starting", state: scenario === "degraded" ? "degraded" : "healthy" }
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const command = `
    $ErrorActionPreference = "Stop"
    . $env:RABI_FIXTURE_RESOLVER
    foreach ($n in 1..${scenarios.length}) {
      try {
        $target = Resolve-RabiRouteHostManagerIdentity -ManagerUrl $env:RABI_FIXTURE_URL -ApplicationGenerationId fixture-app -ManagerInstanceId fixture-manager
        if ($target.ManagerInstanceId -ne "fixture-manager") { throw "wrong identity" }
        "ok"
      } catch {
        if ($_.Exception.Data["RabiRoute.Companion.ProbeUnavailable"] -eq $true) { "pause" }
        elseif ($_.Exception.Message -match "identity|fenced") { "stale" }
        else { throw }
      }
    }
  `;
  const { stdout } = await promisify(execFile)(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true, timeout: 90_000, env: { ...process.env,
      RABI_FIXTURE_RESOLVER: path.join(folder, "Resolve-RabiRouteHostManagerUrl.ps1"), RABI_FIXTURE_URL: url }
  });
  assert.deepEqual(requests, scenarios.map(() => ["GET", "/meta", "fixture-app", "fixture-manager"]));
  assert.deepEqual(stdout.trim().split(/\r?\n/), ["pause", "pause", "pause", "pause", "ok", "ok", "stale", "stale", "stale", "stale", "stale"]);
});
