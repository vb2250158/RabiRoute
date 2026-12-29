简体中文 | [English](./plugin-publication-lifecycle_en.md)

# 插件 publication 生命周期

状态：内核与正式 SDK 已实现，使用隔离 fixture 验证。各插件迁移、统一构建与运行验收由对应插件和发布 owner 完成。该接口不改变应用 generation 或连接权限。

同步 publication 适用于 `in_process` 执行。`isolated` RPC 当前没有同步跨进程提交协议，不能用该回调承诺 Manager 原子指针切换；该模式的调用应明确拒绝为不支持。声明式插件只注册贡献，不执行 publication 回调。

`in_process` 是可信本机代码的执行边界。业务处理、资源获取/释放和 publication 回调完整执行其同步栈，不用固定墙钟期限强制打断事务或跳过 `finally`。异步操作仍受原期限和取消信号控制，实际资源结束前保持归属并等待释放；超时不能冒充未提交或已清理。纯结果计算的保护不扩展成原业务事务抢占。需要隔离失控或不受信任代码时使用现有 `isolated` 子进程执行器；本合同不承诺可信进程内无限循环可安全中断。

## 正式接口

通过 `@rabiroute/plugin-sdk` 导出的类型与 `activate(context)` 使用：

```ts
type PluginPublicationContext = Readonly<{
  signal: AbortSignal;
  previousRetirement: Promise<void>;
}>;
type PluginPublication = Readonly<{
  publish(): void;
  rollback(): void;
  afterPublish?(context: PluginPublicationContext): void | Promise<void>;
  retire?(): void | Promise<void>;
}>;
context.publication.add(publication, label?);
```

首次激活或没有旧 activation 时，`previousRetirement` 是已完成的 Promise。替换时，它只对应相同 `instanceId` 的旧 activation，等待其 scope 的所有 disposer，包括请求/stream 的实际 owner drain。它不是整个旧 generation 的屏障，也不改变 HTTP、stream 或业务操作自身的完成定义。

## 宿主调用来源围栏

每次 `GenerationRuntime.switch(candidates, options)` 可以传入同步 `GenerationSwitchOptions.beforePublish?: () => void`，例如 `beforePublish: () => invocation.assertCurrent()`。该回调在全部候选异步准备、effects 提交和最终就绪校验之后，首次 publication 指针修改之前执行，位于同一 rollback/cleanup 事务内。来源撤销或身份变化时抛错，候选清理，旧服务/贡献图保持原值，`afterPublish` 不执行。未变化的 switch 也执行该围栏。

围栏只用于核对原调用来源和身份是否仍有效，不是新增逐功能 grant。它必须同步、只读；返回 Promise 会被明确拒绝，不能用异步检查冒充发布前围栏。调用方负责传入本次 invocation 的真实校验函数，内核不会从角色、计划或功能目录推导额外权限。

## 提交与失败

1. `activate` 准备候选服务、贡献和资源。不得覆盖活跃全局指针、写持久业务状态、暂停旧 job 或停止旧 supervisor。
2. 现有 `effects.add` 在候选准备阶段提交，用于能够撤销的注册与资源；此时当前图仍指向旧 activation。路由注册由 activation 身份隔离。它不是发布后工作入口。
3. 服务、贡献和就绪检查通过后，内核同步执行所有候选的 `publish`，随后立即切换活跃服务/贡献图；中间没有 `await` 或宿主发布观察回调。`publish` 仅做可逆、同步的指针切换，不做 I/O、不启动工作、不读取新图调用业务，也不返回 Promise。
4. 某个 `publish` 或后续暂存 `retire` 的注册抛错时，内核按逆序对所有已尝试回调调用 `rollback`，包括抛错的 `publish` 自身。失败组件、共享 Web 实现组及真实依赖者被撤回，无关候选仍可发布。已确认的旧 owner 可以继续服务；回滚未确认时撤回相关入口并保留清理围栏。全局发布围栏失败才取消整个发布尝试。已暂存的 `retire` 保持无效，不会误执行。`rollback` 只撤销本次变更，必须能处理部分写入；恢复失败以聚合错误报告，不声称成功恢复。
5. 所有 activation 的可失败注册都准备成功后，内核用不调用插件代码的同步 finalizer 一起确认发布，再切换活跃图并通知宿主。直到整批确认前，先准备成功的 activation 仍可 rollback。此后 `retire` 才具备执行资格，不再调用 `rollback`。
6. 内核开始旧 scope 退役并调用新 activation 的 `afterPublish`。独占 worker 必须先 `await previousRetirement`，再检查 `signal`，然后启动新 worker。无需独占资源的启动可与旧请求 drain 并行。未变化的 activation 不重复调用 publication 回调。
7. 旧 scope 先 abort，再按 effect 逆序清理。单项清理超时会留下诊断。如果本轮清理结束时旧实例的所有操作和资源都已成功退出，内核会标记 `lateConfirmed`，并在核对该实例没有待退出的 owner 后允许接管。仍未确认退出或清理失败时，`previousRetirement` 会 reject。插件须等待 worker 和请求实际结束。
8. `afterPublish` 的 Promise 由内核等待和观察；失败进入 `runtime_failed`，撤下该 activation 及其必需依赖消费者，触发宿主 `onRuntimeFailure` 并清理新资源。已经发生的持久写入或外部动作不会回滚，也不会恢复已开始退役的旧图。`switch()` 返回当前失败后的 generation。

