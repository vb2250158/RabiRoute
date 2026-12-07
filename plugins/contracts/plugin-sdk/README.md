简体中文 | <a href="./README_en.md">English</a>

# RabiRoute Plugin SDK

面向插件作者。插件通过 `definePlugin()` 声明入口，只使用版本化服务、权限、贡献和作用域资源接口，不导入 Manager、Gateway、WebGUI 或 Desktop 源码。

```js
import { definePlugin } from "@rabiroute/plugin-sdk";

export const activate = definePlugin({
  activate(context) {
    const routes = context.services.require("host.http.routes@1");
    context.effects.add(() => routes.register(context.identity.instanceId, []));
  }
}).activate;
```

`createPluginTestHarness()` 用于树外插件合同测试。测试必须覆盖激活、缺少权限、缺少依赖和释放后的注册清理。

`context.lifecycle` 提供完整 activation 的取消信号和故障上报，`effects.adopt` 接管准备阶段取得的私有资源。`context.publication.add({ publish, rollback, afterPublish?, retire? }, label?)` 用于发布边界：同步可逆指针切换与服务/贡献图同时提交；发布后启动与旧 owner 退役分开。独占 worker 在 `afterPublish({ previousRetirement, signal })` 中等待旧实例完整退役再启动。详见[publication 生命周期](../../../docs/plugin-publication-lifecycle.md)。

正式纯生命周期入口是 `@rabiroute/plugin-sdk/publication`，直接导出同一 `PublicationScope` 实现及 `PluginPublication`、`PluginPublicationContext`、`PluginPublicationRegistrar` 类型。该 leaf 不导入运行时代码或业务类型；SDK 根入口仍转导出同一个类。Plugin Kernel 只允许从该 leaf 具名导入 `PublicationScope` 与显式类型导入/导出上述三种类型，不允许依赖 SDK 根入口、其它 leaf 或业务模块。

架构检查按 AST 识别 effects 清理和 publication 的真实 `retire`，支持包内可解析的生命周期引用；空回调、注释或字符串不算清理。该静态门禁不能替代实际资源 drain 与失败回滚测试。

## Agent 包

包入口先用 `parseAgentAdapterPackageDescriptor()` 读取并验证包描述文件，再准备宿主模块和创建平台实现。该函数复用同一 manifest 校验；准备失败时，入口 catch 与原生 rollback 共用一个 memoized disposer，真实资源只回收一次。

Agent 的 Manager、Gateway 和 Web 入口属于同一独立包，使用描述文件中的显式 `type` / `capability` 映射；原有会话 ID 和外部执行 owner 保持不变。平台实现、协议和扫描 worker 随包构建，`host.agent-adapters@1` 仅提供通用宿主端口。

Web 入口直接声明 `entries.web: { execution: "in_process", module: "./web/client.mjs" }`。完整 Web 构建生成该文件，内容为 `export { activate } from "/assets/<本包入口>.js";`。发布器直接解析这层正式 wrapper，并将独立卡片模块及其资源固定到同一 Web 版本；不要另加 `web.mjs` 多级转发。

包入口可按下列方式发布真实实现：

```js
import { definePlugin, ownAgentAdapter } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const service = context.services.require("host.agent-adapters@1");
  const host = service.forActivation?.(context.config) ?? service;
  await host.prepareModules(hostModules);
  const owned = createImplementation(host).createAgentOperations();
  ownAgentAdapter(context, {
    type: "exampleAgent", capability: "agent.adapter.example-agent@1",
    manifest: {
      type: "exampleAgent", label: "Example Agent", maturity: "experimental",
      transport: { protocol: "http", mode: "original-owner" }, capabilities: {}
    },
    sessionBinding: { sessionId: "exampleSessionId", workspace: "exampleCwd" },
    operations: owned.operations, dispose: owned.dispose
  });
} }).activate;
```

`parseAgentAdapterDescriptor()` 验证并深度冻结描述信息；`managedTasks` 中值为 `false` 的项规范化为未声明。`ownAgentAdapter()` 使用同一校验，将不可变 `manifest`、`sessionBinding` 字段映射同时发布到原生服务和 `agent-adapter` 贡献。已验证的 active owner 元信息优先于更新失败的源文件；关闭端的已保存绑定仍可读取，实际执行必须取得当前 active provider。

