import type { IncomingMessage } from "node:http";
import type { ApiOperationContract, ApiOperationDefinition, ApiOperationInput, ApiOperationResult } from "../apiOperationContract.js";
import type { PluginCatalogApiContext } from "../pluginCatalogRoutes.js";
import { createPluginCatalogOwner } from "../pluginCatalogOwner.js";
import { hasTrustedLanAgentPrincipal } from "../lanAgentRequestAccess.js";
import { isLoopbackRemoteAddress } from "../webguiLanAccess.js";
import type { Command, UpdateService } from "./service.js";
import { message, strategies } from "./store.js";

const id = { type: "string", minLength: 1, maxLength: 200 };
const digest = { type: "string", pattern: "^[0-9a-f]{64}$" };
const jobId = { type: "string", pattern: "^[0-9a-f-]{36}$" };
const bool = { type: "boolean" };
const none = { type: "object", additionalProperties: false };
type Endpoint = [string, string, Record<string, unknown>?, string[]?];
const endpoints: Endpoint[] = [
  ["status", "查看本机更新、兼容范围和可选联动"],
  ["summary", "查看更新数量和当前安装进度"],
  ["history", "查看最近更新与恢复记录"],
  ["preflight", "独立更新程序核对本机切换条件"],
  ["verify", "确认新宿主、插件和页面资源已就绪"],
  ["check", "从 GitHub 检查并验证最新签名目录", {}],
  ["settings", "设置自动更新方式和发布渠道", { strategy: { enum: strategies }, channel: { enum: ["stable", "main"] } }],
  ["pin", "固定当前插件版本或继续跟随更新", { instanceId: id, fixed: bool, revision: digest }],
  ["author", "预览发布声明的必需依赖与可选联动", { instanceId: id, rules: { type: "object" } }],
  ["preview", "计算指定插件及其必需组件的更新方案", { instanceId: id }],
  ["apply", "按已核对的计划更新插件或宿主", { planId: digest, scope: { enum: ["all", "plugins", "host"] },
    confirmed: bool, instanceId: id, retryOf: jobId }, ["planId", "scope"]],
  ["cancel", "取消尚未开始切换的更新", { jobId }],
  ["rollback", "恢复上次更新前的版本", { jobId }]
];

export function createUpdateOperations(context: PluginCatalogApiContext, service: UpdateService,
  peer: (request: IncomingMessage) => boolean): ApiOperationDefinition[] {
  const owner = createPluginCatalogOwner(context, service.readOnly);
  return endpoints.map(([action, title, properties, required]) => {
    const mutation = !!properties && !["author", "preview"].includes(action);
    const pathTemplate = "/api/updates/" + action;
    const operationId = "manager.updates." + action;
    const contract: ApiOperationContract = {
      operationId, contractVersion: "1.0.0", pathTemplate, method: properties ? "POST" : "GET", transport: "http", exposure: "public",
      description: title,
      request: { path: none, query: none, headers: { type: "object" },
        body: properties ? { kind: "json", maxBytes: 32768, schema: { ...none, properties,
          ...(Object.keys(properties).length ? { required: required ?? Object.keys(properties) } : {}) },
          ...(!Object.keys(properties).length && { emptyValue: {} }) } : { kind: "none" } },
      responses: {
        "200": { mediaType: "application/json; charset=utf-8", schema: { type: "object", required: ["code", "data"],
          properties: { code: { const: 0 }, data: { type: "object" } } } },
        default: { mediaType: "application/json; charset=utf-8", schema: { type: "object", required: ["code", "message"],
          properties: { code: { const: -1 }, message: { type: "string" } } } }
      },
      effects: { mode: mutation ? "native-plugin-settings" : "read", description: title },
      recovery: { strategy: mutation ? "native-settings-readback-no-replay" : "repeatable-read",
        description: "Read the current update receipt and running versions. Never replay an uncertain installation." },
      validators: [{ id: "updates.catalog-owner", description: "Bind the original plugin authority and serving generation before accepting an update." }]
    };
    const prepare = (input: Omit<ApiOperationInput, "body">) => {
      const { request } = input;
      const bound = owner.prepare(request, mutation ? "instances.update" : "instances.read", input.signal);
      const local = () => isLoopbackRemoteAddress(request.socket?.remoteAddress) && !peer(request) && !hasTrustedLanAgentPrincipal(request);
      return async (parsed: ApiOperationInput): Promise<ApiOperationResult> => {
        const headers = { "cache-control": "no-store" };
        if ((mutation && service.readOnly) || ((action === "verify" || action === "preflight") && !local())) {
          return { status: 403, headers, body: { code: -1, message: service.readOnly ? "当前服务为只读模式" : "此检查由本机更新程序执行" } };
        }
        const check = bound.invocation.assertCurrent;
        try {
          const data = await service.request(action, (parsed.body ?? {}) as Command, check);
          return { status: 200, headers, body: { code: 0, data } };
        } catch (error) {
          return { status: 409, headers, body: { code: -1, message: message(error) } };
        }
      };
    };
    return { contract, prepare, handler: input => prepare(input)(input), discovery: {
      title, summary: title + "。安装结果以更新任务和实际运行版本为准。", category: { id: "runtime", title: "插件与运行" },
      ...(action === "check" && { examples: [{ title, input: { body: {} } }] }),
      ...(properties && { inputSources: Object.keys(properties).flatMap(name => {
        const fields: Record<string, string> = { instanceId: "data.rows[].id", planId: "data.plans.all.id",
          jobId: action === "rollback" ? "data.rollback" : "data.job.id", revision: "data.revision", rules: "data.rows[].rules" };
        return fields[name] ? [{ field: "body." + name, operationId: "manager.updates.status", resultPath: fields[name] }] : [];
      }) }),
      keywords: ["更新", "版本", "插件", "宿主", "GitHub", action], relatedOperations: ["manager.updates.status", "manager.updates.summary", "manager.plugins.instances.read"]
    } };
  });
}
