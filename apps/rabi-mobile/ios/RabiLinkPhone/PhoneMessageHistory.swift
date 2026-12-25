import Foundation

/// A read-only history on one verified PC. Builders only accept identifiers from that PC's directory.
struct PhoneMessageHistory {
    struct Role: Identifiable, Hashable {
        let id: String
        let name: String
    }

    enum Channel: Hashable {
        case sessions, category(String), adapter(String)

        static let defaults: [Channel] = [.category("agent"), .sessions, .category("panel"), .category("replies"), .adapter("system")]

        var title: String {
            switch self {
            case .sessions: return "Agent 会话"
            case .category(let key):
                return ["agent": "Agent 间投递", "panel": "角色面板", "replies": "任务回复", "aiui": "AIUI"][key] ?? key
            case .adapter(let key):
                return ["system": "系统消息", "rabilink": "移动端", "napcat": "QQ（NapCat）", "qqbot": "QQ 机器人",
                        "weixin": "微信", "wecom": "企业微信", "feishu": "飞书", "speech": "语音", "webhook": "Webhook",
                        "heartbeat": "定时触发"][key] ?? key
            }
        }

        var relatedTitle: String? {
            if self == .category("agent") { return "往来任务" }
            return self == .sessions ? "子 Agent" : nil
        }

        var searchesLocally: Bool {
            if case .adapter = self { return true }
            return false
        }
    }

    struct Conversation: Identifiable {
        let id: String
        let title: String
        let source: String?
        let preview: String?
        let date: Date?
    }

    struct Message: Identifiable {
        let id: String
        let sender: String
        let text: String
        let date: Date?
        let outgoing: Bool
        var fullTextID: String?
        var pictures: [PhoneAgentHistory.Picture] = []
    }

    struct Page<Row> {
        let rows: [Row]
        let next: String?
        let partial: Bool
        var older = true
    }

    let api: PhoneAgentAPI
    let role: Role
    let channel: Channel

    private var base: [String] { ["roles", role.id] }
    private static let sessions = ["agent", "providers", "codex", "sessions"]

    static func roles(_ api: PhoneAgentAPI) async throws -> [Role] {
        let data = try await api.perform(.init(path: ["personas"])).data()
        guard data["personas"] is [Any] else { throw RelayPhoneError.invalidResponse }
        var seen = Set<String>()
        return data.objects("personas").compactMap { item in
            guard let id = item.field("personaId"), seen.insert(id).inserted else { return nil }
            return Role(id: id, name: item.field("name") ?? id)
        }
    }

    static func channels(_ api: PhoneAgentAPI, role: Role) async throws -> [Channel] {
        let data = try await api.perform(.init(path: ["roles", role.id, "message-history-channels"])).data()
        guard let adapters = data["adapters"] as? [Any] else { throw RelayPhoneError.invalidResponse }
        var result = Channel.defaults
        var seen = Set(result)
        for item in adapters {
            guard let id = item as? String, !id.isEmpty, id != "disabled", seen.insert(.adapter(id)).inserted else { continue }
            result.append(.adapter(id))
        }
        return result
    }

    func conversations(search: String, cursor: String?, related: String?) async throws -> Page<Conversation> {
        let path: [String]
        var query: [URLQueryItem]
        let element: String, key: String, context: String, fallback: String, timestamp: String
        switch channel {
        case .sessions:
            path = Self.sessions
            query = [.init(name: "offset", value: cursor ?? "0"), .init(name: "limit", value: "30"),
                     .init(name: "query", value: search),
                     .init(name: related == nil ? "view" : "parentSessionId", value: related ?? "roots")]
            (element, key, context, fallback, timestamp) = ("items", "id", "cwd", "id", "updatedAt")
        case .category(let category):
            path = base + ["chat-history", "tasks"]
            query = [.init(name: "metadata", value: "recorded"), .init(name: "limit", value: "50"),
                     .init(name: "category", value: category),
                     .init(name: related == nil ? "query" : "peerOf", value: related ?? search)]
            (element, key, context, fallback, timestamp) = ("items", "key", "nodeName", "sessionId", "receivedAt")
        case .adapter(let adapter):
            path = base + ["message-history-conversations"]
            query = [.init(name: "adapter", value: adapter)]
            (element, key, context, fallback, timestamp) = ("conversations", "conversationKey", "instanceId", "target", "time")
        }
        if let cursor, channel != .sessions { query.append(.init(name: "cursor", value: cursor)) }
        let data = try await api.perform(.init(path: path, query: query)).data()
        guard data[element] is [Any] else { throw RelayPhoneError.invalidResponse }
        let rows = data.objects(element).compactMap { item -> Conversation? in
            guard let id = item.field(key) else { return nil }
            let source = (item["owner"] as? PhoneAgentObject)?.field(context) ?? item.field(context)
            return Conversation(id: id, title: item.field("title") ?? item.field(fallback) ?? id,
                                source: source, preview: item.field("preview"), date: Self.date(item[timestamp]))
        }
        let next: String?
        if channel == .sessions {
            next = data.number("nextOffset").flatMap { offset in
                offset > (cursor.flatMap(Int.init) ?? 0) ? String(offset) : nil
            }
        } else {
            next = data.field(channel.searchesLocally ? "nextConversationCursor" : "nextCursor")
        }
        return Page(rows: rows, next: next == cursor ? nil : next, partial: Self.partial(data))
    }

