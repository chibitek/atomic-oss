import Foundation

/// Why a computer could not be reached, in terms a person can act on.
///
/// The distinction that matters is who has to do something: the phone's
/// Tailscale setup (the name never resolved), the computer (nothing answered),
/// or the pairing itself (the computer answered and said no).
public enum ComputerConnectionProblem: Equatable, Sendable {
    case tailscaleNameNotFound
    /// This iPhone's Tailscale is not connected, so no tailnet route can work.
    case phoneTailscaleOff
    /// This iPhone is on the tailnet, but the computer does not answer there.
    case computerUnreachableOnTailnet
    /// The computer's MagicDNS name resolved through public DNS (a DNS filter
    /// or DNS profile outranks Tailscale DNS), so the phone dialed a public
    /// address instead of the 100.x node. Carries the tailnet suffix to forward.
    case tailscaleNameResolvedPublicly(tailnet: String?)
    case localNameNotFound
    case phoneAccessOffOrAsleep
    case needsPairing
    case offline
    case addressNotAllowed
    case notAtomic
    case other(String)

    public var message: String {
        switch self {
        case .tailscaleNameNotFound:
            return "Your iPhone couldn\u{2019}t find this computer on Tailscale. In the Tailscale app, make sure it\u{2019}s connected and Use Tailscale DNS is on."
        case .phoneTailscaleOff:
            return "Tailscale on this iPhone isn\u{2019}t connected. Open the Tailscale app and turn it on (turn on VPN On Demand so it stays on). Atomic reconnects by itself once it is."
        case .computerUnreachableOnTailnet:
            return "Your iPhone is on Tailscale, but your computer isn\u{2019}t answering there. It may be asleep or offline, or Atomic isn\u{2019}t running on it."
        case let .tailscaleNameResolvedPublicly(tailnet):
            let domain = tailnet ?? "your tailnet\u{2019}s .ts.net name"
            return "Your iPhone looked up this computer\u{2019}s Tailscale name with public DNS instead of Tailscale, so it reached the wrong address. A DNS filter or DNS profile on this iPhone (Scout DNS, for example) is overriding Tailscale DNS. In that filter, forward \(domain) to 100.100.100.100, then try again."
        case .localNameNotFound:
            return "Your iPhone couldn\u{2019}t find this computer on this network. Make sure both are on the same Wi-Fi, or connect over Tailscale."
        case .phoneAccessOffOrAsleep:
            return "Atomic\u{2019}s Phone access looks off, or the computer is asleep."
        case .needsPairing:
            return "This iPhone is no longer paired with this computer. Pair it again from Atomic on the computer."
        case .offline:
            return "Your iPhone is offline."
        case .addressNotAllowed:
            return "iOS blocks this address. Use the computer\u{2019}s Tailscale name (ending in .ts.net) instead of its 100.x address."
        case .notAtomic:
            return "Something answered at this address, but it isn\u{2019}t Atomic. Check the address shown in Atomic \u{2192} Settings \u{2192} Phone."
        case let .other(detail):
            return detail
        }
    }

    /// Only a rejected credential sends someone back to pairing; everything
    /// else is worth retrying as it stands.
    public var requiresPairing: Bool { self == .needsPairing }

    /// Classify with what the phone knows about its own Tailscale link.
    /// Only an address-shaped failure on a tailnet route is reinterpreted:
    /// with Tailscale off on the phone, nothing the computer does can help,
    /// and the person has to be told to switch it on.
    /// `nameLookup` is what this phone's resolver returned for the route's
    /// MagicDNS name; a public answer explains an unreachable tailnet route.
    public static func classify(
        _ error: Error,
        route: CompanionEndpoint?,
        phoneTailnet: PhoneTailnetState?,
        nameLookup: TailnetNameLookup? = nil
    ) -> ComputerConnectionProblem {
        let base = classify(error, route: route)
        return refine(base, route: route, phoneTailnet: phoneTailnet, nameLookup: nameLookup)
    }

    public static func classify(
        _ code: URLError.Code,
        route: CompanionEndpoint?,
        phoneTailnet: PhoneTailnetState?,
        nameLookup: TailnetNameLookup? = nil
    ) -> ComputerConnectionProblem {
        refine(classify(code, route: route), route: route, phoneTailnet: phoneTailnet, nameLookup: nameLookup)
    }

