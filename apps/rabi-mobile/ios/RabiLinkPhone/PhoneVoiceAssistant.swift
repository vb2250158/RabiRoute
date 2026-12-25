import AVFoundation
import CryptoKit
import SwiftUI

/// Android and iOS freeze the worker, wire route and deadline in the same call identifier.
/// Live inputs are single-use. An unanswered turn must never enter the offline resend queue.
enum PhoneVoiceTurn {
    static func make(text: String, call: UUID, worker: String, route: String) throws -> PhoneOutgoingMessage {
        func segment(_ value: String) throws -> String {
            let encoded = Data(value.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            guard !encoded.isEmpty, encoded.count <= 256 else { throw RelayPhoneError.invalidResponse }
            return encoded
        }
        var item = PhoneOutgoingMessage(worker: worker, route: route, text: text)
        let digest = SHA256.hash(data: Data(item.id.utf8)).map { String(format: "%02x", $0) }.joined()
        item.id = try ["rabi-call-v1", call.uuidString.lowercased(), String(item.createdAt + 90_000),
                       segment(worker), segment(route), digest].joined(separator: ".")
        return item
    }
}

private struct VoiceLine: Identifiable {
    let id: String
    let user: Bool
    let text: String
    let status: String

    init?(_ value: PhoneAgentObject) {
        guard let id = value.field("id"), value["notice"] as? Bool != true,
              let role = value.field("role"), role == "user" || role == "assistant" else { return nil }
        self.id = id
        user = role == "user"
        text = value["text"] as? String ?? ""
        status = value.field("status") ?? ""
    }
}

private struct VoiceChoice: Identifiable {
    let id: String
    let label: String
}

/// Owns one foreground session. The desktop assistant and a role call have distinct
/// request/receipt protocols; playback is only eligible for the current turn in either.
@MainActor
private final class PhoneVoiceSession: ObservableObject {
    enum Phase: String {
        case idle = "开始语音"
        case permission = "正在请求权限"
        case listening = "可以说话了"
        case waiting = "正在等待回复"
        case speaking = "正在播报"
        case muted = "麦克风已静音"
    }

    @Published private(set) var phase = Phase.idle
    @Published private(set) var live = false
    @Published private(set) var muted = false
    @Published private(set) var transcript = ""
    @Published private(set) var issue = ""
    @Published private(set) var permissionDenied = false
    @Published private(set) var loading = false
    @Published private(set) var persona = ""
    @Published private(set) var people: [VoiceChoice] = []
    @Published private(set) var lines: [VoiceLine] = []
    @Published private(set) var hasEarlier = false
    @Published private(set) var voiceEnabled = false
    @Published private(set) var textEnabled = false
    @Published private(set) var canConfigure = false
    @Published private(set) var supportsVoice = false
    @Published var playback = UserDefaults.standard.object(forKey: "phoneVoicePlayback") as? Bool ?? true {
        didSet { UserDefaults.standard.set(playback, forKey: "phoneVoicePlayback") }
    }
    @Published var language = UserDefaults.standard.string(forKey: "phoneVoiceLanguage") ?? "zh-CN" {
        didSet { UserDefaults.standard.set(language, forKey: "phoneVoiceLanguage") }
    }
    @Published var draft = ""

    private let model: PhoneConnectionModel
    private let role: PhoneConversation.ID?
    private let audio = PhoneVoiceAssistantAudio()
    private var access: PhoneAgentAccess?
    private var session = ""
    private var call = UUID()
    private var job: Task<Void, Never>?
    private var pendingRole: (input: String, task: String)?
    private var generation = UUID()
    private var attemptedStart = false
    private var historyExpanded = false

    init(model: PhoneConnectionModel, role: PhoneConversation.ID?) {
        self.model = model
        self.role = role
        audio.recognitionChanged = { [weak self] in self?.transcript = $0 }
        audio.finished = { [weak self] in self?.submit($0, spoken: true) }
        audio.failed = { [weak self] in self?.stop($0) }
        audio.playbackFinished = { [weak self] in self?.listen() }
    }

    var busy: Bool { loading || phase == .waiting || phase == .permission }

