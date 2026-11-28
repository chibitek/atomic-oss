// TestFlight/App Store Connect already aggregate MetricKit's hang-rate and
// hitch-rate payloads at the OS level with zero app code. What that leaves
// unseen is right here, on this exact device, in Console — so this
// subscriber just logs each payload's JSON so a local repro shows up
// alongside the rest of the stream's story instead of only in a report
// that lands days later on Apple's dashboard.
import MetricKit
import OSLog

private let log = Logger(subsystem: "com.chibitek.atomic.companion", category: "metrics")

final class PerformanceMetricsSubscriber: NSObject, MXMetricManagerSubscriber {
    override init() {
        super.init()
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXMetricPayload]) {
        for payload in payloads {
            let json = String(data: payload.jsonRepresentation(), encoding: .utf8) ?? "<undecodable>"
            log.notice("metric payload: \(json, privacy: .public)")
        }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let json = String(data: payload.jsonRepresentation(), encoding: .utf8) ?? "<undecodable>"
            log.notice("diagnostic payload: \(json, privacy: .public)")
        }
    }
}
