// Reads a photo or file on this iPhone, so any model can work with it.
import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers
import Vision
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

public enum AttachmentReadingError: Error, Equatable, LocalizedError {
    case unsupported(String), locked(String), empty(String), damaged(String)
    public var errorDescription: String? {
        switch self {
        case let .unsupported(name): "Chibi can't read \(name) on this iPhone. Try a photo, PDF, text, Word, Excel or PowerPoint file."
        case let .locked(name): "\(name) is locked with a password. Save a copy without one, then attach that."
        case let .empty(name): "Chibi couldn't find any text in \(name)."
        case let .damaged(name): "Chibi couldn't open \(name). It may be damaged."
        }
    }
}

public struct AttachmentReading: Equatable, Sendable {
    public var text: String
    /// A smaller JPEG for models that can see, without the location and camera details of the original.
    public var picture: Data?
    public init(text: String, picture: Data? = nil) { self.text = text; self.picture = picture }

    /// The long side a model gets. Larger is scaled down by the providers anyway.
    static let pictureSide = 1568
    static let readingSide = 3000
    /// Scanned pages are read one by one, about a second each.
    static let scannedPages = 20
    static let maximumText = 1024 * 1024

    public static func read(_ attachment: PendingMessageAttachment) throws -> AttachmentReading {
        let name = attachment.name
        let ending = (name as NSString).pathExtension.lowercased()
        let type = UTType(filenameExtension: ending) ?? UTType(mimeType: attachment.mime) ?? .data
        if attachment.kind == .image || type.conforms(to: .image) {
            guard let small = image(attachment.data, side: pictureSide), let jpeg = jpeg(small) else { throw AttachmentReadingError.damaged(name) }
            return AttachmentReading(text: image(attachment.data, side: readingSide).map(words) ?? "", picture: jpeg)
        }
        let text: String
        switch ending {
        case "pdf": text = try pdf(attachment.data, name: name)
        case "docx", "docm", "xlsx", "xlsm", "pptx", "pptm", "odt", "ods", "odp":
            do { text = try OfficeText.read(attachment.data, ending: ending) } catch { throw AttachmentReadingError.damaged(name) }
        case "rtf":
            guard let rich = try? NSAttributedString(data: attachment.data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil)
            else { throw AttachmentReadingError.damaged(name) }
            text = rich.string
        default:
            if type.conforms(to: .pdf) { text = try pdf(attachment.data, name: name) }
            else if let plain = plainText(attachment.data) { text = plain }
            else { throw AttachmentReadingError.unsupported(name) }
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw AttachmentReadingError.empty(name) }
        return AttachmentReading(text: String(decoding: Data(trimmed.utf8.prefix(maximumText)), as: UTF8.self))
    }

    private static func plainText(_ data: Data) -> String? {
        let bytes = data.prefix(maximumText)
        if bytes.starts(with: [0xFF, 0xFE]) || bytes.starts(with: [0xFE, 0xFF]) { return String(data: data, encoding: .utf16) }
        guard !bytes.contains(0) else { return nil }
        // Cutting at a size can split a letter, which must not make the file unreadable.
        for drop in 0...3 { if let text = String(data: bytes.dropLast(drop), encoding: .utf8) { return text } }
        return String(data: bytes, encoding: .windowsCP1252)
    }

    private static func pdf(_ data: Data, name: String) throws -> String {
        guard let document = PDFDocument(data: data) else { throw AttachmentReadingError.damaged(name) }
        guard !document.isLocked else { throw AttachmentReadingError.locked(name) }
        var pages: [String] = []
        var size = 0, scanned = 0
        for index in 0..<document.pageCount {
            let page = autoreleasepool { () -> String in
                guard let page = document.page(at: index) else { return "" }
                let text = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard text.isEmpty else { return text }
                guard scanned < scannedPages, let image = draw(page) else { return "" }
                scanned += 1
                return words(image)
            }
            guard !page.isEmpty else { continue }
            pages.append("Page \(index + 1)\n\(page)")
            size += page.utf8.count
            if size > maximumText { break }
        }
        return pages.joined(separator: "\n\n")
    }

    private static func draw(_ page: PDFPage) -> CGImage? {
        let box = page.bounds(for: .mediaBox)
        guard box.width > 0, box.height > 0 else { return nil }
        let turned = abs(page.rotation) % 180 == 90
        let shown = turned ? CGSize(width: box.height, height: box.width) : box.size
        let scale = min(3, 2400 / max(shown.width, shown.height))
        let width = Int(shown.width * scale), height = Int(shown.height * scale)
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.scaleBy(x: scale, y: scale)
        page.draw(with: .mediaBox, to: context)
        return context.makeImage()
    }

    // MARK: - Pictures

    /// Upright, and no longer than `side`.
    static func image(_ data: Data, side: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary)
    }

    private static func jpeg(_ image: CGImage) -> Data? {
        // JPEG has no transparency; without a white page behind it, a see-through picture turns black.
        guard let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let page = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(page)
        context.draw(image, in: page)
        let data = NSMutableData()
        guard let flat = context.makeImage(),
              let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, flat, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    /// The text in a picture, read on this iPhone.
    static func words(_ image: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.automaticallyDetectsLanguage = true
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }

    /// What is probably in a picture, for an iPhone without Apple Intelligence.
    public static func labels(_ picture: Data) -> [String] {
        guard let image = image(picture, side: pictureSide) else { return [] }
        let request = VNClassifyImageRequest()
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).filter { $0.hasMinimumPrecision(0.7, forRecall: 0.1) }.prefix(8)
            .map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
    }
}
