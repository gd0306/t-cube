import AVFoundation
import Foundation
@preconcurrency import Speech

enum VoiceCaptureError: Error, LocalizedError, Equatable, Sendable {
    case microphoneDenied
    case speechPermissionDenied
    case recognizerUnavailable
    case audioEngineFailed(String)

    var errorDescription: String? {
        switch self {
        case .microphoneDenied:
            "未获得麦克风权限。请在「系统设置 → 隐私与安全性 → 麦克风」中允许 T-Cube。"
        case .speechPermissionDenied:
            "未获得语音识别权限。请在「系统设置 → 隐私与安全性 → 语音识别」中允许 T-Cube。"
        case .recognizerUnavailable:
            "系统语音识别服务当前不可用，请检查系统语言与语音识别设置。"
        case .audioEngineFailed(let detail):
            "无法启动音频采集：\(detail)"
        }
    }

    var privacySettingsURL: URL? {
        switch self {
        case .microphoneDenied:
            URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        case .speechPermissionDenied:
            URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition")
        default:
            nil
        }
    }
}

@MainActor
protocol VoiceSpeechCapturing: AnyObject {
    func startCapture(
        onPartialTranscript: @escaping @MainActor (String) -> Void,
        onAudioLevel: @escaping @MainActor (Float) -> Void
    ) async throws

    func finishCapture() async -> String
    func cancelCapture()
}

/// Nonisolated bridge for AVAudioEngine, Speech, and TCC callbacks that macOS
/// invokes on private background queues (e.g. RealtimeMessenger.mServiceQueue).
/// Keeping these closures outside `@MainActor` prevents Swift 6 from inserting
/// `_swift_task_checkIsolatedSwift` main-queue assertions that SIGTRAP off-main.
enum VoiceAudioBridge {
    struct RecognitionUpdate: Sendable {
        let transcript: String?
        let isFinal: Bool
        let hasError: Bool
    }

    private final class TapRelay: @unchecked Sendable {
        private let request: SFSpeechAudioBufferRecognitionRequest
        private let onLevel: @Sendable (Float) -> Void

        init(request: SFSpeechAudioBufferRecognitionRequest, onLevel: @escaping @Sendable (Float) -> Void) {
            self.request = request
            self.onLevel = onLevel
        }

        func handle(buffer: AVAudioPCMBuffer) {
            request.append(buffer)
            guard let channelData = buffer.floatChannelData?[0] else { return }
            let frameCount = Int(buffer.frameLength)
            guard frameCount > 0 else { return }
            var sumSquares: Float = 0
            for i in 0..<frameCount {
                let sample = channelData[i]
                sumSquares += sample * sample
            }
            let rms = sqrt(sumSquares / Float(frameCount))
            // Map typical speech RMS (~0.01...0.22) smoothly into 0...1.
            let normalized = min(1, max(0, (rms - 0.006) * 5.2))
            onLevel(normalized)
        }
    }

    static func makeTapBlock(
        request: SFSpeechAudioBufferRecognitionRequest,
        onLevel: @escaping @Sendable (Float) -> Void
    ) -> AVAudioNodeTapBlock {
        let relay = TapRelay(request: request, onLevel: onLevel)
        return { buffer, _ in
            relay.handle(buffer: buffer)
        }
    }

    static func installTap(
        on inputNode: AVAudioInputNode,
        format: AVAudioFormat,
        request: SFSpeechAudioBufferRecognitionRequest,
        onLevel: @escaping @Sendable (Float) -> Void
    ) {
        inputNode.removeTap(onBus: 0)
        let block = makeTapBlock(request: request, onLevel: onLevel)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format, block: block)
    }

    static func startRecognitionTask(
        recognizer: SFSpeechRecognizer,
        request: SFSpeechAudioBufferRecognitionRequest,
        onUpdate: @escaping @Sendable (RecognitionUpdate) -> Void
    ) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, error in
            let update = RecognitionUpdate(
                transcript: result?.bestTranscription.formattedString,
                isFinal: result?.isFinal ?? false,
                hasError: error != nil
            )
            onUpdate(update)
        }
    }

    static func requestMicrophoneAccess() async -> Bool {
        await withCheckedContinuation { continuation in
            AVCaptureDevice.requestAccess(for: .audio) { allowed in
                continuation.resume(returning: allowed)
            }
        }
    }

    static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { authStatus in
                continuation.resume(returning: authStatus)
            }
        }
    }
}

