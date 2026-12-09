import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { isIP } from "node:net";
import { assetTypes } from "./assets.mjs";
import { openMedia } from "./media.mjs";
import { VideoError } from "./service.mjs";
import { modelCallActivity, modelCallDetail, modelCallPage } from "./modelCallPage.mjs";
import { apiMediaStorage, saveApiMediaLimit } from "./modelMediaRetention.mjs";
import { videoSubmissionInputGuide, videoSubmissionSearchTerms } from "./contracts.mjs";
import { hostedWorkflowRules } from "./hostedVideo.mjs";
import { externalModelJobPage } from "./externalModelJobPage.mjs";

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
const callPath = operationPath("id", "^[A-Za-z0-9._:-]{1,128}$");
const callFilters = {
  source: { enum: ["api", "workbench", "voice", "model-library"] },
  kind: { enum: ["llm", "tts", "asr", "speaker", "image", "video", "search"] },
  q: { type: "string", maxLength: 128 },
  limit: { type: "string", pattern: "^(?:[1-9][0-9]?|100)$" },
};
const gibibyte = 1024 ** 3;
const json = (properties, required, maxBytes = 16384) => ({ kind: "json", maxBytes, schema: { ...empty, properties, required } });

function modelCallerIp(request, callerAddress) {
  // Older Hosts can still attribute a direct connection without trusting headers.
  const value = callerAddress ? callerAddress(request)
    : request.headers["x-rabilink-internal-hop"] === undefined ? request.socket?.remoteAddress : undefined;
  if (typeof value !== "string") return undefined;
  const mapped = value.startsWith("::ffff:") ? value.slice(7) : "";
  return isIP(mapped) === 4 ? mapped : isIP(value) ? value : undefined;
}

function expiresAt(days) {
  if (days === null) return null;
  const date = new Date(Date.now() + days * 86_400_000);
  if (!Number.isFinite(date.valueOf()) || date.getUTCFullYear() > 9999) throw new VideoError("有效天数超出支持范围。", 400);
  return date.toISOString();
}

