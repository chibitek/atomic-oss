import CompanionCore
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Reads what the photo and file pickers return into app-owned attachments,
/// for a chat's message box and a room's.
enum AttachmentImporter {
    static func camera(_ image: UIImage, addingTo existingAttachments: [PendingMessageAttachment]) throws -> PendingMessageAttachment {
        guard let jpeg = image.jpegData(compressionQuality: 0.85) else { throw AttachmentImportError.unreadable("that photo") }
        let photo = PendingMessageAttachment(data: jpeg, name: "Photo.jpg", mime: "image/jpeg", kind: .image)
        try AttachmentPolicy.validate(existingAttachments + [photo])
        return photo
    }

    static func photos(_ items: [PhotosPickerItem], addingTo existingAttachments: [PendingMessageAttachment]) async throws -> [PendingMessageAttachment] {
        var imported: [PendingMessageAttachment] = []
        for (index, item) in items.enumerated() {
            guard let raw = try await item.loadTransferable(type: Data.self) else {
                throw AttachmentImportError.unreadable("that photo")
            }
            let actualType = CGImageSourceCreateWithData(raw as CFData, nil)
                .flatMap(CGImageSourceGetType)
                .flatMap { UTType($0 as String) }
            let actualMime = actualType?.preferredMIMEType
                .map(AttachmentPolicy.normalizedMIME)

            let data: Data
            let mime: String
            let fileExtension: String
            if let actualMime, AttachmentPolicy.imageMIMETypes.contains(actualMime) {
                data = raw
                mime = actualMime
                fileExtension = actualType?.preferredFilenameExtension ?? "jpg"
            } else if let image = UIImage(data: raw),
                      let jpeg = image.jpegData(compressionQuality: 0.9) {
                data = jpeg
                mime = "image/jpeg"
                fileExtension = "jpg"
            } else {
                throw AttachmentImportError.unsupported("that photo")
            }

            let candidate = PendingMessageAttachment(
                id: UUID(),
                data: data,
                name: items.count == 1 ? "Photo.\(fileExtension)" : "Photo \(index + 1).\(fileExtension)",
                mime: mime,
                kind: .image
            )
            try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
            imported.append(candidate)
        }
        return imported
    }

    static func files(_ urls: [URL], addingTo existingAttachments: [PendingMessageAttachment]) async throws -> [PendingMessageAttachment] {
        var imported: [PendingMessageAttachment] = []
        for url in urls {
            let usedBytes = (existingAttachments + imported).reduce(0) { $0 + $1.data.count }
            let remainingBytes = max(0, AttachmentPolicy.maximumTotalBytes - usedBytes)
            let candidate = try await Task.detached(priority: .userInitiated) {
                try Self.readImportedFile(url, remainingBytes: remainingBytes)
            }.value
            try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
            imported.append(candidate)
        }
        return imported
    }

    private static func readImportedFile(
        _ url: URL,
        remainingBytes: Int
    ) throws -> PendingMessageAttachment {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        let values = try url.resourceValues(
            forKeys: [.contentTypeKey, .isRegularFileKey, .fileSizeKey]
        )
        guard values.isRegularFile != false else {
            throw AttachmentImportError.unreadable(url.lastPathComponent)
        }
        let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw AttachmentImportError.unreadable("that file") }
        let inferred = values.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mime = AttachmentPolicy.normalizedMIME(
            inferred?.preferredMIMEType ?? "application/octet-stream"
        )
        guard let kind = AttachmentPolicy.kind(forMIME: mime) else {
            throw AttachmentImportError.unsupported(name)
        }
        let itemLimit = kind == .image
            ? AttachmentPolicy.maximumImageBytes
            : AttachmentPolicy.maximumFileBytes
        let readLimit = min(itemLimit, remainingBytes)
        if let fileSize = values.fileSize, fileSize > readLimit {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        // Some document providers do not report a size. Never let that turn
        // into an unbounded read of a provider-controlled file: read one byte
        // past the remaining allowance and reject it before it can become a
        // large in-memory draft.
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit + 1) ?? Data()
        guard data.count <= readLimit else {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        return PendingMessageAttachment(
            id: UUID(), data: data, name: name, mime: mime, kind: kind
        )
    }
}

/// The system camera, for one photo.
struct CameraPicker: UIViewControllerRepresentable {
    static var isAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    let taken: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        private let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.taken(image) }
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}
