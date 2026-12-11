import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import {
  OPENHANDS_DEFAULT_BASE_URL,
  OPENHANDS_MIN_NODE_MAJOR,
  buildOpenHandsMessageBody,
  buildOpenHandsStartBody,
  classifyOpenHandsFailure,
  describeOpenHandsTriState,
  detectOpenHandsLaunch,
  findOpenHandsOnPath,
  nodeSatisfiesOpenHands,
  normalizeBaseUrl,
  normalizeWorkspacePath,
  openHandsNextStep,
  openhandsUrl,
  parseOpenHandsAlive,
  parseOpenHandsConversation,
  parseOpenHandsConversationPage,
  planOpenHandsDelivery,
  resolveOpenHandsStateDir
} from "./openhandsContract.js";

const noFile = () => false;

test("base URL normalization accepts the documented local default and bare host:port", () => {
  assert.equal(normalizeBaseUrl(undefined), OPENHANDS_DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl("   "), OPENHANDS_DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl("127.0.0.1:8000"), "http://127.0.0.1:8000");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8000///"), "http://127.0.0.1:8000");
  assert.equal(normalizeBaseUrl("https://agent.example.com/proxy"), "https://agent.example.com/proxy");
  assert.throws(() => normalizeBaseUrl("ftp://127.0.0.1:8000"), /http 或 https/);
});

test("routes keep the verified /api prefix and drop empty query values", () => {
  assert.equal(openhandsUrl(undefined, "/alive"), `${OPENHANDS_DEFAULT_BASE_URL}/alive`);
  assert.equal(
    openhandsUrl("http://127.0.0.1:8000", "/api/conversations/search", { limit: 100, page_id: undefined }),
    "http://127.0.0.1:8000/api/conversations/search?limit=100"
  );
  assert.equal(
    openhandsUrl("http://127.0.0.1:8000", "/api/conversations/search", { limit: 5, page_id: "p2" }),
    "http://127.0.0.1:8000/api/conversations/search?limit=5&page_id=p2"
  );
});

test("Windows workspace paths normalize like the CLI does", () => {
  const userPath = path.join("C:", "work", "project");
  const normalized = normalizeWorkspacePath(`${userPath}${path.sep}`);
  assert.ok(normalized.endsWith("/work/project"));
  assert.equal(normalizeWorkspacePath(""), "");
  assert.equal(normalizeWorkspacePath(undefined), "");
});

test("a conversation page exposes full ids, names, workspace and broken items", () => {
  const page = parseOpenHandsConversationPage({
    items: [
      {
        id: "8f14e45f-ceea-467a-9a4d-9d3d4f0c2a11",
        title: "修一个 bug",
        workspace: { working_dir: "D:\\work\\sample" },
        updated_at: "2026-12-09T12:00:00Z",
        created_at: "2026-12-08T12:00:00Z",
        execution_status: "idle",
        runtime_info: { available: true }
      },
      { title: "缺少 id，必须丢弃" }
    ],
    next_page_id: "page-2",
    broken_items: [{ id: "deadbeef-0000-0000-0000-000000000000", reason: "state" }]
  });
  assert.equal(page.conversations.length, 1);
  const [conversation] = page.conversations;
  assert.equal(conversation!.id, "8f14e45f-ceea-467a-9a4d-9d3d4f0c2a11");
  assert.equal(conversation!.name, "修一个 bug");
  assert.equal(conversation!.workspacePath, "D:\\work\\sample");
  assert.equal(conversation!.executionStatus, "idle");
  assert.equal(conversation!.live, true);
  assert.equal(page.nextPageId, "page-2");
  assert.deepEqual(page.brokenIds, ["deadbeef-0000-0000-0000-000000000000"]);
});

test("a conversation without a title still gets a stable display name", () => {
  const conversation = parseOpenHandsConversation({ id: "0123456789ab", execution_status: "running", runtime_info: { available: false } });
  assert.equal(conversation!.name, "OpenHands 01234567");
  assert.equal(conversation!.live, false);
});

