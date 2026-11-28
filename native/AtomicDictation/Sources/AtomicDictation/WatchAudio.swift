// `atomic-dictation --watch-audio --parent-pid <pid> --stop-file <path> [--engine auto|apple|parakeet] [--locale en-US]`
//
// Watch-Along's on-device speech (docs/chibitek/watch-along/spec.md,
// "Transcript sources" item 3). Hears only the sound Atomic itself plays (a
// Core Audio process tap on Atomic's own processes, macOS 14.2 and later),
// never the microphone, feeds it to the dictation engines, and prints one
// JSON line per event on stdout. Audio stays in memory and is never written
// anywhere. The first tap asks for macOS's system audio permission, worded by
// NSAudioCaptureUsageDescription in Info.plist.
//
//   {"event":"started","engine":"apple"}
//   {"event":"heard"}                                          the first sound
//   {"event":"final","text":"...","startWallMs":...,"endWallMs":...}
//   {"event":"error","reason":"..."}                           then it exits
//
// It stops when the stop file appears or Atomic's main process is gone.
import AVFoundation
import CoreAudio
import DictationCore
import Foundation

enum WatchAudioFailure: String, Error {
    case unsupported
    case modelMissing = "model-missing"
    case noAudio = "no-audio"
    case engineFailed = "engine-failed"
}

/// One JSON object per line on stdout, written whole from any thread.
final class EventWriter: @unchecked Sendable {
    private let lock = NSLock()

    func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        lock.withLock { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
    }
}

/// Seconds of audio fed to the engine, mapped back to the wall clock. A new
/// mark is set each time the tap starts, so time the tap was down (Atomic
/// started a new audio process) is not counted as audio.
final class AudioClock: @unchecked Sendable {
    private let lock = NSLock()
    private var fed = 0.0
    private var marks: [(fed: Double, wallMs: Double)] = []
    private var markPending = true

    func restarted() { lock.withLock { markPending = true } }

    func fed(seconds: Double) {
        lock.withLock {
            if markPending {
                marks.append((fed, Date().timeIntervalSince1970 * 1_000 - seconds * 1_000))
                markPending = false
            }
            fed += seconds
        }
    }

    func wallMs(at seconds: Double) -> Double? {
        lock.withLock {
            guard let mark = marks.last(where: { $0.fed <= seconds + 0.001 }) else { return nil }
            return mark.wallMs + (seconds - mark.fed) * 1_000
        }
    }
}

@available(macOS 14.2, *)
final class ProcessTap {
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private let queue = DispatchQueue(label: "com.chibitek.atomic.watch-audio", qos: .userInitiated)
    private(set) var processes: Set<AudioObjectID> = []

    /// Audio processes that are Atomic's main process or one of its direct
    /// children (Electron's renderer, GPU and audio service processes).
    static func atomicProcesses(parent: pid_t) -> Set<AudioObjectID> {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                                 mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &objects) == noErr else { return [] }
        return Set(objects.filter { object in
            guard let pid = pid(of: object) else { return false }
            return pid == parent || parentPID(of: pid) == parent
        })
    }

    private static func pid(of object: AudioObjectID) -> pid_t? {
        var address = AudioObjectPropertyAddress(mSelector: kAudioProcessPropertyPID,
                                                 mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var pid: pid_t = -1
        var size = UInt32(MemoryLayout<pid_t>.size)
        return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &pid) == noErr && pid > 0 ? pid : nil
    }

    static func parentPID(of pid: pid_t) -> pid_t? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        return info.kp_eproc.e_ppid
    }

    /// Tap these processes, mixed to mono and still audible to the person.
    func start(_ processes: Set<AudioObjectID>, onBuffer: @escaping (AVAudioPCMBuffer) -> Void) throws {
        stop()
        let description = CATapDescription(monoMixdownOfProcesses: Array(processes))
        description.uuid = UUID()
        description.muteBehavior = .unmuted
        description.isPrivate = true
        description.name = "Atomic Watch-Along"
        var tap = AudioObjectID(kAudioObjectUnknown)
        guard AudioHardwareCreateProcessTap(description, &tap) == noErr, tap != kAudioObjectUnknown else { throw WatchAudioFailure.noAudio }
        tapID = tap

        var formatAddress = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat,
                                                       mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var stream = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioObjectGetPropertyData(tap, &formatAddress, 0, nil, &size, &stream) == noErr,
              let format = AVAudioFormat(streamDescription: &stream) else { stop(); throw WatchAudioFailure.noAudio }

        let aggregate: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Atomic Watch-Along",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
        ]
        var device = AudioObjectID(kAudioObjectUnknown)
        guard AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &device) == noErr else { stop(); throw WatchAudioFailure.noAudio }
        aggregateID = device
        var proc: AudioDeviceIOProcID?
        let created = AudioDeviceCreateIOProcIDWithBlock(&proc, device, queue) { _, input, _, _, _ in
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, bufferListNoCopy: input, deallocator: nil), buffer.frameLength > 0 else { return }
            onBuffer(buffer)
        }
        guard created == noErr, let proc else { stop(); throw WatchAudioFailure.noAudio }
        procID = proc
        guard AudioDeviceStart(device, proc) == noErr else { stop(); throw WatchAudioFailure.noAudio }
        self.processes = processes
    }

    func stop() {
        if aggregateID != kAudioObjectUnknown {
            if let procID {
                AudioDeviceStop(aggregateID, procID)
                AudioDeviceDestroyIOProcID(aggregateID, procID)
            }
            AudioHardwareDestroyAggregateDevice(aggregateID)
        }
        if tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tapID) }
        procID = nil
        aggregateID = AudioObjectID(kAudioObjectUnknown)
        tapID = AudioObjectID(kAudioObjectUnknown)
        processes = []
    }
}

