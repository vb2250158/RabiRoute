import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

@MainActor
struct PhoneRecordingScreen: View {
    @ObservedObject private var model: PhoneConnectionModel
    @ObservedObject private var session: PhoneRecordingSession
    @Environment(\.openURL) private var openURL
    @State private var includeLocation = false
    @State private var locationOnly: Bool
    @State private var filter: PhoneRecordingFilter
    @State private var day = Date()
    @State private var limit = 100
    @State private var entries: [PhoneRecordingEntry] = []
    @State private var reading = false
    @State private var loadError: String?
    @State private var selection: PhoneRecordingEntry?
    @State private var showSettings = false
    @State private var exporting = false
    @State private var document: TrackDocument?
    @State private var saveDocument = false
    @State private var exportName = ""

    init(model: PhoneConnectionModel, locationOnly: Bool) {
        self.model = model
        session = model.recordings
        _locationOnly = State(initialValue: locationOnly)
        _filter = State(initialValue: locationOnly ? .location : .all)
    }

    private struct Query: Equatable {
        let start: Date
        let filter: PhoneRecordingFilter
        let limit: Int
        let revision: Int
    }

    private var query: Query {
        Query(start: Calendar.current.startOfDay(for: day), filter: filter, limit: limit, revision: session.revision)
    }

