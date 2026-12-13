/**
 * Stand-in for the upstream collection service, used to prove the RabiRoute side
 * of the contract end to end without pulling a third-party image. It implements
 * only the three documented routes and the async task shape.
 */
import http from "node:http";

const tasks = new Map();

export function startCollectStub(options = {}) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (options.apiKey && request.headers["x-api-key"] !== options.apiKey) {
      return send(401, { success: false, error: { code: "UNAUTHORIZED", message: "bad key" } });
    }
    if (request.method === "GET" && url.pathname === "/api/v1/system/status") {
      return send(200, { success: true, data: { state: "ready" } });
    }
    if (request.method === "POST" && url.pathname === "/api/v1/parse") {
      let raw = "";
      request.on("data", chunk => { raw += chunk; });
      request.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw); } catch { return send(400, { success: false, error: { code: "INVALID_JSON" } }); }
        const link = String(body.url ?? "");
        if (!/douyin\.com|tiktok\.com/.test(link)) {
          return send(400, { success: false, data: null, error: { code: "INVALID_URL", message: "host_not_allowed" } });
        }
        const taskId = `task-${tasks.size + 1}`;
        tasks.set(taskId, { state: "queued", result: { platform: "douyin", title: "示例作品", comments: [] } });
        // First read sees it running, later reads see it finished: this mirrors
        // the real polling contract instead of answering instantly.
        setTimeout(() => tasks.get(taskId) && tasks.set(taskId, { ...tasks.get(taskId), state: "succeeded" }), 80);
        send(202, { success: true, data: { task_id: taskId, state: "queued" }, error: null, meta: { request_id: "req-1" } });
      });
      return undefined;
    }
    const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && taskMatch) {
      const task = tasks.get(decodeURIComponent(taskMatch[1]));
      if (!task) return send(404, { success: false, error: { code: "NOT_FOUND" } });
      return send(200, { success: true, data: task });
    }
    return send(404, { success: false, error: { code: "NOT_FOUND" } });
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, tasks, close: () => new Promise(done => server.close(done)) });
    });
  });
}
