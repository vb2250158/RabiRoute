import Foundation

/// Only the selected computer's verified host entries can be used as creation targets.
struct PhoneAgentClient: Identifiable, Hashable {
    let source: PhoneAgentSource
    let label: String
    let workspaces: [String]
    var id: String { source.id }
    var sendsOnCreation: Bool { source.provider == "workbuddy" }
    var canCreate: Bool {
        source.host && source.agent == "local:" + source.provider &&
            ["codex", "dsh", "workbuddy"].contains(source.provider)
    }
}

struct PhoneAgentInstallation: Identifiable {
    let id: String
    let label: String
    let hooks: String
    let mcp: String
    let quota: String

    init(provider: String, label: String, status: PhoneAgentObject? = nil) {
        id = provider
        self.label = label
        func check(_ name: String, ready: String) -> String {
            let item = status?[name] as? PhoneAgentObject
            switch item?.field("state") {
            case "ready": return ready
            case "missing": return name == "hooks" ? "未安装" : name == "mcp" ? "未配置" : "未接入"
            case "approval_required": return "待批准"
            case "restart_required": return "待重启"
            case "unsupported": return "不支持检查"
            case "failed": return item?.field("reason") == "script_mismatch" ? "待更新" : "检查失败"
            case "unchecked": return "未检查"
            default: return "待确认"
            }
        }
        hooks = check("hooks", ready: "已安装")
        mcp = check("mcp", ready: "已配置")
        quota = check("quota", ready: "已接入")
    }
}

extension PhoneAgentAPI {
    func installations(clients: [PhoneAgentClient], cached: Bool) async throws -> [PhoneAgentInstallation] {
        let call = PhoneAgentCall(path: ["agent-adapters", "setup"],
                                  query: cached ? [.init(name: "cached", value: "1")] : [])
        let data = try await perform(call).data()
        guard data.number("presenceVersion") == 1, let agents = data["agents"] as? PhoneAgentObject
        else { throw RelayPhoneError.invalidResponse }
        let labels = Dictionary(clients.map { ($0.source.provider, $0.label) }, uniquingKeysWith: { first, _ in first })
        return agents.compactMap { type, value -> PhoneAgentInstallation? in
            guard type != "deviceAgent", !type.isEmpty, let status = value as? PhoneAgentObject,
                  status["installed"] as? Bool == true else { return nil }
            return PhoneAgentInstallation(provider: type, label: labels[type] ?? type, status: status)
        }.sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
    }
}

/// For Codex and DSH this creates a conversation only. WorkBuddy requires an explicit first message.
struct PhoneAgentCreation {
    let client: PhoneAgentClient
    let title: String
    let workspace: String?
    let prompt: String

    init(client: PhoneAgentClient, title: String, workspace: String?, prompt: String) throws {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard client.canCreate, !title.isEmpty, title.utf16.count <= 120,
              workspace.map({ client.workspaces.contains($0) }) ?? true,
              client.sendsOnCreation == !prompt.isEmpty, prompt.utf16.count <= 12_000
        else { throw RelayPhoneError.invalidResponse }
        self.client = client
        self.title = title
        self.workspace = workspace
        self.prompt = prompt
    }

    func call(id: String) -> PhoneAgentCall {
        var body: PhoneAgentObject = [
            "action": "create", "deliveryId": id, "agentAdapter": client.source.provider,
            "agentTargetId": client.source.agent, "title": title
        ]
        if let workspace { body["cwd"] = workspace }
        if client.sendsOnCreation { body["prompt"] = prompt }
        return PhoneAgentCall(path: ["agent", "threads"], body: body, idempotencyKey: id)
    }
}

/// Persist only the intent identifier under a connection- and content-scoped key. A timeout or a
/// mismatched response never authorizes another creation or an implicit first-message retry.
actor PhoneAgentCreationStore {
    static let shared = PhoneAgentCreationStore()
    private var inFlight = Set<URL>()

    enum Result {
        case created(PhoneAgentThread)
        case refused(String)
        case pending
    }

    func acknowledgeReview(at url: URL) throws {
        guard !inFlight.contains(url) else { throw RelayPhoneError.invalidResponse }
        try FileManager.default.removeItem(at: url)
    }

    func submit(_ intent: PhoneAgentCreation, api: PhoneAgentAPI, at url: URL) async throws -> Result {
        try Task.checkCancellation()
        if inFlight.contains(url) { return .pending }
        do { _ = try Data(contentsOf: url); return .pending }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile {}
        let id = "mobile-" + UUID().uuidString.lowercased()
        try Data(id.utf8).write(to: url, options: [.atomic, .completeFileProtection])
        inFlight.insert(url)
        defer { inFlight.remove(url) }
        guard let response = try? await api.perform(intent.call(id: id)), response.body["uncertain"] as? Bool != true
        else { return .pending }
        let body = response.body
        let client = intent.client
        let error = body["error"] as? PhoneAgentObject
        guard body["agentAdapter"] == nil || body.field("agentAdapter") == client.source.provider,
              body["intentId"] == nil || body.field("intentId") == id, response.status != 202,
              error?["uncertain"] as? Bool != true else { return .pending }
        if response.successful && body.field("action") == "create" &&
            body.field("resolution") == "created", let record = body["thread"] as? PhoneAgentObject,
           let row = PhoneAgentThread(record, source: client.source, owner: client.label, newlyCreated: true) {
            try FileManager.default.removeItem(at: url)
            return .created(row)
        }
        if !client.sendsOnCreation && ["existing", "ambiguous", "archived"].contains(body.field("resolution") ?? "") {
            try FileManager.default.removeItem(at: url)
            return .refused("有同名会话，请从列表打开或更换标题。")
        }
        if [400, 401, 403, 404, 413].contains(response.status), body["thread"] == nil, body["delivery"] == nil,
           error?["commitState"] == nil || error?.field("commitState") == "not_started",
           body["commitState"] == nil || body.field("commitState") == "not_started" {
            try FileManager.default.removeItem(at: url)
            return .refused([401, 403].contains(response.status) ? "请检查电脑端的新建权限。" : "电脑未接受新建请求，请核对工作区或刷新列表。")
        }
        return .pending
    }
}