export function createExternalModelOperations({ owner, service, models, catalog, contracts, runtime, keys, endpoints, prefix, videoModels, inference, prepareNativeSpeech, callerAddress, assertReady }) {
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

  const mediaKinds = new Map(catalog.models.map(row => [row.id, row.mode === "image" ? "image" : "video"]));
  async function availableModels(access) {
    const [local, hosted, services] = await Promise.allSettled([
      models.snapshot(access), videoModels?.listModels() ?? [], inference?.catalog(() => access.assert()) ?? { models: [], unavailableProviders: [] }
    ]);
    access.assert();
    const native = local.status === "fulfilled" ? local.value : { models: [] };
    const hostedRows = hosted.status === "fulfilled" ? hosted.value : [];
    const modelServices = services.status === "fulfilled" ? services.value : { models: [], unavailableProviders: ["model-services"] };
    return {
      models: [
        ...native.models.filter(row => mediaKinds.has(row.id) && (row.installed || row.workflows?.some(workflow => workflow.installed)))
          .map(row => ({
            id: row.id, kind: mediaKinds.get(row.id), name: row.label, provider: "comfyui",
            ready: native.runtimeInstalled === true, workflows: row.workflows?.filter(workflow => workflow.installed).map(workflow => workflow.id)
          })),
        ...hostedRows.map(row => ({ id: "api:" + row.id, kind: "video", name: row.name, provider: "autodl", ready: true, workflows: [row.model],
          inputRules: hostedWorkflowRules(row.model) })),
        ...modelServices.models
      ],
      unavailableProviders: [...new Set([
        ...(local.status === "rejected" ? ["comfyui"] : []),
        ...(hosted.status === "rejected" ? ["autodl"] : []),
        ...modelServices.unavailableProviders
      ])]
    };
  }
  const contract = (id, method, pathTemplate, description, options = {}) => ({
    operationId: "manager.video.model-api." + id, contractVersion: "1.0.0", method, pathTemplate, exposure: "public", transport: "http",
    description,
    request: { path: options.path ?? empty, query: options.query ?? empty, headers: object, body: options.body ?? { kind: "none" },
      ...(options.deadlineMs ? { deadlineMs: options.deadlineMs } : {}) },
    responses: { [options.status ?? 200]: options.response ?? response, default: response },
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
      return full => owner.result(saved, method, () => invoke(full, saved), options.status, { ...noStore, ...options.headers });
    };
    operations.push({
      contract: contract(id, method, (admin ? adminPrefix : prefix) + suffix, title, options), discovery: { ...discovery(title), ...options.discovery },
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
      kind: input.query?.kind || undefined, status: input.query?.status || undefined,
      query: input.query?.q?.trim() || undefined,
      cursor: input.url.searchParams.get("cursor") || undefined,
      limit: Number(input.url.searchParams.get("limit")) || 50,
    });
  }, { admin: true, query: { ...empty, properties: {
    ...callFilters,
    status: { enum: ["queued", "running", "succeeded", "accepted", "failed", "cancelled", "interrupted", "uncertain"] },
    cursor: { type: "string", maxLength: 512 },
  } } });
  add("call-activity", "GET", "/calls/active", "查询排队和运行中的模型调用", async (input, { guard }) => {
    const keyNames = new Map((await keys.list()).map(row => [row.id, row.name]));
    guard();
    return modelCallActivity({ history: runtime.modelCallHistory, service, keyNames }, {
      source: input.query?.source || undefined, kind: input.query?.kind || undefined,
      status: input.query?.status || undefined, query: input.query?.q?.trim() || undefined,
      limit: Number(input.url.searchParams.get("limit")) || 100,
    });
  }, { admin: true, query: { ...empty, properties: { ...callFilters, status: { enum: ["queued", "running"] } } } });
  add("call-detail", "GET", "/calls/:id", "查看模型调用详情", async ({ path }, { guard, access }) => {
    const keyNames = new Map((await keys.list()).map(row => [row.id, row.name]));
    guard();
    const call = modelCallDetail({ history: runtime.modelCallHistory, service, keyNames }, path.id);
    if (!call) throw new VideoError("未找到此条调用记录。", 404);
    const job = service.jobs.get(path.id);
    if (job?.model.startsWith("api:") && videoModels) {
      const configured = await Promise.resolve().then(() => videoModels.listModels()).catch(() => []);
      guard();
      const row = configured?.find(row => row.id === job.model.slice(4) && row.model === call.catalogModelId);
      if (row?.name) call.catalogModelName = row.modelLabel || row.name.replace(/^AutoDL · /, "");
    }
    const inputAssets = job?.computeOnly ? owner.computeAssets : owner.assets;
    const inputs = [];
    for (const id of job?.references ?? []) {
      try {
        const record = await inputAssets.read(id, access);
        if (['image', 'video'].includes(record.kind)) inputs.push({ id, kind: record.kind });
      } catch { guard(); }
    }
    return { ...call, inputs };
  }, { admin: true, path: callPath });
  add("media-storage", "GET", "/media-storage", "查看 API 图片与视频容量", (_, { access }) =>
    apiMediaStorage(service, access), { admin: true });
  add("media-storage-update", "PATCH", "/media-storage", "更改 API 图片与视频容量", ({ body }, { guard, access }) =>
    saveApiMediaLimit(service, body.maxGiB === null ? null : body.maxGiB * gibibyte, { ...access, beforeMutation: guard }),
    { admin: true, body: json({ maxGiB: { type: ["integer", "null"], minimum: 1, maximum: Math.floor(Number.MAX_SAFE_INTEGER / gibibyte) } }, ["maxGiB"]) });
  add("create-key", "POST", "/keys", "创建模型 API Key", async ({ body }, { guard, access }) => {
    const name = body.name.trim();
    if (!name) throw new VideoError("请输入 API Key 名称。", 400);
    const allowed = new Set((await availableModels(access)).models.filter(model => model.ready).map(model => model.id));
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

  add("models", "GET", "/models", "列出此 API Key 可调用的模型", async ({ query }, { key, access }) => {
    if (query?.view === "jobs") {
      access.assert();
      return externalModelJobPage(service.jobs.values(), key.id, query, job => {
        const kind = mediaKinds.get(job.model) ?? "video";
        const { id, model, status, createdAt, updatedAt, content } = externalJob(service.view(job), kind);
        return { id, model, status, createdAt, updatedAt, kind, content,
          ...(status === "running" ? { progressStage: job.progressStage, progressValue: job.progressValue, progressMax: job.progressMax } : {}) };
      });
    }
    const result = await availableModels(access);
    return { ...result, models: result.models.filter(model => key.models.has(model.id)) };
  }, {
    query: { ...empty, properties: { view: { enum: ["jobs"] }, status: { enum: ["active", "finished"] }, limit: callFilters.limit, cursor: { type: "string", maxLength: 400 } },
      dependentRequired: { status: ["view"], limit: ["view"], cursor: ["view"] } },
    discovery: { summary: "列出可用模型。传 view=jobs 查看当前 API Key 的图像和视频任务，支持排队、历史及分页。",
      keywords: ["生成历史", "作品历史", "排队", "API Key 任务", "generation history"] },
  });
  const modelId = { type: "string", minLength: 1, maxLength: 256 };
  const requiredText = maxLength => ({ type: "string", minLength: 1, maxLength });
  const authorize = (saved, id) => {
    saved.access.assert();
    if (!saved.key.models.has(id)) throw new VideoError("此 Key 未授权所选模型。", 403);
  };
  async function infer(kind, input, saved, command) {
    authorize(saved, command.model);
    if (!inference) throw new VideoError("模型服务正在准备。", 503);
    try {
      const caller = (await keys.list()).find(row => row.id === saved.key.id)?.name;
      const attribution = { source: "api", caller, callerIp: modelCallerIp(input.request, callerAddress), channel: input.url.pathname.slice(prefix.length) };
      const invoke = () => inference.invoke(kind, { ...command, attribution }, input.signal, id => authorize(saved, id));
      let result;
      if (command.model.startsWith("speech:") && (kind === "tts" || kind === "asr")) {
        if (!prepareNativeSpeech) throw new VideoError("当前主机版本尚未启用本机语音 API。", 503);
        await prepareNativeSpeech(kind, () => authorize(saved, command.model), input.signal);
        result = runtime.modelCallHistory
          ? await runtime.modelCallHistory.track({ ...attribution, model: command.model, provider: "RabiSpeech", kind }, invoke, { signal: input.signal })
          : await invoke();
      } else {
        result = await invoke();
      }
      authorize(saved, command.model);
      return result;
    } catch (error) {
      const status = error.status ?? (/INPUT_INVALID/.test(error.message) ? 400 : /UNAVAILABLE/.test(error.message) ? 404 : 503);
      throw error instanceof VideoError ? error : new VideoError("无法完成模型请求，请检查模型、输入与服务状态。", status);
    }
  }
  add("chat", "POST", "/chat/completions", "生成对话回复", async (input, saved) => {
    const { model, messages } = input.body;
    const content = messages.length === 1 ? messages[0].content : messages.map(message => message.role + ": " + message.content).join("\n\n");
    const { text } = await infer("llm", input, saved, { model, input: content });
    return { id: "chatcmpl_" + randomUUID(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] };
  }, { deadlineMs: 155000, body: json({
    model: modelId, stream: { const: false },
    messages: { type: "array", minItems: 1, maxItems: 100, items: { ...empty, required: ["role", "content"], properties: {
      role: { enum: ["system", "developer", "user", "assistant"] }, content: requiredText(16384)
    } } }
  }, ["model", "messages"], 1024 ** 2) });
  add("speech", "POST", "/audio/speech", "生成语音", (input, saved) => infer("tts", input, saved, {
    model: input.body.model, input: input.body.input, voice: input.body.voice, speed: input.body.speed,
    referenceAudio: input.body.reference_audio, requestId: input.request.headers["idempotency-key"], keyId: saved.key.id
  }), { deadlineMs: 125000, response: { mediaType: "audio/wav", binary: { minBytes: 44, maxBytes: 32 * 1024 ** 2 } },
    headers: { "content-type": "audio/wav" }, body: json({
      model: modelId, input: requiredText(10000), voice: requiredText(200), response_format: { const: "wav" },
      speed: { type: "number", minimum: 0.25, maximum: 4 }, reference_audio: requiredText(2048)
    }, ["model", "input"]) });
  const audioLimit = 24 * 1024 ** 2;
  add("transcriptions", "POST", "/audio/transcriptions", "识别音频", async (input, saved) => {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of input.body.iterator({ destroyOnReturn: false })) {
      saved.access.assert();
      input.signal?.throwIfAborted();
      bytes += chunk.length;
      if (bytes > audioLimit) throw new VideoError("音频请求超过 24 MiB。", 413);
      chunks.push(chunk);
    }
    let form;
    try {
      form = await new Response(Buffer.concat(chunks, bytes), { headers: { "content-type": input.request.headers["content-type"] } }).formData();
    } catch { throw new VideoError("无法读取音频表单。", 400); }
    const model = form.get("model"), file = form.get("file"), language = form.get("language"), speakerModel = form.get("speaker_model");
    if (typeof model !== "string" || !model || !(file instanceof File) || !file.size || (speakerModel !== null && typeof speakerModel !== "string"))
      throw new VideoError("请提供已授权的识别模型和音频文件。", 400);
    if (speakerModel && !model.startsWith("speech:")) throw new VideoError("说话人识别需要同时选择本机语音识别模型。", 400);
    if (speakerModel) authorize(saved, speakerModel);
    return infer("asr", input, saved, { model, audio: await file.arrayBuffer(), audioType: file.type,
      language: typeof language === "string" ? language : undefined, speakerModel });
  }, { deadlineMs: 125000, body: { kind: "multipart", mediaType: "multipart/form-data", maxBytes: audioLimit } });
  add("search", "POST", "/search", "联网搜索", (input, saved) => infer("search", input, saved, input.body),
    { deadlineMs: 65000, body: json({ model: modelId, query: requiredText(2000) }, ["model", "query"]) });
  function externalJob(job, kind) {
    const { id, model, status, error, createdAt, updatedAt } = job;
    const result = kind === "image" ? job.imageUrl : job.videoUrl;
    return { id, model, status, error, createdAt, updatedAt, ...(kind === "video" ? { videoUrl: job.videoUrl } : {}),
      ...(result ? { content: `${kind}s/${id}/content` } : {}) };
  }
  for (const kind of ["image", "video"]) {
    const route = `/${kind}s`;
    add(kind === "video" ? "submit" : "submit-image", "POST", route, kind === "image" ? "提交图像生成任务" : "提交视频生成任务", async (input, saved) => {
      const { key, access } = saved;
      authorize(saved, input.body.model);
      const category = mediaKinds.get(input.body.model) ??
        ((input.body.model.startsWith("api:") && (await videoModels?.listModels())?.some(row => input.body.model === "api:" + row.id)) ? "video" : undefined);
      if (category !== kind) throw new VideoError("所选模型与当前生成接口不匹配。", 400);
      await service.reapCompute(access);
      const caller = (await keys.list()).find(row => row.id === key.id)?.name;
      const callerIp = modelCallerIp(input.request, callerAddress);
      return externalJob(await owner.submit(input.body, input.request.headers["idempotency-key"], access, {
        computeOnly: true, externalModelKeyId: key.id, modelAllowed: id => key.models.has(id),
        ...(caller || callerIp ? { modelCall: { source: "api", caller, callerIp } } : {})
      }), kind);
    }, {
      status: 202, body: { kind: "json", maxBytes: 25 * 1024 ** 2, schema: contracts.requests.command }, deadlineMs: 120000,
      ...(kind === "video" ? { discovery: {
        title: "视频生成 API（图生视频、文生视频）",
        summary: `用 Rabi 模型 API Key 调用 POST /videos。${videoSubmissionInputGuide} 用原任务 ID 查进度和下载。`,
        keywords: ["视频生成 API", "POST /videos", ...videoSubmissionSearchTerms],
        inputSources: [{ field: "body.model", operationId: "manager.video.model-api.models", resultPath: "/models", valuePath: "/id" }],
        relatedOperations: ["manager.video.model-api.models", "manager.video.model-api.read", "manager.video.model-api.content", "manager.video.model-api.upload"],
      } } : {}),
    });
    add(kind === "video" ? "read" : "read-image", "GET", route + "/:id", "查询生成任务", ({ path }, { key }) => {
      const job = owner.job(path.id, true, key.id);
      if ((mediaKinds.get(job.model) ?? "video") !== kind) throw new VideoError("未找到此类生成任务。", 404);
      return externalJob(service.view(job), kind);
    }, { path: jobPath });
  }
  function proxy(id, method, suffix, title, invoke, options = {}) {
    const base = contract(id, method, (options.admin ? adminPrefix : prefix) + suffix, title, options);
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
      if (options.admin && !runtime.localSettingsAllowed(input.request)) {
        sendJson({ status: 403, body: { error: "MODEL_API_ADMIN_REQUIRED" } });
        return;
      }
      const saved = options.admin ? { access: { assert() {
        assertReady();
        if (!runtime.localSettingsAllowed(input.request)) throw new VideoError("模型 API 管理权限已失效。", 403);
      } } } : await admission(input);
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
  proxy("upload", "POST", "/assets", "上传视频参考素材", async (input, { key, access }) => {
    const result = await owner.computeAssets.upload(input.request, input.url.searchParams.get("kind"), access, undefined, key.id);
    await service.applyApiMediaLimit?.();
    return result;
  },
    { query: { ...empty, required: ["kind"], properties: { kind: { enum: Object.keys(assetTypes) } } } });
  proxy("content", "GET", "/videos/:id/content", "下载生成的视频", (input, { key, access }) =>
    owner.jobContent(input.path.id, "video", true, input.request, access, input.signal, key.id), { path: jobPath });
  proxy("image-content", "GET", "/images/:id/content", "下载生成的图像", (input, { key, access }) =>
    owner.jobContent(input.path.id, "image", true, input.request, access, input.signal, key.id), { path: jobPath });
  proxy("call-media", "GET", "/calls/:id/media", "查看模型调用生成的媒体", (input, { access }) => {
    const job = service.jobs.get(input.path.id);
    if (!job) throw new VideoError("未找到此条调用记录。", 404);
    return owner.jobContent(job.id, service.view(job).mediaKind, Boolean(job.computeOnly), input.request, access,
      input.signal, job.externalModelKeyId);
  }, { admin: true, path: jobPath });
  proxy("call-reference", "GET", "/calls/:id/media/:assetId", "查看模型调用的参考素材", async (input, { access }) => {
    const job = service.jobs.get(input.path.id);
    if (!job?.references?.includes(input.path.assetId)) throw new VideoError("未找到此条调用的参考素材。", 404);
    const assets = job.computeOnly ? owner.computeAssets : owner.assets;
    const { record, file } = await assets.file(input.path.assetId, access);
    if (!['image', 'video'].includes(record.kind)) throw new VideoError("此参考素材不支持预览。", 404);
    return openMedia(input.request, file, assetTypes[record.kind].mime, undefined, access, { signal: input.signal });
  }, { admin: true, path: { ...jobPath, required: ["id", "assetId"], properties: {
    ...jobPath.properties, assetId: jobPath.properties.id
  } } });
  return { operations, proxies };
}
