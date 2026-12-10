简体中文 | [English](site-homepage-redesign_en.md)

# RabiRoute 官网维护

[官网](https://rabiroute.cottongame.com/)介绍 RabiRoute 的使用场景，展示 Agent 兼容清单，并提供 Windows 和 Android 下载。首页源码位于 [`site/`](../site/)。

## 首页演示

| 场景 | 访客看到的步骤 |
| --- | --- |
| 手机接着聊 | 在手机发消息，消息交给原 Codex 会话，回复回到手机。 |
| 换设备看进度 | 选择办公电脑，打开原会话，查看最新进展。 |
| 把步骤串成流程 | 在工作台放入修改清单，由文本节点生成发布说明，预览草稿。 |

每个场景打开时显示完整步骤。标签支持鼠标和键盘切换，「播放这段演示」依次高亮步骤，也可暂停和重播。演示使用示例内容，相关链接通往实际操作指南。

首屏先显示静态图。支持动态效果时，首屏进入视口后播放约 4.5 秒的 WebP，再回到静态图。移出视口、切到其他标签页或开启「减少动态效果」时恢复静态图。静态图也用于页面分享。实现分别位于 [`hero-motion.js`](../site/hero-motion.js) 和 [`vite.config.ts`](../site/vite.config.ts)。

## 兼容清单与下载

[`agents-data.js`](../site/agents-data.js) 提供兼容清单和计数。更新时从仓库根目录运行：

```powershell
node site/generate-agent-data.mjs --source HEAD
```

脚本以 GitHub 正式 Windows 发行标签区分「发行版已含」与「主线待发布」。GitHub 暂不可用时，沿用上次生成内容中的正式标签。需要固定到已发布的指定版本时，可加 `--release v0.15.175`，并换成当次对应标签。

Windows 下载区从 GitHub 正式发行版取得安装包、便携包和校验文件。Android 下载指向独立的正式发行标签。开发 APK 覆盖安装前应对照已安装包的应用 ID、签名和版本代码，确认可以原位更新并保留应用数据。

## 预览与发布

```powershell
node node_modules/vite/bin/vite.js --config site/vite.config.ts --host 127.0.0.1 --port 4180
```

预览时检查三种语言、兼容清单展开与筛选、场景切换和播放、窄屏布局及下载链接。启用「减少动态效果」后，确认首屏继续显示静态图。

[Pages 工作流](../.github/workflows/pages.yml)在变更推送到 `main` 后构建并上传网站，再由独立作业部署。部署后回读官网首页、实际加载的资源和下载链接。
