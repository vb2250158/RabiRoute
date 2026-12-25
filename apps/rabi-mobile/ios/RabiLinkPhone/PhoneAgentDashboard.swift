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
        guard let html = read("html"), let css = read("css"), let script = read("js") else { return nil }
        return html.replacingOccurrences(of: #"<link rel="stylesheet" href="mobile-agent-services.css">"#, with: "<style>\(css)</style>")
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
            view.store.action(event, model: view.model) { [weak page] text, done, review in
                guard let page, let bytes = try? JSONSerialization.data(withJSONObject: [text, done, review] as [Any])
                else { return }
                page.evaluateJavaScript("window.agentServiceReceipt(...\(String(decoding: bytes, as: UTF8.self)))", completionHandler: nil)
            }
        }
    }
}
