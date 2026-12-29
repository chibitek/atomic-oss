// Debug-only memory probe for local models. Off by default.
//
// Compiled only in DEBUG builds, and even there it runs only when Atomic is
// launched with `-atomic-memory-probe` (or the environment variable
// `ATOMIC_MEMORY_PROBE=1`). It only measures and logs: it never changes
// which model the app suggests or loads.
//
// It keeps what the launch-time `DeviceMemoryProbe.measure()` (PR #459)
// cannot: samples over time, memory pressure and memory warnings, and
// whether the increased-memory-limit entitlement is really provisioned.
// Each report runs `LocalModelSizePicker` on the reading and logs one
// `ATOMIC_MEMORY_PROBE {json}` line (subsystem com.chibitek.atomic,
// category LocalModelMemory, and stdout).
//
// Research: docs/specs/ios-local-model-memory/research.md.
#if DEBUG
import CompanionCore
import Foundation
import os
import UIKit

@MainActor
final class MemoryHeadroomProbe {
    static let launchArgument = "-atomic-memory-probe"
    static let environmentKey = "ATOMIC_MEMORY_PROBE"
    static let sampleInterval: TimeInterval = 5
    static let reportInterval: TimeInterval = 60

    static var isEnabled: Bool {
        let info = ProcessInfo.processInfo
        return info.arguments.contains(launchArgument) || info.environment[environmentKey] == "1"
    }

    static let shared = MemoryHeadroomProbe()

    private let log = Logger(subsystem: "com.chibitek.atomic", category: "LocalModelMemory")
    private(set) var reading: LocalMemoryProbeReading
    private var pressureSource: DispatchSourceMemoryPressure?
    private var observers: [NSObjectProtocol] = []
    private var sampleTimer: Timer?
    private var reportTimer: Timer?

    private init() {
        reading = LocalMemoryProbeReading(physicalBytes: Int64(ProcessInfo.processInfo.physicalMemory),
                                          increasedMemoryLimit: Self.increasedMemoryLimitState())
    }

    /// Starts the probe when the debug flag is set. Safe to call repeatedly.
    static func startIfEnabled() {
        guard isEnabled else { return }
        shared.start()
    }

    private func start() {
        guard pressureSource == nil else { return }
        sample()
        report(trigger: "start")

        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
        source.setEventHandler { [weak self, weak source] in
            guard let event = source?.data else { return }
            MainActor.assumeIsolated { self?.notePressure(event) }
        }
        source.activate()
        pressureSource = source

        observers.append(NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.reading.memoryWarnings += 1
                    self.sample()
                    self.report(trigger: "memory_warning")
                }
            })

        sampleTimer = Timer.scheduledTimer(withTimeInterval: Self.sampleInterval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sample() }
        }
        reportTimer = Timer.scheduledTimer(withTimeInterval: Self.reportInterval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.report(trigger: "interval") }
        }
    }

    private func notePressure(_ event: DispatchSource.MemoryPressureEvent) {
        let pressure: LocalMemoryPressure = event.contains(.critical) ? .critical : event.contains(.warning) ? .warning : .normal
        reading.record(pressure: pressure)
        sample()
        report(trigger: "pressure_\(pressure.label)")
    }

    private func sample() {
        reading.record(LocalMemorySample(uptimeSeconds: ProcessInfo.processInfo.systemUptime,
                                         availableBytes: Int64(os_proc_available_memory()),
                                         footprintBytes: DeviceMemoryProbe.footprint().current))
    }

    /// Logs the reading and what the size rule would pick from it now.
    func report(trigger: String) {
        let pick = LocalModelSizePicker.pick(reading: reading, models: DownloadableModel.catalog)
        let line = reading.logLine(trigger: trigger, pick: pick)
        log.notice("\(line, privacy: .public)")
        print(line)
    }

    /// Info.plist marker (set beside the entitlement in project.yml) plus the
    /// embedded provisioning profile, which development and ad hoc builds
    /// carry. App Store and TestFlight builds have no embedded profile, so
    /// they read `unknown`.
    private static func increasedMemoryLimitState() -> LocalIncreasedMemoryLimitState {
        let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
            .flatMap { try? Data(contentsOf: $0) }
        return LocalIncreasedMemoryLimitEvidence.state(
            requested: DeviceMemoryProbe.increasedMemoryLimitRequested(),
            profileGrants: profile.flatMap(LocalIncreasedMemoryLimitEvidence.profileGrants))
    }
}
#endif
