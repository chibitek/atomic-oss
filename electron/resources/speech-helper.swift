// Native macOS speech-to-text helper. Streams NDJSON lines to stdout:
//   {"partial":true,"text":"…","utteranceEnd":false}  while recognizing
//   {"partial":false,"text":"…","utteranceEnd":true}  final result, then exit 0
//   {"error":"…"}                 then exit 1
//   {"listening":true}            with --announce: the microphone is open
//   {"microphone":true|false}     with --ask-mic: only the grant, then exit 0
// Runs until the final result or a per-session stop marker. Launched by
// electron/speech.mjs as this background app bundle so macOS can resolve the
// microphone and speech purpose strings in its Info.plist.
//
// `--endpoint-ms N` ends the audio stream after N milliseconds without a
// transcript change. SFSpeechRecognizer does not finalize a buffer-backed
// request on silence by itself; it only produces `isFinal` after endAudio().
// Composer dictation omits this flag and keeps its existing press-to-stop
// behavior, while call mode opts into silence endpointing.
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj),
    let line = String(data: data, encoding: .utf8)
  {
    print(line)
    fflush(stdout)
  }
}

func fail(_ message: String) -> Never {
  emit(["error": message])
  exit(1)
}

// Text-only mode exits before touching speech or microphone permissions.
if CommandLine.arguments.contains("--analyze-text") {
  var data = Data()
  while data.count <= 80_000 {
    let chunk = FileHandle.standardInput.readData(ofLength: min(4_096, 80_001 - data.count))
    if chunk.isEmpty { break }
    data.append(chunk)
  }
  guard data.count <= 80_000, let text = String(data: data, encoding: .utf8) else { fail("invalid-text") }
  let analysis = LocalTextAnalyzer.analyze(text)
  guard let encoded = try? JSONEncoder().encode(analysis),
        let object = try? JSONSerialization.jsonObject(with: encoded) as? [String: Any] else { fail("analysis-failed") }
  emit(object)
  exit(0)
}

let endpointMs: Int = {
  let args = CommandLine.arguments
  guard
    let index = args.firstIndex(of: "--endpoint-ms"),
    index + 1 < args.count,
    let value = Int(args[index + 1])
  else { return 0 }
  return min(5_000, max(250, value))
}()

let stopFile: String? = {
  let args = CommandLine.arguments
  guard let index = args.firstIndex(of: "--stop-file"), index + 1 < args.count else { return nil }
  return args[index + 1]
}()

let finishFile: String? = {
  let args = CommandLine.arguments
  guard let index = args.firstIndex(of: "--finish-file"), index + 1 < args.count else { return nil }
  return args[index + 1]
}()

// LaunchServices gives the helper the bundle identity TCC needs, but it also
// means the parent cannot terminate it by killing the `open -W` process. A
// per-session stop marker keeps intentional mute/hang-up deterministic.
var stopTimer: DispatchSourceTimer?
if let stopFile {
  let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
  timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
  timer.setEventHandler {
    if FileManager.default.fileExists(atPath: stopFile) { exit(0) }
  }
  stopTimer = timer
  timer.resume()
}

// Push-to-talk release must finalize recognition rather than cancel it. The
// handler is installed once the audio engine exists; the timer keeps polling
// if an unusually fast key release beats authorization/setup.
var finishHandler: (() -> Void)?
var finishTimer: DispatchSourceTimer?
if let finishFile {
  let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
  timer.schedule(deadline: .now() + .milliseconds(50), repeating: .milliseconds(50))
  timer.setEventHandler {
    guard FileManager.default.fileExists(atPath: finishFile), let finish = finishHandler else { return }
    timer.cancel()
    finish()
  }
  finishTimer = timer
  timer.resume()
}

let announce = CommandLine.arguments.contains("--announce")

/// What the microphone hears before the recognizer is ready, kept in order and handed over once it is: loading the
/// recognizer takes about a second, and people start speaking at once.
final class AudioBacklog {
  private static let maxSeconds = 30.0
  private let lock = NSLock()
  private var kept: [AVAudioPCMBuffer] = []
  private var seconds = 0.0
  private var feed: ((AVAudioPCMBuffer) -> Void)?