失败候选从未注册 `retire`；在候选准备阶段已取得的私有资源应使用 `effects.adopt` 收回。正常发布后的替换、关闭或 runtime failure 都通过同一 effects scope 调用 `retire`，先触发 `lifecycle.signal`。重复 dispose 等待同一清理 Promise，不提前声称已完成。

退役超时后，内核仍保留未确认结束的旧 owner。即使失败的新 activation 已被撤下，后续重试的 `previousRetirement` 也不能绕过它。原 disposer 后续真实完成且成功后，新的重试才可通过屏障；原 disposer 抛错且无法证明完成时，屏障继续拒绝，不能仅因耗时已过而恢复独占启动。

Manager 对同一进程内的心跳调度器（`io.rabiroute.endpoint.heartbeat`，`endpoint.heartbeat@1`）提供一次自动接管。只有依赖切换使同版本、同内容的调度器重建，且启动失败直接来自旧实例的退役屏障，才会监听原始清理结果。旧实例与失败实例都确认退出后，Manager 在原协调队列重新读取选版和权限。只有代次、配置修订和候选图仍一致，且只需重建该调度器，才能发布。清理未确认、清理失败、人工协调请求、其他插件和再次启动失败均不触发自动重试。已受理或结果未明的任务只按原编号核对回执。

运行时关闭也检查这些已移出活跃图的未确认 owner；活跃实例为空不代表关闭完成。仍有未确认清理时，`GenerationRuntime.dispose()` 返回带 `shutdown` 诊断的失败；若关闭前已真实清理成功，则不再阻塞关闭。重复关闭调用返回同一个 Promise，保留首次关闭的失败结果，不因已设置关闭标记而改报成功。

## owner 与异步启动

Agent 插件可用 SDK 的 `ownAgentAdapter({ initialization: { mode, start }, dispose, ... })` 接管启动阶段。`exclusive` 沿用默认行为，等待同实例旧版本释放独占资源。资源彼此独立时声明 `independent`，新版本在旧请求收尾期间完成自己的 `start(signal)` 并开放调用。旧请求继续使用原版本。`start` 只在本次发布后执行一次，失败走内核局部退役，由 `dispose` 清理本次版本取得的资源。

无需自定义启动回调的 Agent 包，在 `agent-adapter.json` 的 `initializationModes` 按 `manager` 和 `gateway` 声明资源模式。未声明的入口沿用 `exclusive`。显式 `initialization.mode` 优先于包的声明。确认两个版本可各自完成请求并拥有各自资源后，再声明 `independent`。AstrBot、设备 Agent 和 WorkBuddy 使用独立初始化。

消息端通过 `ownMessageEndpointScan` 注册扫描。每个已进入的扫描持有原插件版本，直到实际探测结束。替换后新扫描进入新版本，旧版本等待已进入的探测结束后释放资源。扫描结果的展示回退只读取诊断数据。消息端共享模块在同一宿主内合并并发加载，成功后复用。一次加载失败只影响这次调用，后续协调可再次准备该模块。

