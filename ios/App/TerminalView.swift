// The Computer panel's Terminal, on the phone (docs/computer-terminal.md).
//
// A shell in the bot's Local VM, on its VPS, or on the computer itself when
// its owner turned that on. The computer's Remote access settings decide
// whether this device may open one at all; a refusal says so in its own words.
//
// This is a line console: type a command, send it, read what comes back.
// Colours and cursor moves are dropped (TerminalScreen), so full-screen
// programs are not for here. Leaving the screen closes the shell, and the
// computer closes any it never heard back about after ten minutes.
import SwiftUI
import CompanionCore
import UIKit

struct TerminalView: View {
    let bot: Bot
    /// The computer's own setting for a shell on itself.
    let localEnabled: Bool
    @Environment(Session.self) private var session
    @State private var place: TerminalPlace
    @State private var generation = 0
    @State private var screen = TerminalScreen()
    @State private var status: Status = .opening
    @State private var terminalId: String?
    @State private var command = ""
    /// Keystrokes go one request at a time so they arrive in order.
    @State private var inputQueue: Task<Void, Never>?
    @FocusState private var typing: Bool

    enum Status: Equatable {
        case opening
        case open(String)
        case exited(Int?)
        case failed(String)
    }

    /// Where the shell opens. Nil picks the bot's own computer; This Mac
    /// passes `.local`, so a computer with the shell on itself still off
    /// answers in its own words where to turn it on.
    private let startPlace: TerminalPlace?

    init(bot: Bot, localEnabled: Bool, place: TerminalPlace? = nil) {
        self.bot = bot
        self.localEnabled = localEnabled
        self.startPlace = place
        _place = State(initialValue: place ?? (bot.computer == "cloud" ? .cloud : .vm))
    }

    private var places: [TerminalPlace] {
        localEnabled || startPlace == .local ? [.vm, .cloud, .local] : [.vm, .cloud]
    }

    var body: some View {
        VStack(spacing: 0) {
            if !compact { header.transition(.move(edge: .top).combined(with: .opacity)) }
            output
            inputBar
        }
        .background(Color(red: 0.043, green: 0.059, blue: 0.078))
        .navigationTitle("Terminal")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(compact ? .hidden : .visible, for: .navigationBar)
        .animation(.easeInOut(duration: 0.2), value: compact)
        .task(id: "\(place.rawValue)-\(generation)") { await run() }
    }

    /// While typing into a working shell the keyboard takes half the screen,
    /// so the title, the place picker and the status line step aside and the
    /// output gets their room. They come back when the keyboard goes away, and
    /// stay put whenever the shell has something to say (exited, failed).
    private var compact: Bool {
        guard typing, case .open = status else { return false }
        return true
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Where the shell runs", selection: $place) {
                ForEach(places, id: \.self) { option in
                    Text(Self.title(option)).tag(option)
                }
            }
            .pickerStyle(.segmented)
            HStack(spacing: 8) {
                statusText
                Spacer(minLength: 0)
                switch status {
                case .exited, .failed:
                    Button {
                        generation += 1
                    } label: {
                        Label("Reconnect", systemImage: "arrow.clockwise")
                            .font(.system(size: 13, weight: .medium))
                    }
                default:
                    EmptyView()
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.ultraThinMaterial)
    }

    @ViewBuilder private var statusText: some View {
        switch status {
        case .opening:
            Text("Opening…").font(.footnote).foregroundStyle(.secondary)
        case let .open(label):
            Text(label).font(.footnote).foregroundStyle(.secondary)
        case let .exited(code):
            Text("The shell exited (\(code.map(String.init) ?? "?")).").font(.footnote).foregroundStyle(.secondary)
        case let .failed(message):
            Text(message).font(.footnote).foregroundStyle(.red).accessibilityAddTraits(.isStaticText)
        }
    }

    private var output: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Text(screen.text)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Color.white.opacity(0.9))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                Color.clear.frame(height: 1).id("end")
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: screen.lines.count) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
            .onTapGesture { typing = true }
        }
    }

    private var inputBar: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    key("Ctrl-C", "\u{03}", label: "Interrupt")
                    key("Tab", "\t", label: "Tab")
                    key("Esc", "\u{1B}", label: "Escape")
                    key("↑", "\u{1B}[A", label: "Previous command")
                    key("↓", "\u{1B}[B", label: "Next command")
                    key("Ctrl-D", "\u{04}", label: "End of input")
                    if typing {
                        Button {
                            typing = false
                        } label: {
                            Image(systemName: "keyboard.chevron.compact.down")
                        }
                        .font(.system(size: 13, weight: .medium))
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Hide keyboard")
                    }
                }
            }
            HStack(spacing: 8) {
                TextField("Command", text: $command)
                    .font(.system(size: 15, design: .monospaced))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .focused($typing)
                    .onSubmit { sendLine() }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                Button {
                    sendLine()
                } label: {
                    Image(systemName: "return")
                        .frame(width: 36, height: 36)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel("Send")
            }
        }
        .disabled(terminalId == nil)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.ultraThinMaterial)
    }

    private func key(_ title: String, _ data: String, label: String) -> some View {
        Button(title) { send(data) }
            .font(.system(size: 13, weight: .medium, design: .monospaced))
            .buttonStyle(.bordered)
            .accessibilityLabel(Text(LocalizedStringKey(label)))
    }

    private func sendLine() {
        send(command + "\r")
        command = ""
        typing = true
    }

    private func send(_ data: String) {
        guard let id = terminalId else { return }
        let previous = inputQueue
        inputQueue = Task {
            await previous?.value
            do {
                try await session.remote { try await $0.terminalInput(id: id, data: data) }
            } catch {
                status = .failed(error.localizedDescription)
            }
        }
    }

    /// One shell for as long as this place and generation are on screen.
    @MainActor
    private func run() async {
        screen = TerminalScreen()
        status = .opening
        terminalId = nil
        let size = Self.size()
        let opened: TerminalOpened
        do {
            opened = try await session.remote {
                try await $0.openTerminal(botId: bot.id, place: place, threadId: bot.threadId, cols: size.cols, rows: size.rows)
            }
        } catch {
            if !Task.isCancelled { status = .failed(error.localizedDescription) }
            return
        }
        terminalId = opened.id
        status = .open(opened.label)
        defer {
            terminalId = nil
            // The view's task is cancelled when the place changes or the
            // screen goes away; the close outlives it.
            Task { try? await session.remote { try await $0.closeTerminal(id: opened.id) } }
        }
        do {
            for try await event in try await session.remote({ try $0.terminalEvents(id: opened.id) }) {
                switch event {
                case let .output(data):
                    screen.write(data)
                case let .exit(code):
                    status = .exited(code)
                    return
                }
            }
            if !Task.isCancelled, case .open = status { status = .failed(String(localized: "The connection to the computer ended.")) }
        } catch {
            if !Task.isCancelled { status = .failed(error.localizedDescription) }
        }
    }

    /// A shell sized to the phone's width in the 12-point font above, so
    /// `ls` and friends lay out columns that fit. Set once at open.
    private static func size() -> (cols: Int, rows: Int) {
        let bounds = UIScreen.main.bounds
        let charWidth = UIFont.monospacedSystemFont(ofSize: 12, weight: .regular).pointSize * 0.6
        return (max(40, Int((bounds.width - 20) / charWidth)), max(20, Int(bounds.height / 16)))
    }

    static func title(_ place: TerminalPlace) -> LocalizedStringKey {
        switch place {
        case .vm: "Local VM"
        case .cloud: "VPS"
        case .local: "This computer"
        }
    }
}