    private static func refine(
        _ base: ComputerConnectionProblem,
        route: CompanionEndpoint?,
        phoneTailnet: PhoneTailnetState?,
        nameLookup: TailnetNameLookup?
    ) -> ComputerConnectionProblem {
        guard let route, route.kind == .tailnet, let phoneTailnet else { return base }
        switch (base, phoneTailnet, nameLookup) {
        case (.tailscaleNameNotFound, .disconnected, _), (.phoneAccessOffOrAsleep, .disconnected, _):
            return .phoneTailscaleOff
        // With Tailscale up, MagicDNS should answer with the 100.x node.
        // A public answer means something outranks it, whatever else failed.
        case (.phoneAccessOffOrAsleep, .connected, .publicAddresses?), (.notAtomic, .connected, .publicAddresses?):
            return .tailscaleNameResolvedPublicly(tailnet: TailnetAddress.tailnetSuffix(of: route.host))
        case (.phoneAccessOffOrAsleep, .connected, _):
            return .computerUnreachableOnTailnet
        default:
            return base
        }
    }

    public static func classify(_ error: Error, route: CompanionEndpoint?) -> ComputerConnectionProblem {
        if error is CompanionHealthError { return .notAtomic }
        // The computer answered and categorized the failure. Only its own
        // `connectivity` verdict is read as a route problem.
        if let reported = error as? ComputerReportedError {
            if reported.category == .connectivity {
                let gateway = (502...504).contains(reported.status) || (520...530).contains(reported.status)
                return classify(
                    APIError.status(code: reported.status, message: gateway ? nil : reported.message),
                    route: route
                )
            }
            return .other(reported.localizedDescription)
        }
        if let urlError = error as? URLError {
            return classify(urlError.code, route: route)
        }
        if let apiError = error as? APIError {
            switch apiError {
            case let .status(code, _) where code == 401:
                return .needsPairing
            // A gateway status with no word from Atomic is a proxy or tunnel
            // failing in front of the computer. One carrying Atomic's own
            // message was answered from this side of that gateway: show what
            // it said instead of guessing at Phone access or sleep.
            case let .status(code, nil) where (502...504).contains(code) || (520...530).contains(code):
                return .phoneAccessOffOrAsleep
            default:
                return .other(apiError.localizedDescription)
            }
        }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain {
            return classify(URLError.Code(rawValue: nsError.code), route: route)
        }
        return .other(error.localizedDescription)
    }

    public static func classify(_ code: URLError.Code, route: CompanionEndpoint?) -> ComputerConnectionProblem {
        switch code {
        case .cannotFindHost, .dnsLookupFailed:
            return route?.kind == .tailnet ? .tailscaleNameNotFound : .localNameNotFound
        case .cannotConnectToHost, .timedOut, .networkConnectionLost, .cannotLoadFromNetwork:
            return .phoneAccessOffOrAsleep
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
            return .offline
        case .appTransportSecurityRequiresSecureConnection:
            return .addressNotAllowed
        default:
            return .other(URLError(code).localizedDescription)
        }
    }
}

/// The address answered, but not as Atomic.
public enum CompanionHealthError: Error, LocalizedError, Sendable {
    case notAtomic

    public var errorDescription: String? { ComputerConnectionProblem.notAtomic.message }
}

/// How the phone is reaching the computer, named for a person rather than a
/// transport.
public enum ComputerRouteLabel {
    public static func label(for kind: CompanionEndpointKind) -> String {
        switch kind {
        case .tailnet: return "Tailscale"
        case .lan, .bonjour: return "Home/office network"
        }
    }
}

extension CompanionEndpoint {
    /// The first hop to a tailnet peer can take several seconds: iOS may have
    /// to wake the Tailscale extension, MagicDNS answers through it, and the
    /// first packets travel via a DERP relay until a direct path is agreed.
    /// A LAN address either answers at once or is not there.
    public var healthProbeTimeout: TimeInterval {
        switch kind {
        case .tailnet: return 15
        case .lan, .bonjour: return 4
        }
    }
}

/// What the Computers screen says about the selected computer.
public enum ComputerLinkStatus: Equatable, Sendable {
    case connecting
    case connected(CompanionEndpointKind?)
    case failed(ComputerConnectionProblem)

    public var summary: String {
        switch self {
        case .connecting:
            return "Connecting\u{2026}"
        case let .connected(kind?):
            return "Connected \u{00B7} \(ComputerRouteLabel.label(for: kind))"
        case .connected(nil):
            return "Connected"
        case let .failed(problem):
            return problem.message
        }
    }
}
