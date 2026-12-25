import Foundation

extension PhoneAgentAPI {
    /// Read one visible page. Adapters with a forward-only cursor advance on request.
    func history(_ target: PhoneAgentThread, cursor: PhoneAgentHistory.Cursor? = nil,
                 includeProgress: Bool = false, recentOnly: Bool = false) async throws -> PhoneAgentHistory {
        let source = target.source
        let provider = source.provider
        let tail = recentOnly && cursor == nil
        let page: PhoneAgentObject
        if source.host && provider == "codex" {
            page = try await codexHistoryPage(session: target.thread, cursor: cursor, includeProgress: includeProgress, tail: tail)
        } else if source.host && provider == "dsh" {
            let path = ["agent", "providers", provider, "sessions", target.thread, "history"]
            var query = [URLQueryItem(name: "maxMessages", value: tail ? (includeProgress ? "12" : "4") : "200")]
            if let cursor { query.append(.init(name: "beforeSeq", value: cursor.position)) }
            page = try await perform(.init(path: path, query: query)).data()
        } else {
            var history: PhoneAgentObject = ["limit": 80]
            history["cursor"] = cursor?.position
            var body: PhoneAgentObject = ["action": "read", "agentAdapter": provider,
                                          "threadId": target.thread, "history": history]
            if let binding = source.binding { body["instanceBinding"] = binding }
            else { body["agentTargetId"] = source.agent }
            let response = try await perform(.init(path: ["agent", "threads"], body: body))
            guard let history = try response.checked()["history"] as? PhoneAgentObject else { throw RelayPhoneError.invalidResponse }
            page = history
        }
        guard page.field("sessionId").map({ $0 == target.thread }) ?? true else { throw RelayPhoneError.invalidResponse }
        return try PhoneAgentHistory(page: page, provider: provider, cursor: cursor, host: source.host,
                                     includeProgress: includeProgress && (provider != "codex" || source.host))
    }

    /// Both the interactive thread and the read-only message archive use the same PC pagination rules.
    func codexHistoryPage(session: String, cursor: PhoneAgentHistory.Cursor?,
                          includeProgress: Bool, tail: Bool = false) async throws -> PhoneAgentObject {
        let path = ["agent", "providers", "codex", "sessions", session, "history"]
        var query: [URLQueryItem] = [.init(name: "view", value: "messages"), .init(name: "maxBytes", value: "2097152"),
                                     .init(name: "limit", value: tail ? "6" : "40")]
        if cursor?.older != false { query.append(.init(name: "direction", value: "older")) }
        if let cursor { query.append(.init(name: "cursor", value: cursor.position)) }
        if includeProgress { query.append(.init(name: "includeProgress", value: "1")) }
        var response = try await perform(.init(path: path, query: query))
        if response.status == 400 && includeProgress {
            // Keep the original page and direction on PCs without the optional progress filter.
            query.removeAll { $0.name == "includeProgress" }
            response = try await perform(.init(path: path, query: query))
        }
        if response.status == 400 && cursor == nil {
            // Existing forward-only owners cannot interpret a backwards cursor.
            query.removeAll { $0.name == "direction" }
            response = try await perform(.init(path: path, query: query))
        }
        return try response.data()
    }

    /// The selected PC resolves an opaque reference in this thread. Never open a file path or URL from a message.
    func historyImage(_ picture: PhoneAgentHistory.Picture, in target: PhoneAgentThread) async throws -> Data {
        guard target.source.host, target.source.provider == "codex"
        else { throw RelayPhoneError.attachmentUnavailable }
        return try await historyImage(picture, inSessionID: target.thread)
    }

    func historyImage(_ picture: PhoneAgentHistory.Picture, inSessionID session: String) async throws -> Data {
        guard let token = picture.token else { throw RelayPhoneError.attachmentUnavailable }
        let call = PhoneAgentCall(path: ["agent", "providers", "codex", "sessions", session, "history"],
                                  query: [.init(name: "image", value: token)])
        let response = try await perform(call).data()
        guard let value = response["image"] as? String, value.utf8.count <= 16 * 1024 * 1024,
              let comma = value.firstIndex(of: ","),
              value[..<comma].hasPrefix("data:image/"), value[..<comma].hasSuffix(";base64"),
              let data = Data(base64Encoded: String(value[value.index(after: comma)...])), !data.isEmpty
        else { throw RelayPhoneError.invalidResponse }
        return data
    }
}

