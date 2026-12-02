[English](INSTALL_en.md) | 简体中文

# 安装更新规范

在要安装或更新 Rabi 的电脑上，新开一个 Agent 会话，说这一句即可：

> 看看远端仓库的安装更新规范，更新一下 Rabi。

## Agent 执行步骤

1. **读取当前规范。** 打开[官方仓库 main 的安装更新规范](https://github.com/vb2250158/RabiRoute/blob/main/INSTALL.md)。从本次读取的同一提交取得需要的脚本。新电脑可以单独下载脚本，无需克隆仓库或准备编译环境。
2. **识别这台电脑。** 核对系统、已有安装目录、实际运行版本及更新渠道。已有安装沿用原目录和渠道，新装 Windows x64 默认使用公开稳定版。轻量远端节点沿用[节点更新流程](docs/lan-rabi-agent-bootstrap.md)，其他平台见[快速开始](docs/getting-started.md)。
3. **执行安装或更新。** 对 Windows 公开渠道，运行 [Install-PublicWindowsRelease.ps1](scripts/Install-PublicWindowsRelease.ps1) 并传入 `-Install`；自定义或便携安装加 `-InstallRoot "<实际目录>"`。脚本会判断新装、升级或保留当前版本，校验下载并在需要时打开 Setup。已配置内部签名渠道的主机走[原渠道](docs/rabilink-pc-pairing.md#windows-主机自动升级)。用户明确要主线最新版时，核对 main 提交与渠道产物；有差距就说明两个版本，并按[发布流程](docs/windows-launcher-and-packaging.md#安装包发布与使用端验收)准备和验证缺少的包。保留当前可用版本直到目标包就绪。
4. **确认完成。** 核对原安装根的 `current.json`、实际运行的 Host 路径、Manager 版本和 WebGUI。升级时回读原配置和常用启动入口。同一 Windows 用户下其他目录可能共用 Host 和卸载登记；完整 Setup 的新装与升级测试使用独立 Windows 测试机或虚拟机。发生错误时先查本次 Setup 日志、安装事务和原版本状态，再决定重试或恢复。
5. **简短回报。** 给出安装前后实际版本、总耗时和需要用户介入的次数。没有可用更新时，给出本机版本和渠道最新版本；仅下载、仅落盘或仍在等包时，按实际阶段报告。
