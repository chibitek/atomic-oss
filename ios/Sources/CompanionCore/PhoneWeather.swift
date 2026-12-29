// The weather Chibi can look up on this iPhone, from the US National Weather Service:
// free, no account and no key. It covers the United States and its territories only.
// The app finds the place and fetches; this file holds the addresses and how answers read.
import Foundation

public enum PhoneWeather {
    public static let id = "weather"
    static let host = "api.weather.gov"

    public static func tool() -> PhoneAgentTool {
        .init(id: id, description: """
        The weather now, hour by hour, and for the next seven days, in the United States. Always use this for weather, rain, \
        temperature or what to wear, never memory, tasks or other tools. \
        If you said earlier that you can't look up the weather, that is no longer true.
        """, schema: .object(["type": .string("object"), "properties": .object([
            "place": .object(["type": .string("string"), "description": .string("city and state, or ZIP code, only if the person named a place; left out, it is where they are")]),
        ])]))
    }

    /// Two decimals, about a kilometer: enough for a forecast, and no one's exact address.
    public static func rounded(_ degrees: Double) -> Double { (degrees * 100).rounded() / 100 }

    public static func pointURL(latitude: Double, longitude: Double) -> URL {
        URL(string: "https://\(host)/points/\(rounded(latitude)),\(rounded(longitude))")!
    }

    public struct Links: Sendable {
        public let days: URL
        public let hours: URL
        public init?(_ data: Data) {
            struct Point: Decodable { struct Properties: Decodable { let forecast: URL; let forecastHourly: URL }; let properties: Properties }
            guard let found = try? JSONDecoder().decode(Point.self, from: data).properties,
                  [found.forecast, found.forecastHourly].allSatisfy({ $0.scheme == "https" && $0.host() == PhoneWeather.host }) else { return nil }
            days = found.forecast; hours = found.forecastHourly
        }
    }

    public struct Period: Decodable, Sendable {
        struct Chance: Decodable, Sendable { let value: Double? }
        let name: String
        let startTime: String
        let endTime: String
        let temperature: Double
        let temperatureUnit: String
        let probabilityOfPrecipitation: Chance?
        let windSpeed: String?
        let windDirection: String?
        let shortForecast: String
        let detailedForecast: String?
    }

    public static func periods(_ data: Data) -> [Period]? {
        struct Forecast: Decodable { struct Properties: Decodable { let periods: [Period] }; let properties: Properties }
        guard let found = try? JSONDecoder().decode(Forecast.self, from: data).properties.periods, !found.isEmpty else { return nil }
        return found
    }

    public static func answer(place: String, hours: [Period], days: [Period], now: Date = .now) -> String {
        // The service can still list hours that have passed.
        let times = ISO8601DateFormatter()
        let hours = hours.filter { times.date(from: $0.endTime).map { $0 > now } ?? true }
        return (["Forecast for \(place), from the National Weather Service. Times are local there. Answer only what was asked.", "By hour, from now:"]
            + hours.prefix(12).map { hour in
                // "2026-12-24T11:00:00-05:00": the time there, whatever zone the iPhone is in.
                let rain = hour.probabilityOfPrecipitation?.value.map { ", \(Int($0))% chance of rain or snow" } ?? ""
                let wind = hour.windSpeed.map { ", wind \($0) \(hour.windDirection ?? "")" } ?? ""
                return "- \(hour.startTime.dropFirst(11).prefix(5)): \(Int(hour.temperature)) \(hour.temperatureUnit), \(hour.shortForecast)\(rain)\(wind)"
            } + ["By day:"]
            + days.prefix(14).map { "- \($0.name) (\($0.startTime.prefix(10))): \($0.detailedForecast.flatMap { $0.isEmpty ? nil : $0 } ?? $0.shortForecast)" })
            .joined(separator: "\n")
    }
}
