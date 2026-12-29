// The companion API client.
//
// Everything the phone can do to the harness, in one place. The rules it
// encodes come from the default-deny policy in `companion/src/routes.ts`: a
// paired phone may chat, answer approvals, and read rooms. Credential values
// are the narrow exception: this client can transport an HPKE envelope whose
// plaintext only the QR-paired Electron process can open. Pairing management
// and the Local VM remain absent rather than failing at runtime.
import Foundation

/// Where a companion connects, and with what. The token is *not* held here
/// — it lives in the keychain and is handed to the client at construction,
/// so a `Connection` can be written to disk without writing a credential.
public struct Connection: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    /// What the computer calls itself, e.g. "Ada Lovelace's computer".
    public var name: String
    public var host: String
    public var port: Int
    /// Every other address the computer answered on at pairing time, best
    /// first — the tailnet name, the LAN address, the sidecar's mDNS name.
    /// Optional so connections saved before fallbacks existed still decode.
    /// Read through `orderedHosts`; policy-bound tailnet-only connections may
    /// have no legacy HTTP host because their complete route lives in
    /// `endpoints`.
    public var hosts: [String]?
    /// Complete route currently being dialed. Absent on connections saved by
    /// older app builds, where `host` + `port` still mean direct HTTP.
    public var activeEndpoint: CompanionEndpoint?
    /// Full routes advertised by a newer desktop. Each carries its own scheme
    /// and port so a tailnet route can coexist with local HTTP fallbacks.
    public var endpoints: [CompanionEndpoint]?
    /// The route kinds this pairing explicitly authorized. `nil` is reserved
    /// for connections saved by older app versions and retains their legacy
    /// failover behavior. New pairings always persist a non-nil policy
    /// scoped to exactly the kind the person selected.
    public var allowedRouteKinds: Set<CompanionEndpointKind>?
    /// Exact cleartext origins the pairing consent screen authorized. New
    /// policies persist an empty set for a Tailscale pairing and one selected
    /// LAN or Bonjour origin for local pairing. Absent alongside a nil kind
    /// policy on connections saved before route consent existed.
    public var allowedLocalRouteURLs: Set<String>?
    /// P-256 HPKE recipient point learned only from the camera-scanned QR.
    /// It is public key material; the phone never receives the private key.
    public var secretPublicKey: String?
    /// Sidecar device identity returned after redemption. Bound into every
    /// credential envelope and checked against the authenticated bearer.
    public var companionDeviceId: String?
    /// Set when this connection was paired against the server's own sessions
    /// (`chibi serve` / the Docker stack) rather than the desktop's
    /// companion sidecar: the bearer is an `omb_sess_` token whose scopes
    /// say what the app may administer. Absent on connections saved before
    /// servers could be paired directly.
    public var serverEnvironmentId: String?
    /// The scopes the server granted this session at pairing, kept so the
    /// app can tell an owner's phone (`admin`) from a chat-only one
    /// (`client`) without asking. Absent on server connections saved by
    /// builds that did not record them, which the app treated as chat-only.
    public var serverScopes: [String]?
    /// Source-owned nickname, distinct from this phone's customName override.
    public var workspaceName: String?
    /// The machine's own name as the computer reports it (macOS Computer
    /// Name). Absent from older desktops, which only send `name`.
    public var computerName: String?
    /// The computer's MagicDNS machine label, e.g. `user-laptop`.
    public var tailnetHostName: String?
    /// The computer's Tailscale address (100.64/10). Never dialed: it is the
    /// stable identifier the phone re-resolves to the current MagicDNS name
    /// after the computer is renamed. See `TailnetReachability.swift`.
    public var tailnetAddress: String?
    /// A name the person gave this computer on this phone. Never sent anywhere.
    public var customName: String?

    public init(
        id: String = UUID().uuidString,
        name: String,
        host: String,
        port: Int,
        hosts: [String]? = nil,
        activeEndpoint: CompanionEndpoint? = nil,
        endpoints: [CompanionEndpoint]? = nil,
        allowedRouteKinds: Set<CompanionEndpointKind>? = nil,
        allowedLocalRouteURLs: Set<String>? = nil,
        secretPublicKey: String? = nil,
        companionDeviceId: String? = nil,
        serverEnvironmentId: String? = nil,
        serverScopes: [String]? = nil,
        computerName: String? = nil,
        tailnetHostName: String? = nil,
        tailnetAddress: String? = nil,
        customName: String? = nil
    ) {
        self.id = id
        self.name = name
        self.host = Self.urlHost(host)
        self.port = port
        self.hosts = hosts
        self.activeEndpoint = activeEndpoint
        self.endpoints = endpoints
        self.allowedRouteKinds = allowedRouteKinds
        self.allowedLocalRouteURLs = allowedLocalRouteURLs
        self.secretPublicKey = secretPublicKey
        self.companionDeviceId = companionDeviceId
        self.serverEnvironmentId = serverEnvironmentId
        self.serverScopes = serverScopes
        self.computerName = computerName
        self.tailnetHostName = tailnetHostName
        self.tailnetAddress = tailnetAddress
        self.customName = customName
    }

    /// Paired with a server directly rather than through the companion
    /// sidecar. What the phone may do there is for the session's scopes to
    /// say: see `canAdminister`.
    public var pairedWithServer: Bool { serverEnvironmentId != nil }

    /// Whether this pairing may administer the workspace: create bots and
    /// sections, change models, generate avatars, connect apps, open cloud
    /// desktops. A companion pairing always may — the sidecar applies its
    /// own policy to each request. A server session may only with the
    /// `admin` scope (`chibi pair` grants it; `--client` does not);
    /// the server answers 403 otherwise, so the app hides those controls
    /// instead of offering buttons that can only fail.
    public var canAdminister: Bool {
        guard pairedWithServer else { return true }
        return serverScopes?.contains("admin") == true
    }

    /// The representation `URLComponents.host` accepts for a literal IPv6
    /// address. It adds brackets exactly once and leaves DNS/IPv4 names alone.
    /// A scope zone on a link-local IPv6 address is intentionally retained;
    /// URLComponents percent-encodes it when it builds the URL.
    ///
    /// An interface zone on anything *else* is dropped. `NWEndpoint.Host`
    /// describes a resolved IPv4 address with the interface it arrived on
    /// ("192.168.1.3%en0"); the zone carries no meaning there and
    /// URLComponents refuses it as a host, which made a Bonjour-discovered
    /// computer fail with "that address doesn't look right".
    public static func urlHost(_ host: String) -> String {
        var bare: String
        if host.hasPrefix("["), host.hasSuffix("]") {
            bare = String(host.dropFirst().dropLast())
        } else {
            bare = host
        }
        if bare.contains(":") { return "[\(bare)]" }
        if let zone = bare.firstIndex(of: "%") { bare = String(bare[..<zone]) }
        return bare
    }

    /// Parse a manually entered companion address. A bare IPv6 literal uses
    /// the default port; an explicit IPv6 port must use `[address]:port`, the
    /// same unambiguous form browsers and command-line tools use.
    public static func parse(_ text: String, defaultPort: Int = 8810) -> Connection? {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowercased = trimmed.lowercased()
        // Only plain HTTP is a real companion route now: LAN/Bonjour direct,
        // or a tailnet MagicDNS name. An https:// address is never this
        // app's own hosted relay (there is none) and is refused rather than
        // silently accepted as some other kind of route.
        if lowercased.hasPrefix("http://") {
            let parsedHost = URLComponents(string: trimmed)?.host ?? ""
            let kind = CompanionEndpoint.inferredDirectKind(parsedHost)
            guard let endpoint = CompanionEndpoint(
                url: trimmed,
                kind: kind,
                priority: 0
            ) else { return nil }
            return Connection(
                name: endpoint.host,
                host: endpoint.host,
                port: endpoint.port,
                activeEndpoint: endpoint,
                endpoints: [endpoint]
            )
        }
        if lowercased.hasPrefix("https://") { return nil }
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        guard !trimmed.isEmpty else { return nil }

        var host = trimmed
        var port = defaultPort
        if trimmed.hasPrefix("[") {
            guard let close = trimmed.firstIndex(of: "]") else { return nil }
            host = String(trimmed[trimmed.index(after: trimmed.startIndex)..<close])
            let rest = trimmed[trimmed.index(after: close)...]
            if !rest.isEmpty {
                guard rest.hasPrefix(":"), let parsed = Int(rest.dropFirst()) else { return nil }
                port = parsed
            }
        } else {
            let colonCount = trimmed.reduce(into: 0) { count, character in
                if character == ":" { count += 1 }
            }
            if colonCount == 1, let colon = trimmed.lastIndex(of: ":") {
                host = String(trimmed[..<colon])
                guard let parsed = Int(trimmed[trimmed.index(after: colon)...]) else { return nil }
                port = parsed
            }
        }

        guard !host.isEmpty,
              !host.contains(where: { $0.isWhitespace || "/?#[]".contains($0) }),
              (1...65535).contains(port)
        else { return nil }
        return Connection(name: host, host: host, port: port)
    }

    /// Every route the phone dials is on a network the person chose:
    /// their own LAN/Bonjour, or their own tailnet. There is no relay
    /// operated by Chibitek or anyone else.
    ///
    /// The bearer token goes out in a header on every request, so anyone who
    /// can observe the path between phone and computer can lift it and use it
    /// until the device is revoked. What that means in practice depends
    /// entirely on how you reach the computer, and the supported routes are
    /// not equivalent:
    ///
    /// - **Over a tailnet**, the traffic is inside WireGuard before it reaches
    ///   any network, so it is encrypted and authenticated end to end even
    ///   though this URL says `http`.
    /// - **Over a LAN**, it is cleartext on that network. Trust it exactly as
    ///   far as you trust everyone on the wifi: fine at home, not fine on a
    ///   café or conference network — pair over the tailnet there instead.
    ///
    /// TLS is not a drop-in improvement here, which is why it is not simply
    /// switched on. A self-signed certificate on a LAN address is a
    /// certificate nothing can validate, so it would have to be pinned at
    /// pairing time and re-pinned whenever the sidecar regenerates it — a
    /// meaningful amount of machinery. The tailnet already carries
    /// encryption; the LAN path is documented as trusted-network-only, and
    /// pinned TLS is what it needs before it could claim otherwise. See
    /// `docs/ios-companion.md`.
    public var baseURL: URL? {
        if let activeEndpoint {
            guard allowsEndpoint(activeEndpoint) else { return nil }
            return activeEndpoint.baseURL
        }
        guard let direct = CompanionEndpoint.direct(
            host: host,
            port: port,
            priority: 0
        ), allowsEndpoint(direct) else { return nil }
        return direct.baseURL
    }
}

/// A pairing window handed from the desktop to the app as a QR/deep link.
/// It contains only the address and a short-lived, single-use credential.
/// New desktop builds put a high-entropy token in the QR; older builds carry
/// the same six-digit code shown on screen. The long-lived device token is
/// created later by `CompanionClient.pair` and never appears in the link.
public struct PairingInvite: Equatable, Sendable {
    public let connection: Connection
    public let credential: String

    public init(connection: Connection, credential: String) {
        self.connection = connection
        self.credential = credential
    }

    public static func parse(_ url: URL) -> PairingInvite? {
        if let server = parseServerLink(url) { return server }
        guard url.scheme?.lowercased() == "chibi",
              url.host?.lowercased() == "pair",
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }

        var values: [String: String] = [:]
        for item in components.queryItems ?? [] {
            guard values[item.name] == nil, let value = item.value else { return nil }
            values[item.name] = value
        }
        guard let address = values["address"],
              let credential = Self.credential(from: values),
              var connection = Connection.parse(address)
        else { return nil }

