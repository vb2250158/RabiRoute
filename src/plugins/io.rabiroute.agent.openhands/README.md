简体中文 | [English](./README_en.md)

# OpenHands

本包拥有此 Agent 的配置卡片、扫描和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 `agent-adapter.json` 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

## 定位

RabiRoute 把聊天消息交给本机（或自部署）**OpenHands Agent Server** 的指定会话处理，并把「安装形态 / 服务健康 / 鉴权 / 工作目录 / 会话 / 诊断」显示在 RibiWebGUI 的 Agent 路由卡片里。

成熟度：**实验（experimental）**。地址、鉴权、会话扫描与投递三条链路都按官方 REST 合同实现并有单元测试，但**本机未安装 OpenHands**，因此「真实投递一条消息」和「两次投递复用同一会话」都没有在本机跑通。完成前不要把它当作默认稳定方案。

## 三条真实链路（联网核实）

| 形态 | 真实合同 | 是否可用作消息路径 |
| --- | --- | --- |
| npm Agent Canvas | `@openhands/agent-canvas` 1.51.0（2026-12 查询 npm registry），可执行名 `agent-canvas`，`engines.node >= 24`；`agent-canvas` 起完整本地栈，启动摘要给出 `Main UI: http://localhost:8000/`，也可 `--frontend-only` / `--backend-only` | 间接：它**自带** Agent Server，卡片填它的地址即可 |
| Python 包 | PyPI `openhands-ai` 1.11.0，`requires-python >=3.12,<3.14`；**该 wheel 内没有 `entry_points.txt`**，即 `pip install openhands-ai` **不会**产生 `openhands` 命令；包内是 `openhands/app_server` 与 `openhands/server/__main__.py`（FastAPI 应用，不是 CLI） | 否 |
| Agent Server REST | `openhands-agent-server`（[software-agent-sdk](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-agent-server)）：`python -m openhands.agent_server --port 8000`，`--host` 默认 `127.0.0.1`；`GET /alive`、`GET /health`；会话路由挂在 `/api` 前缀下 | **是（本包唯一 owner）** |
| Docker | `ghcr.io/openhands/agent-canvas:1.51.0`，`-p 127.0.0.1:8000:8000`，容器内 `/alive` 停止响应约 30 秒即退出；入口另外要求 `AGENT_CANVAS_ALLOW_LAN_SESSION_KEY=true` 才会把会话密钥注入页面 | 间接：容器内跑的是同一个 Agent Server |

会话相关事实（读 `conversation_router.py` / `event_router.py` / `models.py` / `dependencies.py` / `__main__.py` 得到）：

- **有会话概念**：会话是一条 `ConversationInfo`，身份是完整 UUID `id`，另有 `title`、`workspace.working_dir`、`execution_status`、`created_at` / `updated_at`、`tags`、`runtime_info.available`。
- **能列会话**：`GET /api/conversations/search?limit=&page_id=&status=&sort_order=`，返回 `{items, next_page_id, broken_items}`；`limit` 上限 100。`GET /api/conversations?ids=` 可批量取，`GET /api/conversations/count` 计数。
- **能向指定会话续投**：`POST /api/conversations/{id}/events`，请求体是 `SendMessageRequest`（`role` / `content` / `run`），`run: true` 表示该轮自动开始执行。已有 gateway run 时返回 **409（消息未保存）**；并发额度满时返回 **429（消息已保存，只是没有开始跑）**，此时应改调 `POST /api/conversations/{id}/run`，**不要重发消息**。
- **能新建**：`POST /api/conversations`，请求体 `StartConversationRequest`（`conversation_id?` / `workspace.working_dir` / `initial_message` / `title` / `agent_settings`）。新建返回 **201**；若客户端自带 `conversation_id` 且该会话已存在，返回 **200** 并**不再重发首条消息**——这正是本包用来保证「重试不建第二个会话」的合同。
- **能读结果**：`GET /api/conversations/{id}/agent_final_response`。
- **鉴权**：请求头 `X-Session-API-Key`；服务端从 `SESSION_API_KEY`（v0）或 `OH_SESSION_API_KEYS_0`（v1）读取；服务端没有配置任何密钥时按匿名接受。
- **默认端口 8000**。

## 唯一真实消息路径

```text
已绑定 openhandsConversationId → POST {base}/api/conversations/{id}/events  {"role":"user","content":[{"type":"text","text":…}],"run":true}
未绑定                        → POST {base}/api/conversations  {conversation_id: Rabi 生成的 UUID, workspace:{working_dir}, title?, initial_message:{…}}
```

