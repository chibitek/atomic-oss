import CompanionCore
import SwiftUI
import UIKit
import UserNotifications

/// Shows a question from Pocket Chibi that needs the person's OK, over whatever Atomic has on
/// screen. With Atomic in the background, a notification asks them to open it.
@MainActor
final class PocketChibiApproval {
    private static let notification = "pocket-chibi.approval"
    private weak var capabilities: PhoneCapabilities?
    private var request: PhoneToolApproval?
    private weak var shown: UIViewController?

    func ask(_ request: PhoneToolApproval, for capabilities: PhoneCapabilities) {
        self.capabilities = capabilities
        self.request = request
        guard !show() else { return }
        let content = UNMutableNotificationContent()
        content.title = String(localized: "Chibi needs your OK")
        content.body = String(localized: "Open Atomic to allow what you asked Pocket Chibi to do.")
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.notification, content: content, trigger: nil))
    }

    /// Call when Atomic comes on screen. False when there is nothing to show it on.
    @discardableResult
    func show() -> Bool {
        guard let request, let capabilities, shown == nil, UIApplication.shared.applicationState != .background,
              var top = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.rootViewController else { return false }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        let sheet = UIHostingController(rootView: PhoneToolApprovalView(request: request) { [weak capabilities] in capabilities?.decide($0, requestID: request.id) })
        sheet.isModalInPresentation = true
        top.present(sheet, animated: true)
        shown = sheet
        return true
    }

    func close() {
        request = nil
        shown?.dismiss(animated: true)
        shown = nil
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.notification])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.notification])
    }
}
