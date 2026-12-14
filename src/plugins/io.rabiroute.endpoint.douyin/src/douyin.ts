import { createHash, timingSafeEqual } from "node:crypto";

export const DOUYIN_CALLBACK_PATH = "/douyin";
const SEND_URL = "https://open.douyin.com/enterprise/im/message/send/";
const OPEN_ID = /^[A-Za-z0-9_-]{1,256}$/;
const CREDENTIAL_REF = /^[A-Z][A-Z0-9_]{0,47}$/;

export type DouyinSettings = {
  clientKey: string;
  openId: string;
  clientSecret: string;
  accessToken: string;
  webhookPort: number;
};

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function readDouyinSettings(route: Record<string, unknown>, env = process.env): DouyinSettings {
  const credentialRef = stringValue(route.douyinCredentialRef);
  const prefix = CREDENTIAL_REF.test(credentialRef) ? "RABIROUTE_DOUYIN_" + credentialRef : "";
  const webhookPort = Number(route.douyinWebhookPort ?? 0);
  return {
    clientKey: stringValue(route.douyinClientKey),
    openId: stringValue(route.douyinOpenId),
    clientSecret: prefix ? stringValue(env[prefix + "_CLIENT_SECRET"]) : "",
    accessToken: prefix ? stringValue(env[prefix + "_ACCESS_TOKEN"]) : "",
    webhookPort: Number.isInteger(webhookPort) && webhookPort >= 0 && webhookPort <= 65535 ? webhookPort : -1
  };
}

export function canReceiveDouyinDm(settings: DouyinSettings): boolean {
  return Boolean(settings.clientKey && OPEN_ID.test(settings.openId) && settings.clientSecret && settings.webhookPort >= 0);
}

export type DouyinCallback =
  | { kind: "challenge"; value: number }
  | { kind: "text"; id: string; sender: string; text: string }
  | { kind: "ignore" }
  | { kind: "reject"; status: number };

function validSignature(rawBody: Buffer, signature: string, clientSecret: string): boolean {
  if (!clientSecret || !/^[0-9a-f]{40}$/i.test(signature)) return false;
  const expected = createHash("sha1").update(clientSecret, "utf8").update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export function parseDouyinCallback(
  rawBody: Buffer, signature: string, msgId: string, settings: DouyinSettings
): DouyinCallback {
  let payload: Record<string, unknown>;
  try { payload = objectValue(JSON.parse(rawBody.toString("utf8"))); }
  catch { return { kind: "reject", status: 400 }; }
  if (!settings.clientKey || payload.client_key !== settings.clientKey) return { kind: "reject", status: 403 };
  const content = objectValue(payload.content);
  // The URL challenge only echoes a number and does not prove account authorization.
  if (payload.event === "verify_webhook") {
    if (signature && !validSignature(rawBody, signature, settings.clientSecret)) return { kind: "reject", status: 403 };
    const challenge = content.challenge;
    return typeof challenge === "number" && Number.isSafeInteger(challenge)
      ? { kind: "challenge", value: challenge } : { kind: "reject", status: 400 };
  }
  if (!validSignature(rawBody, signature, settings.clientSecret)) return { kind: "reject", status: 403 };
  if (payload.event !== "receive_msg" || content.message_type !== "text") return { kind: "ignore" };
  if (payload.to_user_id !== settings.openId) return { kind: "reject", status: 403 };
  const sender = stringValue(payload.from_user_id);
  if (sender === settings.openId) return { kind: "ignore" };
  const text = typeof content.text === "string" ? content.text : "";
  if (!OPEN_ID.test(sender) || !/^[A-Za-z0-9._:-]{1,256}$/.test(msgId) || !text.trim()) return { kind: "reject", status: 400 };
  return { kind: "text", id: msgId, sender, text };
}

export function douyinConversation(openId: string, sender: string): string {
  return "douyin:" + openId + ":" + sender;
}

function uncertainSend(reason: string): Error {
  return Object.assign(new Error(reason), { uncertain: true });
}

export async function sendDouyinDm(
  settings: DouyinSettings,
  conversationId: string,
  text: string,
  request = fetch
): Promise<{ platformMessageId?: string }> {
  const [platform, account, recipient, ...extra] = conversationId.split(":");
  if (platform !== "douyin" || !OPEN_ID.test(account ?? "") || account !== settings.openId ||
      !OPEN_ID.test(recipient ?? "") || recipient === account || extra.length !== 0) {
    throw new Error("The conversation is not owned by this Douyin account.");
  }
  if (!settings.accessToken || !text.trim()) throw new Error("Douyin access token and message text are required.");
  const url = new URL(SEND_URL);
  url.searchParams.set("open_id", account);
  let response: Response;
  try {
    response = await request(url, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", "access-token": settings.accessToken },
      body: JSON.stringify({
        to_user_id: recipient, message_type: "text", content: JSON.stringify({ text })
      }),
      signal: AbortSignal.timeout(10000)
    });
  } catch { throw uncertainSend("Douyin private-message request has no confirmed outcome."); }

  const body = await response.json().catch(() => null) as unknown;
  const data = objectValue(objectValue(body).data);
  const errorCode = data.error_code;
  if (response.status >= 500 || response.status === 408) {
    throw uncertainSend("Douyin private-message service did not confirm the outcome.");
  }
  if (errorCode !== undefined && errorCode !== 0 && errorCode !== "0") {
    const code = /^(?:[0-9]{1,12})$/.test(String(errorCode)) ? String(errorCode) : "unknown";
    throw new Error("Douyin rejected the private message (code " + code + ").");
  }
  if (!response.ok || (errorCode !== "0" && errorCode !== 0)) {
    throw uncertainSend("Douyin private-message response has no confirmed platform result.");
  }
  const nativeId = stringValue(data.server_msg_id);
  return nativeId && nativeId !== "<nil>" ? { platformMessageId: nativeId } : {};
}
