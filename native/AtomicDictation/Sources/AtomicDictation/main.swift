// Atomic Dictation: system-wide dictation for Atomic (docs/chibitek/dictation.md).
// A background app (LSUIElement) that Atomic launches through LaunchServices
// so macOS attributes Microphone, Accessibility and Input Monitoring to this
// bundle's own identity. Usage:
//   Atomic Dictation.app --socket <path> --token-file <path>
//   atomic-dictation --transcribe-file <audio> [--engine apple|parakeet]   (SelfTest.swift)
//   Atomic Dictation.app --watch-audio --parent-pid <pid> --stop-file <path>   (WatchAudio.swift)
import AppKit

func argument(_ name: String) -> String? {
    let args = CommandLine.arguments
    guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
    return args[index + 1]
}

if let file = argument("--transcribe-file") {
    let engine = argument("--engine"), locale = argument("--locale")
    let chunks = CommandLine.arguments.contains("--chunks")
    Task {
        let code = await SelfTest.run(file: file, engine: engine, locale: locale, chunks: chunks)
        exit(code)
    }
    RunLoop.main.run()
}

if CommandLine.arguments.contains("--watch-audio") {
    guard let parent = argument("--parent-pid").flatMap(Int32.init), parent > 1, let stopFile = argument("--stop-file") else {
        FileHandle.standardError.write(Data("--watch-audio needs --parent-pid and --stop-file.\n".utf8))
        exit(2)
    }
    let engine = argument("--engine"), locale = argument("--locale")
    Task {
        exit(await WatchAudio.run(parent: parent, stopFile: stopFile, engine: engine, locale: locale))
    }
    RunLoop.main.run()
}

guard let socketPath = argument("--socket"), let tokenPath = argument("--token-file") else {
    FileHandle.standardError.write(Data("Atomic Dictation is started by Atomic. Open Atomic: Settings > General > Dictation.\n".utf8))
    exit(2)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let bridge = BridgeClient(socketPath: socketPath, tokenPath: tokenPath)
let controller = MainActor.assumeIsolated { Controller(bridge: bridge) }
bridge.start()
app.run()