`invoke(operation, payload, invocation?)` 持有一次受理租约直到操作真正结束。多步工作可使用 `acquire(snapshot)` / `lease.call()` / `lease.release()`，并在 `finally` 释放；`runAcceptedWork()` 适合原 owner 子进程、回执或复合操作。停用后拒绝新工作，已受理请求保留原快照和租约；替换 activation 等待原 owner 完整退役后开放受理，不能自动重发或停止外部 Agent。

`agent-adapter.json` 的同步兼容投影由 `node scripts/generate-agent-plugin-metadata.mjs` 生成。它仅服务旧同步描述及 wire 兼容调用，不代表启用或就绪；运行中通过原 profile、原生服务和声明元数据解析。待这些同步消费者全部迁到声明读取端口并完成历史绑定回归后，删除生成投影及兼容导出。配置增量及共享 worker 的实际依赖边界见 [Agent 接入规范](../../../docs/agent-adapter-standard-requirements.md) 和 [publication 生命周期](../../../docs/plugin-publication-lifecycle.md)。

### 工作台纯文本模型 v1

Agent Manager 插件在 `manifest.capabilities` 声明 `"workbenchTextModel": 1` 并实现 `WorkbenchTextModelOperations`。工作台动态发现已发布的插件，以适配器 `type` 和原始模型 ID 保存选择。上游增加模型或推理档位时，由原目录接口刷新。

- `workbench.text.v1.catalog({ refresh })` 返回安装状态、模型 ID 和显示名称，可附带缓存状态和脱敏的刷新错误。
- `workbench.text.v1.run({ model, text }, invocation)` 校验确切模型 ID，再通过 `invocation.execute` 使用工作台提供的空目录、进程租约、超时和取消。适配器启动纯文本模式并解析原生回执，完成后返回 `{ text }`。客户端提交模型与文字，提示词经标准输入传入。

工作台在启动进程前检查模型共享授权。v1 支持文字输入和输出。适配器停用后，画布仍能读取原模型引用，执行时报告该执行端不可用。

## 在独立插件仓库构建

安装 `@rabiroute/plugin-sdk` 与 `@rabiroute/host-api`，在包中运行 `rabi-plugin-build --root . --output ./dist`。`runtime.build.json`、`manager-runtime.build.json` 和 `egress-runtime.build.json` 描述本插件真实源码入口。源码在自己的目录内相互引用；共享宿主能力使用 `@rabiroute/host-api/<moduleId>`。builder 只读已发布的导出签名，不读取宿主 TypeScript 源码。已有输出带有本插件构建回执时可重复构建；编译失败保留上一份可用输出，未知目录不会被覆盖。

构建产生的 `hostModules` 由宿主预加载；`createImplementation(host)` 使用原共享拥有者，保持配置、路由、存储和回执的单一状态。worker 是独立进程，不能直接使用主进程宿主端口；给 worker 提供进程内契约后再构建。前端入口仍使用已声明的 Web 构建工具与共享 UI 依赖。

扫描 worker 在 descriptor 中声明 `mode: "host-factory"`，产物导出 `hostModules` 与 `createImplementation(host)`。通用宿主 worker 在子进程中创建并准备自己的公共端口，再调用任务指定的扫描导出；主进程端口不会跨进程传递。普通独立 worker 直接打包自己的代码和资源，不能导入主进程宿主端口。

## 测试入口

在宿主工作区先运行 `npm run build`，再运行 `npm run test:plugins`，收集原生插件和既有集成的 MJS 测试；根 `npm test` 也包含此入口，TypeScript 测试保留在主测试阶段。

独立插件的合同测试使用 `createPluginTestHarness()`。视频等验证真实宿主拥有者的集成 fixture 需要当前宿主工作区、构建产物及其开发依赖，按集成测试运行；它们不代表一个独立插件仓库已经安装或运行了宿主。

## Gateway listener descriptor（Host @3）

`host.message-endpoints@3` 保留通用消息端服务，并在 Manager 的 `manager` 端口上提供 `GatewayListenerAccess`：`readListener(gatewayId, localName)` 只读当前正式 registry；`waitForListener(gatewayId, localName, { signal, timeoutMs })` 在有界等待内观察原子进程发布。Host 同时保留 `@1`、`@2` 服务，新消费者声明 `@3`，不在旧 Host 上降级猜端口。