    func configure(computer: PhoneDirectory.Worker?, autoStart: Bool = false,
                   change: PhoneAgentObject? = nil) {
        let original = access
        let oldSession = session
        stop()
        let id = generation
        access = nil
        session = ""
        people = []
        persona = ""
        lines = []
        hasEarlier = false
        historyExpanded = false
        voiceEnabled = false
        textEnabled = false
        supportsVoice = false
        canConfigure = false
        guard let computer, model.connected, model.agentDirectoryVerified, computer.online,
              let connection = model.connectionId else {
            issue = "请连接一台在线电脑。"
            return
        }
        if let role {
            guard computer.id == role.worker, let route = model.inbox.catalogs[role.worker]?.routes.first(where: {
                $0.id == role.route && $0.chatAllowed && $0.voiceCallProtocol == 1
            }) else { issue = "当前角色暂不支持语音通话，请检查电脑与会话设置。"; return }
            persona = route.personaDisplayName ?? route.name ?? route.id
            voiceEnabled = true
            supportsVoice = true
            return
        }
        guard let guid = computer.guid, !guid.isEmpty else {
            issue = "无法核对电脑身份，请刷新设备列表。"
            return
        }
        let target = PhoneAgentAccess(model: model, workerId: computer.id, workerGuid: guid, connection: connection)
        access = target
        loading = true
        job = Task { [weak self] in
            guard let self else { return }
            defer { if self.generation == id { self.loading = false } }
            do {
                var changeFailed = false
                if var change {
                    guard let original, original.current, original.workerId == target.workerId,
                          original.workerGuid == target.workerGuid, !oldSession.isEmpty else {
                        throw RelayPhoneError.disconnected
                    }
                    if change.field("action") != "mobile-voice-settings" { change["sessionId"] = oldSession }
                    do { _ = try await self.command(target, change).checked() }
                    catch { changeFailed = true }
                }
                let state = try await self.read(target, "state")
                guard self.generation == id, let session = state.field("sessionId"),
                      let host = state["hostSettings"] as? PhoneAgentObject,
                      let capabilities = state["capabilities"] as? PhoneAgentObject else {
                    throw RelayPhoneError.invalidResponse
                }
                if oldSession != session || original?.workerGuid != guid { self.draft = "" }
                self.session = session
                self.persona = host.field("personaLabel") ?? host.field("personaId") ?? ""
                self.people = host.objects("personas").compactMap { row in
                    guard let key = row.field("id") else { return nil }
                    return VoiceChoice(id: key, label: row.field("label") ?? key)
                }
                let settings = state["settings"] as? PhoneAgentObject
                self.canConfigure = capabilities["sharedVoiceSettings"] as? Bool == true
                self.supportsVoice = capabilities["mobileVoiceSubmit"] as? Bool == true
                self.textEnabled = capabilities["mobileTextSubmit"] as? Bool == true
                self.voiceEnabled = self.supportsVoice && settings?["voiceEnabled"] as? Bool != false
                if changeFailed { self.issue = "未确认设置成功，已重新读取电脑上的设置。" }
                try await self.reload(target, session: session, generation: id)
                self.loading = false
                if autoStart && self.voiceEnabled && !self.persona.isEmpty && !self.attemptedStart {
                    self.attemptedStart = true
                    self.start()
                }
            } catch {
                if self.generation == id { self.issue = "无法读取语音助手，请检查电脑连接和语音助手插件。" }
            }
        }
    }

    private func read(_ target: PhoneAgentAccess, _ operation: String) async throws -> PhoneAgentObject {
        let request = PhoneAgentCall(path: ["voice-assistant", operation], query: [.init(name: "view", value: "mobile")])
        return try await target.api.perform(request).data()
    }

    private func command(_ target: PhoneAgentAccess, _ body: PhoneAgentObject) async throws -> PhoneAgentResponse {
        let request = PhoneAgentCall(path: ["voice-assistant", "command"], body: body, idempotencyKey: body.field("requestId"))
        return try await target.api.perform(request)
    }

    private func reload(_ target: PhoneAgentAccess, session: String, generation: UUID) async throws {
        let page = try await read(target, "messages")
        guard self.generation == generation, self.session == session, page.field("sessionId") == session else {
            throw RelayPhoneError.disconnected
        }
        let latest = page.objects("messages").compactMap(VoiceLine.init)
        if historyExpanded, !latest.isEmpty {
            let replaced = Set(latest.map(\.id))
            lines = lines.filter { !replaced.contains($0.id) } + latest
        } else {
            hasEarlier = page["hasMore"] as? Bool == true && !latest.isEmpty
            lines = latest
        }
    }

