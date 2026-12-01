[English](workbench-canvas_en.md) | 简体中文

# 工作台画布

单击选中节点即可查看该节点的参数。从节点标题或卡面按住拖动即可移动节点。双击文本正文打开编辑器，双击空视频卡面选择视频文件。图片和音频卡面也支持双击上传或替换素材。

从「我的项目」打开项目后，选择要编辑的画布。画布打开后铺满网页视口，点击左上角「退出画布」保存当前编辑并回到该项目的画布列表。

旧项目首次打开时会自动升级，沿用原项目名称和 ID，把原有媒体卡片、布局和提示词放进第一张画布，并保留一份可恢复的旧存档。流程节点参数在选中卡片下方展开。拖「下一步」端口指定执行顺序；文本卡片可用内容连线为其他媒体卡片提供输入。

迁移先保存完整旧存档备份，再封闭旧文件并提交新项目；旧客户端不能继续写入。提交中断时项目列表显示「恢复迁移」，在原电脑点击可继续原事务。若旧文件或备份摘要不一致，保留双方记录并停止迁移。

```text
projects/<projectId>/
  project.json
  canvases/<canvasId>/
    canvas.json
    materials/
  .canvas-index/          # 可重建摘要，不是画布真源
```

每张画布使用自己的 revision 保存。两人分别编辑不同画布不会争用项目 revision。同张画布发生 409 时保留页面编辑，由用户决定如何恢复。正文提交后即为保存成功。摘要或缩略图写入失败时，服务用待更新标记读取已提交的版本。维护者也可以通过索引重建入口补齐这些派生数据。

画布列表按可用宽度排成多列，默认最近更新优先，支持按名称搜索。优先显示媒体封面，其他可见卡片通过 `/api/video/v2/projects/{projectId}/canvases/{canvasId}/thumbnail?revision={revision}` 读取该版本的节点和连线几何。服务端首次打开旧项目时从摘要建立本机分页索引，之后按页查询。共享目录最多记录最近 64 次摘要更新，供其他电脑补齐本机索引。分页期间项目内容发生变化时，界面会保留当前卡片并提示重新载入。

复制整张画布目录可携带定义与专属材料。页面「复制」或「登记副本」会分配新身份并重映射内部节点引用。目录联接、路径越界和坏引用拒绝导入；共享模型、外部资产、电脑绑定和模板仍需在目标环境提供。副本不会沿用原运行的进程或执行权。

## 编辑和运行

画布提供 command、agent、human、generate、asset 节点、控制边、变量及分组合同。拖动节点输出端口到另一节点输入端口即可连线；环与非法端口会被拒绝。可按阶段排列，基础参数表单与高级 JSON 编辑同一份配置。带媒体的画布继续用原媒体编辑器；它和图编辑共用画布 revision。媒体草稿作为画布材料保存，画布节点保留其稳定引用。

拖节点右下角可调整卡片和预览尺寸，聚焦调整把手时也可用方向键。尺寸随画布保存，连线和小地图会跟着更新。

「下一步」端口指定执行顺序。材料端口把上游已声明的产物接到下游输入。下游可以同时引用多个来源，选中节点后可在下方查看、定位或移除来源。节点和入线根据实际运行状态反馈。

节点参数、inputs 和 requirements 可在参数面板编辑。连接条件为 success 或 completed，多入边为 AND；必需门禁失败停止后续派发，普通失败仍保留错误汇总。默认串行；统一运行 API 可显式指定并发 1–16，同一 resourceKey 的节点串行执行。

保存、导出及切换节点时会应用当前参数草稿，JSON 错误会显示在页面并保留编辑。运行前保存整张画布。导出包含当前变量及节点位置，保存期间继续输入的内容保留为未保存编辑。

画布与运行历史的下一页会追加到当前列表。运行日志每次读取 100 条，页面保留最近加载的 500 条；使用「继续读取日志」向后读取，或「从头读取日志」回到开头。

执行电脑在视频组件目录的 `workbench-bindings.json` 保存本机工具与路径绑定。图不能指定凭据值或修改这份可信配置。示例中的路径需要替换为实际目录；runtime 必须在本机，项目根可以指向共享存储：

```json
{
  "projectsRoot": "\\\\fileserver\\projects\\workbench",
  "workspaces": {
    "example-workspace": {
      "roots": {
        "runtime": "C:\\RabiRuntime\\example",
        "output": "C:\\RabiRuntime\\example\\output",
        "materials": "C:\\RabiMaterials\\example"
      },
      "tools": {
        "python": {
          "executable": "C:\\RabiTools\\python\\python.exe",
          "argvPrefix": [],
          "envRefs": { "EXAMPLE_API_KEY": "EXAMPLE_API_KEY" }
        }
      }
    }
  }
}
```

未配置 projectsRoot 时沿用原项目根。配置共享根后，旧项目仍从原位置读取；显式迁移才写入共享根。`canvas` 输入根由存储拥有者自动解析为当前画布目录，可用 `{ "root": "canvas", "path": "materials/brief.txt" }` 引用随目录复制的材料。

命令节点配置 `toolKey`、字符串数组 `argv`、可选 timeoutMs 与 validationOnly。执行复用宿主 ProcessLeaseRegistry，关闭 shell、隐藏进程窗口；Python/Node 仍拥有进程账号权限，工作目录不是操作系统沙箱。

