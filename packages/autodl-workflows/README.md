# AutoDL 工作流参数目录

`catalog.json` 是配置、表单及服务验证共用的参数真源。`id` 是官方提交路径最后一段（区分大小写），`uuid` 用于定位官方详情。流程名可能重复，不用作键。目录页为 `POST https://autodl.art/api/v1/comfyui/workflows`，详情来源见各项 `source`。依据官方 `input_rules` 保存输入约束，从输出样例提取媒体类别；不保存作者、示例请求/结果或媒体地址。规则中的 URL 默认值也不保留。

当官方示例与结构化规则冲突，以结构化规则为准：

- `minimax_h3_802/803/804/805`：`ref_image_0` 为可选，示例称必填。
- `minimax_h3_zm_titim`：`duration` 可选、默认 10、允许 5–25；示例称必填。
- `minimax_h3_zm_u22`：规则包含 `seed`，示例未列出。
- `minimax_h3_b99_003_12s`：规则的 `duration.max` 为 15，名称及示例标作 12。

`outputType` 是结果媒体类型，不代表用户已配置凭据，也不代表已执行真实付费验证。