    func loadEarlier() {
        guard hasEarlier, !busy, !live, let before = lines.first?.id, let access, access.current else { return }
        let id = generation
        let session = self.session
        loading = true
        issue = ""
        job = Task { [weak self] in
            guard let self, self.generation == id else { return }
            defer { if self.generation == id { self.loading = false } }
            do {
                let page = try await self.command(access, ["action": "message-history", "view": "mobile",
                                                          "sessionId": session, "before": before]).data()
                guard self.generation == id, page.field("sessionId") == session else { throw RelayPhoneError.disconnected }
                let known = Set(self.lines.map(\.id))
                let earlier = page.objects("messages").compactMap(VoiceLine.init).filter { !known.contains($0.id) }
                self.lines.insert(contentsOf: earlier, at: 0)
                self.historyExpanded = true
                self.hasEarlier = page["hasMore"] as? Bool == true && !earlier.isEmpty
            } catch {
                if self.generation == id { self.issue = "暂时无法加载更早的消息，请重试。" }
            }
        }
    }

    func start() {
        guard !live, !busy, voiceEnabled, !persona.isEmpty, model.connected else { return }
        stop()
        let id = generation
        permissionDenied = false
        phase = .permission
        call = UUID()
        job = Task { [weak self] in
            let permitted = await PhoneVoiceAssistantAudio.requestAccess()
            guard let self, self.generation == id, !Task.isCancelled else { return }
            guard permitted else {
                self.permissionDenied = true
                self.stop("请在系统设置中允许麦克风和语音识别。")
                return
            }
            do {
                try self.audio.acquire()
                self.live = true
                self.listen()
            } catch { self.stop(error.localizedDescription) }
        }
    }

    private func listen() {
        guard live else { return }
        transcript = ""
        guard !muted else { phase = .muted; return }
        phase = .listening
        do { try audio.listen(language: language) }
        catch { stop(error.localizedDescription) }
    }

    func toggleMute() {
        guard live else { return }
        muted.toggle()
        if muted && phase == .listening {
            audio.cancelListening()
            transcript = ""
            phase = .muted
        } else if !muted && phase == .muted { listen() }
    }

    func skipPlayback() {
        guard phase == .speaking else { return }
        audio.stopSpeaking()
        listen()
    }

    func stop(_ message: String = "") {
        generation = UUID()
        job?.cancel()
        job = nil
        pendingRole = nil
        audio.close()
        live = false
        muted = false
        loading = false
        phase = .idle
        transcript = ""
        issue = message
    }

    func submit(_ text: String, spoken: Bool) {
        guard !busy, spoken ? (live && phase == .listening && !muted) : (!live && textEnabled) else { return }
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard model.connected, !value.isEmpty, value.utf16.count <= 16_000 else {
            stop("请检查连接或缩短这句话后重试。")
            return
        }
        let id = generation
        phase = .waiting
        issue = ""
        job = Task { [weak self] in
            guard let self, self.generation == id, !Task.isCancelled else { return }
            do {
                if let role = self.role {
                    let item = try PhoneVoiceTurn.make(text: value, call: self.call, worker: role.worker, route: role.route)
                    let task = try await self.model.sendVoiceTurn(item)
                    guard self.generation == id else { return }
                    self.pendingRole = (item.id, task)
                    self.receive(self.model.inbox)
                    try await Task.sleep(for: .seconds(120))
                    if self.generation == id, self.pendingRole?.input == item.id {
                        self.stop("还未收到回复，请在原会话查看进展。")
                    }
                } else if let target = self.access, target.current {
                    try await self.submitAssistant(value, spoken: spoken, target: target, generation: id)
                } else { throw RelayPhoneError.disconnected }
            } catch {
                // receive(_:) cancels the timeout after a matching live reply arrives.
                if self.generation == id, !Task.isCancelled {
                    self.stop("发送结果待确认，请先查看原会话，避免重复发送。")
                }
            }
        }
    }

    func receive(_ inbox: PhoneInbox) {
        guard live, let role, let pendingRole else { return }
        guard let response = inbox.messages.values.first(where: {
            $0.sourceWorkerId == role.worker && $0.routeProfileId == role.route &&
                ($0.taskId == pendingRole.task || $0.taskId == pendingRole.input) && !$0.text.isEmpty
        }) else { return }
        self.pendingRole = nil
        job?.cancel()
        reply(response.text)
    }

