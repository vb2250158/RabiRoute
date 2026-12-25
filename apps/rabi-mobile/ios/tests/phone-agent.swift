// Compile with -D PHONE_AGENT_CONTRACT_TEST as described in ../README.md.
// All responses are local fixtures. No live credentials, network traffic or PC writes.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private let sourceID = String(repeating: "a", count: 32)
private let threadID = "task/100% +?&中文"
private let caller = "webchat-" + String(repeating: "b", count: 32)

private func expectFailure(_ test: () throws -> Void) {
    do { try test(); fatalError("The invalid input was accepted") }
    catch {}
}

private func owner(_ name: String = "codex", host: Bool = true) -> PhoneAgentObject {
    ["sourceId": sourceID, "instanceId": "instance", "agentId": host ? "local:\(name)" : "bound:example",
     "host": host, "provider": name, "state": "ready", "label": "Local", "hasMore": true,
     "items": [["id": threadID, "rootSession": true, "title": "Inbox", "cwd": "X:\\Test\\Demo",
                "updatedAt": "2026-12-24T02:03:04.123Z", "state": "idle"]]]
}

private func target(_ name: String = "codex", host: Bool = true) throws -> PhoneAgentThread {
    try PhoneAgentDirectory(overview: ["sources": [owner(name, host: host)], "ready": true]).rows[0]
}

private struct Fixture {
    let response: PhoneAgentResponse?
    let path: [String]
}

private final class Calls {
    var calls: [PhoneAgentCall] = []
    var responses: [Fixture] = []
    var api: PhoneAgentAPI {
        PhoneAgentAPI { [self] call in
            precondition(!responses.isEmpty, "Unexpected request")
            let expected = responses.removeFirst()
            precondition(call.path == expected.path, "Request order changed")
            calls.append(call)
            guard let response = expected.response else { throw URLError(.timedOut) }
            return response
        }
    }

    func queue(_ path: [String], _ body: PhoneAgentObject? = nil, status: Int = 200) {
        responses.append(Fixture(response: body.map { PhoneAgentResponse(status: status, body: $0) }, path: path))
    }
}

@main
private enum PhoneAgentChecks {
    static func main() async throws {
        try login()
        try requests()
        try await sessions()
        try await directory()
        try await history()
        try await pictures()
        try await incrementalHistory()
        markdown()
        try await progress()
        try await tools()
        try await usage()
        try await sending()
        print("PASS: scoped JSON, directory, paginated and incremental history, pictures, Markdown, progress, setup, creation, usage and durable receipts")
    }

    static func login() throws {
        let custom = "https://relay.invalid/mobile"
        precondition(PhoneLogin.addressForLogin(nil) == "https://rabiroute.cottongame.com")
        precondition(PhoneLogin.addressForLogin("  ") == PhoneLogin.officialAddress)
        precondition(PhoneLogin.addressForLogin(custom) == custom)
        let login = PhoneLogin(address: custom, token: "local-fixture", accountId: "owner", appId: "app", username: "demo")
        let restored = try JSONDecoder().decode(PhoneLogin.self, from: JSONEncoder().encode(login))
        precondition(restored.matches(custom))
        precondition(!restored.matches(nil) && !restored.matches(PhoneLogin.officialAddress))
        let request = try PhoneRelayEndpoint.accountApplications(address: custom, username: "demo", password: "fixture")
        precondition(request.url?.absoluteString == custom + "/manage/api/state?integration=1")
        precondition(request.value(forHTTPHeaderField: "x-rabilink-token") == nil)
        expectFailure { _ = try PhoneRelayEndpoint.accountApplications(address: "http://relay.invalid", username: "demo", password: "fixture") }
        let directory = PhoneDirectory(code: 0, app: .init(id: "app", ownerAccountId: "owner"), workers: [])
        _ = try directory.verifiedApplication(appId: nil, accountId: nil)
        _ = try directory.verifiedApplication(appId: login.appId, accountId: login.accountId)
        expectFailure { _ = try directory.verifiedApplication(appId: "other", accountId: login.accountId) }
        expectFailure { _ = try directory.verifiedApplication(appId: login.appId, accountId: "other") }
        expectFailure { _ = try PhoneDirectory(code: 0, app: nil, workers: []).verifiedApplication(appId: nil, accountId: nil) }
    }

