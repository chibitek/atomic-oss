import LocalAuthentication

/// Face ID (or the device passcode) gating the approve button on approval
/// cards, per docs/specs/remote-approval: the phone's yes must be the
/// person's yes. This is Atomic's own authorization — it never touches
/// Apple's prompts for sudo, installs or 1Password.
enum BiometricApproval {
    /// Unavailable or cancelled authentication never authorizes a response.
    static func authorize(reason: String, context: LAContext = LAContext()) async -> Bool {
        defer { context.invalidate() }
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        return await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
                continuation.resume(returning: ok)
            }
        }
    }
}
