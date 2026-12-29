// The on-device reply voice. LFM2.5-Audio runs on the same MLX runtime as
// the downloaded chat models and turns one utterance into 24 kHz audio.
// It is loaded from the verified local folder only: no downloader, no
// network, and it is given back on memory pressure or when voice mode ends.
import CompanionCore
import Foundation
import MLX
import MLXAudioSTS
import os

private let voiceLog = Logger(subsystem: "com.chibitek.atomic", category: "LocalVoice")

actor LocalVoiceEngine {
    private struct Resident {
        let key: String
        let model: LFM2AudioModel
        let detokenizer: LFM2AudioDetokenizer
    }
    private var resident: Resident?
    private var busy = false
    private var releasePending = false

    /// Audio frames for one utterance. The codec runs at 12.5 frames a
    /// second, so this is well past any single sentence Walkie sends.
    private static let maxFrames = 1024

    func speech(_ text: String, speaker: LocalVoice.Speaker, model voice: DownloadableModel, directory: URL) async throws -> Data {
        guard !busy else { throw DownloadedModelError.busy }
        busy = true
        defer {
            busy = false
            if releasePending { releaseNow(reason: "deferred until the utterance finished") }
        }
        let loaded = try await load(voice, directory: directory)
        try Task.checkCancellation()
        guard let processor = loaded.model.processor else { throw DownloadedModelError.notInstalled }

        let chat = ChatState(processor: processor)
        chat.newTurn(role: "system")
        chat.addText(speaker.prompt)
        chat.endTurn()
        chat.newTurn(role: "user")
        chat.addText(text)
        chat.endTurn()
        chat.newTurn(role: "assistant")
        chat.addAudioStartToken()

        let config = LFMGenerationConfig(maxNewTokens: Self.maxFrames, audioTemperature: 0.8, audioTopK: 4)
        var frames: [MLXArray] = []
        for try await (token, modality) in loaded.model.generateSequential(
            textTokens: chat.getTextTokens(), audioFeatures: chat.getAudioFeatures(),
            modalities: chat.getModalities(), config: config
        ) {
            try Task.checkCancellation()
            eval(token)
            guard modality == .audioOut else { continue }
            if token[0].item(Int.self) == lfmAudioEOSToken { break }
            frames.append(token)
        }
        guard !frames.isEmpty else { throw LocalizedModelError(String(localized: "The on-device voice produced no audio.")) }
        let codes = MLX.stacked(frames, axis: 0).transposed(1, 0).expandedDimensions(axis: 0)
        let waveform = loaded.detokenizer(codes)
        eval(waveform)
        let samples = waveform.reshaped(-1).asType(.float32).asArray(Float.self)
        return LocalVoice.wav(samples: samples, sampleRate: loaded.model.sampleRate)
    }

    func release(reason: String) {
        if busy { releasePending = true } else { releaseNow(reason: reason) }
    }

    private func load(_ voice: DownloadableModel, directory: URL) async throws -> Resident {
        if let resident, resident.key == voice.storageKey { return resident }
        releaseNow(reason: "loading \(voice.id)")
        guard Int64(os_proc_available_memory()) > LocalWarmBrain.requiredFreeBytes(model: voice, weightsResident: false) else {
            throw LocalizedModelError(String(localized: "There isn't enough available memory for the on-device voice right now."))
        }
        let model = try await LFM2AudioModel.fromModelDirectory(directory)
        let detokenizer = try LFM2AudioDetokenizer.fromPretrained(modelPath: directory)
        let loaded = Resident(key: voice.storageKey, model: model, detokenizer: detokenizer)
        resident = loaded
        voiceLog.notice("Loaded on-device voice \(voice.id, privacy: .public)")
        return loaded
    }

    private func releaseNow(reason: String) {
        releasePending = false
        guard resident != nil else { return }
        voiceLog.notice("Releasing on-device voice: \(reason, privacy: .public)")
        resident = nil
        Memory.clearCache()
    }
}
