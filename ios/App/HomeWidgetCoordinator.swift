// Keeping the Home Screen widgets in step with the bots.
//
// The widget extension cannot reach the computer, so the app folds its
// live state into a small snapshot in the App Group and asks WidgetKit to
// redraw — only when pending approvals or bot status actually change. Like
// the Live Activity, this is exact while the app runs; the widget keeps the
// last snapshot (with its time) once the app is suspended.
import Foundation
import Observation
import WidgetKit
import CompanionCore

@MainActor
final class HomeWidgetCoordinator {
    private var debounceTask: Task<Void, Never>?

    func attach(to session: Session) {
        sync(session)
        observe(session)
    }

    private func observe(_ session: Session) {
        withObservationTracking {
            _ = session.state
            _ = session.connection
            _ = session.isPhoneWorkspace
        } onChange: { [weak self, weak session] in
            Task { @MainActor [weak self, weak session] in
                guard let self, let session else { return }
                self.debounceTask?.cancel()
                self.debounceTask = Task { [weak self, weak session] in
                    try? await Task.sleep(for: .milliseconds(600))
                    guard !Task.isCancelled, let self, let session else { return }
                    self.sync(session)
                }
                self.observe(session)
            }
        }
    }

    private func sync(_ session: Session) {
        let snapshot = session.state.homeWidgetSnapshot(paired: session.connection != nil, onPhone: session.isPhoneWorkspace)
        guard HomeWidgetStore.write(snapshot) else { return }
        for kind in HomeWidgetSnapshot.allKinds {
            WidgetCenter.shared.reloadTimelines(ofKind: kind)
        }
    }
}
