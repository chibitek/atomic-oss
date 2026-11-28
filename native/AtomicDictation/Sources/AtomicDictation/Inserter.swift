// Typing a take into the focused app (plan 4.5, DictationCore/Insertion.swift
// for the rules). Accessibility first when the insert can be verified, then
// a paste that saves and restores the whole clipboard. Never AppleScript,
// never fixed sleeps on the happy path, never a password field.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import DictationCore

struct InsertOutcome {
    var method: InsertionMethod?
    /// Exactly what went into the field (with any joining space), and where,
    /// when the Accessibility API reported it: for undo of this chunk.
    var inserted: String?
    var location: Int?
    /// The text is on the clipboard for the person to paste themselves.
    var copiedOnly = false
    var refusal: InsertionRefusal?
}

final class Inserter {
    private var lastInsert: (bundleId: String, at: Date, endedWithNewline: Bool)?

    func focus(bundleId: String?) -> (FocusInfo, AXUIElement?) {
        var info = FocusInfo(bundleId: bundleId, secureInput: IsSecureEventInputEnabled())
        guard AXIsProcessTrusted() else { return (info, nil) }
        let system = AXUIElementCreateSystemWide()
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let element = focused, CFGetTypeID(element) == AXUIElementGetTypeID() else { return (info, nil) }
        let ax = element as! AXUIElement
        info.role = stringAttribute(ax, kAXRoleAttribute)
        info.subrole = stringAttribute(ax, kAXSubroleAttribute)
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(ax, kAXSelectedTextAttribute as CFString, &settable) == .success {
            info.selectedTextSettable = settable.boolValue
        }
        info.valueReadable = stringAttribute(ax, kAXValueAttribute) != nil
        return (info, ax)
    }

