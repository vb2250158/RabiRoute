import SwiftUI

@MainActor
struct PhoneAgentListScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let clients: [PhoneAgentClient]
    @State private var installations: [PhoneAgentInstallation]?
    @State private var query = ""
    @State private var lastCheck = true
    @State private var loading = false
    @State private var failure: String?
    @State private var revision = 0

    private var matches: [PhoneAgentInstallation] {
        let rows = installations ?? clients.map { PhoneAgentInstallation(provider: $0.source.provider, label: $0.label) }
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return rows.filter { search.isEmpty || $0.id.localizedCaseInsensitiveContains(search) ||
            $0.label.localizedCaseInsensitiveContains(search) }
    }

    var body: some View {
        Group {
            if access.current {
                List {
                    Section {
                        if loading { ProgressView("正在核对安装状态…") }
                        if let failure {
                            AgentRetry(message: failure) { revision += 1 }
                        } else if installations == nil && !clients.isEmpty {
                            Text("来自会话目录，安装状态待确认。").foregroundStyle(PhoneTheme.muted)
                        } else if lastCheck && installations != nil {
                            Text("显示电脑上次检查的结果。点刷新可以重新检查。").foregroundStyle(PhoneTheme.muted)
                        }
                    }
                    .listRowBackground(PhoneTheme.surface)
                    if matches.isEmpty && !loading && failure == nil {
                        Text(query.isEmpty ? "这台电脑还没有已确认安装的 Agent。" : "没有匹配的 Agent。")
                    }
                    ForEach(matches) { row in
                        Section {
                            LabeledContent("Hook", value: row.hooks)
                            LabeledContent("MCP", value: row.mcp)
                            LabeledContent("额度统计", value: row.quota)
                        } header: {
                            Text(verbatim: row.label).textCase(nil)
                        }
                        .listRowBackground(PhoneTheme.surface)
                    }
                }
                .scrollContentBackground(.hidden)
                .background(PhoneTheme.canvas)
                .searchable(text: $query, prompt: "搜索 Agent")
                .task(id: revision) { await read(live: revision > 0) }
            } else { AgentConnectionNotice(model: model) }
        }
        .navigationTitle("Agent 列表")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { revision += 1 } label: { Label("重新检查安装状态", systemImage: "arrow.clockwise") }
                    .disabled(!access.current || loading)
            }
        }
    }

    private func read(live: Bool) async {
        loading = true
        failure = nil
        defer { if !Task.isCancelled { loading = false } }
        do {
            if !live {
                do {
                    let result = try await access.api.installations(clients: clients, cached: true)
                    guard access.current, !Task.isCancelled else { return }
                    if !result.isEmpty { installations = result; return }
                    if !clients.isEmpty { return }
                } catch RelayPhoneError.requestRejected(400) {
                    // A PC without a cached mode can still answer the original read.
                }
            }
            try Task.checkCancellation()
            let result = try await access.api.installations(clients: clients, cached: false)
            guard access.current, !Task.isCancelled else { return }
            installations = result
            lastCheck = false
        } catch {
            guard access.current, !Task.isCancelled else { return }
            if case RelayPhoneError.refused = error { installations = [] }
            failure = agentFailure(error, item: "安装状态")
        }
    }
}

