import Foundation
import CryptoKit

struct LocalAgentProblem: Error {
    let reason: String
    init(_ reason: String) { self.reason = reason }

    static func message(_ error: Error) -> String {
        switch error {
        case let issue as LocalAgentProblem: return issue.reason
        case let issue as PhoneModelError: return issue.rawValue
        case is CancellationError: return "任务已中断，请核对会话后再继续。"
        default: return "操作未完成，请检查网络、工作目录和本机存储。"
        }
    }
}

struct LocalAgentModel {
    let id: String
    let serviceId: String
    let service: String
    let name: String
    let available: Bool

    var row: PhoneAgentObject { ["id": id, "service": service, "name": name, "available": available] }

    static func list() async throws -> [Self] {
        let services = try await PhoneModels.shared.list()
        var rows: [Self] = []
        for service in services where service.format != .custom {
            let expiry = service.expiresAt ?? 0
            for option in service.offerings where option.category == .llm {
                rows.append(Self(id: service.id + ":" + option.model, serviceId: service.id, service: service.name,
                                 name: option.model, available: expiry == 0 || expiry > PhoneCodexSession.now))
            }
        }
        return rows
    }

    static func resolve(_ id: String) async throws -> Self {
        guard let model = try await list().first(where: { $0.id == id && $0.available }) else {
            throw LocalAgentProblem("请选择可用的文本模型。")
        }
        return model
    }
}

struct LocalAgentTask: Codable {
    struct Message: Codable {
        let id: String
        let role: String
        var text: String
        var status: String

        var row: PhoneAgentObject { ["id": id, "role": role, "text": text, "status": status] }
    }

    let id: String
    var title = "新会话"
    let role: String
    let worker: String
    let name: String
    let instructions: String
    var model: String
    var provider: String
    var workspace: String
    var skills: [String]
    var permissions: [String: Bool]
    var mcp: String
    var messages: [Message] = []
    var busy: Bool { messages.last?.status == "generating" }
    var row: PhoneAgentObject {
        ["id": id, "title": title, "role": role, "worker": worker, "name": name, "model": model,
         "provider": provider, "workspace": workspace, "skills": skills, "permissions": permissions,
         "mcp": mcp, "busy": busy]
    }

    func history() -> [[String: String]] {
        var history: [[String: String]] = []
        var remaining = 24_000
        for message in messages.dropLast(2).suffix(32).reversed() where message.status == "completed" {
            remaining -= message.text.utf16.count
            guard remaining >= 0 else { break }
            history.append(["role": message.role, "text": message.text])
        }
        return history.reversed()
    }
}

