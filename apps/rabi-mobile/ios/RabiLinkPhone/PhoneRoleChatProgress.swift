import Foundation

/// Only the public progress for a verified role and its original outgoing messages reaches the chat view.
struct PhoneRoleChatProgress: Equatable {
    let items: [String]
    var running: Bool

    var fields: [String: Any] { ["items": items, "running": running] }

    private static func ledgerID(_ prompt: String, route: String) -> String? {
        var raw = prompt.replacingOccurrences(of: "\r\n", with: "\n")
        if raw.hasPrefix("# Files mentioned by the user:"), let separator = raw.range(of: "\n## My request:\n") {
            raw = String(raw[separator.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard raw.hasPrefix("## 消息源\n"), let boundary = raw.range(of: "\n\n## 消息内容\n") else { return nil }
        let header = raw[..<boundary.lowerBound].split(separator: "\n")
        func field(_ name: String) -> String? {
            let prefix = "- \(name)："
            let rows = header.filter { $0.hasPrefix(prefix) }
            guard rows.count == 1 else { return nil }
            return String(rows[0].dropFirst(prefix.count))
        }
        guard field("消息路线 ID") == route, let id = field("消息 ID"),
              !id.isEmpty, !id.contains(where: \.isWhitespace) else { return nil }
        switch field("消息端") {
        case "rolePanel" where id.hasPrefix("web-") && field("会话类型") == "role_panel": return id
        case "RabiLink", "rabilink": return "phone-" + id
        default: return nil
        }
    }

    static func load(api: PhoneAgentAPI, role: String) async throws -> [String: Self]? {
        guard !role.isEmpty else { return nil }
        let path = ["roles", role, "role-chat"]
        let details = try await api.perform(.init(path: path, query: [.init(name: "progressSource", value: "true")])).data()
        guard let source = details["progressSource"] as? PhoneAgentObject,
              let provider = source.field("provider"), provider == "codex" || provider == "dsh",
              let session = source.field("sessionId"), let route = source.field("routeId") else { return nil }
        let query: [URLQueryItem] = provider == "dsh" ? [.init(name: "maxMessages", value: "200")] : [
            .init(name: "view", value: "messages"), .init(name: "maxBytes", value: "2097152"),
            .init(name: "limit", value: "40"), .init(name: "direction", value: "older"),
            .init(name: "includeProgress", value: "1")
        ]
        let page = try await api.perform(.init(path: ["agent", "providers", provider, "sessions", session, "history"],
                                               query: query)).data()
        guard page.field("sessionId").map({ $0 == session }) ?? true else { throw RelayPhoneError.invalidResponse }
        // A legacy forward-only page is not the latest turn. Never scan the full history for an overlay.
        guard provider != "codex" || (page["includesProgress"] as? Bool == true && page.field("direction") == "older")
        else { return nil }
        let history = try PhoneAgentHistory(page: page, provider: provider, cursor: nil, host: false,
                                            includeProgress: true, roleChat: true)
        let rows = PhoneAgentHistory.Row.group(history.messages)
        var turns: [String: Self] = [:]
        for index in rows.indices.dropFirst() where !rows[index].updates.isEmpty {
            let previous = rows[index - 1].first
            guard previous.user, let id = ledgerID(previous.text, route: route) else { continue }
            turns[id] = Self(items: rows[index].updates.map(\.text), running: index == rows.count - 1)
        }
        guard !turns.isEmpty else { return [:] }
        let ledger = try await api.perform(.init(path: path, query: [.init(name: "limit", value: "64")])).data()
        guard ledger["messages"] is [Any] else { throw RelayPhoneError.invalidResponse }
        let messages = ledger.objects("messages")
        let answered = Set(messages.compactMap { $0.field("direction") == "assistant" ? $0.field("replyToMessageId") : nil })
        var results: [String: Self] = [:]
        for message in messages where message.field("direction") == "user" {
            guard let ledgerID = message.field("id"), var turn = turns[ledgerID] else { continue }
            if answered.contains(ledgerID) { turn.running = false }
            results[message.field("clientMessageId") ?? ledgerID] = turn
        }
        return results
    }
}
