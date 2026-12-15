import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInboxBridge } from "./inbox.mjs";

function identity(platform) {
  if (platform === "douyin") return { label: "抖音个人号", order: 9, icon: "mdi-music-note" };
  if (platform === "xiaohongshu") return { label: "小红书个人号", order: 29, icon: "mdi-book-open-variant" };
  throw new Error("Unknown personal platform");
}

export function settings(platform, route, directory) {
  identity(platform);
  const read = key => String(route[platform + "Personal" + key] ?? "").trim();
  const accountId = read("Account");
  if (!/^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9\u4e00-\u9fff_-]{0,63}$/u.test(accountId))
    throw new Error("请设置个人号的账号别名。");
  const port = Number(read("Port"));
  const alias = read("CredentialRef");
  if (!alias && !port) return { accountId };
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[A-Z][A-Z0-9_]{0,47}$/.test(alias))
    throw new Error("请核对私信桥接端口和凭据引用。");
  const type = platform + "-personal";
  const expectedPort = process.env["RABIROUTE_PERSONAL_" + platform.toUpperCase() + "_" + alias + "_PORT"] ?? "43283";
  if (String(port) !== expectedPort) throw new Error("私信端口与本机凭据配置不一致。");
  const key = createHash("sha256").update(accountId).digest("hex");
  return { accountId, options: {
    platform: type, accountId, tokenEnv: "RABIROUTE_PERSONAL_" + platform.toUpperCase() + "_" + alias + "_TOKEN",
    baseUrl: "http://127.0.0.1:" + port, stateFile: path.join(directory, type, key + ".json")
  } };
}

function encode(value) { return Buffer.from(value, "utf8").toString("base64url"); }
export function conversation(type, accountId, id) { return [type, encode(accountId), encode(id)].join(":"); }

export function egress(platform, resolve, signal, create = createInboxBridge) {
  const type = platform + "-personal";
  const operation = platform + "PersonalReply";
  const send = async input => {
    const selected = resolve(input);
    if (!selected?.directory || !selected.route || selected.route.enabled === false)
      throw new Error("原个人号消息端不可用。");
    const { accountId, options } = settings(platform, selected.route, selected.directory);
    const key = String(input.target.conversationId ?? "");
    const conversationId = Buffer.from(key.split(":")[2] ?? "", "base64url").toString("utf8");
    if (!options || input.target.target !== "private" || !conversationId || conversation(type, accountId, conversationId) !== key)
      throw new Error("请选择原账号收到的私信。");
    const result = await create(options).reply({ conversationId, text: input.data.text, deliveryId: input.deliveryId, signal });
    if (result.status !== "sent" || !result.messageId)
      throw new Error(result.status === "failed" ? "个人号回复未发送。" : "个人号回复待确认，请核对原回执，勿重复发送。");
    return { messageId: result.messageId, conversationKey: key,
      target: { targetType: "private", instanceId: accountId } };
  };
  return { type, operations: { [operation]: send }, sendVariants: [{
    type: type + ".text", contractVersion: 1, receiptMode: "message", operation,
    description: "Reply to an existing private conversation on the original " + platform + " personal account.",
    paramsSchema: { type: "object", additionalProperties: false, required: ["target", "conversationId"],
      properties: { target: { enum: ["private"] }, conversationId: { type: "string", pattern: "^" + type + ":[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$" } } },
    dataSchema: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string", pattern: "\\S" } } },
    readText: data => String(data.text ?? "")
  }] };
}

