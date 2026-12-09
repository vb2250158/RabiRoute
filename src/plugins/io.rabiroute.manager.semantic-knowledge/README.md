[English](README_en.md) | 简体中文

# 语义知识搜索

可选 Manager 插件，用本地 Embedding 帮助 Agent 按不同说法找角色记忆。配置使用应用现有的插件实例设置。

```json
{
  "model": "bge-m3",
  "endpoint": "http://127.0.0.1:11434",
  "roleIds": ["example-role"],
  "minSimilarity": 0.55
}
```

`model` 使用本机 Ollama 已安装的模型名。省略 `model` 时，插件只提供状态查询。`roleIds` 省略时覆盖当前知识目录里可见角色。相似度阈值可按模型和语料评测结果调整。`GET /api/search/semantic-status` 返回构建状态、覆盖角色数和条目数。

模型文档要求检索指令时，可通过 `queryPrefix` 配置前缀。该前缀只加到用户查询，资料仍按原样编码。桌面配置中的 `manager:semantic-knowledge` 默认停用。

用一个与记忆原文说法不同的问题调用 `/api/search?scope=knowledge&agent=example-role&q=…`，检查命中及原文入口。首版每角色索引最近 200 条活跃记忆，后台更新，Manager 重启后重建。调试时用状态接口确认就绪。停用通过插件实例设置完成。 [设计与验收](../../../docs/semantic-knowledge-search.md)
