// In-app "Send Feedback" on the iPhone: the same report the desktop app sends
// (electron/feedback.mjs), posted to Chibitek's feedback intake in Stiki
// (https://auth.example.invalid/api/feedback) as platform `atomic`. Stiki
// forwards it to the Mochii Feedback project; a person reviews a bug before
// the AI bug fixer opens a pull request in chibitek/atomic.
//
// The phone has no Stiki sign-in, so this is Stiki's unverified app intake
// (rate limited, marked unverified). Nothing here reads the pairing secret or
// any credential; the report carries only what the person typed, the app
// facts below and, if they choose, a screenshot and a diagnostics summary.
import Foundation

public enum FeedbackKind: String, CaseIterable, Sendable {
    case bug
    case idea

    /// The type Stiki's contract uses.
    var wireType: String { self == .bug ? "bug" : "feature" }
}

/// What the iPhone knows about itself, for the report and the fixer.
public struct FeedbackAppInfo: Equatable, Sendable {
    public var version: String
    public var build: String
    public var osVersion: String
    public var deviceModel: String
    /// "testflight", "app-store" or "development".
    public var releaseRing: String
    public var locale: String

    public init(version: String, build: String, osVersion: String, deviceModel: String, releaseRing: String, locale: String) {
        self.version = version
        self.build = build
        self.osVersion = osVersion
        self.deviceModel = deviceModel
        self.releaseRing = releaseRing
        self.locale = locale
    }
}

public struct FeedbackReport: Sendable {
    public var kind: FeedbackKind
    public var description: String
    public var email: String?
    public var screenshotPNG: Data?
    public var diagnostics: String?

    public init(kind: FeedbackKind, description: String, email: String? = nil, screenshotPNG: Data? = nil, diagnostics: String? = nil) {
        self.kind = kind
        self.description = description
        self.email = email
        self.screenshotPNG = screenshotPNG
        self.diagnostics = diagnostics
    }
}

public enum FeedbackError: Error, Equatable, LocalizedError {
    case tooShort
    case invalidEmail
    case service(String)

    public var errorDescription: String? {
        switch self {
        case .tooShort: "Describe what happened before sending."
        case .invalidEmail: "That email address does not look right."
        case let .service(message): message
        }
    }
}

public enum Feedback {
    public static let origin = URL(string: "https://auth.example.invalid")!
    public static let platform = "atomic"
    public static let maxDescription = 8_000
    public static let maxScreenshotBytes = 8 * 1024 * 1024

    /// Credential-shaped text masked before anything leaves the phone. The
    /// same unmistakable formats the desktop redactor masks.
    public static func redact(_ text: String) -> String {
        let patterns = [
            #"\bsk-[A-Za-z0-9_-]{16,}"#,
            #"\bxai-[A-Za-z0-9]{16,}"#,
            #"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}"#,
            #"\bgithub_pat_[A-Za-z0-9_]{20,}"#,
            #"\bxox[abposr]-[A-Za-z0-9-]{20,}"#,
            #"\bAKIA[0-9A-Z]{16}\b"#,
            #"\bAIza[0-9A-Za-z_-]{30,}"#,
            #"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}"#,
            #"(?i)\b[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password)s?["']?\s*[:=]\s*[^\s"',;]+"#,
        ]
        var out = text
        for pattern in patterns {
            guard let regex = try? NSRegularExpression(pattern: pattern) else { continue }
            let range = NSRange(out.startIndex..., in: out)
            out = regex.stringByReplacingMatches(in: out, range: range, withTemplate: "«redacted»")
        }
        return out
    }

