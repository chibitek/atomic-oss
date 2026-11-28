import Foundation
#if canImport(Darwin)
import Darwin
#endif

// What the phone can find out about its own Tailscale link, and how it heals
// a tailnet route after the computer was renamed.
//
// Two failures look identical from inside URLSession: "this iPhone's
// Tailscale is not connected" and "the computer is not answering". iOS
// suspends VPN extensions and drops them across network changes (driving
// from wifi to cellular is the classic case), so the first is common and the
// fix is on the phone, not the computer. Tailscale on iOS holds its 100.x
// address on a `utun` interface while connected, which is enough to tell the
// two apart without any private API.
//
// A rename changes the MagicDNS name (`ct---mac` became `ct-mac`) but never
// the node's 100.x address. The address is kept as a stable identifier, not
// as a route: App Transport Security refuses plain HTTP to 100.64/10, and a
// bearer token must never be sent to a CGNAT address that, with Tailscale
// off, could belong to the mobile carrier. MagicDNS answers reverse lookups
// for tailnet addresses, so the phone asks it for the current name instead.

public enum TailnetAddress {
    /// True for an IPv4 literal inside 100.64.0.0/10, the range Tailscale
    /// assigns its nodes.
    public static func isTailnetIPv4(_ value: String) -> Bool {
        let parts = value.trimmingCharacters(in: .whitespaces).split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        let octets = parts.compactMap { part -> Int? in
            guard !part.isEmpty, part.count <= 3, part.allSatisfy(\.isNumber) else { return nil }
            return Int(part)
        }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        return octets[0] == 100 && (64...127).contains(octets[1])
    }

    /// A cleaned stable identifier, or nil when the value is not a tailnet
    /// IPv4 address.
    public static func cleaned(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              isTailnetIPv4(trimmed)
        else { return nil }
        return trimmed
    }

    /// A MagicDNS name as returned by a reverse lookup, normalized, or nil
    /// when it is not a usable `*.ts.net` machine name.
    public static func magicDNSName(_ value: String?) -> String? {
        guard var name = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return nil }
        while name.hasSuffix(".") { name.removeLast() }
        guard name.count > ".ts.net".count,
              name.hasSuffix(".ts.net"),
              name.utf8.count <= 253,
              name.split(separator: ".").count >= 3,
              name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") })
        else { return nil }
        return name
    }

    /// `tail1234.ts.net` for `user-laptop.tail1234.ts.net`: the domain a DNS
    /// filter has to forward to MagicDNS. Nil when the name is not a tailnet name.
    public static func tailnetSuffix(of host: String) -> String? {
        guard let name = magicDNSName(host) else { return nil }
        return name.split(separator: ".").dropFirst().joined(separator: ".")
    }
}

/// One address on one of this device's network interfaces.
public struct NetworkInterfaceAddress: Equatable, Sendable {
    public let name: String
    public let address: String
    public let isUp: Bool

    public init(name: String, address: String, isUp: Bool) {
        self.name = name
        self.address = address
        self.isUp = isUp
    }
}

/// Whether this device is on a tailnet right now.
public enum PhoneTailnetState: Equatable, Sendable {
    case connected
    case disconnected

    /// Tailscale's network extension owns a `utun` interface holding the
    /// device's 100.64/10 address while it is connected. Other VPNs use
    /// `utun` too, but not with a tailnet address.
    public static func detect(_ interfaces: [NetworkInterfaceAddress]) -> PhoneTailnetState {
        interfaces.contains {
            $0.isUp && $0.name.hasPrefix("utun") && TailnetAddress.isTailnetIPv4($0.address)
        } ? .connected : .disconnected
    }

    /// Read the live interface table.
    public static func current() -> PhoneTailnetState {
        detect(NetworkInterfaceAddress.current())
    }
}

extension NetworkInterfaceAddress {
    /// Every IPv4 address on this device. A syscall, no network traffic.
    public static func current() -> [NetworkInterfaceAddress] {
        #if canImport(Darwin)
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return [] }
        defer { freeifaddrs(head) }
        var out: [NetworkInterfaceAddress] = []
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let entry = cursor {
            defer { cursor = entry.pointee.ifa_next }
            guard let sockaddr = entry.pointee.ifa_addr,
                  sockaddr.pointee.sa_family == UInt8(AF_INET)
            else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let rc = getnameinfo(
                sockaddr, socklen_t(sockaddr.pointee.sa_len),
                &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST
            )
            guard rc == 0 else { continue }
            let flags = Int32(entry.pointee.ifa_flags)
            out.append(NetworkInterfaceAddress(
                name: String(cString: entry.pointee.ifa_name),
                address: String(cString: host),
                isUp: (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0
            ))
        }
        return out
        #else
        return []
        #endif
    }
}