    @MainActor
    func insert(_ text: String, bundleId: String?) async -> InsertOutcome {
        let (info, element) = focus(bundleId: bundleId)
        let methods: [InsertionMethod]
        switch InsertionPlanner.plan(info) {
        case .failure(let refusal):
            return InsertOutcome(refusal: refusal)
        case .success(let planned):
            methods = planned
        }
        // Without Accessibility nothing can be typed into another app: leave
        // the text on the clipboard rather than lose it.
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
            copyToClipboard(text)
            return InsertOutcome(copiedOnly: true)
        }
        for method in methods {
            switch method {
            case .accessibility:
                if let element, let landed = insertWithAccessibility(text, element: element) {
                    remember(bundleId, text)
                    return InsertOutcome(method: .accessibility, inserted: landed.text, location: landed.location)
                }
            case .paste:
                let prefix = pastePrefix(bundleId: bundleId, element: element)
                if await paste(prefix + text) {
                    remember(bundleId, text)
                    return InsertOutcome(method: .paste, inserted: prefix + text)
                }
            }
        }
        copyToClipboard(text)
        return InsertOutcome(copiedOnly: true)
    }

    // MARK: - Accessibility

    /// The text actually inserted and its UTF-16 location, or nil when the
    /// insert did not visibly land (the paste runs instead).
    private func insertWithAccessibility(_ text: String, element: AXUIElement) -> (text: String, location: Int?)? {
        let before = stringAttribute(element, kAXValueAttribute)
        let location = selectedRange(element)?.location
        let toInsert = InsertionPlanner.joiningPrefix(previousCharacter: previousCharacter(element, value: before)) + text
        guard AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, toInsert as CFString) == .success else {
            return nil
        }
        let after = stringAttribute(element, kAXValueAttribute)
        guard InsertionPlanner.accessibilityInsertLanded(before: before, after: after, inserted: text) else { return nil }
        return (toInsert, location)
    }

    private func selectedRange(_ element: AXUIElement) -> CFRange? {
        var rangeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &rangeRef) == .success,
              let rangeValue = rangeRef, CFGetTypeID(rangeValue) == AXValueGetTypeID() else { return nil }
        var range = CFRange()
        AXValueGetValue(rangeValue as! AXValue, .cfRange, &range)
        return range
    }

    // MARK: - chunk undo and the caret

    /// The focused field's text, for checking a chunk is still where it went.
    func focusedValue() -> String? {
        guard let element = focus(bundleId: nil).1 else { return nil }
        return stringAttribute(element, kAXValueAttribute)
    }

    /// Delete exactly `length` UTF-16 units at `location` (one chunk), and
    /// check it is gone. False leaves the field untouched.
    func removeRange(location: Int, length: Int) -> Bool {
        guard let element = focus(bundleId: nil).1, let before = stringAttribute(element, kAXValueAttribute) else { return false }
        var range = CFRange(location: location, length: length)
        guard let value = AXValueCreate(.cfRange, &range),
              AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, value) == .success,
              AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, "" as CFString) == .success else { return false }
        let after = stringAttribute(element, kAXValueAttribute) ?? before
        return after.utf16.count == before.utf16.count - length
    }

    /// The app's own Cmd+Z: undoes exactly one paste.
    func postUndo() {
        guard let source = CGEventSource(stateID: .combinedSessionState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_Z), keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_Z), keyDown: false) else { return }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }

    /// Where the caret is on screen (Cocoa coordinates), when the app says.
    func caretRect() -> NSRect? {
        guard let element = focus(bundleId: nil).1, var range = selectedRange(element) else { return nil }
        range.length = max(range.length, 0)
        guard let rangeValue = AXValueCreate(.cfRange, &range) else { return nil }
        var boundsRef: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(element, kAXBoundsForRangeParameterizedAttribute as CFString, rangeValue, &boundsRef) == .success,
              let bounds = boundsRef, CFGetTypeID(bounds) == AXValueGetTypeID() else { return nil }
        var rect = CGRect.zero
        AXValueGetValue(bounds as! AXValue, .cgRect, &rect)
        guard rect.width >= 0, rect.height > 0, let primary = NSScreen.screens.first else { return nil }
        // Accessibility uses a top-left origin on the primary screen
        return NSRect(x: rect.minX, y: primary.frame.maxY - rect.maxY, width: max(rect.width, 1), height: rect.height)
    }

    private func previousCharacter(_ element: AXUIElement, value: String?) -> Character? {
        guard let value, !value.isEmpty else { return nil }
        var rangeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &rangeRef) == .success,
              let rangeValue = rangeRef, CFGetTypeID(rangeValue) == AXValueGetTypeID() else { return value.last }
        var range = CFRange()
        AXValueGetValue(rangeValue as! AXValue, .cfRange, &range)
        let utf16 = Array(value.utf16)
        guard range.location > 0, range.location <= utf16.count else { return nil }
        return String(decoding: [utf16[range.location - 1]], as: UTF16.self).first
    }

    private func pastePrefix(bundleId: String?, element: AXUIElement?) -> String {
        if let element, let value = stringAttribute(element, kAXValueAttribute) {
            return InsertionPlanner.joiningPrefix(previousCharacter: previousCharacter(element, value: value))
        }
        // The field cannot be read: a space only when the last take went to
        // the same app a moment ago, so two takes do not run together.
        guard let last = lastInsert, last.bundleId == bundleId, Date().timeIntervalSince(last.at) < 120, !last.endedWithNewline else { return "" }
        return " "
    }

    private func remember(_ bundleId: String?, _ text: String) {
        guard let bundleId else { return }
        lastInsert = (bundleId, Date(), text.hasSuffix("\n"))
    }

    // MARK: - paste with full clipboard restore

    private static let transientTypes = ["org.nspasteboard.TransientType", "org.nspasteboard.ConcealedType", "org.nspasteboard.AutoGeneratedType"]

    @MainActor
    private func paste(_ text: String) async -> Bool {
        let pasteboard = NSPasteboard.general
        let saved: [[(NSPasteboard.PasteboardType, Data)]] = (pasteboard.pasteboardItems ?? []).map { item in
            item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
        }
        pasteboard.clearContents()
        let item = NSPasteboardItem()
        item.setString(text, forType: .string)
        for type in Self.transientTypes { item.setData(Data(), forType: NSPasteboard.PasteboardType(type)) }
        guard pasteboard.writeObjects([item]) else { return false }
        let ours = pasteboard.changeCount
        await waitForModifiersReleased()
        let posted = postCommandV()
        // Give the target app time to read the clipboard before it is restored.
        try? await Task.sleep(nanoseconds: 350_000_000)
        if ClipboardRestore.shouldRestore(changeCountAfterOurWrite: ours, current: pasteboard.changeCount) {
            pasteboard.clearContents()
            if !saved.isEmpty {
                let items = saved.map { entries -> NSPasteboardItem in
                    let restored = NSPasteboardItem()
                    for (type, data) in entries { restored.setData(data, forType: type) }
                    return restored
                }
                pasteboard.writeObjects(items)
            }
        }
        return posted
    }

    /// The shortcut's own keys may still be down (Control+Option); a Cmd+V
    /// posted now would arrive as Control+Option+Command+V. Wait up to a second.
    private func waitForModifiersReleased() async {
        let held: CGEventFlags = [.maskControl, .maskAlternate, .maskCommand, .maskShift]
        for _ in 0..<50 {
            if CGEventSource.flagsState(.combinedSessionState).intersection(held).isEmpty { return }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    private func postCommandV() -> Bool {
        guard let source = CGEventSource(stateID: .combinedSessionState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: false) else { return false }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        return true
    }

    func copyToClipboard(_ text: String) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }

    private func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value as? String
    }
}
