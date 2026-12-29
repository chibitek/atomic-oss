import XCTest
@testable import CompanionCore

final class PhoneWeatherTests: XCTestCase {
    func testTheExactLocationIsNotSent() {
        XCTAssertEqual(PhoneWeather.pointURL(latitude: 40.748412, longitude: -73.985699).absoluteString, "https://api.weather.gov/points/40.75,-73.99")
    }

    func testForecastsComeOnlyFromTheWeatherService() {
        let point = { (host: String) in Data(#"{"properties":{"forecast":"https://\#(host)/a","forecastHourly":"https://\#(host)/b"}}"#.utf8) }
        XCTAssertEqual(PhoneWeather.Links(point("api.weather.gov"))?.hours.path(), "/b")
        XCTAssertNil(PhoneWeather.Links(point("example.com")))
    }

    func testTheAnswerGivesHoursAndDays() throws {
        let period = { (name: String, detail: String, chance: String) in
            Data(#"{"properties":{"periods":[{"name":"\#(name)","startTime":"2026-12-24T11:00:00-05:00","endTime":"2026-12-24T12:00:00-05:00","temperature":63,"temperatureUnit":"F","probabilityOfPrecipitation":{"value":\#(chance)},"windSpeed":"23 mph","windDirection":"S","shortForecast":"Rain","detailedForecast":"\#(detail)"}]}}"#.utf8)
        }
        let hours = try XCTUnwrap(PhoneWeather.periods(period("", "", "97")))
        let days = try XCTUnwrap(PhoneWeather.periods(period("Today", "Rain, with a high near 64.", "null")))
        let noon = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-24T17:00:00Z"))
        let answer = PhoneWeather.answer(place: "New York, NY", hours: hours, days: days, now: noon.addingTimeInterval(-60))
        XCTAssertFalse(PhoneWeather.answer(place: "New York, NY", hours: hours, days: days, now: noon).contains("- 11:00"))
        XCTAssertTrue(answer.contains("- 11:00: 63 F, Rain, 97% chance of rain or snow, wind 23 mph S"), answer)
        XCTAssertTrue(answer.contains("- Today (2026-12-24): Rain, with a high near 64."), answer)
        XCTAssertNil(PhoneWeather.periods(Data(#"{"properties":{"periods":[]}}"#.utf8)))
    }
}