Agent 节点的「Agent」选择器按三类分组：本机 CLI、本机已接入 Agent、其他电脑。CLI 分组列出本机检测到的 Codex CLI / WorkBuddy CLI 及其可用模型；后两组来自已连接的实例目录，选中后绑定该 Agent 的精确会话（threadId 与 instanceBinding 一起写入节点 target），同一台电脑上的会话与经由 RabiLink 连接的其他电脑上的会话都可选。右上角的「Agent 设置」显示本机 CLI 检测结果，并在缺少 CLI 时提供官方安装入口。

节点设置里的「多轮迭代」打开后，节点会把自身此前的对话（最多最近 20 条，按总长截断）并入下一轮任务书，让 CLI 这类一次性进程也能在同一节点逐步迭代。会话目标不使用这段本地记录：它的上下文由原会话自己拥有。

选中会话后，节点面板下方显示该会话的真实对话并可直接发送消息；消息按投递回执处理，不伪造回复。只读会话列表、历史与发送都走原 `/api/agent/threads` 或实例级 threads 入口，其他电脑由其自己的 Manager 应答。

接入已有会话时，配置精确的 target（agentAdapter、threadId）、source（sourceAgentType、sourceThreadId）与 briefRef。投递由原适配器负责。正式回复的 result 使用 JSON `{ "status": "succeeded" }` 或 `{ "status": "failed", "reason": "…" }`。可用 independentFromNodeId 约束核验者与作者的会话身份。若连接器明确确认原任务尚未送出，工作台会显示等待 Agent。连接恢复后，「核对原执行」可使用同一投递编号和原任务书继续发送。结果不明时只查询原回执。

generate 使用原媒体拥有者提交 command 或观察已有 jobId，等待原 job 的终结回执；不另存第二套媒体任务状态。human 通过原 attemptId、检查人身份及证据提交，使用同一产物验证器。

## 产物与恢复

requirements 声明 key、root、相对 path、type=file、required、minCount 与 freshness。只支持文件名中的单层 `*`；每个必需声明都须满足。produced 比较执行前后的稳定摘要；旧文件、空目录、缺少任一必需产物均不通过。相同内容重写没有本次写入证明时不视为新产物；纯检查命令使用 validationOnly、输入引用和 validated。

运行冻结图、配置、变量、模板解析结果、绑定与输入摘要。续跑创建新 run，核对旧 attempt 和现有产物哈希；配置或输入改变会使受影响后继失效。停止先等待宿主进程退出；超过 3 秒未核实则保留待核实状态。重启后仅按原记录查询，存活不明时保留资源锁，不自动重跑。

项目和画布 API 位于 `/api/video/v2/projects`；运行位于 `/api/video/v2/runs`，沿用原 Manager 鉴权并进入统一操作目录。日志以 sequence 游标增量读取。产物只能用所属 run 和 opaque artifactId 读取，重新检查归属、根路径和哈希；主动内容按下载处理。

## 完整材料导入与按期次运行

导入文件可为原工作流定义，也可为完整包 `{source,materials}`。materials 每项包含画布内相对 path、base64 和可选 sha256；服务端核对大小、摘要、重复路径和归属，再原子发布画布。任务书随目录保存，重复导入同一身份但内容不同返回 409。

节点保留 parameterSchema 与 parameterValues。普通参数按类型校验后组成 argv，检查阈值通过执行电脑可信 parameterDocuments 绑定写回原配置拥有者；未绑定写入口的检查项保持只读。已在基础命令声明的默认 flag 会保留，不重复拼接或静默移除。

执行电脑绑定根可使用日期变量，例如 output 为本机期次根下的 `${date}`；仅 date 类型变量可展开路径。argv 和任务书用 `{root:name}` 引用已配置根。Agent 可用 agentBindingKey 引用本机 agents 里的精确 target/source，完整绑定随 run 冻结；不因目标缺失而换执行者。contextProjection 按声明的输入文件、列表与字段提供上游结构化结果。已接收 Agent 的原请求会自动观察，正式完成后继续图执行。

定时与事件调用复用同一 `POST /api/video/v2/projects/:projectId/canvases/:canvasId/trigger`：正文为稳定 id、香港时区计算的 date 及可选 label。按模板和日期生成独立画布；同一触发请求重试返回原 run。结果未知时，先用 `GET .../canvases/:canvasId/triggers/:id` 查询原回执，不更换身份重发。自动化仍由现有定时系统持有，工作台不另开第二个调度器。

验收采集段可传 untilSourceNodeId，执行到该源节点及其完整前置闭包，不运行后续制作/发布。普通 run 创建可传 untilNodeId，含义相同。模板更新不会改写已生成的历史画布；旧早报自动化切换前需完成执行权移交。

## 当前验收范围

新增测试覆盖独立画布 CAS、迁移中断恢复、材料目录复制、5000 张画布摘要分页、DAG/参数拒绝、真实 Node 命令产物、失败传播、续跑、幂等、取消和原 Agent 回执查询。模板、并发和媒体拥有者桥另有匹配测试。

真实早报 15 节点和 3 个 Agent、后续制作/审片/投稿、跨机执行权移交、完整安装及定时接入仍分别验收。旧早报流程保持正式真源；导入只产生定义和转换缺口报告，不执行流程。期次触发接口已实现；现有真实早报定时入口切换仍须在验收后完成。
