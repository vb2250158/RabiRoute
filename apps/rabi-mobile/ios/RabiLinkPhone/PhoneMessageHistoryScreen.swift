import SwiftUI

private typealias History = PhoneMessageHistory

@MainActor
struct PhoneMessageHistoryScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    @State private var access: PhoneAgentAccess?
    @State private var role: History.Role?
    @State private var choosing = false
    @State private var revision = 0
    @State private var status: String?

    var body: some View {
        VStack(spacing: 0) {
            Button {
                choosing = true
            } label: {
                HStack {
                    Image(systemName: "desktopcomputer")
                    Text([access?.name, role?.name].compactMap { $0 }.joined(separator: " · ").nonEmptyScope)
                        .lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.caption)
                }
                .frame(maxWidth: .infinity, minHeight: PhoneLayout.minTarget)
            }
            .accessibilityLabel("选择电脑和角色")
            if let access, access.current, let role {
                HistoryCatalog(model: model, access: access, role: role)
                    .id(ScopeKey(worker: access.workerId, guid: access.workerGuid, connection: access.connection, role: role.id))
            } else {
                Spacer()
                if let status {
                    Text(status).multilineTextAlignment(.center).foregroundStyle(PhoneTheme.muted).padding()
                    Button("刷新") { model.reloadCatalogs(); revision += 1 }
                } else {
                    ProgressView("正在读取角色…")
                }
                Spacer()
            }
        }
        .background(PhoneTheme.canvas)
        .navigationTitle("消息记录")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .sheet(isPresented: $choosing) {
            HistoryScopePicker(model: model, current: access, role: role) { next, selected in
                access = next
                role = selected
                choosing = false
            }
        }
        .onChange(of: model.connectionId) { _ in revision += 1 }
        .onChange(of: model.agentDirectoryVerified) { _ in revision += 1 }
        .onChange(of: model.agentComputers) { _ in
            if access?.current != true { revision += 1 }
        }
        .task(id: revision) { await openDefault() }
    }

    private struct ScopeKey: Hashable {
        let worker: String
        let guid: String
        let connection: UUID
        let role: String
    }

    private func openDefault() async {
        if access?.current == true && role != nil { return }
        status = nil
        let previous = access?.workerId
        role = nil
        guard let connection = model.connectionId, model.connected, model.agentDirectoryVerified else {
            status = "电脑列表待确认，请检查 RabiLink 连接。"
            return
        }
        let computer = model.agentComputers.first {
            $0.online && $0.guid?.isEmpty == false && (previous == nil || $0.id == previous)
        }
        guard let computer, let guid = computer.guid else {
            status = previous == nil ? "当前没有在线电脑。" : "这台电脑已离线，请选择其他电脑。"
            return
        }
        let next = PhoneAgentAccess(model: model, workerId: computer.id, workerGuid: guid, connection: connection)
        access = next
        do {
            let roles = try await History.roles(next.api)
            guard !Task.isCancelled, access === next, next.current else { return }
            role = roles.first
            if role == nil { status = "这台电脑暂无角色。" }
        } catch {
            if !Task.isCancelled && access === next { status = agentFailure(error, item: "角色") }
        }
    }
}

private extension String {
    var nonEmptyScope: String { isEmpty ? "选择电脑和角色" : self }
}

/// A single panel keeps the selected computer visible while choosing a role.
@MainActor
private struct HistoryScopePicker: View {
    @ObservedObject var model: PhoneConnectionModel
    let current: PhoneAgentAccess?
    let role: History.Role?
    let selected: (PhoneAgentAccess, History.Role) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var computerID: String?
    @State private var query = ""
    @State private var active: PhoneAgentAccess?
    @State private var roles: [History.Role] = []
    @State private var failure: String?
    @State private var revision = 0

    private var target: PhoneDirectory.Worker? {
        if let id = computerID ?? current?.workerId { return model.agentComputers.first { $0.id == id } }
        return model.agentComputers.first { $0.online }
    }

    private var computers: some View {
        List {
            Section("电脑") {
                ForEach(model.agentComputers, id: \.id) { pc in
                    let name = pc.name ?? pc.id
                    let ready = model.agentDirectoryVerified && pc.online && pc.guid?.isEmpty == false
                    if query.isEmpty || name.localizedCaseInsensitiveContains(query) || target?.id == pc.id {
                        Button {
                            query = ""
                            computerID = pc.id
                        } label: {
                            VStack(alignment: .leading, spacing: PhoneLayout.tightSpace) {
                                Text(name).foregroundStyle(target?.id == pc.id ? PhoneTheme.accent : PhoneTheme.text)
                                    .lineLimit(2)
                                if !ready {
                                    Text(model.agentDirectoryVerified && !pc.online ? "离线" : "待确认")
                                        .font(.caption).foregroundStyle(PhoneTheme.muted)
                                }
                            }
                            .frame(minHeight: PhoneLayout.minTarget)
                        }.disabled(!ready)
                    }
                }
                if model.agentComputers.isEmpty { Text("暂无电脑") }
            }.listRowBackground(PhoneTheme.surface)
        }.listStyle(.plain)
    }