    static func requests() throws {
        let origin = URL(string: "https://relay.invalid:8443/api/rabilink/mobile/web-session")!
        let path = "/mobile-settings/" + String(repeating: "c", count: 22) + "/"
        let session = try PhoneAgentWebSession(origin: origin, path: path, secret: String(repeating: "s", count: 43))
        let history = PhoneAgentCall(path: ["agent", "providers", "codex", "sessions", threadID, "history"],
                                     query: [.init(name: "cursor", value: "x+y =&#")])
        let read = try history.request(in: session)
        let address = read.url!.absoluteString
        precondition(read.httpMethod == "GET" && read.httpBody == nil && !read.httpShouldHandleCookies)
        precondition(address.hasPrefix("https://relay.invalid:8443" + path + "api/agent/providers/codex/sessions/task%2F100%25"))
        precondition(!address.contains("#") && !address.contains(session.cookie.value))
        precondition(address.contains("/history?cursor=x%2By%20%3D%26%23"))
        precondition(read.value(forHTTPHeaderField: "Cookie") == session.cookie.name + "=" + session.cookie.value)
        precondition(read.value(forHTTPHeaderField: "x-rabilink-token") == nil)
        let write = try PhoneAgentCall(path: ["agent", "webchat"], body: ["deliveryId": caller], idempotencyKey: caller)
            .request(in: session)
        precondition(write.httpMethod == "POST" && write.value(forHTTPHeaderField: "Origin") == "https://relay.invalid:8443")
        precondition(write.value(forHTTPHeaderField: "Idempotency-Key") == caller)
        precondition(write.value(forHTTPHeaderField: "Accept") == "application/json")
        let payload = try JSONSerialization.jsonObject(with: write.httpBody!) as? PhoneAgentObject
        precondition(payload?.field("deliveryId") == caller)
        for component in ["", ".", ".."] {
            expectFailure { _ = try PhoneAgentCall(path: ["agent", component]).request(in: session) }
        }
        precondition(!session.includes(URL(string: "https://other.invalid:8443" + path + "api/agent")!))
        precondition(!session.includes(URL(string: "https://relay.invalid:8443/other/api/agent")!))
        expectFailure { _ = try PhoneAgentResponse(status: 200, body: ["code": 0, "uncertain": true]).checked() }
    }

    @MainActor
    static func sessions() async throws {
        let origin = URL(string: "https://relay.invalid:8443/api/rabilink/mobile/web-session")!
        let credentials = PhoneAgentCredential()
        var opened = 0
        @MainActor func open() async throws -> PhoneAgentWebSession {
            opened += 1
            let path = "/mobile-settings/" + String(repeating: opened == 1 ? "a" : "b", count: 22) + "/"
            try await Task.sleep(for: .milliseconds(5))
            return try PhoneAgentWebSession(origin: origin, path: path, secret: String(repeating: "s", count: 43))
        }
        let directory = Task { @MainActor in try await credentials.session(open: open) }
        let tools = Task { @MainActor in try await credentials.session(open: open) }
        let (first, second) = try await (directory.value, tools.value)
        precondition(first.url == second.url && opened == 1)
        credentials.invalidate(first)
        let newer = try await credentials.session(open: open)
        credentials.invalidate(second)
        let reused = try await credentials.session(open: open)
        precondition(opened == 2 && first.url != newer.url && newer.url == reused.url)
        let isolated = PhoneAgentCredential()
        do { _ = try await isolated.session { throw URLError(.timedOut) }; fatalError("Unexpected credential") } catch {}
        _ = try await isolated.session(open: open)
        precondition(opened == 3)
    }

    static func directory() async throws {
        var source = owner()
        var rows = source.objects("items")
        rows += [["id": "child", "rootSession": false], ["id": "archived", "archived": true, "rootSession": true],
                 ["id": "other-host", "deviceId": "other", "rootSession": true],
                 ["id": "running", "title": "running", "state": "running", "rootSession": true]]
        source["items"] = rows
        var peer = owner()
        peer["deviceId"] = "other"
        let calls = Calls()
        let path = ["agent", "thread-directory"]
        calls.queue(path, ["code": 0, "data": ["sources": [source, peer], "ready": true]])
        let list = try await calls.api.overview()
        precondition(list.rows.map(\.thread) == ["running", threadID] && list.next == 0)
        precondition(list.rows.first?.title == "未命名会话" && list.rows.last?.workspace == "Demo")
        precondition(list.rows.last?.updated != nil)
        precondition(calls.calls.first?.query.map(\.value) == ["local", "overview", "30"])
        let page: PhoneAgentObject = ["sources": [source], "nextOffset": 100,
            "threads": [["id": "older", "sourceId": sourceID, "instanceId": "instance", "provider": "codex", "rootSession": true],
                        ["id": "wrong", "sourceId": sourceID, "instanceId": "other", "provider": "codex", "rootSession": true]]]
        calls.queue(path, ["code": 0, "data": page])
        let additional = try await calls.api.more(list)
        precondition(additional.rows.count == 3 && additional.rows.contains { $0.thread == "older" } && additional.next == 100)
        var ambiguous = source
        ambiguous["sourceId"] = String(repeating: "b", count: 32)
        let duplicate = try PhoneAgentDirectory(overview: ["sources": [source, ambiguous]])
        precondition(duplicate.rows.isEmpty)
        expectFailure { _ = try list.appending(page, offset: 101) }
        precondition(calls.responses.isEmpty && calls.calls.count == 2)
    }

