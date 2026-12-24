import SwiftUI
import WebKit

enum PhoneChatAppearance {
    static let fontSizeKey = "mobileChatFontSize"
    static let defaultFontSize = 17
    static let fontSizes = 14...24

    static func clamped(_ size: Int) -> Int { min(max(size, fontSizes.lowerBound), fontSizes.upperBound) }
}

@MainActor
struct MobileBundledView: UIViewRepresentable {
    enum Surface: Equatable {
        case workspace, thread

        var resource: String { self == .thread ? "mobile-thread" : "mobile-home" }
        var channel: String { self == .thread ? "thread" : "workspace" }
        var renderFunction: String { self == .thread ? "renderMobileThread" : "renderMobileHome" }
    }

    let surface: Surface
    let state: [String: Any]
    let receive: ([String: Any]) -> Bool
    @AppStorage(PhoneChatAppearance.fontSizeKey) private var chatFontSize = PhoneChatAppearance.defaultFontSize

    init(surface: Surface, state: [String: Any], receive: @escaping ([String: Any]) -> Bool) {
        self.surface = surface
        self.state = state
        self.receive = receive
    }

    func makeCoordinator() -> Coordinator { Coordinator(view: self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: surface.channel)
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = surface == .workspace
        webView.navigationDelegate = context.coordinator
        if let resource = Bundle.main.url(forResource: surface.resource, withExtension: "html", subdirectory: "web"),
           let html = try? String(contentsOf: resource, encoding: .utf8),
           let markdown = Bundle.main.url(forResource: "chat-markdown", withExtension: "js", subdirectory: "web"),
           let renderer = try? String(contentsOf: markdown, encoding: .utf8),
           let script = Bundle.main.url(forResource: "mobile-chat-time", withExtension: "js", subdirectory: "web"),
           let timeScript = try? String(contentsOf: script, encoding: .utf8) {
            var content = html.replacingOccurrences(of: #"<script src="mobile-chat-time.js"></script>"#,
                                                     with: "<script>\(timeScript)</script>")
              .replacingOccurrences(of: #"<script src="chat-markdown.js"></script>"#, with: "<script>\(renderer)</script>")
            if surface == .workspace {
                for name in ["mobile-dashboard.css", "mobile-illustrations.js", "mobile-dashboard.js"] {
                    guard let source = Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "web"),
                          let resource = try? String(contentsOf: source, encoding: .utf8) else { return webView }
                    let css = name.hasSuffix(".css")
                    let marker = css ? #"<link rel="stylesheet" href="\#(name)">"# : #"<script src="\#(name)"></script>"#
                    content = content.replacingOccurrences(of: marker, with: css ? "<style>\(resource)</style>" : "<script>\(resource)</script>")
                }
            }
            webView.loadHTMLString(content, baseURL: nil)
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.view = self
        context.coordinator.render(webView)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: coordinator.view.surface.channel)
        webView.navigationDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var view: MobileBundledView
        private var loaded = false
        private var lastRendered: Data?

        init(view: MobileBundledView) { self.view = view }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let page = action.request.url?.absoluteString
            decisionHandler(!loaded && action.navigationType == .other && (page == nil || page == "about:blank") ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            render(webView)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, message.name == view.surface.channel,
                  let body = message.body as? [String: Any] else { return }
            if !view.receive(body), let webView = message.webView {
                render(webView, rejected: body)
            }
        }

        func render(_ webView: WKWebView, rejected: [String: Any]? = nil) {
            guard loaded else { return }
            var state = view.state
            if view.surface == .thread { state["chatFontSize"] = PhoneChatAppearance.clamped(view.chatFontSize) }
            if let rejected {
                state["allowSubmitAgain"] = true
                state["rejectedQuestion"] = rejected["action"] as? String == "questionAnswer" ? rejected["id"] : nil
            }
            guard let data = try? JSONSerialization.data(withJSONObject: state, options: .sortedKeys),
                  rejected != nil || data != lastRendered, let json = String(data: data, encoding: .utf8) else { return }
            lastRendered = data
            webView.evaluateJavaScript("window.\(view.surface.renderFunction)(\(json))", completionHandler: nil)
        }
    }
}

@MainActor
/// Only instantiated after the user explicitly asks for the full desktop management UI.
struct PhoneAdvancedAgentWebView: UIViewRepresentable {
    let session: PhoneAgentWebSession
    let failed: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(session: session, failed: failed) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        context.coordinator.open(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.close(view)
        view.stopLoading()
        view.navigationDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        let session: PhoneAgentWebSession
        let failed: (String) -> Void
        private var closed = false

        init(session: PhoneAgentWebSession, failed: @escaping (String) -> Void) {
            self.session = session
            self.failed = failed
        }

        func open(_ view: WKWebView) {
            let store = view.configuration.websiteDataStore.httpCookieStore
            let cookie = session.cookie
            store.setCookie(cookie) { [weak self, weak view] in
                guard let self, !self.closed, let view else {
                    store.delete(cookie)
                    return
                }
                view.load(URLRequest(url: self.session.url))
            }
        }

        func close(_ view: WKWebView) {
            closed = true
            view.configuration.websiteDataStore.httpCookieStore.delete(session.cookie)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let allowed = !closed && action.targetFrame != nil && action.request.url.map(session.includes) == true
            decisionHandler(allowed ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard !closed, navigation.response.url.map(session.includes) == true else {
                decisionHandler(.cancel)
                return
            }
            if navigation.isForMainFrame, let response = navigation.response as? HTTPURLResponse,
               response.statusCode >= 400 {
                decisionHandler(.cancel)
                failed("暂时无法打开 Agent 服务，请检查电脑连接。")
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if !closed, (error as NSError).code != NSURLErrorCancelled {
                failed("暂时无法加载 Agent 服务，请检查网络连接。")
            }
        }
    }
}