@MainActor
struct PhoneAgentNewScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let clients: [PhoneAgentClient]
    let onCreated: (PhoneAgentThread) -> Void

    @State private var selected: String?
    @State private var workspace: String?
    @State private var filter = ""
    @State private var title = ""
    @State private var prompt = ""
    @State private var writing = false
    @State private var failure: String?
    @State private var uncertain: URL?
    @State private var confirmReview = false
    @State private var created: PhoneAgentThread?

    private var choice: PhoneAgentClient? {
        clients.first { $0.id == selected } ?? (clients.count == 1 ? clients.first : nil)
    }

    private var request: PhoneAgentCreation? {
        guard let choice else { return nil }
        return try? PhoneAgentCreation(client: choice, title: title, workspace: workspace,
                                       prompt: choice.sendsOnCreation ? prompt : "")
    }

    var body: some View {
        if !access.current {
            AgentConnectionNotice(model: model)
        } else if let created {
            PhoneAgentThreadScreen(model: model, access: access, target: created)
        } else {
            Form {
                Section("选择 Agent") {
                    ForEach(clients) { item in
                        option(item.label, isSelected: item.id == choice?.id) {
                            if item.id != choice?.id {
                                selected = item.id
                                workspace = nil
                                filter = ""
                                failure = nil
                            }
                        }
                    }
                }
                .listRowBackground(PhoneTheme.surface)
                if let choice {
                    if !choice.workspaces.isEmpty { workspaces(choice) }
                    Section {
                        TextField("会话标题", text: $title)
                        if choice.sendsOnCreation {
                            TextField("第一条消息", text: $prompt, axis: .vertical).lineLimit(2...6)
                        }
                    } footer: {
                        Text(choice.sendsOnCreation ? "WorkBuddy 会在新建时发送第一条消息。" : "新建后进入会话，写好消息再点发送。")
                    }
                    .listRowBackground(PhoneTheme.surface)
                    Section {
                        if title.utf16.count > 120 || (choice.sendsOnCreation && prompt.utf16.count > 12_000) {
                            Text("标题最多 120 个字符，第一条消息最多 12000 个字符。")
                        }
                        if let failure { Text(failure).foregroundStyle(PhoneTheme.muted) }
                        if uncertain != nil {
                            Text("上一次新建结果待确认，请先在电脑上核对会话列表。")
                            Button("已在电脑核对") { confirmReview = true }
                        } else if writing {
                            ProgressView("正在新建…")
                        } else {
                            Button(choice.sendsOnCreation ? "新建并发送" : "新建会话") { Task { await submit() } }
                                .disabled(request == nil)
                        }
                    }
                    .listRowBackground(PhoneTheme.surface)
                }
            }
            .disabled(writing)
            .scrollContentBackground(.hidden)
            .background(PhoneTheme.canvas)
            .navigationTitle("新建会话")
            .navigationBarTitleDisplayMode(.inline)
            .alert("确认已核对电脑上的会话？", isPresented: $confirmReview) {
                Button("取消", role: .cancel) {}
                Button("已核对") { Task { await reviewed() } }
            } message: {
                Text("如果会话已经新建，请返回列表打开它。确认后可以再次新建，不会自动发送。")
            }
        }
    }

    private func option(_ label: String, isSelected: Bool, choose: @escaping () -> Void) -> some View {
        Button(action: choose) {
            HStack {
                Text(verbatim: label).foregroundStyle(PhoneTheme.text)
                Spacer()
                if isSelected { Image(systemName: "checkmark").foregroundStyle(PhoneTheme.accent) }
            }
            .frame(minHeight: PhoneLayout.minTarget)
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func workspaces(_ choice: PhoneAgentClient) -> some View {
        Section("工作区") {
            option("使用电脑默认工作区", isSelected: workspace == nil) { workspace = nil }
            DisclosureGroup(workspace ?? "从已有会话选择") {
                TextField("搜索工作区", text: $filter)
                ForEach(choice.workspaces.filter { filter.isEmpty || $0.localizedCaseInsensitiveContains(filter) },
                        id: \.self) { path in
                    option(path, isSelected: workspace == path) { workspace = path }
                }
            }
        }
        .listRowBackground(PhoneTheme.surface)
    }

    private func submit() async {
        guard !writing, created == nil, uncertain == nil, access.current, let request,
              let url = access.creationURL(request) else { return }
        writing = true
        failure = nil
        defer { writing = false }
        do {
            let result = try await PhoneAgentCreationStore.shared.submit(request, api: access.api, at: url)
            guard access.current else { return }
            switch result {
            case .created(let thread):
                onCreated(thread)
                created = thread
            case .pending: uncertain = url
            case .refused(let reason): failure = reason
            }
        } catch { failure = "无法核对新建记录，请先查看电脑上的会话列表。" }
    }

    private func reviewed() async {
        guard access.current, let url = uncertain, !writing else { return }
        writing = true
        defer { writing = false }
        do {
            try await PhoneAgentCreationStore.shared.acknowledgeReview(at: url)
            uncertain = nil
            failure = nil
        } catch { failure = "无法更新核对状态，请稍后重试。" }
    }
}