    static func history() async throws {
        let selected = try target()
        let calls = Calls()
        let path = ["agent", "providers", "codex", "sessions", threadID, "history"]
        let wrapped = "## 消息源\n- 消息端：WebChat\n- 会话类型：agent_session\n- 消息 ID：\(caller)\n\n## 消息内容\nhello\n\n[相关上下文]\nhidden"
        func row(_ sequence: Int, _ role: String, _ message: String, phase: String = "final_answer",
                 recipient: String = "all") -> PhoneAgentObject {
            ["sequence": sequence, "record": ["type": "response_item",
                "payload": ["type": "message", "role": role, "phase": phase, "recipient": recipient,
                            "content": [["type": "text", "text": message]]]]]
        }
        let events: [PhoneAgentObject] = [
            row(1, "user", "# AGENTS.md instructions for X\n<INSTRUCTIONS>\n</INSTRUCTIONS>\n</environment_context>"),
            row(2, "system", "hidden"), row(3, "user", wrapped), row(4, "assistant", "hidden", phase: "commentary"),
            row(5, "assistant", "hidden", recipient: "tool"), row(6, "assistant", "reply"),
            ["sequence": 7, "record": ["type": "event_msg",
                "payload": ["type": "task_complete", "last_agent_message": "reply"]]]
        ]
        let page: PhoneAgentObject = ["entries": events, "sessionId": threadID, "nextCursor": "a+b", "direction": "older"]
        calls.queue(path, ["code": 0, "data": page])
        let recent = try await calls.api.history(selected)
        precondition(recent.messages.map(\.text) == ["hello", "reply"] && recent.messages[0].id == caller)
        precondition(calls.calls.count == 1 && calls.calls[0].query.contains(.init(name: "direction", value: "older")))
        var timeline = PhoneAgentHistory.Timeline()
        timeline.addSent(caller, text: "hello")
        timeline.accept(recent, cursor: nil)
        precondition(timeline.messages.count == 2 && timeline.next?.position == "a+b")
        let earlier = try PhoneAgentHistory(page: ["entries": [row(-2, "user", "repeat"), row(-1, "user", "repeat")]],
                                             provider: "codex", cursor: recent.next)
        timeline.accept(earlier, cursor: recent.next)
        precondition(timeline.messages.map(\.text) == ["repeat", "repeat", "hello", "reply"])
        timeline.accept(recent, cursor: nil)
        precondition(timeline.messages.map(\.text) == ["repeat", "repeat", "hello", "reply"])
        expectFailure { _ = try PhoneAgentHistory(page: page, provider: "codex", cursor: recent.next) }
        calls.queue(path, ["code": 0, "data": ["entries": events, "sessionId": "foreign"]])
        do { _ = try await calls.api.history(selected); fatalError("Foreign session accepted") } catch {}
        calls.queue(path, ["code": 400], status: 400)
        calls.queue(path, ["code": 0, "data": ["entries": events, "nextCursor": "later"]])
        let olderOwner = try await calls.api.history(selected)
        precondition(olderOwner.next?.older == false && calls.calls.count == 4)
        let header = "# Files mentioned by the user:\r\n## 📷: C:\\Example\\图.png\r\n"
        let image = "<image name=[Image #1] path=\"C:\\Example\\图.png\">\n[图片]\n</image>"
        let unknown = "<image name=[Image #2] path=\"/other\">\n</image>"
        let prompt = try PhoneAgentHistory(page: ["entries": [
            row(1, "user", header + "## My request:\r\nlook\n" + image + "\n" + unknown),
            row(2, "user", header + "Image attachment: true\n## My request:\nsee"),
            row(3, "user", "# Files mentioned by the user:\nplain example\n## My request:\ntext")
        ]], provider: "codex", cursor: nil)
        precondition(prompt.messages.map(\.text) == ["look\n[图片]\n" + unknown, "see\n[图片]",
            "# Files mentioned by the user:\nplain example\n## My request:\ntext"])

        let end: PhoneAgentObject = ["event": ["type": "turn/end", "seq": 12,
                                               "data": ["turn": 50, "reason": ["kind": "completed"]]]]
        let reply: PhoneAgentObject = ["event": ["type": "assistant/message", "seq": 11,
                                                 "data": ["turn": 50, "message": ["content": "DSH"]]]]
        let dsh = try PhoneAgentHistory(page: ["records": [end], "hasMore": true], provider: "dsh", cursor: nil)
        let olderDSH = try PhoneAgentHistory(page: ["records": [reply]], provider: "dsh", cursor: dsh.next)
        precondition(olderDSH.messages.first?.text == "DSH" && dsh.next?.position == "12")
        let bound = try target("workbuddy", host: false)
        calls.queue(["agent", "threads"], ["code": 0, "history": ["entries": [], "sessionId": threadID]])
        _ = try await calls.api.history(bound)
        let last = calls.calls.last?.body
        precondition(last?.field("action") == "read" && (last?["instanceBinding"] as? PhoneAgentObject)?.field("agentId") == "bound:example")
        precondition(calls.responses.isEmpty)
    }

