[English](README_en.md) · 简体中文

# 桌面组件的制作与分享

在「设置 → 桌面小组件」中选择「发现组件」，打开「今日一件事」。也可以下载[便签示例](pocket-note.json)后从「导入」打开。预览内容和颜色，点击「添加组件」。切到「自建与导入」找到新便签，打开「在桌面显示」。装有 Windows 托盘的电脑会显示这张便签。

## 从示例开始

| 设计 | 文件 | 适合调整 |
| --- | --- | --- |
| 山间时刻 | [still-time.json](still-time.json) | 时间格式、字号和对齐方式 |
| 今日一件事 | [pocket-note.json](pocket-note.json) | 正文、宽度和强调色 |
| 新年倒计时 | [first-day.json](first-day.json) | 目标日期 |
| 专注动态 | [quiet-agent.json](quiet-agent.json) | 内置 Agent 动态的内容显示和外观 |

在「新建组件」里也能做相框。用「另存为新组件」制作不同尺寸的副本。导入内置设计前可先在「分享」导出原设计，方便恢复。想修改整个界面的壁纸和颜色，使用[主题工坊](../themes/README.md)。

## 用 GitHub 分享

1. 在「分享」里填写作者和版本号，检查便签、照片和名称是否适合公开。选「导出组件包」。导出文件包含设计和内容，开关、置顶、点击行为、机器和位置保存在本机。
2. 把原始 JSON 上传到自己的 GitHub 公开仓库。回到编辑器粘贴文件页面或原始文件的 HTTPS 链接，选择「复制分享链接」。该操作会在链接中加入当前设计的 SHA-256 校验值。
3. 接收方在「导入」中粘贴链接，核对预览后再保存。自建组件默认关闭。内置设计会更新同名组件的样式。如遇校验不符，先核对版本、文件和换行，使用对应版本的链接重新下载。

[发现目录](marketplace.json)会校验文件内容和名称、类型、作者、版本。目录维护者可将 JSON 和目录条目一起提交。使用 LF 换行，以最终文件计算 SHA-256。可在仓库根目录用 PowerShell 复核。

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath ./widgets/pocket-note.json).Hash.ToLowerInvariant()
```

## 文件与主机状态

- 包类型为 `rabiroute-widget-v1`，使用三段数字版本号。支持 `clock`、`note`、`countdown`、`photo` 和三种内置样式。包只包含数据，不能执行脚本。字段与范围见[共享格式](../src/plugins/io.rabiroute.manager.desktop/src/widgetPackage.ts)。
- `style.theme` 可选 `follow`、`accent` 或 `custom`，分别跟随主题、只固定强调色、独立配色。背景不透明度为 50 到 100，圆角为 0 到 32。照片由编辑器缩放后嵌入文件。
- 文件上限为 420,000 字节。主机的 `data/desktop/widget-library.json` 最多保存 256 条记录，总计 8 MiB。其他窗口更新后先重新读取，再核对要保留的修改。位置、点击和通知的行为见[托盘小组件](../desktop/tray-task-window/WIDGETS.md)。
