---
name: rabiroute-ui-design
description: 设计、实现或审查 RabiRoute 界面的主题样式与配色、居中布局和可搜索下拉。
---

# RabiRoute UI 设计规范

## 主题样式与配色

- 页面、组件和插件界面统一继承当前主题。背景、文字、图标、边框、交互状态色，以及主题管理的圆角、阴影等外观属性，都引用主题提供的样式或语义变量。具体色值与外观参数集中在主题层维护，组件按用途引用。
- RibiWebGUI 的 Vuetify 控件使用主题色名，例如 `color="primary"`。自定义样式引用 `var(--rr-surface)`、`var(--rr-text)` 等共享变量。配色定义见[浅色主题](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/themes/light/tokens.css)和[深色主题](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/themes/dark/tokens.css)，基础样式见[共享样式变量](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/themes/foundation.css)。需要新的主题值时，先扩展共享主题定义，再由组件引用。
- 验收时在受影响界面切换浅色、深色及适用的自定义主题，检查主题控制的外观随设置更新，并核对默认、悬停、选中、禁用等相关状态的可读性。

## 页面内容居中

- 常规页面的主内容容器都在可用内容区内水平居中。侧栏展开或收起后，以变化后的主内容区为准。页面标题、操作栏、列表、表单和卡片网格沿同一内容容器的左右边界对齐，容器内部按各组件的阅读和操作习惯对齐。
- RibiWebGUI 沿用 [`.page-bar`](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/shell.css) 与 [`.page-shell`](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/styles.css) 的 `1480px` 最大宽度。页面正文和顶栏保持一致的横向内边距。宽屏两侧留白均衡，窄屏随可用宽度收缩并保留两侧边距，列表和卡片网格按宽度换行。
- 独立弹窗在可用视区内居中。下拉菜单沿用触发控件的位置。
- 验收时检查宽屏、窄屏和侧栏收起三种状态。工作台项目列表和画布列表的标题、操作区与卡片网格应和上方页面顶栏对齐。

## 画布编辑器

- 打开画布即进入铺满网页视口的独立编辑界面。左上角显示「退出画布」和画布名称，画布工具和操作保留在编辑器内。
- 「退出画布」沿用保存流程，返回所属项目的画布列表。链接直达或刷新也进入相同的全屏布局。

## 可搜索下拉

- 所有下拉选择器都支持输入关键词筛选选项，少量选项、单选和多选都适用。
- RibiWebGUI 的固定选项复用 Vuetify `v-autocomplete`，例如[执行会话选择](../../src/plugins/io.rabiroute.manager.persona/web/components/PlanTaskBindingDialog.vue)。字段本身允许用户填自定义值时，沿用可搜索的 `v-combobox`。其他客户端使用对应的可搜索选择器，保留字段原有取值语义。

## 二级下拉

- 用一个下拉面板并排展示两列。左列显示一级选项并高亮当前项，右列显示该项下的二级选项。直接切换左列选项，右列随即更新。两个列表都超长时，各自在列内滚动。
- 搜索覆盖两级，可像「投递至」那样用一个搜索框。匹配二级选项时保留其所属一级，右列始终对应左列的当前项。窄屏放不下双栏时，两级在同一面板内上下排列，一级仍可直接切换。二级异步加载时在对应区域显示状态，只允许提交属于当前一级的二级项。
- 布局参考[角色来源选择器](https://github.com/vb2250158/RabiRoute/blob/main/ribiwebgui/src/components/RoleSourcePicker.vue)的「来源 PC → 角色」，搜索参考[截图投递至](https://github.com/vb2250158/RabiRoute/blob/main/desktop/tray-task-window/rabiroute_tray/screenshot_target_picker.py)的「Agent → 会话」。验收时在一次展开中切换两个一级选项，检查右列即时更新，再搜索并选中对应的二级项。
