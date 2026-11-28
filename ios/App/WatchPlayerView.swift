// Watch-Along's player on the phone (docs/chibitek/watch-along/spec.md,
// "iOS (portrait)"): YouTube's official embedded player in a web view, full
// width above the thread. Typing pauses it; while the keyboard is up it
// shrinks to a strip holding the paused frame. Comments and answers are the
// thread's messages from the paired Mac, so nothing here calls a model.
import CompanionCore
import SwiftUI
import WebKit

/// Lets the chat pause the player without owning the web view.
@MainActor
final class WatchPlayerController: ObservableObject {
    fileprivate weak var webView: WKWebView?
    @Published fileprivate(set) var error: String?
    @Published fileprivate(set) var playing = false

    func pause() {
        guard playing else { return }
        webView?.evaluateJavaScript("watchPause()")
    }
}

struct WatchPlayerView: UIViewRepresentable {
    let video: WatchVideo
    @ObservedObject var controller: WatchPlayerController

    func makeCoordinator() -> Coordinator { Coordinator(controller: controller) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.allowsPictureInPictureMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: WatchAlong.messageHandler)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        webView.navigationDelegate = context.coordinator
        webView.accessibilityLabel = String(localized: "YouTube player")
        controller.webView = webView
        context.coordinator.load(video, into: webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.loaded != video { context.coordinator.load(video, into: webView) }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: WatchAlong.messageHandler)
        webView.stopLoading()
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        private let controller: WatchPlayerController
        fileprivate(set) var loaded: WatchVideo?

        init(controller: WatchPlayerController) {
            self.controller = controller
        }

        func load(_ video: WatchVideo, into webView: WKWebView) {
            loaded = video
            guard let page = WatchAlong.playerPage(for: video) else {
                Task { @MainActor in controller.error = WatchAlong.errorMessage(code: 2) }
                return
            }
            webView.loadHTMLString(page, baseURL: WatchAlong.pageURL)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
            let value = (body["value"] as? NSNumber)?.intValue ?? 0
            Task { @MainActor in
                switch kind {
                case "state":
                    controller.playing = value == 1
                    controller.error = nil
                case "error":
                    controller.error = WatchAlong.errorMessage(code: value)
                default:
                    break
                }
            }
        }

        /// The page itself and the player's own hosts load in place; a link
        /// out of the player ("Watch on YouTube", a channel) opens outside.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            if url == WatchAlong.pageURL || url?.scheme == "about" || WatchAlong.staysInPlayer(host: url?.host) && action.targetFrame?.isMainFrame == false {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            if let url, action.navigationType == .linkActivated || action.targetFrame == nil, url.scheme == "https" {
                Task { @MainActor in UIApplication.shared.open(url) }
            }
        }
    }
}

/// The player panel above a watch thread: 16:9 at full width, or a strip
/// with the paused frame while the person types.
struct WatchStage: View {
    let video: WatchVideo
    let typing: Bool
    @ObservedObject var controller: WatchPlayerController

    var body: some View {
        VStack(spacing: 4) {
            WatchPlayerView(video: video, controller: controller)
                .aspectRatio(16 / 9, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .frame(height: typing ? 72 : nil)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .animation(.easeInOut(duration: 0.2), value: typing)
            if let error = controller.error {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isStaticText)
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }
}
