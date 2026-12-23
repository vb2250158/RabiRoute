import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ownMessageEndpointEgress, type MessageEndpointVariantSendInput, type PluginContext } from "@rabiroute/plugin-sdk";
import { handleAgentSend, prepareAgentSendRequest, type AgentSendRequest } from "../../../agentSend.js";
import { AGENT_SEND_WIRE_SCHEMA } from "../../../agentSendContracts.js";
import { agentSendVariantDescriptions, prepareAgentSendVariant, withAgentSendVariant } from "../../../agentSendVariant.js";
import { compilePluginDataSchema } from "../../../manager/apiOperationContract.js";
import { executeIdempotentAgentSend, replayAgentSendReceipt } from "../../../manager/agentSendIdempotency.js";
import { decodeRfc2047, sendEmailMessage, type EmailSocketFactory } from "./email.js";
import { createManagerEmailSender, emailTextVariant } from "./emailVariant.js";

function mailbox(id: string) {
  return {
    id, gatewayPort: 0, messageAdapters: ["email"],
    messageAdapterPolicies: { email: { inputEnabled: false, outputEnabled: true } },
    emailSmtpHost: id + ".smtp.example.invalid", emailImapHost: id + ".imap.example.invalid",
    emailUsername: id + "@example.invalid", emailPassword: "fixture-only", emailFrom: id + "@example.invalid"
  };
}

const personal = mailbox("personal");
const office = { ...mailbox("office"), routeProfiles: [{ id: "work", emailUsername: "unused@example.invalid" }] };
const input: MessageEndpointVariantSendInput = {
  deliveryId: "mail-test", gatewayId: office.id, routeId: "work", sourceDataDirs: [],
  target: { target: "private", conversationId: "mail:other@example.invalid" },
  data: { subject: "工作记录", text: "第一行\n第二行" }
};

test("email.text projects the optional subject and body for review and excludes header injection", () => {
  const data = compilePluginDataSchema(emailTextVariant.dataSchema);
  const params = compilePluginDataSchema(emailTextVariant.paramsSchema);
  assert.ok(data(input.data));
  assert.ok(data({ text: "正文" }));
  assert.equal(emailTextVariant.readText(input.data), "工作记录\n第一行\n第二行");
  assert.equal(emailTextVariant.readText({ text: " plain " }), " plain ");
  assert.ok(params(input.target));
  for (const subject of [" ", "a\rb", "a\nb", "a\0b", "a\r\nBcc: other@example.invalid", 1]) {
    assert.equal(data({ text: "正文", subject }), false);
  }
  assert.equal(data({ subject: "主题", text: " " }), false);
  assert.equal(params({ ...input.target, conversationId: "a@example.invalid\r\nb@example.invalid" }), false);
  assert.equal(params({ ...input.target, emailUsername: personal.emailUsername }), false);
});

test("Manager rechecks the selected profile, channel and output policy without falling back to another mailbox", async () => {
  let calls = 0;
  const send = async () => { calls++; return { messageId: "unexpected" }; };
  for (const route of [
    undefined, personal, { ...office, enabled: false }, { ...office, routeProfiles: [] },
    { ...office, routeProfiles: [{ id: "work", enabled: false }] }, { ...office, routeProfiles: [{ id: "other" }] },
    { ...office, messageAdapters: [] }, { ...office, messageAdaptersDisabled: ["email"] },
    { ...office, messageAdapterPolicies: { email: { outputEnabled: false } } },
    { ...office, messageAdapterPolicies: { email: { supportedOutputs: ["file" as const] } } },
    { ...office, emailLinkRef: "test-read-only" }
  ]) {
    await assert.rejects(createManagerEmailSender(() => route, send)(input), /Route/);
  }
  await assert.rejects(createManagerEmailSender(() => office, send)({ ...input, routeId: office.id }), /Route/);
  assert.equal(calls, 0);
});

/** All SMTP writes and replies stay in memory. No transport can reach a real mailbox. */
function smtpFixture(transactions: { host: string; commands: string[] }[]): EmailSocketFactory {
  return target => {
    const commands: string[] = [];
    transactions.push({ host: target.host, commands });
    const socket = new EventEmitter();
    const reply = (line: string) => socket.emit("data", Buffer.from(line + "\r\n"));
    const responses = ["250 AUTH PLAIN", "235 authenticated", "250 sender", "250 recipient", "354 go", "250 queued", "221 bye"];
    queueMicrotask(() => reply("220 ready"));
    return Object.assign(socket, {
      write(chunk: string) {
        commands.push(chunk);
        reply(responses.shift() ?? "500 unexpected");
      },
      destroy() { socket.emit("close"); }
    });
  };
}

