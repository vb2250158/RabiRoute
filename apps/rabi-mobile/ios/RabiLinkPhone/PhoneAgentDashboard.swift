import SwiftUI
import WebKit

@MainActor
struct PhoneAgentDashboard: View {
    @ObservedObject var model: PhoneConnectionModel
    @ObservedObject var store: PhoneAgentDashboardStore
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        PhoneAgentSurface(model: model, store: store, scheme: scheme)
            .background(PhoneTheme.canvas)
            .navigationDestination(isPresented: Binding(
                get: { store.route != nil },
                set: { if !$0 { store.route = nil } }
            )) {
                if let route = store.route {
                    destination(route)
                }
            }
            .task { await store.resume(model: model) }
    }

    @ViewBuilder private func destination(_ route: PhoneAgentDashboardStore.Route) -> some View {
        switch route {
        case let .local(entry, session, draft):
            PhoneLocalAgentScreen(model: model, entry: entry, sessionId: session, draft: draft)
                .toolbar(.hidden, for: .navigationBar)
        case let .thread(access, thread):
            PhoneAgentThreadScreen(model: model, access: access, target: thread)
                .toolbar(.visible, for: .navigationBar)
        case let .agents(access, clients):
            PhoneAgentListScreen(model: model, access: access, clients: clients)
                .toolbar(.visible, for: .navigationBar)
        case let .usage(access, days):
            PhoneAgentUsageScreen(model: model, access: access, days: days)
                .toolbar(.visible, for: .navigationBar)
        }
    }
}

/// Android and iOS run the same packaged document. Only typed native destinations
/// and the model's verified per-computer API clients can perform actions.
@MainActor
private struct PhoneAgentSurface: UIViewRepresentable {
    let model: PhoneConnectionModel
    let store: PhoneAgentDashboardStore
    let scheme: ColorScheme

    private static let document: String? = {
        func read(_ ext: String) -> String? {
            guard let url = Bundle.main.url(forResource: "mobile-agent-services", withExtension: ext, subdirectory: "web")
            else { return nil }
            return try? String(contentsOf: url, encoding: .utf8)
        }
        guard let html = read("html"), let css = read("css"), let script = read("js"),
              let sharedURL = Bundle.main.url(forResource: "mobile-agent-workspaces", withExtension: "js", subdirectory: "web"),
              let shared = try? String(contentsOf: sharedURL, encoding: .utf8) else { return nil }
        return html.replacingOccurrences(of: #"<link rel="stylesheet" href="mobile-agent-services.css">"#, with: "<style>\(css)</style>")
            .replacingOccurrences(of: #"<script src="mobile-agent-workspaces.js"></script>"#, with: "<script>\(shared)</script>")
            .replacingOccurrences(of: #"<script src="mobile-agent-services.js"></script>"#, with: "<script>\(script)</script>")
    }()

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "mobileAgents")
        let page = WKWebView(frame: .zero, configuration: config)
        page.isOpaque = false
        page.scrollView.isScrollEnabled = false
        page.navigationDelegate = context.coordinator
        page.loadHTMLString(Self.document ?? "<p>无法打开 Agent 服务，请更新 RabiLink。</p>", baseURL: nil)
        return page
    }

    func updateUIView(_ page: WKWebView, context: Context) {
        context.coordinator.view = self
        context.coordinator.render(page)
    }

    static func dismantleUIView(_ page: WKWebView, coordinator: Coordinator) {
        coordinator.ready = false
        page.configuration.userContentController.removeScriptMessageHandler(forName: "mobileAgents")
        page.navigationDelegate = nil
        page.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var view: PhoneAgentSurface
        var ready = false
        private var last: Data?

        init(_ view: PhoneAgentSurface) { self.view = view }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            last = nil
            render(webView)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }

        func render(_ page: WKWebView) {
            guard ready else { return }
            var data = view.store.snapshot
            data["sharedWorkspaces"] = view.store.canShare(view.model)
            data["dark"] = view.scheme == .dark
            data["palette"] = PhoneTheme.webPalette(for: view.scheme)
            guard let bytes = try? JSONSerialization.data(withJSONObject: data, options: .sortedKeys),
                  last != bytes else { return }
            last = bytes
            page.evaluateJavaScript("window.renderAgentServices(\(String(decoding: bytes, as: UTF8.self)))", completionHandler: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard ready, message.frameInfo.isMainFrame, message.name == "mobileAgents",
                  let page = message.webView, let event = message.body as? PhoneAgentObject else { return }
            if event["action"] as? String == "sharedWorkspace" {
                guard let login = view.model.login, view.store.canShare(view.model),
                      let id = event["id"] as? String, id.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
                      let body = event["body"] as? PhoneAgentObject,
                      let action = body["action"] as? String,
                      ["list", "watch", "catalog", "sessions", "read", "send", "receipt", "create", "preview", "join",
                       "invite", "revokeInvite", "add", "removeSource", "removeMember", "delete", "leave"].contains(action),
                      let data = try? JSONSerialization.data(withJSONObject: body), data.count <= 250_000 else { return }
                let scope = view.model.homePreferencesKey
                Task { @MainActor [weak self, weak page] in
                    var reply: PhoneAgentObject = ["code": -1, "errorCode": "WORKSPACE_UNAVAILABLE"]
                    do {
                        let endpoint = try PhoneRelayEndpoint(address: login.address, token: login.token, phoneId: PhoneConnectionIdentity.id, secret: "")
                        let session = RelayPhoneConnection.makeSession()
                        defer { session.invalidateAndCancel() }
                        let (result, response) = try await session.data(for: endpoint.agentWorkspace(data, sending: action == "send"))
                        if let value = try JSONSerialization.jsonObject(with: result) as? PhoneAgentObject {
                            if (response as? HTTPURLResponse)?.statusCode == 200, let projection = value["data"] as? PhoneAgentObject {
                                reply = ["code": 0, "data": projection]
                            } else if let error = value["errorCode"] as? String { reply["errorCode"] = error }
                        }
                    } catch { /* A missing receipt is uncertain. The client never replays a send. */ }
                    guard let self, let page, self.ready, self.view.model.homePreferencesKey == scope,
                          self.view.model.login?.token == login.token,
                          let bytes = try? JSONSerialization.data(withJSONObject: [id, reply] as [Any]) else { return }
                    page.evaluateJavaScript("window.agentWorkspaceReply(...\(String(decoding: bytes, as: UTF8.self)))", completionHandler: nil)
                }
                return
            }
            view.store.action(event, model: view.model) { [weak page] text, done, review in
                guard let page, let bytes = try? JSONSerialization.data(withJSONObject: [text, done, review] as [Any])
                else { return }
                page.evaluateJavaScript("window.agentServiceReceipt(...\(String(decoding: bytes, as: UTF8.self)))", completionHandler: nil)
            }
        }
    }
}
