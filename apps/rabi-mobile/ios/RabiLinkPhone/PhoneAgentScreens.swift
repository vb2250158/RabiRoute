import SwiftUI

@MainActor
struct PhoneAgentServicesScreen: View {
    @ObservedObject private var model: PhoneConnectionModel
    @StateObject private var access: PhoneAgentAccess
    @State private var directory: PhoneAgentDirectory?
    @State private var search = ""
    @State private var loading = false
    @State private var failure: String?
    @State private var loadMore = false
    @State private var revision = 0
    @State private var finishedRevision: Int?
    @State private var advanced = false

    init(model: PhoneConnectionModel, workerId: String, workerGuid: String, connectionId: UUID) {
        self.model = model
        _access = StateObject(wrappedValue: PhoneAgentAccess(model: model, workerId: workerId,
                                                            workerGuid: workerGuid, connection: connectionId))
    }

    private var matches: [PhoneAgentThread] {
        let rows = directory?.rows ?? []
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        if query.isEmpty { return rows }
        return rows.filter {
            $0.title.localizedCaseInsensitiveContains(query) || $0.owner.localizedCaseInsensitiveContains(query) ||
                $0.workspace.localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        Group {
            if access.current {
                List {
                    Section {
                        if let directory {
                            let choices = directory.clients.filter(\.canCreate)
                            if !choices.isEmpty {
                                NavigationLink {
                                    PhoneAgentNewScreen(model: model, access: access, clients: choices) { thread in
                                        self.directory?.includeCreated(thread)
                                    }
                                } label: {
                                    Label("新建会话", systemImage: "square.and.pencil")
                                }
                            }
                        }
                        NavigationLink {
                            PhoneAgentListScreen(model: model, access: access, clients: directory?.clients ?? [])
                        } label: {
                            Label("Agent 列表", systemImage: "list.bullet.rectangle")
                        }
                        NavigationLink {
                            PhoneAgentUsageScreen(model: model, access: access)
                        } label: {
                            Label("查看用量", systemImage: "chart.bar")
                        }
                        Button { advanced = true } label: {
                            Label("高级网页版", systemImage: "safari")
                        }
                    } footer: {
                        Text("管理插件和跨电脑配置时可打开高级网页版，需要联网。")
                    }
                    .listRowBackground(PhoneTheme.surface)
                    Section {
                        if let failure {
                            AgentRetry(message: failure) { refresh() }
                        } else if !loading, let directory {
                            if !directory.unavailable.isEmpty {
                                Text("暂未连接：" + directory.unavailable.joined(separator: "、"))
                                    .font(.subheadline).foregroundStyle(PhoneTheme.muted)
                            }
                            if matches.isEmpty {
                                if !search.isEmpty { Text("已加载的会话中没有匹配结果。") }
                                else if directory.ready && directory.unavailable.isEmpty { Text("还没有会话。") }
                                else { AgentRetry(message: "电脑暂未返回会话。") { refresh() } }
                            }
                        }
                        ForEach(matches) { row in
                            NavigationLink {
                                PhoneAgentThreadScreen(model: model, access: access, target: row)
                            } label: {
                                AgentSessionRow(row: row)
                            }
                        }
                        if loading {
                            ProgressView(directory == nil ? "正在读取会话…" : "正在更新会话…")
                        } else if directory?.next != nil {
                            Button("加载更多会话") { refresh(more: true) }
                        }
                    } header: {
                        Text("Agent 会话")
                    }
                    .listRowBackground(PhoneTheme.surface)
                }
                .searchable(text: $search, prompt: "搜索会话、Agent 或项目")
                .scrollContentBackground(.hidden)
                .background(PhoneTheme.canvas)
                .refreshable { await read(more: false) }
                .task(id: revision) {
                    guard finishedRevision != revision else { return }
                    await read(more: loadMore)
                }
            } else {
                AgentConnectionNotice(model: model)
            }
        }
        .navigationTitle(access.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { refresh() } label: { Label("刷新会话", systemImage: "arrow.clockwise") }
                    .disabled(loading || !access.current)
            }
        }
        .navigationDestination(isPresented: $advanced) {
            PhoneAdvancedAgentScreen(model: model, workerId: access.workerId, workerGuid: access.workerGuid,
                                     connectionId: access.connection)
        }
    }

    private func refresh(more: Bool = false) {
        loadMore = more
        revision += 1
    }

    private func read(more: Bool) async {
        guard !loading, access.current else { return }
        loading = true
        failure = nil
        defer {
            loading = false
            if !Task.isCancelled { finishedRevision = revision }
        }
        do {
            let result: PhoneAgentDirectory
            if more, let directory { result = try await access.api.more(directory) }
            else { result = try await access.api.overview() }
            guard !Task.isCancelled, access.current else { return }
            directory = result
        } catch {
            guard !Task.isCancelled, access.current else { return }
            if case RelayPhoneError.refused = error { directory = nil }
            failure = agentFailure(error, item: "会话列表")
        }
    }
}

private struct AgentSessionRow: View {
    let row: PhoneAgentThread

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneLayout.compactSpace) {
            Text(row.title).foregroundStyle(PhoneTheme.heading).lineLimit(2)
            HStack(spacing: PhoneLayout.snugSpace) {
                if row.state == "running" {
                    Text("进行中").foregroundStyle(PhoneTheme.accent)
                } else if row.state == "waiting" {
                    Text("待回复").foregroundStyle(PhoneTheme.accent)
                }
                Text([row.owner, row.workspace].filter { !$0.isEmpty }.joined(separator: " · ")).lineLimit(1)
                Spacer(minLength: 0)
                if let updated = row.updated {
                    Text(updated, format: .dateTime.month().day().hour().minute()).lineLimit(1)
                }
            }
            .font(.system(size: PhoneLayout.labelText))
            .foregroundStyle(PhoneTheme.muted)
        }
        .padding(.vertical, PhoneLayout.tightSpace)
    }
}

