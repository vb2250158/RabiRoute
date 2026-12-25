import SwiftUI
import UniformTypeIdentifiers
import WebKit

@MainActor
struct PhoneModelsView: UIViewRepresentable {
    let model: PhoneConnectionModel
    let close: () -> Void
    @Environment(\.colorScheme) private var colorScheme

    init(model: PhoneConnectionModel, close: @escaping () -> Void) {
        self.model = model
        self.close = close
    }

    func makeCoordinator() -> Coordinator { Coordinator(view: self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "phoneModels")
        let page = WKWebView(frame: .zero, configuration: config)
        page.navigationDelegate = context.coordinator
        context.coordinator.webView = page
        page.isOpaque = false
        page.backgroundColor = .clear
        if let url = Bundle.main.url(forResource: "mobile-models", withExtension: "html", subdirectory: "web"),
           let html = try? String(contentsOf: url, encoding: .utf8) {
            page.loadHTMLString(html, baseURL: nil)
        } else {
            page.loadHTMLString("""
                <meta name="viewport" content="width=device-width"><p>无法打开模型服务，请更新应用。</p>
                <button onclick="window.webkit.messageHandlers.phoneModels.postMessage({requestId:1,action:'close',payload:{}})">返回</button>
                """, baseURL: nil)
        }
        return page
    }

    func updateUIView(_ page: WKWebView, context: Context) {
        context.coordinator.view = self
        context.coordinator.applyTheme(page)
    }

    static func dismantleUIView(_ page: WKWebView, coordinator: Coordinator) {
        page.configuration.userContentController.removeScriptMessageHandler(forName: "phoneModels")
        page.navigationDelegate = nil
        coordinator.stop()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate {
        var view: PhoneModelsView
        weak var webView: WKWebView?
        private weak var picker: UIDocumentPickerViewController?
        private var pendingFile: CheckedContinuation<URL, Error>?
        private var loaded = false
        private var theme: ColorScheme?
        private var tasks: [Int: Task<Void, Never>] = [:]
        private var connectionId: UUID?
        private var computers: [PhoneDirectory.Worker] = []
        private var selection = UUID()

        init(view: PhoneModelsView) { self.view = view }

        func stop() {
            for task in tasks.values { task.cancel() }
            tasks.removeAll()
            picker?.dismiss(animated: false)
            finishPicking(.failure(PhoneModelError.cancelled))
        }

        private func pickCodexFile() async throws -> URL {
            var responder: UIResponder? = webView
            while let current = responder, !(current is UIViewController) { responder = current.next }
            guard let parent = responder as? UIViewController, parent.view.window != nil,
                  pendingFile == nil, parent.presentedViewController == nil else { throw PhoneModelError.document }
            return try await withCheckedThrowingContinuation { continuation in
                pendingFile = continuation
                let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText, .data], asCopy: false)
                picker.delegate = self
                picker.allowsMultipleSelection = false
                self.picker = picker
                parent.present(picker, animated: true)
            }
        }

        private func finishPicking(_ result: Result<URL, Error>) {
            let continuation = pendingFile
            pendingFile = nil
            picker?.delegate = nil
            picker = nil
            continuation?.resume(with: result)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            if controller === picker { finishPicking(.failure(PhoneModelError.cancelled)) }
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            guard controller === picker else { return }
            guard urls.count == 1, let url = urls.first else { return finishPicking(.failure(PhoneModelError.document)) }
            finishPicking(.success(url))
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url?.absoluteString
            decisionHandler(!loaded && action.navigationType == .other && (url == nil || url == "about:blank") ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            applyTheme(webView)
        }

        func applyTheme(_ page: WKWebView) {
            guard loaded, theme != view.colorScheme else { return }
            theme = view.colorScheme
            let value = theme == .dark ? "dark" : "light"
            page.evaluateJavaScript("document.documentElement.dataset.theme='\(value)'", completionHandler: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "phoneModels", message.frameInfo.isMainFrame, let page = message.webView,
                  let body = message.body as? [String: Any], let id = body["requestId"] as? Int,
                  let action = body["action"] as? String, tasks[id] == nil else { return }
            if action == "close" {
                stop()
                view.close()
                return
            }
            let payload = body["payload"] as? [String: Any] ?? [:]
            tasks[id] = Task { [weak self, weak page] in
                guard let self else { return }
                defer { self.tasks[id] = nil }
                var result: Any = NSNull()
                var failure: Any = NSNull()
                do {
                    try Task.checkCancellation()
                    result = try await self.execute(action, payload)
                } catch let issue as PhoneModelError {
                    failure = issue.rawValue
                } catch {
                    failure = (action == "catalog" ? PhoneModelError.catalog : PhoneModelError.request).rawValue
                }
                guard !Task.isCancelled, let page else { return }
                // Use the same WebKit entry as the inbox. Older runtimes lack the Swift WebKit overlay.
                let response: [Any] = [id, result, failure]
                let values: [Any] = JSONSerialization.isValidJSONObject(response)
                    ? response : [id, NSNull(), PhoneModelError.request.rawValue]
                guard let data = try? JSONSerialization.data(withJSONObject: values) else { return }
                page.evaluateJavaScript("window.phoneModelResult(...\(String(decoding: data, as: UTF8.self)))", completionHandler: nil)
            }
        }

        private func target(_ computer: String) throws -> (UUID, String) {
            let matches = computers.filter { $0.id == computer }
            guard let connectionId, matches.count == 1, let guid = matches.first?.guid else { throw PhoneModelError.computer }
            return (connectionId, guid)
        }

        private func execute(_ action: String, _ payload: [String: Any]) async throws -> Any {
            let input = payload.compactMapValues { $0 as? String }
            let id = input["id"] ?? ""
            let computer = input["computerId"] ?? ""
            let store = PhoneModels.shared
            switch action {
            case "list": return try await store.list().map(\.publicFields)
            case "save":
                let models = try PhoneModel.Offering.parse(payload["models"])
                return try await store.save(input, models: models).publicFields
            case "importCodex":
                guard payload["models"] == nil else { throw PhoneModelError.codex }
                let url = try await pickCodexFile()
                try Task.checkCancellation()
                return try await store.importCodex(input, url: url).publicFields
            case "remove": return try await store.remove(id)
            case "ask":
                return try await store.ask(id, prompt: input["prompt"] ?? "",
                                           model: input["model"], category: input["category"])
            case "discover": return try await store.discover(id)
            case "videoStatus":
                return try await store.videoStatus(id, taskID: input["taskId"] ?? "",
                                                   model: input["model"], category: input["category"])
            case "computers":
                selection = UUID()
                let model = view.model
                connectionId = model.connectionId
                guard model.connected, model.agentDirectoryVerified, connectionId != nil else { throw PhoneModelError.computer }
                computers = model.agentComputers.filter { $0.online && !$0.id.isEmpty && $0.guid?.isEmpty == false }
                return computers.map { ["id": $0.id, "name": $0.name ?? $0.id] }
            case "catalog":
                let token = UUID()
                selection = token
                let (connection, guid) = try target(computer)
                let session = try await view.model.openAgentServices(workerId: computer, workerGuid: guid, originalConnectionId: connection)
                let rows = try await session.readModelCatalog()
                try Task.checkCancellation()
                let model = view.model
                guard selection == token, model.connected, model.agentDirectoryVerified, model.connectionId == connection,
                      model.agentComputers.contains(where: { $0.id == computer && $0.guid == guid && $0.online })
                else { throw PhoneModelError.computer }
                return rows
            default: throw PhoneModelError.fields
            }
        }
    }
}
