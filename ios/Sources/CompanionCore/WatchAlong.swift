import Foundation

/// The video a Watch-Along thread plays and where it starts
/// (shared/watch-along.ts, WatchVideoRef).
public struct WatchVideo: Codable, Hashable, Sendable {
    public var videoId: String
    /// Whole seconds from the start of the video.
    public var startS: Int

    public init(videoId: String, startS: Int) {
        self.videoId = videoId
        self.startS = startS
    }
}

/// Watch-Along on the phone (docs/chibitek/watch-along/spec.md, "iOS
/// (portrait)"). The player is YouTube's official embedded player from
/// youtube-nocookie.com, loaded in a web view from the page below, with its
/// controls and branding left as they are. Comments and answers are the
/// thread's own messages, which already arrive from the paired Mac.
public enum WatchAlong {
    /// The thread kind the computer sends for a watch thread.
    public static let threadKind = "watch"
    /// Longest start offset a link may carry, as on the desktop.
    public static let maxStartS = 24 * 60 * 60
    /// The page's own address. YouTube's embed needs a real https referrer
    /// (a missing one is player error 153, m0-spike.md item a); nothing is
    /// fetched from it, the page is loaded from the string below.
    public static let pageURL = URL(string: "https://atomic.example.invalid/watch-along/")!
    /// The script message handler the page reports player state to.
    public static let messageHandler = "watchAlong"

    /// The watch thread's video, or nil when the thread is an ordinary chat
    /// or the computer sent something that is not a YouTube video id.
    public static func video(for task: BotTask?) -> WatchVideo? {
        guard let task, task.kind == threadKind, let video = task.watch else { return nil }
        guard isVideoId(video.videoId), (0...maxStartS).contains(video.startS) else { return nil }
        return video
    }

    /// Eleven URL-safe base64 characters, as YouTube ids are.
    public static func isVideoId(_ value: String) -> Bool {
        value.count == 11 && value.unicodeScalars.allSatisfy { scalar in
            CharacterSet.alphanumerics.contains(scalar) && scalar.isASCII || scalar == "-" || scalar == "_"
        }
    }

    /// The player page for one video: the IFrame Player API with inline
    /// playback, reporting its state to `messageHandler`. Only a validated
    /// id and a whole number reach the page, so nothing here can inject.
    public static func playerPage(for video: WatchVideo) -> String? {
        guard isVideoId(video.videoId), (0...maxStartS).contains(video.startS) else { return nil }
        let origin = "\(pageURL.scheme!)://\(pageURL.host!)"
        return """
        <!doctype html>
        <html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <style>html,body{margin:0;height:100%;background:#000}#player{width:100%;height:100%}</style>
        </head><body>
        <div id="player"></div>
        <script>
        function report(kind, value) {
          try { window.webkit.messageHandlers.\(messageHandler).postMessage({ kind: kind, value: value }); } catch (e) {}
        }
        var player;
        function onYouTubeIframeAPIReady() {
          player = new YT.Player("player", {
            host: "https://www.youtube-nocookie.com",
            videoId: "\(video.videoId)",
            width: "100%", height: "100%",
            playerVars: { start: \(video.startS), playsinline: 1, enablejsapi: 1, rel: 0, origin: "\(origin)" },
            events: {
              onReady: function () { report("ready", 0); },
              onStateChange: function (event) { report("state", event.data); },
              onError: function (event) { report("error", event.data); }
            }
          });
        }
        function watchPause() { if (player && player.pauseVideo) player.pauseVideo(); }
        function watchPlay() { if (player && player.playVideo) player.playVideo(); }
        </script>
        <script src="https://www.youtube.com/iframe_api" async></script>
        </body></html>
        """
    }

    /// Hosts the web view may load in place: the player and what it needs.
    /// A tap on "Watch on YouTube" or a channel link opens outside the app.
    public static func staysInPlayer(host: String?) -> Bool {
        guard let host = host?.lowercased() else { return false }
        let allowed = ["youtube.com", "youtube-nocookie.com", "ytimg.com", "googlevideo.com", "google.com", "gstatic.com", "doubleclick.net", "googleapis.com"]
        return allowed.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    /// A sentence for the IFrame API's error codes, the desktop's words
    /// (src/lib/youtube-iframe.ts).
    public static func errorMessage(code: Int) -> String {
        switch code {
        case 2: return "YouTube did not accept this video link."
        case 5: return "The player could not play this video here."
        case 100: return "This video was removed or is private."
        case 101, 150: return "The owner of this video does not allow it to play inside other apps."
        case 153: return "The player could not confirm where it is running, so YouTube refused to play it."
        default: return "The YouTube player stopped with an error."
        }
    }
}
