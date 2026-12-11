# 图标与资料来源

## 图标

`openclaw.svg` 由本包自行绘制（MIT，与仓库许可证一致）：抽象双钳加中线，不复制 OpenClaw 官方 mascot 的任何位图或品牌资源，仅用于本包在 RibiWebGUI 的 Agent 卡片标识。

## 探测与协议依据

本包的全部命令与路径结论来自 2026-12-09 在本机的只读实测，以及与官方文档的交叉核对：

- OpenClaw 官方文档：<https://docs.openclaw.ai>
  - [网关 RPC](https://docs.openclaw.ai/cli/gateway/query)（`openclaw gateway call agent`、`--params`、`--expect-final`、`--json`、`--timeout`）
  - `openclaw sessions`（`--json`、`--all-agents`）
  - `openclaw gateway`（`--port`、`--auth`、`--bind`）
  - `openclaw devices`（`list`、`approve`、`reject`）
- 本机运行时（QClaw 内置，只读读取）：
  - `C:\Program Files\QClaw\v0.2.23.532\resources\openclaw\node_modules\openclaw\package.json` → `name=openclaw`、`version=2026.4.21`
  - `...\resources\openclaw\node_modules\openclaw\openclaw.mjs`（CLI 入口）
  - `...\resources\node\node.exe`（内置 Node，`openclaw.mjs` 要求 Node ≥ 22.12）
  - `...\resources\openclaw\config\bin\openclaw.cmd`（依赖 Electron 注入的 `QCLAW_CLI_NODE_BINARY` / `QCLAW_CLI_OPENCLAW_MJS`）

## 未使用的资源

本包不包含 OpenClaw、QClaw 或腾讯的任何二进制、字体、图标或品牌素材。