struct PhoneAgentHistory {
    struct Picture: Identifiable, Equatable {
        let id: String
        let token: String?
        let name: String?
    }

    struct Message: Identifiable, Equatable {
        let id: String
        let user: Bool
        let text: String
        var stream: String = ""
        let progress: Bool
        let turn: String?
        var pictures: [Picture]

        private func mirrors(_ other: Message) -> Bool {
            !stream.isEmpty && !other.stream.isEmpty && stream != other.stream && user == other.user &&
                progress == other.progress && text == other.text &&
                (!id.hasPrefix("webchat-") && !other.id.hasPrefix("webchat-") || id == other.id)
        }

        /// Paired streams can straddle pages. Keep the existing row identity and the best available references.
        mutating func mergeMirror(_ other: Message) -> Bool {
            guard mirrors(other) else { return false }
            if pictures.isEmpty || other.pictures.compactMap(\.token).count > pictures.compactMap(\.token).count {
                pictures = other.pictures
            }
            return true
        }

        init(id: String, user: Bool, text: String, stream: String = "", progress: Bool = false, turn: String? = nil,
             pictures: [Picture] = [], roleChat: Bool = false) {
            self.user = user
            self.stream = stream
            self.progress = progress
            self.turn = turn
            self.pictures = pictures
            if user, !roleChat, let prompt = Self.webChatEnvelope(text) {
                self.id = prompt.0
                self.text = prompt.1.isEmpty && pictures.isEmpty ? "[附件]" : prompt.1
            } else {
                self.id = id
                self.text = text
            }
        }

        /// Only a complete WebChat header can identify a sent message. Never deduplicate by title or text.
        private static func webChatEnvelope(_ value: String) -> (String, String)? {
            guard value.hasPrefix("## 消息源") else { return nil }
            let normalized = value.replacingOccurrences(of: "\r\n", with: "\n")
            guard let boundary = normalized.range(of: "\n\n## 消息内容\n") else { return nil }
            let lines = normalized[..<boundary.lowerBound].components(separatedBy: "\n")
            guard lines.first == "## 消息源", lines.contains("- 消息端：WebChat"), lines.contains("- 会话类型：agent_session"),
                  let line = lines.first(where: { $0.range(of: #"\A- 消息 ID：webchat-[0-9a-f]{32}\z"#,
                                                           options: .regularExpression) != nil }) else { return nil }
            let body = String(normalized[boundary.upperBound...])
            let metadata = body.range(of: #"\n\n\[(?:相关上下文|WebChat 附件|回传参数)](?:\n|$)"#, options: .regularExpression)
            let text = body[..<(metadata?.lowerBound ?? body.endIndex)].trimmingCharacters(in: .whitespacesAndNewlines)
            return (String(line.dropFirst("- 消息 ID：".count)), text)
        }
    }

    struct Cursor {
        let position: String
        let older: Bool
        var completed: Set<String> = []
    }

    private(set) var messages: [Message] = []
    private(set) var next: Cursor?
    private let newestFirst: Bool
    private let requestedProgress: Bool