    func messages(_ key: String, cursor: String?, older: Bool, progress: Bool) async throws -> Page<Message> {
        let path: [String]
        var query: [URLQueryItem] = [.init(name: "limit", value: "50")]
        if let cursor { query.append(.init(name: "cursor", value: cursor)) }
        switch channel {
        case .sessions:
            return try await session(key, cursor: cursor, older: older, progress: progress)
        case .category(let id):
            path = base + ["chat-history"]
            query += [.init(name: "category", value: id), .init(name: "taskKey", value: key),
                      .init(name: "metadata", value: "recorded"), .init(name: "summary", value: "true")]
        case .adapter(let id):
            path = base + ["message-endpoint-timeline"]
            query += [.init(name: "adapter", value: id), .init(name: "conversationKey", value: key),
                      .init(name: "includeArchives", value: "1")]
        }
        let data = try await api.perform(.init(path: path, query: query)).data()
        guard data["entries"] is [Any] else { throw RelayPhoneError.invalidResponse }
        let rows = data.objects("entries").compactMap { item -> Message? in
            let text = item.field("text") ?? ""
            if case .adapter(let adapter) = channel {
                guard let id = item.field("id") ?? item.field("messageId") ?? item.number("sequence").map(String.init),
                      item.field("conversationKey").map({ $0 == key }) ?? true,
                      item.field("adapter").map({ $0 == adapter }) ?? true else { return nil }
                return Message(id: id, sender: item.field("sender") ?? channel.title, text: text,
                               date: Self.date(item["time"]), outgoing: item.field("direction") == "outbound")
            }
            guard let id = item.field("id") else { return nil }
            let user = item.field("targetSessionId") != nil || ["user", "aiui_user"].contains(item.field("kind") ?? "")
            return Message(id: id, sender: item.field("sourceLabel") ?? item.field("sessionTitle") ?? channel.title,
                           text: text, date: Self.date(item["receivedAt"]), outgoing: user,
                           fullTextID: item["textTruncated"] as? Bool == true ? id : nil)
        }.sorted { ($0.date ?? .distantPast) < ($1.date ?? .distantPast) }
        let next = data.field("nextCursor")
        return Page(rows: rows, next: next == cursor ? nil : next, partial: Self.partial(data))
    }

    func fullText(_ id: String) async throws -> String {
        let data = try await api.perform(.init(path: base + ["chat-history"], query: [
            .init(name: "id", value: id), .init(name: "limit", value: "1"), .init(name: "metadata", value: "recorded")
        ])).data()
        guard let value = data.objects("entries").first(where: { $0.field("id") == id })?.field("text")
        else { throw RelayPhoneError.invalidResponse }
        return value
    }

    private func session(_ id: String, cursor: String?, older: Bool, progress: Bool) async throws -> Page<Message> {
        let position = cursor.map { PhoneAgentHistory.Cursor(position: $0, older: older) }
        let data = try await api.codexHistoryPage(session: id, cursor: position, includeProgress: progress)
        guard data.field("sessionId").map({ $0 == id }) ?? true else { throw RelayPhoneError.invalidResponse }
        let page = try PhoneAgentHistory(page: data, provider: "codex", cursor: position,
                                         includeProgress: progress)
        var times = [String: Date]()
        for item in data.objects("entries") {
            if let sequence = item.number("sequence"), let record = item["record"] as? PhoneAgentObject {
                times["codex:\(sequence)"] = Self.date(record["timestamp"])
            }
        }
        let rows = page.messages.map { item in
            Message(id: item.id, sender: item.user ? "用户" : (item.progress ? "过程" : "最终回复"), text: item.text,
                    date: times[item.id], outgoing: item.user, pictures: item.pictures)
        }
        return Page(rows: rows, next: page.next?.position, partial: Self.partial(data), older: page.next?.older ?? older)
    }

    private static func partial(_ data: PhoneAgentObject) -> Bool {
        let coverage = data["coverage"] as? PhoneAgentObject
        return data["partial"] as? Bool == true || coverage?["partial"] as? Bool == true ||
            coverage?.field("indexCoverage") == "partial" || coverage?["pendingTail"] as? Bool == true
    }

    private static func date(_ value: Any?) -> Date? {
        if let number = value as? NSNumber, number.doubleValue > 0, number.doubleValue.isFinite {
            let value = number.doubleValue
            return Date(timeIntervalSince1970: value < 100_000_000_000 ? value : value / 1000)
        }
        guard let raw = value as? String else { return nil }
        return (try? Date(raw, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ??
            (try? Date(raw, strategy: .iso8601))
    }
}