export function registerManager(platform, context, sdk) {
  const type = platform + "-personal";
  const { label, icon, order } = identity(platform);
  const host = context.services.require("host.message-endpoints@1");
  sdk.ownMessageEndpointEgress(context, egress(platform, ({gatewayId, routeId}) => {
    const route = host.routeSnapshots(type).find(item => item.definition.id === gatewayId)?.definition;
    if (!route || route.enabled === false) return;
    if (routeId !== gatewayId && !route.routeProfiles?.some(p => p.id === routeId && p.enabled !== false)) return;
    return { route, directory: host.manager.routeDataDir(gatewayId) };
  }, context.lifecycle.signal));
  sdk.ownMessageEndpointScan(context, { type, label, maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots(type);
    return { type, label, installed: true, maturity: "experimental", endpoints: [], warnings: [],
      requirements: [{ id: "route", label: "已配置个人号", required: true, ok: routes.length > 0 },
        { id: "bridge", label: "本机私信桥接已连接", required: false,
          ok: routes.some(row => row.status?.messageAdapters?.[type]?.connected === true) }] };
  } });
  context.services.provide("endpoint." + type + "@1", Object.freeze({ type, instanceId: context.identity.instanceId }));
  context.contributions.register({ kind: "message-endpoint-settings", id: "endpoint-" + type + "-card", value: {
    surface: "route.adapters", label: { fallback: label }, endpointType: type,
    catalog: { title: label, note: "发布视频和图文，可连接本机私信桥接", icon,
      group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order },
    rendererId: "endpoint." + type + ".card.v1", schemaId: "endpoint." + type + ".route.v1",
    readCommandId: "endpoint." + type + ".route.read", writeCommandId: "endpoint." + type + ".route.write",
    icon, slot: type, hosts: ["web"], order
  } });
}

function statusWriter(directory, type) {
  let previous = "";
  return patch => {
    const signature = JSON.stringify(patch);
    if (signature === previous) return;
    const file = path.join(directory, "gateway-status.json");
    const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const gatewayGenerationId = process.env.RABIROUTE_GATEWAY_GENERATION_ID ?? "";
    const updatedAt = new Date().toISOString();
    const next = { type, updatedAt, gatewayGenerationId, ...patch };
    fs.mkdirSync(directory, {recursive:true});
    const temp = file + "." + type + "." + process.pid + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ ...current, pid: process.pid, gatewayGenerationId, updatedAt,
      messageAdapters: { ...current.messageAdapters, [type]: next }, [type]: next }));
    fs.renameSync(temp, file);
    previous = signature;
  };
}

export function adapter(platform, config, forward, create = createInboxBridge) {
  const type = platform + "-personal";
  return { type, async start(startup) {
    const update = statusWriter(config.dataDir, type);
    const idle = { connected: false, authenticated: false };
    const controller = new AbortController();
    const signal = controller.signal;
    let timer, pending, count = 0, lastMessageAt;
    const dispose = async () => {
      controller.abort();
      clearTimeout(timer);
      await pending;
      update({ ...idle, status: "stopped" });
    };
    startup?.onFailure(dispose);
    let bridge, accountId;
    try {
      const setup = settings(platform, config, config.dataDir);
      accountId = setup.accountId;
      if (!setup.options) {
        update({ ...idle, status: "running", message: "仅使用投稿，私信桥接未配置。" });
        return dispose;
      }
      bridge = create(setup.options);
    } catch {
      update({ ...idle, status: "error", lastError: "请核对个人号别名、端口及本机私信桥接凭据。" });
      return dispose;
    }
    const onEvent = async event => {
      signal.throwIfAborted();
      const conversationId = conversation(type, accountId, event.conversationId);
      await forward("endpoint_message", {
        time: Math.floor(event.time / 1000), rawMessage: event.text, messageId: conversationId + ":" + encode(event.id),
        adapterType: type, endpointType: type, instanceId: accountId, conversationId, chatId: conversationId,
        senderId: event.senderId, senderStableId: event.senderId, userId: event.senderId, botUserId: accountId,
        identityNamespace: type + ":" + encode(accountId), senderIdentityTrusted: false, messageType: "text", isSelf: false
      }, { conversationId });
      count++;
      lastMessageAt = new Date().toISOString();
    };
    let delay = 5000;
    const poll = async () => {
      try {
        await bridge.poll({signal, onEvent});
        if (!signal.aborted) update({status:"ready", connected:true, authenticated:false,
          message: "私信桥接已连接，平台登录状态由桥接端确认。", messageCount:count, lastMessageAt});
        delay = 5000;
      } catch {
        if (!signal.aborted) update({ ...idle, status:"error", lastError:"私信桥接不可用，请检查本机连接、账号和待确认的原回执。" });
        delay = Math.min(60000, delay * 2);
      }
    };
    const schedule = () => {
      if (signal.aborted) return;
      pending = poll().catch(() => console.error("Personal inbox status write failed.")).finally(() => {
        if (!signal.aborted) timer = setTimeout(schedule, delay);
      });
    };
    schedule();
    return dispose;
  } };
}
