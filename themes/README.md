[English](README_en.md) | 简体中文

# RabiRoute 主题工坊

打开 **设置 → 界面主题 → 主题工坊**。选择「发现主题」里的卡片查看预览。「安装」把主题加入本机主题库，「应用」才会改变当前界面。「已安装」保留不同版本，选择旧版本并应用就能切回。移除正在使用的版本前，先换一个主题或恢复系统主题。

## 制作和分享

1. 选择「制作主题」，或在喜欢的主题详情里选择「制作副本」。导入图片、GIF、动画 WebP 或 HTML，也可以只保留配色。拖动壁纸并调整缩放，松开后会重新取色。
2. 填写名称、作者和简介。准备发布时展开「发布信息与版本」，给主题取一个稳定的 ID，例如 `lin.morning`。初版可用 `1.0.0`，更新时沿用原 ID 并递增版本。选择「保存到已安装」。
3. 打开「分享 → 导出主题包」。JSON 包含作者填写的信息、配色、外观参数和原始素材。公开前检查原图、元数据、HTML 和使用许可。请勿写入凭据或私人信息。
4. 将 JSON 原文件上传到自己的 GitHub 公开仓库。把文件页面链接粘回分享面板，选择「核对并生成分享链接」。工坊从 GitHub 重新下载，确认字节一致后生成带 SHA-256 的链接。上传与发布由你在 GitHub 完成。
5. 收件人选择「导入主题」，粘贴分享链接或直接选择本地 JSON。优先分享固定提交的文件链接。普通文件链接没有预先约定的摘要，安装前请核对来源、版本和预览。

在「制作主题 → 启动画面」设置的图片和特效会写入可选的 `theme.startup`。其中 `motion` 支持 `orbit`、`aurora`、`breathe` 和 `none`。可选的 `icon` 是编辑器生成的 256 × 256 PNG 数据地址。导出前确认图片可分享。本机单独保存的启动设置不会写入主题包。

## 加入公共目录

向 [marketplace.json](marketplace.json) 提交 Pull Request。复制分享面板给出的目录条目，追加到 `themes` 数组。仓库内样例使用 [packages](packages) 中的文件。第三方主题可指向作者自己的公开仓库。

- 同一 ID 和版本的内容应保持不变。更新时使用新版本号和独立文件，保留旧文件以便回退。
- `archive` 为 GitHub 原始 JSON 的 HTTPS 链接，`bytes` 是 UTF-8 文件字节数，`sha256` 为文件字节的 64 位小写摘要。仓库内 JSON 使用 LF。换行符变化也会改变摘要。
- `themeId`、`version`、`name`、`author`、`description`、`mode`、`source` 和 `colors` 应与主题包一致。工坊按 ID 展示最高版本并与本机版本比较。
- 主题包采用 `rabiroute-theme-v1`，上限 12 MB。图片以 data URL 内嵌，建议小于 9 MB。HTML 上限 96 KB，使用常见布局元素和内联 CSS 动画，在隔离框架中渲染。脚本、外部资源和导航不受支持。可参考 [极光漫游](packages/rabi.aurora-1.0.0.json)。
- 壁纸在 WebGUI 显示。Windows 桌面界面复用原有的主题配色。装饰层会避开鼠标、键盘与辅助技术操作。

在项目根目录运行 `node --import tsx --test src/plugins/io.rabiroute.manager.desktop/src/manager/themeWorkshop.test.ts` 可验证仓库内示例的元数据和文件摘要。
