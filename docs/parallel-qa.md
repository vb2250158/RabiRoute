<!-- docs-language-switch -->
<div align="center">
<a href="./parallel-qa_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 多实例并发验收

构建一次，分别在独立的 Manager 中验证设备、技能和角色配置页面。每个场景有单独的进程、角色、回环端口、临时目录、进程锁和无痕浏览器。所有实例共享同一份构建。操作只使用合成数据，不需要登录或连接远端设备。

## 第一次运行

在仓库根目录安装锁定的开发依赖，安装 Playwright 使用的 Chromium，然后构建。

```sh
npm ci
npx playwright install chromium
npm run build
npm run qa:parallel
```

已有相同构建时可直接运行最后一行。要使用已有的 Chromium，可在当前终端将 `RABIROUTE_QA_CHROMIUM` 设为浏览器可执行文件的绝对路径。浏览器测试使用临时用户目录。

| 场景 | 实际操作 | 判定条件 |
| --- | --- | --- |
| `nodes` | 打开节点管理，从工具栏刷新。在浏览器中延迟实例目录响应并返回 503，再单独模拟跨设备主机目录返回 502，最后恢复 | 请求完成前没有成功提示。失败时显示警告。主机目录单独失败也有警告。两项都恢复后才显示成功 |
| `skills` | 打开合成角色的技能页，依次模拟读取成功、503、403、恢复、401 和再次恢复，再点击技能卡 | 临时失败保留列表，撤权或登录失效时清空并说明原因，恢复后显示详情 |
| `draft` | 打开语音设置。在刷新请求尚未返回时输入两个关键词，等待第一次保存时再输入第三个，随后再次刷新 | 三个词全部保留。两次模拟保存依次使用正确的配置版本和幂等键。回读确认测试服务端的配置和版本均未改变 |

每个场景先验证真实角色目录和目标接口，再在浏览器中注入指定故障。浏览器为跨设备主机目录和技能卡片提供样例，在本地确认测试角色的选择，并在浏览器内模拟配置保存。只读模式阻止业务写入。报告中的截图反映本轮合成数据，不代表平台账号已接通。

## 看结果和单独复测

终端打印证据目录。默认位于 `data/acceptance/qa-*`，每次使用新目录。用浏览器打开 `index.html`，可以逐轮查看截图、耗时、失败阶段和单独复测命令。`report.json` 保留实例身份、模块摘要和原始结果。每轮的 `readiness` 从接口检查开始，分别记录插件和角色目录的就绪进度。即使插件已全部启用，角色目录也可能只加载了一部分。QA 会等到 `/meta` 的 `routeLifecycle.catalog.state` 为 `ready` 后再核对运行版本和角色列表。此后接口出现 503 或缺少预置角色，当前场景立即失败。出现超时时，报告列出最后一次采样中最多八个尚未就绪的插件。失败保留阶段、错误和重跑命令，页面可用时还会保存 `failed.png`。某一场景失败不取消其他场景。所有场景退出后才返回最终结果。

每轮页面测试从开始导航计时。报告中的“外框可见”表示主界面已出现。“目标控件可操作”表示刷新按钮、技能卡片或语音唤醒词输入框已通过浏览器的可见性、位置稳定性、启用状态和点击命中检查。角色场景还包括切换到语音页的操作。两项耗时分别保存在 `shellMs` 和 `actionableMs`。截图和故障恢复另计入整轮操作时间。

浏览器转给本轮 Manager 的 API 请求如果返回 5xx，场景会失败。测试主动返回的错误只用于检查页面的恢复表现。启用了语音管理插件的场景还会直接核对未启动的托管语音服务显示离线，`--api-only` 同样执行这项检查。

```sh
npm run qa:parallel -- --case nodes
npm run qa:parallel -- --case skills
npm run qa:parallel -- --case draft
npm run qa:parallel -- --jobs 3
npm run qa:parallel -- --jobs 1
npm run qa:parallel -- --repeat 3
npm run qa:parallel -- --api-only
npm run qa:parallel -- --full-profile
npm run test:qa
```

