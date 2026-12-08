import { once } from "node:events";
import { assetTypes } from "./assets.mjs";
import { VideoError } from "./service.mjs";
import { modelCallPage } from "./modelCallPage.mjs";

const adminPrefix = "/api/model-services/api-management";
const noStore = { "cache-control": "no-store" };
const unauthorized = { status: 401, headers: { ...noStore, "www-authenticate": 'Bearer realm="RabiRoute Model API"' }, body: { error: "MODEL_API_KEY_REQUIRED" } };
const empty = { type: "object", additionalProperties: false };
const object = { type: "object", additionalProperties: true };
const response = { mediaType: "application/json", schema: object };
const expiryDays = { type: ["integer", "null"], minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const operationPath = (field, pattern) => ({ ...empty, required: [field], properties: { [field]: { type: "string", pattern } } });
const keyPath = operationPath("id", "^[a-f0-9]{32}$");
const jobPath = operationPath("id", "^[a-f0-9-]{36}$");
const json = (properties, required) => ({ kind: "json", maxBytes: 16384, schema: { ...empty, properties, required } });

function expiresAt(days) {
  if (days === null) return null;
  const date = new Date(Date.now() + days * 86_400_000);
  if (!Number.isFinite(date.valueOf()) || date.getUTCFullYear() > 9999) throw new VideoError("有效天数超出支持范围。", 400);
  return date.toISOString();
}

export function createExternalModelOperations({ owner, service, models, catalog, contracts, runtime, keys, endpoints, prefix, videoModels, assertReady }) {
  const operations = [], proxies = [];
  const admission = async input => {
    const key = await keys.authenticate(input.request.headers.authorization);
    if (!key) return;
    let mutationStarted = false;
    const access = {
      get denied() { return !key.active(); },
      get mutationStarted() { return mutationStarted; },
      get modelServicesAllowed() { access.assert(); return true; },
      assert() {
        if (!key.active()) throw Object.assign(new Error("Model API key expired or was deleted."), { code: "VIDEO_REQUEST_FORBIDDEN" });
        assertReady();
      },
      beforeMutation() { access.assert(); mutationStarted = true; }
    };
    return { key, access };
  };

  async function availableModels(access) {
    const [local, hosted] = await Promise.allSettled([models.snapshot(access), videoModels?.listModels() ?? []]);
    access.assert();
    const videoIds = new Set(catalog.models.filter(row => row.mode !== "image").map(row => row.id));
    const localRows = local.status === "fulfilled" ? local.value.models : [];
    const hostedRows = hosted.status === "fulfilled" ? hosted.value : [];
    return {
      models: [
        ...localRows.filter(row => videoIds.has(row.id)).map(row => ({
          id: row.id, name: row.label, provider: "comfyui",
          ready: local.value.runtimeInstalled && (row.installed || Boolean(row.workflows?.some(workflow => workflow.installed))),
          workflows: row.workflows?.filter(workflow => workflow.installed).map(workflow => workflow.id)
        })),
        ...hostedRows.map(row => ({ id: "api:" + row.id, name: row.name, ready: true, provider: "autodl", workflows: [row.model] }))
      ],
      unavailableProviders: [local.status === "rejected" ? "comfyui" : "", hosted.status === "rejected" ? "autodl" : ""].filter(Boolean)
    };
  }

  const contract = (id, method, pathTemplate, description, options = {}) => ({
    operationId: "manager.video.model-api." + id, contractVersion: "1.0.0", method, pathTemplate, exposure: "public", transport: "http",
    description,
    request: { path: options.path ?? empty, query: options.query ?? empty, headers: object, body: options.body ?? { kind: "none" },
      ...(options.deadlineMs ? { deadlineMs: options.deadlineMs } : {}) },
    responses: { [options.status ?? 200]: response, default: response },
    validators: [{ id: "model-api-auth", description: pathTemplate.startsWith(adminPrefix) ? "Authenticated Manager access." : "Requires an active model API Bearer key." }],
    effects: { mode: method === "GET" ? "read" : "model-api-write", description },
    recovery: { strategy: "inspect-original-request", description: "Read back the original key or job. Reuse the generation Idempotency-Key for the same submission." }
  });
  const discovery = title => ({ title, summary: title, category: { id: "model-services", title: "模型服务" }, provider: "video" });
  function add(id, method, suffix, title, invoke, options = {}) {
    const admin = Boolean(options.admin);
    const prepare = async input => {
      if (admin) {
        if (!runtime.localSettingsAllowed(input.request)) return { status: 403, headers: noStore, body: { error: "MODEL_API_ADMIN_REQUIRED" } };
        if (runtime.readOnly && method !== "GET") return { status: 423, headers: noStore, body: { error: "MODEL_API_READ_ONLY" } };
        return async full => {
          const guard = () => {
            assertReady();
            if (!runtime.localSettingsAllowed(full.request)) throw new VideoError("模型 API 管理权限已失效。", 403);
          };
          try {
            guard();
            const body = await invoke(full, { guard, access: { assert: guard } });
            return body == null ? { status: 404, headers: noStore, body: { error: "MODEL_API_KEY_NOT_FOUND" } }
              : { status: options.status ?? 200, headers: noStore, body };
          } catch (error) {
            const result = owner.error(error, undefined, method);
            return { ...result, headers: { ...result.headers, ...noStore } };
          }
        };
      }
      const saved = await admission(input);
      if (!saved) return unauthorized;
      return full => owner.result(saved, method, () => invoke(full, saved), options.status, noStore);
    };
    operations.push({
      contract: contract(id, method, (admin ? adminPrefix : prefix) + suffix, title, options), discovery: discovery(title),
      prepare, async handler(input) { const run = await prepare(input); return typeof run === "function" ? run(input) : run; }
    });
  }
  add("settings", "GET", "", "查看模型 API 管理", async (_, { access }) => {
    const [rows, catalog] = await Promise.all([keys.list(), availableModels(access)]);
    access.assert();
    return { keys: rows, endpoints: endpoints(), ...catalog };
  }, { admin: true });
  add("call-history", "GET", "/calls", "查询模型调用记录", async (input, { guard }) => {
    const keyNames = new Map((await keys.list()).map(row => [row.id, row.name]));
    guard();
    return modelCallPage({ history: runtime.modelCallHistory, service, keyNames }, {
      source: input.url.searchParams.get("source") || undefined,
      cursor: input.url.searchParams.get("cursor") || undefined,
      limit: Number(input.url.searchParams.get("limit")) || 50,
    });
  }, { admin: true, query: { ...empty, properties: {
    source: { enum: ["api", "workbench", "voice", "model-library"] },
    cursor: { type: "string", maxLength: 512 }, limit: { type: "string", pattern: "^(?:[1-9][0-9]?|100)$" },
  } } });
  add("create-key", "POST", "/keys", "创建模型 API Key", async ({ body }, { guard, access }) => {
    const name = body.name.trim();
    if (!name) throw new VideoError("请输入 API Key 名称。", 400);
    const allowed = new Set((await availableModels(access)).models.map(model => model.id));
    if (body.models.some(model => !allowed.has(model))) throw new VideoError("请选择当前模型主机可提供的模型。", 400);
    return keys.create({ name, models: [...new Set(body.models)], expiresAt: expiresAt(body.expiresInDays) }, guard);
  }, { admin: true, status: 201, body: json({
    name: { type: "string", maxLength: 100 }, models: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", maxLength: 256 } },
    expiresInDays: expiryDays
  }, ["name", "models", "expiresInDays"]) });
  add("update-key", "PATCH", "/keys/:id", "修改模型 API Key 有效期",
    ({ path, body }, { guard }) => keys.update(path.id, expiresAt(body.expiresInDays), guard),
    { admin: true, path: keyPath, body: json({ expiresInDays: expiryDays }, ["expiresInDays"]) });
  add("delete-key", "DELETE", "/keys/:id", "删除模型 API Key",
    async ({ path }, { guard }) => await keys.remove(path.id, guard) ? { deleted: true } : null, { admin: true, path: keyPath });

  add("models", "GET", "/models", "列出此 API Key 可调用的视频模型", async (_, { key, access }) => {
    const result = await availableModels(access);
    return { ...result, models: result.models.filter(model => key.models.has(model.id)) };
  });
  function externalJob(job) {
    const { id, model, status, progress, error, createdAt, updatedAt, videoUrl } = job;
    return { id, model, status, progress, createdAt, updatedAt,
      ...(error ? { error: "VIDEO_GENERATION_FAILED" } : {}), ...(videoUrl ? { content: `videos/${id}/content` } : {}) };
  }
  add("submit", "POST", "/videos", "提交视频生成任务", async (input, { key, access }) => {
    if (!key.models.has(input.body.model)) throw new VideoError("此 Key 未授权所选模型。", 403);
    await service.reapCompute(access);
    const caller = (await keys.list()).find(row => row.id === key.id)?.name;
    return externalJob(await owner.submit(input.body, input.request.headers["idempotency-key"], access, {
      computeOnly: true, externalModelKeyId: key.id, modelAllowed: id => key.models.has(id),
      ...(caller ? { modelCall: { source: "api", caller } } : {})
    }));
  }, { status: 202, body: { kind: "json", maxBytes: 25 * 1024 ** 2, schema: contracts.requests.command }, deadlineMs: 120000 });
  add("read", "GET", "/videos/:id", "查询视频生成任务", ({ path }, { key }) =>
    externalJob(service.view(owner.job(path.id, true, key.id))), { path: jobPath });

  function proxy(id, method, suffix, title, invoke, options = {}) {
    const base = contract(id, method, prefix + suffix, title, options);
    proxies.push({ discovery: discovery(title), contract: {
      ...base, request: { ...base.request, body: { kind: "passthrough" } },
      responses: { default: { mediaType: "*/*", passthrough: true } },
      httpProxy: { wire: { dataFrameBytes: 65536, streamWindowBytes: 1048576, maxConcurrentStreams: 8 },
        completion: "Native reference upload or video file EOF.", cancellation: "Stop the original upload or file reader." }
    }, async handler(input) {
      const sendJson = result => {
        const headers = { ...result.headers, ...noStore, "content-type": "application/json; charset=utf-8" };
        input.prepareResponse(result.status, headers);
        input.response.writeHead(result.status, headers).end(JSON.stringify(result.body));
      };
      const saved = await admission(input);
      if (!saved) { sendJson(unauthorized); return; }
      let content;
      const { access } = saved;
      try {
        access.assert();
        const value = await invoke(input, saved);
        if (method === "GET") content = value;
        access.assert();
        input.assertCurrent();
        if (!content) { sendJson({ status: 201, body: value }); return; }
        const headers = { ...content.headers, ...noStore };
        input.prepareResponse(content.status, headers);
        input.response.writeHead(content.status, headers);
        for await (const chunk of content.frames) {
          access.assert();
          input.assertCurrent();
          if (!input.response.write(chunk)) await once(input.response, "drain", { signal: input.signal });
        }
        input.response.end();
      } catch (error) {
        if (input.response.headersSent) { input.response.destroy(); throw error; }
        sendJson(owner.error(error, access, method));
      } finally {
        await content?.cancel();
      }
    } });
  }
  proxy("upload", "POST", "/assets", "上传视频参考素材", (input, { key, access }) =>
    owner.computeAssets.upload(input.request, input.url.searchParams.get("kind"), access, undefined, key.id),
    { query: { ...empty, required: ["kind"], properties: { kind: { enum: Object.keys(assetTypes) } } } });
  proxy("content", "GET", "/videos/:id/content", "下载生成的视频", (input, { key, access }) =>
    owner.jobContent(input.path.id, "video", true, input.request, access, input.signal, key.id), { path: jobPath });
  return { operations, proxies };
}
