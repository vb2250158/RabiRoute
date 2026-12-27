import assert from "node:assert/strict";
import test from "node:test";
import { roleConfigLocation } from "../src/roleScopedNavigation";
import { isRoleServicesChatPath, roleServicesChatPath } from "../src/roleServicesNavigation";
import {
  routeKeyFromWebguiHash,
  routeScopedAdaptersPath,
  routeScopedKnowledgePath,
  routeScopedKnowledgeUrl,
  routeScopedOverviewPath,
  routeScopedOverviewUrl,
  routeScopedPageFromPath,
  routeScopedPathForCurrentPage,
  routeScopedPersonaDocumentPath,
  routeScopedPersonaPath,
  routeScopedRuntimePath,
  routeScopedSpeechPath
} from "../src/routeScopedNavigation";
import { lanWebguiRedirectUrl, redirectLoopbackWebguiToLan } from "../src/webguiLanRedirect";

test("role-services chat uses a distinct path under both overview entry points", () => {
  for (const routeKey of ["", "main route"]) {
    const overview = routeScopedOverviewPath(routeKey);
    const chat = roleServicesChatPath(overview);
    assert.equal(chat, overview + "/chat");
    assert.equal(isRoleServicesChatPath(chat), true);
    assert.equal(isRoleServicesChatPath(overview), false);
    assert.equal(routeKeyFromWebguiHash(`#${chat}?role=Example&device=peer`), routeKey);
  }
});

test("builds Route-scoped overview and knowledge paths from a config name", () => {
  assert.equal(routeScopedOverviewPath("main route"), "/routes/main%20route/overview");
  assert.equal(routeScopedKnowledgePath("main route"), "/routes/main%20route/knowledge");
  assert.equal(routeScopedOverviewPath(""), "/overview");
  assert.equal(routeScopedKnowledgePath(""), "/knowledge");
  assert.equal(routeScopedAdaptersPath("main route"), "/routes/main%20route/adapters");
  assert.equal(routeScopedPersonaPath("main route"), "/routes/main%20route/persona");
  assert.equal(routeScopedPersonaDocumentPath("main route"), "/routes/main%20route/persona/document");
  assert.equal(routeScopedSpeechPath("main route"), "/routes/main%20route/speech");
  assert.equal(routeScopedRuntimePath("main route"), "/routes/main%20route/runtime");
  assert.equal(routeScopedAdaptersPath(""), "/routes");
  assert.equal(routeScopedPersonaPath(""), "/persona");
});

test("maps every Route-aware sidebar page to a stable scoped URL", () => {
  assert.equal(routeScopedPageFromPath("/routes/main/adapters"), "adapters");
  assert.equal(routeScopedPageFromPath("/persona/main"), "persona");
  assert.equal(routeScopedPageFromPath("/routes/main/persona/document"), "persona");
  assert.equal(routeScopedPageFromPath("/routes/main/persona/sync"), "");
  assert.equal(routeScopedPageFromPath("/speech"), "speech");
  assert.equal(routeScopedPageFromPath("/runtime"), "runtime");
  assert.equal(routeScopedPathForCurrentPage("next route", "/routes/main/persona"), "/routes/next%20route/persona");
  assert.equal(routeScopedPathForCurrentPage("next route", "/routes/main/persona/document"), "/routes/next%20route/persona/document");
  assert.equal(routeScopedPathForCurrentPage("next route", "/routes/main/persona/sync"), "");
  assert.equal(routeScopedPathForCurrentPage("next route", "/docs"), "");
});

test("recognizes the selected Route on scoped overview, configuration, persona, and knowledge pages", () => {
  assert.equal(routeKeyFromWebguiHash("#/routes/main/overview?webgui_token=secret"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/knowledge?webgui_token=secret"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main"), "main");
  assert.equal(routeKeyFromWebguiHash("#/persona/%E6%98%9F%E6%B5%B7"), "星海");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/adapters"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/persona"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/persona/document"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/speech"), "main");
  assert.equal(routeKeyFromWebguiHash("#/routes/main/runtime"), "main");
  assert.equal(routeKeyFromWebguiHash("#/knowledge"), "");
});

