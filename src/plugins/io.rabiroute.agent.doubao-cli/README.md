[English](README_en.md) | 简体中文

# 豆包 CLI

在运行 RabiRoute 的电脑上安装 [豆包官方 CLI](https://www.npmjs.com/package/@bytedance/doubao-cli)，运行 `doubao login` 登录。在「角色配置 → 消息连接器 → 添加 Agent」选中「豆包 CLI」即可添加。需要它处理角色消息时，在「基础资料」选为主控 Agent，首次绑定时选择已有豆包工作任务及其工作目录并保存。也可输入完整会话 ID。

路由通过官方 ACP 向选中的豆包工作任务投递文本。需要交互授权时，本轮会取消该操作，请在豆包中处理。投递结果待确认时，可用 `doubao --export <会话ID>` 查看原会话记录。

豆包桌面和 CLI 使用同一账号时，可以在 RabiRoute 中检查桌面创建的任务是否出现在列表。显示范围以 CLI 实际返回为准，桌面原任务的续接和同步待真机验收。