  func take(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    if let feed { feed(buffer); return }
    // The engine reuses its buffers, so what waits is a copy.
    guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else { return }
    copy.frameLength = buffer.frameLength
    let from = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
    let to = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
    for (source, target) in zip(from, to) {
      guard let bytes = source.mData, let room = target.mData else { continue }
      memcpy(room, bytes, Int(min(source.mDataByteSize, target.mDataByteSize)))
    }
    kept.append(copy)
    seconds += Self.length(copy)
    while seconds > Self.maxSeconds, !kept.isEmpty { seconds -= Self.length(kept.removeFirst()) }
  }

  func handOver(to next: @escaping (AVAudioPCMBuffer) -> Void) {
    lock.lock()
    defer { lock.unlock() }
    for buffer in kept { next(buffer) }
    kept = []
    feed = next
  }

  private static func length(_ buffer: AVAudioPCMBuffer) -> Double { Double(buffer.frameLength) / buffer.format.sampleRate }
}

/// SFSpeechRecognizer can keep revising/re-emitting a partial transcript
/// after the user stops talking. Only a changed transcript resets the timer.
final class SilenceEndpointer {
  private let queue = DispatchQueue(label: "com.openmausbot.speech.endpoint")
  private let gap: TimeInterval
  private let finish: () -> Void
  private var timer: DispatchSourceTimer?
  private var lastText = ""
  private var lastChange = DispatchTime.now()
  private var finished = false

  init(gapMs: Int, finish: @escaping () -> Void) {
    gap = Double(gapMs) / 1_000
    self.finish = finish
  }

  func start() {
    let source = DispatchSource.makeTimerSource(queue: queue)
    source.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
    source.setEventHandler { [weak self] in self?.tick() }
    timer = source
    source.resume()
  }

  func saw(_ text: String) {
    queue.async {
      guard !self.finished, !text.isEmpty, text != self.lastText else { return }
      self.lastText = text
      self.lastChange = .now()
    }
  }

  private func tick() {
    // Never terminate an empty turn: a call may be quiet for as long as the
    // user needs before they begin speaking.
    guard !finished, !lastText.isEmpty else { return }
    let silentFor = Double(DispatchTime.now().uptimeNanoseconds - lastChange.uptimeNanoseconds) / 1_000_000_000
    guard silentFor >= gap else { return }
    finished = true
    timer?.cancel()
    timer = nil
    finish()
  }
}

/// macOS 26+ SpeechAnalyzer path. Unlike SFSpeechRecognizer it keeps working
/// when Dictation (System Settings > Keyboard > Dictation) is off and does not
/// need the Speech Recognition grant; only the microphone. Same NDJSON
/// contract as the legacy path: partials, then one final result, then exit 0.
@available(macOS 26.0, *)
final class AnalyzerSession {
  private let engine = AVAudioEngine()
  private var analyzer: SpeechAnalyzer?
  private var inputs: AsyncStream<AnalyzerInput>.Continuation?
  private var endpointer: SilenceEndpointer?
  private var finalized = ""
  private var volatile = ""
  private var audioFinished = false

  private var transcript: String { [finalized, volatile].filter { !$0.isEmpty }.joined(separator: " ") }

  /// Opens the microphone first, then loads the analyzer and gives it what was
  /// said meanwhile. Throws with the microphone closed again when this Mac
  /// cannot use the analyzer (the caller then falls back to SFSpeechRecognizer).
  func start() async throws {
    let node = engine.inputNode
    let micFormat = node.outputFormat(forBus: 0)
    guard micFormat.sampleRate > 0, micFormat.channelCount > 0 else { throw NSError(domain: "speech-helper", code: 3) }
    let backlog = AudioBacklog()
    node.installTap(onBus: 0, bufferSize: 2048, format: micFormat) { buffer, _ in backlog.take(buffer) }
    do {
      engine.prepare()
      try engine.start()
      finishHandler = { [self] in finishAudio() }
      if announce { emit(["listening": true]) }
      try await recognize(micFormat, from: backlog)
    } catch {
      // Let go before the recognizer could load: there is nothing left to fall back for.
      if audioFinished { fail("no-speech") }
      finishHandler = nil
      engine.stop()
      node.removeTap(onBus: 0)
      throw error
    }
  }

