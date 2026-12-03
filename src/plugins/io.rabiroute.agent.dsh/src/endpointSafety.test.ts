import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanDshAgentAdapter } from "./agentAdapters/dshManagerApi.js";
import { resolveDshBaseUrl, type DshLocalDiscovery } from "./dshDiscovery.js";

const missing: DshLocalDiscovery = { installed: true, homeDir: "fixture", installCandidates: [], discoveredBaseUrls: [], warnings: [] };
test("DSH unconfigured scan never guesses a port or performs RPC", async () => {
  assert.throws(() => resolveDshBaseUrl(undefined, missing), /not configured or discovered/);
  const result = await scanDshAgentAdapter({ rootDir: process.cwd(), discoverLocalDsh: () => missing,
    checkHttpEndpoint: async () => { throw new Error("No guessed probe"); },
    listDshSessions: async () => { throw new Error("No unconfigured RPC"); } });
  assert.deepEqual(result.agents.dsh.endpoints, []);
  assert.match(result.agents.dsh.warnings!.join(" "), /未配置或发现/);
});

test("DSH preserves an explicit target even if another discovered owner is healthy", async () => {
  const seen: string[] = [];
  const explicit = "http://127.0.0.1:49121";
  await scanDshAgentAdapter({ rootDir: process.cwd(), runtimes: [{ definition: { dshBaseUrl: explicit } }],
    discoverLocalDsh: () => ({ ...missing, discoveredBaseUrls: ["http://127.0.0.1:49122"] }),
    checkHttpEndpoint: async url => url !== explicit,
    listDshSessions: async query => { seen.push(query.baseUrl); return []; } }, { dshBaseUrl: explicit });
  assert.deepEqual(seen, [explicit]);
});

test("DSH distinguishes a stale address from a successfully read empty catalog", async () => {
  const stale = "http://127.0.0.1:49121";
  const local = "http://127.0.0.1:49122";
  const context = {
    rootDir: process.cwd(),
    runtimes: [{ definition: { dshBaseUrl: stale } }],
    discoverLocalDsh: () => ({ ...missing, discoveredBaseUrls: [local] }),
    checkHttpEndpoint: async (url: string) => url === local
  };

  const offline = (await scanDshAgentAdapter(context, { dshBaseUrl: stale })).agents.dsh;
  assert.deepEqual(offline.warnings, [`已保存的 DSH 地址 ${stale} 未响应；本机扫描到 ${local}。请确认实例后选择地址并重新扫描。`]);
  assert.equal(offline.auth, undefined);

  const scannedUrls: string[] = [];
  const connected = (await scanDshAgentAdapter({
    ...context,
    listDshSessions: async ({ baseUrl }) => { scannedUrls.push(baseUrl); return []; }
  })).agents.dsh;
  assert.deepEqual(scannedUrls, [local]);
  assert.equal(connected.auth?.loggedIn, true);
  assert.deepEqual(connected.warnings, ["当前 DSH 会话目录为空；可按名称和工作目录创建会话。"]);
});

test("DSH rechecks its discovered listener once before reporting an outage", async () => {
  const local = "http://127.0.0.1:49122";
  let probes = 0;
  const { agents: { dsh } } = await scanDshAgentAdapter({
    rootDir: process.cwd(),
    discoverLocalDsh: () => ({ ...missing, discoveredBaseUrls: [local] }),
    checkHttpEndpoint: async () => ++probes === 2,
    listDshSessions: async () => [{ id: "session-fixture", name: "Existing task" }]
  });

  assert.equal(probes, 2);
  assert.equal(dsh.endpoints?.[0]?.healthy, true);
  assert.equal(dsh.sessions?.length, 1);
  assert.deepEqual(dsh.warnings, []);
});

test("DSH scan reports authorization from the selected owner's actual session read", async (t) => {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, "dsh-scan-auth-"));
  const previousAuth = process.env.RABI_DSH_AUTH_FILE;
  const previousState = process.env.RABIROUTE_STATE_ROOT;
  const config = path.join(dir, "auth.json");
  const log = path.join(dir, "launch.log");
  process.env.RABI_DSH_AUTH_FILE = config;
  process.env.RABIROUTE_STATE_ROOT = dir;
  t.after(async () => {
    if (previousAuth === undefined) delete process.env.RABI_DSH_AUTH_FILE;
    else process.env.RABI_DSH_AUTH_FILE = previousAuth;
    if (previousState === undefined) delete process.env.RABIROUTE_STATE_ROOT;
    else process.env.RABIROUTE_STATE_ROOT = previousState;
    assert.equal(path.dirname(dir), parent);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const selected = "http://127.0.0.1:49123";
  const other = "http://127.0.0.1:49124";
  await fs.writeFile(config, JSON.stringify({ endpoints: [{ baseUrl: selected, launchLogPath: log }] }));
  await fs.writeFile(log, `dsh web: ${selected}/?token=fixture-token\n`);
  const statuses: number[] = [];
  let exchanges = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, selected);
    if (url.pathname === "/") {
      exchanges += 1;
      return new Response(null, { status: 303, headers: {
        location: "/", "set-cookie": `dsh-auth-fixture=session-${exchanges}; Path=/; HttpOnly`
      } });
    }
    assert.equal(url.pathname, "/api/session/list");
    assert.equal(new Headers(init?.headers).get("cookie"), `dsh-auth-fixture=session-${exchanges}`);
    const request = JSON.parse(String(init?.body));
    assert.equal(request.method, "session/list");
    const status = statuses.shift();
    assert.ok(status);
    if (status !== 200) return new Response(null, { status });
    return Response.json({ rpcId: request.rpcId, result: { ok: true, value: { items: [] } } });
  });
  const scan = async (...responses: number[]) => {
    statuses.push(...responses);
    const result = await scanDshAgentAdapter({
      rootDir: dir,
      discoverLocalDsh: () => ({ ...missing, discoveredBaseUrls: [other] }),
      checkHttpEndpoint: async () => true,
      listDshModels: async () => ({ models: [], warnings: [] }),
      listDshAgentPresets: async () => []
    }, { dshBaseUrl: selected });
    assert.deepEqual(statuses, []);
    assert.ok(result.agents.dsh.endpoints?.some(endpoint => endpoint.url === other && endpoint.healthy));
    return result.agents.dsh;
  };

  assert.equal((await scan(401, 401)).auth?.loggedIn, false);
  assert.equal((await scan(401, 200)).auth?.loggedIn, true);
  assert.equal((await scan(503)).auth, undefined);
  assert.equal(exchanges, 4);
});
