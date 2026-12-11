import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import {
  createDingtalkTextVariantSender,
  dingtalkTextVariant as dingtalkTextVariantDeclaration,
  sendDingtalkMessage
} from "./dingtalk.js";
import { dingtalkEndpointFromConfig } from "./dingtalkEndpoint.js";

/**
 * Agent 主动发送的最小文本形态。
 *
 * 宿主 `listAgentSendVariants` 只扫描 egress 服务的 `sendVariants`；没有这份声明，
 * Agent 既不能主动发消息，也不能回复钉钉。定义体在 `dingtalk.ts`，那里不导入宿主
 * 模块，单测可以直接核对 type / operation / readText。
 */
export const dingtalkTextVariant: MessageEndpointSendVariant = dingtalkTextVariantDeclaration;

/**
 * operation 名必须与 egress-runtime.build.json 的导出名一致。
 * 端点配置与入站适配器同源，避免出站读到另一份凭据或接口地址。
 */
export const sendDingtalkTextVariant: (
  input: MessageEndpointVariantSendInput
) => Promise<MessageEndpointVariantSendResult> = createDingtalkTextVariantSender({
  endpoint: dingtalkEndpointFromConfig,
  send: sendDingtalkMessage
});
