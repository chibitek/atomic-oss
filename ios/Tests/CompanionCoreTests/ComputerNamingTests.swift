import Foundation
import XCTest
@testable import CompanionCore

final class ComputerNamingTests: XCTestCase {
    private func tailnetComputer(id: String, machine: String, name: String = "Erick Grau\u{2019}s computer") -> Connection {
        let route = CompanionEndpoint(url: "http://\(machine).tail1234.ts.net:8810", kind: .tailnet, priority: 100)!
        return Connection(id: id, name: name, host: route.host, port: 8810, activeEndpoint: route, endpoints: [route])
    }

    func testSourceNicknameRefreshResetAndPhoneOverride() throws {
        var computer = tailnetComputer(id: "desk", machine: "studio")
        computer.computerName = "Studio"
        let named = try JSONDecoder().decode(CompanionConnectionMetadata.self, from: Data(
            #"{"serverName":"Office","workspaceName":"Office","endpoints":[{"url":"http://studio.tail1234.ts.net:8810","kind":"tailnet","priority":100}]}"#.utf8))
        computer.reconcile(named)
        XCTAssertEqual(computer.displayTitle, "Office")
        computer.customName = "My desk"
        computer.reconcile(named)
        XCTAssertEqual(computer.displayTitle, "My desk")
        let restored = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(computer))
        XCTAssertEqual(restored.workspaceName, "Office")
        computer.customName = nil
        let reset = try JSONDecoder().decode(CompanionConnectionMetadata.self, from: Data(
            #"{"serverName":"Studio","workspaceName":null,"endpoints":[{"url":"http://studio.tail1234.ts.net:8810","kind":"tailnet","priority":100}]}"#.utf8))
        computer.reconcile(reset)
        XCTAssertEqual(computer.displayTitle, "Studio")
    }

    func testTwoComputersWithTheSameOwnerAreToldApartByTheirMachineNames() {
        let names = ComputerNaming.displayNames(for: [
            tailnetComputer(id: "mbp", machine: "ct-user-mbp-m5-max-128gb"),
            tailnetComputer(id: "tony", machine: "user-laptop"),
        ])

        XCTAssertEqual(names["mbp"], ComputerDisplayName(
            title: "ct-user-mbp-m5-max-128gb",
            subtitle: "Erick Grau\u{2019}s computer"
        ))
        XCTAssertEqual(names["tony"], ComputerDisplayName(title: "user-laptop", subtitle: "Erick Grau\u{2019}s computer"))
    }

    func testTheReportedComputerNameLeadsAndATieFallsBackToTheNetworkName() {
        var mbp = tailnetComputer(id: "mbp", machine: "ct-user-mbp-m5-max-128gb")
        mbp.computerName = "MacBook Pro"
        var tony = tailnetComputer(id: "tony", machine: "user-laptop")
        tony.computerName = "MacBook Pro"
        var studio = tailnetComputer(id: "studio", machine: "ct-studio-dev")
        studio.computerName = "Mac Studio"

        let names = ComputerNaming.displayNames(for: [mbp, tony, studio])

        XCTAssertEqual(names["mbp"]?.title, "MacBook Pro (ct-user-mbp-m5-max-128gb)")
        XCTAssertEqual(names["tony"]?.title, "MacBook Pro (user-laptop)")
        XCTAssertEqual(names["studio"]?.title, "Mac Studio")
    }

    func testALocalRenameWinsAndSurvivesARefreshFromTheComputer() {
        var registry = CompanionConnectionRegistry(connections: [
            tailnetComputer(id: "tony", machine: "user-laptop"),
        ])

        registry.rename(id: "tony", to: "  Tony\u{2019}s AI box \n")
        var refreshed = tailnetComputer(id: "tony", machine: "user-laptop")
        refreshed.computerName = "Mac mini"
        registry.upsert(refreshed, makeActive: false)

        XCTAssertEqual(registry.connection(id: "tony")?.displayTitle, "Tony\u{2019}s AI box")
        registry.rename(id: "tony", to: "   ")
        XCTAssertEqual(registry.connection(id: "tony")?.displayTitle, "Mac mini")
    }

    func testALANOnlyComputerFromAnOlderDesktopKeepsItsReportedName() {
        let lan = Connection(id: "lan", name: "Ada\u{2019}s computer", host: "192.168.1.42", port: 8810)
        XCTAssertEqual(
            ComputerNaming.displayNames(for: [lan])["lan"],
            ComputerDisplayName(title: "Ada\u{2019}s computer", subtitle: nil)
        )
    }

    func testMetadataRefreshTeachesAnExistingPairingTheMachineName() throws {
        var saved = tailnetComputer(id: "tony", machine: "user-laptop")
        let metadata = try JSONDecoder().decode(CompanionConnectionMetadata.self, from: Data(#"""
        {"serverName":"Erick Grau's computer","computerName":"Tony's Mac mini","tailnetHostName":"user-laptop",
         "endpoints":[{"url":"http://user-laptop.tail1234.ts.net:8810","kind":"tailnet","priority":100}]}
        """#.utf8))

        saved.reconcile(metadata)

        XCTAssertEqual(saved.computerName, "Tony's Mac mini")
        XCTAssertEqual(saved.tailnetHostName, "user-laptop")
        XCTAssertEqual(saved.displayTitle, "Tony's Mac mini")
    }

    func testPairResponseFromAnOlderSidecarDecodesWithoutMachineNames() throws {
        let response = try JSONDecoder().decode(PairResponse.self, from: Data(
            #"{"token":"t","device":{"id":"d","name":"iPhone","createdAt":1,"lastSeenAt":1},"serverName":"Mac"}"#.utf8
        ))
        XCTAssertNil(response.computerName)
        XCTAssertNil(response.tailnetHostName)
    }

    func testDeviceSymbolAndInitials() {
        XCTAssertEqual(ComputerNaming.symbol(for: "Erick's iPhone"), "iphone")
        XCTAssertEqual(ComputerNaming.symbol(for: "MacBook Pro"), "laptopcomputer")
        XCTAssertEqual(ComputerNaming.symbol(for: "Plex Server"), "server.rack")
        XCTAssertEqual(ComputerNaming.symbol(for: "Studio"), "desktopcomputer")
        XCTAssertEqual(ComputerNaming.initials("Erick Grau"), "EG")
        XCTAssertEqual(ComputerNaming.initials("  ana maria lopez "), "AL")
        XCTAssertEqual(ComputerNaming.initials("Mochii"), "M")
        XCTAssertEqual(ComputerNaming.initials(""), "")
    }
}