- 日常默认最多同时启动两个实例。使用 `--jobs 3` 可让三个场景同时启动。机器繁忙时使用 `--jobs 1` 保持同一批场景串行运行。对比速度时保持构建、浏览器、场景和配置一致。
- `--repeat 3` 在每个场景内复用已启动的 Manager，连续运行三轮。每轮重新检查身份和业务接口，开启独立浏览器，截图保存到各自的 `round-序号` 目录。每次重新构建后都请重新启动验收命令。
- `--api-only` 仅验收接口、身份和生命周期。默认按场景选择构建中已启用的插件。发版前使用 `--full-profile` 验证桌面默认插件组合，这会占用更多时间和内存。
- `--output DIR` 指定证据的父目录。报告中的 `readyMs` 表示控制面可用，`businessMs` 表示目标插件和接口可用，`elapsedMs` 包括退出。验收前后会核对 Manager 入口、后端模块目录、插件配置与构建记录、网页版本。两次摘要不同，或结束时缺少产物，整轮判为未通过，保留各场景的结果。
- 只关闭本次启动且核过身份的测试实例。若无法确认正常退出，报告会注明保留目录。先核对进程状态，再处理残留文件。

新增场景时，在 `scripts/lib/qa-manager-scenarios.mjs` 声明所需实例、入口和真实读接口，在 `scripts/lib/qa-manager-browser.mjs` 编写页面操作和断言，并补充 `scripts/qa-manager.test.mjs`。保持安装版和用户工作目录独立。

## 检查冷启动

若宿主报告准备、激活或发布后启动超时，QA 会显示对应阶段和时限，不会保存插件返回的原始错误。

后端构建会预先编译内置远程电脑、统一设备控制和角色接口的大型校验规则，以及 QQ 消息端的请求和响应校验规则，只有完整规则规范化后完全一致才会复用。构建后运行 `npm run test:api-validators`，核对有效和无效输入与常规 Ajv 编译的结果，并验证改动过的规则会独立编译。并发 QA 会把生成文件纳入构建指纹。报告出现 `api.contractCompile` 时，查看失败实例和超时时限，用相同配置重跑该场景。

## 网关专项回归

在仓库根目录完成 `npm ci` 后，运行 `npm run test:gateway-watch`。最多两个测试进程并行验证加载器、文件通知、Webhook 和心跳插件。测试会准备所需的两个插件，用临时目录和本机回环地址启动网关，无需桌面构建或浏览器。

同一份插件源码和依赖重复测试时，可为测试进程设置 `RABI_PLUGIN_CANDIDATE_ROOT`，指向已构建的 `dist/plugins` 绝对路径。插件或构建依赖有变化时，清除此设置，让测试重新准备插件。

## Windows 上限制验收进程的 CPU 用量

同时运行其他程序时，可在仓库根目录用 Python 3 执行下列命令。它复用上面的构建和验收脚本，只依赖 Python 标准库，`node.exe` 需在 PATH 中。

```powershell
python tests/qa-manager-windows.py --jobs 3 --repeat 3
python tests/qa-manager-windows.py --jobs 3 --api-only
python tests/test_qa_manager_windows.py
```

前两条命令分别执行浏览器验收和接口验收，第三条检查启动脚本。

默认合计 CPU 上限为 25%。下面这条命令把三个实例和浏览器限制在整机 10% 的 CPU 时间内，适合复测高负载下的冷启动。可把 `--cpu-percent` 设为 1 到 100 的整数。上限过低时可能触发超时。

```powershell
python tests/qa-manager-windows.py --cpu-percent 10 --jobs 3 --full-profile
```

每次调用创建一个临时 Windows 作业对象，同一次验收的启动脚本、Manager 和浏览器等子进程共享这份预算，进程优先级为“高于正常”。同时运行两条命令会各自拥有一份预算。正式应用与其他进程保持原设置。

脚本把其余参数原样传给 `qa-manager.mjs` 并返回它的退出码。报告中的整组复测命令保留场景顺序、并发数、轮数、插件范围和 CPU 上限，直接复制可在新目录复测。场景下方的命令只重跑对应实例。Windows 不允许创建、设置或加入作业时，脚本会报错并停止。此时可单独运行 `npm run qa:parallel -- --jobs 1`。

## 本机 Windows 候选

本机切换只需要已验证的 `distribution` 目录时，给 `scripts/build-windows-release.ps1` 传入 `-DistributionOnly` 和新的空输出目录。此模式沿用发布清单、启动自检和 Web 兼容性检查，省去安装组件拆分、便携压缩包及安装程序。正式对外发布仍按[构建规范](../skills/rabiroute-build/SKILL.md)制作并校验所需文件。