- 只有这一条路径。没有 CLI 兜底、没有第二个 Runtime、没有本地文件注入。
- 未绑定时 Rabi 生成一个 UUID 作为 `conversation_id`；服务端接受后把该 ID 写进运行时状态，卡片出现「回填会话 ID」，用户点击后写入路由并保存，后续直接按 ID 续投。
- 重试安全：未绑定路径把待用 ID 记在状态里，重试复用同一 `conversation_id`，服务端返回 200 复用而不是新建第二个会话；此时本包把这轮标记为 `lastDeliveryUncertain`（首条消息可能由上一次请求投递），不会宣称又投递了一次。
- 超时按「结果未知」处理并明确告知**不会自动重发**；409 / 429 分别给出「消息未保存」和「消息已保存但没跑」两种不同修复动作。
- 本包不安装、不启动、不重启 OpenHands，也不写用户级环境变量或注册表。

## 三态可行动提示

扫描与卡片只按已证实的事实判断，**不把「有 HTTP 端口」当成已安装**：

| 状态 | 判定 | 卡片给出的下一步 |
| --- | --- | --- |
| 未安装 | 没有 `agent-canvas` / `openhands` 入口，也没有 `~/.openhands` | `npm install -g @openhands/agent-canvas` → `agent-canvas`；或 `docker run … ghcr.io/openhands/agent-canvas:1.51.0` |
| 已安装但服务未启动 | 有入口或状态目录，但 `/alive` 不通 | `agent-canvas`，或 `python -m openhands.agent_server --port 8000` |
| 服务在线可投递 | `/alive` 返回 ok 且鉴权通过 | 选择会话，或留空让 Rabi 首投新建 |

扫描结果里的 `installed` 由 `forms`（`cli` / `service` / `dockerCli` / `stateDir`）分别标注；检测到 `docker` 只说明有 docker 可执行文件，**不代表容器在跑**，这一点在 `warnings` 里写明。

## 配置

| 路由字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `openhandsBaseUrl` | `OPENHANDS_BASE_URL` | 服务地址，默认 `http://127.0.0.1:8000`；只接受 http/https |
| `openhandsConversationId` | `OPENHANDS_CONVERSATION_ID` | 完整会话 UUID；留空表示首投由 Rabi 新建 |
| `openhandsConversationName` | `OPENHANDS_CONVERSATION_NAME` | 仅显示，不参与身份 |
| `openhandsWorkspace` | `OPENHANDS_WORKSPACE` | 本轮工作目录，新建会话时写入 `workspace.working_dir` |
| `openhandsSessionApiKey` | `OPENHANDS_SESSION_API_KEY` | 会话 API Key，只保存在本机路由配置；不写日志 |
| `openhandsTimeoutMs` | `OPENHANDS_TIMEOUT_MS` | 单次 HTTP 请求超时，默认 120 秒 |

## 诊断

卡片显示：三态标签、`/alive` 结果、是否已安装、是否带密钥、Node 版本是否满足 Agent Canvas、最后成功时间、当前绑定会话、失败类别、结果是否未知、来源地址和状态文件。

失败按类别返回可行动提示：`not-installed`、`service`、`auth`、`session`、`protocol`、`timeout`、`turn`。运行时状态的键是 `openhands`；提示词与投递记录写入当前 route 的 `dataDir`（`openhands-prompts/`、`openhands-output.jsonl`）。

## 已知缺口（未验证的部分）

- 本机实测：`Get-Command openhands` 无命中；`Get-Command agent-canvas` 无命中；`~/.openhands` 不存在；`127.0.0.1:8000` 无监听。因此**没有任何真实投递证据**，成熟度保持 `experimental`。
- 未验证「真实服务上两次连续投递复用同一会话」与「未绑定时新建后回填」：需要在本机安装 OpenHands 或其 Docker 镜像，属于用户环境动作，不在本包范围。
- 未验证 `POST /api/conversations` 在服务端未配置默认 LLM 时的行为：本包不发送 `agent_settings`，依赖服务端已有默认模型配置；若服务端拒绝，会返回 412/422 的可行动错误。
- 不提供「安装 / 登录」按钮：OpenHands 的安装需要 Node 24 + uv 或 Docker，且会话密钥由服务端生成，本包只显示命令与状态，不代替用户静默执行全局安装。
- 本机 `docker` 可执行文件存在，但本包不查询容器列表，也不启动容器。
- `~/.openhands` 只是状态目录的存在性证据，不能证明服务可用。

## 参考

- 官方仓库：[OpenHands/OpenHands](https://github.com/OpenHands/OpenHands)
- Agent Server（REST 实现与合同）：[OpenHands/software-agent-sdk · openhands-agent-server](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-agent-server)
- 自托管与后端切换文档：<https://docs.openhands.dev/openhands/usage/agent-canvas/backends>
- PyPI：[openhands-ai](https://pypi.org/project/openhands-ai/)
- npm：[@openhands/agent-canvas](https://www.npmjs.com/package/@openhands/agent-canvas)

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
