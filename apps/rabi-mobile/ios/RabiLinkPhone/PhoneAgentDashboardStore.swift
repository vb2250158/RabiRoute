import SwiftUI
import CryptoKit

/// One verified directory feeds both Home and the Agent tab. Web content never chooses a URL,
/// a worker ID, or an arbitrary workspace path.
@MainActor
final class PhoneAgentDashboardStore: ObservableObject {
    typealias Object = PhoneAgentObject
    enum Route {
        case local(String, String, String)
        case thread(PhoneAgentAccess, PhoneAgentThread)
        case agents(PhoneAgentAccess, [PhoneAgentClient])
        case usage(PhoneAgentAccess, Int)
    }

    private struct Computer {
        let access: PhoneAgentAccess
        var directory: PhoneAgentDirectory?
        var reading = false
        var paging = false
        var issue = ""
        @MainActor var current: Bool { access.current && directory != nil }
    }
    private struct Target {
        let computer: String
        let client: PhoneAgentClient
        let workspaces: [String: String]
    }

    @Published private(set) var activity: [Object] = []
    @Published private(set) var snapshot: Object = ["devices": [], "loading": true]
    @Published var route: Route?
    private var computers: [String: Computer] = [:]
    private var targets: [String: Target] = [:]
    private var threads: [String: (String, PhoneAgentThread)] = [:]
    private var localIDs: [String: String] = [:]
    private var local: [Object] = []
    private var localIssue = ""
    private var scope: String?
    private var pins = Set<String>()
    private var generation = UUID()
    private var usage: Object?
    private var usageID = UUID()
    private var creating = false
    private var reviewURL: URL?
    private var lastRefresh: Date?

    private func key(_ values: String...) -> String {
        let data = (try? JSONEncoder().encode(values)) ?? Data()
        return Data(SHA256.hash(data: data)).base64EncodedString()
    }

    func directoryKey(_ model: PhoneConnectionModel) -> [String] {
        [model.homePreferencesKey ?? "", model.connectionId?.uuidString ?? "", String(model.agentDirectoryVerified),
         String(model.connected)] + model.agentComputers.flatMap { [$0.id, $0.guid ?? "", $0.name ?? "", String($0.online)] }
    }

    func resume(model: PhoneConnectionModel) async {
        if let lastRefresh, Date().timeIntervalSince(lastRefresh) >= 30, !computers.values.contains(where: \.reading) {
            await refresh(model: model)
        } else {
            await readLocal(model: model)
        }
    }

    private func readLocal(model: PhoneConnectionModel) async {
        guard let login = model.login else { return }
        let id = generation
        do {
            let rows = try await PhoneLocalAgentStore(login: login).sessions()
            guard id == generation, !Task.isCancelled, model.login != nil else { return }
            local = rows
            localIssue = ""
        } catch {
            guard id == generation, !Task.isCancelled else { return }
            localIssue = "无法读取本机会话，请稍后重试。"
        }
        project(model)
    }