    private func submitAssistant(_ text: String, spoken: Bool, target: PhoneAgentAccess, generation: UUID) async throws {
        let key = UUID().uuidString.lowercased()
        let session = self.session
        let body: PhoneAgentObject = ["action": spoken ? "mobile-voice-submit" : "mobile-text-submit",
                                      "sessionId": session, "requestId": key, "text": text]
        var accepted = false
        do {
            let response = try await command(target, body)
            guard self.generation == generation else { return }
            if (400...499).contains(response.status) {
                stop("电脑未接受这条消息，请刷新并检查语音助手的角色与设置。")
                return
            }
            let receipt = try response.data()
            accepted = receipt.field("requestId") == key && receipt.field("sessionId") == session &&
                receipt["accepted"] as? Bool == true
        } catch {
            try Task.checkCancellation()
            // An interrupted POST can still have succeeded. Read the original request, never repost.
        }
        let clock = ContinuousClock()
        let start = clock.now
        while self.generation == generation, target.current {
            try Task.checkCancellation()
            try await reload(target, session: session, generation: generation)
            let response = lines.first { $0.id == "reply-" + key && !$0.user }
            let input = lines.first { $0.id == key && $0.user }
            if response != nil || input != nil { accepted = true }
            if accepted && !spoken { draft = "" }
            if let response, response.status == "completed" {
                reply(response.text)
                return
            }
            if ["failed", "interrupted"].contains(response?.status ?? input?.status ?? "") {
                stop("本次回复已中断，请查看会话。")
                return
            }
            if start.duration(to: clock.now) > .seconds(accepted ? 120 : 12) { throw RelayPhoneError.invalidResponse }
            try await Task.sleep(for: .seconds(1))
        }
        throw RelayPhoneError.disconnected
    }

    private func reply(_ text: String) {
        transcript = ""
        guard live else { phase = .idle; return }
        guard playback, !text.isEmpty else { listen(); return }
        phase = .speaking
        audio.speak(text, language: language)
    }
}

@MainActor
struct PhoneVoiceAssistantScreen: View {
    @ObservedObject private var model: PhoneConnectionModel
    @StateObject private var voice: PhoneVoiceSession
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var selectedComputer: String
    @State private var showSettings: Bool
    @State private var picker: Selection?
    @State private var filter = ""
    @State private var confirmClear = false
    private let role: PhoneConversation.ID?
    private let autoStart: Bool

    private enum Selection: String, Identifiable {
        case computer = "选择电脑"
        case persona = "选择角色"
        var id: String { rawValue }
    }

    init(model: PhoneConnectionModel, workerId: String?, routeId: String?, settings: Bool = false, autoStart: Bool = false) {
        let role = routeId.map { PhoneConversation.ID(worker: workerId ?? "", route: $0) }
        self.model = model
        self.role = role
        self.autoStart = autoStart
        _showSettings = State(initialValue: settings)
        _selectedComputer = State(initialValue: workerId ?? "")
        _voice = StateObject(wrappedValue: PhoneVoiceSession(model: model, role: role))
    }

    private var online: [PhoneDirectory.Worker] {
        guard model.connected, model.agentDirectoryVerified else { return [] }
        return model.agentComputers.filter { $0.online && !$0.id.isEmpty }
    }

    private var computer: PhoneDirectory.Worker? {
        if selectedComputer.isEmpty && role == nil && online.count == 1 { return online.first }
        return online.first { $0.id == selectedComputer }
    }

    private struct Context: Equatable {
        let connection: UUID?
        let workerID: String?
        let workerGUID: String?
        let supportsCall: Bool
    }

    private var context: Context {
        let supported = role.map { id in
            model.inbox.catalogs[id.worker]?.routes.contains { $0.id == id.route && $0.voiceCallProtocol == 1 } == true
        } ?? false
        return Context(connection: model.connectionId, workerID: computer?.id, workerGUID: computer?.guid, supportsCall: supported)
    }