test("Agent send uses the selected SMTP account for self and others, respects policy and replays only the receipt", async t => {
  const prefix = path.join(await realpath(tmpdir()), "email-route-test-");
  const rootDir = await mkdtemp(prefix);
  t.after(async () => {
    assert.ok(path.resolve(rootDir).startsWith(prefix) && path.dirname(rootDir) === path.dirname(prefix));
    await rm(rootDir, { recursive: true, force: true });
  });
  const transactions: { host: string; commands: string[] }[] = [];
  const socketFactory = smtpFixture(transactions);
  const runtimes = [personal, office];
  const sendEmailTextVariant = createManagerEmailSender(id => runtimes.find(route => route.id === id),
    (endpoint, params) => sendEmailMessage(endpoint, params, { socketFactory, timeoutMs: 1000 }));
  const provider = ownMessageEndpointEgress({
    identity: { pluginId: "io.rabiroute.endpoint.email", host: "manager", instanceId: "test-endpoint", version: "1.0.0",
      revision: "a".repeat(64), activationId: "test-activation", managerInstanceId: "test-manager", applicationGenerationId: "test-generation" },
    lifecycle: { signal: new AbortController().signal }, effects: { adopt() {} },
    publication: { add(value: { publish(): void }) { value.publish(); } },
    services: { provide(name: string) { assert.equal(name, "endpoint.email.egress@1"); },
      optional: () => ({ manager: { prepareSendVariant: prepareAgentSendVariant } }) }
  } as unknown as PluginContext, { type: "email", operations: { sendEmailTextVariant }, sendVariants: [emailTextVariant] });
  assert.equal(agentSendVariantDescriptions("email", provider)[0].type, "email.text");
  const request = { deliveryId: input.deliveryId, sender: { agentType: "codex", sessionId: "test-session" },
    routeId: input.routeId, channel: "email", params: input.target, payload: { type: "email.text", data: input.data } };
  const self = { ...request, deliveryId: "mail-self", routeId: personal.id,
    params: { target: "private", conversationId: personal.emailUsername }, payload: { type: "email.text", data: { text: "给自己" } } };
  await withAgentSendVariant(request, provider, async () => {
    assert.equal(prepareAgentSendRequest(request).internal.text, "工作记录\n第一行\n第二行");
  });
  const validate = compilePluginDataSchema(AGENT_SEND_WIRE_SCHEMA);
  const deliver = (body: AgentSendRequest, enabled = true) => {
    assert.ok(validate(body));
    return withAgentSendVariant(body, provider, () => executeIdempotentAgentSend(body, {
      rootDir, deliver: () => handleAgentSend(body, { rootDir, routeRoot: rootDir, rolesRoot: rootDir,
        runtimes: enabled ? runtimes : [{ ...office, messageAdapterPolicies: { email: { outputEnabled: false } } }] })
    }));
  };
  assert.equal((await deliver({ ...request, deliveryId: "mail-blocked" }, false)).body.status, "blocked");
  assert.equal(transactions.length, 0);
  for (const body of [request, self]) {
    const sent = await deliver(body);
    assert.equal(sent.body.status, "sent", sent.body.reason);
    assert.ok(sent.body.sentMessageId);
    assert.equal((await deliver(body)).body.idempotency.duplicate, true);
  }
  assert.equal(replayAgentSendReceipt(rootDir, { ...request, params: self.params })?.body.idempotency.state, "conflict");
  const changedSubject = { ...request.payload, data: { ...input.data, subject: "另一个主题" } };
  assert.equal(replayAgentSendReceipt(rootDir, { ...request, payload: changedSubject })?.body.idempotency.state, "conflict");
  assert.deepEqual(transactions.map(item => item.host), [office.emailSmtpHost, personal.emailSmtpHost]);
  for (const [index, account] of [office, personal].entries()) {
    const commands = transactions[index].commands;
    const to = index === 0 ? "other@example.invalid" : personal.emailUsername;
    assert.equal(commands[1], "AUTH PLAIN " + Buffer.from("\0" + account.emailUsername + "\0" + account.emailPassword).toString("base64") + "\r\n");
    assert.equal(commands[2], "MAIL FROM:<" + account.emailFrom + ">\r\n");
    assert.equal(commands[3], "RCPT TO:<" + to + ">\r\n");
    const [headers, body] = commands[5].split("\r\n\r\n");
    assert.equal(decodeRfc2047(/^Subject: (.+)$/m.exec(headers)?.[1]), index === 0 ? "工作记录" : "RabiRoute");
    assert.equal(Buffer.from(body, "base64").toString(), index === 0 ? "第一行\r\n第二行" : "给自己");
  }
});
