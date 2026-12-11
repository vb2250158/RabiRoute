import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  resolveTeamsVariantTarget,
  sendTeamsTextVariant,
  teamsTextVariant
} from "./teamsVariant.js";
import type { TeamsEndpoint, TeamsSendResult } from "./teams.js";

function writeStatus(dataDir: string, serviceUrls: Record<string, string>): void {
  fs.writeFileSync(path.join(dataDir, "gateway-status.json"), JSON.stringify({
    messageAdapters: { teams: { conversationServiceUrls: serviceUrls } }
  }), "utf8");
}

function tempDataDir(t: { after(callback: () => void): void }): string {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-teams-variant-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function variantInput(patch: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "private", conversationId: "19:conv@thread.skype", ...patch.target },
    data: { text: "你好", ...patch.data },
    sourceDataDirs: []
  };
}

function endpoint(): TeamsEndpoint {
  return { appId: "app-id", appPassword: "secret" };
}

test("teams.text variant rejects a missing conversation id or text", async () => {
  let sends = 0;
  const send = async (): Promise<TeamsSendResult> => {
    sends += 1;
    return { messageId: "activity-1" };
  };

  await assert.rejects(
    sendTeamsTextVariant(variantInput({ target: { conversationId: "   " } }), { endpoint, send, dataDir: () => os.tmpdir() }),
    /conversationId/
  );
  await assert.rejects(
    sendTeamsTextVariant(variantInput({ data: { text: "   " } }), { endpoint, send, dataDir: () => os.tmpdir() }),
    /text/
  );
  assert.equal(sends, 0);
});

test("teams.text variant sends through the shared sender and returns its message id", async (t) => {
  const dataDir = tempDataDir(t);
  writeStatus(dataDir, { "19:conv@thread.skype": "https://smba.trafficmanager.net/apac/" });
  const sent: Array<{ conversationId: string; serviceUrl?: string; text?: string; allowedServiceUrlPrefixes?: readonly string[] | string }> = [];
  const result = await sendTeamsTextVariant(variantInput(), {
    endpoint,
    dataDir: () => dataDir,
    settings: () => ({ appId: "app-id", appPassword: "secret", tenantId: "", webhookPort: 0, webhookPath: "/teams", allowedServiceUrlPrefixes: [] }),
    send: async (_endpoint, params) => {
      sent.push(params);
      return { messageId: "activity-1" };
    }
  });

  assert.deepEqual(result, { messageId: "activity-1", conversationKey: "19:conv@thread.skype" });
  assert.deepEqual(sent, [{
    conversationId: "19:conv@thread.skype",
    serviceUrl: "https://smba.trafficmanager.net/apac/",
    text: "你好",
    allowedServiceUrlPrefixes: []
  }]);
});

test("teams.text variant maps a session key back to the raw Bot Framework conversation id", async (t) => {
  const dataDir = tempDataDir(t);
  writeStatus(dataDir, { "19:conv@thread.skype": "https://smba.trafficmanager.net/apac/" });
  const sent: string[] = [];
  const result = await sendTeamsTextVariant(variantInput({ target: { conversationId: "conv:19:conv@thread.skype" } }), {
    endpoint,
    dataDir: () => dataDir,
    settings: () => ({ appId: "app-id", appPassword: "secret", tenantId: "", webhookPort: 0, webhookPath: "/teams", allowedServiceUrlPrefixes: [] }),
    send: async (_endpoint, params) => {
      sent.push(params.conversationId);
      return { messageId: "activity-2" };
    }
  });

  assert.equal(result.conversationKey, "19:conv@thread.skype");
  assert.deepEqual(sent, ["19:conv@thread.skype"]);
});

test("teams.text variant fails clearly when the conversation has no cached serviceUrl", async (t) => {
  const dataDir = tempDataDir(t);
  writeStatus(dataDir, {});
  await assert.rejects(
    sendTeamsTextVariant(variantInput({ target: { conversationId: "19:unknown" } }), {
      endpoint,
      dataDir: () => dataDir,
      send: async () => ({ messageId: "activity-1" })
    }),
    /缺少该会话的 serviceUrl/
  );
});

test("teams.text variant resolves the raw target from the published status map", (t) => {
  const dataDir = tempDataDir(t);
  writeStatus(dataDir, { "19:conv@thread.skype": "https://smba.trafficmanager.net/apac" });
  assert.deepEqual(resolveTeamsVariantTarget("19:conv@thread.skype", dataDir), {
    conversationId: "19:conv@thread.skype",
    serviceUrl: "https://smba.trafficmanager.net/apac"
  });
});

test("teams.text variant declares the host-facing contract", () => {
  assert.equal(teamsTextVariant.type, "teams.text");
  assert.equal(teamsTextVariant.operation, "sendTeamsTextVariant");
  assert.equal(teamsTextVariant.contractVersion, 1);
  assert.equal(teamsTextVariant.readText({ text: "  保留空白  " }), "  保留空白  ");
  assert.deepEqual(teamsTextVariant.paramsSchema.required, ["target", "conversationId"]);
  assert.deepEqual(teamsTextVariant.dataSchema.required, ["text"]);
  assert.equal(teamsTextVariant.paramsSchema.additionalProperties, false);
  assert.equal(teamsTextVariant.dataSchema.additionalProperties, false);
});
