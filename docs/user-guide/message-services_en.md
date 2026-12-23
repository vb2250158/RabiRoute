<!-- docs-language-switch -->
<div align="center">
English | <a href="./message-services.md">简体中文</a> | <a href="./message-services_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Message services and QQ history

Open **Message services** to browse history by platform and connection instance. QQ (NapCat / OneBot) gives you views for groups, contacts, message history, and group members. Switch accounts with the instance tabs.

## Connect a QQ instance

1. Open **Message services**, select **Add message input**, and choose **NapCat / OneBot**.
2. Use the connection panel to select a discovered NapCat instance or enter the OneBot HTTP endpoint and access token you configured. Follow NapCat’s QQ sign-in prompts.
3. Save, open the **NapCat / OneBot** tab, and select the instance. Use **Message endpoint settings** to manage accounts. When you see **QQ is signed out**, select **Sign in** for that account without leaving the conversation.

To send matching messages to an Agent, set the rules and destination task under **Role settings → Message connectors**. [Routes and integration details](routes-and-adapters_en.md)

## Browse group chats, direct messages, and forwarded content

1. Open a group or contact in the QQ instance. Search by display name or ID.
2. Read the conversation in the center pane. Scroll up for earlier pages or use refresh to retrieve new messages. QQ messages can show text, mentions, quotes, forwarded-message markers, and available attachments.
3. The right pane shows the available group members. On a narrow screen, open the conversation first and then the member panel.

[![QQ Message services example with account tabs, groups, contacts, forwarded messages, and members](../../assets/readme-preview/message-services-en.webp)](../../assets/readme-preview/message-services-en.webp)

The example uses the WebGUI’s QQ (NapCat) components with sample accounts, groups, members, file names, and messages.

### Open a forwarded conversation

Select the **Forwarded messages** card to see the senders, timestamps, and messages in that group of forwarded records. You can open a nested forward and go back to the previous group. Available records are paginated.

[![Example messages opened from a QQ forwarded-message card](../../assets/readme-preview/qq-forward-en.webp)](../../assets/readme-preview/qq-forward-en.webp)

## What history is available?

| Source | What you can read |
| --- | --- |
| Online QQ connection | Groups and contacts accessible to the signed-in QQ account, plus the history pages returned by NapCat and QQ. Load earlier pages as needed. |
| RabiRoute’s local records | Messages this connection received or saved. Retained records are available offline, subject to when collection began, archives, and retention. |

QQ may show messages from before you connected RabiRoute. To see whether a message matched a rule or reached the Agent, look for its receipt in **Logs & diagnostics**. Media and forwarded content depend on what QQ returns and which resources remain available.

[QQ sign-in and recovery](../napcat-unattended_en.md) · [Troubleshoot delivery](operations-and-troubleshooting_en.md) · [Replies and data](safety-and-data_en.md)
