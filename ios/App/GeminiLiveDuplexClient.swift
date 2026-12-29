// Native iOS full-duplex two-way voice client for remote Atomic
// (server/routes/gemini-live.ts, companion/src/routes.ts).
//
// Uses Apple's built-in WebKit (WKWebView + RTCPeerConnection + RTCDataChannel
// + getUserMedia) and AVAudioSession (.playAndRecord, .voiceChat, VoiceRoute)
// so it compiles with zero third-party packages while talking directly to
// Google's Gemini Live Duplex 1 WebRTC endpoint using ephemeral tokens minted
// by the paired remote Atomic server (store:false, audio-only, server-only key).
//
// Conforms to DuplexVoiceAdapter so Fish Audio Live 3 or other realtime duplex
// providers can be swapped in later without refactoring VoiceConversation.
import AVFoundation
import CompanionCore
import Foundation
import os
import WebKit

private let duplexLog = Logger(subsystem: "com.chibitek.atomic.companion", category: "gemini-live-duplex")

@MainActor
@Observable
final class GeminiLiveDuplexClient: NSObject, DuplexVoiceAdapter, WKScriptMessageHandler, WKUIDelegate {
    let providerID: DuplexVoiceProviderID = .geminiLiveDuplex1

    private(set) var isConnected = false
    private(set) var isSpeaking = false
    private(set) var isMuted = false
    private(set) var heard = ""

    var onPhaseChange: ((VoiceConversation.Phase) -> Void)?
    var onHeardChange: ((String) -> Void)?
    var onError: ((String) -> Void)?

    private weak var session: Session?
    private let botId: String
    private let model: String
    private var liveSession: GeminiLiveSession?
    private var webView: WKWebView?
    private var active = false
    private var pendingStart: CheckedContinuation<Void, Error>?
    private var delegationTasks: [Task<Void, Never>] = []

    init(session: Session, botId: String, model: String = "gemini-live-duplex-1") {
        self.session = session
        self.botId = botId
        self.model = model
        super.init()
    }

