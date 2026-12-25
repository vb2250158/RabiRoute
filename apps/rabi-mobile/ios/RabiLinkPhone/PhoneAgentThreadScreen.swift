import SwiftUI
import ImageIO
import UIKit
import UniformTypeIdentifiers

@MainActor
struct PhoneAgentThreadScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let access: PhoneAgentAccess
    let target: PhoneAgentThread
    @AppStorage(PhoneChatAppearance.fontSizeKey) private var fontSize = PhoneChatAppearance.defaultFontSize
    @Environment(\.scenePhase) private var scenePhase

    @State private var timeline = PhoneAgentHistory.Timeline()
    @State private var draft = ""
    @State private var draftStorage: (account: URL, key: String)?
    @State private var restoredDraft: String?
    @State private var selected: URL?
    @State private var choosing = false
    @State private var reading = false
    @State private var writing = false
    @State private var loaded = false
    @State private var checkedOutbox = false
    @State private var pending = false
    @State private var notice: String?
    @State private var error: String?
    @State private var revision = 0
    @State private var paging = false
    @State private var checkLatest = false
    @State private var followTail = true
    @State private var showProgress = false
    @State private var expandedProgress = Set<String>()
    @State private var imageCache = NSCache<NSString, NSData>()
    @State private var openedPicture: AgentPicturePreview?
    @State private var scrollRevision = 0
    @State private var submitted: Submitted?

    private struct Submitted {
        let text: String
        let file: URL?
        let signature: String
        let caption: String
    }

    private var canSend: Bool {
        access.current && loaded && checkedOutbox && !writing && !pending &&
            (selected != nil || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        Group {
            if access.current {
                conversation
                    .safeAreaInset(edge: .bottom, spacing: 0) { composer }
                    .task(id: revision) { await readAndObserve() }
                    .onChange(of: scenePhase) { phase in
                        if phase == .background { saveDraft() }
                        if phase == .active && loaded && !reading && !writing &&
                            (pending || timeline.messages.last?.user == true || target.state == "running") {
                            refresh(recentOnly: true)
                        }
                    }
                    .fileImporter(isPresented: $choosing, allowedContentTypes: [.data]) { result in
                        guard access.current else { return }
                        if case .success(let url) = result { selected = url; notice = nil }
                    }
                    .sheet(item: $openedPicture) { picture in
                        AgentPictureViewer(picture: picture)
                    }
            } else { AgentConnectionNotice(model: model) }
        }
        .navigationTitle(target.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .navigationBarTrailing) {
                if target.source.provider == "dsh" || (target.source.host && target.source.provider == "codex") {
                    Button {
                        showProgress.toggle()
                        if showProgress { refresh() }
                    } label: {
                        Label(showProgress ? "隐藏过程" : "查看过程",
                              systemImage: showProgress ? "list.bullet.circle.fill" : "list.bullet.circle")
                    }
                    .disabled(!access.current)
                }
                Button { refresh() } label: { Label("刷新消息", systemImage: "arrow.clockwise") }
                    .disabled(reading || !access.current)
            }
        }
        .onAppear {
            imageCache.totalCostLimit = 32 * 1024 * 1024
            imageCache.countLimit = 24
            if draftStorage == nil, let key = access.receiptURL(target)?.lastPathComponent,
               let account = model.agentInboxStore?.url {
                draftStorage = (account, key)
                guard draft.isEmpty else { return }
                draft = model.inbox.drafts[key, default: ""]
                restoredDraft = draft
            }
        }
        .task(id: draft) {
            if draft != restoredDraft { restoredDraft = nil }
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            saveDraft()
        }
        .onChange(of: access.current) {
            if !$0 {
                openedPicture = nil
                imageCache.removeAllObjects()
                saveDraft()
            }
        }
        .onDisappear { saveDraft() }
    }

    private func saveDraft() {
        // Loss of connectivity disables delivery, not local editing. Never write into another account.
        guard let draftStorage, model.agentInboxStore?.url == draftStorage.account else { return }
        model.saveDraft(draft, key: draftStorage.key)
    }

    private var conversation: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: PhoneLayout.baseSpace) {
                    if timeline.next?.older == true {
                        Button("加载更早的消息") { refresh(page: true) }.disabled(reading)
                    }
                    if !loaded && reading {
                        ProgressView("正在读取消息…")
                    } else if loaded && !timeline.messages.contains(where: { showProgress || !$0.progress }) {
                        Text("这一页暂无公开消息。").foregroundStyle(PhoneTheme.muted)
                    }
                    ForEach(timeline.rows) { row in
                        if row.first.progress {
                            if showProgress { progress(row) }
                        } else {
                            bubble(row.first)
                        }
                    }
                    if timeline.next?.older == false {
                        Button("加载后续消息") { refresh(page: true) }.disabled(reading)
                    }
                    Color.clear.frame(height: 1).id("end-of-chat")
                        .onAppear { followTail = true }
                        .onDisappear { followTail = false }
                }
                .padding(.horizontal, PhoneLayout.comfortableSpace)
                .padding(.vertical, PhoneLayout.baseSpace)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(PhoneTheme.canvas)
            .overlay(alignment: .bottomTrailing) {
                if !followTail && !timeline.messages.isEmpty {
                    Button { reader.scrollTo("end-of-chat", anchor: .bottom) } label: {
                        Label("回到底部", systemImage: "arrow.down.circle.fill")
                    }
                    .buttonStyle(.borderedProminent)
                    .padding(PhoneLayout.snugSpace)
                }
            }
            .onChange(of: scrollRevision) { _ in reader.scrollTo("end-of-chat", anchor: .bottom) }
        }
    }

    private var messageSize: CGFloat { CGFloat(PhoneChatAppearance.clamped(fontSize)) }

    @ViewBuilder private func progress(_ row: PhoneAgentHistory.Row) -> some View {
        if row.first.pictures.isEmpty {
            textProgress(row)
        } else {
            let pictures = row.updates.flatMap(\.pictures)
            VStack(alignment: .leading, spacing: PhoneLayout.tightSpace) {
                Label("已查看 \(pictures.count) 张图片", systemImage: "photo.on.rectangle")
                    .font(.subheadline).foregroundStyle(PhoneTheme.muted)
                ForEach(row.updates) { update in
                    if !update.text.isEmpty {
                        PhoneAgentMarkdown(source: update.text, size: messageSize).equatable()
                    }
                }
                gallery(pictures)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func textProgress(_ row: PhoneAgentHistory.Row) -> some View {
        let expanded = row.updates.contains { expandedProgress.contains($0.id) }
        let latest = row.updates.last
        return VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
            Button {
                if expanded { expandedProgress.subtract(row.updates.map(\.id)) }
                else { expandedProgress.insert(row.id) }
            } label: {
                Label("\(row.updates.count) 条进展", systemImage: expanded ? "chevron.down" : "chevron.right")
                    .font(.subheadline)
                    .frame(minHeight: PhoneLayout.minTarget)
            }
            .accessibilityValue(expanded ? "已展开" : "已收起")
            if expanded {
                ForEach(row.updates) { update in
                    PhoneAgentMarkdown(source: update.text, size: max(PhoneLayout.labelText, messageSize - 1))
                        .equatable()
                }
            } else if let latest, timeline.messages.last?.id == latest.id, target.state == "running" {
                PhoneAgentMarkdown(source: latest.text, size: max(PhoneLayout.labelText, messageSize - 1))
                    .equatable().lineLimit(4)
            }
        }
        .padding(.horizontal, PhoneLayout.baseSpace)
        .padding(.bottom, expanded ? PhoneLayout.baseSpace : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
    }

    private func bubble(_ message: PhoneAgentHistory.Message) -> some View {
        VStack(alignment: message.user ? .trailing : .leading, spacing: PhoneLayout.tightSpace) {
            Text(message.user ? "我" : target.owner)
                .font(.system(size: PhoneLayout.labelText))
                .foregroundStyle(PhoneTheme.muted)
            if !message.text.isEmpty {
                PhoneAgentMarkdown(source: message.text, size: messageSize)
                    .equatable()
                    .padding(PhoneLayout.baseSpace)
                    .background(message.user ? PhoneTheme.accent.opacity(0.14) : PhoneTheme.surface,
                                in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
            }
            if !message.pictures.isEmpty { gallery(message.pictures, user: message.user) }
        }
        .padding(message.user ? .leading : .trailing, PhoneLayout.looseSpace)
        .frame(maxWidth: .infinity, alignment: message.user ? .trailing : .leading)
    }

    private func gallery(_ pictures: [PhoneAgentHistory.Picture], user: Bool = false) -> some View {
        let single = pictures.count == 1
        return LazyVStack(alignment: user ? .trailing : .leading, spacing: PhoneLayout.compactSpace) {
            ForEach(Array(stride(from: 0, to: pictures.count, by: 3)), id: \.self) { start in
                AgentPictureRow(single: single) {
                    ForEach(pictures[start..<min(start + 3, pictures.count)]) { picture in
                        tile(picture, single: single)
                    }
                }
            }
        }
    }

    private func tile(_ picture: PhoneAgentHistory.Picture, single: Bool) -> some View {
        let key = access.workerGuid + ":" + target.id + ":" + (picture.token ?? picture.id)
        return AgentPictureTile(picture: picture, read: {
            guard access.current else { throw RelayPhoneError.disconnected }
            let data: Data
            if let cached = imageCache.object(forKey: key as NSString) {
                data = cached as Data
            } else {
                data = try await access.api.historyImage(picture, in: target)
            }
            let preview = AgentPicturePreview(picture: picture, data: data)
            let thumbnail = try await preview.decoded(maxPixel: single ? 840 : 432)
            try Task.checkCancellation()
            guard access.current else { throw RelayPhoneError.disconnected }
            imageCache.setObject(data as NSData, forKey: key as NSString, cost: data.count)
            return (preview, thumbnail)
        }, open: { openedPicture = $0 })
        .id(picture.id + ":" + key)
    }

    private var composer: some View {
        VStack(spacing: PhoneLayout.compactSpace) {
            if let error {
                AgentRetry(message: error) { refresh() }.font(.subheadline)
            }
            if writing {
                ProgressView(pending ? "正在核对回执…" : "正在发送…")
            } else if pending {
                HStack {
                    Text("发送结果待确认").font(.subheadline)
                    Spacer()
                    Button("核对回执") { Task { await check(manual: true) } }
                }
            } else if let notice {
                Text(notice).font(.subheadline).foregroundStyle(PhoneTheme.muted)
            }
            if let selected {
                HStack {
                    Text(selected.lastPathComponent).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Button("移除") { self.selected = nil }.disabled(writing || pending)
                }
            }
            HStack(alignment: .bottom, spacing: PhoneLayout.snugSpace) {
                if target.source.host {
                    Button { choosing = true } label: {
                        Image(systemName: "paperclip").frame(width: PhoneLayout.minTarget, height: PhoneLayout.minTarget)
                    }
                    .accessibilityLabel("选择附件")
                    .disabled(writing || pending)
                }
                TextField("输入消息", text: $draft, axis: .vertical)
                    .lineLimit(1...5)
                    .textFieldStyle(.roundedBorder)
                    .frame(minHeight: PhoneLayout.minTarget)
                Button { Task { await submit() } } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.title)
                        .frame(width: PhoneLayout.minTarget, height: PhoneLayout.minTarget)
                }
                .accessibilityLabel("发送")
                .disabled(!canSend)
            }
        }
        .padding(.horizontal, PhoneLayout.baseSpace)
        .padding(.vertical, PhoneLayout.snugSpace)
        .background(PhoneTheme.surface)
    }

    private func refresh(page: Bool = false, recentOnly: Bool = false) {
        paging = page
        checkLatest = recentOnly
        revision += 1
    }

    private func readAndObserve() async {
        let cursor = paging ? timeline.next : nil
        let tail = checkLatest
        paging = false
        checkLatest = false
        await read(cursor: cursor, poll: tail)
        guard !Task.isCancelled, access.current else { return }
        if !writing && (!checkedOutbox || pending) { await check(manual: false) }
        // Only a visible active conversation needs follow-up reads. Never walk a forward-only history.
        guard cursor?.older != false, loaded, error == nil, timeline.next?.older != false,
              target.state == "running" || pending || timeline.messages.last?.user == true else { return }
        let initial = timeline.messages.last?.id
        for delay in [4, 8, 16, 30] {
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard scenePhase == .active, access.current, !Task.isCancelled, !writing else { return }
            await read(cursor: nil, poll: true)
            guard !Task.isCancelled, access.current else { return }
            if pending { await check(manual: false) }
            if !pending && (error != nil || (timeline.messages.last?.user == false &&
                timeline.messages.last?.progress == false && timeline.messages.last?.id != initial)) { return }
        }
    }

    private func read(cursor: PhoneAgentHistory.Cursor?, poll: Bool = false) async {
        reading = true
        defer { if !Task.isCancelled { reading = false } }
        do {
            let progress = showProgress
            let tail = poll && timeline.canReadTail(target, progress: progress)
            let result = try await access.api.history(target, cursor: cursor, includeProgress: progress, recentOnly: tail)
            guard !Task.isCancelled, access.current else { return }
            let shouldScroll = !loaded || (followTail && cursor?.older != true)
            let before = timeline.messages.last?.id
            if !tail {
                timeline.accept(result, cursor: cursor)
            } else if !timeline.acceptTail(result) {
                let full = try await access.api.history(target, includeProgress: progress)
                guard !Task.isCancelled, access.current else { return }
                timeline.accept(full, cursor: nil)
            }
            loaded = true
            error = nil
            if shouldScroll, before != timeline.messages.last?.id { scrollRevision += 1 }
        } catch {
            guard !Task.isCancelled, access.current else { return }
            if case RelayPhoneError.refused = error {
                timeline = .init()
                openedPicture = nil
                imageCache.removeAllObjects()
                loaded = false
                expandedProgress.removeAll()
            }
            self.error = agentFailure(error, item: "会话消息")
        }
    }

    private func submit() async {
        guard canSend, let store = model.agentInboxStore, let url = access.receiptURL(target) else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let file = selected
        writing = true
        saveDraft()
        notice = nil
        defer { writing = false }
        do {
            let (message, signature) = try await PhoneAgentMessage.prepare(text: text, file: file, store: store)
            guard access.current, !Task.isCancelled else { return }
            submitted = Submitted(text: text, file: file, signature: signature, caption: message.caption)
            let result = try await PhoneAgentOutbox.shared.submit(message, signature: signature, to: target, at: url, api: access.api)
            guard access.current else { return }
            apply(result)
            if result.receipt == .sent || result.receipt == .pending { refresh(recentOnly: true) }
        } catch RelayPhoneError.attachmentSize {
            notice = "请选择非空且不超过 10 MiB 的附件。"
        } catch RelayPhoneError.attachmentUnavailable {
            notice = "无法读取附件，请重新选择。"
        } catch {
            checkedOutbox = false
            self.error = "无法确认发送记录，请先刷新。"
        }
    }

    private func check(manual: Bool) async {
        guard let url = access.receiptURL(target), !writing else { return }
        writing = true
        defer { writing = false }
        do {
            let identifiers = Set(timeline.messages.filter { $0.user && $0.id.hasPrefix("webchat-") }.map(\.id))
            let result = try await PhoneAgentOutbox.shared.check(target, at: url, manual: manual,
                                                                history: identifiers, api: access.api)
            guard access.current, !Task.isCancelled else { return }
            checkedOutbox = true
            if let result { apply(result) }
            else { pending = false }
        } catch {
            checkedOutbox = false
            if !Task.isCancelled { self.error = "无法读取发送记录，请先刷新。" }
        }
    }

    private func apply(_ result: PhoneAgentOutbox.Result) {
        pending = result.receipt == .pending
        switch result.receipt {
        case .sent:
            if let original = submitted, original.signature == result.record.signature {
                timeline.addSent(result.record.id, text: original.caption)
                if draft.trimmingCharacters(in: .whitespacesAndNewlines) == original.text { draft = "" }
                if selected == original.file { selected = nil }
                scrollRevision += 1
            } else if submitted == nil, let restoredDraft, restoredDraft == draft, selected == nil,
                      PhoneAgentMessage.matchesText(restoredDraft, signature: result.record.signature) {
                // A reply can be confirmed after reopening. Preserve any newer edit or attachment.
                draft = ""
            }
            saveDraft()
            submitted = nil
            notice = "已发送"
            PhoneMotion.feedback(.medium)
        case .notSent(let reason):
            submitted = nil
            notice = reason
        case .pending: notice = nil
        }
    }
}

/// Keep original bytes only for visible pictures and in the bounded, thread-local cache.
private struct AgentPicturePreview: Identifiable {
    let picture: PhoneAgentHistory.Picture
    let data: Data
    var id: String { picture.id }

    // Decode off the main actor. A large attachment should not allocate its full bitmap in the timeline.
    func decoded(maxPixel: Int) async throws -> UIImage {
        try Task.checkCancellation()
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw RelayPhoneError.invalidResponse }
        try Task.checkCancellation()
        return UIImage(cgImage: bitmap)
    }
}

