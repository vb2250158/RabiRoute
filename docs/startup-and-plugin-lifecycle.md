# 启动窗口与插件生命周期

[English](startup-and-plugin-lifecycle_en.md)

双击 RabiRoute 会打开居中的无边框启动画面。光沿 Logo 逐步填充，文字显示当前启动阶段。当前宿主的托盘就绪后，光填满 Logo，画面自动收起。启动期间窗口由启动器收起，出现启动错误时可关闭错误提示。命令行查询、后台自启动和提权任务沿用各自的无窗口入口。

窗口创建与首帧绘制属于展示工作，不作为 Host 启动的前置条件；调用者要求隐藏启动时同样正常进入 Host。

## 核心先可用，其他功能逐步就绪

启动关键路径保留安装版本选择、原 Host 控制与进程所有权、Manager 身份和监听器，以及 profile 中 `readyRequires` 的真实依赖。插件管理和诊断来自宿主，不依赖某个业务插件是否成功启动。

其余插件在后台初始化。依赖尚未发布的插件显示等待依赖；一个插件缓慢或失败，不阻断无依赖插件与管理界面。源码补丁监听器在 Manager READY 后启动，其 compiler 与已进入的发布操作仍由原生命周期拥有者等待退出。读取依赖声明不等于执行所有插件的初始化。

插件初始化阶段与真实运行分开显示：

- **初始化中**：初始化尚未完成；更新时仍可保留原运行版本。
- **运行中**：原插件已发布；发布后的后台启动仍有初始化标记时继续显示准备状态。
- **正在停止**：设置已移除或停用，但原资源还在退出。
- **退出待确认**：显示原插件的具体诊断，无依赖功能继续可用。

退出完成后清除当前退役状态；历史诊断不会把已停止插件永久标为未退出。

连接在请求分派前就已关闭时，管理器会跳过处理。切换期间，管理器在排空时限后关闭仍在等待的连接，继续跟踪已受理的操作和子任务。清理完成前，新实例不能接管同一资源。清理失败时保留未确认状态。

初始化期间收到更新的配置或依赖时，Kernel 先取消被替代的初始化。原实例仍持有资源时，后续实例等待；原实例确认退出后，Kernel 自动继续当前请求的版本。已停用或移除的实例不会被迟到的退出结果重新启动。清理失败仍阻止替代实例接管。

## 安装、停用、卸载

在“插件”页选择已有版本安装，或填写**运行 RabiRoute 宿主的电脑上的插件运行包目录**进行导入。目录内应有 SDK 生成的 `rabi.plugin.json` 和对应入口、资源。此入口导入目录，不是 ZIP 上传。

宿主发布目录保持不可变。用户导入的包位于 `data/plugins/packages/<pluginId>/<version>`；显式安装的包版本也会保留在这个目录，避免宿主升级后丢失独立选择的插件版本。同一插件同一版本的不同字节不会覆盖原包，应更新插件自己的版本。

启用、停用和安装成员关系由原 `PluginProfileSettings` 按实例保存，保留原设置版本检查。卸载会移除有效成员关系，通过原 Kernel 取消初始化、撤回注册并释放资源；配置和业务存档保留。重装已移除的同一版本时复用原实例身份。仍已安装的包可添加独立实例，是否存在能力冲突由真实插件声明与 Kernel 报告。

HTTP 接收设置不代表资源已经退出。页面按原状态事件和读取结果展示初始化、停止或失败；结果未知时读取原状态，不自动重复安装。坏实例文件只影响该实例，健康邻项仍能使用；安装不会覆盖身份不符或损坏的目标设置文件。

## 插件作者：异步初始化与释放

所有执行入口沿用统一的 `activate(context): void | Promise<void>`。声明式插件不执行额外业务代码。异步工作由原 activation 和 `EffectScope` 拥有：

```ts
export async function activate(context) {
  const resource = await openResource({ signal: context.lifecycle.signal });
  context.effects.adopt(() => resource.close(), "resource connection");
  context.services.provide("example.resource@1", resource);
}
```