    func start() async throws {
        guard !active else { return }
        guard let session else { throw APIError.transport("No active Atomic session.") }
        guard await AVAudioApplication.requestRecordPermission() else {
            throw APIError.transport(String(localized: "Voice mode needs Microphone access. Turn it on in Settings."))
        }

        try configureAudioSession()
        let minted = try await session.createGeminiLiveSession(botId: botId, model: model)
        liveSession = minted
        active = true

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.pendingStart = continuation
            self.mountWebRTCBridge(session: minted)
        }
    }

    func stop() {
        active = false
        for task in delegationTasks { task.cancel() }
        delegationTasks.removeAll()

        if let pending = pendingStart {
            pendingStart = nil
            pending.resume(throwing: CancellationError())
        }

        webView?.evaluateJavaScript("window.__atomicDuplex && window.__atomicDuplex.stop();", completionHandler: nil)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "atomicDuplex")
        webView = nil

        if let live = liveSession, let session {
            liveSession = nil
            Task {
                try? await session.revokeGeminiLiveSession(interactionId: live.interactionId, authToken: live.authToken)
            }
        }

        isConnected = false
        isSpeaking = false
        heard = ""
        deactivateAudioSession()
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
        let flag = muted ? "true" : "false"
        webView?.evaluateJavaScript("window.__atomicDuplex && window.__atomicDuplex.setMuted(\(flag));", completionHandler: nil)
    }

    func bargeIn() {
        guard active else { return }
        isSpeaking = false
        onPhaseChange?(.listening)
        webView?.evaluateJavaScript("window.__atomicDuplex && window.__atomicDuplex.bargeIn();", completionHandler: nil)
    }

    // MARK: - Audio session

    private func configureAudioSession() throws {
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker])
        try audio.setActive(true, options: [])
        let ports = audio.currentRoute.outputs.map { $0.portType.rawValue }
        switch VoiceRoute.output(for: ports) {
        case .speaker:
            try? audio.overrideOutputAudioPort(.speaker)
        case .system:
            try? audio.overrideOutputAudioPort(.none)
        case .keep:
            break
        }
    }

    private func deactivateAudioSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: - WKWebView WebRTC Bridge

    private func mountWebRTCBridge(session: GeminiLiveSession) {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "atomicDuplex")

        let view = WKWebView(frame: .zero, configuration: config)
        view.uiDelegate = self
        self.webView = view

        let payload: [String: Any] = [
            "webrtcUrl": session.webrtcUrl,
            "authToken": session.authToken,
            "dataChannelLabel": session.dataChannelLabel,
        ]
        let jsonBytes = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
        let jsonString = String(data: jsonBytes, encoding: .utf8) ?? "{}"

        let html = """
        <!doctype html>
        <html><head><meta charset="utf-8"></head><body>
        <audio id="remoteAudio" autoplay playsinline></audio>
        <script>
        (function() {
          const cfg = \(jsonString);
          const post = (msg) => window.webkit.messageHandlers.atomicDuplex.postMessage(msg);
          let pc = null, dc = null, stream = null, stopped = false;
          const transcripts = new Map();
          const audioEl = document.getElementById("remoteAudio");

          function sendEvent(obj) {
            if (dc && dc.readyState === "open") {
              try { dc.send(JSON.stringify(obj)); } catch {}
            }
          }

          function handleMessage(raw) {
            let ev;
            try { ev = JSON.parse(raw); } catch { return; }
            if (!ev || typeof ev !== "object") return;
            switch (ev.event_type) {
              case "output.transcript.start":
                if (ev.transcript_id) transcripts.set(ev.transcript_id, "");
                if (ev.source !== "user") post({ type: "speaking", value: true });
                break;
              case "output.transcript.delta":
                if (ev.transcript_id && typeof ev.text === "string") {
                  const next = ((transcripts.get(ev.transcript_id) || "") + ev.text).trim();
                  transcripts.set(ev.transcript_id, next);
                  if (ev.source === "user") {
                    post({ type: "speaking", value: false });
                    post({ type: "heard", text: next.slice(-200) });
                  } else {
                    post({ type: "speaking", value: true });
                  }
                }
                break;
              case "output.transcript.stop":
                if (ev.transcript_id) transcripts.delete(ev.transcript_id);
                if (ev.source === "user") post({ type: "heard", text: "" });
                else post({ type: "speaking", value: false });
                break;
              case "function_call":
                post({ type: "tool_call", callId: ev.call_id || "", name: ev.name || "", arguments: ev.arguments || "{}" });
                break;
              case "interaction.requires_reconnection":
                if (!stopped) negotiate().catch((err) => post({ type: "error", message: String(err && err.message || err) }));
                break;
              case "interaction.completed":
              case "interaction.cancelled":
                post({ type: "disconnected" });
                break;
            }
          }

          function waitForIce(peer) {
            if (peer.iceGatheringState === "complete") return Promise.resolve();
            return new Promise((resolve) => {
              const timer = setTimeout(resolve, 2500);
              peer.addEventListener("icegatheringstatechange", () => {
                if (peer.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
              });
            });
          }

          async function negotiate() {
            if (dc) { try { dc.close(); } catch {} dc = null; }
            if (pc) { try { pc.close(); } catch {} pc = null; }
            pc = new RTCPeerConnection();
            for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
            pc.ontrack = (event) => {
              const remote = event.streams && event.streams[0];
              if (remote) {
                audioEl.srcObject = remote;
                audioEl.play().catch(() => {});
              }
            };
            dc = pc.createDataChannel(cfg.dataChannelLabel || "events");
            dc.onopen = () => post({ type: "connected" });
            dc.onclose = () => { if (!stopped) post({ type: "disconnected" }); };
            dc.onmessage = (m) => { if (typeof m.data === "string") handleMessage(m.data); };
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            await waitForIce(pc);
            const sdp = (pc.localDescription && pc.localDescription.sdp) || offer.sdp || "";
            const res = await fetch(cfg.webrtcUrl, {
              method: "POST",
              headers: { "content-type": "application/json", "x-goog-api-key": cfg.authToken },
              body: JSON.stringify({ offer_sdp: sdp })
            });
            if (!res.ok) throw new Error("WebRTC SDP exchange failed (HTTP " + res.status + ")");
            const data = await res.json();
            if (!data || typeof data.answer_sdp !== "string") throw new Error("WebRTC SDP exchange returned no answer_sdp");
            await pc.setRemoteDescription({ type: "answer", sdp: data.answer_sdp });
          }

          window.__atomicDuplex = {
            sendToolResult(callId, name, result, isError) {
              sendEvent({ event_type: "function_result", call_id: callId, name, is_error: Boolean(isError), result });
            },
            setMuted(muted) {
              if (!stream) return;
              for (const t of stream.getAudioTracks()) t.enabled = !muted;
            },
            bargeIn() {
              audioEl.muted = true;
              setTimeout(() => { if (!stopped) audioEl.muted = false; }, 250);
              sendEvent({ event_type: "input.audio.interrupt" });
            },
            stop() {
              stopped = true;
              sendEvent({ event_type: "interaction.complete" });
              if (dc) { try { dc.close(); } catch {} dc = null; }
              if (pc) { try { pc.close(); } catch {} pc = null; }
              if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
              audioEl.srcObject = null;
            }
          };

          navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
            .then((s) => { stream = s; return negotiate(); })
            .catch((err) => post({ type: "error", message: String(err && err.message || err) }));
        })();
        </script></body></html>
        """
        view.loadHTMLString(html, baseURL: URL(string: "https://generativelanguage.googleapis.com"))
    }

    // Grant microphone capture inside the app's own WebRTC bridge without prompting again.
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(type == .microphone ? .grant : .deny)
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "connected":
            isConnected = true
            onPhaseChange?(.listening)
            if let pending = pendingStart {
                pendingStart = nil
                pending.resume()
            }
        case "disconnected":
            isConnected = false
            isSpeaking = false
            if active { onPhaseChange?(.idle) }
        case "speaking":
            let next = (body["value"] as? Bool) ?? false
            isSpeaking = next
            if active { onPhaseChange?(next ? .speaking : .listening) }
        case "heard":
            let text = (body["text"] as? String) ?? ""
            heard = text
            onHeardChange?(text)
        case "tool_call":
            let callId = (body["callId"] as? String) ?? ""
            let name = (body["name"] as? String) ?? ""
            let rawArgs = body["arguments"]
            handleToolCall(callId: callId, name: name, rawArguments: rawArgs)
        case "error":
            let msg = (body["message"] as? String) ?? "Full-duplex voice connection failed."
            duplexLog.error("gemini-live-duplex error: \(msg, privacy: .public)")
            if let pending = pendingStart {
                pendingStart = nil
                pending.resume(throwing: APIError.transport(msg))
            } else {
                onError?(msg)
            }
        default:
            break
        }
    }

    private func handleToolCall(callId: String, name: String, rawArguments: Any?) {
        guard !callId.isEmpty, !name.isEmpty, let session else { return }
        var args: [String: Any] = [:]
        if let dict = rawArguments as? [String: Any] {
            args = dict
        } else if let str = rawArguments as? String,
                  let data = str.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            args = parsed
        }

        let task = Task { @MainActor [weak self] in
            guard let self, self.active else { return }
            if name == "delegate_to_bot" {
                let reqText = (args["request"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard !reqText.isEmpty else {
                    self.sendToolResult(callId: callId, name: name, result: ["error": "request is required"], isError: true)
                    return
                }
                self.onPhaseChange?(.waiting)
                do {
                    var delegation = try await session.delegateGeminiLive(botId: self.botId, request: reqText)
                    let deadline = Date().addingTimeInterval(45)
                    while self.active, (delegation.status == "queued" || delegation.status == "running"), Date() < deadline {
                        try? await Task.sleep(for: .milliseconds(600))
                        guard self.active else { return }
                        if let polled = try? await session.pollGeminiLiveDelegation(id: delegation.id) {
                            delegation = polled
                        }
                    }
                    self.onPhaseChange?(self.isSpeaking ? .speaking : .listening)
                    self.sendToolResult(
                        callId: callId,
                        name: name,
                        result: [
                            "id": delegation.id,
                            "status": delegation.status,
                            "summary": delegation.summary ?? "",
                            "error": delegation.error ?? "",
                        ],
                        isError: delegation.status == "failed"
                    )
                } catch {
                    self.onPhaseChange?(.listening)
                    self.sendToolResult(callId: callId, name: name, result: ["error": error.localizedDescription], isError: true)
                }
            } else if name == "control_voice_session" {
                let action = (args["action"] as? String) ?? ""
                do {
                    let res = try await session.controlGeminiLive(botId: self.botId, action: action)
                    if action == "stop" {
                        self.bargeIn()
                    }
                    self.sendToolResult(callId: callId, name: name, result: ["ok": res.ok, "action": res.action], isError: false)
                } catch {
                    self.sendToolResult(callId: callId, name: name, result: ["error": error.localizedDescription], isError: true)
                }
            }
        }
        delegationTasks.append(task)
    }

    private func sendToolResult(callId: String, name: String, result: [String: Any], isError: Bool) {
        let payload: [String: Any] = ["callId": callId, "name": name, "result": result, "isError": isError]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript(
            "(() => { const p = \(json); window.__atomicDuplex && window.__atomicDuplex.sendToolResult(p.callId, p.name, p.result, p.isError); })();",
            completionHandler: nil
        )
    }
}
