// Approval authentication regression check. Atomic Engineering, 2026-10-31.
// swiftc ios/App/BiometricApproval.swift scripts/tests/BiometricApprovalCheck.swift -o /tmp/approval-check && /tmp/approval-check
import LocalAuthentication

final class TestContext: LAContext {
    let available: Bool
    let accepted: Bool
    var evaluated = false
    var invalidated = false
    init(available: Bool, accepted: Bool) { self.available = available; self.accepted = accepted; super.init() }
    override func canEvaluatePolicy(_ policy: LAPolicy, error: NSErrorPointer) -> Bool { available }
    override func evaluatePolicy(_ policy: LAPolicy, localizedReason: String, reply: @escaping (Bool, Error?) -> Void) {
        evaluated = true
        reply(accepted, nil)
    }
    override func invalidate() { invalidated = true }
}

@main struct ApprovalCheck {
    static func main() async {
        for (available, accepted) in [(false, true), (true, false), (true, true)] {
            let context = TestContext(available: available, accepted: accepted)
            let result = await BiometricApproval.authorize(reason: "Test approval", context: context)
            precondition(result == (available && accepted))
            precondition(context.evaluated == available)
            precondition(context.invalidated)
        }
        print("Approval authentication: unavailable, cancelled, successful checks passed")
    }
}