    func refresh(model: PhoneConnectionModel) async {
        let id = UUID()
        generation = id
        if scope != model.homePreferencesKey {
            scope = model.homePreferencesKey
            let stored = scope.flatMap { UserDefaults.standard.stringArray(forKey: $0 + ".agentPins") }
            pins = Set(stored ?? [])
            local = []
            localIssue = ""
            route = nil
            reviewURL = nil
        }
        usage = nil
        usageID = UUID()
        var current: [String: Computer] = [:]
        if let connection = model.connectionId, model.agentDirectoryVerified, model.connected {
            for pc in model.agentComputers where pc.online {
                guard let guid = pc.guid, !guid.isEmpty else { continue }
                let device = key(pc.id, guid)
                if var existing = computers[device], existing.access.current {
                    existing.reading = true
                    existing.paging = false
                    existing.issue = ""
                    current[device] = existing
                } else {
                    let access = PhoneAgentAccess(model: model, workerId: pc.id, workerGuid: guid, connection: connection)
                    current[device] = Computer(access: access, reading: true)
                }
            }
        }
        computers = current
        lastRefresh = Date()
        project(model)
        await withTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor in await self.readLocal(model: model) }
            await load(devices: Array(current.keys), generation: id, more: false, group: &group)
        }
    }

    private func load(devices: [String], generation id: UUID, more: Bool, group: inout TaskGroup<Void>) async {
        var count = 0
        for device in devices {
            if count == 4 { await group.next(); count -= 1 }
            guard !Task.isCancelled, id == generation else { return }
            group.addTask { @MainActor in await self.read(device, generation: id, more: more) }
            count += 1
        }
    }

    private func read(_ device: String, generation id: UUID, more: Bool) async {
        guard generation == id, let pc = computers[device], pc.access.current else { return }
        defer {
            if generation == id {
                computers[device]?.reading = false
                computers[device]?.paging = false
                project(pc.access.model)
            }
        }
        do {
            let result: PhoneAgentDirectory
            if more, let previous = pc.directory {
                result = try await pc.access.api.more(previous)
            } else {
                result = try await pc.access.api.overview()
            }
            guard !Task.isCancelled, generation == id, pc.access.current else { return }
            computers[device]?.directory = result
            computers[device]?.issue = ""
        } catch {
            guard !Task.isCancelled, generation == id, pc.access.current else { return }
            if case RelayPhoneError.refused = error { computers[device]?.directory = nil }
            computers[device]?.issue = agentFailure(error, item: pc.access.name + "的会话")
        }
    }

    private func project(_ model: PhoneConnectionModel) {
        var devices: [Object] = []
        var active: [Object] = []
        targets.removeAll(keepingCapacity: true)
        threads.removeAll(keepingCapacity: true)
        localIDs.removeAll(keepingCapacity: true)

        func appendActivity(_ row: Object, _ device: String) {
            guard let state = row["state"] as? String, state == "running" || state == "waiting" else { return }
            var value = row
            value["device"] = device
            active.append(value)
        }

        let phoneRows: [Object] = local.compactMap { item in
            guard let id = item.field("id") else { return nil }
            let rowKey = key("phone", id)
            localIDs[rowKey] = id
            let row: Object = ["key": rowKey, "title": item.field("title") ?? "新会话",
                               "agent": "本机 Agent", "provider": "phone", "state": item["busy"] as? Bool == true ? "running" : "ready",
                               "updated": item["updated"] ?? 0, "live": true, "pinned": pins.contains(rowKey)]
            appendActivity(row, "这台手机")
            return row
        }
        let localAgent: Object = ["key": "phone", "name": "本机 Agent", "provider": "phone", "available": true]
        devices.append(["key": "phone", "name": "这台手机", "phone": true, "online": true, "sync": "ready",
                        "agents": [localAgent], "rows": phoneRows])

        for pc in model.agentComputers {
            let name = pc.name ?? "电脑"
            let device = key(pc.id, pc.guid ?? "")
            let computer = computers[device]
            let directory = computer?.directory
            let online = computer?.access.current == true
            let confirmed = computer?.current == true && computer?.issue.isEmpty == true
            let reading = computer?.reading == true
            let offline = model.agentDirectoryVerified && !pc.online
            var rows: [Object] = []
            var agents: [Object] = []
            for thread in directory?.rows ?? [] {
                let rowKey = key(device, thread.source.instance, thread.source.id, thread.thread)
                if confirmed { threads[rowKey] = (device, thread) }
                let row: Object = ["key": rowKey, "title": thread.title, "project": thread.workspace,
                                   "agent": thread.owner, "provider": thread.source.provider, "state": thread.state,
                                   "updated": (thread.updated?.timeIntervalSince1970 ?? 0) * 1000,
                                   "live": confirmed, "pinned": pins.contains(rowKey)]
                rows.append(row)
                appendActivity(row, name)
            }
            for client in directory?.clients ?? [] where confirmed {
                let target = key(device, client.id, client.source.instance, client.source.agent)
                var paths: [String: String] = [:]
                let options = client.workspaces.map { path -> [String: String] in
                    let workspace = key(target, path)
                    paths[workspace] = path
                    return ["key": workspace, "name": path]
                }
                if client.canCreate { targets[target] = Target(computer: device, client: client, workspaces: paths) }
                agents.append(["key": target, "name": client.label, "provider": client.source.provider,
                               "available": client.canCreate, "workspaces": options])
            }
            let sync: String
            if offline { sync = "offline" }
            else if reading && directory == nil { sync = "syncing" }
            else if !confirmed { sync = "unavailable" }
            else { sync = directory?.unavailable.isEmpty == true && directory?.ready == true ? "ready" : "partial" }
            devices.append(["key": device, "name": name, "online": online, "offline": offline, "sync": sync,
                            "refreshing": reading, "agents": agents, "rows": rows,
                            "more": confirmed && directory?.next != nil, "issue": computer?.issue ?? ""])
        }
        var value: Object = ["devices": devices, "loading": model.catalogLoading && computers.isEmpty,
                             "moreLoading": computers.values.contains(where: \.paging)]
        if !localIssue.isEmpty { value["notice"] = localIssue }
        else if let error = model.catalogError { value["notice"] = error }
        else if !model.connected { value["notice"] = "手机未连接，仍可使用本机 Agent。" }
        value["usage"] = usage
        snapshot = value
        activity = active
    }

    func canShare(_ model: PhoneConnectionModel) -> Bool {
        model.login != nil && scope == model.homePreferencesKey && route == nil
    }

    func action(_ event: Object, model: PhoneConnectionModel, reply: @escaping (String, Bool, Bool) -> Void) {
        guard model.login != nil, scope == model.homePreferencesKey, route == nil, let action = event.field("action") else { return }
        let device = event.field("device") ?? ""
        let id = event.field("key") ?? ""
        switch action {
        case "refresh":
            model.reloadCatalogs(invalidated: true)
            Task { await refresh(model: model) }
        case "more":
            let selected = computers.keys.filter {
                (device.isEmpty || $0 == device) && computers[$0]?.reading == false && computers[$0]?.directory?.next != nil
            }
            let id = generation
            for key in selected {
                computers[key]?.reading = true
                computers[key]?.paging = true
            }
            project(model)
            Task {
                await withTaskGroup(of: Void.self) { group in
                    await load(devices: selected, generation: id, more: true, group: &group)
                }
            }
        case "phoneNew", "phoneSessions", "phoneFiles":
            let draft = action == "phoneNew" ? (event["draft"] as? String ?? "") : ""
            guard draft.utf16.count <= 6000 else { return }
            route = .local(action, "", draft)
        case "open":
            if let session = localIDs[id] { route = .local("phoneSession", session, "") }
            else if let (pc, thread) = threads[id], let access = computers[pc]?.access, access.current {
                route = .thread(access, thread)
            }
        case "pin":
            guard localIDs[id] != nil || threads[id] != nil, let scope else { return }
            if !pins.insert(id).inserted { pins.remove(id) }
            UserDefaults.standard.set(Array(pins), forKey: scope + ".agentPins")
            project(model)
        case "agents":
            if let pc = computers[device], pc.access.current {
                route = .agents(pc.access, pc.directory?.clients ?? [])
            }
        case "usage", "usageDetails":
            guard let access = computers[device]?.access, access.current,
                  let days = event.number("days"), [1, 7, 30].contains(days) else { return }
            if action == "usageDetails" { route = .usage(access, days); return }
            let request = UUID()
            usageID = request
            usage = ["device": device, "days": days, "loading": true]
            project(model)
            Task { await loadUsage(access, device: device, days: days, request: request) }
        case "closeUsage":
            usageID = UUID()
            usage = nil
        case "create":
            guard !creating else { return }
            creating = true
            Task {
                defer { creating = false }
                await create(event, model: model, reply: reply)
            }
        case "checked":
            guard let url = reviewURL, !creating else { return }
            Task {
                do {
                    try await PhoneAgentCreationStore.shared.acknowledgeReview(at: url)
                    if reviewURL == url { reviewURL = nil }
                } catch { reply("无法完成核对，请重新打开会话列表。", false, true) }
            }
        default: break
        }
    }

    private func loadUsage(_ access: PhoneAgentAccess, device: String, days: Int, request: UUID) async {
        let period = PhoneAgentUsage.Period(days: days)
        var result: Object = ["device": device, "days": days, "loading": false]
        do {
            let usage = try await access.api.usage(period)
            guard access.current, usageID == request else { return }
            if usage.hasReport {
                access.recentUsage.remember(usage)
                result["totals"] = ["input": usage.input, "output": usage.output]
                result["items"] = usage.byAgent.sorted { $0.value > $1.value }.map { item -> Object in
                    ["name": item.key, "tokens": item.value, "provider": item.key.lowercased()]
                }
                result["trend"] = period.dates.map { day -> Object in
                    ["day": String(day.suffix(5)), "tokens": usage.byDay[day, default: 0]]
                }
            }
            if usage.collecting { result["notice"] = "电脑正在更新统计，稍后可刷新。" }
            else if usage.partial { result["notice"] = "仅包含已读取的记录。" }
        } catch {
            guard access.current, usageID == request else { return }
            result["notice"] = agentFailure(error, item: "用量")
        }
        usage = result
        project(access.model)
    }

    private func create(_ event: Object, model: PhoneConnectionModel, reply: @escaping (String, Bool, Bool) -> Void) async {
        guard let id = event.field("key"), let target = targets[id],
              let access = computers[target.computer]?.access, access.current,
              let prompt = event.field("prompt"), prompt.utf16.count <= 12_000 else {
            reply("请重新选择可用的设备和 Agent。", false, false)
            return
        }
        let workspace = event.field("workspace")
        guard workspace == nil || workspace.flatMap({ target.workspaces[$0] }) != nil else {
            reply("原工作区已变更，请重新选择。", false, false)
            return
        }
        let client = target.client
        let title = String(prompt.prefix(40).prefix(while: { !$0.isNewline }))
        do {
            let request = try PhoneAgentCreation(client: client, title: title, workspace: workspace.flatMap { target.workspaces[$0] },
                                                 prompt: client.sendsOnCreation ? prompt : "")
            guard let url = access.creationURL(request) else { throw RelayPhoneError.disconnected }
            let result = try await PhoneAgentCreationStore.shared.submit(request, api: access.api, at: url)
            guard access.current else { reply("连接已变化，请在原电脑核对会话。", false, true); return }
            switch result {
            case .refused(let why): reply(why, false, false)
            case .pending:
                reviewURL = url
                reply("新建结果待确认，请先在原电脑核对会话列表。", false, true)
            case .created(let thread):
                computers[target.computer]?.directory?.includeCreated(thread)
                project(model)
                if !client.sendsOnCreation {
                    guard let receipt = access.receiptURL(thread), let store = model.agentInboxStore else {
                        reply("已新建会话。请在原会话核对第一条消息。", false, true)
                        return
                    }
                    model.saveDraft(prompt, key: receipt.lastPathComponent)
                    let (message, signature) = try await PhoneAgentMessage.prepare(text: prompt, file: nil, store: store)
                    let outcome = try await PhoneAgentOutbox.shared.submit(message, signature: signature, to: thread,
                                                                         at: receipt, api: access.api)
                    guard access.current else { reply("连接已变化，请核对原会话。", false, true); return }
                    if outcome.receipt == .sent { model.saveDraft("", key: receipt.lastPathComponent) }
                }
                reply("已新建会话", true, false)
                if route == nil { route = .thread(access, thread) }
            }
        } catch { reply("请先核对电脑上的会话和发送记录。", false, true) }
    }
}
