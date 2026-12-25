// Compile as in README.md with tests/phone-role-chat.swift instead of tests/phone-agent.swift
// and include RabiLinkPhone/PhoneRoleChatProgress.swift. No requests leave this process.
import Foundation

@main
private enum PhoneRoleChatChecks {
    typealias Object = PhoneAgentObject
    typealias Update = PhoneRoleChatProgress

    static func read(_ page: Object, provider: String = "codex", answered: Bool = false) async throws -> [String: Update]? {
        let path = ["roles", "Role One", "role-chat"]
        let api = PhoneAgentAPI { call in
            precondition(call.body == nil)
            let data: Object
            if call.path == path && call.query == [URLQueryItem(name: "progressSource", value: "true")] {
                data = ["progressSource": ["provider": provider, "routeId": "route", "sessionId": "session"]]
            } else if call.path == path {
                precondition(call.query == [URLQueryItem(name: "limit", value: "64")])
                var ledger: [Object] = [["direction": "user", "id": "phone-task", "clientMessageId": "local"]]
                if answered { ledger.append(["direction": "assistant", "replyToMessageId": "phone-task"]) }
                data = ["messages": ledger]
            } else {
                precondition(call.path == ["agent", "providers", provider, "sessions", "session", "history"])
                if provider == "codex" {
                    precondition(call.query.contains(.init(name: "direction", value: "older")))
                    precondition(call.query.contains(.init(name: "includeProgress", value: "1")))
                } else { precondition(call.query == [URLQueryItem(name: "maxMessages", value: "200")]) }
                data = page
            }
            return PhoneAgentResponse(status: 200, body: ["code": 0, "data": data])
        }
        return try await Update.load(api: api, role: "Role One")
    }

    static func main() async throws {
        let header = "## 消息源\n- 消息端：RabiLink\n- 消息 ID：task\n- 消息路线 ID：route\n\n## 消息内容\n测试"
        func codex(_ n: Int, _ role: String, _ text: String, _ recipient: String = "all") -> Object {
            let payload: Object = ["type": "message", "role": role, "phase": "commentary", "content": text, "recipient": recipient]
            return ["sequence": n, "record": ["type": "response_item", "payload": payload] as Object]
        }
        func page(_ prompt: String, direction: String = "older") -> Object {
            ["direction": direction, "includesProgress": true, "entries": [
                codex(1, "user", prompt), codex(2, "assistant", "检查"), codex(3, "assistant", "工具", "tool"),
                codex(4, "assistant", "完成")]]
        }
        let latest = try await read(page(header))
        precondition(latest == ["local": Update(items: ["检查", "完成"], running: true)])
        let finished = try await read(page(header), answered: true)
        precondition(finished?["local"]?.running == false)
        var ended = page(header)
        let endRecord: Object = ["type": "event_msg", "payload": ["type": "task_complete"]]
        ended["entries"] = (ended["entries"] as! [Object]) + [["sequence": 5, "record": endRecord]]
        let emptyCompletion = try await read(ended)
        precondition(emptyCompletion?["local"]?.running == false)
        let wrong = try await read(page(header.replacingOccurrences(of: "route", with: "other")))
        precondition(wrong == [:])
        let legacy = try await read(page(header, direction: "newer"))
        precondition(legacy == nil)
        var stale = page(header)
        stale["sessionId"] = "different"
        do { _ = try await read(stale); fatalError("Accepted a different session") }
        catch RelayPhoneError.invalidResponse {}

        func event(_ seq: Int, _ type: String, _ data: Object) -> Object {
            ["event": ["seq": seq, "type": type, "data": data] as Object]
        }
        let user = event(1, "user/message", ["turn": 1, "source": ["kind": "user"], "content": header])
        let progress = event(2, "assistant/message", ["turn": 1, "message": ["content": "处理中"]])
        let end = event(3, "turn/end", ["turn": 1])
        let dsh = try await read(["records": [user, progress, end]], provider: "dsh")
        precondition(dsh == ["local": Update(items: ["处理中"], running: false)])
        let unrelated = try await read(["records": [user, event(2, "agent/inbox/spliced", [:]),
            event(3, "assistant/message", ["turn": 2, "message": ["content": "另一条消息"]])]], provider: "dsh")
        precondition(unrelated == [:])
        print("PASS role progress: identity, public updates, reply boundary, legacy, Codex and DSH")
    }
}