    init(page: PhoneAgentObject, provider: String, cursor: Cursor?, host: Bool = true, includeProgress: Bool = false,
         roleChat: Bool = false) throws {
        newestFirst = provider == "dsh" || (provider == "codex" && page.field("direction") == "older")
        requestedProgress = includeProgress
        if provider == "dsh" {
            try dsh(page, cursor: cursor, includeProgress: includeProgress, roleChat: roleChat)
        } else {
            guard page["entries"] is [Any] else { throw RelayPhoneError.invalidResponse }
            let progress = includeProgress && provider == "codex" && page["includesProgress"] as? Bool == true
            let sorted = page.objects("entries").sorted { ($0.number("sequence") ?? 0) < ($1.number("sequence") ?? 0) }
            for entry in sorted {
                guard let sequence = entry.number("sequence"), let record = entry["record"] as? PhoneAgentObject else { continue }
                let id = "\(provider):\(sequence)"
                let pictures: [Picture] = host && provider == "codex" ? entry.objects("images").enumerated().map { index, item in
                    Picture(id: "\(id):\(index)", token: item.field("id"), name: item.field("name"))
                } : []
                guard let message = Self.extract(record, provider: provider, id: id, progress: progress, pictures: pictures,
                                                 roleChat: roleChat)
                else { continue }
                if let last = messages.indices.last, messages[last].mergeMirror(message) { continue }
                messages.append(message)
            }
            if let position = page.field("nextCursor") {
                guard position != cursor?.position else { throw RelayPhoneError.invalidResponse }
                next = Cursor(position: position, older: page.field("direction") == "older" || cursor?.older == true)
            }
        }
        var seen = Set<String>()
        messages = messages.filter { seen.insert($0.id).inserted }
    }

    private static func extract(_ record: PhoneAgentObject, provider: String, id: String, progress: Bool,
                                pictures: [Picture], roleChat: Bool) -> Message? {
        guard let type = record.field("type"),
              let payload = provider == "codex" ? record["payload"] as? PhoneAgentObject : record else { return nil }
        let user: Bool
        let content: Any?
        var update = false
        switch type {
        case "message" where provider != "codex" && payload.field("phase") != "commentary":
            guard let role = payload.field("role"), role == "user" || role == "assistant" else { return nil }
            user = role == "user"
            content = payload["content"]
        case "event_msg" where payload.field("type") == "user_message":
            user = true
            content = payload["message"]
        case "event_msg" where payload.field("type") == "task_complete":
            user = false
            content = payload["last_agent_message"]
        case "response_item" where payload.field("type") == "message":
            user = payload.field("role") == "user"
            update = !user && progress && payload.field("phase") == "commentary"
            guard user || (payload.field("role") == "assistant" && (payload.field("phase") == "final_answer" || update) &&
                           (payload.field("recipient") ?? "all") == "all") else { return nil }
            content = payload["content"]
        default: return nil
        }
        let raw = text(content, record: payload)
        let visible = user && provider == "codex" && !roleChat ? visiblePrompt(raw) : raw
        if pictures.isEmpty && visible.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // An empty prompt or completion still separates two turns in a shared role session.
            return roleChat && !update ? Message(id: id, user: false, text: "") : nil
        }
        return Message(id: id, user: user, text: visible, stream: provider == "codex" ? type : "",
                       progress: update, turn: update ? payload.field("turn_id") : nil, pictures: pictures, roleChat: roleChat)
    }

    private static func visiblePrompt(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.hasPrefix("# AGENTS.md instructions for "), raw.contains("<INSTRUCTIONS>"),
           trimmed.hasSuffix("</environment_context>") { return "" }
        if raw.hasPrefix("# Files mentioned by the user:") {
            return desktopPrompt(raw) ?? raw
        }
        let start = "<send_user_message_question_reply>"
        let end = "</send_user_message_question_reply>"
        if trimmed.hasPrefix(start), trimmed.hasSuffix(end),
           let answers = try? JSONSerialization.jsonObject(with: Data(trimmed.dropFirst(start.count).dropLast(end.count).utf8))
            as? [PhoneAgentObject] {
            let text = answers.compactMap { $0.field("answer") }.joined(separator: "\n")
            if !text.isEmpty { return text }
        }
        return raw
    }

