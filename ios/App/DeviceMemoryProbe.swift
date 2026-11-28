// Reads the process's real memory numbers. Used at launch to size local
// models from what this device actually allows, and around each local-model
// turn for the benchmark log. Read-only; nothing here allocates on purpose.
import Foundation
import CompanionCore
import os

enum DeviceMemoryProbe {
    private static let log = Logger(subsystem: "com.chibitek.atomic", category: "LocalModelMemory")

    /// Current and peak `phys_footprint`, the number jetsam enforces.
    static func footprint() -> (current: Int64, peak: Int64) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return (0, 0) }
        return (Int64(info.phys_footprint), Int64(info.ledger_phys_footprint_peak))
    }

    /// Whether this build was configured with the increased-memory-limit
    /// entitlement (project.yml sets the entitlement and this Info.plist
    /// marker together). iOS has no public API to read the signed
    /// entitlement back, so nil means the marker is absent, not "no".
    static func increasedMemoryLimitRequested() -> Bool? {
        Bundle.main.object(forInfoDictionaryKey: "AtomicIncreasedMemoryLimitRequested") as? Bool
    }

    /// Measures the usable process memory now and logs it once.
    static func measure() -> LocalMemoryBudget {
        let budget = LocalMemoryBudget(
            availableBytes: Int64(os_proc_available_memory()),
            footprintBytes: footprint().current,
            physicalBytes: Int64(ProcessInfo.processInfo.physicalMemory),
            increasedMemoryLimitRequested: increasedMemoryLimitRequested())
        log.notice("\(budget.logLine, privacy: .public)")
        print(budget.logLine)
        return budget
    }
}