    var body: some View {
        VStack(spacing: 0) {
            if showSettings {
                options
            } else {
                header
                timeline
                controls
            }
        }
        .background(PhoneTheme.canvas)
        .tint(PhoneTheme.accent)
        .navigationTitle(showSettings ? "语音设置" : role == nil ? "语音助手" : "语音通话")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button {
                    showSettings.toggle()
                } label: {
                    if showSettings { Text("完成") }
                    else { Image(systemName: "gearshape").accessibilityLabel("语音设置") }
                }
                .disabled(voice.live || voice.busy)
            }
        }
        .sheet(item: $picker) { selection in selectionSheet(selection) }
        .confirmationDialog("清除语音助手对话？", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("清除对话", role: .destructive) {
                voice.configure(computer: computer, change: ["action": "clear-context", "confirm": true])
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将同时清除所选电脑和手机上的语音助手消息与上下文。")
        }
        .task(id: context) {
            if let computer, selectedComputer.isEmpty { selectedComputer = computer.id }
            voice.configure(computer: computer, autoStart: autoStart && !showSettings)
        }
        .onReceive(model.$inbox) { inbox in voice.receive(inbox) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            if voice.live, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               raw == AVAudioSession.InterruptionType.began.rawValue {
                voice.stop("音频已被系统中断，请重新开始语音。")
            }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .background { voice.stop() }
        }
        .onDisappear { voice.stop() }
    }

    private var header: some View {
        VStack(spacing: PhoneLayout.snugSpace) {
            if role == nil {
                HStack {
                    selectionButton(.computer, text: computer?.name ?? computer?.id ?? "选择电脑")
                    selectionButton(.persona, text: voice.persona.isEmpty ? "选择角色" : voice.persona)
                        .disabled(voice.people.isEmpty)
                }
                .disabled(voice.live || voice.busy)
            } else {
                Text(voice.persona).font(.title2.bold()).foregroundStyle(PhoneTheme.heading)
                if let computer { Text(computer.name ?? computer.id).font(.caption).foregroundStyle(PhoneTheme.muted) }
            }
            if voice.loading { ProgressView("正在读取语音助手") }
            feedback
        }
        .padding(PhoneLayout.baseSpace)
        .frame(maxWidth: .infinity)
        .background(PhoneTheme.surface)
    }

    @ViewBuilder private var feedback: some View {
        if !voice.issue.isEmpty {
            Text(voice.issue).font(.subheadline).foregroundStyle(PhoneTheme.muted)
            if voice.permissionDenied {
                Button("打开系统设置") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            } else if !voice.live {
                Button("刷新") {
                    model.reloadCatalogs()
                    voice.configure(computer: computer)
                }.disabled(voice.busy)
            }
        } else if !voice.loading && !voice.voiceEnabled {
            if voice.canConfigure && voice.supportsVoice {
                Button("在语音设置中开启语音") { showSettings = true }
            } else if computer != nil {
                Text("此电脑尚未开启移动端语音。").font(.footnote)
            }
        }
    }