@MainActor
struct PhoneAgentUsageScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    @State private var days = 7
    @State private var revision = 0
    @State private var attemptedRevision = 0
    @State private var usage: PhoneAgentUsage?
    @State private var error: String?
    @State private var loading = false

    init(model: PhoneConnectionModel, access: PhoneAgentAccess, days: Int = 7) {
        self.model = model
        self.access = access
        _days = State(initialValue: days)
    }

    var body: some View {
        Group {
            if access.current {
                List {
                    Section {
                        Picker("统计范围", selection: $days) {
                            Text("今天").tag(1)
                            Text("近 7 天").tag(7)
                            Text("近 30 天").tag(30)
                        }
                        .pickerStyle(.segmented)
                        if let error { AgentRetry(message: error) { revision += 1 } }
                        if loading { ProgressView("正在读取用量…") }
                    }
                    .listRowBackground(PhoneTheme.surface)
                    if let usage, usage.period.dates.count == days {
                        summary(usage)
                    }
                }
                .scrollContentBackground(.hidden)
                .background(PhoneTheme.canvas)
                .task(id: [days, revision]) { await read() }
            } else { AgentConnectionNotice(model: model) }
        }
        .navigationTitle("用量")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { revision += 1 } label: { Label("刷新用量", systemImage: "arrow.clockwise") }
                    .disabled(loading || !access.current)
            }
        }
    }

    @ViewBuilder
    private func summary(_ value: PhoneAgentUsage) -> some View {
        Section("Token 用量") {
            if value.collecting {
                Text("电脑正在更新统计，稍后可刷新。").foregroundStyle(PhoneTheme.muted)
            }
            if value.partial { Text("仅包含已读取的记录。").foregroundStyle(PhoneTheme.muted) }
            if value.hasReport {
                LabeledContent("合计", value: (value.input + value.output).formatted())
                LabeledContent("输入", value: value.input.formatted())
                LabeledContent("输出", value: value.output.formatted())
            }
        }
        .listRowBackground(PhoneTheme.surface)
        if !value.byAgent.isEmpty {
            Section("按 Agent") {
                ForEach(value.byAgent.keys.sorted { value.byAgent[$0, default: 0] > value.byAgent[$1, default: 0] }, id: \.self) { agent in
                    LabeledContent(agent, value: value.byAgent[agent, default: 0].formatted())
                }
            }
            .listRowBackground(PhoneTheme.surface)
            if days > 1 {
                Section("每日用量") {
                    let peak = max(1, value.byDay.values.max() ?? 0)
                    ForEach(value.period.dates.reversed(), id: \.self) { day in
                        let count = value.byDay[day, default: 0]
                        VStack(spacing: PhoneLayout.tightSpace) {
                            LabeledContent(String(day.suffix(5)), value: count.formatted())
                            ProgressView(value: Double(count), total: Double(peak))
                                .accessibilityHidden(true)
                        }
                    }
                }
                .listRowBackground(PhoneTheme.surface)
            }
        }
    }

    private func read() async {
        let period = PhoneAgentUsage.Period(days: days)
        let force = attemptedRevision != revision
        attemptedRevision = revision
        error = nil
        if usage?.period != period { usage = nil }
        if !force, let recent = access.recentUsage.value(for: period) {
            usage = recent
            loading = false
            return
        }
        loading = true
        defer { if !Task.isCancelled { loading = false } }
        do {
            for retry in 0...2 {
                if retry > 0 { try await Task.sleep(for: .seconds(2 * retry)) }
                let value = try await access.api.usage(period)
                guard !Task.isCancelled, access.current, days == period.dates.count else { return }
                usage = value
                if value.hasReport {
                    access.recentUsage.remember(value)
                    break
                }
            }
        } catch {
            guard !Task.isCancelled, access.current else { return }
            if case RelayPhoneError.refused = error { usage = nil }
            self.error = agentFailure(error, item: "用量")
        }
    }
}

@MainActor
struct AgentConnectionNotice: View {
    @ObservedObject var model: PhoneConnectionModel

    var body: some View {
        VStack(spacing: PhoneLayout.baseSpace) {
            Text("电脑连接已变化，请返回电脑列表重新选择。").multilineTextAlignment(.center)
            if model.connected { Button("刷新电脑列表") { model.reloadCatalogs() } }
        }
        .padding()
    }
}

struct AgentRetry: View {
    let message: String
    let retry: () -> Void
    var body: some View {
        HStack {
            Text(message).foregroundStyle(PhoneTheme.muted)
            Spacer()
            Button("重试", action: retry).buttonStyle(.borderless)
        }
    }
}

func agentFailure(_ error: Error, item: String) -> String {
    switch error {
    case RelayPhoneError.refused: return "请检查这台电脑的登录与授权。"
    case RelayPhoneError.disconnected: return "请返回电脑列表重新选择。"
    case RelayPhoneError.requestRejected(404): return "未找到\(item)，请刷新或查看高级网页版。"
    default: return "暂时无法读取\(item)，请检查电脑和网络连接。"
    }
}
