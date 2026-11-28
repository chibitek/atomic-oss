// Full screen for the computer screens: the navigation bar, status bar and
// home indicator step aside so the picture gets the whole window. One button
// in the top bar enters it; a floating button in the same corner leaves it.
import SwiftUI

/// Tells the home screen to put its side shortcuts away while a picture has
/// the whole window.
struct FullScreenKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

struct FullScreenChrome: ViewModifier {
    @Binding var on: Bool

    func body(content: Content) -> some View {
        content
            .toolbar(on ? .hidden : .automatic, for: .navigationBar)
            .statusBarHidden(on)
            .persistentSystemOverlays(on ? .hidden : .automatic)
            .preference(key: FullScreenKey.self, value: on)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { withAnimation(.snappy(duration: 0.2)) { on = true } } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                    }
                    .accessibilityLabel("Full screen")
                    .accessibilityIdentifier("computer-full-screen")
                }
            }
            .overlay(alignment: .topTrailing) {
                if on {
                    GlassButton(systemImage: "arrow.down.right.and.arrow.up.left", size: 40) {
                        withAnimation(.snappy(duration: 0.2)) { on = false }
                    }
                    .glassSheet(cornerRadius: 20)
                    .padding(10)
                    .accessibilityLabel("Exit full screen")
                    .accessibilityIdentifier("computer-exit-full-screen")
                }
            }
    }
}

extension View {
    func fullScreenChrome(_ on: Binding<Bool>) -> some View { modifier(FullScreenChrome(on: on)) }
}