/// Give each image its natural share of the row. Only placeholders need an assumed ratio.
private struct AgentPictureRow: Layout {
    let single: Bool
    struct Ratio: LayoutValueKey { static let defaultValue: CGFloat = 16.0 / 9.0 }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let gaps = CGFloat(subviews.count - 1) * PhoneLayout.compactSpace
        let maxWidth: CGFloat = single ? 224 : 144 * CGFloat(subviews.count) + gaps
        let width = min(maxWidth, proposal.width ?? maxWidth)
        let ratios = subviews.reduce(CGFloat.zero) { $0 + $1[Ratio.self] }
        let height = min(single ? 280 : 144, max(0, width - gaps) / ratios)
        return CGSize(width: height * ratios + gaps, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for item in subviews {
            let width = bounds.height * item[Ratio.self]
            item.place(at: CGPoint(x: x, y: bounds.minY), anchor: .topLeading,
                       proposal: ProposedViewSize(width: width, height: bounds.height))
            x += width + PhoneLayout.compactSpace
        }
    }
}

@MainActor
private struct AgentPictureTile: View {
    let picture: PhoneAgentHistory.Picture
    let read: @MainActor () async throws -> (AgentPicturePreview, UIImage)
    let open: @MainActor (AgentPicturePreview) -> Void
    @State private var loaded: (AgentPicturePreview, UIImage)?
    @State private var failed = false
    @State private var attempt = 0
    @State private var ratio = AgentPictureRow.Ratio.defaultValue

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PhoneLayout.controlRadius, style: .continuous)
        ZStack {
            if let (preview, thumbnail) = loaded {
                Button { open(preview) } label: {
                    Image(uiImage: thumbnail).resizable().scaledToFit().clipShape(shape)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("查看大图，\(picture.name ?? "图片")")
            } else {
                PhoneTheme.surface.overlay {
                    if picture.token == nil {
                        Text("图片已失效").font(.caption).foregroundStyle(PhoneTheme.muted)
                    } else if failed {
                        Button { failed = false; attempt += 1 } label: {
                            Label("重试", systemImage: "arrow.clockwise").frame(minHeight: PhoneLayout.minTarget)
                        }
                        .accessibilityLabel("图片加载失败，点按重试")
                    } else {
                        ProgressView().accessibilityLabel("正在加载图片")
                    }
                }.clipShape(shape)
            }
        }
        .layoutValue(key: AgentPictureRow.Ratio.self, value: ratio)
        .task(id: attempt) {
            guard picture.token != nil, loaded == nil, !failed else { return }
            do {
                let result = try await read()
                guard !Task.isCancelled else { return }
                ratio = result.1.size.width / result.1.size.height
                loaded = result
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
        .onDisappear { loaded = nil }
    }
}

@MainActor
private struct AgentPictureViewer: View {
    let picture: AgentPicturePreview
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var failed = false
    @State private var zoom: CGFloat = 1

    var body: some View {
        NavigationStack {
            ZStack {
                PhoneTheme.canvas.ignoresSafeArea()
                if let image {
                    GeometryReader { bounds in
                        ScrollView([.horizontal, .vertical]) {
                            Image(uiImage: image).resizable().scaledToFit()
                                .frame(width: bounds.size.width * zoom, height: bounds.size.height * zoom)
                                .onTapGesture(count: 2) { zoom = zoom == 1 ? 2 : 1 }
                        }
                    }
                } else if failed {
                    Text("无法打开大图").foregroundStyle(PhoneTheme.muted)
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(picture.picture.name ?? "图片")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button { zoom = zoom == 1 ? 2 : 1 } label: {
                        Label(zoom == 1 ? "放大" : "还原", systemImage: zoom == 1 ? "plus.magnifyingglass" : "minus.magnifyingglass")
                    }
                    .disabled(image == nil)
                }
            }
            .task {
                do { image = try await picture.decoded(maxPixel: 4096) }
                catch { if !Task.isCancelled { failed = true } }
            }
        }
    }
}