初始化取消后不得继续注册服务。迟到取得的资源仍交给原 scope 释放；返回的释放 Promise 必须表示真实退出。CPU 密集计算使用原 Worker 执行方式，仅给函数加 `async` 不会把同步计算移出主线程。依赖按 manifest 声明，宿主不硬编码插件启动名单。

Kernel 的 `.switch()` 默认仍等待该次初始化。Manager 对非必要初始化使用 `initialization: "background"`；`settle(instanceId?)` 等待原有工作，`pendingRetirements()` 投影实际资源拥有者。初始化和清理不占全局 mutation 队列，发布与回滚仍走原事务。

插件包加载、Kernel 激活及初始化步骤的默认超时为 60 秒。Manager 批量注册 API 时先捕获定义快照，再逐项编译并让出事件循环，最后校验新增路由并一次发布。取消或校验失败保留原 API 目录。

如果系统繁忙，编译回调可能还没开始就已超时。每批仅在这种情况下允许再调度一次，沿用原快照和时限。已经开始执行的回调不会重放。

Manager 命中已校验的插件运行缓存时，继续核对源包和运行文件，省去临时目录的创建与清理。源包或缓存内容与预期摘要不一致时，仍按原校验结果拒绝加载。

## Web 模块的独立初始化与退出

Web 壳层显式使用 `refreshWebPluginModules({ initialization: "background" })` 提交目录意图；默认调用仍等待本次模块工作。每个模块独立初始化或退出，一个模块的异步挂起、拒绝或慢清理不会占住其他模块与后续目录读取。已经注册的健康页面照常导航；尚缺 renderer 的目标按真实待初始化状态显示加载。

撤销模块时立即撤回原注册并取消初始化，迟到的注册不会重新出现；原 activation 返回的真实清理仍必须完成。同 ID 的替换等待旧 owner 退出，无关 ID 可以继续。`disposeWebPluginModules()` 返回的 Promise 只等待调用时捕获的原 owner，后续新目录恢复的模块由自己的 owner 管理。失败保留对应诊断，后续明确刷新可重试，不增加自动重试计时器。

同进程中的同步死循环不在这些异步生命周期边界的隔离范围内。

## 主题插件替换启动动画

启动窗口跟随现有 `desktop settings.webTheme`，不另建启动主题开关。主题包在原静态 `theme` contribution 的 `value.startup` 声明外观。示例：

```json
{
  "kind": "theme",
  "id": "example.theme",
  "value": {
    "surface": "shared.themes",
    "hosts": ["web", "desktop"],
    "themeId": "example",
    "webResourceId": "example.web-theme.v1",
    "startup": {
      "schemaVersion": 1,
      "light": {"background": "#F5F8FC", "foreground": "#17242C", "accent": "#22BEC5"},
      "dark": {"background": "#111B21", "foreground": "#F0F6FA", "accent": "#6CE8E6"},
      "motion": "orbit",
      "logo": "./assets/logo.ico",
      "frames": [
        {"logo": "./assets/frame-1.ico", "durationMs": 160},
        {"logo": "./assets/frame-2.ico", "durationMs": 160}
      ]
    }
  }
}
```

静态资源文件使用现有 `{"contributions": [...]}` 包装，`entries.manager` 与 `entries.desktop` 可同时声明 `execution: "declarative"` 并引用该文件。供 Web 下拉选择时，包的 Web 入口还须通过原 `api.registerTheme` 注册相同 `themeId` 与 `webResourceId`；启动器不执行这段 Web 代码。

主题可用 ICO 图标和各帧持续时间定制 Logo。内置光效会沿当前 Logo 填充。已有的 `orbit` 和 `breathe` 都启用路径填充，分别使用较慢和较快的光带呼吸节奏。选用 `none` 或在系统中关闭动画时，各阶段直接切换到对应静态画面。启动器先显示品牌 Logo，再异步预载主题帧，并在关闭窗口或切换主题时释放原资源。

Manager 在设置提交、插件成员或包变化后更新可重建的 `data/desktop/startup-theme.json` 与当前 SHA 图标缓存。冷启动只读取该本地表现，不等待 Manager 或加载主题脚本。主题停用、卸载、资源缺失时使用品牌表现，宿主继续启动；不再引用的派生图标会清理，正式配置和插件原资源不受影响。