        if let name = values["name"]?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            let cleaned = name.filter {
                (!$0.isASCII && !$0.isNewline) || $0.asciiValue.map { $0 >= 32 && $0 != 127 } == true
            }
            if !cleaned.isEmpty { connection.name = String(cleaned.prefix(80)) }
        }
        // The desktop's ordered fallback list, comma-joined. Advisory rather
        // than load-bearing: a bad entry costs one failed dial when its turn
        // comes, so unusable candidates are dropped instead of failing the
        // whole invite. 253 bytes is the DNS name ceiling.
        if let list = values["hosts"] {
            let candidates = list.split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { candidate in
                    !candidate.isEmpty && candidate.utf8.count <= 253 &&
                        !candidate.contains(where: { $0.isWhitespace || "/?#".contains($0) })
                }
            if !candidates.isEmpty { connection.hosts = Array(candidates.prefix(8)) }
        }
        if let encoded = values["endpoints"] {
            guard let endpoints = Self.decodeEndpoints(encoded) else { return nil }
            connection.endpoints = endpoints
            connection = connection.dialing(endpoints[0])
        }
        // The computer's tailnet address: an identifier that survives a
        // rename, never a route. Ignored unless it is a 100.64/10 literal.
        if let address = TailnetAddress.cleaned(values["tailnetAddress"]) {
            connection.tailnetAddress = address
        }
        if let secretKey = values["secretKey"] {
            guard let normalized = PhoneSecretCrypto.normalizedPublicKey(secretKey) else { return nil }
            connection.secretPublicKey = normalized
        }
        connection.establishRoutePolicyFromInvite()
        return PairingInvite(connection: connection, credential: credential)
    }

    /// Unpadded base64url JSON keeps the typed array in one unambiguous query
    /// value. A present-but-invalid value rejects the invite instead of
    /// quietly downgrading a typed-endpoint QR to its legacy HTTP address.
    private static func decodeEndpoints(_ encoded: String) -> [CompanionEndpoint]? {
        guard !encoded.isEmpty,
              encoded.utf8.count <= 8_192,
              encoded.utf8.allSatisfy({
                  (48...57).contains($0) || (65...90).contains($0) ||
                  (97...122).contains($0) || $0 == 45 || $0 == 95
              })
        else { return nil }

        var base64 = encoded.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        guard let data = Data(base64Encoded: base64),
              let decoded = try? JSONDecoder().decode([CompanionEndpoint].self, from: data),
              !decoded.isEmpty,
              decoded.count <= 8
        else { return nil }

        let stable = decoded.enumerated().sorted {
            $0.element.priority == $1.element.priority
                ? $0.offset < $1.offset
                : $0.element.priority < $1.element.priority
        }.map(\.element)
        var seen = Set<String>()
        let unique = stable.filter { seen.insert($0.url).inserted }
        return unique.isEmpty ? nil : unique
    }

    /// `http://host/pair#code=ABCD-EFGH-JKLM`: the link a self-hosted server
    /// prints on your own LAN or tailnet (`chibi serve`, `chibi pair`, the
    /// Docker stack). It pairs against the server's own sessions, not the
    /// companion sidecar. The code rides in the fragment, which never
    /// reaches a server in a request, and the server takes it with or
    /// without dashes.
    ///
    /// HTTPS is deliberately refused here: the only source of an https://
    /// server link in the upstream product is a vendor-operated hosted
    /// deployment, which this app does not use. A self-hosted server is
    /// still reachable over its own LAN address or tailnet MagicDNS name.
    static func parseServerLink(_ url: URL) -> PairingInvite? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(),
              scheme == "http",
              let host = components.host, !host.isEmpty,
              components.path == "/pair",
              components.query == nil,
              let fragment = components.fragment
        else { return nil }
        var values: [String: String] = [:]
        for pair in fragment.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1)
            guard parts.count == 2, values[String(parts[0])] == nil else { return nil }
            values[String(parts[0])] = String(parts[1]).removingPercentEncoding ?? String(parts[1])
        }
        guard let raw = values["code"], let code = normalizedServerCode(raw) else { return nil }
        var origin = components
        origin.path = ""
        origin.fragment = nil
        guard let originString = origin.string, let connection = Connection.parse(originString) else { return nil }
        return PairingInvite(connection: connection, credential: code)
    }

    /// The 32 symbols a server draws pairing codes from: digits and capitals
    /// without 0, O, 1 and I, which read alike in most fonts.
    public static let serverCodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

    /// What the server does to a typed code before comparing it
    /// (`normalizePairingCode` in `server/sessions.ts`): uppercase, drop
    /// dashes, spaces and anything else that is not a letter or digit, then
    /// read 0 as O and 1 as I. Identical here so the app and the server
    /// never disagree about which code was entered.
    public static func normalizePairingCode(_ raw: String) -> String {
        String(raw.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
            .map { $0 == "0" ? "O" : $0 == "1" ? "I" : $0 })
    }

    /// A server pairing code, normalized: exactly 12 symbols from the
    /// server's alphabet, dashes optional. Six-digit codes and `omb_pair_`
    /// tokens are the companion's and return nil. So does a code with a
    /// character the alphabet does not have — the server would refuse it
    /// and count the attempt towards its lockout, so it is refused here,
    /// where the person can still fix it.
    public static func normalizedServerCode(_ raw: String) -> String? {
        let code = normalizePairingCode(raw)
        guard code.count == 12, code.allSatisfy(serverCodeAlphabet.contains) else { return nil }
        return code
    }

    private static func credential(from values: [String: String]) -> String? {
        if let token = values["token"] {
            guard token.hasPrefix("omb_pair_"),
                  token.utf8.count == 52,
                  token.dropFirst("omb_pair_".count).utf8.allSatisfy({
                      (48...57).contains($0) || (65...90).contains($0) ||
                      (97...122).contains($0) || $0 == 45 || $0 == 95
                  })
            else { return nil }
            return token
        }
        guard let code = values["code"],
              code.utf8.count == 6,
              code.utf8.allSatisfy({ (48...57).contains($0) })
        else { return nil }
        return code
    }
}

/// The server response together with the endpoint that actually answered.
/// Pairing has to persist the winner, not merely the first address printed in
/// a QR code, or the next launch repeats the same dead route.
public struct PairingOutcome: Sendable {
    public let response: PairResponse
    public let connection: Connection

    public init(response: PairResponse, connection: Connection) {
        self.response = response
        self.connection = connection
    }
}

/// None of the addresses advertised for a computer answered the companion
/// health check. Kept distinct from a pairing rejection: this invite is still
/// valid and the UI can offer Retry without making someone scan it again.
public struct PairingRouteError: Error, LocalizedError, Equatable, Sendable {
    public struct Failure: Equatable, Sendable {
        public let route: String
        public let problem: ComputerConnectionProblem

        public init(route: String, problem: ComputerConnectionProblem) {
            self.route = route
            self.problem = problem
        }
    }

    public let attemptedHosts: [String]
    /// Per-route outcomes in dialing order. The preferred route's failure is
    /// the one worth explaining: it is the route the person chose.
    public let failures: [Failure]

    public init(attemptedHosts: [String], failures: [Failure] = []) {
        self.attemptedHosts = attemptedHosts
        self.failures = failures
    }

    public var problem: ComputerConnectionProblem? { failures.first?.problem }

    public var errorDescription: String? {
        if let problem { return problem.message }
        let routes = attemptedHosts.joined(separator: ", ")
        return "Couldn’t reach this computer through any available route (\(routes)). Keep Phone access turned on in Atomic, then try again."
    }
}

/// The host mapped a pointer event against a picture it is no longer showing
/// (resolution, display or first frame changed). Not retried: the point may
/// now mean something else.
public struct StaleFrameError: Error, LocalizedError, Sendable {
    public let message: String
    public var errorDescription: String? { message }
}

public enum APIError: Error, LocalizedError, Sendable {
    /// The harness answered, and said no.
    case status(code: Int, message: String?)
    /// Could not reach it at all.
    case transport(String)
    case badURL

    public var errorDescription: String? {
        switch self {
        case let .status(code, message):
            if let message { return message }
            switch code {
            case 401: return "This phone is not paired with that computer."
            case 403: return "That can only be done on the computer itself."
            case 404: return "That is no longer there."
            case 409: return "The bot is busy — stop it first."
            default: return "The computer answered with an error (\(code))."
            }
        case let .transport(detail):
            return detail
        case .badURL:
            return "That address doesn't look right."
        }
    }

    /// The one error that means "stop retrying and send them back to
    /// pairing" rather than "try again in a moment".
    public var isUnauthorized: Bool {
        if case let .status(code, _) = self { return code == 401 }
        return false
    }

    /// A thread route answered that the conversation is not there: deleted
    /// on the computer, or no longer shared with this device. That is the
    /// thread's removal, not a failure to show. Matched on the server's own
    /// words so other 404s on the same route (an unknown scrollback cursor
    /// is "no such message") keep being errors.
    public var meansConversationRemoved: Bool {
        if case let .status(code, message) = self { return code == 404 && message == "no such conversation" }
        return false
    }
}

/// What the harness answered about a send. Either the message went straight
/// in (a message the event stream will deliver), or the thread was busy and
/// the harness is holding it: queued true plus the queueId and threadId that
/// identify the held line. Every field is optional because the two shapes
/// are disjoint and the client reads only the half it got.
public struct SendReceipt: Decodable, Sendable {
    public var queued: Bool?
    public var queueId: String?
    public var threadId: String?
    /// "capacity" is the known value; anything else still parses.
    public var reason: String?

    public init(queued: Bool? = nil, queueId: String? = nil, threadId: String? = nil, reason: String? = nil) {
        self.queued = queued
        self.queueId = queueId
        self.threadId = threadId
        self.reason = reason
    }
}

/// What a message sent while the bot is working should do.
public enum BusyFollowUp: String, Hashable, Sendable {
    /// Wait and run after the current turn finishes. Never interrupts.
    case queue
    /// Ask the running turn to take the words in. Never interrupts: when the
    /// engine cannot, the computer queues the words instead.
    case steer
}

/// The exact conversation a retriable send belongs to. Carrying the thread
/// as well as the bot/room id prevents a Share Extension retry from landing
/// in a different task if the desktop switches tasks while iOS is suspended.
public enum MessageDestination: Hashable, Sendable {
    case bot(id: String, threadId: String)
    case room(id: String, threadId: String)
}

public enum SharedAttachmentKind: Hashable, Sendable {
    case image
    case file
}

/// A file which has already crossed to the Mac. The path is deliberately the
/// server's absolute path rather than the phone's temporary provider URL.
public struct SharedAttachmentReference: Hashable, Sendable {
    public let path: String
    public let kind: SharedAttachmentKind
    public let displayName: String?

    public init(path: String, kind: SharedAttachmentKind, displayName: String? = nil) {
        self.path = path
        self.kind = kind
        self.displayName = displayName
    }
}

/// Builds the same tagged prompt as the desktop composer without making the
/// extension know about server paths or XML escaping. Kept pure so share-sheet
/// input can be tested without loading UIKit or an extension context.
public enum SharedMessageComposer {
    public static func compose(
        instruction: String,
        text: [String],
        urls: [URL],
        attachments: [SharedAttachmentReference]
    ) -> String {
        var parts: [String] = []
        appendNonempty(instruction, to: &parts)
        var seenText = Set<String>()
        for value in text {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, seenText.insert(trimmed).inserted { parts.append(trimmed) }
        }

        var seenURLs = Set<String>()
        for url in urls {
            let value = url.absoluteString
            if seenURLs.insert(value).inserted { appendNonempty(value, to: &parts) }
        }

        for attachment in attachments {
            let tag = attachment.kind == .image ? "attached-image" : "attached-file"
            if let displayName = attachment.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
               !displayName.isEmpty {
                parts.append(
                    "<\(tag) path=\"\(escapeAttribute(attachment.path))\" " +
                    "name=\"\(escapeAttribute(displayName))\" />"
                )
            } else {
                parts.append("<\(tag) path=\"\(escapeAttribute(attachment.path))\" />")
            }
        }
        return parts.joined(separator: "\n\n")
    }