  private func recognize(_ micFormat: AVAudioFormat, from backlog: AudioBacklog) async throws {
    let candidates =
      Locale.preferredLanguages.map { Locale(identifier: $0) }
      + [Locale.current, Locale(identifier: "en-US")]
    var picked: Locale?
    for candidate in candidates {
      if let supported = await SpeechTranscriber.supportedLocale(equivalentTo: candidate) { picked = supported; break }
    }
    guard let locale = picked else { throw NSError(domain: "speech-helper", code: 1) }
    let transcriber = SpeechTranscriber(
      locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
    if await AssetInventory.status(forModules: [transcriber]) != .installed {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
      }
    }
    guard
      let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: micFormat),
      let converter = AVAudioConverter(from: micFormat, to: target)
    else { throw NSError(domain: "speech-helper", code: 2) }
    let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    try await analyzer.prepareToAnalyze(in: target)

    Task { [self] in
      do {
        for try await result in transcriber.results {
          let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
          if result.isFinal {
            if !text.isEmpty { finalized = [finalized, text].filter { !$0.isEmpty }.joined(separator: " ") }
            volatile = ""
          } else {
            volatile = text
          }
          let current = transcript
          if !current.isEmpty {
            endpointer?.saw(current)
            emit(["partial": true, "text": current, "utteranceEnd": false])
          }
        }
      } catch {
        if transcript.isEmpty { fail("no-speech") }
      }
      let heard = transcript
      if heard.isEmpty { fail("no-speech") }
      emit(["partial": false, "text": heard, "utteranceEnd": true])
      exit(0)
    }
    try await analyzer.start(inputSequence: stream)

    if endpointMs > 0 {
      endpointer = SilenceEndpointer(gapMs: endpointMs) { [self] in finishAudio() }
      endpointer?.start()
    }
    backlog.handOver { buffer in
      let ratio = target.sampleRate / micFormat.sampleRate
      let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
      guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
      var fed = false
      var error: NSError?
      converter.convert(to: out, error: &error) { _, status in
        if fed { status.pointee = .noDataNow; return nil }
        fed = true
        status.pointee = .haveData
        return buffer
      }
      if error == nil, out.frameLength > 0 { continuation.yield(AnalyzerInput(buffer: out)) }
    }
    DispatchQueue.main.async { [self] in
      self.analyzer = analyzer
      inputs = continuation
      if audioFinished { flush() }
    }
  }

  /// Stop capture, then let the analyzer flush its last words into a final result.
  func finishAudio() {
    DispatchQueue.main.async { [self] in
      guard !audioFinished else { return }
      audioFinished = true
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
      flush()
    }
  }

  /// Nothing to flush while the analyzer is still loading: it does this itself once it is ready.
  private func flush() {
    guard let analyzer, let inputs else { return }
    inputs.finish()
    Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
  }
}

var analyzerSession: AnyObject?

/// Legacy path: SFSpeechRecognizer (needs the Speech Recognition grant and
/// macOS Dictation on).
func startLegacyRecognition() {
  SFSpeechRecognizer.requestAuthorization { status in
    guard status == .authorized else { fail("speech-not-authorized") }
    DispatchQueue.main.async { startRecognition() }
  }
}

// The microphone is asked for first: it is the grant every path needs. A
// refused microphone does not make AVAudioEngine throw (it records silence),
// so ask explicitly and name a missing grant the moment a session starts.
AVCaptureDevice.requestAccess(for: .audio) { granted in
  if CommandLine.arguments.contains("--ask-mic") {
    emit(["microphone": granted])
    exit(0)
  }
  guard granted else { fail("mic-not-authorized") }
  DispatchQueue.main.async {
    if #available(macOS 26.0, *) {
      let session = AnalyzerSession()
      analyzerSession = session
      Task {
        do { try await session.start() } catch {
          // No analyzer on this Mac (unsupported language, model download
          // failed): fall back to Apple's classic recognizer.
          analyzerSession = nil
          DispatchQueue.main.async { startLegacyRecognition() }
        }
      }
    } else {
      startLegacyRecognition()
    }
  }
}

