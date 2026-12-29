// App entry, and the one place that decides when the event stream lives.
//
// A phone is not a desktop: the stream is torn down the moment the app
// leaves the screen's short background grace period, because iOS is going to
// suspend it anyway and doing it deliberately means the cursor is written
// down at a known point. Coming back asks the harness what was missed rather
// than asking for everything.
import SwiftUI
import CompanionCore
import UserNotifications

@main
struct CompanionApp: App {
    @UIApplicationDelegateAdaptor(AtomicAppDelegate.self) private var appDelegate
    @AppStorage(PrefKey.appearance) private var appearance = AppAppearance.light.rawValue
    @State private var session: Session
    @State private var stikiAccount = StikiAccount.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var liveActivities = LiveActivityCoordinator()
    @State private var homeWidgets = HomeWidgetCoordinator()
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    /// Registers itself with MXMetricManager on construction; kept alive for
    /// the app's lifetime so hang/hitch payloads keep landing in Console.
    private let performanceMetrics = PerformanceMetricsSubscriber()

    init() {
        let session = Session()
        _session = State(initialValue: session)
        // Pocket Chibi also works when iOS launches Atomic in the background, with no window.
        PocketChibiDevices.shared.attach(session)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .preferredColorScheme(AppAppearance.saved(appearance).colorScheme)
                .modifier(WhatsNewPresentation())
                .environment(session)
                .environment(stikiAccount)
                // One modifier is the whole language seam. SwiftUI resolves a
                // `LocalizedStringKey` against the environment's locale, so
                // every `Text("…")`, `Button("…")`, `Section("…")` and
                // `navigationTitle("…")` already in the app — including the
                // ones inside sheets and pushed screens — follows this line
                // without a call site changing. Following the system means
                // leaving it on the phone's own locale, which is what an app
                // with no language setting would use anyway.
                .environment(\.locale, AppLanguage.resolved(language).locale ?? .autoupdatingCurrent)
                // A navigation title is drawn by UIKit, which reads its string
                // once and does not re-read it when the environment changes —
                // so the body would switch language while the title above it
                // stayed behind. Re-identifying the tree on the chosen language
                // rebuilds that chrome. It costs the navigation stack and any
                // view state below, which is the right trade for something a
                // person changes deliberately and almost never. `session` lives
                // on the App, not here, so the connection survives.
                .id(language)
                .onAppear {
                    OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                    session.connect()
                    liveActivities.attach(to: session)
                    homeWidgets.attach(to: session)
                    Task { await stikiAccount.load() }
                }
                .onOpenURL { url in
                    // Chibitek sign-in comes back inside ASWebAuthenticationSession.
                    // A stray chibi://auth/callback opened from elsewhere is ignored,
                    // never treated as a pairing link.
                    if StikiCallback.isCallbackLink(url) { return }
                    // Home Screen widget taps open the matching chat through
                    // the same path a tapped notification takes.
                    if HomeWidgetLink.isWidgetLink(url) {
                        if let target = HomeWidgetLink.target(from: url) {
                            Task { await session.openNotification(target) }
                        }
                    } else if !session.receiveTeamRoomJoinURL(url) {
                        session.receivePairingURL(url)
                    }
                }
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .active:
                        PocketChibiDevices.shared.setForeground(true)
                        OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                        session.connect()
                        PhoneTimerCenter.shared.opened()
                        Task { await session.refreshNotificationAuthorization() }
                        Task { await stikiAccount.load() }
                        Task { await session.phoneCapabilities.weather.refresh() }
                    case .background:
                        PocketChibiDevices.shared.setForeground(false)
                        session.linger()
                    case .inactive: break
                    @unknown default: break
                    }
                }
                // Signing in adds the Chibitek-hosted account; signing out
                // or switching organization takes its threads away with it.
                .onChange(of: stikiAccount.hostedAccount?.scope) { _, _ in session.reloadPhoneAccount() }
        }
        .defaultSize(CompanionLayout.defaultWindowSize)
    }
}

