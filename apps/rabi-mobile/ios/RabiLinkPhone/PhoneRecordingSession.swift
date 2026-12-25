import AVFoundation
@preconcurrency import CoreLocation
import Speech
import SwiftUI

/// All microphone features must claim the audio session before changing its category.
/// A stale callback cannot deactivate another owner's session.
@MainActor
enum PhoneRecordingAudioLease {
    private static weak var owner: AnyObject?
    static var isBusy: Bool { owner != nil }

    static func claim(_ candidate: AnyObject) -> Bool {
        guard owner == nil || owner === candidate else { return false }
        owner = candidate
        return true
    }

    static func release(_ candidate: AnyObject) {
        if owner === candidate { owner = nil }
    }
}

@MainActor
final class PhoneRecordingSession: NSObject, ObservableObject, AVAudioRecorderDelegate, @preconcurrency CLLocationManagerDelegate {
    @Published private(set) var store: PhoneRecordingStore?
    @Published private(set) var recordingAudio = false
    @Published private(set) var recordingLocation = false
    @Published private(set) var saving = 0
    @Published private(set) var requesting = false
    @Published private(set) var started: Date?
    @Published private(set) var latestPoint: PhoneRecordedPoint?
    @Published private(set) var revision = 0
    @Published private(set) var samplingInterval = 60
    @Published private(set) var issue: String?
    @Published private(set) var needsSettings = false
    @Published private(set) var automaticSpeech = false
    @Published private(set) var authorizingSpeech = false
    @Published private(set) var speechJobs: [Int64] = []
    @Published private(set) var speechIssue: String?
    var isRecording: Bool { recordingAudio || recordingLocation }