test("replaces the WebGUI page while preserving the access key", () => {
  assert.equal(
    routeScopedOverviewUrl(
      "http://192.168.0.57:8790/#/overview?webgui_token=secret",
      "main route"
    ),
    "http://192.168.0.57:8790/#/routes/main%20route/overview?webgui_token=secret"
  );
  assert.equal(
    routeScopedKnowledgeUrl(
      "http://192.168.0.57:8790/#/overview?webgui_token=secret&view=current",
      "main route"
    ),
    "http://192.168.0.57:8790/#/routes/main%20route/knowledge?webgui_token=secret&view=current"
  );
});

test("redirects loopback WebGUI URLs to the LAN origin while preserving Route and page", () => {
  assert.equal(
    lanWebguiRedirectUrl(
      "http://127.0.0.1:8790/#/routes/Rabi/knowledge?view=current",
      "http://192.168.0.57:8790/#/overview?webgui_token=old",
      "secret"
    ),
    "http://192.168.0.57:8790/#/routes/Rabi/knowledge?view=current&webgui_token=secret"
  );
  assert.equal(
    lanWebguiRedirectUrl(
      "http://localhost:8790/#/routes/XinghaiBuilder-main/overview",
      "http://192.168.0.57:8790/#/overview",
      "secret"
    ),
    "http://192.168.0.57:8790/#/routes/XinghaiBuilder-main/overview?webgui_token=secret"
  );
});

test("the launcher opens Home even when the old LAN link still points at a role list", () => {
  assert.equal(lanWebguiRedirectUrl("http://127.0.0.1:8790/", "http://192.168.0.57:8790/#/roles", "secret"),
    "http://192.168.0.57:8790/#/home?webgui_token=secret");
});

test("does not redirect an already-LAN WebGUI URL", () => {
  assert.equal(
    lanWebguiRedirectUrl(
      "http://192.168.0.57:8790/#/routes/Rabi/overview",
      "http://192.168.0.57:8790/#/overview",
      "secret"
    ),
    ""
  );
});

test("keeps an explicit local account sign-in URL on loopback", () => {
  assert.equal(
    lanWebguiRedirectUrl(
      "http://127.0.0.1:8790/?local=1#/rabilink?tab=home",
      "http://192.168.0.57:8790/#/overview",
      "secret"
    ),
    ""
  );
});

test("an expired startup check cannot redirect when a valid LAN response arrives late", async t => {
  const controller = new AbortController();
  const replace = t.mock.fn();
  const url = new URL("http://127.0.0.1:8790/#/overview");
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { hostname: url.hostname, search: url.search, href: url.href, replace }
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const startupTimeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const fetchAccess = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, _init?: RequestInit) => {
    const response = Response.json({ code: 0, data: {
      enabled: true, token: "fixture-token", listeningOnLan: true,
      urls: [{ url: "http://192.0.2.1:8790/" }]
    } });
    const readJson = response.json.bind(response);
    response.json = async () => {
      controller.abort();
      return readJson();
    };
    return response;
  });

  assert.equal(await redirectLoopbackWebguiToLan(), false);
  assert.equal(replace.mock.callCount(), 0);
  assert.deepEqual(startupTimeout.mock.calls[0]?.arguments, [1000]);
  const [urlRequested, requestOptions] = fetchAccess.mock.calls[0]?.arguments ?? [];
  assert.equal(urlRequested, "/api/webgui-access");
  assert.equal(requestOptions?.signal, controller.signal);
});

test("opening a role from a chat keeps the source computer and encodes the role once", () => {
  const path = "/roles/" + encodeURIComponent("小兔 / 1") + "/config";
  assert.deepEqual(roleConfigLocation("小兔 / 1", "desk-2"), { path, query: { source: "desk-2" } });
  assert.deepEqual(roleConfigLocation("小兔 / 1", ""), { path, query: {} });
  assert.deepEqual(roleConfigLocation("小兔 / 1", null), { path, query: {} });
});
