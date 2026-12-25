import AVFoundation
import QuickLook
import SwiftUI

struct PhoneVoiceMemo: Identifiable {
    let url: URL
    let createdAt: Date

    var id: URL { url }
    var title: String { "录音 · " + createdAt.formatted(date: .abbreviated, time: .shortened) }
    var attachment: PhoneAttachmentSource {
        .recorded(url, name: "录音-\(Int(createdAt.timeIntervalSince1970)).m4a")
    }

    static func isFileName(_ name: String) -> Bool {
        name.range(of: #"^voice-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.m4a$"#, options: .regularExpression) != nil
    }

    static func archivedName(from name: String) -> String? {
        let temporaryPrefix = ".recording-"
        guard name.hasPrefix(temporaryPrefix) else { return nil }
        let candidate = "voice-" + String(name.dropFirst(temporaryPrefix.count))
        return isFileName(candidate) ? candidate : nil
    }
}

@MainActor
private final class PhoneVoiceRecorder: NSObject, ObservableObject, AVAudioRecorderDelegate {
    @Published private(set) var recording = false
    @Published private(set) var requesting = false
    @Published private(set) var clips: [PhoneVoiceMemo] = []
    @Published var error: String?

    private let directory: URL
    private var permissionRequest: UUID?
    private var recorder: AVAudioRecorder?
    private var priorSession: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
    private var activated = false

    init(directory: URL) { self.directory = directory }

    func reload() {
        let fields: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey, .creationDateKey, .contentModificationDateKey]
        do {
            let urls = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(fields))
            clips = urls.compactMap { source in
                guard let value = try? source.resourceValues(forKeys: fields),
                      value.isRegularFile == true, value.isSymbolicLink != true else { return nil }
                var url = source
                if recorder == nil, PhoneVoiceMemo.archivedName(from: source.lastPathComponent) != nil,
                   let recovered = try? archive(source) { url = recovered }
                guard PhoneVoiceMemo.isFileName(url.lastPathComponent) else { return nil }
                return PhoneVoiceMemo(url: url, createdAt: value.creationDate ?? value.contentModificationDate ?? .distantPast)
            }.sorted { $0.createdAt > $1.createdAt }
        } catch let failure as CocoaError where failure.code == .fileReadNoSuchFile {
            clips = []
        } catch {
            self.error = "无法读取录音。\(error.localizedDescription)"
        }
    }

    func start() async {
        guard recorder == nil, permissionRequest == nil else { return }
        error = nil
        let request = UUID()
        permissionRequest = request
        requesting = true
        let permitted = await requestMicrophonePermission()
        guard permissionRequest == request else { return }
        permissionRequest = nil
        requesting = false
        guard permitted else { error = "请在系统设置中允许 RabiLink 使用麦克风。"; return }

        guard PhoneRecordingAudioLease.claim(self) else { error = "请先暂停正在使用麦克风的功能。"; return }
        let name = request.uuidString.lowercased() + ".m4a"
        let temporary = directory.appendingPathComponent(".recording-" + name)
        let manager = FileManager.default
        let session = AVAudioSession.sharedInstance()
        do {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true,
                                        attributes: [.protectionKey: FileProtectionType.complete])
            var storage = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try storage.setResourceValues(values)
            let previous = (session.category, session.mode, session.categoryOptions)
            try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
            priorSession = previous
            try session.setActive(true)
            activated = true
            let recorder = try AVAudioRecorder(url: temporary, settings: [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC), AVSampleRateKey: 24_000,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000,
            ])
            recorder.delegate = self
            self.recorder = recorder
            guard recorder.record() else { throw CocoaError(.fileWriteUnknown) }
            try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: temporary.path)
            recording = true
        } catch {
            finish(keeping: false)
            try? manager.removeItem(at: temporary)
            self.error = "无法开始录音。\(error.localizedDescription)"
        }
    }

    func finish(keeping: Bool) {
        permissionRequest = nil
        requesting = false
        let finished = recorder
        recorder = nil
        finished?.stop()
        recording = false
        let session = AVAudioSession.sharedInstance()
        if activated { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
        if let priorSession { try? session.setCategory(priorSession.category, mode: priorSession.mode, options: priorSession.options) }
        self.priorSession = nil
        activated = false
        PhoneRecordingAudioLease.release(self)
        guard let finished else { return }
        let temporary = finished.url
        guard keeping else { try? FileManager.default.removeItem(at: temporary); return }
        do {
            _ = try archive(temporary)
            reload()
        } catch {
            self.error = "未能保存本次录音。\(error.localizedDescription)"
        }
    }

    private func archive(_ source: URL) throws -> URL {
        guard let name = PhoneVoiceMemo.archivedName(from: source.lastPathComponent) else {
            throw CocoaError(.fileWriteInvalidFileName)
        }
        guard try AVAudioFile(forReading: source).length > 0 else { throw CocoaError(.fileReadCorruptFile) }
        let archived = directory.appendingPathComponent(name)
        try FileManager.default.moveItem(at: source, to: archived)
        return archived
    }

    func delete(_ clip: PhoneVoiceMemo) {
        guard clips.contains(where: { $0.id == clip.id }) else { return }
        do {
            try FileManager.default.removeItem(at: clip.url)
            reload()
        } catch {
            self.error = "未能删除这条录音。\(error.localizedDescription)"
        }
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully success: Bool) {
        let id = ObjectIdentifier(recorder)
        Task { @MainActor [weak self] in
            guard let self, let current = self.recorder, ObjectIdentifier(current) == id else { return }
            self.finish(keeping: true)
            if !success && self.error == nil { self.error = "录音设备中断，已保留录下的内容。" }
        }
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        audioRecorderDidFinishRecording(recorder, successfully: false)
    }

    private func requestMicrophonePermission() async -> Bool {
        if #available(iOS 17, *) { return await AVAudioApplication.requestRecordPermission() }
        return await withCheckedContinuation { continuation in
            AVAudioSession.sharedInstance().requestRecordPermission { allowed in continuation.resume(returning: allowed) }
        }
    }
}