    static func pictures() async throws {
        let selected = try target()
        let calls = Calls()
        let path = ["agent", "providers", "codex", "sessions", threadID, "history"]
        let image: PhoneAgentObject = ["id": "test+/%=&", "name": "clip.png", "mimeType": "image/png"]
        let missing: PhoneAgentObject = ["mimeType": "image/png"]
        func row(_ n: Int, _ text: String, _ images: [PhoneAgentObject], phase: String? = nil) -> PhoneAgentObject {
            ["sequence": n, "images": images, "record": ["type": "response_item", "payload":
                ["type": "message", "role": phase == nil ? "user" : "assistant",
                 "phase": phase ?? "", "content": [["type": "text", "text": text]]]]]
        }
        let mirror: PhoneAgentObject = ["sequence": 2, "images": [missing], "record": ["type": "event_msg",
            "payload": ["type": "user_message", "message": "caption"]]]
        let caption = row(3, "caption", [image])
        let page: PhoneAgentObject = ["includesProgress": true, "entries": [
            row(1, "", [image, missing]), mirror, caption, row(4, "start", [], phase: "commentary"),
            row(5, "", [image], phase: "commentary"), row(6, "", [missing], phase: "commentary"),
            row(7, "hidden", [image], phase: "analysis"), row(8, "done", [], phase: "final_answer")
        ]]
        let plain = try PhoneAgentHistory(page: page, provider: "codex", cursor: nil)
        precondition(plain.messages.map(\.text) == ["", "caption", "done"])
        precondition(plain.messages[0].pictures.map(\.token) == ["test+/%=&", nil])
        precondition(plain.messages[1].pictures.first?.name == "clip.png")
        let included = try PhoneAgentHistory(page: page, provider: "codex", cursor: nil, includeProgress: true)
        let rows = PhoneAgentHistory.Row.group(included.messages)
        precondition(rows.count == 5 && rows[2].updates.map(\.text) == ["start"])
        precondition(rows[3].updates.flatMap(\.pictures).count == 2)
        let unsupported = try PhoneAgentHistory(page: page, provider: "codex", cursor: nil, host: false)
        precondition(unsupported.messages.map(\.text) == ["caption", "done"] && unsupported.messages.allSatisfy { $0.pictures.isEmpty })
        let picture = plain.messages[0].pictures[0]
        calls.queue(path, ["code": 0, "data": ["image": "data:image/png;base64,iVBORw=="]])
        let bytes = try await calls.api.historyImage(picture, in: selected)
        precondition(bytes == Data([0x89, 0x50, 0x4e, 0x47]))
        precondition(calls.calls[0].query == [.init(name: "image", value: "test+/%=&")] && calls.calls[0].body == nil)
        do { _ = try await calls.api.historyImage(plain.messages[0].pictures[1], in: selected); fatalError() }
        catch RelayPhoneError.attachmentUnavailable {}
        let bound = try target(host: false)
        do { _ = try await calls.api.historyImage(picture, in: bound); fatalError() }
        catch RelayPhoneError.attachmentUnavailable {}
        for invalid in ["file:///image.png", "https://example.invalid/asset", "data:text/html;base64,QQ==", "data:image/png;base64,?"] {
            calls.queue(path, ["code": 0, "data": ["image": invalid]])
            do { _ = try await calls.api.historyImage(picture, in: selected); fatalError() }
            catch RelayPhoneError.invalidResponse {}
        }
        precondition(calls.calls.count == 5 && calls.responses.isEmpty)

        var timeline = PhoneAgentHistory.Timeline()
        var old = mirror
        old["sequence"] = 4
        let recent = try PhoneAgentHistory(page: ["entries": [old], "direction": "older", "nextCursor": "old"],
                                           provider: "codex", cursor: nil)
        let previous = try PhoneAgentHistory(page: ["entries": [caption], "direction": "older"],
                                             provider: "codex", cursor: recent.next)
        timeline.accept(recent, cursor: nil)
        timeline.accept(previous, cursor: recent.next)
        precondition(timeline.messages.count == 1 && timeline.messages[0].pictures[0].token == picture.token)
    }

