// The camera test for the glasses, from chibi-glasses.
import CompanionCore
import CryptoKit
import Foundation
import ImageIO
import Network
import Observation
import Vision

/// One photo from the glasses and everything measured about it.
struct GlassesPhoto: Codable, Identifiable, Equatable {
    var number: Int, bytes: Int, width: Int, height: Int
    /// Milliseconds from the request until the camera was open, until it was exposed right, and until the photo was there.
    var openedMs: Int, readyMs: Int, takenMs: Int
    var battery: Int, celsius: Double, heat: Int
    var at: Date
    var overWiFi: Bool
    var transferMs = 0
    /// How far away the subject was, as the person noted it.
    var metres: Double?
    /// Found, not recognized: no names and no face data.
    var faces: Int?
    /// Height of the largest face in pixels.
    var facePixels: Int?
    var words: Int?
    /// This iPhone could not look for faces and words in it.
    var unreadable: Bool?

    var id: String { "\(Int(at.timeIntervalSince1970 * 1000))-\(number)" }
    var kilobytesPerSecond: Double { transferMs > 0 ? Double(bytes) / Double(transferMs) : 0 }
}

/// The camera test: asks the glasses for photos, receives them by Bluetooth or Wi-Fi, keeps them on this iPhone and measures.
@MainActor @Observable
final class GlassesCamera {
    struct Size: Hashable { let width: Int, height: Int }

    private(set) var sizes: [Size] = []
    private(set) var photos: [GlassesPhoto] = []
    private(set) var isWaiting = false
    private(set) var automatic: String?
    private(set) var progress: Double?
    private(set) var problem: String?
    var size: Size?
    var useWiFi = false
    var metres: Double?
    @ObservationIgnored var send: (Data) -> Void = { _ in }

    @ObservationIgnored private var incoming: (photo: GlassesPhoto, data: Data, began: ContinuousClock.Instant)?
    @ObservationIgnored private var receiver: PhotoReceiver?
    @ObservationIgnored private var requests = 0
    /// Photos still to come in an automatic series.
    @ObservationIgnored private var left = 0
    private static let folder = URL.applicationSupportDirectory.appending(path: "Glasses photos", directoryHint: .isDirectory)

