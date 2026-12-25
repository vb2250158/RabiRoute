import AVFoundation
import Speech
import SwiftUI

/// Only the active foreground turn owns the microphone. Recognition, synthesis and
/// the other recording surfaces must not tap the input node at the same time.
@MainActor
final class PhoneVoiceAssistantAudio: NSObject, AVSpeechSynthesizerDelegate {
    private let engine = AVAudioEngine()
    private let speaker = AVSpeechSynthesizer()
    private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var recognition: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognizer: SFSpeechRecognizer?
    private var listeningID: UUID?
    private var speakingID: ObjectIdentifier?
    private var silence: Task<Void, Never>?
    private var heard = ""
    var recognitionChanged: ((String) -> Void)?
    var finished: ((String) -> Void)?
    var playbackFinished: (() -> Void)?
    var failed: ((String) -> Void)?

    override init() {
        super.init()
        speaker.delegate = self
        speaker.usesApplicationAudioSession = true
    }

    static func requestAccess() async -> Bool {
        let mic: Bool
        if #available(iOS 17, *) {
            mic = await AVAudioApplication.requestRecordPermission()
        } else {
            mic = await withCheckedContinuation { result in
                AVAudioSession.sharedInstance().requestRecordPermission { result.resume(returning: $0) }
            }
        }
        guard mic, !Task.isCancelled else { return false }
        let permission: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { result in
            SFSpeechRecognizer.requestAuthorization { result.resume(returning: $0) }
        }
        return permission == .authorized
    }

    func acquire() throws {
        guard previous == nil, PhoneRecordingAudioLease.claim(self) else {
            throw VoiceAudioError.busy
        }
        let session = AVAudioSession.sharedInstance()
        previous = (session.category, session.mode, session.categoryOptions)
        do {
            #if compiler(>=6.2)
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
            #else
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
            #endif
            try session.setActive(true)
        } catch {
            close()
            throw VoiceAudioError.unavailable
        }
    }

    func listen(language: String) throws {
        cancelListening()
        guard previous != nil, let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)),
              recognizer.isAvailable else { throw VoiceAudioError.recognition }
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw VoiceAudioError.unavailable }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        let id = UUID()
        listeningID = id
        self.request = request
        self.recognizer = recognizer
        heard = ""
        node.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.sink(request))
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
            let final = result?.isFinal == true
            let stopped = error != nil
            Task { @MainActor in
                guard let self, self.listeningID == id else { return }
                if let text, !text.isEmpty, self.heard != text {
                    self.heard = text
                    self.recognitionChanged?(text)
                    self.silence?.cancel()
                    self.silence = Task { [weak self] in
                        do { try await Task.sleep(for: .milliseconds(1500)) } catch { return }
                        guard let self, self.listeningID == id else { return }
                        self.finishListening()
                    }
                }
                if final && !self.heard.isEmpty {
                    self.finishListening()
                } else if stopped || final {
                    self.cancelListening()
                    self.failed?("语音识别已停止，请检查网络和麦克风后重试。")
                }
            }
        }
        engine.prepare()
        do { try engine.start() }
        catch { cancelListening(); throw VoiceAudioError.unavailable }
    }

    // The audio render callback runs on a realtime queue, never on the UI actor.
    private nonisolated static func sink(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in request.append(buffer) }
    }

    private func finishListening() {
        let text = heard
        cancelListening()
        if !text.isEmpty { finished?(text) }
    }

    func cancelListening() {
        silence?.cancel()
        silence = nil
        listeningID = nil
        if request != nil {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            request?.endAudio()
        }
        recognition?.cancel()
        recognition = nil
        request = nil
        recognizer = nil
        heard = ""
    }

    func speak(_ text: String, language: String) {
        cancelListening()
        stopSpeaking()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: language)
        speakingID = ObjectIdentifier(utterance)
        speaker.speak(utterance)
    }

    func stopSpeaking() {
        speakingID = nil
        speaker.stopSpeaking(at: .immediate)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            guard let self, self.speakingID == id else { return }
            self.speakingID = nil
            self.playbackFinished?()
        }
    }

    func close() {
        cancelListening()
        stopSpeaking()
        guard let previous else { return }
        self.previous = nil
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(previous.0, mode: previous.1, options: previous.2)
        PhoneRecordingAudioLease.release(self)
    }

    private enum VoiceAudioError: String, LocalizedError {
        case busy = "麦克风正在使用中，请先暂停其他录音。"
        case recognition = "系统语音识别暂不可用，请检查语言和网络。"
        case unavailable = "无法启动麦克风，请检查音频设备。"
        var errorDescription: String? { rawValue }
    }
}
