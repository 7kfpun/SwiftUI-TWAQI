//
//  ForecastTabOrderingPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to ForecastTabOrderingTests (PDD): the order and
//  pins of the Forecast tab's areas, for any feed, reader and favourites.
//

import XCTest
@testable import Taiwan_Air

final class ForecastTabOrderingPropertyTests: XCTestCase {
    private let today = AqiForecastPropertyTests.today

    private struct Input: CustomStringConvertible {
        let rows: [AqiForecast]
        let reader: String?
        let favourites: [String?]
        var description: String { "rows=\(rows.map { "\($0.area)@\($0.forecastDate)" }) reader=\(String(describing: reader)) favourites=\(favourites)" }
    }

    private static let areas = ForecastTabOrdering.regionOrder + ["東沙"]

    private func input(_ rng: inout SplitMix64) -> Input {
        let reader: String? = Gen.int(0...3, &rng) == 0 ? nil : Gen.element(Self.areas, &rng)
        let favourites = Gen.array(count: 0...5, &rng) { Gen.int(0...4, &$0) == 0 ? nil : Gen.element(Self.areas, &$0) }
        return Input(rows: AqiForecastPropertyTests.rows(&rng), reader: reader, favourites: favourites)
    }

    private func order(_ i: Input, rows: [AqiForecast]? = nil, chinese: Bool = true) -> [ForecastTabArea] {
        ForecastTabOrdering.areas(
            forecasts: rows ?? i.rows, readerArea: i.reader, favouriteAreas: i.favourites, today: today, chinese: chinese)
    }

    /// The tab lists exactly the areas that have a current forecast, each once, each with current days only.
    func testListsEveryCurrentAreaExactlyOnce() {
        forAll("coverage", input, holds: { i in
            let result = self.order(i)
            let current = Set(i.rows.filter { $0.forecastDate >= self.today }.map(\.area))
            let names = result.map(\.area)
            return Set(names) == current && names.count == current.count
                && result.allSatisfy { !$0.forecast.days.isEmpty && $0.forecast.days.allSatisfy { $0.forecastDate >= self.today } }
        })
    }

    /// Pins: the reader's area first when it has a forecast, else North as the fallback; favourites next in their own order; the rest by region.
    func testPinsAndOrder() {
        forAll("pins", input, holds: { i in
            let result = self.order(i)
            let available = Set(result.map(\.area))
            var expected: [String] = []
            var pins: [ForecastTabArea.Pin] = []
            func add(_ area: String, _ pin: ForecastTabArea.Pin) {
                if available.contains(area), !expected.contains(area) { expected.append(area); pins.append(pin) }
            }
            if let reader = i.reader, available.contains(reader) { add(reader, .reader) } else { add(ForecastTabOrdering.fallbackArea, .fallback) }
            i.favourites.compactMap { $0 }.forEach { add($0, .favourite) }
            let rest = available.subtracting(expected).sorted {
                let l = ForecastTabOrdering.regionOrder.firstIndex(of: $0) ?? 99, r = ForecastTabOrdering.regionOrder.firstIndex(of: $1) ?? 99
                return l == r ? $0 < $1 : l < r
            }
            rest.forEach { add($0, .none) }
            return result.map(\.area) == expected && result.map(\.pin) == pins
        })
    }

    /// At most one reader pin and one fallback pin, never both.
    func testAtMostOneReaderOrFallback() {
        forAll("single pin", input, holds: { i in
            let pins = self.order(i).map(\.pin)
            let special = pins.filter { $0 == .reader || $0 == .fallback }
            return special.count <= 1 && (special.isEmpty || pins.first == special[0])
        })
    }

    /// Rows from before today are history: adding them changes nothing.
    func testPastRowsChangeNothing() {
        forAll("past rows", { rng -> (Input, [AqiForecast]) in
            let i = self.input(&rng)
            let past = AqiForecastPropertyTests.rows(&rng, count: 0...10).map { row -> AqiForecast in
                AqiForecast(area: row.area, forecastDate: "2026-11-0\(Gen.int(1...9, &rng))", aqi: row.aqi, majorPollutant: nil,
                            minorPollutant: nil, minorPollutantAqi: nil, content: "舊", publishTime: "2026-11-01 00:00:00")
            }
            return (i, past)
        }, holds: { i, past in
            self.order(i) == self.order(i, rows: i.rows + past)
        })
    }

    /// The feed's row order is irrelevant.
    func testRowOrderDoesNotMatter() {
        forAll("row order", { rng -> (Input, [AqiForecast]) in
            let i = self.input(&rng)
            return (i, i.rows.shuffled(using: &rng))
        }, holds: { i, shuffled in
            self.order(i) == self.order(i, rows: shuffled)
        })
    }

    /// Language only changes the titles, never which areas appear or in what order.
    func testLanguageOnlyChangesTitles() {
        forAll("language", input, holds: { i in
            let zh = self.order(i, chinese: true), en = self.order(i, chinese: false)
            return zh.map(\.area) == en.map(\.area) && zh.map(\.pin) == en.map(\.pin)
                && zh.allSatisfy { !$0.forecast.areaTitle.isEmpty } && en.allSatisfy { !$0.forecast.areaTitle.isEmpty }
        })
    }

    /// A shared paragraph needs two or more areas with the very same text.
    func testSharedContentIsTheCommonTextOfAtLeastTwoAreas() {
        forAll("shared", input, holds: { i in
            let result = self.order(i)
            let texts = result.compactMap(\.forecast.content)
            guard let shared = ForecastTabOrdering.sharedContent(result) else {
                return texts.count < 2 || Set(texts).count > 1
            }
            return texts.count >= 2 && texts.allSatisfy { $0 == shared }
        })
    }
}