func startRecognition() {
  // Recognize in the user's language: a hardcoded en-US recognizer
  // transcribes everyone else into nonsense. First preference that has an
  // available recognizer wins, with en-US as the last resort.
  let candidates =
    Locale.preferredLanguages.map { Locale(identifier: $0) }
    + [Locale.current, Locale(identifier: "en-US")]
  guard
    let recognizer = candidates.lazy.compactMap({ SFSpeechRecognizer(locale: $0) })
      .first(where: { $0.isAvailable })
  else { fail("recognizer-unavailable") }

  let request = SFSpeechAudioBufferRecognitionRequest()
  request.shouldReportPartialResults = true
  if recognizer.supportsOnDeviceRecognition {
    request.requiresOnDeviceRecognition = true
  }

  let engine = AVAudioEngine()
  let node = engine.inputNode
  var audioFinished = false
  let finishAudio = {
    DispatchQueue.main.async {
      guard !audioFinished else { return }
      audioFinished = true
      engine.stop()
      node.removeTap(onBus: 0)
      request.endAudio()
    }
  }
  finishHandler = finishAudio
  var endpointer: SilenceEndpointer?
  if endpointMs > 0 {
    endpointer = SilenceEndpointer(gapMs: endpointMs) {
      // Stop capture before ending the request: appending another audio
      // buffer after endAudio() can make the recognition task fail instead
      // of delivering its final transcript.
      finishAudio()
    }
    endpointer?.start()
  }
  // Audio interfaces can present many input channels (a UA Apollo shows 16) with the mic on only one
  // of them. SFSpeechRecognizer fails with a generic error on such buffers, so above two channels the
  // helper feeds it mono: the channel carrying the most signal, tracked with a slow-decaying peak so
  // it doesn't hop between channels mid-sentence. Mono and stereo devices take the original path.
  let inputFormat = node.outputFormat(forBus: 0)
  let channelCount = Int(inputFormat.channelCount)
  let monoFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: inputFormat.sampleRate, channels: 1, interleaved: false)
  var channelPeaks = [Float](repeating: 0, count: channelCount)
  node.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { buffer, _ in
    guard channelCount > 2, let monoFormat, let source = buffer.floatChannelData,
      let mono = AVAudioPCMBuffer(pcmFormat: monoFormat, frameCapacity: buffer.frameLength),
      let target = mono.floatChannelData
    else {
      request.append(buffer)
      return
    }
    let frames = Int(buffer.frameLength)
    var loudest = 0
    for channel in 0..<channelCount {
      var peak: Float = 0
      for frame in 0..<frames { peak = max(peak, abs(source[channel][frame])) }
      channelPeaks[channel] = max(channelPeaks[channel] * 0.999, peak)
      if channelPeaks[channel] > channelPeaks[loudest] { loudest = channel }
    }
    mono.frameLength = buffer.frameLength
    target[0].update(from: source[loudest], count: frames)
    request.append(mono)
  }
  do {
    engine.prepare()
    try engine.start()
  } catch { fail("mic-failed") }

  var heardSpeech = false
  recognizer.recognitionTask(with: request) { result, error in
    if let result = result {
      heardSpeech = true
      let text = result.bestTranscription.formattedString
      endpointer?.saw(text)
      // The recognizer restarts its transcript after each pause; metadata
      // arrives only on an utterance's last result (speech-transcript.mjs).
      emit([
        "partial": !result.isFinal, "text": text,
        "utteranceEnd": result.speechRecognitionMetadata != nil,
      ])
      if result.isFinal { exit(0) }
    }
    // With the microphone granted, an error before any words means the
    // person stopped without speaking (or the input was silent).
    if let error = error {
      // kLSRErrorDomain 201: macOS Dictation (System Settings > Keyboard >
      // Dictation) is off, so on-device recognition cannot run. Name it
      // instead of reporting a silent mic.
      let ns = error as NSError
      if ns.domain == "kLSRErrorDomain" && ns.code == 201 && !heardSpeech { fail("dictation-disabled") }
      fail(heardSpeech ? "recognition-error" : "no-speech")
    }
  }
}

RunLoop.main.run()
