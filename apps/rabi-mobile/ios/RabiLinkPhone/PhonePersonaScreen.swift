import SwiftUI
import PhotosUI

@MainActor
struct PhonePersonaScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let workerId: String
    let roleId: String
    @Environment(\.dismiss) private var dismiss
    @State private var access: PhoneAgentAccess?

    var body: some View {
        Group {
            if let access, access.current {
                PersonaHome(model: model, access: access, role: roleId)
            } else {
                AgentConnectionNotice(model: model)
            }
        }
        .navigationTitle("角色配置")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
        }
        .tint(PhoneTheme.accent)
        .task(id: model.agentDirectoryVerified) {
            if access == nil, !roleId.isEmpty {
                access = PhoneAgentAccess.personaComputer(model: model, workerId: workerId)
            }
        }
    }
}

@MainActor
private struct PersonaHome: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let role: String
    @State private var portrait: UIImage?
    @State private var selected: PhotosPickerItem?
    @State private var avatarMessage = ""
    @State private var saving = false
    @State private var agent = ""
    @State private var readingAvatar = true

    private var api: PhonePersonaAPI {
        PhonePersonaAPI(api: access.api, role: role, worker: access.workerId, guid: access.workerGuid)
    }

    private var title: String {
        for (computer, catalog) in model.inbox.catalogs {
            for row in catalog.routes where row.agentRoleId == role {
                let owner = row.personaSourceWorkerId.flatMap { $0.isEmpty ? nil : $0 } ?? computer
                if owner == access.workerId || owner == access.workerGuid {
                    return row.personaDisplayName ?? row.name ?? role
                }
            }
        }
        return role
    }

    var body: some View {
        List {
            Section {
                HStack(spacing: PhoneLayout.baseSpace) {
                    Group {
                        if let portrait {
                            Image(uiImage: portrait).resizable().scaledToFill()
                        } else {
                            Image(systemName: "person.fill").font(.title).foregroundStyle(PhoneTheme.accent)
                        }
                    }
                    .frame(width: 66, height: 66)
                    .background(PhoneTheme.canvas)
                    .clipShape(RoundedRectangle(cornerRadius: PhoneLayout.cardRadius))
                    VStack(alignment: .leading) {
                        Text(title).font(.title3.bold()).foregroundStyle(PhoneTheme.heading)
                        Label(access.name, systemImage: "desktopcomputer").font(.caption).foregroundStyle(PhoneTheme.muted)
                    }
                    Spacer()
                    if saving { ProgressView() }
                    else {
                        PhotosPicker("换头像", selection: $selected, matching: .images)
                            .buttonStyle(.borderless).disabled(readingAvatar)
                    }
                }
                if !avatarMessage.isEmpty { Text(avatarMessage).font(.footnote).foregroundStyle(PhoneTheme.muted) }
                NavigationLink {
                    PersonaRoutes(service: api, connectors: false)
                } label: {
                    LabeledContent("主控 Agent", value: agent.isEmpty ? "查看绑定" : agent)
                }
            }
            .listRowBackground(PhoneTheme.surface)
            Section("角色与聊天") {
                NavigationLink { PersonaEditor(service: api, expression: false) } label: {
                    Label("基础资料", systemImage: "person.text.rectangle")
                }
                NavigationLink { PersonaRoutes(service: api, connectors: true) } label: {
                    Label("消息连接器", systemImage: "bubble.left.and.bubble.right")
                }
                NavigationLink { PersonaEditor(service: api, expression: true) } label: {
                    Label("表达与语音", systemImage: "waveform")
                }
            }
            .listRowBackground(PhoneTheme.surface)
            Section("形象与能力") {
                library(.pet, icon: "paintpalette")
                library(.skills, icon: "books.vertical")
                library(.shortcuts, icon: "bolt")
                library(.rules, icon: "clock.arrow.circlepath")
            }
            .listRowBackground(PhoneTheme.surface)
            Section {
                NavigationLink {
                    PhoneAdvancedAgentScreen(model: model, workerId: access.workerId, workerGuid: access.workerGuid,
                                             connectionId: access.connection)
                } label: { Label("高级网页版", systemImage: "safari") }
            } footer: {
                Text("更换主控 Agent 或管理发送规则时，可联网打开高级网页版。")
            }
            .listRowBackground(PhoneTheme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .task {
            defer { readingAvatar = false }
            guard portrait == nil, !saving else { return }
            if let data = try? await access.personaAvatar(role: role, version: ""),
               let thumb = try? PhonePersonaImage.png(data, limit: 180), !Task.isCancelled {
                portrait = UIImage(data: thumb)
            }
        }
        .task {
            if let rows = try? await api.routes(connectors: false), !Task.isCancelled {
                agent = rows.first?.detail ?? ""
            }
        }
        .onChange(of: selected) { item in
            if let item { Task { await updateAvatar(item) } }
        }
    }

    private func library(_ kind: PhonePersonaAPI.Library, icon: String) -> some View {
        NavigationLink {
            PersonaLibrary(service: api, kind: kind, scope: model.agentInboxStore?.url.lastPathComponent)
        } label: {
            Label(kind.rawValue, systemImage: icon)
        }
    }

    private func updateAvatar(_ item: PhotosPickerItem) async {
        guard !saving, access.current else { return }
        saving = true
        avatarMessage = ""
        defer { selected = nil; saving = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else { throw RelayPhoneError.invalidResponse }
            let png = try await Task.detached(priority: .utility) {
                try PhonePersonaImage.png(data, limit: 768)
            }.value
            do {
                _ = try await access.personaAvatar(role: role, version: "", upload: png)
            } catch RelayPhoneError.refused {
                throw RelayPhoneError.refused
            } catch {
                // A lost write receipt may already be committed. Only read it back.
            }
            guard let saved = try? await access.personaAvatar(role: role, version: ""), saved == png else {
                avatarMessage = "未能确认头像保存结果，请稍后重新打开核对。"
                return
            }
            portrait = UIImage(data: saved)
            avatarMessage = "头像已更新。"
            model.reloadCatalogs(invalidated: true)
        } catch RelayPhoneError.refused {
            avatarMessage = "请检查电脑上的授权。"
        } catch {
            avatarMessage = "请选择一张不超过 5 MB 的 PNG、JPEG、GIF 或 WebP 图片。"
        }
    }
}

@MainActor
private struct PersonaRoutes: View {
    let service: PhonePersonaAPI
    let connectors: Bool
    @State private var rows: [PhonePersonaAPI.Entry]?
    @State private var errorText = ""
    @State private var reload = 0

    var body: some View {
        List {
            if !errorText.isEmpty { AgentRetry(message: errorText) { reload += 1 } }
            else if let rows {
                if rows.isEmpty { Text("这位角色还没有关联路线。") }
                ForEach(rows) { item in
                    VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
                        Text(item.title).font(.headline)
                        Text(item.detail).foregroundStyle(PhoneTheme.muted)
                    }.listRowBackground(PhoneTheme.surface)
                }
            } else { ProgressView() }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle(connectors ? "消息连接器" : "主控 Agent")
        .task(id: reload) {
            errorText = ""
            do { rows = try await service.routes(connectors: connectors) }
            catch { if !Task.isCancelled { errorText = agentFailure(error, item: "路线") } }
        }
    }
}

@MainActor
private struct PersonaEditor: View {
    let service: PhonePersonaAPI
    let expression: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: PhonePersonaAPI.Snapshot?
    @State private var edited = PhonePersonaAPI.Content()
    @State private var latest: PhonePersonaAPI.Snapshot?
    @State private var busy = false
    @State private var checking = false
    @State private var notice = ""
    @State private var confirmDiscard = false
    @State private var inspection = ""
    @State private var operation = UUID().uuidString

    private var changed: Bool { snapshot.map { $0.content != edited } ?? false }

    var body: some View {
        Form {
            if busy { ProgressView() }
            if !notice.isEmpty { Text(notice).font(.subheadline).foregroundStyle(PhoneTheme.muted) }
            if let snapshot {
                fields
                    .disabled(busy || snapshot.archived || checking)
                    .listRowBackground(PhoneTheme.surface)
                if let latest {
                    Section("电脑上的最新内容") {
                        Text(latest.content.text).textSelection(.enabled)
                        if expression { Text(latest.content.style) }
                        Button("使用电脑内容") { accept(latest) }
                        if !latest.archived {
                            Button("保留我的修改，继续编辑") {
                                if edited.text == snapshot.content.text { edited.text = latest.content.text }
                                if edited.style == snapshot.content.style { edited.style = latest.content.style }
                                self.snapshot = latest
                                self.latest = nil
                                checking = false
                                notice = ""
                                operation = UUID().uuidString
                            }
                        }
                    }
                }
                if checking {
                    Button("核对电脑内容") { Task { await read() } }.disabled(busy)
                } else {
                    Button("保存到电脑") { Task { await save(snapshot) } }
                        .disabled(busy || snapshot.archived || !changed)
                }
                if expression { extra }
            } else if !busy {
                Button("重新读取") { Task { await read() } }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle(expression ? "表达与语音" : "基础资料")
        .navigationBarBackButtonHidden(changed || busy)
        .interactiveDismissDisabled(changed || busy)
        .toolbar {
            if changed || busy {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("返回") { confirmDiscard = true }.disabled(busy)
                }
            }
        }
        .confirmationDialog("放弃未保存的修改？", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("放弃修改", role: .destructive) { dismiss() }
            Button("继续编辑", role: .cancel) {}
        }
        .task { if snapshot == nil { await read() } }
    }

    @ViewBuilder private var fields: some View {
        if expression {
            Section("语音唤醒") {
                TextEditor(text: $edited.text).frame(minHeight: 100).accessibilityLabel("每行一个唤醒词")
                Text("每行一个唤醒词。清空后将无法通过关键词唤醒角色。")
                    .font(.footnote).foregroundStyle(PhoneTheme.muted)
            }
            Section("文字表达") {
                TextField("语言风格技能地址", text: $edited.style, axis: .vertical)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onChange(of: edited.style) { _ in inspection = "" }
                Text("填写电脑上的技能地址。留空会关闭外发消息的风格检查。")
                    .font(.footnote).foregroundStyle(PhoneTheme.muted)
            }
        } else {
            Section("人格正文") {
                TextEditor(text: $edited.text).frame(minHeight: 320).accessibilityLabel("人格正文")
            }
        }
    }

    private var extra: some View {
        Section {
            if !edited.style.isEmpty && edited.style == snapshot?.content.style {
                Button("查看已保存的表达规则") { Task { await inspect(style: true) } }
            }
            Button("查看播报设置") { Task { await inspect(style: false) } }
            if !inspection.isEmpty { Text(inspection).textSelection(.enabled) }
        }.disabled(busy)
    }

    private func inspect(style: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            inspection = try await (style ? service.style(edited.style) : service.voice())
            if inspection.isEmpty { inspection = "暂无内容。" }
        } catch { inspection = agentFailure(error, item: "设置") }
    }

    private func accept(_ saved: PhonePersonaAPI.Snapshot) {
        snapshot = saved
        edited = saved.content
        checking = false
        latest = nil
        notice = saved.archived ? "角色已归档，当前只能查看。" : ""
        operation = UUID().uuidString
    }

    private func read() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let current = try await service.read(expression: expression)
            if !checking || current.content == edited { accept(current) }
            else { latest = current; notice = "请核对电脑上的内容后再编辑。" }
        } catch { notice = agentFailure(error, item: "角色配置") }
    }

    private func save(_ base: PhonePersonaAPI.Snapshot) async {
        guard !busy, !checking, changed else { return }
        busy = true
        defer { busy = false }
        do {
            let saved = try await service.save(edited, base: base, expression: expression, operation: operation)
            accept(saved)
            notice = "已保存到电脑。"
        } catch PhonePersonaAPI.Failure.invalidStyle {
            notice = PhonePersonaAPI.Failure.invalidStyle.localizedDescription
        } catch {
            checking = true
            notice = "尚未确认本次保存，请核对电脑内容。"
        }
    }
}