    private var choices: some View {
        List {
            Section("角色") {
                if let failure {
                    AgentRetry(message: failure) { revision += 1 }
                } else if let active, active.current, active.workerId == target?.id {
                    let matches = roles.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
                    if matches.isEmpty { Text(roles.isEmpty ? "暂无角色" : "没有匹配的角色") }
                    ForEach(matches) { item in
                        Button {
                            if active.current { selected(active, item) }
                        } label: {
                            HStack {
                                Text(item.name).foregroundStyle(PhoneTheme.text)
                                if current?.workerId == active.workerId && role?.id == item.id {
                                    Image(systemName: "checkmark")
                                }
                            }
                            .frame(minHeight: PhoneLayout.minTarget)
                        }
                    }
                } else if target?.online == true && model.agentDirectoryVerified {
                    ProgressView()
                } else { Text("请选择在线电脑") }
            }.listRowBackground(PhoneTheme.surface)
        }.listStyle(.plain)
    }

    var body: some View {
        NavigationStack {
            HStack(spacing: 0) { computers; Divider(); choices }
                .navigationTitle("选择电脑和角色").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                    ToolbarItem(placement: .primaryAction) { Button("刷新") { model.reloadCatalogs(); revision += 1 } }
                }
                .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索电脑或角色")
                .task(id: Selection(pc: target, connection: model.connectionId, verified: model.agentDirectoryVerified, revision: revision)) {
                    active = nil
                    roles = []
                    failure = nil
                    guard let target, let guid = target.guid, let connection = model.connectionId,
                          model.canAccessAgent(workerId: target.id, workerGuid: guid, connection: connection) else { return }
                    let next = PhoneAgentAccess(model: model, workerId: target.id, workerGuid: guid, connection: connection)
                    do {
                        let contents = try await History.roles(next.api)
                        guard !Task.isCancelled, next.current else { return }
                        roles = contents
                        active = next
                    } catch {
                        if !Task.isCancelled { failure = agentFailure(error, item: "角色") }
                    }
                }
        }
    }

    private struct Selection: Equatable {
        let pc: PhoneDirectory.Worker?
        let connection: UUID?
        let verified: Bool
        let revision: Int
    }
}

@MainActor
private struct HistoryCatalog: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let role: History.Role
    @State private var channels = History.Channel.defaults
    @State private var channel = History.Channel.category("agent")
    @State private var channelError: String?
    @State private var revision = 0

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: PhoneLayout.snugSpace) {
                    ForEach(channels, id: \.self) { option in
                        Button(option.title) { channel = option }
                            .padding(.horizontal, PhoneLayout.compactSpace)
                            .frame(minHeight: PhoneLayout.minTarget)
                            .foregroundStyle(channel == option ? PhoneTheme.accent : PhoneTheme.muted)
                            .overlay(alignment: .bottom) {
                                if channel == option { Capsule().fill(PhoneTheme.accent).frame(height: 2) }
                            }
                            .accessibilityAddTraits(channel == option ? .isSelected : [])
                    }
                }.padding(.horizontal)
            }
            if let channelError {
                AgentRetry(message: channelError) { revision += 1 }.padding(.horizontal)
            }
            HistoryConversations(model: model, access: access, history: History(api: access.api, role: role, channel: channel))
                .id(channel)
        }
        .task(id: revision) {
            guard access.current else { return }
            do {
                let options = try await History.channels(access.api, role: role)
                guard !Task.isCancelled, access.current else { return }
                channelError = nil
                channels = options
                if !options.contains(channel) { channel = options[0] }
            } catch {
                if !Task.isCancelled { channelError = agentFailure(error, item: "消息渠道") }
            }
        }
    }
}

/// One request per display revision. A search, tab or scope change cancels the previous read.
@MainActor
private final class HistoryPages<Row: Identifiable>: ObservableObject {
    @Published private(set) var rows = [Row]()
    @Published private(set) var request = 0
    @Published private(set) var loading = false
    @Published private(set) var error: String?
    @Published private(set) var partial = false
    private(set) var next: String?
    private(set) var older = true
    private var paging = false
    private var finished: Int?

    func refresh() { paging = false; request += 1 }
    func more() { if !loading && next != nil { paging = true; request += 1 } }
    func retry() { request += 1 }

