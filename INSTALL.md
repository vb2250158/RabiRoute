[English](INSTALL_en.md) | 简体中文

# 安装更新规范

已安装带更新中心的 Windows x64 正式版时，打开 **插件 → 更新 → 全部更新**。也可只更新兼容插件、只更新宿主或开启自动更新。日常更新由本机程序完成，详见[更新中心](docs/update-center.md)。

首次安装、旧版升级或需要 Agent 协助排障时，在目标电脑上打开你平时用的 Agent，将对应的一句发给它。

- **首次使用**。请先读完 https://github.com/vb2250158/RabiRoute/blob/main/docs/agent-install-prompt.md ，检查这台电脑的安装前置，再结合当前情况问我想配置哪种连接。
- **更新已有安装**。请按 https://github.com/vb2250158/RabiRoute/blob/main/INSTALL.md 检查并更新这台电脑的 RabiRoute。

Agent 收到首次安装请求时，先完整阅读[首次安装提示词](docs/agent-install-prompt.md)，按步骤执行。下方流程用于确认平台、选择渠道和安装 Host。

## 安装或更新 Host

1. **读取当前规范。** 打开[官方仓库 main 的安装更新规范](https://github.com/vb2250158/RabiRoute/blob/main/INSTALL.md)。从本次读取的同一提交取得需要的脚本。新电脑可以单独下载脚本，无需克隆仓库或准备编译环境。
2. **识别这台电脑。** 核对系统、已有安装目录、实际运行版本及更新渠道。已有安装沿用原目录和渠道，新装 Windows x64 默认使用公开稳定版。轻量远端节点沿用[节点更新流程](docs/lan-rabi-agent-bootstrap.md)，其他平台见[快速开始](docs/getting-started.md)。
3. **执行安装或更新。** 对 Windows 公开渠道，运行 [Install-PublicWindowsRelease.ps1](scripts/Install-PublicWindowsRelease.ps1) 并传入 `-Install`；自定义或便携安装加 `-InstallRoot "<实际目录>"`。脚本会判断新装、升级或保留当前版本，校验下载并在需要时打开 Setup。已配置内部签名渠道的主机走[原渠道](docs/rabilink-pc-pairing.md#windows-主机自动升级)。用户明确要主线最新版时，核对 main 提交与渠道产物；有差距就说明两个版本，并按[发布流程](docs/windows-launcher-and-packaging.md#安装包发布与使用端验收)准备和验证缺少的包。保留当前可用版本直到目标包就绪。
4. **确认完成。** 核对原安装根的 `current.json`、实际运行的 Host 路径、Manager 版本和 WebGUI。升级时回读原配置和常用启动入口。同一 Windows 用户下其他目录可能共用 Host 和卸载登记；完整 Setup 的新装与升级测试使用独立 Windows 测试机或虚拟机。发生错误时先查本次 Setup 日志、安装事务和原版本状态，再决定重试或恢复。
5. **简短回报。** 给出安装前后实际版本、总耗时和需要用户介入的次数。没有可用更新时，给出本机版本和渠道最新版本；仅下载、仅落盘或仍在等包时，按实际阶段报告。

## 已有安装的现场判断

更新前后，按[逐机更新与插件核对](skills/rabiroute-build/references/update-audit.md)检查这台电脑实际安装的插件。保留停用、固定及选装设置。版本号相同时也要核对运行包和实际网页资源。

- 开始时记录请求对应的目标。主线更新记录提交号和版本；本地缓存包须能对应目标及可信的构建记录。公开脚本返回 `keep` 只说明版本比较结果。核验本地包来源应比对该产物的可信摘要。读取远端规范或单个脚本即可完成的步骤，直接读取，保留用户工作树。
- 通过能持续运行的任务启动 Setup，保留任务标识、进程和日志。工具等待超时后先查询原任务与事务。启动环境有冲突时，用登录用户的正常环境启动，并保留系统和用户的环境设置。
- 按升级前实际用到的入口验收。例如此前通过 RabiLink 使用的主机，还要从另一端读回同一设备的 Manager。远端离线时分别报告本机结果和待验的连接。用较旧候选完成升级时，记录已到达的版本、与目标的差距及原发布任务的下一步。
- 统计从请求到目标就绪的总耗时，分别记录安装器耗时、重试次数、Agent 临时处理和用户介入。已有包的准备时间单列，方便与首次安装或下一次升级比较。