    private static func appendNonempty(_ value: String, to parts: inout [String]) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { parts.append(trimmed) }
    }

    private static func escapeAttribute(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\t", with: "&#9;")
            .replacingOccurrences(of: "\r", with: "&#13;")
            .replacingOccurrences(of: "\n", with: "&#10;")
    }
}

private struct FileUploadResponse: Decodable {
    let path: String
    let name: String
    let mime: String
    let bytes: Int
}

public struct UploadedFile: Hashable, Sendable {
    public let path: String
    public let name: String

    public init(path: String, name: String) {
        self.path = path
        self.name = name
    }
}

private struct InstanceCapabilityResponse: Decodable {
    struct Entry: Decodable {
        struct Capabilities: Decodable { let images: Bool? }
        let instanceId: String
        let capabilities: Capabilities?
    }

    let instances: [Entry]
}

public struct CompanionClient: Sendable {
    public static let maximumImageUploadBytes = AttachmentPolicy.maximumImageBytes
    public static let maximumFileUploadBytes = AttachmentPolicy.maximumFileBytes
    public static let maximumFileDownloadBytes = AttachmentPolicy.maximumFileBytes

    public let connection: Connection
    private let token: String?
    private let session: URLSession
    private let requestTimeout: TimeInterval

    public init(
        connection: Connection,
        token: String?,
        session: URLSession = .shared,
        requestTimeout: TimeInterval = 20
    ) {
        self.connection = connection
        self.token = token
        self.session = session
        self.requestTimeout = min(max(requestTimeout, 1), 150)
    }

    // MARK: - Requests