    func load(access: PhoneAgentAccess, item: String, transcript: Bool = false, debounce: Bool = false,
              fetch: (String?, Bool) async throws -> History.Page<Row>) async -> Bool {
        let ticket = request
        guard finished != ticket, access.current else { return false }
        loading = true
        error = nil
        let cursor = paging ? next : nil
        defer { if request == ticket { loading = false } }
        do {
            if debounce && cursor == nil { try await Task.sleep(for: .milliseconds(250)) }
            let page = try await fetch(cursor, cursor == nil || older)
            guard !Task.isCancelled, access.current, request == ticket else { return false }
            let previous = cursor == nil ? [] : rows
            var seen = Set<Row.ID>()
            let merged = transcript && page.older ? page.rows + previous : previous + page.rows
            rows = merged.filter { seen.insert($0.id).inserted }
            next = page.next
            older = page.older
            partial = page.partial
            finished = ticket
            return true
        } catch {
            guard !Task.isCancelled, request == ticket else { return false }
            if case RelayPhoneError.refused = error { rows = []; next = nil; paging = false }
            self.error = agentFailure(error, item: item)
            return false
        }
    }
}

@MainActor
private struct HistoryConversations: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let history: History
    var related: String?
    @State private var query = ""

    var body: some View {
        VStack(spacing: 0) {
            if related == nil {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(PhoneTheme.muted)
                    TextField("搜索会话或任务", text: $query)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .accessibilityLabel("清除搜索")
                    }
                }
                .padding(.horizontal).frame(minHeight: PhoneLayout.minTarget)
                .background(Color("MobileInput"), in: RoundedRectangle(cornerRadius: PhoneLayout.controlRadius))
                .padding(.horizontal).padding(.vertical, PhoneLayout.snugSpace)
            }
            let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
            HistoryConversationList(model: model, access: access, history: history, search: search, related: related)
                .id(history.channel.searchesLocally ? "" : search)
        }
    }
}

@MainActor
private struct HistoryConversationList: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let history: History
    let search: String
    let related: String?
    @StateObject private var pages = HistoryPages<History.Conversation>()

    private var rows: [History.Conversation] {
        guard history.channel.searchesLocally, !search.isEmpty else { return pages.rows }
        return pages.rows.filter { row in
            [row.title, row.source, row.preview].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(search) }
        }
    }

    var body: some View {
        Group {
            if access.current {
                List {
                    if pages.partial { Text("部分会话仍在读取，可下拉刷新。").foregroundStyle(PhoneTheme.muted) }
                    ForEach(rows) { item in
                        NavigationLink {
                            HistoryTranscript(model: model, access: access, history: history, conversation: item)
                        } label: {
                            VStack(alignment: .leading, spacing: PhoneLayout.tightSpace) {
                                HStack {
                                    Text(item.title).font(.headline).lineLimit(1)
                                    Spacer()
                                    if let date = item.date {
                                        Text(date.formatted(date: .numeric, time: .shortened))
                                            .font(.caption).foregroundStyle(PhoneTheme.muted)
                                    }
                                }
                                if let source = item.source { Text(source).font(.caption).lineLimit(1).truncationMode(.middle) }
                                if let preview = item.preview {
                                    Text(preview).font(.subheadline).foregroundStyle(PhoneTheme.muted).lineLimit(2)
                                }
                            }
                        }.listRowBackground(PhoneTheme.surface)
                    }
                    if let error = pages.error {
                        AgentRetry(message: error) { pages.retry() }
                    } else if pages.loading {
                        ProgressView()
                    } else {
                        if rows.isEmpty {
                            Text(search.isEmpty ? "暂无会话" : "没有匹配的会话").foregroundStyle(PhoneTheme.muted)
                        }
                        if pages.next != nil { Button("更多会话") { pages.more() } }
                    }
                }
                .listStyle(.plain).scrollContentBackground(.hidden)
                .scrollDismissesKeyboard(.immediately)
                .refreshable { pages.refresh() }
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button { pages.refresh() } label: { Label("刷新会话", systemImage: "arrow.clockwise") }
                    }
                }
                .task(id: pages.request) {
                    _ = await pages.load(access: access, item: "会话", debounce: !search.isEmpty) { cursor, _ in
                        try await history.conversations(search: search, cursor: cursor, related: related)
                    }
                }
            } else { Text("连接已变化，请返回消息记录。") }
        }
    }
}