struct ConnectedWorkspaceView: View {
    @Environment(Session.self) private var session
    /// "Dictate with Atomic" (Action Button, Shortcuts, Siri) opens this.
    @AppStorage("companion.onboarding.welcomeSeen") private var hasSeenWelcome = false
    @AppStorage("companion.onboarding.notificationsSeen") private var hasSeenNotificationPrompt = false
    @AppStorage(PrimaryBotIntro.seenKey) private var hasSeenPrimaryBotIntro = false
    @AppStorage(CompanionOnboardingPreferences.pendingNotificationOnboardingKey)
    private var notificationOnboardingPending = false
    var body: some View {
        Group {
            switch route {
            case .welcome:
                CompanionWelcomeView(
                    onConnect: startPairing,
                    onSkip: {
                        hasSeenWelcome = true
                        session.endPairing()
                    }
                )
            case .pairing:
                PairingView {
                    hasSeenWelcome = true
                    session.endPairing()
                }
                .onAppear {
                    hasSeenWelcome = true
                    session.beginPairing()
                }
            case .unpairedHome:
                UnpairedHomeView(onConnect: startPairing)
            case .notificationPrompt:
                NotificationOnboardingView {
                    hasSeenNotificationPrompt = true
                    notificationOnboardingPending = false
                    session.endPairing()
                }
                .onAppear { hasSeenWelcome = true }
            case .chats:
                ChatListView()
                    .onAppear {
                        hasSeenWelcome = true
                        // This is either an existing pairing or a new pairing
                        // which needed no notification education. Do not let
                        // a later voluntary unpair reopen Pairing by itself.
                        session.endPairing()
                        reconcileNotificationOnboarding()
                    }
            case .revoked:
                UnpairedView(
                    onPairAgain: {
                        session.signOut()
                        startPairing()
                    },
                    onChooseAnother: session.connections.first(where: {
                        $0.id != session.connection?.id
                    }).map { computer in
                        { session.switchComputer(to: computer.id) }
                    }
                )
            }
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        // The one engines-and-billing notice, over whatever is on screen.
        .overlay(alignment: .top) {
            if route == .chats, let episode = session.state.payPerUseNotice {
                PayPerUseNoticeView(episode: episode)
                    .id(episode.id)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: session.state.payPerUseNotice?.id)
        // Once on this phone: Chibi is the Primary Bot. Never over the
        // billing notice, which matters more in the moment.
        .overlay(alignment: .bottom) {
            if route == .chats, session.state.payPerUseNotice == nil, !hasSeenPrimaryBotIntro {
                PrimaryBotIntroView { hasSeenPrimaryBotIntro = true }
                    .padding(.bottom, 12)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: hasSeenPrimaryBotIntro)
        // Once per person: copy memories into Nexus, after a sign-in check.
        // Never over the billing notice or the Primary Bot intro.
        .overlay(alignment: .bottom) {
            if route == .chats, session.state.payPerUseNotice == nil, hasSeenPrimaryBotIntro {
                NexusImportOfferView()
                    .padding(.bottom, 12)
            }
        }
        .onChange(of: session.pairingInvite) { _, invite in
            guard invite != nil else { return }
            hasSeenWelcome = true
            session.beginPairing()
        }
        .onAppear { reconcileNotificationOnboarding() }
        .onChange(of: session.notificationAuthorizationResolved) { _, _ in
            reconcileNotificationOnboarding()
        }
        .onChange(of: session.notificationAuthorization) { _, _ in
            reconcileNotificationOnboarding()
        }
        .onChange(of: notificationOnboardingPending) { _, isPending in
            if isPending { reconcileNotificationOnboarding() }
        }
    }

    private var route: CompanionOnboardingRoute {
        let pairingState: CompanionPairingState
        if session.status == .unauthorized {
            pairingState = .revoked
        } else if session.connection != nil {
            pairingState = .paired
        } else {
            pairingState = .unpaired
        }
        return CompanionOnboardingRouter.route(for: .init(
            pairingState: pairingState,
            hasSeenWelcome: hasSeenWelcome,
            pairingRequested: session.pairingRequested,
            hasPendingPairingInvite: session.pairingInvite != nil,
            notificationOnboardingPending: notificationOnboardingPending,
            hasSeenNotificationPrompt: hasSeenNotificationPrompt,
            notificationAuthorization: notificationAuthorizationState
        ))
    }

    private var notificationAuthorizationState: CompanionNotificationAuthorizationState {
        #if DEBUG
        // Store-preview runs are deterministic screenshot fixtures, not a
        // first pairing, and must keep landing on the requested chat surface.
        if ProcessInfo.processInfo.arguments.contains("-store-preview") { return .determined }
        #endif
        guard session.notificationAuthorizationResolved else { return .unresolved }
        return session.notificationAuthorization == .notDetermined ? .notDetermined : .determined
    }

    private func reconcileNotificationOnboarding() {
        notificationOnboardingPending = CompanionNotificationOnboardingPolicy.shouldKeepPending(
            isPending: notificationOnboardingPending,
            hasCompletedStep: hasSeenNotificationPrompt,
            authorization: notificationAuthorizationState
        )
    }

    private func startPairing() {
        hasSeenWelcome = true
        session.beginPairing()
    }
}

/// The token stopped working. Almost always because someone revoked this
/// phone on the computer — which is exactly what that button is for, so the
/// honest thing is to say so and offer to pair again.
struct UnpairedView: View {
    let onPairAgain: () -> Void
    let onChooseAnother: (() -> Void)?

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("This device was unpaired", systemImage: "lock.slash")
            } description: {
                Text("The connection was removed on your computer. Pair again to keep using your chats here.")
            } actions: {
                Button("Pair again", action: onPairAgain)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                if let onChooseAnother {
                    Button("Use another computer", action: onChooseAnother)
                        .buttonStyle(.bordered)
                        .controlSize(.large)
                }
            }
        }
    }
}
