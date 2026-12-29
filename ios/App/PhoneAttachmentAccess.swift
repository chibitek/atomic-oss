import CompanionCore
import Foundation
import ImageIO
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Photos and files in This iPhone chats: kept, read and, for a model that cannot see, described here.
enum PhoneAttachmentAccess {
    static let store = PhoneAttachmentStore.applicationSupport()
    /// Text from attachments in one request. The hosted chat's own limit is 200,000 characters.
    static let cloudBytes = 96 * 1024
    static let onDeviceBytes = 6000

    /// Reads each before anything is sent, so a file Chibi cannot use is refused while the draft is still there.
    static func keep(_ pending: [PendingMessageAttachment]) async throws -> [LocalChatAttachment] {
        try AttachmentPolicy.validate(pending)
        return try await Task.detached(priority: .userInitiated) {
            let read = try pending.map { ($0, try AttachmentReading.read($0)) }
            var kept: [LocalChatAttachment] = []
            do { for (item, reading) in read { kept.append(try store.save(item, reading: reading)) } }
            catch { store.remove(Set(kept.map(\.id))); throw error }
            return kept
        }.value
    }

    static func attached(_ messages: [LocalChatMessage], seesPictures: Bool, bytes: Int, looks: [String: String] = [:]) async -> [LocalChatMessage] {
        await Task.detached(priority: .userInitiated) { store.attached(messages, seesPictures: seesPictures, bytes: bytes, looks: looks) }.value
    }

    /// Describes each new picture once, and looks at recent ones again with the question in mind. The two
    /// are asked apart: in one prompt, a question about a flower puts a flower in a picture without one.
    static func look(at messages: [LocalChatMessage], question: String) async -> [String: String] {
        let recent = messages.filter { $0.role == .user }.suffix(3).flatMap { $0.attachments ?? [] }.map(\.id)
        var looks: [String: String] = [:]
        for attachment in PhoneAttachmentStore.newestPictures(messages) {
            guard !Task.isCancelled, let picture = store.picture(attachment) else { continue }
            async let described: Void = describe(attachment, picture)
            if recent.contains(attachment.id) {
                looks[attachment.id] = await see(picture, """
                Someone asks about this picture: "\(question.prefix(600))" The question may be wrong about what the picture shows. \
                First say what the main subject is. Then say what the picture shows that helps answer. If the picture does not clearly show it, say so.
                """)
            }
            await described
        }
        return looks
    }

    private static func describe(_ attachment: LocalChatAttachment, _ picture: Data) async {
        guard store.description(attachment) == nil else { return }
        if let seen = await see(picture, "Describe this picture for someone who cannot see it: what it mainly shows, what is happening, colors, and where things are. Say only what is clearly visible.") {
            store.describe(attachment, as: seen)
        } else {
            let labels = await Task.detached { AttachmentReading.labels(picture) }.value
            if !labels.isEmpty { store.describe(attachment, as: "Only a rough guess was possible: " + labels.joined(separator: ", ") + ".") }
        }
    }

    /// Apple's model on this iPhone, which can see since iOS 27. Nil when it cannot look right now.
    private static func see(_ picture: Data, _ prompt: String) async -> String? {
        #if canImport(FoundationModels)
        if #available(iOS 27.0, *), case .available = SystemLanguageModel.default.availability,
           SystemLanguageModel.default.capabilities.contains(.vision),
           let source = CGImageSourceCreateWithData(picture as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) {
            let answer = try? await LanguageModelSession().respond(options: GenerationOptions(maximumResponseTokens: 500)) {
                prompt
                Attachment(image)
            }.content.trimmingCharacters(in: .whitespacesAndNewlines)
            return answer.flatMap { $0.isEmpty ? nil : $0 }
        }
        #endif
        return nil
    }
}