@MainActor
private struct HistoryTranscript: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let history: History
    let conversation: History.Conversation
    @StateObject private var pages = HistoryPages<History.Message>()
    @State private var preview: AgentPicturePreview?
    @State private var showProgress = false

    var body: some View {
        Group {
            if access.current {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: PhoneLayout.baseSpace) {
                            if let source = conversation.source {
                                Text(source).font(.caption).foregroundStyle(PhoneTheme.muted).lineLimit(1)
                            }
                            if history.channel == .sessions {
                                Toggle("查看过程", isOn: $showProgress)
                                    .onChange(of: showProgress) { _ in pages.refresh() }
                            }
                            if let error = pages.error {
                                AgentRetry(message: error) { pages.retry() }
                            } else if pages.loading {
                                ProgressView()
                            } else if pages.rows.isEmpty {
                                Text("暂无消息").foregroundStyle(PhoneTheme.muted)
                            }
                            if pages.partial { Text("部分消息仍在读取。").font(.caption).foregroundStyle(PhoneTheme.muted) }
                            if pages.older && pages.next != nil { Button("加载更早的消息") { pages.more() }.disabled(pages.loading) }
                            ForEach(pages.rows) { row in
                                HistoryBubble(access: access, history: history, conversation: conversation, row: row) {
                                    preview = $0
                                }
                            }
                            if !pages.older && pages.next != nil { Button("更多消息") { pages.more() }.disabled(pages.loading) }
                        }
                        .padding()
                    }
                    .task(id: pages.request) {
                        let previous = pages.rows.first?.id
                        var prepend = false
                        let loaded = await pages.load(access: access, item: "消息正文", transcript: true) { cursor, older in
                            prepend = cursor != nil && older
                            return try await history.messages(conversation.id, cursor: cursor, older: older, progress: showProgress)
                        }
                        guard loaded, !Task.isCancelled else { return }
                        if prepend, let previous { proxy.scrollTo(previous, anchor: .top) }
                        else if pages.older, let last = pages.rows.last { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        if let label = history.channel.relatedTitle {
                            NavigationLink(label) {
                                HistoryConversations(model: model, access: access, history: history, related: conversation.id)
                                    .navigationTitle(label)
                            }
                        }
                        Button { pages.refresh() } label: { Label("刷新正文", systemImage: "arrow.clockwise") }
                    }
                }
                .sheet(item: $preview) { AgentPictureViewer(picture: $0) }
            } else { Text("连接已变化，请返回消息记录。") }
        }
        .background(PhoneTheme.canvas)
        .navigationTitle(conversation.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

@MainActor
private struct HistoryBubble: View {
    let access: PhoneAgentAccess
    let history: History
    let conversation: History.Conversation
    let row: History.Message
    let open: (AgentPicturePreview) -> Void
    @AppStorage(PhoneChatAppearance.fontSizeKey) private var size = PhoneChatAppearance.defaultFontSize
    @State private var fullText: String?
    @State private var attempt = 0
    @State private var reading = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: row.outgoing ? .trailing : .leading, spacing: PhoneLayout.snugSpace) {
            HStack {
                Text(row.sender).lineLimit(1)
                if let date = row.date { Text(date.formatted(date: .numeric, time: .standard)) }
            }
            .font(.caption).foregroundStyle(PhoneTheme.muted)
            let content = fullText ?? row.text
            if !content.isEmpty {
                PhoneAgentMarkdown(source: content, size: CGFloat(PhoneChatAppearance.clamped(size)))
                    .equatable()
                    .padding(PhoneLayout.baseSpace)
                    .background(row.outgoing ? PhoneTheme.accent.opacity(0.12) : PhoneTheme.surface,
                                in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
                    .textSelection(.enabled)
            }
            if !row.pictures.isEmpty { gallery }
            if let id = row.fullTextID, fullText == nil {
                Group {
                    if reading { ProgressView() }
                    else if let failure { AgentRetry(message: failure) { attempt += 1 } }
                    else { Button("查看全文") { attempt += 1 } }
                }
                .task(id: attempt) {
                    guard attempt > 0, access.current else { return }
                    reading = true
                    defer { reading = false }
                    do {
                        let value = try await history.fullText(id)
                        guard !Task.isCancelled, access.current else { return }
                        fullText = value
                    } catch {
                        if !Task.isCancelled { failure = agentFailure(error, item: "全文") }
                    }
                }
            }
        }
        .padding(row.outgoing ? .leading : .trailing, PhoneLayout.looseSpace)
        .frame(maxWidth: .infinity, alignment: row.outgoing ? .trailing : .leading)
    }

    private var gallery: some View {
        let single = row.pictures.count == 1
        return ForEach(Array(stride(from: 0, to: row.pictures.count, by: 3)), id: \.self) { start in
            AgentPictureRow(single: single) {
                ForEach(row.pictures[start..<min(start + 3, row.pictures.count)]) { picture in
                    AgentPictureTile(picture: picture, read: {
                        guard access.current else { throw RelayPhoneError.disconnected }
                        let bytes = try await access.api.historyImage(picture, inSessionID: conversation.id)
                        let preview = AgentPicturePreview(picture: picture, data: bytes)
                        let thumbnail = try await preview.decoded(maxPixel: single ? 840 : 432)
                        guard !Task.isCancelled, access.current else { throw RelayPhoneError.disconnected }
                        return (preview, thumbnail)
                    }, open: open)
                    .id(picture.token ?? picture.id)
                }
            }
        }
    }
}