public enum TailnetNameResolver {
    /// Ask the system resolver (MagicDNS, while Tailscale is connected) for
    /// the current name of a tailnet address. Nil on any failure.
    public static func currentName(for address: String) async -> String? {
        guard TailnetAddress.isTailnetIPv4(address) else { return nil }
        return await Task.detached(priority: .utility) { () -> String? in
            #if canImport(Darwin)
            var socket = sockaddr_in()
            socket.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            socket.sin_family = sa_family_t(AF_INET)
            guard inet_pton(AF_INET, address, &socket.sin_addr) == 1 else { return nil }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let rc = withUnsafePointer(to: &socket) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    getnameinfo($0, socklen_t(MemoryLayout<sockaddr_in>.size),
                                &host, socklen_t(host.count), nil, 0, NI_NAMEREQD)
                }
            }
            guard rc == 0 else { return nil }
            return TailnetAddress.magicDNSName(String(cString: host))
            #else
            return nil
            #endif
        }.value
    }
}

extension Connection {
    /// A copy whose tailnet routes use `resolvedName`, the computer's current
    /// MagicDNS name, or nil when nothing changes or the pairing does not
    /// allow tailnet routes. Port, priority and route kind are kept: only the
    /// name moved. The result is still a protected `.ts.net` route, so the
    /// credential policy is unchanged.
    public func healingTailnetRename(to resolvedName: String) -> Connection? {
        guard let name = TailnetAddress.magicDNSName(resolvedName),
              allowsRouteKind(.tailnet)
        else { return nil }

        func renamed(_ endpoint: CompanionEndpoint) -> CompanionEndpoint? {
            guard endpoint.kind == .tailnet, endpoint.host.lowercased() != name else { return nil }
            var components = URLComponents()
            components.scheme = "http"
            components.host = name
            components.port = endpoint.port
            guard let url = components.url?.absoluteString else { return nil }
            return CompanionEndpoint(url: url, kind: .tailnet, priority: endpoint.priority)
        }

        var copy = self
        var changed = false
        if let endpoints {
            var seen = Set<String>()
            copy.endpoints = endpoints.compactMap { endpoint in
                let next = renamed(endpoint) ?? endpoint
                if next != endpoint { changed = true }
                return seen.insert(next.url).inserted ? next : nil
            }
        }
        if let active = activeEndpoint, let next = renamed(active) {
            copy.activeEndpoint = next
            copy.host = next.host
            copy.port = next.port
            changed = true
        } else if activeEndpoint == nil,
                  CompanionEndpoint.inferredDirectKind(host) == .tailnet,
                  host.lowercased() != name {
            copy.host = name
            changed = true
        }
        if let hosts {
            var seen = Set<String>()
            copy.hosts = hosts.map { candidate in
                CompanionEndpoint.inferredDirectKind(candidate) == .tailnet ? name : candidate
            }.filter { seen.insert($0).inserted }
        }
        guard changed else { return nil }
        copy.tailnetHostName = name.split(separator: ".").first.map(String.init) ?? copy.tailnetHostName
        return copy
    }
}

/// What the phone's own resolver says about a computer's MagicDNS name. A
/// DNS filter or DNS profile that outranks Tailscale DNS (Scout DNS does)
/// sends `*.ts.net` to public DNS, which answers with Funnel relays or
/// nothing at all: the name "works" but never reaches the 100.x node.
public enum TailnetNameLookup: Equatable, Sendable {
    /// At least one answer is a tailnet address: MagicDNS is in charge.
    case tailnet
    /// Only addresses outside 100.64/10: public DNS answered instead.
    case publicAddresses
    case unresolved

    public static func classify(_ addresses: [String]) -> TailnetNameLookup {
        if addresses.contains(where: TailnetAddress.isTailnetIPv4) { return .tailnet }
        return addresses.isEmpty ? .unresolved : .publicAddresses
    }

    /// Resolve with the system resolver, the same path URLSession takes.
    public static func resolve(_ name: String) async -> TailnetNameLookup {
        await Task.detached(priority: .utility) { () -> TailnetNameLookup in
            #if canImport(Darwin)
            var hints = addrinfo()
            hints.ai_socktype = SOCK_STREAM
            var head: UnsafeMutablePointer<addrinfo>?
            guard getaddrinfo(name, nil, &hints, &head) == 0, let first = head else { return .unresolved }
            defer { freeaddrinfo(head) }
            var addresses: [String] = []
            var cursor: UnsafeMutablePointer<addrinfo>? = first
            while let entry = cursor {
                defer { cursor = entry.pointee.ai_next }
                guard let address = entry.pointee.ai_addr else { continue }
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(address, entry.pointee.ai_addrlen, &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    addresses.append(String(cString: host))
                }
            }
            return classify(addresses)
            #else
            return .unresolved
            #endif
        }.value
    }

    /// Look up a tailnet route's name; nil for any other route.
    public static func check(_ route: CompanionEndpoint?) async -> TailnetNameLookup? {
        guard let route, route.kind == .tailnet, TailnetAddress.magicDNSName(route.host) != nil else { return nil }
        return await resolve(route.host)
    }
}
