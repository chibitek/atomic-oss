// Home Screen quick actions: long-press the Atomic icon for a new chat, a
// voice conversation, or dictation. All three run on This iPhone, so none
// of them needs a paired computer.
//
// The items themselves are static (Info.plist `UIApplicationShortcutItems`);
// this file only catches the tap and hands it to the root view.
import Observation
import UIKit

enum HomeQuickAction: String {
    case newChat = "com.chibitek.atomic.quick.newChat"
    case talk = "com.chibitek.atomic.quick.talk"
    case dictate = "com.chibitek.atomic.quick.dictate"
}

@MainActor
@Observable
final class HomeQuickActions {
    static let shared = HomeQuickActions()
    /// The tapped action, until the root view runs it.
    var pending: HomeQuickAction?

    @discardableResult
    func receive(_ item: UIApplicationShortcutItem) -> Bool {
        guard let action = HomeQuickAction(rawValue: item.type) else { return false }
        pending = action
        return true
    }
}

/// SwiftUI has no quick-action hook, so a scene delegate catches both cases:
/// a cold launch (the item arrives with the scene) and a running app.
final class AtomicAppDelegate: NSObject, UIApplicationDelegate {
    /// iOS hands a waiting Bluetooth connection back only to an app that asks for it during launch.
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        MainActor.assumeIsolated { PocketChibiDevices.shared.start() }
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem {
            MainActor.assumeIsolated { _ = HomeQuickActions.shared.receive(item) }
        }
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = AtomicSceneDelegate.self
        return configuration
    }
}

final class AtomicSceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        let handled = MainActor.assumeIsolated { HomeQuickActions.shared.receive(shortcutItem) }
        completionHandler(handled)
    }
}
