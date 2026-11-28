// Isolated host for physical-device model tests; never replaces Atomic or reads its data.
import SwiftUI
@main struct ModelTestHost: App {
    var body: some Scene { WindowGroup { Text("Atomic local model verification") } }
}