    var body: some View {
        VStack(spacing: 0) {
            controls.padding().background(PhoneTheme.surface)
            List {
                if session.isRecording { live.listRowBackground(PhoneTheme.surface) }
                Section {
                    DatePicker("日期", selection: $day, in: ...Date(), displayedComponents: .date)
                    Picker("类型", selection: $filter) {
                        ForEach(PhoneRecordingFilter.allCases, id: \.rawValue) { Text($0.label).tag($0) }
                    }.pickerStyle(.segmented)
                    if filter != .audio {
                        Button(exporting ? "正在准备轨迹…" : "导出当天轨迹 GeoJSON") {
                            Task { await export() }
                        }.disabled(session.store == nil || exporting)
                    }
                }
                .listRowBackground(PhoneTheme.surface)
                Section("本机记录") {
                    if let loadError {
                        Text(loadError).foregroundStyle(PhoneTheme.muted)
                        Button("重新读取") { Task { await reload(query) } }
                    }
                    if entries.isEmpty && loadError == nil {
                        if reading || (session.store == nil && session.issue == nil) {
                            ProgressView("正在读取本机记录")
                        } else if session.store != nil {
                            Text("当天暂无记录").foregroundStyle(PhoneTheme.muted)
                        }
                    }
                    ForEach(entries.prefix(limit)) { entry in
                        Button { selection = entry } label: {
                            RecordingRow(entry: entry)
                        }
                    }
                    if entries.count > limit {
                        Button("加载更早的记录") { limit += 100 }.disabled(reading)
                    }
                }
                .listRowBackground(PhoneTheme.surface)
            }
            .scrollContentBackground(.hidden)
            .refreshable { await reload(query) }
        }
        .background(PhoneTheme.canvas)
        .navigationTitle(locationOnly ? "位置记录" : "全天记录")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { showSettings = true } label: { Image(systemName: "slider.horizontal.3") }
                    .accessibilityLabel("采集设置")
            }
        }
        .sheet(isPresented: $showSettings) { RecordingPreferences(session: session) }
        .sheet(item: $selection) { entry in RecordingDetail(entry: entry, session: session) }
        .fileExporter(isPresented: $saveDocument, document: document, contentType: TrackDocument.type,
                      defaultFilename: exportName) { result in
            document = nil
            if case .failure = result { loadError = "轨迹未能导出，请重试。" }
        }
        .onChange(of: day) { _ in resetPage() }
        .onChange(of: filter) { _ in resetPage() }
        .task(id: query) { await reload(query) }
        .tint(PhoneTheme.accent)
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
            if session.isRecording {
                HStack {
                    Text(session.recordingAudio ? (session.recordingLocation ? "录音与位置记录中" : "录音中") : "位置记录中")
                        .font(.headline).foregroundStyle(PhoneTheme.heading)
                    Spacer()
                    Button("暂停记录") { session.pause() }.buttonStyle(.bordered)
                }
            } else if session.requesting {
                HStack {
                    ProgressView("等待系统授权")
                    Spacer()
                    Button("取消") { session.pause() }
                }
            } else {
                Picker("记录方式", selection: $locationOnly) {
                    Text("录音").tag(false)
                    Text("仅位置").tag(true)
                }
                .pickerStyle(.segmented)
                .onChange(of: locationOnly) { filter = $0 ? .location : .all }
                if !locationOnly {
                    Toggle("同时保存位置", isOn: $includeLocation)
                }
                Button {
                    Task { await session.start(audio: !locationOnly, location: locationOnly || includeLocation) }
                } label: {
                    Text(session.saving > 0 ? "正在保存…" : locationOnly ? "开始仅位置记录" : "开始记录")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(session.store == nil || session.saving > 0)
                Text("开启后切到后台仍会记录，直到暂停、退出登录或系统中断。记录仅保存在本机。")
                    .font(.footnote).foregroundStyle(PhoneTheme.muted)
            }
            if let issue = session.issue {
                Text(issue).font(.subheadline).foregroundStyle(PhoneTheme.muted)
                if session.needsSettings, let url = URL(string: UIApplication.openSettingsURLString) {
                    Button("打开系统设置") { openURL(url) }
                } else if session.store == nil {
                    Button("重试") { Task { await reload(query) } }
                }
            }
        }
    }

    private var live: some View {
        VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
            if let started = session.started {
                HStack {
                    Text("本次开启时长")
                    Spacer()
                    Text(started, style: .timer).monospacedDigit().multilineTextAlignment(.trailing)
                }
            }
            if session.recordingAudio {
                TimelineView(.periodic(from: .now, by: 0.2)) { _ in
                    ProgressView(value: session.level()).accessibilityLabel("麦克风音量")
                }
                if session.automaticSpeech {
                    Text(session.speechJobs.isEmpty ? "已开启分段转写" : "正在本机转写 · \(session.speechJobs.count) 段")
                }
                if let issue = session.speechIssue { Text(issue) }
            }
            if session.recordingLocation {
                Text("目标采样间隔 \(session.samplingInterval) 秒")
                if let point = session.latestPoint {
                    Text("最近保存于 \(point.time.formatted(date: .omitted, time: .standard)) · 精度 \(Int(point.accuracy.rounded())) 米")
                } else { Text("等待有效定位") }
            }
        }
        .font(.subheadline)
        .foregroundStyle(PhoneTheme.muted)
    }

    private func resetPage() {
        entries = []
        limit = 100
    }

    private func reload(_ request: Query) async {
        reading = true
        defer { if query == request { reading = false } }
        await session.prepare(model.login)
        guard let store = session.store, query == request,
              let interval = Calendar.current.dateInterval(of: .day, for: request.start) else { return }
        do {
            let page = try await store.entries(day: interval, filter: request.filter, limit: request.limit + 1)
            guard !Task.isCancelled, session.store === store, query == request else { return }
            entries = page
            loadError = nil
        } catch {
            if !Task.isCancelled && query == request { loadError = "无法读取当天记录。" }
        }
    }

    private func export() async {
        guard !exporting, let store = session.store, let interval = Calendar.current.dateInterval(of: .day, for: day) else { return }
        exporting = true
        defer { exporting = false }
        do {
            let data = try await store.track(day: interval)
            guard session.store === store, interval.contains(day) else { return }
            guard let data else { loadError = "当天没有可导出的位置记录。"; return }
            loadError = nil
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyy-MM-dd"
            exportName = "RabiLink-" + formatter.string(from: interval.start)
            document = TrackDocument(data: data)
            saveDocument = true
        } catch { loadError = "无法导出当天轨迹，请重试。" }
    }
}

private struct TrackDocument: FileDocument {
    static let type = UTType(filenameExtension: "geojson") ?? .json
    static var readableContentTypes: [UTType] { [type] }
    var data: Data

    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

@MainActor
private struct RecordingPreferences: View {
    @ObservedObject var session: PhoneRecordingSession
    @Environment(\.dismiss) private var dismiss
    @AppStorage("record.segment") private var segment = 60
    @AppStorage("record.interval") private var normal = 60
    @AppStorage("record.fast") private var fast = 5
    @AppStorage("record.distance") private var distance = 10.0

