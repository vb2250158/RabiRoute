import SwiftUI
import CryptoKit

/// An interrupted execution is reconciled by its saved execution ID. Never start a second run on refresh.
@MainActor
struct PhonePersonaShortcut: View {
    let service: PhonePersonaAPI
    let item: PhonePersonaAPI.Entry
    let scope: String?
    @State private var devices: [Device] = []
    @State private var fields: [Parameter] = []
    @State private var values: [String: String] = [:]
    @State private var device: Device?
    @State private var query = ""
    @State private var notice = ""
    @State private var busy = false
    @State private var choosing = false
    @State private var confirm = false
    @State private var pending: String?

    private struct Device: Identifiable {
        let id: String
        let name: String
        let target: PhoneAgentObject
    }

    private struct Parameter: Identifiable {
        let id: String
        let label: String
        let type: String
        let initial: String?

        init(_ value: PhoneAgentObject) throws {
            guard let name = value.field("name"), let type = value.field("type"),
                  ["boolean", "json", "number", "string"].contains(type)
            else { throw RelayPhoneError.invalidResponse }
            self.id = name
            self.label = value.field("label") ?? name
            self.type = type
            if let raw = value["default"] {
                if type == "string" { initial = raw as? String }
                else {
                    let data = try JSONSerialization.data(withJSONObject: raw, options: .fragmentsAllowed)
                    initial = String(decoding: data, as: UTF8.self)
                }
            } else { initial = nil }
        }

        func value(_ input: String) throws -> Any {
            let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
            if initial != nil || !value.isEmpty {
                switch type {
                case "string": return input
                case "number": if let number = Double(value), number.isFinite { return number }
                case "boolean": if let flag = Bool(value) { return flag }
                case "json":
                    if let object = try? JSONSerialization.jsonObject(with: Data(value.utf8), options: .fragmentsAllowed) {
                        return object
                    }
                default: break
                }
            }
            throw PhonePersonaAPI.Failure.invalidInput(label)
        }
    }

    private var storageKey: String {
        let fields = [scope ?? "", service.worker, service.guid, service.role, item.id]
        let digest = SHA256.hash(data: Data(fields.joined(separator: "\u{0}").utf8))
        return "phoneShortcut." + Data(digest).base64EncodedString()
    }
    private var path: [String] { service.path + ["shortcuts", item.id, "runs"] }
    private var executable: PhoneAgentObject? { item.raw["executable"] as? PhoneAgentObject }
    private var steps: [String] {
        guard let executable else { return item.raw["steps"] as? [String] ?? [] }
        return executable.objects("steps").compactMap { $0.field("label") ?? $0.field("action") ?? $0.field("id") }
    }

