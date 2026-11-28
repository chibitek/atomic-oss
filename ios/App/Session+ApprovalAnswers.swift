import CompanionCore

extension Session {
    @discardableResult
    func answer(chat: Chat, card: OptionCard, choice: String, alwaysAllowPermission: Bool = false) async -> Bool {
        guard let requestId = card.requestId, card.isPending else { return false }
        guard await authorizeAnswer(choice) else { return false }
        // Authenticate before either persisting a grant or sending an answer.
        if alwaysAllowPermission || card.shouldRememberPermission(for: choice),
           !OptionCard.isRefusal(choice), let key = card.allowKey, case let .bot(bot) = chat {
            guard await perform({ try await $0.alwaysAllow(botId: bot.id, key: key, threadId: bot.threadId) }) else { return false }
        }
        return await sendAuthorizedAnswer(threadId: chat.threadId, requestId: requestId,
            choice: choice, isPermission: card.isPermission,
            reviewedSha256: card.skillRequest?.reviewedSha256)
    }

    @discardableResult
    func answer(threadId: String, requestId: String, choice: String,
                isPermission: Bool, reviewedSha256: String? = nil) async -> Bool {
        guard await authorizeAnswer(choice) else { return false }
        return await sendAuthorizedAnswer(threadId: threadId, requestId: requestId,
            choice: choice, isPermission: isPermission, reviewedSha256: reviewedSha256)
    }

    private func authorizeAnswer(_ choice: String) async -> Bool {
        guard let connectionID = connection?.id else { return false }
        if OptionCard.isRefusal(choice) { return true }
        guard await BiometricApproval.authorize(reason: "Confirm your response to this request?") else {
            actionError = "Authentication did not complete. Your response was not sent. Try again to confirm your identity."
            return false
        }
        guard connection?.id == connectionID else {
            actionError = "The connected computer changed. Review the request again."
            return false
        }
        return true
    }

    private func sendAuthorizedAnswer(threadId: String, requestId: String, choice: String,
                                      isPermission: Bool, reviewedSha256: String?) async -> Bool {
        return await perform {
            let behavior = OptionCard.responseBehavior(for: choice, isPermission: isPermission)
            if behavior != "answer" {
                try await $0.respond(threadId: threadId, requestId: requestId, behavior: behavior,
                    reviewedSha256: behavior == "allow" ? reviewedSha256 : nil)
            } else {
                try await $0.respond(threadId: threadId, requestId: requestId, behavior: "answer", message: choice)
            }
        }
    }
}