@MainActor
struct PhoneVoiceMemoSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var recorder: PhoneVoiceRecorder
    @State private var preview: URL?
    @State private var deletion: PhoneVoiceMemo?
    private let choose: (PhoneAttachmentSource) -> Void

    init(directory: URL, choose: @escaping (PhoneAttachmentSource) -> Void) {
        _recorder = StateObject(wrappedValue: PhoneVoiceRecorder(directory: directory))
        self.choose = choose
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if recorder.recording {
                        Label("录音中", systemImage: "record.circle.fill").foregroundStyle(.red)
                            .transition(.opacity)
                        Button("停止并保存录音") { recorder.finish(keeping: true) }
                        Button("取消本次录音", role: .destructive) { recorder.finish(keeping: false) }
                    } else {
                        Button { Task { await recorder.start() } } label: { Label("开始录音", systemImage: "mic") }
                            .disabled(recorder.requesting || preview != nil)
                        if recorder.requesting { Text("等待麦克风授权").foregroundStyle(.secondary) }
                    }
                    if let error = recorder.error { Text(error).foregroundStyle(.red) }
                }
                Section("本会话录音") {
                    if recorder.clips.isEmpty { Text("暂无录音").foregroundStyle(.secondary) }
                    ForEach(recorder.clips) { clip in
                        HStack {
                            Text(clip.title).frame(maxWidth: .infinity, alignment: .leading)
                            Button("预览") { preview = clip.url }.buttonStyle(.borderless)
                            Button("添加") {
                                PhoneMotion.feedback(.medium)
                                choose(clip.attachment)
                                dismiss()
                            }.buttonStyle(.borderless)
                        }
                        .disabled(recorder.recording || recorder.requesting)
                        .swipeActions(allowsFullSwipe: false) {
                            Button("删除", role: .destructive) { deletion = clip }.disabled(recorder.recording)
                        }
                        .transition(.opacity.combined(with: .offset(y: PhoneMotion.distanceEnter)))
                    }
                }
            }
            .animation(PhoneMotion.easeEnter, value: recorder.recording)
            .animation(PhoneMotion.easeEnter, value: recorder.clips.count)
            .navigationTitle("录音")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
        .quickLookPreview($preview)
        .onAppear { recorder.reload() }
        .onDisappear { recorder.finish(keeping: true) }
        .onChange(of: scenePhase) { phase in if phase == .background { recorder.finish(keeping: true) } }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
            let kind = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if kind == AVAudioSession.InterruptionType.began.rawValue { recorder.finish(keeping: true) }
        }
        .confirmationDialog("删除这条本机录音？", isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } })) {
            Button("删除", role: .destructive) {
                if let deletion { recorder.delete(deletion) }
                deletion = nil
            }
            Button("取消", role: .cancel) { deletion = nil }
        }
    }
}