test("malformed page payloads degrade to an empty page instead of throwing", () => {
  assert.deepEqual(parseOpenHandsConversationPage(undefined), { conversations: [], brokenIds: [] });
  assert.deepEqual(parseOpenHandsConversationPage({ items: "nope" }), { conversations: [], brokenIds: [] });
});

test("delivery bodies follow the verified SendMessageRequest and StartConversationRequest shapes", () => {
  assert.deepEqual(buildOpenHandsMessageBody("你好"), {
    role: "user",
    content: [{ type: "text", text: "你好" }],
    run: true
  });
  assert.equal(buildOpenHandsMessageBody("你好", { run: false }).run, false);

  const start = buildOpenHandsStartBody({
    conversationId: "4f6a9d0e-1111-4222-8333-444455556666",
    workspace: "D:\\work\\sample",
    message: "继续",
    title: "OpenHands"
  });
  assert.equal(start.conversation_id, "4f6a9d0e-1111-4222-8333-444455556666");
  assert.deepEqual(start.workspace, { working_dir: "D:\\work\\sample" });
  assert.equal(start.title, "OpenHands");
  assert.deepEqual(start.initial_message, { role: "user", content: [{ type: "text", text: "继续" }], run: true });
});

test("a create body refuses to guess the working directory", () => {
  assert.throws(() => buildOpenHandsStartBody({ conversationId: "id", workspace: "  ", message: "x" }), /工作目录/);
  assert.throws(() => buildOpenHandsStartBody({ conversationId: "", workspace: "C:\\x", message: "x" }), /会话 ID/);
});

