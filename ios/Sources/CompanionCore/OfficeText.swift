// The words in Word, Excel, PowerPoint and OpenDocument files. Each is a zip
// of XML; iOS reads neither for us.
import Compression
import Foundation

enum OfficeText {
    struct Unreadable: Error {}

    static func read(_ data: Data, ending: String) throws -> String {
        let zip = try ZipFile(data)
        switch ending {
        case "docx", "docm":
            return try text(zip.entry("word/document.xml"))
        case "pptx", "pptm":
            let slides = zip.numbered("ppt/slides/slide")
            guard !slides.isEmpty else { throw Unreadable() }
            return try slides.enumerated().map { "Slide \($0.offset + 1)\n" + (try text(zip.entry($0.element))) }.joined(separator: "\n\n")
        case "xlsx", "xlsm":
            let shared = zip.names.contains("xl/sharedStrings.xml") ? try SheetParser.strings(zip.entry("xl/sharedStrings.xml")) : []
            let sheets = zip.numbered("xl/worksheets/sheet")
            guard !sheets.isEmpty else { throw Unreadable() }
            return try sheets.enumerated().map { "Sheet \($0.offset + 1)\n" + (try SheetParser.rows(zip.entry($0.element), shared: shared)) }.joined(separator: "\n\n")
        default:
            return try text(zip.entry("content.xml"))
        }
    }

    private static func text(_ xml: Data) throws -> String {
        let parser = TextParser()
        try parser.run(xml)
        return parser.text
    }

    /// Paragraphs on their own lines and table cells separated, for Word, PowerPoint and OpenDocument.
    private class TextParser: NSObject, XMLParserDelegate {
        var text = ""
        private var reading = 0
        private var cells = 0

        func run(_ xml: Data) throws {
            let parser = XMLParser(data: xml)
            parser.delegate = self
            guard parser.parse() else { throw Unreadable() }
        }
        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
            switch name {
            case "w:t", "a:t", "text:p", "text:h": reading += 1
            case "w:tab", "text:tab": text += "\t"
            case "w:br", "a:br", "text:line-break": text += "\n"
            case "text:s": text += " "
            case "w:tc", "a:tc", "table:table-cell": cells += 1
            default: break
            }
        }
        func parser(_ parser: XMLParser, foundCharacters string: String) { if reading > 0 { text += string } }
        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            switch name {
            case "w:t", "a:t": reading -= 1
            case "text:p", "text:h": reading -= 1; text += cells > 0 ? " " : "\n"
            case "w:p", "a:p": text += cells > 0 ? " " : "\n"
            case "w:tc", "a:tc", "table:table-cell": cells -= 1; text += "| "
            case "w:tr", "a:tr", "table:table-row": text += "\n"
            default: break
            }
        }
    }

    private final class SheetParser: NSObject, XMLParserDelegate {
        private let shared: [String]
        private var strings: [String] = []
        private var lines: [String] = []
        private var row: [String] = []
        private var value = "", kind = "", column = 0
        private var reading = false
        private init(shared: [String]) { self.shared = shared }

        static func strings(_ xml: Data) throws -> [String] { try run(xml, shared: []).strings }
        static func rows(_ xml: Data, shared: [String]) throws -> String { try run(xml, shared: shared).lines.joined(separator: "\n") }
        private static func run(_ xml: Data, shared: [String]) throws -> SheetParser {
            let sheet = SheetParser(shared: shared)
            let parser = XMLParser(data: xml)
            parser.delegate = sheet
            guard parser.parse() else { throw Unreadable() }
            return sheet
        }
        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
            switch name {
            case "si": value = ""
            case "row": row = []
            case "c":
                value = ""; kind = attributes["t"] ?? ""
                // "C7" is column 3. Empty cells are left out of the file, so the gap is filled back in.
                column = (attributes["r"] ?? "").unicodeScalars.prefix { ("A"..."Z").contains($0) }.reduce(0) { min($0 * 26 + Int($1.value) - 64, 16384) }
            case "v", "t": reading = true
            default: break
            }
        }
        func parser(_ parser: XMLParser, foundCharacters string: String) { if reading { value += string } }
        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            switch name {
            case "v", "t": reading = false
            case "si": strings.append(value)
            case "c":
                while row.count < column - 1 { row.append("") }
                row.append(kind == "s" ? Int(value).flatMap { shared.indices.contains($0) ? shared[$0] : nil } ?? "" : value)
            case "row": if row.contains(where: { !$0.isEmpty }) { lines.append(row.joined(separator: "\t")) }
            default: break
            }
        }
    }
}

/// Reads entries of a zip held in memory. Sizes in the file are never trusted.
struct ZipFile {
    private struct Entry { let method: Int, size: Int, offset: Int }
    static let maximumEntry = 32 * 1024 * 1024
    private let data: Data
    private var entries: [String: Entry] = [:]
    var names: Set<String> { Set(entries.keys) }

    init(_ source: Data) throws {
        data = Data(source)
        guard data.count >= 22,
              let end = data.range(of: Data([0x50, 0x4B, 5, 6]), options: .backwards, in: max(0, data.count - 65_557)..<data.count)?.lowerBound else { throw OfficeText.Unreadable() }
        var at = try number(end + 16, 4)
        for _ in 0..<(try number(end + 10, 2)) {
            guard try number(at, 4) == 0x02014B50 else { throw OfficeText.Unreadable() }
            let nameLength = try number(at + 28, 2)
            guard at + 46 + nameLength <= data.count else { throw OfficeText.Unreadable() }
            let name = String(decoding: data[(at + 46)..<(at + 46 + nameLength)], as: UTF8.self)
            entries[name] = Entry(method: try number(at + 10, 2), size: try number(at + 20, 4), offset: try number(at + 42, 4))
            at += 46 + nameLength + (try number(at + 30, 2)) + (try number(at + 32, 2))
        }
    }

    private func number(_ at: Int, _ length: Int) throws -> Int {
        guard at >= 0, at + length <= data.count else { throw OfficeText.Unreadable() }
        return (0..<length).reduce(0) { $0 | Int(data[at + $1]) << (8 * $1) }
    }

    /// "slide1.xml", "slide2.xml", ... in reading order.
    func numbered(_ prefix: String) -> [String] {
        entries.keys.compactMap { name -> (Int, String)? in
            guard name.hasPrefix(prefix), name.hasSuffix(".xml"), let number = Int(name.dropFirst(prefix.count).dropLast(4)) else { return nil }
            return (number, name)
        }.sorted { $0.0 < $1.0 }.map(\.1)
    }

    func entry(_ name: String) throws -> Data {
        guard let entry = entries[name], try number(entry.offset, 4) == 0x04034B50 else { throw OfficeText.Unreadable() }
        let start = entry.offset + 30 + (try number(entry.offset + 26, 2)) + (try number(entry.offset + 28, 2))
        guard start + entry.size <= data.count else { throw OfficeText.Unreadable() }
        let packed = data[start..<(start + entry.size)]
        switch entry.method {
        case 0: return Data(packed)
        case 8:
            var out = Data(), offset = packed.startIndex
            let filter = try InputFilter<Data>(.decompress, using: .zlib) { length in
                defer { offset = min(packed.endIndex, offset + length) }
                return offset < packed.endIndex ? Data(packed[offset..<min(packed.endIndex, offset + length)]) : nil
            }
            while let piece = try filter.readData(ofLength: 64 * 1024), !piece.isEmpty {
                out.append(piece)
                guard out.count <= Self.maximumEntry else { throw OfficeText.Unreadable() }
            }
            return out
        default: throw OfficeText.Unreadable()
        }
    }
}
