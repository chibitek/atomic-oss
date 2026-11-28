// Apple's on-device model behind a line-delimited JSON protocol on
// stdin/stdout. One long-lived process; each request runs in its own
// LanguageModelSession. Requests:
//   {"id","op":"availability"}
//   {"id","op":"respond","instructions","prompt","maxTokens"?}
//   {"id","op":"stream","instructions","prompt","maxTokens"?}
//   {"id","op":"cancel"}
// Every reply line carries the request id.
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

final class Output: @unchecked Sendable {
  private let lock = NSLock()

  func send(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object, options: []) else { return }
    data.append(0x0A)
    lock.lock()
    FileHandle.standardOutput.write(data)
    lock.unlock()
  }
}

final class Tasks: @unchecked Sendable {
  private let lock = NSLock()
  private var running: [String: Task<Void, Never>] = [:]

  func set(_ id: String, _ task: Task<Void, Never>?) {
    lock.lock()
    running[id] = task
    lock.unlock()
  }

  func cancel(_ id: String) {
    lock.lock()
    let task = running.removeValue(forKey: id)
    lock.unlock()
    task?.cancel()
  }
}

let output = Output()
let tasks = Tasks()

func availability() -> [String: Any] {
  #if arch(arm64) && canImport(FoundationModels)
  if #available(macOS 26.0, *) {
    let model = SystemLanguageModel.default
    var reply: [String: Any] = ["available": false]
    if #available(macOS 26.4, *) { reply["contextSize"] = model.contextSize } else { reply["contextSize"] = 4096 }
    switch model.availability {
    case .available:
      reply["available"] = true
    case .unavailable(.appleIntelligenceNotEnabled):
      reply["reason"] = "not-enabled"
    case .unavailable(.deviceNotEligible):
      reply["reason"] = "device-not-eligible"
    case .unavailable(.modelNotReady):
      reply["reason"] = "model-not-ready"
    case .unavailable:
      reply["reason"] = "unavailable"
    }
    return reply
  }
  return ["available": false, "reason": "os-too-old", "contextSize": 0]
  #else
  return ["available": false, "reason": "unsupported-hardware", "contextSize": 0]
  #endif
}

func describe(_ error: Error) -> String {
  #if arch(arm64) && canImport(FoundationModels)
  if #available(macOS 26.0, *), let generation = error as? LanguageModelSession.GenerationError {
    switch generation {
    case .exceededContextWindowSize: return "context-window-exceeded"
    case .guardrailViolation: return "guardrail-violation"
    case .unsupportedLanguageOrLocale: return "unsupported-language"
    case .assetsUnavailable: return "assets-unavailable"
    case .rateLimited: return "rate-limited"
    case .concurrentRequests: return "concurrent-requests"
    case .refusal: return "refusal"
    default: return "generation-failed"
    }
  }
  #endif
  return String(describing: error)
}

func generate(id: String, request: [String: Any], stream: Bool) async {
  #if arch(arm64) && canImport(FoundationModels)
  if #available(macOS 26.0, *) {
    guard case .available = SystemLanguageModel.default.availability else {
      output.send(["id": id, "error": (availability()["reason"] as? String) ?? "unavailable"])
      return
    }
    let instructions = request["instructions"] as? String ?? ""
    let prompt = request["prompt"] as? String ?? ""
    var options = GenerationOptions()
    if let maxTokens = request["maxTokens"] as? Int, maxTokens > 0 { options.maximumResponseTokens = maxTokens }
    let session = instructions.isEmpty ? LanguageModelSession() : LanguageModelSession(instructions: instructions)
    do {
      if stream {
        var sent = ""
        for try await snapshot in session.streamResponse(to: prompt, options: options) {
          if Task.isCancelled { break }
          let text = snapshot.content
          if text.hasPrefix(sent) {
            let delta = String(text.dropFirst(sent.count))
            if !delta.isEmpty { output.send(["id": id, "delta": delta]) }
          } else {
            output.send(["id": id, "replace": text])
          }
          sent = text
        }
        output.send(Task.isCancelled ? ["id": id, "error": "cancelled"] : ["id": id, "done": true, "text": sent])
      } else {
        let response = try await session.respond(to: prompt, options: options)
        output.send(Task.isCancelled ? ["id": id, "error": "cancelled"] : ["id": id, "text": response.content])
      }
    } catch {
      output.send(["id": id, "error": Task.isCancelled ? "cancelled" : describe(error)])
    }
    return
  }
  #endif
  output.send(["id": id, "error": (availability()["reason"] as? String) ?? "unavailable"])
}

@main
struct IntelligenceHelper {
  static func main() async {
    while let line = readLine(strippingNewline: true) {
      guard let data = line.data(using: .utf8),
            let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let id = request["id"] as? String else {
        output.send(["id": NSNull(), "error": "bad-request"])
        continue
      }
      switch request["op"] as? String {
      case "availability":
        var reply = availability()
        reply["id"] = id
        output.send(reply)
      case "respond", "stream":
        let stream = (request["op"] as? String) == "stream"
        let task = Task.detached {
          await generate(id: id, request: request, stream: stream)
          tasks.set(id, nil)
        }
        tasks.set(id, task)
      case "cancel":
        tasks.cancel(id)
      default:
        output.send(["id": id, "error": "unknown-op"])
      }
    }
  }
}
