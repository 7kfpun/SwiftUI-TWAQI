//
//  StationParsingPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to StationParsingTests (PDD): the station parser
//  must survive any shape the API sends (micro-sensor stations, odd types) and
//  recover well-formed payloads exactly.
//

import XCTest
@testable import Taiwan_Air

final class StationParsingPropertyTests: XCTestCase {
    /// A JSON-ish value of any type.
    private func junk(_ rng: inout SplitMix64, depth: Int = 0) -> Any {
        switch Gen.int(0...(depth > 1 ? 5 : 7), &rng) {
        case 0: return Gen.int(-5...200_000, &rng)
        case 1: return Gen.double(-200...200, &rng)
        case 2: return Gen.string(&rng)
        case 3: return NSNull()
        case 4: return Gen.bool(&rng)
        case 5: return ""
        case 6: return [String: Any](uniqueKeysWithValues: ["zh", "en", "th", "county", "township"].map { ($0, junk(&rng, depth: depth + 1)) })
        default: return [junk(&rng, depth: depth + 1)]
        }
    }

    private let keys = ["id", "countryId", "country_id", "countryCode", "country_code", "code", "name", "address", "area",
                        "additional_info", "lat", "lon", "image_url", "station_type"]

    /// Any mixture of present, missing and wrongly typed fields still builds a station: no crash, never a blank name to show, no empty image URL.
    func testNeverCrashesAndAlwaysHasSomethingToShow() {
        forAll("junk", { rng -> [String: Any] in
            var json: [String: Any] = [:]
            for key in self.keys where Gen.int(0...2, &rng) != 0 { json[key] = self.junk(&rng) }
            return json
        }, holds: { json in
            let station = Station.make(from: json)
            return !station.displayName.isEmpty && station.imageUrl != "" && station.lat.isFinite && station.lon.isFinite
        })
    }

    /// A well-formed payload comes back field for field, in either key casing; empty text becomes absent, not "".
    func testWellFormedPayloadIsRecoveredExactly() {
        forAll("well formed", { rng in
            (Gen.int(1...100_000, &rng), Gen.int(1...9, &rng), Gen.double(21...26, &rng), Gen.double(119...123, &rng),
             Gen.string(maxLength: 8, &rng), Gen.string(maxLength: 8, &rng), Gen.bool(&rng))
        }, holds: { id, country, lat, lon, zh, image, camel in
            let json: [String: Any] = [
                "id": id, camel ? "countryId" : "country_id": country, "code": zh, "lat": lat, "lon": lon,
                "name": ["zh": zh, "en": "E\(zh)"], "image_url": image,
            ]
            let station = Station.make(from: json)
            return station.id == id && station.countryId == country && station.lat == lat && station.lon == lon
                && station.nameLocal == zh && station.name == "E\(zh)"
                && station.imageUrl == (image.isEmpty ? nil : image)
        })
    }

    /// The typed readers only accept numbers as numbers and text as text: strings are not numbers, numbers are not text.
    func testTypedReadersNeverCrossTypes() {
        forAll("readers", { (Gen.int(-1000...1000, &$0), Gen.string(&$0)) }, holds: { number, text in
            let json: [String: Any] = ["n": number, "s": text]
            return json.int("n") == number && json.double("n") == Double(number) && json.string("n") == nil
                && json.string("s") == text && json.int("s") == nil && json.double("s") == nil
        })
    }

    /// Only a 2xx JSON response is JSON, with any charset suffix; any other body is not a success object.
    func testNetworkHelpers() {
        forAll("helpers", { (Gen.element([199, 200, 204, 299, 300, 404, 500], &$0), Gen.element(["application/json", "application/json; charset=utf-8", "text/html", "APPLICATION/JSON", nil], &$0)) }, holds: { status, type in
            let response = HTTPURLResponse(url: URL(string: "https://example.invalid")!, statusCode: status, httpVersion: nil,
                                           headerFields: type.map { ["Content-Type": $0] })!
            return APIManager.isJSON(response) == ((200..<300).contains(status) && type?.lowercased().hasPrefix("application/json") == true)
        })
        forAll("success", { Gen.string(&$0) }, holds: { text in
            APIManager.successObject(Data(text.utf8)) == nil
        })
    }
}