    private func selectionButton(_ type: Selection, text: String) -> some View {
        Button {
            filter = ""
            picker = type
        } label: {
            HStack {
                Image(systemName: type == .computer ? "desktopcomputer" : "person")
                Text(text).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption)
            }
            .font(.subheadline).frame(maxWidth: .infinity, minHeight: PhoneLayout.minTarget)
            .background(PhoneTheme.canvas, in: RoundedRectangle(cornerRadius: PhoneLayout.controlRadius))
        }
    }

    private func selectionSheet(_ selection: Selection) -> some View {
        let choices = selection == .computer ? online.map { VoiceChoice(id: $0.id, label: $0.name ?? $0.id) } : voice.people
        let shown = choices.filter { filter.isEmpty || $0.label.localizedCaseInsensitiveContains(filter) }
        return NavigationStack {
            List {
                if shown.isEmpty { Text(choices.isEmpty ? "暂无可选项" : "没有匹配项") }
                ForEach(shown) { choice in
                    Button(choice.label) {
                        picker = nil
                        if selection == .computer { selectedComputer = choice.id }
                        else {
                            voice.configure(computer: computer, change: ["action": "persona-select", "personaId": choice.id])
                        }
                    }
                }
                if selection == .persona { Text("更改角色会同步到所选电脑的语音助手。").font(.footnote) }
            }
            .searchable(text: $filter, prompt: "搜索")
            .navigationTitle(selection.rawValue)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { picker = nil } } }
        }.tint(PhoneTheme.accent)
    }

    private struct RoleLine: Identifiable {
        let id: String
        let text: String
        let user: Bool
        let time: Double
    }

    private func recentLines(_ role: PhoneConversation.ID) -> [RoleLine] {
        let chat = model.workspaceConversations.first { $0.id == role }
        guard let chat else { return [] }
        let received = chat.messages.suffix(12).map {
            RoleLine(id: $0.id, text: $0.text, user: false, time: $0.createdAt ?? 0)
        }
        let sent = chat.outgoing.suffix(12).map {
            RoleLine(id: $0.id, text: $0.text, user: true, time: Double($0.createdAt))
        }
        return Array((received + sent).sorted { $0.time < $1.time }.suffix(12))
    }

    private var timeline: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: PhoneLayout.baseSpace) {
                    if let role {
                        ForEach(recentLines(role)) { item in
                            if !item.text.isEmpty { bubble(item.text, user: item.user) }
                        }
                    } else {
                        if voice.hasEarlier {
                            Button("加载更早的消息") { voice.loadEarlier() }.disabled(voice.busy || voice.live)
                        }
                        ForEach(voice.lines) { line in
                            if !line.text.isEmpty { bubble(line.text, user: line.user) }
                        }
                    }
                    if !voice.transcript.isEmpty && voice.phase == .listening { bubble(voice.transcript, user: true) }
                    Color.clear.frame(height: 1).id("latest")
                }.padding(PhoneLayout.comfortableSpace)
            }
            .scrollDismissesKeyboard(.interactively)
            .onAppear { reader.scrollTo("latest", anchor: .bottom) }
            .onChange(of: voice.lines.last?.text) { _ in reader.scrollTo("latest", anchor: .bottom) }
            .onChange(of: voice.phase) { _ in reader.scrollTo("latest", anchor: .bottom) }
        }
    }

    private func bubble(_ text: String, user: Bool) -> some View {
        Text(text).textSelection(.enabled).foregroundStyle(PhoneTheme.text)
            .padding(PhoneLayout.baseSpace)
            .background(user ? PhoneTheme.accent.opacity(0.13) : PhoneTheme.surface,
                        in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
            .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
    }

    private var controls: some View {
        VStack(spacing: PhoneLayout.baseSpace) {
            if voice.phase != .idle {
                Text(voice.phase.rawValue).font(.headline).foregroundStyle(PhoneTheme.heading)
                if voice.phase == .speaking { Button("停止本次播报") { voice.skipPlayback() } }
            }
            if voice.live {
                HStack {
                    Button(voice.muted ? "取消静音" : "静音") { voice.toggleMute() }.buttonStyle(.bordered)
                    Button("挂断", role: .destructive) {
                        voice.stop()
                        if role != nil { dismiss() }
                    }.buttonStyle(.bordered)
                }
            } else {
                if role == nil && voice.textEnabled {
                    HStack {
                        TextField("输入消息", text: $voice.draft, axis: .vertical)
                            .lineLimit(1...4).textFieldStyle(.roundedBorder).disabled(voice.busy)
                        Button("发送") { voice.submit(voice.draft, spoken: false) }
                            .disabled(voice.busy || voice.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                Button {
                    voice.start()
                } label: {
                    Label("开始语音", systemImage: "mic.fill").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .disabled(voice.busy || !voice.voiceEnabled || voice.persona.isEmpty)
            }
            Text(voice.live ? "轮流说话，播报时暂停收音。挂断后已送出的任务仍可能继续。" :
                    "使用系统语音识别，停顿后自动发送给所选角色。离开页面即停止收音。")
                .font(.footnote).foregroundStyle(PhoneTheme.muted)
        }
        .padding(PhoneLayout.comfortableSpace)
        .background(PhoneTheme.surface)
    }

    private var options: some View {
        Form {
            if role == nil {
                Section {
                    selectionButton(.computer, text: computer?.name ?? computer?.id ?? "选择电脑")
                    if voice.canConfigure && voice.supportsVoice {
                        Toggle("语音总开关", isOn: Binding(get: { voice.voiceEnabled }, set: { enabled in
                            voice.configure(computer: computer, change: [
                                "action": "mobile-voice-settings", "patch": ["voiceEnabled": enabled]
                            ])
                        }))
                    }
                    if voice.loading { ProgressView() }
                    else if !voice.issue.isEmpty { feedback }
                } footer: {
                    Text("语音总开关会同步到所选电脑的语音助手。")
                }
                .disabled(voice.busy)
                if !voice.lines.isEmpty {
                    Section {
                        Button("清除语音助手对话", role: .destructive) { confirmClear = true }
                            .disabled(voice.busy)
                    }
                }
            }
            Section("本机识别与播报") {
                Picker("语言", selection: $voice.language) {
                    Text("普通话").tag("zh-CN")
                    Text("English").tag("en-US")
                }.pickerStyle(.segmented)
                Toggle("播报回复", isOn: $voice.playback)
            }
        }
        .scrollContentBackground(.hidden).background(PhoneTheme.canvas)
    }
}