enum WatchAudio {
    static func run(parent: pid_t, stopFile: String, engine: String?, locale: String?) async -> Int32 {
        let out = EventWriter()
        guard #available(macOS 14.2, *) else {
            out.send(["event": "error", "reason": WatchAudioFailure.unsupported.rawValue])
            return 1
        }
        do {
            try await listen(parent: parent, stopFile: stopFile, engine: engine, locale: locale.map(Locale.init(identifier:)) ?? Locale.current, out: out)
            return 0
        } catch {
            let reason = (error as? WatchAudioFailure ?? .engineFailed).rawValue
            out.send(["event": "error", "reason": reason])
            return 1
        }
    }

    /// Apple's engine on macOS 26 when its model is installed, otherwise
    /// Parakeet when downloaded. Nothing is downloaded from here: the session
    /// says the model is missing and Settings offers the download.
    static func transcriber(engine: String?, locale: Locale) async throws -> (TakeTranscriber, String) {
        let wanted = engine ?? "auto"
        if #available(macOS 26.0, *), wanted != "parakeet", await AppleTranscriber.installed(locale: locale) {
            return (AppleTranscriber(locale: locale, vocabulary: []), "apple")
        }
        if wanted != "apple", ParakeetSession.installed() { return (ParakeetTranscriber(), "parakeet") }
        throw WatchAudioFailure.modelMissing
    }

    @available(macOS 14.2, *)
    static func listen(parent: pid_t, stopFile: String, engine: String?, locale: Locale, out: EventWriter) async throws {
        let (transcriber, kind) = try await transcriber(engine: engine, locale: locale)
        let clock = AudioClock()
        let heard = Heard()
        let events = TranscriberEvents(timedFinal: { text, start, end in
            guard let startWallMs = clock.wallMs(at: start), let endWallMs = clock.wallMs(at: end) else { return }
            out.send(["event": "final", "text": text, "startWallMs": startWallMs.rounded(), "endWallMs": endWallMs.rounded()])
        })
        let tap = ProcessTap()
        var started = false
        defer { tap.stop() }
        while !FileManager.default.fileExists(atPath: stopFile), kill(parent, 0) == 0 {
            let processes = ProcessTap.atomicProcesses(parent: parent)
            if !processes.isEmpty, processes != tap.processes {
                if !started {
                    do {
                        try await transcriber.start(inputFormat: AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!, events: events)
                    } catch {
                        throw WatchAudioFailure.engineFailed
                    }
                    started = true
                    out.send(["event": "started", "engine": kind])
                }
                clock.restarted()
                try tap.start(processes) { buffer in
                    clock.fed(seconds: Double(buffer.frameLength) / buffer.format.sampleRate)
                    if heard.first(buffer) { out.send(["event": "heard"]) }
                    transcriber.append(buffer)
                }
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        tap.stop()
        if started { _ = try? await transcriber.finish() }
    }
}

/// True once, for the first buffer with sound in it. Silence until then means
/// nothing is playing yet, the player is muted, or macOS has not allowed the
/// tap (it then hands over silence rather than an error).
final class Heard: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func first(_ buffer: AVAudioPCMBuffer) -> Bool {
        guard let data = buffer.floatChannelData else { return false }
        let rms = EnergyVAD.rms(UnsafeBufferPointer(start: data[0], count: Int(buffer.frameLength)))
        return lock.withLock {
            guard !done, rms > 0.001 else { return false }
            done = true
            return true
        }
    }
}