    private func makeRequest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil) throws -> URLRequest {
        guard let base = connection.baseURL,
              var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { throw APIError.badURL }
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        guard let url = components.url else { throw APIError.badURL }

        var request = URLRequest(url: url)
        request.httpMethod = method
        // Short on purpose. These are calls to a computer on the same
        // network; if it does not answer in twenty seconds it is not going
        // to. The default sixty leaves someone watching a spinner long
        // enough to assume the app is broken rather than the address wrong.
        request.timeoutInterval = requestTimeout
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    /// Encodable request bodies are used for contracts where omitted and null
    /// have different meanings. JSONSerialization cannot preserve that type
    /// distinction without rebuilding the object by hand at every call site.
    private func makeRequest<Body: Encodable>(
        _ method: String,
        _ path: String,
        encodedBody body: Body
    ) throws -> URLRequest {
        var request = try makeRequest(method, path)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    @discardableResult
    private func send<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.transport("The computer sent something this app couldn't read.")
        }
    }

    private func send(_ request: URLRequest) async throws {
        let (data, response) = try await perform(request)
        try Self.check(response, data)
    }

    /// A send that succeeded is a send that succeeded: the harness's own
    /// message for it arrives on the event stream, so the receipt here is
    /// best-effort state. A body this build cannot read means "not queued"
    /// rather than a failed send.
    private func sendForReceipt(_ request: URLRequest) async throws -> SendReceipt {
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        return (try? JSONDecoder().decode(SendReceipt.self, from: data)) ?? SendReceipt()
    }

    private func perform(_ request: URLRequest) async throws -> (Data, URLResponse) {
        do {
            return try await session.data(for: request)
        } catch {
            throw APIError.transport(error.localizedDescription)
        }
    }

    /// Turn a non-2xx into an `APIError` carrying the harness's own message.
    /// Those messages are written for people, so passing them through beats
    /// inventing a different client-side explanation here. Captured fixtures
    /// intentionally preserve the current server contract verbatim.
    static func check(_ response: URLResponse, _ data: Data) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard !(200...299).contains(http.statusCode) else { return }
        let body = try? JSONDecoder().decode(APIErrorBody.self, from: data)
        // A categorized error is the computer saying what failed. A model or
        // account failure must reach the person as that, never be reread
        // from its status code as a dead route (a 502 or a 401 from a
        // provider is not this phone's pairing or connection).
        if let body, let category = TurnErrorCategory(wire: body.category) {
            throw ComputerReportedError(status: http.statusCode, message: body.error, category: category)
        }
        throw APIError.status(code: http.statusCode, message: body?.error)
    }

    // MARK: - Pairing

    /// Redeem a one-time pairing credential for a device token. The only call
    /// made without a device token.
    public static func pair(
        connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String? = nil,
        session: URLSession = .shared
    ) async throws -> PairResponse {
        let client = CompanionClient(connection: connection, token: nil, session: session)
        // A six-digit credential is an older desktop or manual entry. Keep
        // its field name for compatibility; new QR credentials use the
        // explicit field and are never persisted by the app.
        let key = credential.utf8.count == 6 && credential.utf8.allSatisfy({ (48...57).contains($0) })
            ? "code"
            : "credential"
        var body: [String: Any] = [key: credential, "deviceName": deviceName]
        if let pairRequestId { body["pairRequestId"] = pairRequestId }
        var pairRequest = try client.makeRequest(
            "POST",
            "/api/pair",
            body: body
        )
        // Pairing is allowed to move to another advertised route. One dead
        // address must not consume the default twenty-second API deadline.
        pairRequest.timeoutInterval = 8
        return try await client.send(pairRequest, as: PairResponse.self)
    }

    /// Pair against the server's own sessions (`POST /api/auth/pair`). The
    /// answer is a bearer for the client scope; no cookie is asked for, so
    /// the token is the app's alone. `attemptId` makes a retry after a lost
    /// response idempotent for a minute, like the companion's request id.
    public static func pairWithServer(
        connection: Connection,
        code: String,
        label: String,
        attemptId: String = UUID().uuidString,
        session: URLSession = .shared
    ) async throws -> ServerPairResponse {
        let client = CompanionClient(connection: connection, token: nil, session: session)
        var request = try client.makeRequest(
            "POST",
            "/api/auth/pair",
            body: ["code": code, "label": label, "attemptId": attemptId]
        )
        request.timeoutInterval = 8
        return try await client.send(request, as: ServerPairResponse.self)
    }

    /// The server's public descriptor: reachable before pairing, and the way
    /// to notice that the address now belongs to a different server.
    public func environment() async throws -> ServerEnvironment {
        try await send(makeRequest("GET", "/.well-known/openmausbot/environment"), as: ServerEnvironment.self)
    }

    /// End this session on the server (server-paired connections only).
    public func logout() async throws {
        try await send(makeRequest("POST", "/api/auth/logout"))
    }

    /// Resolve the multi-address invite before consuming its credential.
    ///
    /// Health probes are non-mutating and run together, so a dead protected
    /// route cannot sit in front of another protected route for twenty
    /// seconds. Cleartext LAN/Bonjour routes are deliberately excluded unless
    /// that exact route is the user's preferred, explicit choice; neither a
    /// pairing credential nor the later bearer token is sprayed onto the
    /// current wifi merely because a private address was once advertised.
    /// Only the first response that identifies itself as OpenMausBot receives
    /// the one-time pairing POST. The request id makes that redemption safely
    /// replayable by newer desktop builds if its response is lost in transit.
    public static func pairFirstReachable(
        connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String = UUID().uuidString,
        session: URLSession = .shared
    ) async throws -> PairingOutcome {
        let automaticEndpoints = connection.automaticEndpoints
        let candidates = automaticEndpoints.map(connection.dialing)
        let attemptedRoutes = automaticEndpoints.map(\.url)
        var remaining = candidates
        var failures: [PairingRouteError.Failure] = []
        while !remaining.isEmpty {
            let probed = await firstHealthy(in: remaining, session: session)
            failures += probed.failures
            guard let winner = probed.winner else {
                throw PairingRouteError(attemptedHosts: attemptedRoutes, failures: failures)
            }
            remaining.remove(at: winner.offset)
            do {
                let response = try await pair(
                    connection: winner.connection,
                    credential: credential,
                    deviceName: deviceName,
                    pairRequestId: pairRequestId,
                    session: session
                )
                return PairingOutcome(response: response, connection: winner.connection)
            } catch let error as APIError {
                // Credential/client errors are authoritative and must not be
                // sprayed at another address. Transport failures and gateway
                // errors belong to this route, though — the Mac may even have
                // committed the device before the proxy failed. New desktops
                // replay this exact request id safely through a fallback.
                if case .transport = error { continue }
                if ConnectionAdvice.shouldTryAnotherRoute(after: error) { continue }
                throw error
            } catch {
                // URL loading and decoding failures are likewise ambiguous.
                // Keep the logical request id and try another verified route.
                continue
            }
        }
        throw PairingRouteError(attemptedHosts: attemptedRoutes, failures: failures)
    }

    /// Probe every candidate together, but respect the advertised security
    /// order. A quick cleartext LAN response must not outrank an encrypted
    /// tailnet route that answers a moment later. A lower-priority result is
    /// selected as soon as every route before it has conclusively failed.
    private static func firstHealthy(
        in candidates: [Connection],
        session: URLSession
    ) async -> (winner: (offset: Int, connection: Connection)?, failures: [PairingRouteError.Failure]) {
        await withTaskGroup(
            of: (Int, ComputerConnectionProblem?).self,
            returning: ((offset: Int, connection: Connection)?, [PairingRouteError.Failure]).self
        ) { group in
            for (offset, candidate) in candidates.enumerated() {
                group.addTask {
                    (offset, await probe(candidate, session: session))
                }
            }
            var results = [ComputerConnectionProblem??](repeating: nil, count: candidates.count)
            func failures(before end: Int) -> [PairingRouteError.Failure] {
                (0..<end).compactMap { index in
                    guard let resolved = results[index], let problem = resolved else { return nil }
                    return PairingRouteError.Failure(
                        route: candidates[index].activeEndpoint?.url ?? candidates[index].displayAddress,
                        problem: problem
                    )
                }
            }
            for await (offset, problem) in group {
                results[offset] = .some(problem)
                for priority in candidates.indices {
                    guard let resolved = results[priority] else { break }
                    if resolved == nil {
                        group.cancelAll()
                        return ((priority, candidates[priority]), failures(before: priority))
                    }
                }
            }
            return (nil, failures(before: candidates.count))
        }
    }

    private struct HealthIdentity: Decodable {
        let app: String
    }

    /// Ask the selected route whether Atomic answers there, within the time
    /// that route kind deserves. Transport errors are rethrown untouched so
    /// callers can classify them; `/api/health` is deliberately open, so a
    /// 401 here means some other service holds the port.
    public func checkReachability() async throws {
        var request = try makeRequest("GET", "/api/health")
        request.timeoutInterval = connection.activeEndpoint?.healthProbeTimeout ?? 4
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw CompanionHealthError.notAtomic }
        if (502...504).contains(http.statusCode) {
            throw APIError.status(code: http.statusCode, message: nil)
        }
        guard (200...299).contains(http.statusCode),
              (try? JSONDecoder().decode(HealthIdentity.self, from: data))?.app == "openmausbot"
        else { throw CompanionHealthError.notAtomic }
    }

    private static func probe(_ connection: Connection, session: URLSession) async -> ComputerConnectionProblem? {
        do {
            try await CompanionClient(connection: connection, token: nil, session: session).checkReachability()
            return nil
        } catch {
            let route = connection.activeEndpoint
            // Pairing keeps its plain diagnosis except for one case it cannot
            // see otherwise: Tailscale is up, yet the name came back public.
            if route?.kind == .tailnet,
               PhoneTailnetState.current() == .connected,
               await TailnetNameLookup.check(route) == .publicAddresses {
                return ComputerConnectionProblem.classify(
                    error, route: route, phoneTailnet: .connected, nameLookup: .publicAddresses
                )
            }
            return ComputerConnectionProblem.classify(error, route: route)
        }
    }

    // MARK: - Reading

    /// Refresh the routes this already-paired phone can use. The sidecar owns
    /// this small authenticated response; it is not forwarded to the harness
    /// and it contains no account or pairing credential.
    public func connectionMetadata() async throws -> CompanionConnectionMetadata {
        try await send(
            try makeRequest("GET", "/api/companion/endpoints"),
            as: CompanionConnectionMetadata.self
        )
    }

    /// Hydrate. `messages` opts into the paged shape — the newest n per
    /// thread, with screen captures reduced to a flag.
    public func fleet(messages: Int? = 50) async throws -> Fleet {
        let query = messages.map { [URLQueryItem(name: "messages", value: String($0))] } ?? []
        return try await send(try makeRequest("GET", "/api/bots", query: query), as: Fleet.self)
    }

    /// The fleet includes only each bot's selected transcript. Recover the
    /// other threads currently awaiting a person before committing a cold
    /// snapshot, so their approval cards do not depend on opening the chat.
    /// Fail the whole refresh on a failed page: advancing the replay cursor
    /// with a partial snapshot could permanently miss that request.
    /// With `previews`, the fleet carries only that many trailing messages
    /// per thread (enough for the list), and full pages come back for the
    /// waiting threads plus `openThreadId`: everything else loads on open.
    public func fleetForHydration(
        messages limit: Int = 50,
        previews previewLimit: Int? = nil,
        openThreadId: String? = nil
    ) async throws -> (fleet: Fleet, waitingThreads: [String: ThreadPage]) {
        try Task.checkCancellation()
        let fleet = try await fleet(messages: previewLimit ?? limit)
        var seen = Set<String>()
        // A preview tail is not a loaded page, so a waiting main thread needs
        // its own fetch too; a full fleet already carries it.
        let waitingThreadIds = (fleet.bots.flatMap { bot in
            (bot.tasks ?? []).filter { $0.activity == "waiting-on-you" && (previewLimit != nil || $0.threadId != bot.threadId) }
                .map(\.threadId)
        } + (previewLimit == nil ? [] : [openThreadId].compactMap { $0 })).filter { seen.insert($0).inserted }

        // One serial GET per waiting thread turned a Ready-for-you list of
        // any real size into a round-trip chain on a phone network. These
        // threads are independent reads, so fetch them together.
        var waitingThreads: [String: ThreadPage] = [:]
        try await withThrowingTaskGroup(of: (String, ThreadPage?).self) { group in
            for threadId in waitingThreadIds {
                group.addTask {
                    // A thread deleted since this phone last saw it (the one
                    // left open, or one removed between the two requests) is
                    // simply absent from the snapshot. Failing the whole
                    // refresh on it would never let the phone reconnect.
                    do { return (threadId, try await self.messages(threadId: threadId, limit: limit)) }
                    catch let error as APIError where error.meansConversationRemoved { return (threadId, nil) }
                }
            }
            for try await (threadId, page) in group {
                if let page { waitingThreads[threadId] = page }
            }
        }
        try Task.checkCancellation()
        return (fleet, waitingThreads)
    }

    /// Scrollback: the page before a message already held.
    public func messages(threadId: String, before: String? = nil, limit: Int = 50) async throws -> ThreadPage {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        return try await send(try makeRequest("GET", "/api/threads/\(threadId)/messages", query: query), as: ThreadPage.self)
    }

    /// A page containing one exact message, for landing on a search hit.
    public func messages(threadId: String, around messageId: String, limit: Int = 50) async throws -> ThreadPage {
        let query = [
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "around", value: messageId),
        ]
        return try await send(try makeRequest("GET", "/api/threads/\(threadId)/messages", query: query), as: ThreadPage.self)
    }

    public func search(_ query: String, limit: Int = 40) async throws -> [SearchHit] {
        let items = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "limit", value: String(limit)),
        ]
        return try await send(try makeRequest("GET", "/api/search", query: items), as: SearchResponse.self).hits
    }

    public func export(threadId: String, format: String) async throws -> TranscriptExport {
        let request = try makeRequest(
            "GET",
            "/api/threads/\(threadId)/export",
            query: [URLQueryItem(name: "format", value: format)]
        )
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        let http = response as? HTTPURLResponse
        let fallback = "transcript.\(format == "json" ? "json" : "md")"
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let filenamePart = disposition
            .split(separator: ";")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { $0.lowercased().hasPrefix("filename=") }
        let filename = filenamePart.map {
            String($0.dropFirst("filename=".count)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
        } ?? fallback
        return TranscriptExport(
            data: data,
            filename: filename,
            contentType: http?.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
        )
    }

    public func remoteMarketplace(_ action: RemoteMarketplaceAction = .load) async throws -> RemoteMarketplace {
        switch action {
        case .load:
            break
        case let .claude(enabled):
            return try await send(try makeRequest("PATCH", "/api/marketplace/preferences", body: ["claudeEnabled": enabled]), as: RemoteMarketplace.self)
        case let .server(name, enabled):
            guard name.range(of: #"^[a-z][a-z0-9_-]{0,31}$"#, options: .regularExpression) != nil else { throw APIError.badURL }
            return try await send(try makeRequest("PATCH", "/api/marketplace/servers/\(name)", body: ["enabled": enabled]), as: RemoteMarketplace.self)
        case let .add(featuredID):
            _ = try await addFeaturedMcpServer(featuredID)
        }
        return try await send(try makeRequest("GET", "/api/marketplace/catalog"), as: RemoteMarketplace.self)
    }

    public func instances() async throws -> [Instance] {
        try await send(try makeRequest("GET", "/api/instances"), as: InstanceList.self).instances
    }

    /// Add a featured, vendor-run MCP server from a marketplace connect card
    /// (`POST /api/mcp/registry/add`; the same call Settings > Marketplace
    /// makes on the computer). Answers the added server's name.
    public func addFeaturedMcpServer(_ featuredId: String) async throws -> String {
        struct AddBody: Encodable { let id: String }
        struct Added: Decodable { let added: String }
        return try await send(
            try makeRequest("POST", "/api/mcp/registry/add", encodedBody: AddBody(id: "featured:\(featuredId)")),
            as: Added.self
        ).added
    }

    /// Start Muse Code's own Meta sign-in on the computer (MuseCodeSignIn.swift).
    public func startMuseCodeSignIn() async throws -> EngineSignIn {
        try await send(try makeRequest("POST", "/api/instances/museCode/auth/start", body: [:]), as: EngineSignInResponse.self).auth
    }

    public func museCodeSignInStatus(flowId: String) async throws -> EngineSignIn {
        try await send(
            try makeRequest("GET", "/api/instances/museCode/auth/status", query: [URLQueryItem(name: "flowId", value: flowId)]),
            as: EngineSignInResponse.self
        ).auth
    }

    public func cancelMuseCodeSignIn(flowId: String) async throws {
        try await send(try makeRequest("POST", "/api/instances/museCode/auth/cancel", body: ["flowId": flowId]))
    }

    /// The image capability is intentionally queried independently from the
    /// general Instance model: older servers omit it, which must mean false
    /// for a share that would otherwise send an unreadable image prompt.
    public func imageCapableInstanceIDs() async throws -> Set<String> {
        let response = try await send(
            try makeRequest("GET", "/api/instances"),
            as: InstanceCapabilityResponse.self
        )
        return Set(response.instances.compactMap { entry in
            entry.capabilities?.images == true ? entry.instanceId : nil
        })
    }

    public func config() async throws -> ConfigStatus {
        try await send(try makeRequest("GET", "/api/config"), as: ConfigStatus.self)
    }

    public func modelClasses() async throws -> ModelClassesReport {
        try await send(try makeRequest("GET", "/api/model-levels"), as: ModelClassesReport.self)
    }

    /// The four classes for one bot's thread, each with the model it would run now.
    public func modelClassChoices(botId: String, threadId: String) async throws -> BotClassChoices {
        guard Self.validRouteID(botId), Self.validRouteID(threadId) else { throw APIError.badURL }
        return try await send(
            try makeRequest("GET", "/api/bots/\(botId)/model-classes", query: [URLQueryItem(name: "threadId", value: threadId)]),
            as: BotClassChoices.self
        )
    }

    /// Put this thread on a class (nil: Automatic, by tier). With
    /// `updateBotDefault` the bot takes it too and its pin is cleared.
    public func botWorkMode(botId: String, mode: String? = nil, nonce: String? = nil) async throws -> BotWorkModeStatus {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        var body: [String: Any]? = mode.map { ["mode": $0] }
        if let nonce { body?["nonce"] = nonce }
        return try await send(try makeRequest(mode == nil ? "GET" : "POST", "/api/bots/\(botId)/work-mode", body: body), as: BotWorkModeStatus.self)
    }

    /// "Allow free models" for Atomic Engine (Auto), the desktop's same setting.
    public func setIncludeFree(_ includeFree: Bool) async throws {
        _ = try await send(try makeRequest("PUT", "/api/engine-tiers/include-free", body: ["includeFree": includeFree]), as: IncludeFreeResponse.self)
    }

    public func workModeSettings(allowed: [String]? = nil) async throws -> WorkModeSettings {
        try await send(try makeRequest(allowed == nil ? "GET" : "PUT", "/api/work-modes", body: allowed.map { ["allowed": $0] }), as: WorkModeSettings.self)
    }

    public func setModelClass(botId: String, threadId: String, modelClass: ModelClass?, updateBotDefault: Bool) async throws -> Bot {
        guard Self.validRouteID(botId), Self.validRouteID(threadId) else { throw APIError.badURL }
        return try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: [
                "modelClass": modelClass.map { $0.rawValue as Any } ?? NSNull(), "updateBotDefault": updateBotDefault,
            ]),
            as: BotResponse.self
        ).bot
    }

    /// The pay-per-use notice's two choices: stop spending on API keys until
    /// the soonest subscription is back (pause), or run on local models,
    /// free, until then. Both answer 409 when no episode is open. The
    /// episode's own frame follows on the event stream.
    public func pausePayPerUse() async throws {
        try await send(try makeRequest("POST", "/api/engine-tiers/pay-per-use/pause"))
    }

    public func useLocalModelsInsteadOfPayPerUse() async throws {
        try await send(try makeRequest("POST", "/api/engine-tiers/pay-per-use/local"))
    }

    /// The newest pay-per-use episode, from Settings' engine-tiers view: an
    /// episode already in progress when the app connects gets its notice
    /// from here, since its announcing frame may be long gone.
    public func currentPayPerUse() async throws -> PayPerUseEpisode? {
        struct View: Decodable { let payPerUse: [PayPerUseEpisode]? }
        return try await send(try makeRequest("GET", "/api/engine-tiers"), as: View.self).payPerUse?.first
    }

    public func repos() async throws -> [LinkedRepo] {
        try await send(try makeRequest("GET", "/api/repos"), as: RepoList.self).repos
    }

    public func discoverRepos() async throws -> DiscoveredRepoList {
        try await send(try makeRequest("GET", "/api/repos/discover"), as: DiscoveredRepoList.self)
    }

    /// The thread's own repo list; the first id is its primary.
    public func setThreadRepos(threadId: String, repoIds: [String]) async throws {
        guard Self.validRouteID(threadId) else { throw APIError.badURL }
        try await send(try makeRequest("PATCH", "/api/repos/threads/\(threadId)", body: ["repoIds": repoIds]))
    }

    /// Link a folder on the computer, registering it as a repo when it is new.
    public func linkThreadRepo(threadId: String, path: String) async throws {
        guard Self.validRouteID(threadId) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/repos/threads/\(threadId)/link", body: ["path": path]))
    }

    public func githubRepos() async throws -> GitHubRepoList {
        try await send(try makeRequest("GET", "/api/repos/github"), as: GitHubRepoList.self)
    }

    /// Clone into ~/repos on the computer; the computer links `threadId`
    /// itself when the clone finishes, so this returns the job, not the repo.
    public func cloneGitHubRepo(nameWithOwner: String, threadId: String?) async throws -> CloneJob {
        struct Started: Decodable { var job: CloneJob }
        var body: [String: Any] = ["nameWithOwner": nameWithOwner]
        if let threadId {
            guard Self.validRouteID(threadId) else { throw APIError.badURL }
            body["threadId"] = threadId
        }
        return try await send(try makeRequest("POST", "/api/repos/github/clone", body: body), as: Started.self).job
    }


    // MARK: Gemini Live Full-Duplex Voice (GeminiLive.swift)

    public func geminiLiveStatus() async throws -> GeminiLiveStatus {
        try await send(try makeRequest("GET", "/api/gemini-live/status"), as: GeminiLiveStatus.self)
    }

    public func createGeminiLiveSession(
        botId: String,
        model: String? = nil,
        voice: String? = nil,
        language: String? = nil
    ) async throws -> GeminiLiveSession {
        var body: [String: Any] = ["botId": botId]
        if let model, !model.isEmpty { body["model"] = model }
        if let voice, !voice.isEmpty { body["voice"] = voice }
        if let language, !language.isEmpty { body["language"] = language }
        return try await send(
            try makeRequest("POST", "/api/gemini-live/session", body: body),
            as: GeminiLiveSession.self
        )
    }

    public func revokeGeminiLiveSession(interactionId: String, authToken: String) async throws {
        try await send(
            try makeRequest(
                "POST",
                "/api/gemini-live/session/revoke",
                body: ["interactionId": interactionId, "authToken": authToken]
            )
        )
    }

    public func delegateGeminiLive(botId: String, request: String) async throws -> GeminiLiveDelegation {
        try await send(
            try makeRequest(
                "POST",
                "/api/gemini-live/delegate",
                body: ["botId": botId, "request": String(request.prefix(4_000))]
            ),
            as: GeminiLiveDelegation.self
        )
    }

    public func pollGeminiLiveDelegation(id: String) async throws -> GeminiLiveDelegation {
        try await send(
            try makeRequest("GET", "/api/gemini-live/delegations/\(id)"),
            as: GeminiLiveDelegation.self
        )
    }

    public func controlGeminiLive(botId: String, action: String) async throws -> GeminiLiveControlResponse {
        try await send(
            try makeRequest(
                "POST",
                "/api/gemini-live/control",
                body: ["botId": botId, "action": action]
            ),
            as: GeminiLiveControlResponse.self
        )
    }

    // MARK: PAW (Paw.swift)

    public func paw() async throws -> PawStatus {
        try await send(try makeRequest("GET", "/api/paw"), as: PawStatus.self)
    }

    public func setPawAboutMe(_ text: String) async throws -> PawStatus {
        try await send(try makeRequest("PUT", "/api/paw/about-me", body: ["text": String(text.prefix(20_000))]), as: PawStatus.self)
    }

    public func setUpPaw(_ interview: PawInterview) async throws -> PawStatus {
        try await send(try makeRequest("PUT", "/api/paw/interview", encodedBody: interview), as: PawStatus.self)
    }

    public func pawSuggestable() async throws -> [PawSuggestable] {
        try await send(try makeRequest("GET", "/api/paw/suggestable"), as: PawSuggestableList.self).files
    }

    /** The file is not changed: the computer files the suggestion for review. */
    public func suggestPawChange(path: String, why: String, text: String) async throws -> PawStatus? {
        try await send(
            try makeRequest("POST", "/api/paw/suggestions", body: ["path": path, "why": String(why.prefix(500)), "text": String(text.prefix(50_000))]),
            as: PawSuggestionResponse.self
        ).status
    }

    public func syncPaw() async throws -> PawStatus {
        try await send(try makeRequest("POST", "/api/paw/sync"), as: PawSyncResponse.self).status
    }

    /** The default Chibitek MCP servers (Mochii, Nexus) on the computer. */
    public func mcpDefaults() async throws -> [McpDefaultStatus] {
        try await send(try makeRequest("GET", "/api/mcp/defaults"), as: McpDefaultsResponse.self).servers
    }

    /// The pixels of one screen message.
    public func image(threadId: String, messageId: String) async throws -> Data {
        let imageRequest = try makeRequest("GET", "/api/threads/\(threadId)/messages/\(messageId)/image")
        let (data, response) = try await perform(imageRequest)
        try Self.check(response, data)
        return data
    }

    /// Fetch an app-owned file mentioned by one transcript message. The path
    /// still names the file on the paired computer, so it is sent in an
    /// authenticated JSON body rather than placed in the URL. The server
    /// verifies both message provenance and its attachment roots.
    public func downloadFile(
        threadId: String,
        messageId: String,
        path rawPath: String
    ) async throws -> DownloadedFile {
        guard Self.validRouteID(threadId), Self.validRouteID(messageId),
              case let .desktopFile(path) = LocalMessageLink.resolve(rawPath)
        else { throw APIError.badURL }
        let request = try makeRequest(
            "POST",
            "/api/threads/\(threadId)/messages/\(messageId)/file",
            body: ["path": path]
        )
        return try await downloadedFile(request, fallbackPath: path)
    }

    /// One file of a Team Room or Channel, by the message that carries it.
    public func teamRoomFile(roomId: String, file: TeamRoomFile) async throws -> DownloadedFile {
        guard Self.validTeamRoomID(roomId), Self.validTeamRoomID(file.id) else { throw APIError.badURL }
        return try await downloadedFile(try makeRequest("GET", "/api/team-rooms/\(roomId)/files/\(file.id)"), fallbackPath: file.name)
    }

    private func downloadedFile(_ request: URLRequest, fallbackPath: String) async throws -> DownloadedFile {
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.transport("The computer sent something this app couldn't read.")
        }
        if http.expectedContentLength > Self.maximumFileDownloadBytes ||
            data.count > Self.maximumFileDownloadBytes {
            throw APIError.transport("That file is larger than 1 GB.")
        }
        let disposition = http.value(forHTTPHeaderField: "Content-Disposition")
        let filename = Self.downloadFilename(from: disposition, fallbackPath: fallbackPath)
        let rawContentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        let contentType = AttachmentPolicy.validMIME(rawContentType)
            ? AttachmentPolicy.normalizedMIME(rawContentType)
            : "application/octet-stream"
        return DownloadedFile(data: data, filename: filename, contentType: contentType)
    }

    private static func downloadFilename(from disposition: String?, fallbackPath: String) -> String {
        let parameters = disposition?.split(separator: ";").map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
        } ?? []
        let encoded = parameters.first(where: { $0.lowercased().hasPrefix("filename*=") })
            .map { String($0.dropFirst("filename*=".count)) }
        let ordinary = parameters.first(where: { $0.lowercased().hasPrefix("filename=") })
            .map { String($0.dropFirst("filename=".count)) }
        let decodedEncoded = encoded.flatMap { value -> String? in
            let unquoted = value.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            let payload = unquoted.split(separator: "'", maxSplits: 2, omittingEmptySubsequences: false)
            let encodedValue = payload.count == 3 ? String(payload[2]) : unquoted
            return encodedValue.removingPercentEncoding
        }
        let candidate = decodedEncoded
            ?? ordinary?.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            ?? fallbackPath.components(separatedBy: CharacterSet(charactersIn: "/\\"))
                .last(where: { !$0.isEmpty })
            ?? "file"
        let basename = candidate.components(separatedBy: CharacterSet(charactersIn: "/\\"))
            .last(where: { !$0.isEmpty }) ?? "file"
        let cleaned = basename.unicodeScalars.map { scalar -> String in
            let code = scalar.value
            let isBidiControl = (0x202A...0x202E).contains(code) || (0x2066...0x2069).contains(code)
            return CharacterSet.controlCharacters.contains(scalar) || isBidiControl ? " " : String(scalar)
        }.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        let shortened = boundedFilename(cleaned)
        return shortened.isEmpty || shortened == "." || shortened == ".." ? "file" : shortened
    }

    /// APFS limits one path component by bytes, not Swift characters. Keep
    /// enough room for the preview cache's own suffix and retain a useful
    /// extension whenever it fits.
    private static func boundedFilename(_ value: String, maximumUTF8Bytes: Int = 180) -> String {
        guard value.utf8.count > maximumUTF8Bytes else { return value }
        let pathExtension = (value as NSString).pathExtension
        let suffix = pathExtension.isEmpty ? "" : ".\(pathExtension)"
        if !suffix.isEmpty,
           suffix.utf8.count <= 32,
           suffix.utf8.count < maximumUTF8Bytes {
            let stem = String(value.dropLast(suffix.count))
            let prefix = utf8Prefix(stem, maximumBytes: maximumUTF8Bytes - suffix.utf8.count)
            if !prefix.isEmpty { return prefix + suffix }
        }
        return utf8Prefix(value, maximumBytes: maximumUTF8Bytes)
    }

    private static func utf8Prefix(_ value: String, maximumBytes: Int) -> String {
        var result = ""
        var bytes = 0
        for character in value {
            let piece = String(character)
            let pieceBytes = piece.utf8.count
            guard bytes + pieceBytes <= maximumBytes else { break }
            result.append(character)
            bytes += pieceBytes
        }
        return result
    }

    /// Fetch an app-owned avatar with the paired-device bearer token. Custom
    /// avatars never go through `AsyncImage`, which cannot attach that token.
    public func avatar(path: String) async throws -> Data {
        guard Self.validAvatarPath(path) else { throw APIError.badURL }
        let request = try makeRequest("GET", path)
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        return data
    }

    private static func validAvatarPath(_ path: String) -> Bool {
        let prefix = "/api/attachments/"
        guard path.hasPrefix(prefix) else { return false }
        let name = path.dropFirst(prefix.count)
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        let stem = name[..<dot]
        let ext = name[name.index(after: dot)...]
        // Match shared/bot-avatar.ts rather than trusting URL normalization:
        // one bare ASCII filename, one extension separator, and no dot segment.
        let validStem = !stem.isEmpty && stem.utf8.allSatisfy { byte in
            (48...57).contains(byte)
                || (65...90).contains(byte)
                || (97...122).contains(byte)
                || byte == 45
        }
        return validStem && ["png", "jpg", "gif", "webp"].contains(String(ext))
    }

    public func voices() async throws -> [Voice] {
        try await send(try makeRequest("GET", "/api/tts/voices"), as: VoiceListResponse.self).voices
    }

    /// Switch the voice engine. A provider is a setting, not a secret: it
    /// rides the ordinary config write, and whichever credential the newly
    /// selected engine needs appears beside it in settings.
    public func setVoiceProvider(_ provider: VoiceProvider) async throws -> ConfigStatus {
        try await send(
            try makeRequest("PUT", "/api/config", body: ["tts": ["provider": provider.wireValue]]),
            as: ConfigStatus.self
        )
    }

    /// Save the Chatterbox address and model id in one write — an address
    /// without its model (or the reverse) is half a setting, exactly as on
    /// the desktop.
    public func saveChatterboxServer(baseURL: String, model: String) async throws -> ConfigStatus {
        try await send(
            try makeRequest(
                "PUT", "/api/config",
                body: ["tts": ["baseUrl": baseURL, "model": model]]
            ),
            as: ConfigStatus.self
        )
    }

    public func routines() async throws -> (routines: [Routine], runs: [RoutineRun]) {
        let response = try await send(try makeRequest("GET", "/api/routines"), as: RoutinesResponse.self)
        return (response.routines, response.runs)
    }

    // MARK: - Team Rooms (through the paired computer)

    /// The rooms the computer's Chibitek sign-in is in, and whether Team
    /// Rooms are on there at all.
    public func teamRooms() async throws -> TeamRoomsList {
        try await send(try makeRequest("GET", "/api/team-rooms"), as: TeamRoomsList.self)
    }

    public func teamRoom(id: String) async throws -> TeamRoomDetail {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        return try await send(try makeRequest("GET", "/api/team-rooms/\(id)"), as: TeamRoomDetail.self)
    }

    /// A reply in the room, as the computer's signed-in person. The computer
    /// finds the @mentions; only a mention makes a bot answer.
    public func postTeamRoomMessage(id: String, body: String, clientMsgId: String = UUID().uuidString) async throws {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/messages", body: ["body": body, "clientMsgId": clientMsgId]))
    }

    public func markTeamRoomRead(id: String) async throws {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/read"))
    }

    /// A new room, or a channel when `channel` is set. Channels start
    /// without any conversation history.
    public func createTeamRoom(title: String, channel: Bool) async throws -> TeamRoomCreated {
        try await send(
            try makeRequest("POST", "/api/team-rooms", body: ["title": title, "kind": channel ? "channel" : "room"]),
            as: TeamRoomCreated.self
        )
    }

    /// What joining a link would mean: the room, who is in it, which bots,
    /// and whether this sign-in may join. Joins nothing.
    public func previewTeamRoomJoin(link: String) async throws -> TeamRoomJoinPreview {
        try await send(try makeRequest("POST", "/api/team-rooms/join/preview", body: ["link": link]), as: TeamRoomJoinPreview.self)
    }

    public func joinTeamRoom(link: String) async throws -> TeamRoomJoined {
        try await send(try makeRequest("POST", "/api/team-rooms/join", body: ["link": link]), as: TeamRoomJoined.self)
    }

    /// Owner only: close the room for everyone. It stays readable.
    public func archiveTeamRoom(id: String) async throws {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/archive"))
    }

    public func leaveTeamRoom(id: String) async throws {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/leave"))
    }

    public func teamRoomInvites(id: String) async throws -> TeamRoomInvites {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        return try await send(try makeRequest("GET", "/api/team-rooms/\(id)/invites"), as: TeamRoomInvites.self)
    }

    /// `maxUses` nil is no limit. The computer turns anything else into its
    /// defaults (7 days, 10 uses).
    public func createTeamRoomInvite(id: String, expiryDays: Int, maxUses: Int?) async throws -> TeamRoomNewInvite {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        let body: [String: Any] = ["expiryDays": expiryDays, "maxUses": maxUses.map { $0 as Any } ?? NSNull()]
        return try await send(try makeRequest("POST", "/api/team-rooms/\(id)/invites", body: body), as: TeamRoomNewInvite.self)
    }

    public func revokeTeamRoomInvite(inviteId: String) async throws {
        guard Self.validTeamRoomID(inviteId) else { throw APIError.badURL }
        try await send(try makeRequest("DELETE", "/api/team-rooms/invites/\(inviteId)"))
    }

    /// "Add my bot": `botId` is the local bot id on the paired computer.
    public func addTeamRoomBot(id: String, botId: String) async throws {
        guard Self.validTeamRoomID(id), Self.validRouteID(botId) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/bots", body: ["botId": botId]))
    }

    /// `roomBotId` is the room's id for the bot (TeamRoomBot.id). The bot's
    /// owner or the room's owner may remove it.
    public func removeTeamRoomBot(roomBotId: String) async throws {
        guard Self.validTeamRoomID(roomBotId) else { throw APIError.badURL }
        try await send(try makeRequest("DELETE", "/api/team-rooms/bots/\(roomBotId)"))
    }

    /// Owner only: take a person out of the room.
    public func removeTeamRoomMember(id: String, userId: String) async throws {
        guard Self.validTeamRoomID(id), Self.validTeamRoomID(userId) else { throw APIError.badURL }
        try await send(try makeRequest("DELETE", "/api/team-rooms/\(id)/members/\(userId)"))
    }

    /// Copy one message, or the whole room when `messageId` is nil, to the
    /// person's own Nexus.
    public func saveTeamRoomToNexus(id: String, messageId: String?) async throws {
        guard Self.validTeamRoomID(id) else { throw APIError.badURL }
        let body: [String: Any] = messageId.map { ["messageId": $0] } ?? [:]
        try await send(try makeRequest("POST", "/api/team-rooms/\(id)/save-to-nexus", body: body))
    }

    /// What to show for the Nexus memory-import offer. The computer checks
    /// the Chibitek sign-in first, so a signed-out or expired sign-in comes
    /// back as `.signIn`, never as an error.
    public func nexusImportOffer() async throws -> NexusImportOffer {
        try await send(try makeRequest("GET", "/api/nexus-memory/import-offer"), as: NexusImportOffer.self)
    }

    /// Yes (`.import`) or Not now (`.decline`).
    public func answerNexusImportOffer(_ answer: NexusImportAnswer) async throws {
        try await send(try makeRequest("POST", "/api/nexus-memory/import-offer", body: ["answer": answer.rawValue]))
    }

    static func validTeamRoomID(_ id: String) -> Bool {
        id.count == 36 && id.allSatisfy { $0.isHexDigit || $0 == "-" }
    }

    /// A read-only summary of one bot: who it is, what it does and won't do,
    /// and its recent activity. No settings, no transcript.
    public func overview(botId: String) async throws -> BotOverview {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        return try await send(try makeRequest("GET", "/api/bots/\(botId)/overview"), as: BotOverview.self)
    }

    // MARK: - Doing

    /// Make a new bot. The harness picks its name, colour and greeting — the
    /// phone deliberately does not, so a bot created here is indistinguishable
    /// from one created on the desktop.
    public func createBot() async throws -> Bot {
        try await send(try makeRequest("POST", "/api/bots"), as: CreatedBot.self).bot
    }

    /// The paired-device profile contract is deliberately narrower than the
    /// desktop's general bot PATCH. No execution policy or provider secret can
    /// be reached through this request.
    public func updateProfile(botId: String, patch: BotProfilePatch) async throws -> Bot {
        return try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/profile", encodedBody: patch),
            as: BotResponse.self
        ).bot
    }

    /// A captured thread uses the task route, which cannot change siblings or
    /// the profile default. Omitting it retains the legacy narrow model API.
    public func updateModel(botId: String, selection: ModelSelection, threadId: String? = nil) async throws -> Bot {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        if let threadId {
            guard Self.validRouteID(threadId) else { throw APIError.badURL }
            let model = try JSONSerialization.jsonObject(with: JSONEncoder().encode(selection))
            return try await send(
                try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: [
                    "modelSelection": model, "requireAvailableModel": true,
                ]),
                as: BotResponse.self
            ).bot
        }
        return try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/model", encodedBody: selection),
            as: BotResponse.self
        ).bot
    }

    /// Upload raw image bytes and return the path the agent can open on its
    /// Mac. This is also the primitive used by avatar upload and sharing.
    public func uploadImage(
        data: Data,
        mime: String,
        uploadId: String? = nil
    ) async throws -> String {
        let normalizedMime = mime.lowercased()
        guard Self.validUploadID(uploadId) else { throw APIError.badURL }
        guard AttachmentPolicy.imageMIMETypes.contains(normalizedMime),
              data.count <= Self.maximumImageUploadBytes
        else {
            throw APIError.transport("Choose a PNG, JPEG, GIF, or WebP image up to 10 MB.")
        }
        var request = try makeRequest(
            "POST",
            "/api/attachments",
            query: uploadId.map { [URLQueryItem(name: "uploadId", value: $0)] } ?? []
        )
        request.setValue(normalizedMime, forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let saved = try await send(request, as: AttachmentResponse.self)
        guard Self.validUploadedPath(saved.path) else {
            throw APIError.transport("The uploaded image could not be used.")
        }
        return saved.path
    }

    public func uploadAvatar(data: Data, mime: String) async throws -> String {
        let path = try await uploadImage(data: data, mime: mime)
        let name = URL(fileURLWithPath: path).lastPathComponent
        guard !name.isEmpty, !name.contains("/") else { throw APIError.transport("The uploaded image could not be used.") }
        return "/api/attachments/\(name)"
    }

    /// Upload an ordinary document as raw bytes. The filename is display
    /// metadata only; the server chooses the generated path on the Mac.
    public func uploadFile(
        data: Data,
        name: String,
        mime: String,
        uploadId: String? = nil
    ) async throws -> UploadedFile {
        let displayName = URL(fileURLWithPath: name).lastPathComponent
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedMime = mime.lowercased()
        guard Self.validUploadID(uploadId) else { throw APIError.badURL }
        guard !displayName.isEmpty,
              displayName.utf8.count <= 255,
              Self.validUploadMime(normalizedMime),
              data.count <= Self.maximumFileUploadBytes
        else {
            throw APIError.transport("Choose a file up to 1 GB with a valid filename.")
        }
        var request = try makeRequest(
            "POST",
            "/api/files",
            query: [URLQueryItem(name: "name", value: displayName)]
                + (uploadId.map { [URLQueryItem(name: "uploadId", value: $0)] } ?? [])
        )
        request.setValue(normalizedMime, forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let saved = try await send(request, as: FileUploadResponse.self)
        let returnedName = saved.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.validUploadedPath(saved.path), Self.validUploadedName(returnedName) else {
            throw APIError.transport("The uploaded file could not be used.")
        }
        return UploadedFile(path: saved.path, name: returnedName)
    }

    private static func validUploadMime(_ mime: String) -> Bool {
        guard !mime.isEmpty, mime.utf8.count <= 127, mime.contains("/") else { return false }
        return mime.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
                || [33, 35, 36, 38, 43, 45, 46, 47, 94, 95].contains(byte)
        }
    }

    private static func validUploadID(_ uploadId: String?) -> Bool {
        guard let uploadId else { return true }
        return UUID(uuidString: uploadId)?.uuidString == uploadId.uppercased()
    }

    private static func validUploadedPath(_ path: String) -> Bool {
        !path.isEmpty && path.utf8.count <= 4_096 && !path.contains("\0")
    }

    private static func validUploadedName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 255
            && !name.contains("/") && !name.contains("\\")
            && !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
    }

    public func generateAvatar(botId: String, prompt: String) async throws -> Bot {
        var request = try makeRequest(
            "POST", "/api/bots/\(botId)/avatar/generate",
            body: ["prompt": String(prompt.prefix(400))]
        )
        // The server gives its image provider 120 seconds. Leave room for the
        // server to return its bounded timeout error instead of replacing it
        // with the client's normal 20-second transport timeout.
        request.timeoutInterval = 150
        return try await send(
            request,
            as: GeneratedAvatarResponse.self
        ).bot
    }

    public func previewVoice(text: String, voiceId: String) async throws -> Data {
        let request = try makeRequest(
            "POST", "/api/tts/speak",
            body: ["text": String(text.prefix(500)), "voiceId": voiceId]
        )
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        return data
    }

    public func createRoutine(_ input: RoutineInput) async throws -> Routine {
        guard input.schedule.type != .unknown else {
            throw APIError.transport("Choose a supported schedule before saving this routine.")
        }
        return try await send(
            try makeRequest("POST", "/api/routines", body: Self.routineBody(input)),
            as: RoutineResponse.self
        ).routine
    }

    public func updateRoutine(id: String, input: RoutineInput) async throws -> Routine {
        guard input.schedule.type != .unknown else {
            throw APIError.transport("Choose a supported schedule before saving this routine.")
        }
        return try await send(
            try makeRequest("PATCH", "/api/routines/\(id)", body: Self.routineBody(input)),
            as: RoutineResponse.self
        ).routine
    }

    public func setRoutineEnabled(id: String, enabled: Bool) async throws -> Routine {
        try await send(
            try makeRequest("PATCH", "/api/routines/\(id)", body: ["enabled": enabled]),
            as: RoutineResponse.self
        ).routine
    }

    public func runRoutine(id: String) async throws -> RoutineRun {
        try await send(try makeRequest("POST", "/api/routines/\(id)/run"), as: RoutineRunResponse.self).run
    }

    public func deleteRoutine(id: String) async throws {
        try await send(try makeRequest("DELETE", "/api/routines/\(id)"))
    }

    private static func routineBody(_ input: RoutineInput) -> [String: Any] {
        var schedule: [String: Any] = ["type": input.schedule.type.rawValue]
        if let at = input.schedule.at { schedule["at"] = at }
        if let time = input.schedule.time { schedule["time"] = time }
        if let weekdays = input.schedule.weekdays { schedule["weekdays"] = weekdays }
        if let everyMinutes = input.schedule.everyMinutes { schedule["everyMinutes"] = everyMinutes }
        if let anchorAt = input.schedule.anchorAt { schedule["anchorAt"] = anchorAt }
        var body: [String: Any] = [
            "name": input.name, "prompt": input.prompt, "botId": input.botId,
            "runOn": input.runOn, "schedule": schedule, "durationMinutes": input.durationMinutes,
        ]
        if let timeoutMinutes = input.timeoutMinutes { body["timeoutMinutes"] = timeoutMinutes }
        else if input.clearTimeout { body["timeoutMinutes"] = NSNull() }
        if let enabled = input.enabled { body["enabled"] = enabled }
        return body
    }

    /// Make a room. The harness names it after the first member when `name`
    /// is empty, exactly as the desktop's dialog does.
    public func createRoom(name: String?, memberIds: [String]) async throws -> Room {
        var body: [String: Any] = ["memberIds": memberIds]
        if let name, !name.trimmingCharacters(in: .whitespaces).isEmpty { body["name"] = name }
        return try await send(try makeRequest("POST", "/api/groups", body: body), as: CreatedRoom.self).group
    }

    /// File several bots under one shared desktop/mobile sidebar heading.
    /// This uses a narrow batch route instead of the desktop's general bot
    /// PATCH, so a paired phone can change organization without gaining any
    /// execution-policy controls and without leaving a half-created section.
    public func assignSection(name: String, botIds: [String]) async throws -> [Bot] {
        try await send(
            try makeRequest(
                "POST",
                "/api/sidebar-sections",
                body: ["name": name, "botIds": botIds]
            ),
            as: SidebarSectionResponse.self
        ).bots
    }

    @discardableResult
    public func send(text: String, toBot botId: String, threadId: String? = nil) async throws -> SendReceipt {
        var body = ["text": text]
        if let threadId { body["threadId"] = threadId }
        return try await sendForReceipt(try makeRequest("POST", "/api/bots/\(botId)/messages", body: body))
    }

    @discardableResult
    public func send(text: String, toRoom groupId: String) async throws -> SendReceipt {
        return try await sendForReceipt(try makeRequest("POST", "/api/groups/\(groupId)/messages", body: ["text": text]))
    }

    /// Retry-safe send used by short-lived clients such as Share Extensions.
    /// `sendId` names the logical send, while `threadId` freezes the selected
    /// task so a retry can never drift to a newly active conversation.
    @discardableResult
    public func send(
        text: String,
        to destination: MessageDestination,
        sendId: String,
        replyToId: String? = nil,
        followUp: BusyFollowUp? = nil
    ) async throws -> SendReceipt {
        let route: String
        let threadId: String
        switch destination {
        case let .bot(id, selectedThreadId):
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/bots/\(id)/messages"
            threadId = selectedThreadId
        case let .room(id, selectedThreadId):
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/groups/\(id)/messages"
            threadId = selectedThreadId
        }
        guard Self.validRouteID(threadId), Self.validSendID(sendId) else { throw APIError.badURL }
        var body = ["text": text, "threadId": threadId, "sendId": sendId]
        // Mid-turn sends: "queue" (the default, additional information that
        // runs after this turn) or "steer" (fold into the running turn when
        // the engine can). Neither stops the running turn.
        if let followUp, case .bot = destination { body["followUp"] = followUp.rawValue }
        // The message this one answers, as the desktop's reply sends it. The
        // computer resolves it in the same thread and quotes it to the model.
        if let replyToId {
            guard Self.validRouteID(replyToId) else { throw APIError.badURL }
            body["replyToId"] = replyToId
        }
        return try await sendForReceipt(try makeRequest("POST", route, body: body))
    }

    /// Take back a message the harness is holding.
    ///
    /// An entry that drained a moment ago is not an error worth showing —
    /// that is the outcome the caller wanted. But that is matched positively
    /// on the harness's own wording and never on the status alone: a computer
    /// too old to have this route answers 404 for it, and reading that as
    /// "already drained" would take the message off the phone while it is
    /// still queued on the computer, and it would then arrive anyway.
    public func cancelQueued(queueId: String, to destination: MessageDestination) async throws {
        let route: String
        let body: [String: Any]?
        switch destination {
        case let .bot(id, threadId):
            guard Self.validRouteID(id), Self.validRouteID(queueId), Self.validRouteID(threadId) else {
                throw APIError.badURL
            }
            route = "/api/bots/\(id)/queue/\(queueId)"
            body = ["threadId": threadId]
        case let .room(id, _):
            guard Self.validRouteID(id), Self.validRouteID(queueId) else { throw APIError.badURL }
            route = "/api/groups/\(id)/queue/\(queueId)"
            body = nil
        }
        do {
            try await send(try makeRequest("DELETE", route, body: body))
        } catch let APIError.status(code, message) where code == 404 {
            guard message?.localizedCaseInsensitiveContains(Self.alreadyDrainedQueueMessage) == true else {
                throw APIError.status(
                    code: 404,
                    message: "This computer is too old to take back a queued message. Update Atomic on it."
                )
            }
        }
    }

    /// What the computer did with a Steer request.
    public enum QueueSteerOutcome: Equatable, Sendable {
        /// The held words joined the running turn; these queue rows are spent.
        case steered(queueIds: [String])
        /// The running engine cannot take words mid-turn (or the words carry
        /// an attachment): the queue is still held, and the caller should
        /// interrupt so it runs next.
        case refused
        /// The entry already drained; nothing is left to steer.
        case gone
    }

    private struct QueueSteerResponse: Decodable {
        var steered: Bool?
        var queued: Bool?
        var queueIds: [String]?
    }

    /// Fold held words into the turn that is running now. A direct bot's
    /// computer lifts that thread's whole queue; a room steers only its head,
    /// so callers pass the head's id.
    public func steerQueued(queueId: String, to destination: MessageDestination) async throws -> QueueSteerOutcome {
        let route: String
        let threadId: String
        switch destination {
        case let .bot(id, selectedThreadId):
            guard Self.validRouteID(id), Self.validRouteID(queueId), Self.validRouteID(selectedThreadId) else {
                throw APIError.badURL
            }
            route = "/api/bots/\(id)/queue/\(queueId)/steer"
            threadId = selectedThreadId
        case let .room(id, selectedThreadId):
            guard Self.validRouteID(id), Self.validRouteID(queueId), Self.validRouteID(selectedThreadId) else {
                throw APIError.badURL
            }
            route = "/api/groups/\(id)/queue/\(queueId)/steer"
            threadId = selectedThreadId
        }
        do {
            let reply = try await send(
                try makeRequest("POST", route, body: ["threadId": threadId]),
                as: QueueSteerResponse.self
            )
            if reply.steered == true { return .steered(queueIds: reply.queueIds ?? [queueId]) }
            return .refused
        } catch let APIError.status(code, message) where code == 404 {
            guard message?.localizedCaseInsensitiveContains(Self.alreadyDrainedQueueMessage) == true else {
                throw APIError.status(code: 404, message: message)
            }
            return .gone
        }
    }

    /// Stop a room's running turn. A queued message then starts next.
    public func interrupt(roomId: String, threadId: String? = nil) async throws {
        guard Self.validRouteID(roomId) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/groups/\(roomId)/interrupt", body: threadId.map { ["threadId": $0] }))
    }

    private static func validRouteID(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
                || byte == 45 || byte == 95
        }
    }

    private static func validSendID(_ value: String) -> Bool {
        (16...80).contains(value.utf8.count) && validRouteID(value)
    }

    /// The harness's own answer when the entry is not in its queue. Matched
    /// positively, never on the status alone — see cancelQueued.
    private static let alreadyDrainedQueueMessage = "no such queued message"

    /// Answer an approval or a question.
    ///
    /// Addressed by thread rather than by bot on purpose: a request raised
    /// inside a room belongs to whichever member is speaking, and the
    /// harness already knows which that is.
    public func respond(
        threadId: String,
        requestId: String,
        behavior: String,
        message: String? = nil,
        reviewedSha256: String? = nil
    ) async throws {
        var body: [String: Any] = ["requestId": requestId, "behavior": behavior]
        if let message { body["message"] = message }
        if let reviewedSha256 { body["reviewedSha256"] = reviewedSha256 }
        try await send(try makeRequest("POST", "/api/threads/\(threadId)/respond", body: body))
    }

    /// Remember a grant so the same tool stops asking. The harness decides
    /// the key and puts it on the card; the phone never derives its own.
    public func alwaysAllow(botId: String, key: String, threadId: String? = nil) async throws {
        var body = ["allowKey": key]
        if let threadId { body["threadId"] = threadId }
        try await send(try makeRequest("POST", "/api/bots/\(botId)/always-allow", body: body))
    }

    public func toggleReaction(threadId: String, messageId: String, emoji: String) async throws -> Message {
        try await send(
            try makeRequest(
                "POST",
                "/api/threads/\(threadId)/messages/\(messageId)/reactions",
                body: ["emoji": emoji]
            ),
            as: MessageResponse.self
        ).message
    }

    public func edit(botId: String, messageId: String, text: String, threadId: String? = nil) async throws {
        var body = ["text": text]
        if let threadId { body["threadId"] = threadId }
        try await send(try makeRequest("POST", "/api/bots/\(botId)/messages/\(messageId)/edit", body: body))
    }

    public func setActiveBranch(botId: String, messageId: String, threadId: String? = nil) async throws -> String {
        var body = ["messageId": messageId]
        if let threadId { body["threadId"] = threadId }
        return try await send(
            try makeRequest("POST", "/api/bots/\(botId)/active-branch", body: body),
            as: ActiveBranchResponse.self
        ).activeLeafId
    }

    public func createTask(botId: String, title: String? = nil) async throws -> Bot {
        var body: [String: Any] = [:]
        if let title, !title.isEmpty { body["title"] = title }
        return try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks", body: body), as: BotResponse.self).bot
    }

    public func switchTask(botId: String, threadId: String) async throws -> Bot {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks/\(threadId)"), as: BotResponse.self).bot
    }

    public func renameTask(botId: String, threadId: String, title: String) async throws {
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: ["title": title]))
    }

    /// The person opened this thread here. The computer counts it as the
    /// conversation used most recently without moving its own selection.
    public func markThreadOpened(botId: String, threadId: String) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks/\(threadId)/opened"))
    }

    /// Archive puts a thread away without deleting it; `nil` brings it
    /// back. The server accepts any epoch timestamp to archive and JSON null
    /// to unarchive, matching the desktop's thread row action.
    public func archiveTask(botId: String, threadId: String, archivedAt: Double?) async throws {
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: [
            "archivedAt": archivedAt ?? NSNull(),
        ]))
    }

    /// Reorder the pinned row (and the desktop's pinned grid). Answers every
    /// pin this phone may see, with its new stamp.
    public func setPinOrder(_ order: [PinRef]) async throws -> [PinStamp] {
        try await send(try makeRequest("PUT", "/api/pins/order", encodedBody: PinOrderBody(order: order)), as: PinOrderResponse.self).pins
    }

    public func setTaskPinned(botId: String, threadId: String, pinned: Bool) async throws {
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: [
            "pinned": pinned,
        ]))
    }

    /// Set or clear a bot's sidebar pin, the same PATCH the desktop's pinned
    /// grid uses. The paired-device scope may only touch display fields and
    /// `pinned` is one of them (server/request-auth.ts).
    public func setBotPinned(botId: String, pinned: Bool) async throws -> Bot {
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)", body: [
            "pinned": pinned,
        ]), as: BotResponse.self).bot
    }

    /// Set or clear a room's sidebar pin. Same client-scope display field.
    public func setGroupPinned(groupId: String, pinned: Bool) async throws -> Room {
        try await send(try makeRequest("PATCH", "/api/groups/\(groupId)", body: [
            "pinned": pinned,
        ]), as: RoomResponse.self).group
    }

    /// `title` is the thread's current title. An older server ignores `pinned`
    /// and would turn a body without `title` into an empty rename.
    public func setRoomTaskPinned(groupId: String, threadId: String, pinned: Bool, title: String) async throws {
        try await send(try makeRequest("PATCH", "/api/groups/\(groupId)/tasks/\(threadId)", body: [
            "pinned": pinned,
            "title": title,
        ]))
    }

    public func deleteTask(botId: String, threadId: String) async throws -> Bot {
        try await send(try makeRequest("DELETE", "/api/bots/\(botId)/tasks/\(threadId)"), as: BotResponse.self).bot
    }

    public func createTask(groupId: String, title: String? = nil) async throws -> Room {
        var body: [String: Any] = [:]
        if let title, !title.isEmpty { body["title"] = title }
        return try await send(try makeRequest("POST", "/api/groups/\(groupId)/tasks", body: body), as: RoomResponse.self).group
    }

    public func switchTask(groupId: String, threadId: String) async throws -> Room {
        try await send(try makeRequest("POST", "/api/groups/\(groupId)/tasks/\(threadId)"), as: RoomResponse.self).group
    }

    public func renameTask(groupId: String, threadId: String, title: String) async throws {
        try await send(try makeRequest("PATCH", "/api/groups/\(groupId)/tasks/\(threadId)", body: ["title": title]))
    }

    public func deleteTask(groupId: String, threadId: String) async throws -> Room {
        try await send(try makeRequest("DELETE", "/api/groups/\(groupId)/tasks/\(threadId)"), as: RoomResponse.self).group
    }

    public func interrupt(botId: String, threadId: String? = nil) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/interrupt", body: threadId.map { ["threadId": $0] }))
    }

    public func provideCredential(
        botId: String,
        messageId: String,
        envelope: PhoneSecretEnvelope
    ) async throws {
        var request = try makeRequest(
            "POST",
            "/api/bots/\(botId)/secret-cards/\(messageId)/provide",
            encodedBody: envelope
        )
        // Saving is transactional: the desktop validates provider access,
        // commits its OS-encrypted credential document, and updates the live
        // server before replying. Those provider checks have bounded network
        // deadlines of their own, so this one operation deliberately gets
        // longer than the normal twenty-second chat API timeout.
        request.timeoutInterval = 115
        try await send(request)
    }

    /// Mint a fresh interactive viewer for an existing cloud computer. The
    /// response URL is a bearer credential: the caller presents it directly
    /// and never stores it. The sidecar additionally requires this paired
    /// device's cloud-desktop capability to be enabled on the Mac.
    public func cloudDesktop(botId: String) async throws -> CloudDesktopSession {
        try await send(
            try makeRequest("POST", "/api/bots/\(botId)/computer/join"),
            as: CloudDesktopSession.self
        )
    }

    /// One picture of This Mac's screen for the phone's remote control.
    /// The sidecar admits it only for a device with remote desktop access.
    public func remoteFrame(botId: String) async throws -> RemoteFrame {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/computer/remote-frame", body: [:]), as: RemoteFrame.self)
    }

    /// A touch on the last `remote-frame` picture. A 409 with code
    /// `stale-frame` means the screen changed under the phone's picture; the
    /// caller waits for the next frame and lets the person tap again.
    public func remotePointer(botId: String, _ event: ComputerPointerEvent) async throws {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        let (data, response) = try await perform(try makeRequest("POST", "/api/bots/\(botId)/computer/remote-input", encodedBody: event))
        if (response as? HTTPURLResponse)?.statusCode == 409,
           let body = try? JSONDecoder().decode(APIErrorBody.self, from: data), body.code == "stale-frame" {
            throw StaleFrameError(message: body.error)
        }
        try Self.check(response, data)
    }

    /// A click, scroll, key or text for This Mac. The harness refuses it
    /// unless this person holds Take control for the bot.
    public func remoteInput(botId: String, _ input: [String: Any]) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/computer/remote-input", body: input))
    }

    /// Take or release control of the bot's computer, which pauses or
    /// resumes its computer tools. The lease makes release undo only this
    /// device's take, never someone else's on the Mac.
    public func computerControl(botId: String, take: Bool, leaseId: String) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/computer/control", body: ["action": take ? "take" : "release", "controlLeaseId": leaseId]))
    }

    // MARK: - Terminal

    /// Open a shell for a bot at `place`. The sidecar admits this only for a
    /// device the computer's owner gave terminal access; the shell belongs
    /// to this device and closes on its own ten minutes after nobody is
    /// watching it.
    public func openTerminal(botId: String, place: TerminalPlace, threadId: String? = nil, cols: Int, rows: Int) async throws -> TerminalOpened {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        var body: [String: Any] = ["place": place.rawValue, "cols": cols, "rows": rows]
        if let threadId { body["threadId"] = threadId }
        return try await send(try makeRequest("POST", "/api/bots/\(botId)/terminal", body: body), as: TerminalOpened.self)
    }

    /// Keystrokes or a line for the shell. Callers send these one at a time
    /// so they arrive in order.
    public func terminalInput(id: String, data: String) async throws {
        guard Self.validRouteID(id) else { throw APIError.badURL }
        try await send(try makeRequest("POST", "/api/terminal/\(id)/input", body: ["data": data]))
    }

    public func closeTerminal(id: String) async throws {
        guard Self.validRouteID(id) else { throw APIError.badURL }
        try await send(try makeRequest("DELETE", "/api/terminal/\(id)"))
    }

    /// What the shell prints: everything so far, then live, until it exits
    /// or the task is cancelled. The computer writes a blank line every 25
    /// seconds, which keeps a quiet shell under the 90-second idle timeout.
    public func terminalEvents(id: String, streamingSession: URLSession? = nil) throws -> AsyncThrowingStream<TerminalEvent, Error> {
        guard Self.validRouteID(id) else { throw APIError.badURL }
        var request = try makeRequest("GET", "/api/terminal/\(id)/stream")
        request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
        // Same reason as `events`: the per-request timeout overrides the
        // streaming session's, and twenty seconds is shorter than a keepalive.
        request.timeoutInterval = 90
        let session = streamingSession ?? Self.streaming
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: request)
                    if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                        var data = Data()
                        for try await byte in bytes { data.append(byte) }
                        try Self.check(response, data)
                    }
                    // By hand, like `eventStream`: a frame is one line and
                    // UTF-8 can only be decoded once the line is whole.
                    var line = [UInt8]()
                    for try await byte in bytes {
                        guard byte == UInt8(ascii: "\n") else { line.append(byte); continue }
                        if let event = TerminalEvent(line: String(decoding: line, as: UTF8.self)) {
                            continuation.yield(event)
                        }
                        line.removeAll(keepingCapacity: true)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error is CancellationError ? nil : error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func reviewResult(botId: String, threadId: String, resultId: String) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks/\(threadId)/review", body: ["resultId": resultId]))
    }

    public func markRead(botId: String, threadId: String? = nil) async throws {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/read", body: threadId.map { ["threadId": $0] }))
    }

    public func markRead(roomId: String) async throws {
        try await send(try makeRequest("POST", "/api/groups/\(roomId)/read"))
    }

    /// Mark as Unread, the desktop sidebar's PATCH: the same `unread` flag
    /// `markRead` clears. Paired sessions may set it (clientBotPatchViolation).
    public func markUnread(botId: String) async throws {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)", body: ["unread": true]))
    }

    public func markUnread(roomId: String) async throws {
        guard Self.validRouteID(roomId) else { throw APIError.badURL }
        try await send(try makeRequest("PATCH", "/api/groups/\(roomId)", body: ["unread": true]))
    }

    // MARK: - Events

    /// A session for a connection that is meant to stay open for hours.
    ///
    /// `timeoutIntervalForRequest` is the *idle* timeout — the gap between
    /// bytes, not the lifetime of the request — so 90s is comfortably above
    /// the harness's 25-second keepalive comment while still noticing a
    /// connection that genuinely died.
    ///
    /// Emphatically NOT `request.timeoutInterval = .greatestFiniteMagnitude`,
    /// which is what this used to be. It reads like "never time out", but
    /// URLSession turns a timeout into a deadline by adding it to the current
    /// time, and 1.8e308 does not survive that arithmetic: the request opens
    /// and then never delivers a byte. The stream appeared to hang forever
    /// with no error to show for it.
    private static let streaming: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 90
        configuration.waitsForConnectivity = true
        // no caching for an event stream — it would only ever be wrong
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    /// The event stream, resuming from `cursor` when there is one.
    ///
    /// `screens` defaults off, and should stay off unless something is
    /// actually showing them: the harness pushes a base64 desktop capture
    /// every few seconds to every client that asks, which is a poor thing to
    /// send a phone on cellular. The computer panel turns it on for exactly
    /// as long as it is open, which costs a reconnect — cheap, because the
    /// stream resumes from its cursor and loses nothing.
    ///
    /// `streamingSession` is for tests, which need to see the request the
    /// stream is opened with; the app leaves it nil and gets the session
    /// tuned above.
    public func events(
        since cursor: String?,
        screens: Bool = false,
        streamingSession: URLSession? = nil
    ) throws -> AsyncThrowingStream<StreamFrame, Error> {
        var query = [URLQueryItem(name: "screens", value: screens ? "on" : "off")]
        if let cursor { query.append(URLQueryItem(name: "since", value: cursor)) }
        var streamRequest = try makeRequest("GET", "/api/events", query: query)
        streamRequest.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // `makeRequest` stamps every request with the 20 seconds that suit a
        // call-and-answer API, and a per-request timeout *overrides* the
        // session's `timeoutIntervalForRequest` rather than deferring to it —
        // so the 90 seconds configured just above was never in effect here.
        // The harness sends a keepalive comment every 25 seconds, which is
        // already past 20: a stream with nothing to say would time out on its
        // first quiet gap and reconnect, forever, looking like a flaky network
        // rather than a number in the wrong place.
        streamRequest.timeoutInterval = 90
        return eventStream(request: streamRequest, session: streamingSession ?? Self.streaming)
    }
}

/// The engine-tiers view the include-free route answers with; only success matters here.
struct IncludeFreeResponse: Decodable {}
