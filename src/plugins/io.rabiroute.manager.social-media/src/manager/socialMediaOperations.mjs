import { execFile } from "node:child_process";
import {
  buildPublishArgs, locateSocialMediaCli, PUBLISH_KINDS, SOCIAL_PLATFORMS, SOCIAL_PLATFORM_IDS, supportsKind
} from "./socialPlatforms.mjs";
import {
  COLLECT_PLATFORMS, COLLECT_PLATFORM_IDS, collectPlatformSummary, collectUrlAllowed,
  readCollectTask, resolveCollectBaseUrl, submitCollectTask
} from "./socialCollect.mjs";

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

/**
 * Publishing is a real external write against the user's own social account.
 * The CLI has no dry-run mode, so a call names the exact platform, command and
 * inputs, and a timeout is reported as unknown rather than as a failure — the
 * post may already be live.
 */
export function createSocialMediaOperations(options = {}) {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const run = options.run ?? ((command, args) => new Promise(resolve => {
    execFile(command, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout, stderr) => resolve({
        ok: !error,
        killed: error?.killed === true,
        stdout: String(stdout ?? "").slice(-4000),
        stderr: String(stderr ?? "").slice(-4000)
      }));
  }));
  const locate = options.locate ?? locateSocialMediaCli;
  // Collection runs against the user's own service; credentials come from the
  // plugin configuration and never from a request body.
  const collectConfig = () => {
    const config = options.config;
    const record = config && typeof config === "object" ? config : {};
    return { baseUrl: record.collectBaseUrl ?? record.baseUrl ?? "", apiKey: record.collectApiKey ?? record.apiKey ?? "" };
  };
  const fetchImpl = options.fetch ?? globalThis.fetch;

  const empty = { type: "object", additionalProperties: false };
  const ignored = { type: "object" };
  const string = { type: "string" };
  const bool = { type: "boolean" };
  const object = (properties, required = Object.keys(properties)) =>
    ({ type: "object", properties, required, additionalProperties: true });
  const json = schema => ({ mediaType: "application/json", schema });
  const failure = json(object({ code: { const: -1 }, error: string }));
  const headers = Object.freeze({
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "cache-control": "no-store"
  });

  function definition(id, method, suffix, description, responses, handler, requestOptions = {}) {
    return {
      contract: {
        operationId: `manager.social-media.${id}`,
        aliases: [`social-media:${method}:/api/social-media/${suffix}`],
        contractVersion: "1.0.0",
        method,
        pathTemplate: `/api/social-media/${suffix}`,
        exposure: "public",
        transport: "http",
        description,
        request: {
          path: requestOptions.path ?? empty, query: ignored, headers: ignored,
          // `kind: "none"` is required by the catalog contract; only JSON bodies
          // may also carry `emptyValue` / `maxBytes`.
          body: requestOptions.body ?? { kind: "none" }
        },
        responses: {
          "400": failure, "401": failure, "403": failure, "404": failure, "409": failure, ...responses
        },
        effects: {
          mode: requestOptions.write ? "write" : "read",
          description: requestOptions.effects ?? "Read the local social-media capability directory; no network request and no browser action."
        },
        recovery: {
          strategy: requestOptions.write ? "inspect-original-state" : "repeatable-read",
          description: requestOptions.recovery ?? "Read the status again for current state."
        },
        validators: [{
          id: "local-cli-owner",
          description: "Only documented platforms and kinds run; the external CLI performs the account action under the user's own saved login. Manager never stores platform credentials."
        }]
      },
      handler: async input => {
        try {
          const payload = await handler(input);
          return { status: payload?.code === 0 ? 200 : 400, body: payload, headers };
        } catch (error) {
          return { status: 500, body: { code: -1, error: error instanceof Error ? error.message : String(error) }, headers };
        }
      }
    };
  }

  return [
    definition("status.read", "GET", "status",
      "Report whether the social-media CLI is installed and which platforms and publication kinds it documents.",
      { "200": json(object({
        code: { const: 0 }, installed: bool, toolPath: string, toolSource: string,
        platforms: { type: "array", items: object({ id: string, title: string, notes: string, risk: string, kinds: { type: "array", items: string } }) },
        installHint: string, warnings: { type: "array", items: string }
      }, ["code", "installed", "platforms"])) },
      () => {
        const located = locate();
        return {
          code: 0,
          installed: Boolean(located.path),
          toolPath: located.path,
          toolSource: located.source,
          platforms: SOCIAL_PLATFORMS.map(item => ({
            id: item.id, title: item.title, notes: item.notes, risk: item.risk, kinds: [...item.kinds]
          })),
          installHint: located.path ? "" : "在 social-auto-upload 仓库根目录执行 uv pip install -e .",
          warnings: [
            "发布通过浏览器自动化和已保存的登录态完成，不是平台官方接口，存在 ToS 与封号风险。",
            "中文平台不提供私信与评论的合法接入通道，本能力不包含收发消息。",
            "该 CLI 没有仅预览不发布的模式，调用即真实发布。"
          ]
        };
      }),
    definition("publish", "POST", "publish",
      "Publish one item to one documented platform through the external CLI. This is a real, irreversible account action.",
      { "200": json(object({ code: { const: 0 }, platform: string, command: string, output: string })) },
      async input => {
        const body = input?.body ?? {};
        // The contract's empty-body sentinel must never reach the CLI.
        if (!String(body.platform ?? "").trim()) return { code: -1, error: "请求未指定平台。" };
        const built = buildPublishArgs(body);
        if (built.error) return { code: -1, error: built.error };
        const located = locate();
        if (!located.path) return { code: -1, error: "未找到 social-auto-upload CLI，请先在仓库根目录安装。" };
        const result = await run(located.path, built.args);
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        if (result.ok) return { code: 0, platform: String(body.platform), command: built.command, output };
        return {
          code: -1,
          platform: String(body.platform),
          command: built.command,
          output,
          error: result.killed
            ? "发布超时，结果未知；请到该平台账号确认是否已经发出，不要直接重试。"
            : "发布失败，见 output。"
        };
      },
      {
        write: true,
        effects: "Run the external publishing CLI for one platform and one item under the user's own saved login session.",
        recovery: "Re-read the platform account before retrying; a timeout may have published already.",
        body: {
          kind: "json",
          schema: object({
            platform: string, kind: string, account: string, title: string,
            file: string, images: { type: "array", items: string }, contentFile: string,
            desc: string, note: string, digest: string, cover: string, source: string, theme: string,
            videoMark: string, tags: { type: "array", items: string }, schedule: string
          }, ["platform", "kind", "account", "title"]),
          // `emptyValue` itself must satisfy the schema, so it carries an explicit
          // refusal sentinel that the handler rejects instead of an empty object.
          emptyValue: { platform: "", kind: "", account: "", title: "" },
          allowAnyContentType: true,
          maxBytes: 64 * 1024
        }
      }),
    definition("platforms.read", "GET", "platforms",
      "List one platform's documented publication kinds, or every platform when no id is supplied.",
      { "200": json(object({ code: { const: 0 }, platforms: { type: "array", items: object({ id: string, kinds: { type: "array", items: string } }) } })) },
      () => ({ code: 0, platforms: SOCIAL_PLATFORM_IDS.map(id => ({ id, kinds: PUBLISH_KINDS.filter(kind => supportsKind(id, kind)) })) })),
    definition("collect.status.read", "GET", "collect/status",
      "Report whether a collection service is configured and reachable; performs one read-only status call.",
      { "200": json(object({ code: { const: 0 }, configured: bool, reachable: bool, platforms: { type: "array", items: object({ id: string, title: string, notes: string }) }, detail: string })) },
      async () => {
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        const platforms = COLLECT_PLATFORMS.map(item => ({ id: item.id, title: item.title, notes: item.notes }));
        if (resolved.error) return { code: 0, configured: false, reachable: false, platforms, detail: resolved.error };
        try {
          const response = await fetchImpl(`${resolved.url}/api/v1/system/status`, {
            method: "GET", headers: { ...(apiKey ? { "x-api-key": apiKey } : {}) }
          });
          return {
            code: 0, configured: true, reachable: response.ok, platforms,
            detail: response.ok ? "" : `采集服务返回 HTTP ${response.status}。`
          };
        } catch (error) {
          return { code: 0, configured: true, reachable: false, platforms,
            detail: `采集服务不可达：${error instanceof Error ? error.message : String(error)}` };
        }
      }),
    definition("collect.submit", "POST", "collect/parse",
      "Queue one Douyin or TikTok link on the user's collection service and return its task id. Read-only against public content.",
      { "200": json(object({ code: { const: 0 }, taskId: string, state: string })) },
      async input => {
        const body = input?.body ?? {};
        // Validate the caller's input before reporting missing configuration, so
        // an unusable link is named instead of blaming the service address.
        const allowed = collectUrlAllowed(body.url);
        if (!allowed.ok) return { code: -1, error: allowed.error };
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        if (resolved.error) return { code: -1, error: resolved.error };
        const submitted = await submitCollectTask(fetchImpl, {
          baseUrl: resolved.url, apiKey, url: allowed.url, signal: input?.signal
        });
        if (!submitted.ok) return { code: -1, error: submitted.error };
        return { code: 0, taskId: submitted.taskId, state: submitted.state };
      },
      {
        write: true,
        effects: "Submit one public link to the user's own collection service; no platform account is used by Manager.",
        recovery: "Re-submitting creates another task; read the original task id first.",
        body: {
          kind: "json",
          schema: object({ url: string }, ["url"]),
          emptyValue: { url: "" },
          allowAnyContentType: true,
          maxBytes: 16 * 1024
        }
      }),
    definition("collect.task.read", "GET", "collect/task/:taskId",
      "Read one collection task. A finished task carries the collected public payload; a queued task must be polled again.",
      { "200": json(object({ code: { const: 0 }, taskId: string, state: string, pending: bool, data: { type: ["object", "null"] } })) },
      async input => {
        const taskId = String(input?.path?.taskId ?? "").trim();
        if (!taskId) return { code: -1, error: "缺少任务 ID。" };
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        if (resolved.error) return { code: -1, error: resolved.error };
        const read = await readCollectTask(fetchImpl, { baseUrl: resolved.url, apiKey, taskId, signal: input?.signal });
        if (!read.ok) return { code: -1, error: read.error };
        return { code: 0, taskId: read.taskId, state: read.state, pending: read.pending === true, data: read.data ?? null };
      },
      { path: object({ taskId: string }) })
  ];
}
