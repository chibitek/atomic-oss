// Custom instructions for This iPhone: what the model should know about the
// person and how it should answer, sent with every cloud chat on the phone.
// Stored on this iPhone only.
import CompanionCore
import SwiftUI

struct PhonePersonalizationView: View {
    @AppStorage(PrefKey.phoneAboutMe) private var aboutMe = ""
    @AppStorage(PrefKey.phoneResponseStyle) private var responseStyle = ""

    var body: some View {
        Form {
            Section {
                editor($aboutMe, id: "phone-about-me")
            } header: {
                Text("What should Atomic know about you?")
            } footer: {
                Text("For example your name, your work, and what you use Atomic for.")
            }
            Section {
                editor($responseStyle, id: "phone-response-style")
            } header: {
                Text("How should Atomic respond?")
            } footer: {
                Text("For example short answers, bullet points, or a formal tone. Applies to chats with a provider account on this iPhone, and stays on this iPhone.")
            }
        }
        .navigationTitle("Personalization")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func editor(_ text: Binding<String>, id: String) -> some View {
        VStack(alignment: .trailing, spacing: 4) {
            TextEditor(text: text)
                .frame(minHeight: 120)
                .accessibilityIdentifier(id)
                .onChange(of: text.wrappedValue) { _, value in
                    if value.count > PhoneChatInstructions.personalLimit {
                        text.wrappedValue = String(value.prefix(PhoneChatInstructions.personalLimit))
                    }
                }
            Text("\(text.wrappedValue.count)/\(PhoneChatInstructions.personalLimit)")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}