    static func incrementalHistory() async throws {
        let selected = try target()
        let path = ["agent", "providers", "codex", "sessions", threadID, "history"]
        func page(_ numbers: [Int], _ cursor: String) -> PhoneAgentObject {
            let entries: [PhoneAgentObject] = numbers.map { n in
                ["sequence": n, "record": ["type": "event_msg",
                    "payload": ["type": "user_message", "message": String(n)]]]
            }
            return ["entries": entries, "direction": "older", "nextCursor": cursor]
        }
        let calls = Calls()
        var timeline = PhoneAgentHistory.Timeline()
        precondition(!timeline.canReadTail(selected, progress: false))
        calls.queue(path, ["code": 0, "data": page([2, 3], "second")])
        let recent = try await calls.api.history(selected)
        timeline.accept(recent, cursor: nil)
        let older = try PhoneAgentHistory(page: page([1], "scrollback"), provider: "codex", cursor: recent.next)
        timeline.accept(older, cursor: recent.next)
        precondition(timeline.canReadTail(selected, progress: false) && !timeline.canReadTail(selected, progress: true))
        calls.queue(path, ["code": 0, "data": page([3, 4], "short")])
        let tail = try await calls.api.history(selected, recentOnly: true)
        precondition(calls.calls[0].query.contains(.init(name: "limit", value: "40")))
        precondition(calls.calls[1].query.contains(.init(name: "limit", value: "6")))
        precondition(timeline.acceptTail(tail) && timeline.acceptTail(tail))
        precondition(timeline.messages.map(\.text) == ["1", "2", "3", "4"] && timeline.next?.position == "scrollback")
        let gap = try PhoneAgentHistory(page: page([100], "burst"), provider: "codex", cursor: nil)
        precondition(!timeline.acceptTail(gap) && timeline.messages.last?.text == "4")
        let full = try PhoneAgentHistory(page: page([90, 100], "before90"), provider: "codex", cursor: nil)
        timeline.accept(full, cursor: nil)
        precondition(timeline.messages.map(\.text) == ["90", "100"] && timeline.next?.position == "before90")
        var legacy = page([1], "after1")
        legacy.removeValue(forKey: "direction")
        let forward = try PhoneAgentHistory(page: legacy, provider: "codex", cursor: nil)
        precondition(!timeline.acceptTail(forward))
        timeline.accept(forward, cursor: nil)
        precondition(!timeline.canReadTail(selected, progress: false))
        let dsh = try target("dsh")
        for progress in [false, true] {
            calls.queue(["agent", "providers", "dsh", "sessions", threadID, "history"], ["code": 0, "data": ["records": []]])
            _ = try await calls.api.history(dsh, includeProgress: progress, recentOnly: true)
            precondition(calls.calls.last?.query == [.init(name: "maxMessages", value: progress ? "12" : "4")])
        }
        precondition(calls.responses.isEmpty)
    }