    // Only unwrap generated image tags for paths declared by this same Desktop prompt.
    private static func desktopPrompt(_ raw: String) -> String? {
        let document = raw.replacingOccurrences(of: "\r\n", with: "\n")
        guard document.hasPrefix("# Files mentioned by the user:\n"),
              let boundary = document.range(of: "\n## My request:\n") else { return nil }
        let header = String(document[..<boundary.lowerBound])
        guard let file = try? NSRegularExpression(pattern: #"(?m)^## [^\n]+?: ((?:[a-zA-Z]:[\\/]|/|\\\\)[^\n]+)$"#),
              let image = try? NSRegularExpression(pattern: #"(?m)^<image name=\[Image #\d+\] path="([^"\n]+)">\s*(?:\[图片\]\s*)?</image>[ \t]*$"#)
        else { return nil }
        let files = Set(file.matches(in: header, range: NSRange(header.startIndex..., in: header))
            .map { (header as NSString).substring(with: $0.range(at: 1)) })
        guard !files.isEmpty else { return nil }
        let text = String(document[boundary.upperBound...])
        let visible = NSMutableString(string: text)
        for match in image.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed()
            where files.contains((text as NSString).substring(with: match.range(at: 1))) {
            visible.replaceCharacters(in: match.range, with: "[图片]")
        }
        if header.contains("Image attachment: true"), !visible.contains("[图片]") { visible.append("\n[图片]") }
        return visible.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func text(_ content: Any?, record: PhoneAgentObject) -> String {
        if let direct = content as? String, !direct.isEmpty { return direct }
        let parts = (content as? [Any] ?? []).compactMap { value -> String? in
            guard let part = value as? PhoneAgentObject else { return nil }
            switch part.field("type") {
            case "text", "input_text", "output_text": return part.field("text")
            case "image", "image_url", "input_image": return "[图片]"
            case "file", "input_file": return "[文件]"
            default: return nil
            }
        }
        if !parts.isEmpty { return parts.joined(separator: "\n") }
        if (record["images"] as? [Any])?.isEmpty == false { return "[图片]" }
        if (record["attachments"] as? [Any])?.isEmpty == false { return "[附件]" }
        return ""
    }

    private mutating func dsh(_ page: PhoneAgentObject, cursor: Cursor?, includeProgress: Bool, roleChat: Bool) throws {
        guard page["records"] is [Any] else { throw RelayPhoneError.invalidResponse }
        let events = page.objects("records").compactMap { $0["event"] as? PhoneAgentObject }
            .filter { $0.number("seq") != nil }.sorted { ($0.number("seq") ?? 0) > ($1.number("seq") ?? 0) }
        var completed = cursor?.completed ?? []
        for event in events {
            guard let seq = event.number("seq"), let data = event["data"] as? PhoneAgentObject else { continue }
            let key = "dsh:\(seq)"
            let turn = data.field("turn") ?? data.number("turn").map(String.init)
            switch event.field("type") {
            case "turn/end":
                if let turn, (data["reason"] as? PhoneAgentObject)?.field("kind") == "completed" { completed.insert(turn) }
                // A role may share a session. Keep turn boundaries even when the final message was interrupted.
                if roleChat { messages.append(Message(id: key, user: false, text: "")) }
            case "turn/start":
                if let turn { completed.remove(turn) }
            case "assistant/message":
                guard let turn, data["interrupted"] as? Bool != true,
                      let reply = data["message"] as? PhoneAgentObject,
                      (reply.field("role") ?? "assistant") == "assistant", (reply.field("recipient") ?? "all") == "all"
                else { continue }
                let update = completed.remove(turn) == nil
                guard !update || includeProgress else { continue }
                let text = Self.text(reply["content"], record: reply)
                if !text.isEmpty { messages.append(Message(id: key, user: false, text: text, progress: update, turn: turn)) }
            case "user/message":
                if roleChat {
                    let visible = (data["source"] as? PhoneAgentObject)?.field("kind") == "user" && data["interrupted"] as? Bool != true
                    messages.append(Message(id: key, user: true,
                                            text: visible ? Self.text(data["content"], record: data) : "", roleChat: true))
                    continue
                }
                guard (data["source"] as? PhoneAgentObject)?.field("kind") == "user", data["interrupted"] as? Bool != true
                else { continue }
                let text = Self.text(data["content"], record: data)
                if !text.isEmpty { messages.append(Message(id: key, user: true, text: text)) }
            case "agent/inbox/spliced":
                if roleChat {
                    messages.append(Message(id: key, user: false, text: ""))
                    continue
                }
                for item in data.objects("inserted").reversed() where item.field("role") == "user" {
                    guard (item["source"] as? PhoneAgentObject)?.field("kind") == "user" else { continue }
                    let message = Message(id: key, user: true, text: Self.text(item["content"], record: item))
                    if message.id.hasPrefix("webchat-") { messages.append(message) }
                }
            default: break
            }
        }
        messages.reverse()
        if page["hasMore"] as? Bool == true {
            guard let earliest = events.last?.number("seq"), earliest < (cursor.flatMap { Int($0.position) } ?? Int.max)
            else { throw RelayPhoneError.invalidResponse }
            next = Cursor(position: String(earliest), older: true, completed: completed)
        }
    }

    struct Row: Identifiable {
        let first: Message
        var updates: [Message] = []
        var id: String { first.id }

        // Group after de-duplication so a turn spanning two pages keeps a single disclosure.
        static func group(_ messages: [Message]) -> [Self] {
            var rows: [Self] = []
            for message in messages {
                if message.progress, let previous = rows.last?.first, previous.progress, previous.turn == message.turn,
                   previous.pictures.isEmpty == message.pictures.isEmpty {
                    rows[rows.count - 1].updates.append(message)
                } else {
                    rows.append(Self(first: message, updates: message.progress ? [message] : []))
                }
            }
            return rows
        }
    }

    struct Timeline {
        private(set) var messages: [Message] = [] {
            didSet { rows = Row.group(messages) }
        }
        private(set) var rows: [Row] = []
        private(set) var next: Cursor?
        private var sent: [Message] = []
        private var expanded = false
        private var newestFirst = false
        private var showingProgress = false

        func canReadTail(_ target: PhoneAgentThread, progress: Bool) -> Bool {
            target.source.host && newestFirst && showingProgress == progress && !messages.isEmpty
        }

        /// A short poll has a different older cursor. Only join overlapping pages, keeping the
        /// original scrollback cursor. A burst with no overlap needs a normal page.
        mutating func acceptTail(_ page: PhoneAgentHistory) -> Bool {
            guard newestFirst && page.newestFirst && showingProgress == page.requestedProgress else { return false }
            if page.messages.isEmpty && page.next != nil { return true }
            if page.next == nil { accept(page, cursor: nil); return true }
            let echo = Set(sent.map(\.id))
            let incoming = Set(page.messages.map(\.id))
            guard messages.contains(where: { !echo.contains($0.id) && incoming.contains($0.id) }) else { return false }
            if messages.suffix(page.messages.count).elementsEqual(page.messages) { return true }
            let wasExpanded = expanded
            expanded = true
            accept(page, cursor: nil)
            expanded = wasExpanded
            return true
        }

        mutating func addSent(_ id: String, text: String) {
            guard !messages.contains(where: { $0.id == id }) else { return }
            let message = Message(id: id, user: true, text: text)
            sent.append(message)
            messages.append(message)
        }

        mutating func accept(_ page: PhoneAgentHistory, cursor: Cursor?) {
            if cursor == nil {
                if showingProgress != page.requestedProgress { expanded = false }
                showingProgress = page.requestedProgress
                newestFirst = page.newestFirst
            }
            var incoming = page.messages
            let ids = Set(incoming.map(\.id))
            sent.removeAll { ids.contains($0.id) }
            let own = Set(sent.map(\.id))
            var retained = messages.filter { !own.contains($0.id) && !ids.contains($0.id) }
            if let cursor {
                if cursor.older {
                    if let last = incoming.last, !retained.isEmpty, retained[0].mergeMirror(last) { incoming.removeLast() }
                    retained.insert(contentsOf: incoming, at: 0)
                } else {
                    if let first = incoming.first, let last = retained.indices.last, retained[last].mergeMirror(first) {
                        incoming.removeFirst()
                    }
                    retained += incoming
                }
                expanded = true
                next = page.next
                messages = retained + sent
            } else if expanded && next?.older != false && page.next?.older != false &&
                        messages.contains(where: { ids.contains($0.id) }) {
                if let first = incoming.first, let last = retained.indices.last, retained[last].mergeMirror(first) {
                    incoming.removeFirst()
                }
                messages = retained + incoming + sent
            } else {
                // After a large burst the old cursor would skip messages between both windows.
                messages = incoming + sent
                next = page.next
                expanded = false
            }
        }
    }
}