@MainActor
final class AppleSpeechCaptureEngine: VoiceSpeechCapturing {
    nonisolated(unsafe) private var audioEngine: AVAudioEngine?
    nonisolated(unsafe) private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    nonisolated(unsafe) private var recognitionTask: SFSpeechRecognitionTask?
    private var latestTranscript = ""
    private var finalContinuation: CheckedContinuation<String, Never>?
    private var sessionGeneration: UInt64 = 0

    deinit {
        audioEngine?.stop()
        audioEngine?.inputNode.removeTap(onBus: 0)
        recognitionRequest?.endAudio()
        recognitionTask?.cancel()
    }

    func startCapture(
        onPartialTranscript: @escaping @MainActor (String) -> Void,
        onAudioLevel: @escaping @MainActor (Float) -> Void
    ) async throws {
        cancelCapture()
        sessionGeneration &+= 1
        let generation = sessionGeneration

        try await ensurePermissions()
        guard generation == sessionGeneration else { return }

        guard let recognizer = Self.makeRecognizer(), recognizer.isAvailable else {
            throw VoiceCaptureError.recognizerUnavailable
        }

        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        latestTranscript = ""
        let inputNode = engine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw VoiceCaptureError.audioEngineFailed("未检测到可用的麦克风输入设备。")
        }

        VoiceAudioBridge.installTap(on: inputNode, format: format, request: request) { level in
            Task { @MainActor in
                onAudioLevel(level)
            }
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            throw VoiceCaptureError.audioEngineFailed(error.localizedDescription)
        }

        self.audioEngine = engine
        self.recognitionRequest = request
        self.recognitionTask = VoiceAudioBridge.startRecognitionTask(recognizer: recognizer, request: request) { [weak self] update in
            Task { @MainActor [weak self] in
                guard let self, self.sessionGeneration == generation else { return }
                if let text = update.transcript, !text.isEmpty {
                    self.latestTranscript = text
                    onPartialTranscript(text)
                }
                if update.isFinal || update.hasError {
                    self.resumeFinalIfWaiting()
                }
            }
        }
    }

    func finishCapture() async -> String {
        let generation = sessionGeneration
        stopAudioInput()
        recognitionRequest?.endAudio()

        guard recognitionTask != nil else {
            let result = latestTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
            cleanupRecognition()
            return result
        }

        let finalized: String = await withCheckedContinuation { continuation in
            self.finalContinuation = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                guard let self, self.sessionGeneration == generation else { return }
                self.resumeFinalIfWaiting()
            }
        }
        cleanupRecognition()
        return finalized.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func cancelCapture() {
        sessionGeneration &+= 1
        stopAudioInput()
        recognitionRequest?.endAudio()
        recognitionTask?.cancel()
        resumeFinalIfWaiting()
        cleanupRecognition()
        latestTranscript = ""
    }

    private func stopAudioInput() {
        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        audioEngine = nil
    }

    private func cleanupRecognition() {
        recognitionRequest = nil
        recognitionTask = nil
    }

    private func resumeFinalIfWaiting() {
        guard let continuation = finalContinuation else { return }
        finalContinuation = nil
        continuation.resume(returning: latestTranscript)
    }

    private static func makeRecognizer() -> SFSpeechRecognizer? {
        if let zh = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")) {
            return zh
        }
        return SFSpeechRecognizer()
    }

    private func ensurePermissions() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            break
        case .notDetermined:
            let granted = await VoiceAudioBridge.requestMicrophoneAccess()
            if !granted { throw VoiceCaptureError.microphoneDenied }
        case .denied, .restricted:
            throw VoiceCaptureError.microphoneDenied
        @unknown default:
            throw VoiceCaptureError.microphoneDenied
        }

        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            break
        case .notDetermined:
            let status = await VoiceAudioBridge.requestSpeechAuthorization()
            if status != .authorized { throw VoiceCaptureError.speechPermissionDenied }
        case .denied, .restricted:
            throw VoiceCaptureError.speechPermissionDenied
        @unknown default:
            throw VoiceCaptureError.speechPermissionDenied
        }
    }
}