    static func usage() async throws {
        let end = try Date("2026-12-24T17:00:00Z", strategy: .iso8601)
        let period = PhoneAgentUsage.Period(days: 7, end: end, zone: TimeZone(identifier: "Asia/Shanghai")!)
        precondition(period.first == "2026-12-19" && period.last == "2026-12-25")
        let data: PhoneAgentObject = ["rows": [
            ["day": "2026-12-19", "agent": "a", "input": 10, "output": 2, "cached": 9],
            ["day": "2026-12-25", "agent": "a", "input": 3, "output": 4],
            ["day": "2026-12-26", "agent": "b", "input": 100, "output": 5],
            ["day": "2026-12-25", "agent": "c", "input": "oops", "output": 0]],
            "sources": [["state": "partial"]]]
        let calls = Calls()
        calls.queue(["agent-usage", "snapshot"], ["code": 0, "data": data])
        let value = try await calls.api.usage(period)
        precondition(value.input == 13 && value.output == 6 && value.partial && value.byAgent == ["a": 19])
        precondition(calls.calls[0].query.map(\.value) == [period.first, period.last, "Asia/Shanghai"])
        let indexed = try PhoneAgentUsage(["state": "collecting", "indexedAt": "recent", "rows": []], period: period)
        let waiting = try PhoneAgentUsage(["state": "collecting", "rows": []], period: period)
        precondition(indexed.hasReport && !waiting.hasReport)
        var recent = PhoneAgentUsage.Recent()
        recent.remember(waiting, now: end)
        precondition(recent.value(for: period, now: end) == nil)
        recent.remember(value, now: end)
        let tomorrow = PhoneAgentUsage.Period(days: 7, end: end.addingTimeInterval(86_400), zone: TimeZone(identifier: period.zone)!)
        let otherZone = PhoneAgentUsage.Period(days: 7, end: end, zone: TimeZone(identifier: "Asia/Tokyo")!)
        precondition(recent.value(for: period, now: end.addingTimeInterval(29))?.input == 13)
        precondition(recent.value(for: period, now: end.addingTimeInterval(30)) == nil)
        precondition(recent.value(for: tomorrow, now: end) == nil && recent.value(for: otherZone, now: end) == nil)
        precondition(PhoneAgentUsage.Recent().value(for: period, now: end) == nil)
    }

    static func markdown() {
        let source = "# Heading\r\n\r\n正文 **粗体**\n下一行\n- [x] done\n1. ordered\n> quote\n> next\n~~~swift\n  # code\n~~~\n---"
        precondition(PhoneMarkdown.blocks(source) == [.heading(1, "Heading"), .paragraph("正文 **粗体**\n下一行"),
            .item("☑", "done"), .item("1.", "ordered"), .quote("quote\nnext"), .code("  # code"), .divider])
        let table = "| Plan | Count |\n| :--- | ---: |\n| Alpha | 2 |\n| Beta | 1 |"
        precondition(PhoneMarkdown.blocks(table) == [.table([["Plan", "Count"], ["Alpha", "2"], ["Beta", "1"]])])
        let fence = String(repeating: "\u{60}", count: 3)
        precondition(PhoneMarkdown.blocks(fence + "log\nraw **text**") == [.code("raw **text**")])
        let long = String(repeating: "本", count: 50_000)
        precondition(PhoneMarkdown.blocks(long) == [.literal(long)])
        let deep = String(repeating: "- item\n", count: 520)
        precondition(PhoneMarkdown.blocks(deep) == [.literal(deep)])
        precondition(PhoneMarkdown.webLink(URL(string: "https://example.invalid/docs?q=role")!))
        for link in ["file:///example", "javascript:void(0)", "data:text/html,hello",
                     "https://user@example.invalid/path", "/relative/link", "custom://launch"] {
            precondition(!PhoneMarkdown.webLink(URL(string: link)!))
        }
    }

