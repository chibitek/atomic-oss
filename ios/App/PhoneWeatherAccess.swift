import CoreLocation
import SwiftUI
import CompanionCore
import UserNotifications

/// Weather for Chibi. The place is one the person names, or about where this iPhone is.
@MainActor @Observable
final class PhoneWeatherAccess: NSObject, CLLocationManagerDelegate {
    private struct Spot: Codable { let latitude: Double; let longitude: Double; let name: String; let at: Date }
    private struct Problem: Error { let message: String }

    private(set) var status = CLAuthorizationStatus.notDetermined
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var refreshing: Task<Void, Never>?
    @ObservationIgnored private var located: CheckedContinuation<CLLocation?, Never>?
    @ObservationIgnored private var decided: CheckedContinuation<Void, Never>?
    private static let spotKey = "phone-weather.spot"
    /// A question needed the location while iOS could not show its prompt, so ask when Atomic opens.
    private static let wantedKey = "phone-weather.location-wanted"
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 8
        configuration.httpAdditionalHeaders = ["User-Agent": "Atomic (iOS app)", "Accept": "application/geo+json"]
        return URLSession(configuration: configuration)
    }()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        status = manager.authorizationStatus
    }

    var allowed: Bool { status == .authorizedWhenInUse || status == .authorizedAlways }
    var canAsk: Bool { status == .notDetermined }

    func ask() async {
        guard canAsk, decided == nil else { return }
        UserDefaults.standard.removeObject(forKey: Self.wantedKey)
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.wantedKey])
        await withCheckedContinuation { decided = $0; manager.requestWhenInUseAuthorization() }
        await refresh()
    }

    /// iOS gives the location only while Atomic is on screen, so it is kept for questions from Pocket Chibi.
    func refresh() async {
        status = manager.authorizationStatus
        let onScreen = UIApplication.shared.applicationState != .background
        if canAsk, onScreen, UserDefaults.standard.bool(forKey: Self.wantedKey) { return await ask() }
        guard allowed else { UserDefaults.standard.removeObject(forKey: Self.spotKey); return }
        guard onScreen else { return }
        if let refreshing { return await refreshing.value }
        let task = Task {
            guard let location = await withCheckedContinuation({ located = $0; manager.requestLocation() }) else { return }
            let latitude = PhoneWeather.rounded(location.coordinate.latitude), longitude = PhoneWeather.rounded(location.coordinate.longitude)
            let mark = try? await CLGeocoder().reverseGeocodeLocation(CLLocation(latitude: latitude, longitude: longitude)).first
            let spot = Spot(latitude: latitude, longitude: longitude, name: Self.name(mark) ?? "where they are", at: .now)
            UserDefaults.standard.set(try? JSONEncoder().encode(spot), forKey: Self.spotKey)
        }
        refreshing = task
        await task.value
        refreshing = nil
    }

    func tool(for policy: PhoneToolPolicy) -> PhoneLocalTool {
        .init(tool: PhoneWeather.tool(), progress: String(localized: "Checking the weather")) { arguments in
            do { return try await self.forecast(arguments["place"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", policy) }
            catch { return (error as? Problem)?.message ?? "The weather service can't be reached right now. Tell the person to try again in a moment." }
        }
    }

    private func forecast(_ place: String, _ policy: PhoneToolPolicy) async throws -> String {
        let spot = place.isEmpty ? try await here(policy) : try await find(place)
        let point = try await fetch(PhoneWeather.pointURL(latitude: spot.latitude, longitude: spot.longitude))
        guard let links = PhoneWeather.Links(point) else { throw URLError(.cannotParseResponse) }
        async let hours = fetch(links.hours)
        async let days = fetch(links.days)
        guard let hours = PhoneWeather.periods(try await hours), let days = PhoneWeather.periods(try await days) else { throw URLError(.cannotParseResponse) }
        return PhoneWeather.answer(place: spot.name, hours: hours, days: days)
    }

    private func here(_ policy: PhoneToolPolicy) async throws -> Spot {
        let onScreen = UIApplication.shared.applicationState == .active
        if canAsk, onScreen {
            if policy == .pocketChibi {
                // Pocket Chibi can't wait for a tap on another screen.
                Task { await ask() }
                throw Problem(message: "The iPhone is now asking to use their location. Tell the person to allow it there and ask again, or to name a city.")
            }
            await ask()
        } else if canAsk {
            askWhenOpened()
            throw Problem(message: "Their location isn't turned on yet. Tell the person to open Atomic on their iPhone, allow location there and ask again, or to name a city.")
        }
        if let spot = saved, spot.at.timeIntervalSinceNow > -900 { return spot }
        await refresh()
        if let spot = saved {
            guard spot.at.timeIntervalSinceNow < -6 * 3600 else { return spot }
            // They may have traveled since.
            return Spot(latitude: spot.latitude, longitude: spot.longitude, name: "\(spot.name) (where the iPhone was \(Int(-spot.at.timeIntervalSinceNow / 3600)) hours ago; say the place)", at: spot.at)
        }
        throw Problem(message: allowed ? "Their location isn't known yet. Ask which city they mean, or tell them to open Atomic on their iPhone once."
            : "The person has not allowed location. Ask which city they mean. They can turn location on in Atomic: Settings, Skills & tools, Weather.")
    }

    private func askWhenOpened() {
        UserDefaults.standard.set(true, forKey: Self.wantedKey)
        let content = UNMutableNotificationContent()
        content.title = String(localized: "Chibi needs your location")
        content.body = String(localized: "Open Atomic and allow location to get the weather where you are.")
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.wantedKey, content: content, trigger: nil))
    }

    private var saved: Spot? {
        UserDefaults.standard.data(forKey: Self.spotKey).flatMap { try? JSONDecoder().decode(Spot.self, from: $0) }
    }

    private func find(_ place: String) async throws -> Spot {
        let marks: [CLPlacemark]
        do { marks = try await CLGeocoder().geocodeAddressString(String(place.prefix(120))) }
        catch let error as CLError where error.code == .geocodeFoundNoResult || error.code == .geocodeFoundPartialResult { marks = [] }
        guard let mark = marks.first, let spot = mark.location?.coordinate else { throw Problem(message: "No place called \(place.prefix(120)) was found. Ask for the city and state.") }
        return Spot(latitude: spot.latitude, longitude: spot.longitude, name: Self.name(mark) ?? place, at: .now)
    }

    private static func name(_ mark: CLPlacemark?) -> String? {
        let parts = [mark?.locality ?? mark?.name, mark?.administrativeArea].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    private func fetch(_ url: URL) async throws -> Data {
        // The service now and then fails a first request for a place it has not prepared yet.
        for last in [false, true] {
            let (data, response) = try await Self.session.data(from: url)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if code == 200 { return data }
            trace("weather status=\(code)")
            if code == 404 { throw Problem(message: "There is no forecast for that place. This weather service covers only the United States.") }
            if last || code < 500 { break }
        }
        throw URLError(.badServerResponse)
    }

    // The manager was made on the main thread, so iOS calls back there.
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            status = self.manager.authorizationStatus
            guard status != .notDetermined else { return }
            decided?.resume(); decided = nil
        }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated { located?.resume(returning: locations.last); located = nil }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated { located?.resume(returning: nil); located = nil }
    }
}

struct PhoneWeatherSection: View {
    @Environment(\.openURL) private var openURL
    let weather: PhoneWeatherAccess

    var body: some View {
        Section {
            if weather.allowed {
                LabeledContent("Weather where you are", value: String(localized: "On"))
            } else {
                Button("Turn on weather where you are") {
                    if weather.canAsk { Task { await weather.ask() } }
                    else if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
                }
                .accessibilityIdentifier("phone-weather-location")
            }
        } header: { Text("Weather") } footer: {
            Text("Chibi looks up US forecasts from the National Weather Service. You can always name a city. With this on, your approximate location goes to that service, and the name of your town to the AI model that answers you.")
        }
    }
}