`GatewayListenerDescriptor` 包含原 Gateway generation、PID、listener/lease 标识和实际地址。`assertCurrent()` 在每个依赖步骤前验证原 owner；描述符不拥有持久配置，不授予设备或进程权限，也不能把缓存单独当作就绪。停止时取消等待，原 listener 退役或换代后拒绝旧描述符。见[NapCat 完整调用链](../../../docs/napcat-dynamic-ws.md)。

## 独立 Web 构建入口

Web 插件可直接从 SDK 使用 `@rabiroute/plugin-sdk/web-builder`，无需 RabiRoute 的 `src/plugins` 或 profile 源码树。插件仓库提供 `package.json`、`rabi.plugin.json` 和 `rabi.webSource`（或显式 `entry`）。构建工具从该插件自己的 `devDependencies` 加载 `vite`、`@vitejs/plugin-vue`；也可显式传入同一工具链。仅使用原生 SDK 的消费者不需要额外加载这些 Web 工具。

```js
import { buildPluginWebPackage } from '@rabiroute/plugin-sdk/web-builder';

const result = await buildPluginWebPackage({
  sourceDirectory: process.cwd(),
  outputDirectory: './candidate/web',
  runtimeCatalog: './target-web-runtime.json'
});
```

`runtimeCatalog` 来自目标 WebGUI 的 `assets/web-runtime.json`，也可传已解析对象。自定义资源格式在 `rabi.webContentTypes` 或 `contentTypes` 按扩展名声明 MIME，随包生效。产物自带入口、按需资源与 `module.json`；已有同插件构建目录通过暂存/替换更新，构建失败保留原目录。输入源目录、其父目录和包含输入文件的路径不能被当作输出清空。返回的 `inputs` 是供私有构建核验使用的绝对路径，不写入公共资源清单。Web 依赖在候选激活时核对实际共享导出，正常 API 调用不经过该检查。

## 原生动作应答与托管媒体

发送形态通过 `receiptMode` 声明回执合同。默认 `message` 模式要求真实的非零消息 ID。`ack-only` 模式由插件核对平台肯定应答后返回 `{ acknowledged: true }`，公共结果为 `status: "acknowledged"`，原回执记录 `acknowledgementOnly: true` 与 `platformVerification: "unknown"`。原生消息可见性、处理完成和业务结果分别沿各自 owner 验证。

`readText` 投影全部实际发出的调用方文字，`readMedia` 投影媒体类型和托管上传或计划附件引用。宿主沿原输出策略、来源授权和文件租约处理请求，插件在平台调用前再次核对 Route、实例及账号。确实没有调用方文字的形态可声明 `allowEmptyText: true`。超时或缺少肯定应答时保留原投递 ID 的待确认状态，后续查询原回执。

Agent 使用 `POST /api/agent/send`。已授权的 Manager 原生 HTTP 操作可使用 `host.message-endpoints@4.manager.submitAgentSendVariant(request, body, assertCurrent)`，原请求身份、稳定投递 ID 和受管发送策略贯穿同一条链。对应公开合同为 `agent.send` 1.2.0、`agent.send.capabilities` 2.2.0 和 `agent.send.receipt.read` 1.1.0。

## 消息端 Host @4

`host.message-endpoints@4` 在既有服务上追加原资源缓存端口 `manager.resourceObjects`，提供内容 SHA-256 身份的 `put`、`read` 与按 owner 枚举。每个对象沿原 1 MiB 分块限制存储，完整产物由插件持有的最后提交清单关联。枚举只读，内容与索引损坏沿原错误返回。

管理配置沿 `manager.writeRoute` 的单 Route CAS 及 `manager.resolveRouteMutation` 的原操作 ID 回读。token 自有写入在持久回读和原生账号验证后交接本次绑定 authority，原资源释放会等待取消及清理完成。原生 Gateway 的活动插件证明由同一子进程发布，并通过 `GET /gateways?summary=1` 的 `data.manager[].gatewayEndpointPlugins` 读取 PID、generation、包 hash 与 activation ID。
