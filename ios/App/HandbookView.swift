import SwiftUI
import WebKit

/// The same offline handbook shipped with the desktop and Android apps.
struct HandbookView: View {
    private var file: URL? { Bundle.main.url(forResource: "atomic-handbook", withExtension: "html") }
    var body: some View {
        Group {
            if let file {
                HandbookPage(file: file)
                    .toolbar { ShareLink(item: file) { Label("Share HTML", systemImage: "square.and.arrow.up") } }
            } else {
                ContentUnavailableView("Handbook unavailable", systemImage: "book.closed", description: Text("This build is missing its handbook."))
            }
        }
        .navigationTitle("Atomic handbook")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct HandbookPage: UIViewRepresentable {
    let file: URL
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.loadFileURL(file, allowingReadAccessTo: file.deletingLastPathComponent())
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