    static func progress() async throws {
        let calls = Calls()
        let selected = try target()
        let path = ["agent", "providers", "codex", "sessions", threadID, "history"]
        func entry(_ id: Int, _ text: String, phase: String = "commentary", recipient: String = "all") -> PhoneAgentObject {
            ["sequence": id, "record": ["type": "response_item", "payload":
                ["type": "message", "role": "assistant", "recipient": recipient, "phase": phase, "content": text]]]
        }
        let page: PhoneAgentObject = ["includesProgress": true, "entries": [
            entry(1, "## Start"), entry(2, "private tool", recipient: "tool"),
            entry(3, "private", phase: "analysis"), entry(4, "* working"), entry(5, "**done**", phase: "final_answer"),
            ["sequence": 6, "record": ["type": "event_msg", "payload": ["type": "task_complete",
                "last_agent_message": "**done**"]]]
        ]]
        let plain = try PhoneAgentHistory(page: page, provider: "codex", cursor: nil)
        precondition(plain.messages.map(\.text) == ["**done**"])
        calls.queue(path, ["code": 0, "data": page])
        let events = try await calls.api.history(selected, includeProgress: true)
        precondition(calls.calls.last?.query.contains(.init(name: "includeProgress", value: "1")) == true)
        var timeline = PhoneAgentHistory.Timeline()
        timeline.accept(events, cursor: nil)
        precondition(timeline.rows.count == 2 && timeline.rows[0].updates.map(\.text) == ["## Start", "* working"])
        precondition(timeline.rows[1].first.text == "**done**" && timeline.rows[1].updates.isEmpty)
        let before = try PhoneAgentHistory(page: ["entries": [entry(0, "first")], "includesProgress": true],
                                           provider: "codex", cursor: nil, includeProgress: true)
        timeline.accept(before, cursor: .init(position: "older", older: true))
        timeline.accept(events, cursor: nil)
        precondition(timeline.rows.first?.updates.map(\.text) == ["first", "## Start", "* working"])
        calls.queue(path, ["code": 400], status: 400)
        calls.queue(path, ["code": 0, "data": ["entries": [entry(1, "not negotiated")]]])
        let legacy = try await calls.api.history(selected, includeProgress: true)
        precondition(legacy.messages.isEmpty && calls.calls.count == 3 && calls.responses.isEmpty)
        precondition(!calls.calls[2].query.contains(where: { $0.name == "includeProgress" }))
        precondition(calls.calls[2].query.contains(.init(name: "direction", value: "older")))
        func reply(_ id: Int, _ text: String, recipient: String = "all") -> PhoneAgentObject {
            ["event": ["seq": id, "type": "assistant/message", "data": ["turn": 5,
                "message": ["role": "assistant", "recipient": recipient, "content": text]]]]
        }
        let end: PhoneAgentObject = ["event": ["seq": 5, "type": "turn/end",
                                    "data": ["turn": 5, "reason": ["kind": "completed"]]]]
        let dsh = try PhoneAgentHistory(page: ["records": [end, reply(4, "private", recipient: "tool"), reply(3, "final"),
            reply(2, "**second**"), reply(1, "first")]], provider: "dsh", cursor: nil, includeProgress: true)
        let groups = PhoneAgentHistory.Row.group(dsh.messages)
        precondition(groups.count == 2 && groups.first?.updates.map(\.text) == ["first", "**second**"])
        precondition(groups.last?.first.text == "final" && groups.last?.first.progress == false)
    }