@MainActor
private struct PersonaLibrary: View {
    let service: PhonePersonaAPI
    let kind: PhonePersonaAPI.Library
    let scope: String?
    @State private var data: PhonePersonaAPI.Collection?
    @State private var selected: PhonePersonaAPI.Entry?
    @State private var query = ""
    @State private var reload = 0
    @State private var notice = ""
    @State private var busy = false
    @State private var checking = false

    private var filtered: [PhonePersonaAPI.Entry] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace)
        return (data?.entries ?? []).filter { item in
            let text = [item.title, item.id, item.detail].joined(separator: " ").lowercased()
            return words.allSatisfy { text.contains(String($0)) }
        }
    }

    var body: some View {
        List {
            if busy { ProgressView() }
            if !notice.isEmpty { Text(notice).font(.footnote).foregroundStyle(PhoneTheme.muted) }
            if let data {
                if data.skipped > 0 { Text("有 \(data.skipped) 项无法读取，其余项目仍可使用。").font(.footnote) }
                if kind == .pet {
                    NavigationLink("查看动作库") { PersonaText(title: "动作库") { try await service.animations() } }
                }
                if filtered.isEmpty { Text(query.isEmpty ? "暂无内容。" : "没有匹配结果。") }
                ForEach(filtered) { item in
                    row(item).listRowBackground(PhoneTheme.surface)
                }
            }
        }
        .searchable(text: $query, prompt: "搜索" + kind.rawValue)
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle(kind.rawValue)
        .toolbar {
            Button { reload += 1 } label: { Label("刷新", systemImage: "arrow.clockwise") }.disabled(busy)
        }
        .confirmationDialog(selected?.title ?? "", isPresented: Binding(get: { selected != nil },
                            set: { if !$0 { selected = nil } }), titleVisibility: .visible, presenting: selected) { item in
            Button(item.raw["enabled"] as? Bool == false ? "启用" : "停用") { Task { await toggle(item) } }
            Button("取消", role: .cancel) {}
        } message: { item in
            let action = item.raw["action"] as? PhoneAgentObject
            Text([item.detail, action?.field("message") ?? action?.field("template")].compactMap { $0 }.joined(separator: "\n"))
        }
        .task(id: reload) {
            busy = true
            defer { busy = false }
            do {
                data = try await service.library(kind)
                notice = ""
                checking = false
            } catch {
                notice = agentFailure(error, item: kind.rawValue)
                checking = true
            }
        }
    }

    @ViewBuilder private func row(_ item: PhonePersonaAPI.Entry) -> some View {
        switch kind {
        case .skills:
            NavigationLink {
                PersonaText(title: item.title) {
                    let detail = try await service.data(service.path + ["skills", item.id])
                    guard detail.field("id") == item.id, let document = detail["content"] as? String
                    else { throw RelayPhoneError.invalidResponse }
                    return document
                }
            } label: { label(item) }
        case .shortcuts:
            NavigationLink {
                PhonePersonaShortcut(service: service, item: item, scope: scope)
            } label: { label(item) }
        case .rules, .pet:
            Button { selected = item } label: {
                HStack {
                    label(item)
                    Spacer()
                    Image(systemName: item.raw["enabled"] as? Bool == false ? "circle" : "checkmark.circle.fill")
                        .foregroundStyle(PhoneTheme.accent)
                }
            }.disabled(busy || checking)
        }
    }

    private func label(_ item: PhonePersonaAPI.Entry) -> some View {
        VStack(alignment: .leading, spacing: PhoneLayout.tightSpace) {
            Text(item.title).font(.headline).foregroundStyle(PhoneTheme.heading)
            if !item.detail.isEmpty { Text(item.detail).font(.subheadline).foregroundStyle(PhoneTheme.muted) }
        }
    }

    private func toggle(_ item: PhonePersonaAPI.Entry) async {
        guard !busy, !checking else { return }
        busy = true
        defer { busy = false }
        do {
            data = try await service.toggle(item, in: kind, revision: data?.revision)
            notice = "已更新「\(item.title)」。"
        } catch {
            checking = true
            notice = "修改结果待核对，请刷新后查看。"
        }
    }
}

@MainActor
struct PersonaText: View {
    let title: String
    let load: () async throws -> String
    @State private var content: String?
    @State private var reload = 0
    @State private var notice = ""

    var body: some View {
        ScrollView {
            if !notice.isEmpty { AgentRetry(message: notice) { reload += 1 }.padding() }
            else if let content {
                Text(content.isEmpty ? "暂无内容。" : content)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding().textSelection(.enabled)
            } else { ProgressView().padding() }
        }
        .background(PhoneTheme.canvas)
        .navigationTitle(title)
        .task(id: reload) {
            notice = ""
            do { content = try await load() }
            catch { notice = agentFailure(error, item: title) }
        }
    }
}