    private var recorder: AVAudioRecorder?
    private var speech: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var recognitionID: UUID?
    private var speechFiles = [Int64: URL]()
    private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var tracker: CLLocationManager?
    private var lastSample: CLLocation?
    private var request: UUID?
    private var wantsAudio = false
    private var opening: UUID?
    private var foreground = true
    private let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
    private var defaults: UserDefaults { .standard }
    var segmentSeconds: Int { min(120, max(3, defaults.object(forKey: "record.segment") as? Int ?? 60)) }
    private var normal: Int { min(300, max(5, defaults.object(forKey: "record.interval") as? Int ?? 60)) }
    private var fastest: Int { min(normal, min(60, max(5, defaults.object(forKey: "record.fast") as? Int ?? 5))) }
    private var distance: Double { min(1000, max(5, defaults.object(forKey: "record.distance") as? Double ?? 10)) }

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)),
            name: AVAudioSession.interruptionNotification, object: nil)
    }

    func prepare(_ login: PhoneLogin?) async {
        guard let login, store == nil, opening == nil else { return }
        let id = UUID()
        opening = id
        defer { if opening == id { opening = nil } }
        do {
            let index = try await PhoneRecordingStore.open(login)
            let skipped = try await index.recover()
            guard opening == id else { return }
            store = index
            issue = skipped == 0 ? nil : "有 \(skipped) 条未完成的录音无法恢复，原文件已保留。"
            revision += 1
        } catch {
            if opening == id && !Task.isCancelled { issue = "无法读取本机记录，请检查可用空间后重试。" }
        }
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        if phase == .background {
            foreground = false
            if requesting || (recordingAudio && !modes.contains("audio")) ||
                (recordingLocation && !modes.contains("location")) {
                pause()
                issue = "已暂停，回到前台后可重新开始。"
            }
        } else if phase == .active {
            foreground = true
            if needsSettings { needsSettings = false; issue = nil }
        }
    }

    func reset() {
        pause()
        automaticSpeech = false
        authorizingSpeech = false
        cancelTranscription()
        speechIssue = nil
        opening = nil
        store = nil
        latestPoint = nil
        saving = 0
        issue = nil
        needsSettings = false
        revision += 1
    }

    func start(audio: Bool, location: Bool) async {
        guard store != nil, foreground, !isRecording, !requesting, saving == 0, audio || location else { return }
        let id = UUID()
        request = id
        requesting = true
        wantsAudio = audio
        issue = nil
        needsSettings = false
        if audio {
            let granted: Bool
            if #available(iOS 17, *) {
                granted = await AVAudioApplication.requestRecordPermission()
            } else {
                granted = await withCheckedContinuation { continuation in
                    AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
                }
            }
            guard request == id else { return }
            guard granted else { fail("请在系统设置中允许使用麦克风。", settings: true); return }
        }
        if location {
            let manager = CLLocationManager()
            tracker = manager
            manager.delegate = self
            if manager.authorizationStatus == .notDetermined {
                manager.requestWhenInUseAuthorization()
                return
            }
        }
        begin()
    }

    private func begin() {
        guard requesting, foreground, let store else { return }
        if let tracker, !authorized(tracker) {
            fail("请在系统设置中允许 RabiLink 使用定位。", settings: true)
            return
        }
        request = nil
        requesting = false
        if wantsAudio {
            guard PhoneRecordingAudioLease.claim(self) else {
                fail("麦克风正在使用中，请先结束语音或录音。")
                return
            }
            let session = AVAudioSession.sharedInstance()
            previous = (session.category, session.mode, session.categoryOptions)
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
                try session.setActive(true)
                try nextSegment(store)
            } catch {
                fail("无法开始录音，请检查麦克风和可用空间。")
                return
            }
        }
        if let tracker {
            tracker.desiredAccuracy = tracker.accuracyAuthorization == .fullAccuracy ? kCLLocationAccuracyBest : kCLLocationAccuracyReduced
            tracker.distanceFilter = kCLDistanceFilterNone
            tracker.pausesLocationUpdatesAutomatically = false
            tracker.showsBackgroundLocationIndicator = true
            if modes.contains("location") { tracker.allowsBackgroundLocationUpdates = true }
            latestPoint = nil
            samplingInterval = normal
            recordingLocation = true
            tracker.startUpdatingLocation()
        }
        started = Date()
    }

    private func nextSegment(_ store: PhoneRecordingStore) throws {
        let output = store.newClip()
        let clip = try AVAudioRecorder(url: output, settings: [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC), AVSampleRateKey: 24_000,
            AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000
        ])
        clip.delegate = self
        clip.isMeteringEnabled = true
        guard clip.record(forDuration: Double(segmentSeconds)) else { throw CocoaError(.fileWriteUnknown) }
        recorder = clip
        recordingAudio = true
    }

    func level() -> Double {
        guard let recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        return min(1, max(0, (Double(recorder.averagePower(forChannel: 0)) + 60) / 60))
    }

    private func finishSegment() {
        guard let clip = recorder, let store else { return }
        recorder = nil
        clip.delegate = nil
        clip.stop()
        let file = clip.url
        let transcribe = automaticSpeech
        saving += 1
        Task {
            defer { if self.store === store { saving -= 1 } }
            do {
                let id = try await store.finish(file)
                if self.store === store {
                    revision += 1
                    if let id, transcribe && automaticSpeech { enqueue(id, file) }
                }
            } catch {
                if self.store === store { fail("录音未能完整保存，请检查本机存储后重试。") }
            }
        }
    }

    func pause() {
        request = nil
        requesting = false
        tracker?.delegate = nil
        tracker?.stopUpdatingLocation()
        tracker = nil
        lastSample = nil
        recordingLocation = false
        finishSegment()
        recordingAudio = false
        if let previous {
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(previous.0, mode: previous.1, options: previous.2)
            PhoneRecordingAudioLease.release(self)
        }
        previous = nil
        started = nil
    }

    private func fail(_ message: String, settings: Bool = false) {
        pause()
        issue = message
        needsSettings = settings
    }

    // A local-only recognition request cannot silently fall back to a cloud provider.
    private func authorizeSpeech() async -> Bool {
        guard let store, !authorizingSpeech else { return false }
        authorizingSpeech = true
        speechIssue = nil
        let permission = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard self.store === store else { return false }
        authorizingSpeech = false
        guard permission == .authorized else {
            speechIssue = "请在系统设置中允许语音识别。录音仍保存在手机。"
            return false
        }
        guard let engine = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
              engine.supportsOnDeviceRecognition else {
            speechIssue = "这台设备尚未提供中文离线识别，可分享原录音。"
            return false
        }
        if speech == nil { speech = engine }
        return true
    }

    func setAutomaticSpeech(_ enabled: Bool) async {
        if !enabled {
            automaticSpeech = false
            cancelTranscription()
        } else if await authorizeSpeech() {
            automaticSpeech = true
        }
    }

    func transcribe(_ entry: PhoneRecordingEntry) async {
        guard case .audio(let url, _) = entry.content, await authorizeSpeech() else { return }
        enqueue(entry.id, url)
    }

    private func enqueue(_ id: Int64, _ file: URL) {
        guard speechFiles[id] == nil else { return }
        guard speechJobs.count < 8 else {
            speechIssue = "转写任务较多，请稍后从录音详情重试未转写的片段。"
            return
        }
        speechFiles[id] = file
        speechJobs.append(id)
        startNextTranscription()
    }

    private func startNextTranscription() {
        guard recognitionID == nil, let id = speechJobs.first, let file = speechFiles[id], let store else { return }
        guard let speech, speech.isAvailable, speech.supportsOnDeviceRecognition,
              SFSpeechRecognizer.authorizationStatus() == .authorized else {
            speechIssue = "本机识别暂不可用，录音已保留。可在详情中重试。"
            automaticSpeech = false
            cancelTranscription()
            return
        }
        let job = UUID()
        recognitionID = job
        let input = SFSpeechURLRecognitionRequest(url: file)
        input.requiresOnDeviceRecognition = true
        input.shouldReportPartialResults = false
        input.addsPunctuation = true
        recognition = speech.recognitionTask(with: input) { [weak self] result, error in
            guard error != nil || result?.isFinal == true else { return }
            let transcript = result?.isFinal == true ? result?.bestTranscription.formattedString : nil
            Task { @MainActor [weak self] in
                guard let self, self.recognitionID == job, self.recognition != nil else { return }
                self.recognition = nil
                do {
                    if let transcript, !transcript.isEmpty { try await store.annotate(id, with: transcript) }
                    else { self.speechIssue = "当前片段未识别出文字，原录音已保留。" }
                } catch {
                    if self.store === store { self.speechIssue = "未能保存转写文字，请检查手机存储。" }
                }
                guard self.recognitionID == job else { return }
                self.revision += 1
                self.speechFiles[id] = nil
                self.speechJobs.removeFirst()
                self.recognitionID = nil
                self.startNextTranscription()
            }
        }
    }

    private func cancelTranscription() {
        recognitionID = nil
        recognition?.cancel()
        recognition = nil
        speechFiles = [:]
        speechJobs = []
        speech = nil
    }

    private enum LookupError: Error { case noAddress }

    // A lookup is requested explicitly for one stored point, never in the location callback.
    func lookup(_ entry: PhoneRecordingEntry) async throws -> String {
        guard let store, case .location(let point) = entry.content else { throw CancellationError() }
        let fix = CLLocation(latitude: point.latitude, longitude: point.longitude)
        let places = try await CLGeocoder().reverseGeocodeLocation(fix)
        try Task.checkCancellation()
        guard self.store === store else { throw CancellationError() }
        guard let place = places.first else { throw LookupError.noAddress }
        var fields = [String]()
        for field in [place.administrativeArea, place.locality, place.subLocality, place.name].compactMap({ $0 })
            where !field.isEmpty && !fields.contains(field) {
            fields.append(field)
        }
        guard !fields.isEmpty else { throw LookupError.noAddress }
        let name = fields.joined(separator: " · ")
        try await store.annotate(entry.id, with: name)
        if self.store === store { revision += 1 }
        return name
    }

    @objc private func interrupted(_ event: Notification) {
        guard recordingAudio, let kind = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              kind == AVAudioSession.InterruptionType.began.rawValue else { return }
        fail("音频被其他应用中断，记录已暂停。")
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully success: Bool) {
        let id = ObjectIdentifier(recorder)
        Task { @MainActor [weak self] in
            guard let self, let active = self.recorder, ObjectIdentifier(active) == id, let store = self.store else { return }
            self.finishSegment()
            guard success else { self.fail("麦克风已中断，记录已暂停。"); return }
            do { try self.nextSegment(store) }
            catch { self.fail("无法开始下一段录音，记录已暂停。") }
        }
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        audioRecorderDidFinishRecording(recorder, successfully: false)
    }

    private func authorized(_ manager: CLLocationManager) -> Bool {
        manager.authorizationStatus == .authorizedAlways || manager.authorizationStatus == .authorizedWhenInUse
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager === tracker, manager.authorizationStatus != .notDetermined else { return }
        if !authorized(manager) { fail("定位权限不可用，记录已暂停。", settings: true) }
        else if requesting { begin() }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard manager === tracker else { return }
        if (error as? CLError)?.code == .locationUnknown {
            issue = "暂时收不到位置信号，正在重试。"
            return
        }
        fail("无法取得位置，请检查系统定位与授权。", settings: true)
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard manager === tracker, recordingLocation, let store else { return }
        for fix in locations {
            let age = -fix.timestamp.timeIntervalSinceNow
            guard (0...120).contains(age), (0.01...10_000).contains(fix.horizontalAccuracy),
                  CLLocationCoordinate2DIsValid(fix.coordinate), let started, fix.timestamp >= started else { continue }
            issue = nil
            let lowerSpeed = fix.speed - max(0, fix.speedAccuracy)
            var seconds = lowerSpeed >= 2 ? fastest : (lowerSpeed >= 0.5 ? max(fastest, min(15, normal)) : normal)
            if let previous = lastSample {
                let delta = fix.timestamp.timeIntervalSince(previous.timestamp)
                guard delta >= Double(fastest) else { continue }
                let moved = fix.distance(from: previous)
                let threshold = max(distance, hypot(fix.horizontalAccuracy, previous.horizontalAccuracy))
                if moved - threshold >= 2 * delta { seconds = fastest }
                else if moved >= threshold { seconds = min(seconds, max(15, fastest)) }
                if samplingInterval != seconds { samplingInterval = seconds }
                guard delta >= Double(seconds), moved >= threshold || delta >= 300 else { continue }
            }
            lastSample = fix
            let point = PhoneRecordedPoint(time: fix.timestamp, latitude: fix.coordinate.latitude,
                                           longitude: fix.coordinate.longitude, accuracy: fix.horizontalAccuracy)
            Task {
                do {
                    try await store.append(point)
                    guard self.store === store else { return }
                    if self.tracker === manager { latestPoint = point }
                    revision += 1
                } catch {
                    if self.tracker === manager { fail("位置未能保存，请检查本机可用空间。") }
                }
            }
        }
    }
}
