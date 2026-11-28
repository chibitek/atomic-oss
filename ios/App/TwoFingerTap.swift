// A two-finger tap on a SwiftUI view, for iOS 17 (SwiftUI has no multi-touch
// tap before iOS 18). The recognizer sits on the window, not in front of the
// view, so the view's own pinch, pan and tap gestures keep every touch; it
// only listens for touches that start inside the view, and reports the
// midpoint of the two fingers in the view's coordinates.
import SwiftUI
import UIKit

extension View {
    func onTwoFingerTap(perform action: @escaping (CGPoint) -> Void) -> some View {
        background(TwoFingerTapCatcher(action: action))
    }
}

private struct TwoFingerTapCatcher: UIViewRepresentable {
    let action: (CGPoint) -> Void

    func makeUIView(context: Context) -> CatcherView {
        let view = CatcherView()
        view.isUserInteractionEnabled = false
        view.action = action
        return view
    }

    func updateUIView(_ view: CatcherView, context: Context) {
        view.action = action
    }

    final class CatcherView: UIView, UIGestureRecognizerDelegate {
        var action: ((CGPoint) -> Void)?
        private lazy var recognizer: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(fired(_:)))
            tap.numberOfTouchesRequired = 2
            tap.cancelsTouchesInView = false
            tap.delaysTouchesBegan = false
            tap.delaysTouchesEnded = false
            tap.delegate = self
            return tap
        }()

        override func willMove(toWindow newWindow: UIWindow?) {
            super.willMove(toWindow: newWindow)
            window?.removeGestureRecognizer(recognizer)
            newWindow?.addGestureRecognizer(recognizer)
        }

        @objc private func fired(_ tap: UITapGestureRecognizer) {
            guard tap.state == .ended else { return }
            action?(tap.location(in: self))
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            bounds.contains(touch.location(in: self))
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