test("delivery plans keep bound targets and derive a stable create id per delivery", () => {
  const bound = planOpenHandsDelivery({ boundConversationId: " bound-id ", baseUrl: "http://x:1" });
  assert.deepEqual(bound, { mode: "resume", conversationId: "bound-id", baseUrl: "http://x:1" });

  const request = { deliveryId: "delivery-one", workspace: " C:\\w ", baseUrl: "http://x:1" };
  const first = planOpenHandsDelivery(request);
  assert.equal(first.mode, "create");
  assert.equal(first.workspace, "C:\\w");
  assert.match(first.conversationId, /^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(planOpenHandsDelivery(request), first);
  assert.notEqual(planOpenHandsDelivery({ ...request, deliveryId: "delivery-two" }).conversationId, first.conversationId);

  const fresh = planOpenHandsDelivery({ baseUrl: "http://x:1", generateId: () => "fresh" });
  assert.equal(fresh.conversationId, "fresh");
  assert.equal(fresh.mode, "create");
});

test("health parsing distinguishes ok, unauthorized and failures", () => {
  assert.deepEqual(parseOpenHandsAlive(200, { status: "ok" }), { healthy: true, detail: "Agent Server 已响应健康检查。" });
  assert.equal(parseOpenHandsAlive(401, undefined).healthy, false);
  assert.match(parseOpenHandsAlive(401, undefined).detail, /鉴权/);
  assert.equal(parseOpenHandsAlive(503, undefined).healthy, false);
  assert.match(parseOpenHandsAlive(503, undefined).detail, /503/);
});

test("failures classify into actionable categories", () => {
  assert.equal(classifyOpenHandsFailure({ timedOut: true })?.class, "timeout");
  assert.equal(classifyOpenHandsFailure({ unreachable: true })?.class, "service");
  assert.equal(classifyOpenHandsFailure({ status: 401 })?.class, "auth");
  assert.equal(classifyOpenHandsFailure({ status: 404 })?.class, "session");
  assert.equal(classifyOpenHandsFailure({ status: 409 })?.class, "turn");
  assert.match(classifyOpenHandsFailure({ status: 409 })!.message, /gateway run/);
  const rateLimited = classifyOpenHandsFailure({ status: 429 })!;
  assert.equal(rateLimited.class, "turn");
  assert.match(rateLimited.message, /已保存/);
  assert.match(rateLimited.repair, /不要重发/);
  assert.equal(classifyOpenHandsFailure({ status: 412 })?.class, "protocol");
  assert.equal(classifyOpenHandsFailure({ status: 422 })?.class, "protocol");
  assert.equal(classifyOpenHandsFailure({ status: 502 })?.class, "service");
  assert.equal(classifyOpenHandsFailure({ status: 200 }), undefined);
});

test("the three actionable states never treat a port as installation", () => {
  assert.equal(describeOpenHandsTriState({ cli: false, service: false, stateDir: false }), "not-installed");
  assert.equal(describeOpenHandsTriState({ cli: true, service: false, stateDir: false }), "service-stopped");
  assert.equal(describeOpenHandsTriState({ cli: false, service: false, stateDir: true }), "service-stopped");
  assert.equal(describeOpenHandsTriState({ cli: false, service: true, stateDir: false }), "online");

  const notInstalled = openHandsNextStep({ cli: false, service: false, stateDir: false, dockerCli: false, stateDirPath: "C:\\Users\\x\\.openhands" });
  assert.equal(notInstalled.state, "not-installed");
  assert.ok(notInstalled.commands.some(command => command.includes("@openhands/agent-canvas")));
  assert.ok(notInstalled.commands.some(command => command.startsWith("docker run")));

  const stopped = openHandsNextStep({ cli: true, service: false, stateDir: true, dockerCli: true, stateDirPath: "C:\\Users\\x\\.openhands" });
  assert.equal(stopped.state, "service-stopped");
  assert.ok(stopped.commands.includes("agent-canvas"));
  assert.ok(stopped.commands.some(command => command.includes("openhands.agent_server")));

  const online = openHandsNextStep({ cli: true, service: true, stateDir: true, dockerCli: true, stateDirPath: "C:\\Users\\x\\.openhands" });
  assert.equal(online.state, "online");
  assert.deepEqual(online.commands, []);
});

test("launcher detection reads PATH and the npm global layout without spawning", () => {
  assert.deepEqual(detectOpenHandsLaunch({ env: {}, platform: "win32", isFile: noFile }), { kind: "none" });

  const env = { APPDATA: "C:\\Users\\x\\AppData\\Roaming", PATH: "" };
  const npmShim = path.join("C:\\Users\\x\\AppData\\Roaming", "npm", "agent-canvas.cmd");
  assert.deepEqual(
    detectOpenHandsLaunch({ env, platform: "win32", isFile: file => file === npmShim }),
    { kind: "cli", command: npmShim }
  );

  const pathShim = path.join("C:\\tools", "openhands.cmd");
  assert.equal(findOpenHandsOnPath({ env: { PATH: `C:\\tools;D:\\other` }, platform: "win32", isFile: file => file === pathShim }), pathShim);
  assert.equal(findOpenHandsOnPath({ env: { PATH: "/usr/bin:/usr/local/bin" }, platform: "linux", isFile: file => file === "/usr/local/bin/agent-canvas" }), "/usr/local/bin/agent-canvas");
  assert.equal(findOpenHandsOnPath({ env: {}, platform: "linux", isFile: noFile }), undefined);
});

test("Node version and state directory facts match the canvas requirements", () => {
  assert.equal(nodeSatisfiesOpenHands("v24.22.3"), true);
  assert.equal(nodeSatisfiesOpenHands("24.0.0"), true);
  assert.equal(nodeSatisfiesOpenHands("v22.11.0"), false);
  assert.equal(nodeSatisfiesOpenHands(undefined), false);
  assert.equal(OPENHANDS_MIN_NODE_MAJOR, 24);
  assert.equal(resolveOpenHandsStateDir("C:\\Users\\x"), path.join("C:\\Users\\x", ".openhands"));
});
