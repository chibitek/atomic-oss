// Selectable text for bot replies.
//
// SwiftUI's `Text` cannot offer drag-to-select inside a bubble that also has a
// `.contextMenu`: the menu takes the long-press, which is why partial selection
// used to live in a separate sheet. A non-editable `UITextView` owns the
// long-press itself, so touch and hold on a word selects it, the system handles
// expand it, and the system Copy / Look Up / Share menu appears. The message
// actions (React, Copy message) are added to that same menu, so nothing the
// bubble menu offered is lost.
//
// Links get the same treatment: tap still opens through the surrounding
// `openURL` handler, and touch and hold shows "Open in browser" and "Copy link".
import SwiftUI
import UIKit

/// One message action to offer in the selection menu.
struct SelectionMenuAction: Identifiable {
    let id: String
    let title: String
    let systemImage: String
    let handler: () -> Void
}

/// Makes inline text selectable, and carries the bubble's actions with it.
struct MarkdownSelection {
    var actions: [SelectionMenuAction] = []
}

/// Where a link points, for the long-press menu.
enum LinkMenuTarget {
    /// A web address; "Open in browser" hands it to the default browser.
    case web
    /// A file on the paired computer or another chat. Opening it stays in app.
    case local

    init(_ url: URL) {
        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https", url.host != nil {
            self = .web
        } else {
            self = .local
        }
    }
}

enum SelectableTextBuilder {
    /// Foundation inline markdown, or the raw string when it does not parse
    /// (a half-typed link mid-stream shows as typed). `markdown: false` keeps
    /// the text exactly as written, for people's own words and room lines.
    static func attributed(
        _ source: String,
        markdown: Bool,
        style: UIFont.TextStyle,
        weight: UIFont.Weight,
        color: UIColor
    ) -> NSAttributedString {
        let base = baseFont(style: style, weight: weight)
        let result = NSMutableAttributedString()
        let plainAttributes: [NSAttributedString.Key: Any] = [.font: base, .foregroundColor: color]

        if markdown,
           let parsed = try? AttributedString(
               markdown: source,
               options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
           ) {
            for run in parsed.runs {
                let text = String(parsed[run.range].characters)
                var attributes = plainAttributes
                let intent = run.inlinePresentationIntent ?? []
                if intent.contains(.code) {
                    attributes[.font] = UIFont.monospacedSystemFont(ofSize: base.pointSize * 0.92, weight: .regular)
                } else if intent.contains(.stronglyEmphasized) || intent.contains(.emphasized) {
                    var traits: UIFontDescriptor.SymbolicTraits = []
                    if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
                    if intent.contains(.emphasized) { traits.insert(.traitItalic) }
                    if let descriptor = base.fontDescriptor.withSymbolicTraits(traits) {
                        attributes[.font] = UIFont(descriptor: descriptor, size: base.pointSize)
                    }
                }
                if intent.contains(.strikethrough) {
                    attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                }
                if let link = run.link {
                    attributes[.link] = link
                }
                result.append(NSAttributedString(string: text, attributes: attributes))
            }
        } else {
            result.append(NSAttributedString(string: source, attributes: plainAttributes))
        }
        linkifyExplicitAddresses(in: result)
        return result
    }

    private static func baseFont(style: UIFont.TextStyle, weight: UIFont.Weight) -> UIFont {
        let size = UIFont.preferredFont(forTextStyle: style).pointSize
        return UIFont.systemFont(ofSize: size, weight: weight)
    }

    /// A pasted `https://…` that the model did not wrap in a markdown link is
    /// still a link to the reader. Only addresses spelled with a scheme count:
    /// a general detector reads `README.md` as a website.
    private static func linkifyExplicitAddresses(in text: NSMutableAttributedString) {
        guard let detector = NSDataDetector.links else { return }
        let whole = NSRange(location: 0, length: text.length)
        let matches = detector.matches(in: text.string, options: [], range: whole)
        for match in matches {
            guard let url = match.url,
                  let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
                  (text.string as NSString).substring(with: match.range).lowercased().hasPrefix(scheme + "://")
            else { continue }
            var alreadyLinked = false
            text.enumerateAttribute(.link, in: match.range) { value, _, stop in
                if value != nil { alreadyLinked = true; stop.pointee = true }
            }
            if !alreadyLinked { text.addAttribute(.link, value: url, range: match.range) }
        }
    }
}

/// Reads the surrounding `openURL` so a tap goes where it always has.
struct SelectableInlineText: View {
    let source: String
    var markdown = true
    var style: UIFont.TextStyle = .body
    var weight: UIFont.Weight = .regular
    var color: UIColor = .label
    var selection: MarkdownSelection?
    @Environment(\.openURL) private var openURL

    var body: some View {
        SelectableTextRepresentable(
            attributed: SelectableTextBuilder.attributed(
                source, markdown: markdown, style: style, weight: weight, color: color
            ),
            actions: selection?.actions ?? [],
            openLink: { openURL($0) }
        )
    }
}

private struct SelectableTextRepresentable: UIViewRepresentable {
    let attributed: NSAttributedString
    let actions: [SelectionMenuAction]
    let openLink: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.linkTextAttributes = [
            .foregroundColor: UIColor.tintColor,
            .underlineStyle: NSUnderlineStyle.single.rawValue,
        ]
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.actions = actions
        context.coordinator.openLink = openLink
        if !view.attributedText.isEqual(to: attributed) {
            view.attributedText = attributed
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let fitted = uiView.sizeThatFits(CGSize(width: width ?? CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
        return CGSize(width: width ?? fitted.width, height: ceil(fitted.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var actions: [SelectionMenuAction] = []
        var openLink: (URL) -> Void = { _ in }

        // Tap: unchanged behaviour, through the surrounding openURL handler.
        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case let .link(url) = textItem.content else { return defaultAction }
            return UIAction { [weak self] _ in self?.openLink(url) }
        }

        // Touch and hold on a link: open in the default browser, or copy it.
        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem, defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            guard case let .link(url) = textItem.content else { return nil }
            var items: [UIMenuElement] = []
            switch LinkMenuTarget(url) {
            case .web:
                items.append(UIAction(title: String(localized: "Open in browser"), image: UIImage(systemName: "safari")) { _ in
                    UIApplication.shared.open(url)
                })
            case .local:
                items.append(UIAction(title: String(localized: "Open"), image: UIImage(systemName: "arrow.up.forward.app")) { [weak self] _ in
                    self?.openLink(url)
                })
            }
            items.append(UIAction(title: String(localized: "Copy link"), image: UIImage(systemName: "link")) { _ in
                UIPasteboard.general.string = url.absoluteString
            })
            return UITextItem.MenuConfiguration(menu: UIMenu(children: items))
        }

        // The system selection menu, plus what the bubble menu used to offer.
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard !actions.isEmpty else { return UIMenu(children: suggestedActions) }
            let extras = actions.map { action in
                UIAction(title: action.title, image: UIImage(systemName: action.systemImage)) { _ in action.handler() }
            }
            return UIMenu(children: suggestedActions + [UIMenu(options: .displayInline, children: extras)])
        }
    }
}

extension NSDataDetector {
    /// Shared, because making one opens files and every message on screen needs it.
    static let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
}
