import Foundation

/// Keep every role operation on the same verified computer. Send only the fields the user edited.
struct PhonePersonaAPI {
    let api: PhoneAgentAPI
    let role: String
    let worker: String
    let guid: String

    var path: [String] { ["roles", role] }
    var petPath: [String] { ["desktop-pet", "roles", role] }

    enum Failure: LocalizedError {
        case wrongRole, pending, archived, invalidStyle, invalidInput(String)
        var errorDescription: String? {
            switch self {
            case .wrongRole: return "角色已变化，请返回后重新打开。"
            case .pending: return "未能确认本次修改，请先核对电脑上的内容。"
            case .archived: return "角色已归档，当前只能查看。"
            case .invalidStyle: return "请检查语言风格技能地址，最多 4096 个字符。"
            case .invalidInput(let name): return "请检查「\(name)」的值。"
            }
        }
    }

    struct Snapshot {
        let revision: String
        let archived: Bool
        let content: Content
    }

    struct Content: Equatable {
        var text = ""
        var style = ""

        func normalized() -> Self {
            var seen: Set<String> = []
            let words = text.components(separatedBy: .newlines).map {
                $0.trimmingCharacters(in: .whitespacesAndNewlines)
            }.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
            return Self(text: words.joined(separator: "\n"), style: style.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    struct Entry: Identifiable {
        let id: String
        let title: String
        let detail: String
        let raw: PhoneAgentObject
    }

    struct Collection {
        var entries: [Entry] = []
        var revision: String?
        var skipped = 0
    }

    enum Library: String { case skills = "技能", shortcuts = "快捷操作", rules = "自动化", pet = "虚拟形象" }

    func data(_ route: [String], query: [URLQueryItem] = []) async throws -> PhoneAgentObject {
        try await api.perform(PhoneAgentCall(path: route, query: query)).data()
    }

    func roleData(_ resource: String) async throws -> PhoneAgentObject {
        let value = try await data(path + [resource])
        guard value.field("roleId") == role else { throw Failure.wrongRole }
        return value
    }

    func read(expression: Bool) async throws -> Snapshot {
        let data = try await roleData(expression ? "configuration" : "document")
        guard let revision = data.field("revision") else { throw RelayPhoneError.invalidResponse }
        let archived = data.field("archivedAt") != nil
        let content: Content
        if expression {
            guard let config = data["config"] as? PhoneAgentObject else { throw RelayPhoneError.invalidResponse }
            let words = config["speechTriggerKeywords"] as? [String]
            let language = config["languageStyle"] as? PhoneAgentObject
            if let value = config["speechTriggerKeywords"], !(value is NSNull), words == nil {
                throw RelayPhoneError.invalidResponse
            }
            if let value = config["languageStyle"], !(value is NSNull), language?["styleSkillUrl"] as? String == nil {
                throw RelayPhoneError.invalidResponse
            }
            content = .init(text: (words ?? []).joined(separator: "\n"), style: language?.field("styleSkillUrl") ?? "")
        } else {
            guard let text = data["document"] as? String else { throw RelayPhoneError.invalidResponse }
            content = .init(text: text)
        }
        return Snapshot(revision: revision, archived: archived, content: content)
    }

    private func commit(_ call: PhoneAgentCall) async throws -> PhoneAgentObject {
        let reply = try await api.perform(call)
        guard reply.status != 202, reply.body["uncertain"] as? Bool != true else { throw Failure.pending }
        let data = try reply.data()
        guard reply.body.field("operationId") == call.idempotencyKey, reply.body.field("state") == "committed",
              data.field("roleId") == role else { throw Failure.pending }
        return data
    }

    func save(_ edited: Content, base: Snapshot, expression: Bool, operation: String) async throws -> Snapshot {
        guard !base.archived else { throw Failure.archived }
        var payload: PhoneAgentObject = ["expectedRevision": base.revision]
        var wanted = edited
        if expression {
            wanted = edited.normalized()
            var config: PhoneAgentObject = [:]
            if edited.text == base.content.text { wanted.text = base.content.text }
            if wanted.text != base.content.text {
                config["speechTriggerKeywords"] = wanted.text.split(separator: "\n").map(String.init)
            }
            if wanted.style != base.content.style {
                guard wanted.style.utf16.count <= 4096, wanted.style.rangeOfCharacter(from: .controlCharacters) == nil
                else { throw Failure.invalidStyle }
                if wanted.style.isEmpty { config["languageStyle"] = NSNull() }
                else { config["languageStyle"] = ["styleSkillUrl": wanted.style] }
            }
            if config.isEmpty { return base }
            payload["config"] = config
        } else {
            payload["document"] = edited.text
        }
        let resource = expression ? "configuration" : "document"
        _ = try await commit(.init(path: path + [resource], body: payload,
                                   idempotencyKey: operation, writeMethod: expression ? .patch : .put))
        let latest = try await read(expression: expression)
        guard latest.content == wanted else { throw Failure.pending }
        return latest
    }

    func voice() async throws -> String {
        let result = try await data(["speech", "personas"])
        let matches = result.objects("personas").filter { $0.field("id") == role }
        guard matches.count == 1, let item = matches.first else { return "这位角色还没有语音配置。" }
        let state = item["voiceReady"] as? Bool == true ? "语音已就绪" : "语音尚未就绪"
        let speed = (item["speed"] as? NSNumber).map { "语速 " + $0.stringValue }
        return [state, item.field("defaultModel"), item.field("language"), speed,
                item.field("instructions") ?? item.field("voiceStyleSummary")].compactMap { $0 }.joined(separator: "\n")
    }

    func style(_ expected: String) async throws -> String {
        let data = try await data(path + ["language-style"])
        guard data.field("styleSkillUrl") == expected else { throw RelayPhoneError.requestRejected(412) }
        guard data.field("status") == "ready" else { throw Failure.invalidStyle }
        let checks = data.objects("checks").compactMap { $0.field("message") }
        return ([data.field("targetLanguage")].compactMap { $0 } + checks).joined(separator: "\n")
    }

    func routes(connectors: Bool) async throws -> [Entry] {
        let directory: PhoneAgentObject
        if connectors {
            directory = try await data(["rabi", "instances", guid, "routes"],
                                       query: [.init(name: "presentation", value: "mobile")])
        } else {
            directory = try await roleData("configuration")
        }
        var seen = Set<String>()
        return directory.objects("routes").compactMap { row -> Entry? in
            guard let id = row.field("id") else { return nil }
            let info: String
            if connectors {
                guard row.field("agentRoleId") == role, row.field("personaSourceWorkerId") == nil,
                      row.field("agentRoleDeviceId") == nil, (row.field("ownerWorkerId") ?? worker) == worker,
                      row["isPersonaOnly"] as? Bool != true else { return nil }
                let states = row.objects("adapterStates").compactMap { adapter -> String? in
                    guard let name = adapter.field("label") ?? adapter.field("type") else { return nil }
                    return name + " · " + (adapter.field("summary") ?? "状态待确认")
                }
                info = states.isEmpty ? "暂无消息连接器状态。" : states.joined(separator: "\n")
            } else {
                let agent = row["primaryAgent"] as? PhoneAgentObject ?? [:]
                let name = agent.field("label") ?? agent.field("type") ?? "暂无主控 Agent 信息"
                let session = agent.field("sessionName") ?? (agent["hasSessionId"] as? Bool == true ? "已绑定会话" : nil)
                info = [name, session].compactMap { $0 }.joined(separator: "\n")
            }
            guard seen.insert(id).inserted else { return nil }
            return Entry(id: id, title: row.field("routeName") ?? row.field("name") ?? id, detail: info, raw: [:])
        }
    }

    static let petOptions = [
        ("enabled", "显示桌宠"), ("alwaysOnTop", "窗口置顶"), ("clickThrough", "鼠标穿透"),
        ("locked", "锁定位置"), ("hideOnFullscreen", "全屏时隐藏"), ("bubbleEnabled", "显示气泡"),
        ("conversationBubblesEnabled", "对话气泡"), ("workAnimationsEnabled", "工作动效"),
        ("randomIdleEnabled", "空闲动作")
    ]

    func library(_ kind: Library) async throws -> Collection {
        var list = Collection()
        let items: [Any]
        switch kind {
        case .skills:
            let envelope = try await api.perform(.init(path: path + ["skills"])).checked()
            guard let rows = envelope["data"] as? [Any] else { throw RelayPhoneError.invalidResponse }
            items = rows
        case .shortcuts, .rules:
            let rules = kind == .rules
            let result = try await data(path + [rules ? "automation-rules" : "shortcuts"])
            if rules {
                guard result.field("roleId") == role, let revision = result.field("revision") else { throw Failure.wrongRole }
                list.revision = revision
            }
            guard let rows = result[rules ? "rules" : "items"] as? [Any] else { throw RelayPhoneError.invalidResponse }
            list.skipped = (result["warnings"] as? [Any])?.count ?? 0
            items = rows
        case .pet:
            let result = try await data(petPath)
            guard result.field("personaId") == role, let binding = result["binding"] as? PhoneAgentObject
            else { throw Failure.wrongRole }
            list.entries = Self.petOptions.compactMap { key, label in
                guard let enabled = binding[key] as? Bool else { return nil }
                return Entry(id: key, title: label, detail: enabled ? "已开启" : "已关闭", raw: ["enabled": enabled])
            }
            return list
        }
        var seen = Set<String>()
        for case let item as PhoneAgentObject in items {
            guard let id = item.field("id"), id != ".", id != "..", !seen.contains(id) else { continue }
            let title = item.field("title") ?? item.field("name") ?? id
            let tags = (item[kind == .skills ? "keywords" : "tags"] as? [String])?.joined(separator: " · ")
            var detail = [item.field("summary") ?? item.field("description"), tags].compactMap { $0 }.joined(separator: "\n")
            if kind == .rules {
                guard let trigger = item["trigger"] as? PhoneAgentObject, let action = item["action"] as? PhoneAgentObject
                else { continue }
                let whenText = trigger.field("type") == "message" ? "收到消息" : "定时"
                let actions = ["deliver_agent": "交给 Agent", "record_history": "记录消息",
                               "run_script": "运行脚本", "run_workflow": "运行工作流"]
                let effect = action.field("type") ?? ""
                detail = [whenText, actions[effect] ?? effect, item["enabled"] as? Bool == false ? "已停用" : "已启用"]
                    .joined(separator: " · ")
            }
            seen.insert(id)
            list.entries.append(Entry(id: id, title: title, detail: detail, raw: item))
        }
        list.skipped += items.count - list.entries.count
        return list
    }

    func toggle(_ item: Entry, in library: Library, revision: String?) async throws -> Collection {
        let enabled = item.raw["enabled"] as? Bool == false
        let operation = UUID().uuidString
        if library == .rules, let revision {
            let change: PhoneAgentObject = ["expectedRevision": revision, "patch": ["enabled": enabled]]
            let data = try await commit(.init(path: path + ["automation-rules", item.id], body: change,
                                              idempotencyKey: operation, writeMethod: .patch))
            guard let rule = data["rule"] as? PhoneAgentObject, rule.field("id") == item.id,
                  rule["enabled"] as? Bool == enabled else { throw Failure.pending }
        } else if library == .pet, Self.petOptions.contains(where: { $0.0 == item.id }) {
            let data = try await api.perform(.init(path: petPath, body: ["personaId": role, item.id: enabled],
                                                  idempotencyKey: operation, writeMethod: .patch)).data()
            guard data.field("personaId") == role, let binding = data["binding"] as? PhoneAgentObject,
                  binding[item.id] as? Bool == enabled else { throw Failure.pending }
        } else { throw RelayPhoneError.invalidResponse }
        let updated = try await self.library(library)
        guard updated.entries.first(where: { $0.id == item.id })?.raw["enabled"] as? Bool == enabled
        else { throw Failure.pending }
        return updated
    }

    func animations() async throws -> String {
        let result = try await data(petPath + ["library"])
        guard result.field("personaId") == role else { throw Failure.wrongRole }
        if let states = result["states"] as? PhoneAgentObject, result["exists"] as? Bool == true {
            return states.keys.sorted().map { (states[$0] as? PhoneAgentObject)?.field("name") ?? $0 }.joined(separator: "\n")
        }
        return result.objects("packs").compactMap { $0.field("name") ?? $0.field("id") }.joined(separator: "\n")
    }
}