    static func tools() async throws {
        let directory = try PhoneAgentDirectory(overview: ["sources": [owner()], "ready": true])
        let client = directory.clients[0]
        precondition(client.canCreate && !client.sendsOnCreation && client.workspaces.count == 1)
        let calls = Calls()
        let setup = ["agent-adapters", "setup"]
        calls.queue(setup, ["code": 0, "data": ["presenceVersion": 1, "agents": [
            "codex": ["installed": true, "hooks": ["state": "ready"], "mcp": ["state": "missing"]],
            "deviceAgent": ["installed": true], "other": ["installed": false]]]])
        let list = try await calls.api.installations(clients: directory.clients, cached: true)
        precondition(list.count == 1 && list.first?.label == client.label && list.first?.hooks == "已安装")
        precondition(calls.calls.count == 1 && calls.calls[0].query == [.init(name: "cached", value: "1")])
        let invalid = PhoneAgentClient(source: PhoneAgentSource(owner("dsh", host: false))!, label: "remote", workspaces: [])
        expectFailure { _ = try PhoneAgentCreation(client: invalid, title: "demo", workspace: nil, prompt: "") }
        expectFailure { _ = try PhoneAgentCreation(client: client, title: "demo", workspace: "/not-listed", prompt: "") }
        expectFailure { _ = try PhoneAgentCreation(client: client, title: "demo", workspace: nil, prompt: "not allowed") }
        let start = try PhoneAgentCreation(client: client, title: "Demo", workspace: client.workspaces[0], prompt: "")
        let req = start.call(id: "mobile-fixture")
        precondition(req.body?["prompt"] == nil && req.body?.field("cwd") == client.workspaces[0])
        precondition(req.idempotencyKey == req.body?.field("deliveryId"))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("new-thread-fixture-\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let create = ["agent", "threads"]
        let store = PhoneAgentCreationStore()
        calls.queue(create)
        guard case .pending = try await store.submit(start, api: calls.api, at: url) else { fatalError("lost response") }
        let recovered = PhoneAgentCreationStore()
        guard case .pending = try await recovered.submit(start, api: calls.api, at: url) else { fatalError("replay") }
        precondition(calls.calls.count == 2)
        try await recovered.acknowledgeReview(at: url)
        calls.queue(create, ["code": 0, "action": "create", "resolution": "created", "agentAdapter": "dsh",
                             "thread": ["id": threadID]], status: 201)
        guard case .pending = try await recovered.submit(start, api: calls.api, at: url) else { fatalError("foreign") }
        try await recovered.acknowledgeReview(at: url)
        calls.queue(create, ["code": 0, "action": "create", "resolution": "created", "agentAdapter": "codex",
                             "thread": ["id": "new-thread", "title": "Demo"]], status: 201)
        guard case .created(let opened) = try await recovered.submit(start, api: calls.api, at: url) else { fatalError("created") }
        var updated = directory
        updated.includeCreated(opened)
        precondition(opened.thread == "new-thread" && updated.rows.count == 2 && !FileManager.default.fileExists(atPath: url.path))
        let combined = PhoneAgentClient(source: PhoneAgentSource(owner("workbuddy"))!, label: "WorkBuddy", workspaces: [])
        expectFailure { _ = try PhoneAgentCreation(client: combined, title: "demo", workspace: nil, prompt: "") }
        let job = try PhoneAgentCreation(client: combined, title: "demo", workspace: nil, prompt: "first")
        precondition(job.call(id: "mobile-test").body?.field("prompt") == "first")
        precondition(calls.responses.isEmpty && calls.calls.filter { $0.path == ["agent", "webchat"] }.isEmpty)
    }

    static func sending() async throws {
        let selected = try target()
        let message = PhoneAgentMessage(text: "synthetic")
        let calls = Calls()
        let send = ["agent", "webchat"]
        let lookup = ["agent", "deliveries", "caller", caller]
        let sent: PhoneAgentObject = ["code": 0, "status": "delivered", "delivery": ["targetThreadId": selected.thread]]
        let missing: PhoneAgentObject = ["errorCode": "DELIVERY_NOT_RESERVED", "canSubmitSameIntent": true]
        let receipt: PhoneAgentObject = ["code": 0, "data": ["state": "committed", "deliveryId": "abc",
            "receipt": ["accepted": true, "endpoint": ["sessionId": selected.thread, "provider": "codex"]]]]
        calls.queue(send)
        calls.queue(lookup, missing, status: 404)
        let first = await calls.api.send(message, to: selected, id: caller)
        precondition(first == .pending && calls.calls.count == 2)
        calls.queue(lookup, ["code": 0, "data": ["state": "dispatching", "deliveryId": "abc"]])
        calls.queue(["agent", "deliveries", "abc", "reconcile"], ["code": 0])
        calls.queue(lookup, receipt)
        let verified = await calls.api.receipt(for: selected, id: caller, manual: true)
        precondition(verified == .sent && calls.calls.filter { $0.path == send }.count == 1)
        calls.queue(send, ["code": 0, "status": "delivered", "delivery": ["targetThreadId": "foreign"]])
        let foreign = await calls.api.send(message, to: selected, id: caller)
        precondition(foreign == .pending)
        let failed: PhoneAgentObject = ["status": "failed", "delivery": [
            "targetThreadId": selected.thread, "status": "prepared", "retryable": true
        ], "error": ["code": "DELIVERY_NOT_SENT", "commitState": "not_started"]]
        calls.queue(send, failed, status: 503)
        let refused = await calls.api.send(message, to: selected, id: caller)
        guard case .notSent = refused else { fatalError("Confirmed non-delivery was not recognized") }
        for (status, body) in [(202, sent), (400, ["error": ["commitState": "committed"]]),
                               (403, ["commitState": "unknown"]), (404, ["uncertain": true])] {
            calls.queue(send, body, status: status)
            calls.queue(lookup, missing, status: 404)
            let unconfirmed = await calls.api.send(message, to: selected, id: caller)
            precondition(unconfirmed == .pending && calls.calls.last?.path == lookup)
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("ios-agent-fixture-\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let store = PhoneAgentOutbox()
        calls.queue(send, [:], status: 400)
        let retryable = try await store.submit(message, signature: "same", to: selected, at: url, api: calls.api)
        precondition(retryable.record.retryable)
        let id = retryable.record.id
        calls.queue(send, sent)
        let done = try await store.submit(message, signature: "same", to: selected, at: url, api: calls.api)
        precondition(done.receipt == .sent && done.record.id == id && !FileManager.default.fileExists(atPath: url.path))
        calls.queue(send, ["code": 0, "status": "delivered", "delivery": ["targetThreadId": "unknown"]])
        let pending = try await store.submit(message, signature: "new", to: selected, at: url, api: calls.api)
        let reopened = PhoneAgentOutbox()
        let blocked = try await reopened.submit(message, signature: "new", to: selected, at: url, api: calls.api)
        precondition(blocked.receipt == .pending && blocked.record.id == pending.record.id)
        let matched = try await reopened.check(selected, at: url, manual: false, history: [pending.record.id], api: calls.api)
        precondition(matched?.receipt == .sent && calls.responses.isEmpty)
    }
}
