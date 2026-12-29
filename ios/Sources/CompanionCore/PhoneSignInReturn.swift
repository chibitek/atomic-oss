import Foundation
import Network

/// The address a service's sign-in page returns to: a page on this iPhone itself, open only while
/// the person signs in. Many services refuse an app's own address (`chibi://`) but accept this one,
/// which is also how the Mac signs in. The page hands the browser on to `PhoneMCPOAuth.redirect`,
/// so the sign-in window closes by itself. The code in the address is useless without the secret
/// kept by the pending `PhoneMCPOAuth.Request`.
public final class PhoneSignInReturn: @unchecked Sendable {
    public let redirect: URL
    private let port: NWEndpoint.Port
    private let queue: DispatchQueue
    private var listener: NWListener?
    private var closed = false

    private static let path = "/oauth/callback"
    static let page = """
    <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Atomic</title>
    <body style="font:-apple-system-body;text-align:center;padding-top:30vh"><a id="back">Return to Atomic</a>
    <script>const back="\(PhoneMCPOAuth.redirect.absoluteString)"+location.search;document.getElementById("back").href=back;location.replace(back)</script>
    """

    public static func open() async throws -> PhoneSignInReturn {
        let queue = DispatchQueue(label: "phone-sign-in-return")
        let listener = try listen(on: .any)
        listener.newConnectionHandler = { answer($0, on: queue) }
        let port: NWEndpoint.Port = try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    if let port = listener.port { continuation.resume(returning: port) }
                    else { continuation.resume(throwing: CocoaError(.featureUnsupported)) }
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        return PhoneSignInReturn(listener, port: port, queue: queue)
    }

    private init(_ listener: NWListener, port: NWEndpoint.Port, queue: DispatchQueue) {
        redirect = URL(string: "http://localhost:\(port.rawValue)\(Self.path)")!
        self.port = port; self.queue = queue; self.listener = listener
        queue.async { self.watch(listener) }
    }

    public func close() {
        queue.async { self.closed = true; self.listener?.cancel(); self.listener = nil }
    }

    /// iOS closes the port when it suspends Atomic, for example while the person is in their
    /// password app. The page must still be there when they come back.
    private func watch(_ listener: NWListener) {
        listener.stateUpdateHandler = { [weak self] state in
            guard case .failed = state, let self, !self.closed, let next = try? Self.listen(on: self.port) else { return }
            let queue = self.queue
            next.newConnectionHandler = { Self.answer($0, on: queue) }
            self.listener = next
            self.watch(next)
            next.start(queue: queue)
        }
    }

    private static func listen(on port: NWEndpoint.Port) throws -> NWListener {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.allowLocalEndpointReuse = true
        return try NWListener(using: parameters, on: port)
    }

    private static func answer(_ connection: NWConnection, on queue: DispatchQueue) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { data, _, _, _ in
            let request = String(decoding: data ?? Data(), as: UTF8.self)
            let found = request.hasPrefix("GET \(path)?")
            let body = found ? page : ""
            let head = "HTTP/1.1 \(found ? "200 OK" : "404 Not Found")\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
            connection.send(content: Data((head + body).utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
