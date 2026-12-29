import CompanionCore

extension Session {
    /// Chibi on every computer paired with this iPhone, whichever one is on screen.
    func computerChibis(patience: Duration) -> ComputerChibis {
        let names = ComputerNaming.displayNames(for: connections)
        return ComputerChibis(connections.compactMap { connection in
            guard let token = try? Keychain.token(for: connection.id) else { return nil }
            return .init(name: names[connection.id]?.title ?? connection.name, connection: connection, token: token)
        }, patience: patience)
    }
}

extension PhoneLocalTool {
    /// One set per question. Instructions go to a computer once, so a reply can't start a loop.
    @MainActor static func chibis(_ chibis: ComputerChibis, question: String) -> [PhoneLocalTool] {
        guard !chibis.computers.isEmpty else { return [] }
        var sent: Set<String> = []
        return [
            .init(tool: chibis.sendTool, progress: String(localized: "Asking Chibi on your computer")) { arguments in
                let names = chibis.recipients(arguments)
                guard sent.isDisjoint(with: names) else { return "Already sent for this question. Nothing more was sent." }
                sent.formUnion(names)
                let began = ContinuousClock.now
                defer { trace("asked \(names.count) computers s=\((ContinuousClock.now - began).components.seconds)") }
                return await chibis.send(arguments, words: question)
            },
            .init(tool: chibis.checkTool, progress: String(localized: "Checking with Chibi on your computer")) { await chibis.check($0) },
        ]
    }
}
