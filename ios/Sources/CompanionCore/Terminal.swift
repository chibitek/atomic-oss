// The Computer panel's Terminal on the phone (docs/computer-terminal.md).
//
// The computer opens a shell in the bot's Local VM, on its VPS, or on the
// computer itself, and streams what it prints as newline-delimited JSON. The
// phone is a line console, not a terminal emulator: colours and cursor moves
// are dropped, and what is left is plain text with carriage returns and
// backspaces applied. Full-screen programs (vim, top) are out of scope here.
//
// The sidecar admits these routes only for a device the computer's owner gave
// terminal access, and each phone's shells are its own.
import Foundation

/// Where the shell runs. The request names a place, never a command: which
/// shell starts is the computer's decision.
public enum TerminalPlace: String, CaseIterable, Sendable {
    case vm
    case cloud
    case local
}

public struct TerminalOpened: Decodable, Hashable, Sendable {
    public let id: String
    /// "Local VM", "VPS", "This computer".
    public let label: String
}

public enum TerminalEvent: Hashable, Sendable {
    case output(String)
    case exit(code: Int?)

    /// One NDJSON line. Blank lines are the stream's keepalive and anything
    /// this build does not know is skipped, so both read as nil.
    public init?(line: some StringProtocol) {
        guard !line.isEmpty,
              let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
        else { return nil }
        switch object["type"] as? String {
        case "output":
            guard let data = object["data"] as? String else { return nil }
            self = .output(data)
        case "exit":
            self = .exit(code: object["code"] as? Int)
        default:
            return nil
        }
    }
}

/// `/api/config` → `features`. Absent on a computer that predates them,
/// which reads as off.
public struct ConfigFeatures: Codable, Hashable, Sendable {
    public var terminal: Bool?
    public var localTerminal: Bool?
    public var allBotCollaboration: Bool?
}

/// What the shell printed, as lines a phone can show. Escape sequences can
/// be split across output frames, so an unfinished one waits for the next.
public struct TerminalScreen: Sendable {
    public private(set) var lines: [String] = [""]
    /// Long sessions keep the newest lines only.
    public let maxLines: Int
    private var column = 0
    private var pendingEscape = ""

    public init(maxLines: Int = 2_000) {
        self.maxLines = max(1, maxLines)
    }

    public var text: String { lines.joined(separator: "\n") }

    public mutating func write(_ data: String) {
        let chars = Array(pendingEscape + data)
        pendingEscape = ""
        var index = 0
        while index < chars.count {
            let char = chars[index]
            if char == "\u{1B}" {
                guard let end = Self.escapeEnd(chars, from: index) else {
                    pendingEscape = String(chars[index...])
                    return
                }
                index = end
                continue
            }
            switch char {
            case "\r\n", "\n":
                newLine()
            case "\r":
                column = 0
            case "\u{08}":
                column = max(0, column - 1)
            case "\u{07}":
                break
            default:
                if let scalar = char.unicodeScalars.first, scalar.value < 0x20, char != "\t" { break }
                put(char)
            }
            index += 1
        }
    }

    private mutating func put(_ char: Character) {
        var line = Array(lines[lines.count - 1])
        if column < line.count {
            line[column] = char
        } else {
            line.append(contentsOf: repeatElement(" ", count: column - line.count))
            line.append(char)
        }
        column += 1
        lines[lines.count - 1] = String(line)
    }

    private mutating func newLine() {
        lines.append("")
        column = 0
        if lines.count > maxLines { lines.removeFirst(lines.count - maxLines) }
    }

    /// The index just past the escape sequence starting at `start`, or nil
    /// when the data ends before it does.
    private static func escapeEnd(_ chars: [Character], from start: Int) -> Int? {
        let next = start + 1
        guard next < chars.count else { return nil }
        switch chars[next] {
        case "[":
            // CSI: parameters, then one final byte in @...~.
            var index = next + 1
            while index < chars.count {
                if let value = chars[index].unicodeScalars.first?.value, (0x40...0x7E).contains(value) { return index + 1 }
                index += 1
            }
            return nil
        case "]":
            // OSC (window titles and the like): ends at BEL or ESC \.
            var index = next + 1
            while index < chars.count {
                if chars[index] == "\u{07}" { return index + 1 }
                if chars[index] == "\u{1B}" {
                    guard index + 1 < chars.count else { return nil }
                    if chars[index + 1] == "\\" { return index + 2 }
                }
                index += 1
            }
            return nil
        case "(", ")", "*", "+":
            // Character set selection: one more byte.
            return next + 1 < chars.count ? next + 2 : nil
        default:
            return next + 1
        }
    }
}