    init() {
        try? FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        let files = (try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil)) ?? []
        photos = files.filter { $0.pathExtension == "json" }
            .compactMap { try? JSONDecoder().decode(GlassesPhoto.self, from: Data(contentsOf: $0)) }.sorted { $0.at > $1.at }
    }

    func file(_ photo: GlassesPhoto) -> URL { Self.folder.appending(path: photo.id + ".jpg") }
    private func notes(_ photo: GlassesPhoto) -> URL { Self.folder.appending(path: photo.id + ".json") }

    // MARK: - Asking

    func connected() { tell(["t": "cam_info"]) }
    func disconnected() { incoming = nil; progress = nil; isWaiting = false; automatic = nil; closeReceiver() }

    func take() { request(["t": "cam_take"]) }
    func takeEvery(seconds: Int, count: Int) {
        guard request(["t": "cam_auto", "every_s": seconds, "count": count]) else { return }
        left = count
        automatic = String(localized: "\(count) photos, one every \(seconds) seconds")
    }
    func stop() {
        tell(["t": "cam_stop"])
        automatic = nil; isWaiting = false
        if incoming == nil { closeReceiver() }
    }

    @discardableResult private func request(_ fields: [String: Any]) -> Bool {
        guard let size = size ?? sizes.first else { return false }
        problem = nil
        requests += 1
        var fields = fields.merging(["id": requests, "w": size.width, "h": size.height, "quality": 85]) { $1 }
        closeReceiver()
        if useWiFi {
            do {
                let new = try PhotoReceiver { [weak self] in self?.received(overWiFi: $0, number: $1) }
                receiver = new
                Task {
                    guard let place = await new.place() else {
                        problem = String(localized: "This iPhone has no Wi-Fi address now. Join the same Wi-Fi as the glasses, or use Bluetooth.")
                        automatic = nil
                        return
                    }
                    guard receiver === new else { return }
                    fields["host"] = place.host; fields["port"] = place.port
                    fields["key"] = new.key.withUnsafeBytes { Data($0) }.base64EncodedString()
                    tell(fields)
                    isWaiting = true
                }
            } catch { problem = error.localizedDescription; return false }
            return true
        }
        tell(fields)
        isWaiting = true
        return true
    }

    private func closeReceiver() { receiver?.close(); receiver = nil }
    private func tell(_ fields: [String: Any]) { if let data = try? JSONSerialization.data(withJSONObject: fields) { send(data) } }

    // MARK: - Receiving

    private struct Wire: Decodable {
        struct Camera: Decodable { let facing: Int, sizes: [[Int]] }
        let t: String
        var cameras: [Camera]?
        var id: Int?, bytes: Int?, w: Int?, h: Int?, open_ms: Int?, ready_ms: Int?, shot_ms: Int?, battery: Int?, temp: Double?, heat: Int?, at: Double?, wifi: Bool?
        var text: String?
    }

    /// False for a message that is not about the camera.
    func receive(_ data: Data) -> Bool {
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data), wire.t.hasPrefix("cam_") else { return false }
        switch wire.t {
        case "cam_info":
            sizes = Array(Set((wire.cameras ?? []).flatMap(\.sizes).filter { $0.count == 2 }.map { Size(width: $0[0], height: $0[1]) }))
                .sorted { $0.width * $0.height > $1.width * $1.height }
            if size.map(sizes.contains) != true { size = sizes.first }
        case "cam_shot":
            guard let id = wire.id, let bytes = wire.bytes, (1...40_000_000).contains(bytes), let at = wire.at else { break }
            let photo = GlassesPhoto(number: id, bytes: bytes, width: wire.w ?? 0, height: wire.h ?? 0, openedMs: wire.open_ms ?? 0, readyMs: wire.ready_ms ?? 0,
                                     takenMs: wire.shot_ms ?? 0, battery: wire.battery ?? 0, celsius: wire.temp ?? 0, heat: wire.heat ?? 0,
                                     at: Date(timeIntervalSince1970: at / 1000), overWiFi: wire.wifi ?? false, metres: metres)
            incoming = (photo, Data(), .now)
            progress = 0
        case "cam_error":
            problem = wire.text
            trace("camera: \(wire.text ?? "")")
            // A failed Wi-Fi photo comes again by Bluetooth.
            if incoming == nil { settled() }
        default: break
        }
        return true
    }

    /// `[photo id u16][offset u32][bytes]`
    func receive(part: Data) {
        let part = [UInt8](part)
        guard part.count > 6, var now = incoming, !now.photo.overWiFi, Int(part[0]) | Int(part[1]) << 8 == now.photo.number else { return }
        let offset = (0..<4).reduce(0) { $0 | Int(part[2 + $1]) << (8 * $1) }
        guard offset == now.data.count, offset + part.count - 6 <= now.photo.bytes else { return }
        incoming = nil // One owner, so appending does not copy the photo.
        now.data.append(contentsOf: part[6...])
        incoming = now
        progress = Double(now.data.count) / Double(now.photo.bytes)
        if now.data.count == now.photo.bytes { finish(now.photo, now.data, now.began) }
    }

    private func received(overWiFi data: Data, number: Int) {
        guard let now = incoming, now.photo.overWiFi, now.photo.number == number, data.count == now.photo.bytes else { return }
        finish(now.photo, data, now.began)
    }

    /// The glasses delete theirs only after this iPhone has it on disk.
    private func finish(_ photo: GlassesPhoto, _ data: Data, _ began: ContinuousClock.Instant) {
        var photo = photo
        photo.transferMs = Int((ContinuousClock.now - began) / .milliseconds(1))
        incoming = nil; progress = nil
        settled()
        do {
            try data.write(to: file(photo), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            try save(photo)
        } catch { problem = String(localized: "Couldn't keep the photo: \(error.localizedDescription)"); return }
        tell(["t": "cam_got", "id": photo.number])
        trace("photo \(photo.width)x\(photo.height) \(photo.bytes) bytes in \(photo.transferMs) ms by \(photo.overWiFi ? "Wi-Fi" : "Bluetooth"), taken in \(photo.takenMs) ms, battery \(photo.battery)% \(photo.celsius) C heat \(photo.heat)")
        // Sent again because the glasses missed the answer the first time.
        photos.removeAll { $0.id == photo.id }
        photos.insert(photo, at: 0)
        Task { await examine(photo) }
    }

    /// One photo of a request arrived or failed.
    private func settled() {
        if automatic != nil { left -= 1 }
        guard automatic == nil || left <= 0 else { return }
        automatic = nil; isWaiting = false
        closeReceiver()
    }

    private func save(_ photo: GlassesPhoto) throws {
        try JSONEncoder().encode(photo).write(to: notes(photo), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    func change(_ photo: GlassesPhoto) {
        guard let index = photos.firstIndex(where: { $0.id == photo.id }) else { return }
        photos[index] = photo
        do { try save(photo) } catch { problem = error.localizedDescription }
    }
    func delete(_ photo: GlassesPhoto) {
        try? FileManager.default.removeItem(at: file(photo))
        try? FileManager.default.removeItem(at: notes(photo))
        photos.removeAll { $0.id == photo.id }
    }

    /// How well faces and labels can be seen. Only counts and sizes are kept.
    private func examine(_ photo: GlassesPhoto) async {
        let file = file(photo)
        let found = await Task.detached(priority: .utility) { () -> (Int, Int, Int)? in
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
            let turned = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])?[kCGImagePropertyOrientation] as? UInt32
            let orientation = turned.flatMap(CGImagePropertyOrientation.init) ?? .up
            let faces = VNDetectFaceRectanglesRequest(), text = VNRecognizeTextRequest()
            text.recognitionLevel = .accurate
            do { try VNImageRequestHandler(cgImage: image, orientation: orientation).perform([faces, text]) }
            catch { await trace("photo not examined: \(error.localizedDescription)"); return nil }
            let upright = orientation.rawValue <= 4 ? image.height : image.width
            let largest = (faces.results ?? []).map { Int($0.boundingBox.height * Double(upright)) }.max() ?? 0
            let words = (text.results ?? []).compactMap { $0.topCandidates(1).first }.filter { $0.confidence >= 0.5 }.reduce(0) { $0 + $1.string.split(separator: " ").count }
            return (faces.results?.count ?? 0, largest, words)
        }.value
        guard var now = photos.first(where: { $0.id == photo.id }) else { return }
        guard let found else { now.unreadable = true; change(now); return }
        (now.faces, now.facePixels, now.words) = found
        change(now)
    }

    // MARK: - Results

    var storedBytes: Int { photos.reduce(0) { $0 + $1.bytes } }

    /// One row per photo, for a spreadsheet.
    var table: String {
        let rows = photos.reversed().map { p in
            [p.at.ISO8601Format(), "\(p.width)x\(p.height)", "\(p.bytes)", p.overWiFi ? "Wi-Fi" : "Bluetooth", "\(p.openedMs)", "\(p.readyMs)", "\(p.takenMs)", "\(p.transferMs)",
             String(format: "%.1f", p.kilobytesPerSecond), "\(p.battery)", "\(p.celsius)", "\(p.heat)", p.metres.map { "\($0)" } ?? "", p.faces.map(String.init) ?? "",
             p.facePixels.map(String.init) ?? "", p.words.map(String.init) ?? ""].joined(separator: ",")
        }
        return (["time,size,bytes,link,open_ms,ready_ms,taken_ms,transfer_ms,kB_per_s,battery,celsius,heat,metres,faces,face_pixels,words"] + rows).joined(separator: "\n")
    }
}

