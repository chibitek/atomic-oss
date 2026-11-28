// The global shortcut. A chord uses Carbon's RegisterEventHotKey, which
// needs no permission. Holding Right Option uses a listen-only event tap,
// which needs Input Monitoring and is only set up when the person chose it.
// Esc is registered as a hotkey only while a take is running, to cancel it.
import AppKit
import Carbon.HIToolbox
import DictationCore

final class Hotkeys {
    enum Event {
        case down
        case up
        case escape
        /// Cmd+Z while chunks of this session can be undone.
        case undo
    }

    enum RegistrationError: Error, Equatable {
        /// Another app already registered this chord.
        case taken
        /// The event tap could not be created: Input Monitoring is not allowed.
        case inputMonitoringDenied
        case failed(Int32)
    }

    private let handler: (Event) -> Void
    private var chordRef: EventHotKeyRef?
    private var escapeRef: EventHotKeyRef?
    private var undoRef: EventHotKeyRef?
    private var eventHandler: EventHandlerRef?
    private var tap: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var rightOptionDown = false
    private static let chordId: UInt32 = 1
    private static let escapeId: UInt32 = 2
    private static let undoId: UInt32 = 3
    private static let signature: OSType = 0x4154_4443 // "ATDC"

    init(handler: @escaping (Event) -> Void) {
        self.handler = handler
        installCarbonHandler()
    }

    deinit {
        unregister()
        if let eventHandler { RemoveEventHandler(eventHandler) }
    }

    func register(_ spec: HotkeySpec) -> RegistrationError? {
        unregister()
        switch spec.kind {
        case .chord:
            guard let keyCode = spec.keyCode else { return .failed(-1) }
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: Self.signature, id: Self.chordId)
            let status = RegisterEventHotKey(keyCode, spec.carbonModifiers, id, GetEventDispatcherTarget(), 0, &ref)
            if status == eventHotKeyExistsErr { return .taken }
            if status != noErr { return .failed(status) }
            chordRef = ref
            return nil
        case .rightOption:
            return installTap()
        }
    }

    /// Let go of just the chord (HotkeyPassThrough), keeping Esc and Cmd+Z as they are.
    func releaseChord() {
        if let chordRef { UnregisterEventHotKey(chordRef) }
        chordRef = nil
    }

    /// Take the chord back after releaseChord().
    func holdChord(_ spec: HotkeySpec) -> RegistrationError? {
        guard spec.kind == .chord, let keyCode = spec.keyCode else { return .failed(-1) }
        releaseChord()
        var ref: EventHotKeyRef?
        let id = EventHotKeyID(signature: Self.signature, id: Self.chordId)
        let status = RegisterEventHotKey(keyCode, spec.carbonModifiers, id, GetEventDispatcherTarget(), 0, &ref)
        if status == eventHotKeyExistsErr { return .taken }
        if status != noErr { return .failed(status) }
        chordRef = ref
        return nil
    }

    func unregister() {
        if let chordRef { UnregisterEventHotKey(chordRef) }
        chordRef = nil
        setEscapeEnabled(false)
        setUndoEnabled(false)
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        if let tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, .commonModes) }
        tap = nil
        tapSource = nil
        rightOptionDown = false
    }

    func setEscapeEnabled(_ enabled: Bool) {
        if enabled, escapeRef == nil {
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: Self.signature, id: Self.escapeId)
            if RegisterEventHotKey(HotkeySpec.escapeKeyCode, 0, id, GetEventDispatcherTarget(), 0, &ref) == noErr { escapeRef = ref }
        } else if !enabled, let escapeRef {
            UnregisterEventHotKey(escapeRef)
            self.escapeRef = nil
        }
    }

    /// Cmd+Z is the session's own while it lasts (and briefly after), so it
    /// removes the last dictated chunk; Controller forwards it otherwise.
    func setUndoEnabled(_ enabled: Bool) {
        if enabled, undoRef == nil {
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: Self.signature, id: Self.undoId)
            if RegisterEventHotKey(UInt32(kVK_ANSI_Z), UInt32(cmdKey), id, GetEventDispatcherTarget(), 0, &ref) == noErr { undoRef = ref }
        } else if !enabled, let undoRef {
            UnregisterEventHotKey(undoRef)
            self.undoRef = nil
        }
    }

    var undoEnabled: Bool { undoRef != nil }

    private func installCarbonHandler() {
        var types = [
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
        ]
        let context = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetEventDispatcherTarget(), { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            let hotkeys = Unmanaged<Hotkeys>.fromOpaque(context).takeUnretainedValue()
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                              MemoryLayout<EventHotKeyID>.size, nil, &id)
            let pressed = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            if id.id == Hotkeys.escapeId {
                if pressed { hotkeys.handler(.escape) }
            } else if id.id == Hotkeys.undoId {
                if pressed { hotkeys.handler(.undo) }
            } else if id.id == Hotkeys.chordId {
                hotkeys.handler(pressed ? .down : .up)
            }
            return noErr
        }, types.count, &types, context, &eventHandler)
    }

    private func installTap() -> RegistrationError? {
        guard CGPreflightListenEventAccess() else { return .inputMonitoringDenied }
        let mask = CGEventMask(1 << CGEventType.flagsChanged.rawValue)
        let context = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                          eventsOfInterest: mask, callback: { _, type, event, context in
            guard let context else { return Unmanaged.passUnretained(event) }
            let hotkeys = Unmanaged<Hotkeys>.fromOpaque(context).takeUnretainedValue()
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                if let tap = hotkeys.tap { CGEvent.tapEnable(tap: tap, enable: true) }
                return Unmanaged.passUnretained(event)
            }
            let keyCode = UInt16(event.getIntegerValueField(.keyboardEventKeycode))
            guard keyCode == HotkeySpec.rightOptionKeyCode else { return Unmanaged.passUnretained(event) }
            let down = event.flags.contains(.maskAlternate)
            if down != hotkeys.rightOptionDown {
                hotkeys.rightOptionDown = down
                DispatchQueue.main.async { hotkeys.handler(down ? .down : .up) }
            }
            return Unmanaged.passUnretained(event)
        }, userInfo: context) else { return .inputMonitoringDenied }
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
        tapSource = source
        return nil
    }
}