    var body: some View {
        NavigationStack {
            Form {
                Section("录音") {
                    Stepper("每段最长 \(segment) 秒", value: $segment, in: 3...120)
                    Text("从下一段起生效。").font(.footnote).foregroundStyle(PhoneTheme.muted)
                }
                Section("录音转写") {
                    Toggle("自动转写新录音", isOn: Binding(get: { session.automaticSpeech }, set: { enabled in
                        Task { await session.setAutomaticSpeech(enabled) }
                    }))
                    .disabled(session.authorizingSpeech)
                    if session.authorizingSpeech { ProgressView("等待授权") }
                    if let issue = session.speechIssue { Text(issue) }
                    Text("使用本机中文离线识别，不上传录音。录音期间按段转写，后台处理受系统限制。关闭后会取消排队任务，可在详情中重试。")
                        .font(.footnote).foregroundStyle(PhoneTheme.muted)
                }
                Section("位置采样") {
                    Stepper("常规间隔 \(normal) 秒", value: $normal, in: 5...300, step: 5)
                        .onChange(of: normal) { fast = min(fast, $0) }
                    Stepper("最快间隔 \(fast) 秒", value: $fast, in: 5...min(60, normal))
                    Stepper("位移阈值 \(Int(distance)) 米", value: $distance, in: 5...1000, step: 5)
                    Text("移动时加快采样。静止时约每五分钟保留一个位置，实际间隔取决于系统和定位精度。")
                        .font(.footnote).foregroundStyle(PhoneTheme.muted)
                }
            }
            .navigationTitle("采集设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("完成") { dismiss() } }
        }
        .tint(PhoneTheme.accent)
    }
}

private struct RecordingRow: View {
    let entry: PhoneRecordingEntry
    var body: some View {
        HStack(spacing: PhoneLayout.baseSpace) {
            switch entry.content {
            case .audio(_, let duration):
                Image(systemName: "waveform")
                Text("录音 · \(RecordingRow.time(duration))")
            case .location(let point):
                Image(systemName: "location")
                Text(entry.note ?? "位置 · 精度 \(Int(point.accuracy.rounded())) 米").lineLimit(2)
            }
            Spacer()
            Text(entry.date, format: .dateTime.hour().minute().second()).foregroundStyle(PhoneTheme.muted)
            Image(systemName: "chevron.right").font(.caption)
        }
        .foregroundStyle(PhoneTheme.text)
        .font(.subheadline)
    }