    /// Validate what the form holds. Throws a sentence the form can show.
    public static func validated(_ report: FeedbackReport) throws -> FeedbackReport {
        var clean = report
        clean.description = String(report.description.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxDescription))
        guard clean.description.count >= 3 else { throw FeedbackError.tooShort }
        let email = report.email?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if email.isEmpty {
            clean.email = nil
        } else {
            let pattern = #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#
            guard email.count <= 254, email.range(of: pattern, options: .regularExpression) != nil else { throw FeedbackError.invalidEmail }
            clean.email = email
        }
        if let png = report.screenshotPNG, png.isEmpty || png.count > maxScreenshotBytes {
            clean.screenshotPNG = nil
        }
        return clean
    }

    public static func title(for description: String) -> String {
        let first = description.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
        let clean = redact(first).replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        if clean.isEmpty { return "Atomic feedback" }
        return clean.count > 100 ? String(clean.prefix(97)).trimmingCharacters(in: .whitespaces) + "..." : clean
    }

    public static func message(for description: String, info: FeedbackAppInfo) -> String {
        """
        \(redact(description).trimmingCharacters(in: .whitespacesAndNewlines))

        ---
        App: Atomic \(info.version) (\(info.build)) (iOS)
        OS: iOS \(info.osVersion), \(info.deviceModel)
        Release ring: \(info.releaseRing)
        Language: \(info.locale)
        """
    }

    public static func userAgent(_ info: FeedbackAppInfo) -> String {
        "Atomic-iOS/\(info.version) (iOS \(info.osVersion); \(info.deviceModel); \(info.releaseRing))"
    }

    /// The JSON body for POST /api/feedback.
    public static func payload(_ report: FeedbackReport, info: FeedbackAppInfo, screenshotURL: String?, attachments: [[String: Any]]) -> [String: Any] {
        var body: [String: Any] = [
            "type": report.kind.wireType,
            "title": title(for: report.description),
            "message": message(for: report.description, info: info),
            "platform": platform,
            "url": "atomic://ios",
            "user_agent": userAgent(info),
            "page_title": "Atomic for iPhone",
            "client_context": [
                "client": "atomic-ios",
                "app_version": info.version,
                "os": "iOS",
                "os_version": info.osVersion,
                "arch": "arm64",
                "release_ring": info.releaseRing,
                "device_model": info.deviceModel,
                "locale": info.locale,
                "surface": "ios",
            ],
        ]
        if let screenshotURL { body["screenshot_url"] = screenshotURL }
        if !attachments.isEmpty { body["attachments"] = attachments }
        if let email = report.email { body["reporter_email"] = email }
        return body
    }

    /// multipart/form-data with one `file` and the platform, as
    /// /api/feedback/upload expects.
    public static func multipartBody(file: Data, name: String, mimeType: String, boundary: String) -> Data {
        var data = Data()
        func line(_ text: String) { data.append(Data((text + "\r\n").utf8)) }
        line("--\(boundary)")
        line("Content-Disposition: form-data; name=\"platform\"")
        line("")
        line(platform)
        line("--\(boundary)")
        line("Content-Disposition: form-data; name=\"file\"; filename=\"\(name)\"")
        line("Content-Type: \(mimeType)")
        line("")
        data.append(file)
        line("")
        line("--\(boundary)--")
        return data
    }

    /// Send one report. Resolves the Stiki feedback id (or nil).
    public static func submit(_ raw: FeedbackReport, info: FeedbackAppInfo, session: URLSession = .shared, origin: URL = origin) async throws -> String? {
        let report = try validated(raw)
        var screenshotURL: String?
        var attachments: [[String: Any]] = []
        if let png = report.screenshotPNG {
            screenshotURL = try await upload(png, name: "atomic-ios-screenshot.png", mimeType: "image/png", session: session, origin: origin)["url"] as? String
        }
        if let diagnostics = report.diagnostics, !diagnostics.isEmpty {
            let uploaded = try await upload(Data(redact(diagnostics).utf8), name: "atomic-ios-diagnostics.txt", mimeType: "text/plain", session: session, origin: origin)
            attachments.append(uploaded)
        }
        var request = URLRequest(url: origin.appendingPathComponent("api/feedback"))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: payload(report, info: info, screenshotURL: screenshotURL, attachments: attachments))
        let (data, response) = try await session.data(for: request)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw FeedbackError.service(serviceError(json, response: response))
        }
        return json?["id"] as? String
    }

    private static func upload(_ file: Data, name: String, mimeType: String, session: URLSession, origin: URL) async throws -> [String: Any] {
        let boundary = "atomic-\(UUID().uuidString)"
        var request = URLRequest(url: origin.appendingPathComponent("api/feedback/upload"))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = multipartBody(file: file, name: name, mimeType: mimeType, boundary: boundary)
        let (data, response) = try await session.data(for: request)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), let url = json?["url"] as? String else {
            throw FeedbackError.service(serviceError(json, response: response))
        }
        return [
            "url": url,
            "name": json?["name"] as? String ?? name,
            "size": json?["size"] as? Int ?? file.count,
            "mimeType": json?["mimeType"] as? String ?? mimeType,
        ]
    }

    private static func serviceError(_ json: [String: Any]?, response: URLResponse) -> String {
        if let message = json?["error"] as? String, !message.isEmpty { return message }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        return "The feedback service answered \(status)."
    }
}