    var body: some View {
        Form {
            Section("操作内容") {
                if !item.detail.isEmpty { Text(item.detail) }
                ForEach(Array(steps.indices), id: \.self) { index in Text("\(index + 1). \(steps[index])") }
                if let result = item.raw.field("successCondition") { LabeledContent("完成条件", value: result) }
                NavigationLink("执行记录") { PersonaText(title: "执行记录") { try await history() } }
            }.listRowBackground(PhoneTheme.surface)
            if !notice.isEmpty { Text(notice).font(.subheadline).foregroundStyle(PhoneTheme.muted) }
            if busy { ProgressView() }
            if pending != nil {
                Button("核对上次执行") { Task { await check() } }.disabled(busy)
            } else if executable != nil && item.raw.field("revision") != nil && scope != nil {
                Section("执行设备") {
                    Button(device?.name ?? "选择设备") { Task { await readDevices() } }
                    if device != nil {
                        ForEach(fields) { field in
                            VStack(alignment: .leading) {
                                Text(field.label).font(.subheadline)
                                TextField(field.type, text: Binding(get: { values[field.id] ?? field.initial ?? "" },
                                          set: { values[field.id] = $0 })).textInputAutocapitalization(.never).autocorrectionDisabled()
                            }
                        }
                        Button("执行") { confirm = true }
                    }
                }
                .disabled(busy)
                .listRowBackground(PhoneTheme.surface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle(item.title)
        .onAppear { pending = UserDefaults.standard.string(forKey: storageKey) }
        .sheet(isPresented: $choosing) {
            NavigationStack {
                List(devices.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }) { target in
                    Button(target.name) { device = target; choosing = false }
                }
                .navigationTitle("选择设备")
                .searchable(text: $query, prompt: "搜索设备")
                .toolbar { Button("取消") { choosing = false } }
            }
        }
        .confirmationDialog("在「\(device?.name ?? "")」执行「\(item.title)」？",
                            isPresented: $confirm, titleVisibility: .visible) {
            Button("执行") { Task { await start() } }
            Button("取消", role: .cancel) {}
        }
    }

    private func readDevices() async {
        guard !busy, let executable else { return }
        busy = true
        defer { busy = false }
        do {
            let parameters = executable["parameters"] as? [Any] ?? []
            let parsed = try parameters.map { raw -> Parameter in
                guard let value = raw as? PhoneAgentObject else { throw RelayPhoneError.invalidResponse }
                return try Parameter(value)
            }
            guard Set(parsed.map(\.id)).count == parsed.count else { throw RelayPhoneError.invalidResponse }
            fields = parsed
            let data = try await service.data(["device-control", "targets"])
            var seen = Set<String>()
            devices = data.objects("targets").compactMap { row in
                guard row["online"] as? Bool == true, let name = row.field("name"),
                      let target = row["target"] as? PhoneAgentObject, let kind = target.field("kind"),
                      let key = ["computer": "instanceId", "phone": "deviceId", "android-display": "bridgeId"][kind],
                      let id = target.field(key), seen.insert(kind + ":" + id).inserted else { return nil }
                return Device(id: kind + ":" + id, name: name + " · " + id, target: target)
            }
            device = nil
            query = ""
            choosing = !devices.isEmpty
            notice = devices.isEmpty ? "没有在线的执行设备。" : ""
        } catch { notice = agentFailure(error, item: "执行设备和参数") }
    }

    private func start() async {
        guard !busy, let device, let revision = item.raw.field("revision"), scope != nil else { return }
        if let previous = UserDefaults.standard.string(forKey: storageKey) {
            pending = previous
            await check()
            return
        }
        busy = true
        defer { busy = false }
        do {
            let id = UUID().uuidString.lowercased()
            var parameters = PhoneAgentObject()
            for field in fields {
                let input = values[field.id] ?? field.initial ?? ""
                if input != field.initial { parameters[field.id] = try field.value(input) }
            }
            var payload: PhoneAgentObject = ["target": device.target, "revision": revision, "executionId": id]
            if !parameters.isEmpty { payload["parameters"] = parameters }
            guard try JSONSerialization.data(withJSONObject: payload).count <= 8192 else {
                notice = "参数过长，请缩短后重试。"
                return
            }
            pending = id
            UserDefaults.standard.set(id, forKey: storageKey)
            let reply = try await service.api.perform(.init(path: path, body: payload, idempotencyKey: id))
            if [400, 401, 403, 404, 412, 413].contains(reply.status), reply.body["uncertain"] as? Bool != true {
                clear(id)
                notice = "电脑未接受这次执行，请核对参数和快捷操作版本。"
                return
            }
            try receive(reply.data(), id: id)
        } catch let error as PhonePersonaAPI.Failure where pending == nil {
            notice = error.localizedDescription
        } catch { notice = "执行结果待确认，请核对上次执行。" }
    }

    private func check() async {
        guard !busy, let pending else { return }
        busy = true
        defer { busy = false }
        do { try receive(try await service.data(path + [pending]), id: pending) }
        catch { notice = "执行结果待确认，请稍后核对原执行记录。" }
    }

    private func clear(_ id: String) {
        if UserDefaults.standard.string(forKey: storageKey) == id { UserDefaults.standard.removeObject(forKey: storageKey) }
        if pending == id { pending = nil }
    }

    private func receive(_ reply: PhoneAgentObject, id: String) throws {
        guard reply.field("roleId") == service.role, reply.field("shortcutId") == item.id,
              reply.field("executionId") == id, let state = reply.field("state")
        else { throw PhonePersonaAPI.Failure.pending }
        notice = state == "succeeded" && reply["completionConfirmed"] as? Bool != true
            ? "步骤已结束，完成条件待核对。" : status(state)
        if ["failed", "succeeded", "cancelled"].contains(state) { clear(id) }
    }

    private func status(_ state: String) -> String {
        ["running": "执行中", "succeeded": "成功", "failed": "失败", "cancelled": "已取消",
         "skipped": "已跳过", "uncertain": "待确认"][state] ?? "待确认"
    }

    private func history() async throws -> String {
        let data = try await service.data(path)
        return data.objects("items").compactMap { run -> String? in
            guard run.field("roleId") == service.role, run.field("shortcutId") == item.id,
                  let id = run.field("executionId") else { return nil }
            let date = (run["startedAt"] as? NSNumber).map {
                Date(timeIntervalSince1970: $0.doubleValue / 1000).formatted(date: .abbreviated, time: .shortened)
            }
            let steps = run.objects("steps").map {
                ($0.field("label") ?? $0.field("action") ?? $0.field("id") ?? "") + " · " + status($0.field("state") ?? "")
            }
            return ([date ?? id, status(run.field("state") ?? "")] + steps).joined(separator: "\n")
        }.joined(separator: "\n\n")
    }
}