/// Keep one protected document per conversation. Folder grants and MCP credentials have a separate lifetime.
actor PhoneLocalAgentStore {
    static let permissions = ["workspaceWrite": true, "mcp": false, "transcripts": false]
    nonisolated let scope: String
    private var selected: LocalAgentTask?
    private var activeRequest: String?
    private let manager = FileManager.default

    init(login: PhoneLogin) {
        let key = [login.address, login.accountId, login.appId].joined(separator: "\u{0}")
        scope = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func root() throws -> URL {
        #if PHONE_AGENT_CONTRACT_TEST
        let base = manager.temporaryDirectory
        #else
        let base = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                   appropriateFor: nil, create: true)
        #endif
        var directory = base.appendingPathComponent("phone-agent-" + scope, isDirectory: true)
        if !manager.fileExists(atPath: directory.path) {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try directory.setResourceValues(flags)
        }
        return directory
    }

    private func file(_ id: String) throws -> URL {
        guard let uuid = UUID(uuidString: id) else { throw LocalAgentProblem("会话编号无效。") }
        return try root().appendingPathComponent(uuid.uuidString.lowercased()).appendingPathExtension("task")
    }

    private func save(_ task: LocalAgentTask) throws {
        try JSONEncoder().encode(task).write(to: file(task.id), options: [.atomic, .completeFileProtection])
        selected = task
    }

    private func read(_ url: URL) throws -> LocalAgentTask {
        let row = try JSONDecoder().decode(LocalAgentTask.self, from: Data(contentsOf: url))
        guard url.deletingPathExtension().lastPathComponent == row.id else { throw LocalAgentProblem("请重新选择会话。") }
        return row
    }

    private func documents() throws -> [URL] {
        try manager.contentsOfDirectory(at: root(), includingPropertiesForKeys: [.contentModificationDateKey])
            .filter { $0.pathExtension == "task" }
    }

    func sessions() throws -> [PhoneAgentObject] {
        let urls = try documents()
        var rows: [(Date, PhoneAgentObject)] = []
        for url in urls {
            guard let task = try? read(url) else { continue }
            let timestamp = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            var row = task.row
            row["updated"] = timestamp.map { $0.timeIntervalSince1970 * 1000 } ?? 0
            row["busy"] = task.busy && activeRequest != nil && task.id == selected?.id
            rows.append((timestamp ?? .distantPast, row))
        }
        if rows.isEmpty && !urls.isEmpty { throw LocalAgentProblem("无法读取本机会话，请检查本机存储。") }
        return rows.sorted { $0.0 > $1.0 }.map { $0.1 }
    }

    func select(_ id: String) throws -> PhoneAgentObject {
        if let selected, selected.id == id { return selected.row }
        guard activeRequest == nil else { throw LocalAgentProblem("本机 Agent 正在处理任务。") }
        var task = try read(file(id))
        // Never repeat an unfinished network request after a process restart.
        if task.busy {
            task.messages[task.messages.count - 1].status = "interrupted"
            task.messages[task.messages.count - 1].text = "任务已中断，请核对原操作。"
            try save(task)
        }
        selected = task
        return task.row
    }

    private func current(_ id: String) throws -> LocalAgentTask {
        guard let selected, selected.id == id else { throw LocalAgentProblem("当前会话已切换，请重新打开原会话。") }
        return selected
    }

    func configure(_ body: PhoneAgentObject, model: LocalAgentModel, role: (name: String, instructions: String)?) throws -> PhoneAgentObject {
        try Task.checkCancellation()
        guard activeRequest == nil, let permissions = body["permissions"] as? [String: Bool],
              Set(permissions.keys) == Set(Self.permissions.keys), let skills = body["skills"] as? [String],
              Set(skills).count == skills.count else { throw LocalAgentProblem("请核对任务设置和权限。") }
        let workspace = body["workspace"] as? String ?? ""
        let mcp = body["mcp"] as? String ?? ""
        if !mcp.isEmpty { _ = try LocalAgentMCP.lookup(scope: scope, id: mcp) }
        try validate(workspace: workspace, skills: skills)
        let provider = model.service + " · " + model.name
        let task: LocalAgentTask
        if let role {
            guard let id = body.field("requestId")?.lowercased(), !manager.fileExists(atPath: try file(id).path)
            else { throw LocalAgentProblem("会话已经创建，请从本机会话打开。") }
            task = LocalAgentTask(id: id, role: body.field("role") ?? "", worker: body.field("worker") ?? "",
                                  name: role.name, instructions: role.instructions, model: model.id, provider: provider,
                                  workspace: workspace, skills: skills, permissions: permissions, mcp: mcp)
        } else {
            var existing = try current(body.field("sessionId") ?? "")
            existing.model = model.id
            existing.provider = provider
            existing.workspace = workspace
            existing.skills = skills
            existing.permissions = permissions
            existing.mcp = mcp
            task = existing
        }
        try save(task)
        return task.row
    }

    func removeService(_ id: String) throws {
        for url in try documents() where try read(url).mcp == id {
            throw LocalAgentProblem("仍有任务在使用这个 MCP 服务，请先在会话设置中取消选择。")
        }
        try LocalAgentMCP.remove(scope: scope, id: id)
    }

    func messages(_ id: String, before: String?) throws -> PhoneAgentObject {
        let task = try current(id)
        let end = before.flatMap { cursor in task.messages.firstIndex { $0.id == cursor } } ?? task.messages.count
        let start = max(0, end - 40)
        return ["sessionId": id, "hasMore": start > 0, "messages": task.messages[start..<end].map(\.row),
                "activity": ["status": task.busy ? "thinking" : "idle"]]
    }

    func start(_ id: String, request: String, text: String) throws -> LocalAgentTask? {
        try Task.checkCancellation()
        var task = try current(id)
        if let old = task.messages.first(where: { $0.id == request }) {
            guard old.role == "user" && old.text == text else { throw LocalAgentProblem("原请求与本次输入不同。") }
            return nil
        }
        guard !task.busy, activeRequest == nil, !text.isEmpty, text.utf16.count <= 12_000 else {
            throw LocalAgentProblem("请确认消息长度，并等待上一次任务结束。")
        }
        if task.messages.isEmpty { task.title = String(text.prefix(36)) }
        task.messages.append(.init(id: request, role: "user", text: text, status: "completed"))
        task.messages.append(.init(id: "reply-" + request, role: "assistant", text: "", status: "generating"))
        try save(task)
        activeRequest = request
        return task
    }

    func finish(_ id: String, request: String, text: String, status: String) throws {
        guard activeRequest == request else { return }
        defer { activeRequest = nil }
        var task = try current(id)
        guard task.messages.last?.id == "reply-" + request else { return }
        let last = task.messages.count - 1
        task.messages[last].text = String(text.prefix(32_000))
        task.messages[last].status = status
        try save(task)
    }
}
