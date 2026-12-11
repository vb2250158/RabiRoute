import assert from "node:assert/strict";
import test from "node:test";
import {
  assertTeamsEndpoint,
  createTeamsActivityDeduplicator,
  disposeTeamsClients,
  isAllowedTeamsServiceUrl,
  mergeTeamsConversationServiceUrls,
  normalizeTeamsError,
  normalizeTeamsWebhookPath,
  readTeamsSettings,
  recordFromTeamsActivity,
  rememberTeamsServiceUrl,
  sendTeamsMessage,
  sessionKeyFromTeamsConversation,
  stripTeamsMentions,
  teamsTokenRequestUrl,
  textFromTeamsActivity,
  type TeamsActivity
} from "./teams.js";

type Call = { url: string; init?: RequestInit };

function installFetch(responder: (call: Call) => Response): { calls: Call[]; restore(): void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { calls, restore() { globalThis.fetch = original; } };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("Teams credentials fail closed with the exact missing field", () => {
  assert.throws(() => assertTeamsEndpoint({}), /teamsAppId/);
  assert.throws(() => assertTeamsEndpoint({ appId: "app-id" }), /teamsAppPassword/);
  assert.doesNotThrow(() => assertTeamsEndpoint({ appId: "app-id", appPassword: "secret" }));
});

test("Teams mentions, attachments and empty activities normalize to readable text", () => {
  assert.equal(textFromTeamsActivity({ type: "message", text: "hello" }), "hello");
  assert.equal(textFromTeamsActivity({ type: "message", text: "<at>Rabi</at> hello there" }), "hello there");
  assert.equal(textFromTeamsActivity({ type: "message", text: '<at id="0">Rabi</at>, ping' }), "ping");
  assert.equal(stripTeamsMentions("<at>Rabi</at><at>A</at>  two  spaces"), "two spaces");
  assert.equal(textFromTeamsActivity({ type: "message", attachments: [{ contentType: "image/png" }] }), "[image]");
  assert.equal(textFromTeamsActivity({ type: "message", text: "look", attachments: [{ contentType: "application/pdf" }] }), "look [file]");
  assert.equal(textFromTeamsActivity({ type: "message", attachments: [{ contentType: "video/mp4" }] }), "[file]");
  assert.equal(textFromTeamsActivity({ type: "message" }), "");
  assert.equal(textFromTeamsActivity(undefined), "");
});

test("Teams session keys separate 1:1 chats from shared conversations", () => {
  assert.equal(sessionKeyFromTeamsConversation({ id: "a:1", conversationType: "personal" }), "dm:a:1");
  assert.equal(sessionKeyFromTeamsConversation({ id: "19:abc@thread", conversationType: "channel" }), "conv:19:abc@thread");
  assert.equal(sessionKeyFromTeamsConversation({ id: "19:group", conversationType: "groupChat" }), "conv:19:group");
  assert.equal(sessionKeyFromTeamsConversation({}), "");
  assert.equal(sessionKeyFromTeamsConversation(undefined), "");
});

test("Teams serviceUrl allowlist only trusts Bot Framework hosts and configured prefixes", () => {
  assert.equal(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net/apac/"), true);
  assert.equal(isAllowedTeamsServiceUrl("https://americas.botframework.com/"), true);
  assert.equal(isAllowedTeamsServiceUrl("https://botframework.com/"), true);
  assert.equal(isAllowedTeamsServiceUrl("https://evil.example.com/"), false);
  assert.equal(isAllowedTeamsServiceUrl("https://botframework.com.evil.test/"), false);
  assert.equal(isAllowedTeamsServiceUrl("http://smba.trafficmanager.net/"), false);
  assert.equal(isAllowedTeamsServiceUrl(undefined), false);
  assert.equal(isAllowedTeamsServiceUrl("https://proxy.internal/teams/", ["https://proxy.internal/teams"]), true);
  assert.equal(isAllowedTeamsServiceUrl("https://proxy.internal/teamsx", ["https://proxy.internal/teams"]), false);
  assert.equal(isAllowedTeamsServiceUrl("https://proxy.internal/", "  , https://proxy.internal "), true);
});

test("Teams errors normalize Error, strings and platform objects without leaking secrets", () => {
  assert.equal(normalizeTeamsError(new Error("boom")), "boom");
  const coded = new Error("denied") as Error & { code?: string };
  coded.code = "E_AUTH";
  assert.equal(normalizeTeamsError(coded), "E_AUTH: denied");
  assert.equal(normalizeTeamsError("plain"), "plain");
  assert.equal(normalizeTeamsError({ code: "invalid_client", error_description: "bad secret" }), "invalid_client: bad secret");
  assert.equal(
    normalizeTeamsError("request failed client_secret=super-secret&scope=x"),
    "request failed client_secret=***&scope=x"
  );
  assert.equal(teamsTokenRequestUrl(), "https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token");
  assert.equal(teamsTokenRequestUrl("contoso.onmicrosoft.com"), "https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token");
});

test("Teams webhook path normalization keeps an absolute callback path", () => {
  assert.equal(normalizeTeamsWebhookPath(""), "/teams");
  assert.equal(normalizeTeamsWebhookPath("teams"), "/teams");
  assert.equal(normalizeTeamsWebhookPath("/bot/teams"), "/bot/teams");
});

test("Teams settings share one Route projection and fall back to the gateway port", () => {
  const settings = readTeamsSettings({
    teamsAppId: " app-id ",
    teamsAppPassword: "secret",
    teamsTenantId: "",
    teamsWebhookPort: 0,
    teamsWebhookPath: "bot/teams",
    teamsAllowedServiceUrlPrefixes: "https://proxy.internal/teams",
    gatewayPort: 8789
  });
  assert.equal(settings.appId, "app-id");
  assert.equal(settings.appPassword, "secret");
  assert.equal(settings.tenantId, "");
  assert.equal(settings.webhookPort, 8789);
  assert.equal(settings.webhookPath, "/bot/teams");
  assert.deepEqual(settings.allowedServiceUrlPrefixes, ["https://proxy.internal/teams"]);
});

test("Teams conversation service URLs stay bounded and never drop the newest entry", () => {
  const merged = mergeTeamsConversationServiceUrls({ "conversation-old": "https://smba.trafficmanager.net/old/" }, "conversation-new", "https://smba.trafficmanager.net/new/", 2);
  assert.deepEqual(merged, {
    "conversation-old": "https://smba.trafficmanager.net/old/",
    "conversation-new": "https://smba.trafficmanager.net/new/"
  });
  const evicted = mergeTeamsConversationServiceUrls(merged, "conversation-newer", "https://smba.trafficmanager.net/newer/", 2);
  assert.deepEqual(Object.keys(evicted), ["conversation-new", "conversation-newer"]);
  // Re-remembering a conversation moves it to the end instead of duplicating it.
  const refreshed = mergeTeamsConversationServiceUrls(evicted, "conversation-new", "https://smba.trafficmanager.net/moved/", 2);
  assert.deepEqual(refreshed, {
    "conversation-newer": "https://smba.trafficmanager.net/newer/",
    "conversation-new": "https://smba.trafficmanager.net/moved/"
  });
});

test("Teams reply acquires one cached bot token then posts the activity to the cached serviceUrl", async () => {
  disposeTeamsClients();
  rememberTeamsServiceUrl("19:conv", "https://smba.trafficmanager.net/apac/");
  const fetch = installFetch(call => call.url.includes("login.microsoftonline.com")
    ? json({ access_token: "token-1", expires_in: 3600 })
    : json({ id: "activity-1" }, 201));
  try {
    const endpoint = { appId: "app-id", appPassword: "secret" };
    const first = await sendTeamsMessage(endpoint, { conversationId: "19:conv", text: "hello" });
    assert.equal(first.messageId, "activity-1");
    const second = await sendTeamsMessage(endpoint, { conversationId: "19:conv", text: "again" });
    assert.equal(second.messageId, "activity-1");

    assert.equal(fetch.calls.length, 3);
    const tokenCall = fetch.calls[0]!;
    assert.equal(tokenCall.url, "https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token");
    assert.equal(new Headers(tokenCall.init?.headers).get("content-type"), "application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(tokenCall.init?.body));
    assert.equal(form.get("grant_type"), "client_credentials");
    assert.equal(form.get("client_id"), "app-id");
    assert.equal(form.get("client_secret"), "secret");
    assert.equal(form.get("scope"), "https://api.botframework.com/.default");

    const sendCall = fetch.calls[1]!;
    assert.equal(sendCall.url, "https://smba.trafficmanager.net/apac/v3/conversations/19%3Aconv/activities");
    assert.equal(new Headers(sendCall.init?.headers).get("authorization"), "Bearer token-1");
    assert.deepEqual(JSON.parse(String(sendCall.init?.body)), { type: "message", text: "hello" });
  } finally {
    fetch.restore();
    disposeTeamsClients();
  }
});

test("Teams reply fails clearly when no inbound serviceUrl was observed", async () => {
  disposeTeamsClients();
  const fetch = installFetch(() => json({}));
  try {
    await assert.rejects(
      () => sendTeamsMessage({ appId: "app-id", appPassword: "secret" }, { conversationId: "19:unknown", text: "hi" }),
      /serviceUrl/
    );
    assert.equal(fetch.calls.length, 0);
  } finally {
    fetch.restore();
    disposeTeamsClients();
  }
});

test("Teams reply surfaces a rejected token request without retrying", async () => {
  disposeTeamsClients();
  const fetch = installFetch(() => json({ error: "invalid_client", error_description: "bad password" }, 401));
  try {
    await assert.rejects(
      () => sendTeamsMessage(
        { appId: "app-id", appPassword: "secret" },
        { conversationId: "19:conv", text: "hi", serviceUrl: "https://smba.trafficmanager.net/apac" }
      ),
      /invalid_client: bad password/
    );
    assert.equal(fetch.calls.length, 1);
  } finally {
    fetch.restore();
    disposeTeamsClients();
  }
});

test("Teams reply rejects a serviceUrl outside the allowlist", async () => {
  disposeTeamsClients();
  const fetch = installFetch(() => json({ access_token: "token", expires_in: 3600 }));
  try {
    await assert.rejects(
      () => sendTeamsMessage(
        { appId: "app-id", appPassword: "secret" },
        { conversationId: "19:conv", text: "hi", serviceUrl: "https://evil.example.com/" }
      ),
      /not allowlisted/
    );
    assert.equal(fetch.calls.length, 0);
  } finally {
    fetch.restore();
    disposeTeamsClients();
  }
});

test("Teams activity deduplication drops repeats and stays bounded", () => {
  const dedupe = createTeamsActivityDeduplicator(2);
  assert.equal(dedupe.accept("activity-1"), true);
  assert.equal(dedupe.accept("activity-1"), false);
  assert.equal(dedupe.accept("activity-2"), true);
  assert.equal(dedupe.accept("activity-3"), true);
  assert.equal(dedupe.size, 2);
  // The oldest id was evicted, so a late retry is accepted exactly once again.
  assert.equal(dedupe.accept("activity-1"), true);
  assert.equal(dedupe.accept(""), false);
});

test("Teams activities map to a trusted endpoint record", () => {
  const activity: TeamsActivity = {
    type: "message",
    id: "activity-1",
    timestamp: "2026-01-02T03:04:05.000Z",
    text: "<at>Rabi</at> hello",
    serviceUrl: "https://smba.trafficmanager.net/apac/",
    replyToId: "activity-0",
    from: { id: "user-1", aadObjectId: "aad-1", name: "Ada", role: "user" },
    recipient: { id: "bot-1" },
    conversation: { id: "a:1", conversationType: "personal" },
    attachments: [{ contentType: "image/png", name: "chart.png" }]
  };
  const record = recordFromTeamsActivity(activity, { identityNamespace: "bot:app-id" });
  assert.ok(record);
  assert.equal(record.rawMessage, "hello [image]");
  assert.equal(record.messageId, "activity-1");
  assert.equal(record.conversationId, "dm:a:1");
  assert.equal(record.senderStableId, "aad-1");
  assert.equal(record.senderIdentityTrusted, true);
  assert.equal(record.identityNamespace, "bot:app-id");
  assert.equal(record.repliedMessageId, "activity-0");
  assert.equal(record.isSelf, false);
  assert.equal(record.time, Math.floor(Date.parse("2026-01-02T03:04:05.000Z") / 1000));
  assert.equal(record.attachments?.[0]?.kind, "image");
  assert.equal(record.attachments?.[0]?.status, "unavailable");
});

test("Teams bot echoes and non-message activities never become routable records", () => {
  const echo = recordFromTeamsActivity({
    type: "message",
    id: "activity-2",
    text: "bot reply",
    from: { id: "bot-1", role: "bot" },
    recipient: { id: "bot-1" },
    conversation: { id: "19:group", conversationType: "groupChat" }
  }, { identityNamespace: "bot:app-id" });
  assert.equal(echo?.isSelf, true);
  assert.equal(echo?.conversationId, "conv:19:group");
  assert.equal(echo?.groupId, "19:group");

  assert.equal(recordFromTeamsActivity({
    type: "conversationUpdate",
    id: "activity-3",
    conversation: { id: "19:group", conversationType: "groupChat" }
  }, { identityNamespace: "bot:app-id" }), null);
  assert.equal(recordFromTeamsActivity(undefined, { identityNamespace: "bot:app-id" }), null);
});
