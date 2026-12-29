// Settings > Pocket Chibi > the glasses > Camera test.
import CompanionCore
import SwiftUI

/// The camera test.
struct GlassesCameraView: View {
    let bridge: PocketChibiBridge
    let camera: GlassesCamera
    @State private var every = 30
    @State private var count = 10

    private var isConnected: Bool { bridge.connection == .bluetooth }

    var body: some View {
        @Bindable var camera = camera
        Group {
            List {
                if let problem = camera.problem { Section { Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange) } }
                Section {
                    if !isConnected { Text("Connect the glasses first.").foregroundStyle(.secondary) }
                    Picker("Size", selection: $camera.size) {
                        ForEach(camera.sizes, id: \.self) { Text(verbatim: "\($0.width) x \($0.height)").tag(Optional($0)) }
                    }
                    Picker("Send by", selection: $camera.useWiFi) { Text("Bluetooth").tag(false); Text("Wi-Fi").tag(true) }
                    LabeledContent("Distance in metres") {
                        TextField("Optional", value: $camera.metres, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                    Button("Take a photo") { camera.take() }.disabled(!isConnected || camera.isWaiting).accessibilityIdentifier("take-photo")
                    if let progress = camera.progress { ProgressView(value: progress) { Text("Receiving") } }
                    else if camera.isWaiting { HStack(spacing: 12) { ProgressView(); Text("Waiting for the glasses") } }
                } header: { Text("One photo") } footer: { Text("The lens shows when the camera is in use. Photos are kept on this iPhone.") }
                Section("Automatic") {
                    Picker("Every", selection: $every) { ForEach([10, 30, 60, 300], id: \.self) { Text("\($0) seconds").tag($0) } }
                    Stepper("\(count) photos", value: $count, in: 2...200)
                    if let automatic = camera.automatic {
                        Text(automatic).foregroundStyle(.secondary)
                        Button("Stop", role: .destructive) { camera.stop() }
                    } else {
                        Button("Start") { camera.takeEvery(seconds: every, count: count) }.disabled(!isConnected || camera.isWaiting).accessibilityIdentifier("start-automatic")
                    }
                }
                if !camera.photos.isEmpty {
                    Section {
                        LabeledContent("Photos", value: "\(camera.photos.count), \(camera.storedBytes.formatted(.byteCount(style: .file)))")
                        LabeledContent("At this interval, 8 hours", value: (camera.storedBytes / camera.photos.count * 8 * 3600 / every).formatted(.byteCount(style: .file)))
                        ShareLink("Share the numbers", item: camera.table)
                    } header: { Text("Results") }
                    Section("Photos") {
                        ForEach(camera.photos) { photo in NavigationLink { PhotoView(id: photo.id, camera: camera) } label: { PhotoRow(photo: photo, file: camera.file(photo)) } }
                            .onDelete { $0.map { camera.photos[$0] }.forEach(camera.delete) }
                    }
                }
            }
            .navigationTitle("Camera test")
            .scrollDismissesKeyboard(.immediately)
        }
    }
}

private struct PhotoRow: View {
    let photo: GlassesPhoto, file: URL
    @State private var small: UIImage?

    var body: some View {
        HStack(spacing: 12) {
            Group { if let small { Image(uiImage: small).resizable().scaledToFill() } else { Color.secondary.opacity(0.2) } }
                .frame(width: 64, height: 64).clipShape(.rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "\(photo.width) x \(photo.height), \(photo.bytes.formatted(.byteCount(style: .file)))")
                Text("\(photo.overWiFi ? "Wi-Fi" : "Bluetooth"), \(Double(photo.transferMs) / 1000, format: .number.precision(.fractionLength(1))) s").foregroundStyle(.secondary)
                Text(photo.at, format: .dateTime).font(.caption).foregroundStyle(.secondary)
            }
        }
        .task { small = await UIImage(contentsOfFile: file.path)?.byPreparingThumbnail(ofSize: .init(width: 256, height: 256)) }
    }
}

private struct PhotoView: View {
    let id: String
    let camera: GlassesCamera
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let photo = camera.photos.first(where: { $0.id == id }) {
            let checking = photo.unreadable == true ? "Couldn't check" : "Checking"
            List {
                if let image = UIImage(contentsOfFile: camera.file(photo).path) { Image(uiImage: image).resizable().scaledToFit().listRowInsets(.init()) }
                Section("Measured") {
                    LabeledContent("Camera open after", value: "\(photo.openedMs) ms")
                    LabeledContent("Photo taken after", value: "\(photo.takenMs) ms")
                    LabeledContent("Sent in", value: "\(photo.transferMs) ms, \(photo.kilobytesPerSecond.formatted(.number.precision(.fractionLength(0)))) kB/s")
                    LabeledContent("Glasses battery", value: "\(photo.battery)%")
                    LabeledContent("Glasses temperature", value: "\(photo.celsius.formatted()) °C, heat \(photo.heat)")
                }
                Section {
                    LabeledContent("Distance in metres") {
                        TextField("Optional", value: Binding(get: { photo.metres }, set: { var new = photo; new.metres = $0; camera.change(new) }), format: .number)
                            .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Faces found", value: photo.faces.map { $0 == 0 ? "0" : "\($0), largest \(photo.facePixels ?? 0) pixels high" } ?? checking)
                    LabeledContent("Words read", value: photo.words.map(String.init) ?? checking)
                } footer: { Text("Faces are only counted. Nobody is recognized.") }
                Section {
                    ShareLink("Share photo", item: camera.file(photo))
                    Button("Delete photo", role: .destructive) { camera.delete(photo); dismiss() }
                }
            }
            .navigationTitle(Text(photo.at, format: .dateTime.hour().minute().second()))
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