Gateway 消息端通过 `ownMessageEndpoint` 接管独占传输。`start(startup)` 在占用端口或创建连接前用 `startup?.onFailure(dispose)` 登记一次真实的启动失败清理。成功时仍返回正常停止函数。SDK 在启动失败后等待登记的清理，清理成功后允许原实例在同一宿主内再次启动。清理失败或旧实现无清理凭据时保留退役围栏。Webhook 和飞书监听器在端口绑定前登记清理。

需要等待共享入站路由的传输可使用 `forwardMessageWithCompletion`。直接投递在原请求收尾后完成。分组消息在上下文记录和队列接纳结束后交给宿主队列，随后由队列继续处理。企业微信插件用该入口在旧连接退役时等待已接纳的消息。

`rollback` 和 `retire` 是不同动作：前者恢复尚未发布的尝试，后者释放曾经发布的 activation。旧 `retire` 不能无条件清空新全局指针、停止新 shared runtime 或恢复持久 job 状态。保留实际资源对象和 activation 身份，按 owner 比较后释放。

```ts
let previousOwner;
let ownedWorker;
context.publication.add({
  publish() {
    previousOwner = bridge.current; // 在提交时捕获，不在 prepare 时捕获
    bridge.current = service;
  },
  rollback() {
    if (bridge.current === service) bridge.current = previousOwner;
  },
  async afterPublish({ previousRetirement, signal }) {
    await previousRetirement;
    signal.throwIfAborted();
    ownedWorker = await service.startWorker(signal);
  },
  async retire() {
    await ownedWorker?.stopAndJoin();
    if (bridge.current === service) bridge.current = undefined;
  }
}, "service owner");
```

示例中的 `bridge` 是宿主已有稳定桥接对象，`service` 与 `ownedWorker` 属于当前 activation。若 `startWorker` 部分成功后抛错，插件仍须保存已取得的资源供 `retire` 或 `effects.adopt` 清理。异步回调必须自行结束、响应取消并等待后台工作；不允许脱离 scope 的未观察任务。

`createPluginTestHarness()` 覆盖单个插件的 publication 顺序和清理；跨 revision 原子性、失败保留旧图、真实请求/stream drain 使用 `GenerationRuntime` fixture 验证。同步回调中的第三方代码可主动观察中间状态，所以不得在其中调用外部观察器或重入业务；此合同不是 JavaScript 沙箱。

## 同版本包的来源

通过 `manager.plugins.instances.update` 对原实例 PATCH `expectedRevision` 和 `version`，Manager 先核验同一插件的已导入包，再经原设置事务固定版本并协调生效。省略 `enabled` 沿用原启用状态。明确选定的版本随实例设置持久化，发行 Profile 的默认版本迁移继续应用于沿用默认版本的实例。选中的包仍按本代依赖与激活合同验证。候选启动失败时，从实例读回运行包哈希和失败原因。

要恢复跟随发行版声明的包迁移，使用同一接口提交 `expectedRevision` 和 `followPackageMigrations: true`，省略 `version`。如迁移目标有冲突，原设置保留。

`GET /api/plugins/instances` 的 `removedInstances` 提供卸载时保留的 `instanceId`、`pluginId` 和 `version`。恢复时通过原安装操作提交这些值和当前 `expectedRevision`，沿用原配置和存储身份。退役进度继续从 `instances[].retiringActivations` 读取。

指定版本的目录按 managed、bundled、additional 顺序定位，随后完成包合法性、执行策略与授权目录校验。独立安装的原包跨 Host 更新继续采用其原内容摘要。

导入会核对所有根中的同版本内容摘要，确认相同后复用已有包。任一来源存在同版本内容冲突时返回 `PLUGIN_PACKAGE_VERSION_CONFLICT`，后续差量使用递增插件版本发布。


### 活动原生包身份

`GET /api/plugins/instances` 的 `runningVersion`、`runningPackageHash` 和 `runningActivationId` 来自当前活动的原生实例。配置新版本等待采用期间，这些字段继续对应原活动实例。验收时将运行哈希与已验收包哈希比较，并保留同一响应的应用代际和 Manager 身份。
