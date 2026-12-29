import XCTest
@testable import CompanionCore

final class LocalVoiceTests: XCTestCase {
    func testVoiceCatalogIsPinnedAndKeptApartFromChatModels() throws {
        let voice = try XCTUnwrap(DownloadableModel.voiceCatalog.first)
        XCTAssertEqual(DownloadableModel.voiceCatalog.count, 1)
        XCTAssertEqual(voice.id, "mlx-community/LFM2.5-Audio-1.5B-6bit")
        XCTAssertEqual(voice.revision.count, 40)
        XCTAssertEqual(voice.downloadBytes, 1_729_677_358)
        XCTAssertFalse(voice.files.contains { $0.name.hasSuffix(".py") })
        XCTAssertTrue(voice.files.allSatisfy { DownloadableModel.isSafeFileName($0.name) && $0.sha256.count == 64 })
        // The detokenizer lives in a subfolder; the store must create it.
        XCTAssertTrue(voice.files.contains { $0.name == "audio_detokenizer/model.safetensors" })
        XCTAssertFalse(DownloadableModel.catalog.contains { $0.id == voice.id })
    }

    func testFileNamesCannotLeaveTheModelFolder() {
        for name in ["config.json", "audio_detokenizer/config.json"] {
            XCTAssertTrue(DownloadableModel.isSafeFileName(name), name)
        }
        for name in ["", "/etc/passwd", "../x", "a/../../x", "a//b", "./x", "a/", "a\\b"] {
            XCTAssertFalse(DownloadableModel.isSafeFileName(name), name)
        }
    }

    func testVoiceModelIsAcceptedByTheStore() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = DownloadedModelStore(root: root)
        let voice = try XCTUnwrap(DownloadableModel.voiceCatalog.first)
        // Not downloaded yet, but recognized: remove succeeds instead of
        // failing as an unknown manifest.
        try await store.remove(voice)
        let installed = await store.installedDirectory(voice)
        XCTAssertNil(installed)
    }

    func testOnlyEnglishGoesToTheLocalVoice() {
        XCTAssertTrue(LocalVoice.canRead("The build finished and every test passed."))
        XCTAssertTrue(LocalVoice.canRead("OK."))
        XCTAssertFalse(LocalVoice.canRead("O build terminou e todos os testes passaram sem nenhum problema."))
        XCTAssertFalse(LocalVoice.canRead("La compilación terminó y todas las pruebas pasaron correctamente."))
    }

    func testSpeakerPromptsMatchLiquidsFourVoices() {
        XCTAssertEqual(LocalVoice.Speaker.allCases.map(\.prompt), [
            "Perform TTS. Use the US female voice.",
            "Perform TTS. Use the US male voice.",
            "Perform TTS. Use the UK female voice.",
            "Perform TTS. Use the UK male voice.",
        ])
    }

    func testWavHeaderAndClampedSamples() {
        let data = LocalVoice.wav(samples: [0, 1, -1, 2, .nan], sampleRate: 24_000)
        XCTAssertEqual(data.count, 44 + 10)
        XCTAssertEqual(String(decoding: data[0..<4], as: UTF8.self), "RIFF")
        XCTAssertEqual(String(decoding: data[8..<12], as: UTF8.self), "WAVE")
        func u32(_ at: Int) -> UInt32 { data[at..<at + 4].enumerated().reduce(0) { $0 | UInt32($1.element) << (8 * $1.offset) } }
        func i16(_ at: Int) -> Int16 { Int16(bitPattern: UInt16(data[at]) | UInt16(data[at + 1]) << 8) }
        XCTAssertEqual(u32(4), 36 + 10)
        XCTAssertEqual(u32(24), 24_000)
        XCTAssertEqual(u32(40), 10)
        XCTAssertEqual([i16(44), i16(46), i16(48), i16(50), i16(52)], [0, 32767, -32767, 32767, 0])
    }
}
