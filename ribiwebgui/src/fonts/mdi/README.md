# WebGUI 图标字体 · WebGUI icon fonts

这些子集来自 `package-lock.json` 固定的 `@mdi/font`。启动页面常用图标加载 `mdi-common`。其他码位按 `unicode-range` 请求对应分片，包括插件动态设置的图标。Vite 检查上游 CSS 与 WOFF2 的摘要。如果依赖发生变化，构建会恢复上游 CSS 的完整字体。

These subsets use the `@mdi/font` version locked in `package-lock.json`. Startup icons load `mdi-common`. Icons added later, including plugin icons, load the shard selected by `unicode-range`. If the upstream CSS or WOFF2 digest changes, the Vite build restores the full upstream font.

在项目锁定的 npm 依赖已就绪时，从仓库根目录运行以下命令。`manifest.json` 记录上游、生成工具和每个分片的摘要。

Run these commands from the repository root after installing its locked npm dependencies. `manifest.json` records the upstream version, generation tools and shard digests.

```shell
python -m pip install fonttools==4.61.0 Brotli==1.2.0
python scripts/generate-webgui-mdi-fonts.py
```

[字体许可与修改说明 · Font license and modification notice](../../../public/assets/mdi-font-license.txt)