/// Waits on the local network for photos sealed with a key that only these glasses got.
@MainActor private final class PhotoReceiver {
    let key = SymmetricKey(size: .bits256)
    private let listener: NWListener
    private let onPhoto: (Data, Int) -> Void

    init(onPhoto: @escaping (Data, Int) -> Void) throws {
        self.onPhoto = onPhoto
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { [weak self] connection in MainActor.assumeIsolated { self?.accept(connection) } }
        listener.start(queue: .main)
    }
    func close() { listener.cancel() }

    /// Where the glasses can reach this iPhone.
    func place() async -> (host: String, port: Int)? {
        for _ in 0..<40 where listener.port == nil || listener.port == 0 { try? await Task.sleep(for: .milliseconds(50)) }
        guard let port = listener.port, port != 0, let host = Self.address() else { return nil }
        return (host, Int(port.rawValue))
    }

    private static func address() -> String? {
        #if targetEnvironment(simulator)
        return "10.0.2.2" // This Mac, as the Android emulator sees it.
        #else
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        for item in sequence(first: list, next: { $0?.pointee.ifa_next }) {
            // en0 is Wi-Fi. bridge100 is this iPhone's own hotspot.
            guard let entry = item?.pointee, let address = entry.ifa_addr, address.pointee.sa_family == UInt8(AF_INET), ["en0", "bridge100"].contains(String(cString: entry.ifa_name)) else { continue }
            var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 { return String(cString: name) }
        }
        return nil
        #endif
    }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: .main)
        connection.receive(minimumIncompleteLength: 6, maximumLength: 6) { [weak self] head, _, _, _ in
            MainActor.assumeIsolated {
                guard let self, let head = head.map([UInt8].init), head.count == 6 else { connection.cancel(); return }
                let number = Int(head[0]) | Int(head[1]) << 8
                let length = (0..<4).reduce(0) { $0 | Int(head[2 + $1]) << (8 * $1) }
                guard (17...40_000_016).contains(length) else { connection.cancel(); return }
                self.read(connection, number, length, Data())
            }
        }
    }
    private func read(_ connection: NWConnection, _ number: Int, _ length: Int, _ soFar: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: min(65536, length - soFar.count)) { [weak self] data, _, done, error in
            MainActor.assumeIsolated {
                guard let self, let data else { connection.cancel(); return }
                let all = soFar + data
                if all.count < length {
                    if done || error != nil { connection.cancel() } else { self.read(connection, number, length, all) }
                    return
                }
                if let photo = self.open(all, number) { self.onPhoto(photo, number) }
                connection.cancel()
            }
        }
    }
    private func open(_ sealed: Data, _ number: Int) -> Data? {
        let counter = withUnsafeBytes(of: UInt64(number).bigEndian) { Data($0) }
        guard let nonce = try? AES.GCM.Nonce(data: Data(count: 4) + counter),
              let box = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: sealed.dropLast(16), tag: sealed.suffix(16)) else { return nil }
        return try? AES.GCM.open(box, using: key)
    }
}