    static func time(_ value: Double) -> String {
        String(format: "%02d:%02d", Int(value) / 60, Int(value) % 60)
    }
}

@MainActor
private struct RecordingDetail: View {
    let entry: PhoneRecordingEntry
    @ObservedObject var session: PhoneRecordingSession
    @Environment(\.dismiss) private var dismiss
    @StateObject private var playback = RecordingPlayback()
    @State private var scrubbing: Double?
    @State private var annotation: String?
    @State private var confirmingPlace = false
    @State private var lookingUp = false
    @State private var message: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: PhoneLayout.looseSpace) {
                    Text(entry.date, format: .dateTime.year().month().day().hour().minute().second())
                        .foregroundStyle(PhoneTheme.muted)
                    switch entry.content {
                    case .location(let point):
                        LabeledContent("纬度", value: String(format: "%.6f", point.latitude))
                        LabeledContent("经度", value: String(format: "%.6f", point.longitude))
                        LabeledContent("精度", value: "\(Int(point.accuracy.rounded())) 米")
                        LabeledContent("来源", value: "Core Location · WGS84")
                        if let label = annotation ?? entry.note {
                            Text(label).textSelection(.enabled)
                        } else if lookingUp {
                            ProgressView("正在查询地点")
                        } else {
                            Button("查询地点名称") { confirmingPlace = true }
                        }
                    case .audio(let url, let duration):
                        TimelineView(.periodic(from: .now, by: 0.25)) { _ in
                            let position = scrubbing ?? playback.position
                            Slider(value: Binding(get: { position }, set: { scrubbing = $0 }), in: 0...duration) { active in
                                if !active, let scrubbing { playback.seek(scrubbing); self.scrubbing = nil }
                            }
                            .accessibilityLabel("播放进度")
                            HStack {
                                Text(RecordingRow.time(position))
                                Spacer()
                                Text(RecordingRow.time(duration))
                            }.monospacedDigit().foregroundStyle(PhoneTheme.muted)
                        }
                        HStack(spacing: 32) {
                            Button { playback.seek(playback.position - 10) } label: { Image(systemName: "gobackward.10") }
                            Button { playback.toggle(url) } label: {
                                Image(systemName: playback.playing ? "pause.circle.fill" : "play.circle.fill").font(.largeTitle)
                            }
                            .accessibilityLabel(playback.playing ? "暂停" : "播放")
                            Button { playback.seek(playback.position + 10) } label: { Image(systemName: "goforward.10") }
                        }
                        Picker("播放速度", selection: $playback.rate) {
                            ForEach([0.75, 1.0, 1.25, 1.5, 2.0], id: \.self) { Text("\($0.formatted())×").tag($0) }
                        }.pickerStyle(.segmented)
                        if let issue = playback.issue { Text(issue).foregroundStyle(PhoneTheme.muted) }
                        ShareLink(item: url) { Label("分享录音", systemImage: "square.and.arrow.up") }
                        if let text = annotation ?? entry.note {
                            Text(text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        } else if session.speechJobs.contains(entry.id) {
                            ProgressView("正在本机转写")
                        } else {
                            Button("本机转写") { Task { await session.transcribe(entry) } }
                                .disabled(session.authorizingSpeech)
                            if let issue = session.speechIssue { Text(issue).foregroundStyle(PhoneTheme.muted) }
                        }
                    }
                    if let message { Text(message).foregroundStyle(PhoneTheme.muted) }
                }
                .padding()
            }
            .navigationTitle("记录详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("完成") { dismiss() } }
        }
        .onAppear { if case .audio(let url, _) = entry.content { playback.prepare(url) } }
        .onDisappear { playback.stop() }
        .task(id: session.revision) {
            guard let store = session.store else { return }
            do { annotation = try await store.annotation(entry.id) }
            catch { message = "未能读取记录详情。" }
        }
        .confirmationDialog("查询地点名称", isPresented: $confirmingPlace, titleVisibility: .visible) {
            Button("查询此位置") { lookingUp = true }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将此条坐标发送给 Apple 查询地点名称。结果保存在手机，并会包含在轨迹导出中。")
        }
        .task(id: lookingUp) {
            guard lookingUp else { return }
            defer { lookingUp = false }
            message = nil
            do { annotation = try await session.lookup(entry) }
            catch { if !Task.isCancelled { message = "未能查询地点，请稍后再试。" } }
        }
        .presentationDetents([.medium, .large])
        .tint(PhoneTheme.accent)
    }
}

@MainActor
private final class RecordingPlayback: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var rate = 1.0 { didSet { player?.rate = Float(rate) } }
    @Published private(set) var playing = false
    @Published private(set) var issue: String?
    private var player: AVAudioPlayer?
    var position: TimeInterval { player?.currentTime ?? 0 }

    func prepare(_ url: URL) {
        do {
            let audio = try AVAudioPlayer(contentsOf: url)
            audio.delegate = self
            audio.enableRate = true
            audio.rate = Float(rate)
            player = audio
            issue = nil
        } catch { issue = "无法读取录音，请检查原文件。" }
    }

    func seek(_ value: Double) {
        guard let player else { return }
        player.currentTime = min(player.duration, max(0, value))
    }

    func toggle(_ url: URL) {
        if playing { player?.pause(); playing = false; return }
        guard !PhoneRecordingAudioLease.isBusy else { issue = "请先暂停麦克风录音或语音通话。"; return }
        if player == nil { prepare(url) }
        guard let player else { return }
        if player.currentTime >= player.duration { player.currentTime = 0 }
        playing = player.play()
        issue = playing ? nil : "播放失败，请重试。"
    }

    func stop() {
        player?.stop()
        player = nil
        playing = false
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            self?.playing = false
            self?.seek(0)
            if !flag { self?.issue = "播放中断，请重试。" }
        }
    }
}
