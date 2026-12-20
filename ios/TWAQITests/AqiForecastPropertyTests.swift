//
//  AqiForecastPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to AqiForecastTests (PDD): decoding, matching a
//  station to a forecast area, picking the days to show, and the Taiwan-day
//  maths. No network; dates are injected.
//

import XCTest
@testable import Taiwan_Air

final class AqiForecastPropertyTests: XCTestCase {
    static let today = "2026-11-10"
    private static let areaPool = ForecastTabOrdering.regionOrder + ["東沙"]

    /// Rows over a small calendar and area pool so collisions (same area and day) are common.
    /// Publish times are unique per row, so "newest wins" has no ties.
    static func rows(_ rng: inout SplitMix64, count: ClosedRange<Int> = 0...25) -> [AqiForecast] {
        let n = Gen.int(count, &rng)
        return (0..<n).map { index in
            let day = Gen.int(5...15, &rng)
            let content: String? = Gen.int(0...2, &rng) == 0 ? nil : Gen.element(["", "  ", "今日普通。", "明日良好。\n", "1. 擴散條件佳。"], &rng)
            var row = AqiForecast(
                area: Gen.element(areaPool, &rng),
                forecastDate: String(format: "2026-11-%02d", day),
                aqi: Gen.int(0...9, &rng) == 0 ? nil : Gen.int(0...500, &rng),
                majorPollutant: Gen.bool(&rng) ? "細懸浮微粒" : nil,
                minorPollutant: nil,
                minorPollutantAqi: nil,
                content: content,
                publishTime: String(format: "2026-11-09 10:%02d:%02d", index / 60, index % 60)
            )
            if Gen.int(0...3, &rng) == 0 {
                row.contentI18n = ["zh-Hant": content ?? "", "en": Gen.string(maxLength: 10, &rng)]
            }
            return row
        }
    }

    // MARK: - Decoding

    /// Whatever the row holds, encoding then decoding it gives it back (the offline cache relies on this).
    func testRowRoundTripsThroughTheCacheEncoding() {
        forAll("round trip", { Self.rows(&$0, count: 1...6) }, holds: { rows in
            try rows.allSatisfy { row in
                try JSONDecoder().decode(AqiForecast.self, from: JSONEncoder().encode(row)) == row
            }
        })
    }

    /// A malformed or missing translation map never costs the row.
    func testBadTranslationMapNeverBreaksTheRow() {
        let badMaps = ["null", "3", "\"x\"", "[1,2]", "{\"en\":3}", "{\"en\":null}", "{}", "{\"en\":\"ok\"}"]
        forAll("bad map", { (Gen.element(badMaps, &$0), Gen.int(0...500, &$0)) }, holds: { map, aqi in
            let json = "{\"area\":\"北部\",\"forecast_date\":\"2026-11-10\",\"aqi\":\(aqi),\"content_i18n\":\(map)}"
            let row = try JSONDecoder().decode(AqiForecast.self, from: Data(json.utf8))
            return row.aqi == aqi && row.area == "北部"
        })
    }

    /// A translation is used only when the map's source text is this row's own (trimmed) text; then it is exactly the trimmed text stored for the language. Otherwise there is none.
    func testTranslationIsTheStoredTextExactlyWhenTheSourceMatches() {
        forAll("translated content", { rng in
            (Self.rows(&rng, count: 1...1)[0], Gen.element(["en", "ja", "zh-Hant", "fr"], &rng))
        }, holds: { row, language in
            XCTAssertNil(row.translatedContent(nil))
            let trim = { (text: String?) in text?.trimmingCharacters(in: .whitespacesAndNewlines) }
            let source = trim(row.content) ?? ""
            let stored = trim(row.contentI18n?[language]) ?? ""
            let matches = !source.isEmpty && trim(row.contentI18n?["zh-Hant"]) == source
            return row.translatedContent(language) == (matches && !stored.isEmpty ? stored : nil)
        })
    }

    /// With no map, or a map made from other text, there is never a translation.
    func testNoTranslationWithoutAMatchingSource() {
        forAll("no translation", { (Self.rows(&$0, count: 1...1)[0], Gen.string(&$0), Gen.string(&$0)) }, holds: { row, other, text in
            var changed = row
            changed.contentI18n = ["zh-Hant": "不同的原文" + other, "en": text + "x"]
            changed.contentI18n?["zh-Hant"] = (row.content ?? "") + "（舊）"
            var bare = row
            bare.contentI18n = nil
            return changed.translatedContent("en") == nil && bare.translatedContent("en") == nil
        })
    }

    /// No AQI and an AQI of zero are "unknown"; a higher AQI never lands in a lower band.
    func testRowStatusIsUnknownWithoutAReadingAndNeverFallsAsTheAqiRises() {
        func row(_ aqi: Int?) -> AqiForecast {
            AqiForecast(area: "北部", forecastDate: "2026-11-10", aqi: aqi, majorPollutant: nil, minorPollutant: nil,
                        minorPollutantAqi: nil, content: nil, publishTime: nil)
        }
        XCTAssertEqual(row(nil).status, .unknown)
        XCTAssertEqual(row(0).status, .unknown)
        forAll("row status", { (Gen.int(1...300, &$0), Gen.int(0...100, &$0)) }, holds: { aqi, extra in
            let low = row(aqi).status, high = row(aqi + extra).status
            return low != .unknown && high != .unknown && low.level <= high.level
        })
    }

    // MARK: - Matching a station to a forecast area

    func testNormaliseIsIdempotentAndStripsAreaWords() {
        forAll("normalize", { rng in Gen.string(&rng) + Gen.element(["", "空品區", " 空品 ", "地區", "臺"], &rng) }, holds: { name in
            let once = AqiForecastMatcher.normalize(name)
            return AqiForecastMatcher.normalize(once) == once
                && !once.contains("空品") && !once.contains("臺") && !once.contains(where: \.isWhitespace)
        })
    }

    /// The answer is always one of the offered areas, and an area asked for by its own name (in any spelling) is found.
    func testAreaIsAnOfferedAreaAndOwnNamesMatch() {
        let all = Self.areaPool
        forAll("area", { (rng: inout SplitMix64) -> ([String], String, String, String, String) in
            let offered = Array(Set(Gen.array(count: 0...all.count, &rng) { Gen.element(all, &$0) }))
            return (offered, Gen.element(all, &rng), Gen.element(["", "空品區", " 空品區 ", "地區"], &rng), Gen.string(&rng), Gen.element(["臺北市", "連江縣", "金門縣", "澎湖縣", "新北市"], &rng))
        }, holds: { offered, wanted, suffix, noise, county in
            if let found = AqiForecastMatcher.area(areaLocal: noise, countyLocal: county, in: offered), !offered.contains(found) { return false }
            if offered.contains(wanted) {
                return AqiForecastMatcher.area(areaLocal: wanted + suffix, countyLocal: nil, in: offered) == wanted
            }
            return true
        })
    }

    func testAnIslandCountyDecidesWhenTheAreaTextIsACatchAll() {
        let areas = Self.areaPool
        let islands = [("連江縣", "馬祖"), ("金門縣", "金門"), ("澎湖縣", "澎湖")]
        forAll("islands", { (Gen.element(islands, &$0), Gen.element(["其他", "", nil], &$0)) }, holds: { island, catchAll in
            AqiForecastMatcher.area(areaLocal: catchAll, countyLocal: island.0, in: areas) == island.1
                && AqiForecastMatcher.area(areaLocal: catchAll, countyLocal: island.0, in: []) == nil
        })
    }

    // MARK: - Picking the days to show

    /// Days for one area: from today on, one per date (the newest publish), oldest date first, nothing from elsewhere.
    func testDaysAreCurrentUniqueOrderedAndNewest() {
        forAll("days", { rng in (Self.rows(&rng), Gen.element(Self.areaPool, &rng)) }, holds: { rows, area in
            let days = AqiForecastMatcher.days(area: area, in: rows, today: Self.today)
            let dates = days.map(\.forecastDate)
            guard dates == dates.sorted(), Set(dates).count == dates.count else { return false }
            guard days.allSatisfy({ $0.area == area && $0.forecastDate >= Self.today }) else { return false }
            // Every qualifying date appears, carrying the newest publish among its rows.
            let qualifying = Dictionary(grouping: rows.filter { $0.area == area && $0.forecastDate >= Self.today }, by: \.forecastDate)
            guard Set(qualifying.keys) == Set(dates) else { return false }
            return days.allSatisfy { day in qualifying[day.forecastDate]!.map { $0.publishTime ?? "" }.max() == (day.publishTime ?? "") }
        })
    }

    /// The order the rows arrive in does not change what is shown.
    func testDaysDoNotDependOnInputOrder() {
        forAll("days order", { rng -> ([AqiForecast], [AqiForecast], String) in
            let rows = Self.rows(&rng)
            return (rows, rows.shuffled(using: &rng), Gen.element(Self.areaPool, &rng))
        }, holds: { rows, shuffled, area in
            AqiForecastMatcher.days(area: area, in: rows, today: Self.today)
                == AqiForecastMatcher.days(area: area, in: shuffled, today: Self.today)
        })
    }

    /// The forecast for a station shows at most `limit` days, soonest first, all current, all from one area.
    func testForecastIsBoundedCurrentAndOrdered() {
        forAll("forecast", { rng in
            (Self.rows(&rng), Gen.element(Self.areaPool, &rng), Gen.int(1...5, &rng), Gen.element(["", "空品區", "地區"], &rng))
        }, holds: { rows, wanted, limit, suffix in
            guard let result = AqiForecastMatcher.forecast(
                areaLocal: wanted + suffix, countyLocal: nil, in: rows, today: Self.today, limit: limit) else {
                // Nothing returned is only right when no current row exists for that area.
                return !rows.contains { $0.area == wanted && $0.forecastDate >= Self.today }
                    || rows.filter({ $0.forecastDate >= Self.today }).contains { AqiForecastMatcher.normalize($0.area) == AqiForecastMatcher.normalize(wanted) } == false
            }
            let dates = result.days.map(\.forecastDate)
            return (1...limit).contains(dates.count) && dates == dates.sorted() && Set(dates).count == dates.count
                && result.days.allSatisfy { $0.forecastDate >= Self.today }
                && Set(result.days.map(\.area)).count == 1
                && !result.areaTitle.isEmpty
        })
    }

    // MARK: - Request

    func testRequestNeedsBothBaseAndTokenAndCarriesToday() {
        forAll("request", { rng in
            (Gen.element([nil, "", "  ", "https://directus.example.com", "https://directus.example.com/"], &rng),
             Gen.element([nil, "", " ", "tok", " tok "], &rng))
        }, holds: { base, token in
            let request = AqiForecastRequest.make(baseURL: base, token: token, today: Self.today)
            let validBase = base.map { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? false
            let validToken = token.map { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? false
            guard validBase && validToken else { return request == nil }
            guard let request = request, let url = request.url else { return false }
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            return request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token!.trimmingCharacters(in: .whitespaces))"
                && query.first { $0.name == "filter[forecast_date][_gte]" }?.value == Self.today
                && url.path.hasSuffix("/items/twaqi_aqi_forecast")
        })
    }

    // MARK: - Taiwan days

    private let anchor = Date(timeIntervalSince1970: 1_793_000_000) // late October 2026

    /// The Taiwan date string agrees with an independent calendar in Asia/Taipei, whatever the instant.
    func testTodayMatchesTheTaipeiCalendar() {
        forAll("today", { Gen.date(around: self.anchor, within: 400 * 86_400, &$0) }, holds: { now in
            let c = taipeiCalendar.dateComponents([.year, .month, .day], from: now)
            return AqiForecastDates.today(now: now) == String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
        })
    }

    /// Calendar days are whole: k days later reads as k days from today, in either direction.
    func testDaysFromTodayCountsWholeTaiwanDays() {
        forAll("days from today", { (Gen.date(around: self.anchor, within: 200 * 86_400, &$0), Gen.int(-60...60, &$0)) }, holds: { now, k in
            let later = taipeiCalendar.date(byAdding: .day, value: k, to: now)!
            return AqiForecastDates.daysFromToday(AqiForecastDates.today(now: later), now: now) == k
        })
    }

    /// Parsing the publish time reads it as Taiwan time, with a "T" or without seconds equally well.
    func testPublishTimeParsesAsTaiwanTimeInAllItsSpellings() {
        forAll("publish time", { Gen.date(around: self.anchor, within: 400 * 86_400, &$0) }, holds: { instant in
            let c = taipeiCalendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: instant)
            let base = String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
            let withSeconds = String(format: "%@ %02d:%02d:%02d", base, c.hour!, c.minute!, c.second!)
            let parsed = AqiForecastDates.parsePublishTime(withSeconds)
            let wholeSecond = Date(timeIntervalSince1970: instant.timeIntervalSince1970.rounded(.down))
            let noSeconds = taipeiCalendar.date(from: DateComponents(year: c.year, month: c.month, day: c.day, hour: c.hour, minute: c.minute, second: 0))
            return parsed == wholeSecond
                && AqiForecastDates.parsePublishTime(withSeconds.replacingOccurrences(of: " ", with: "T")) == parsed
                && AqiForecastDates.parsePublishTime(String(withSeconds.prefix(16))) == noSeconds
        })
    }

    /// Text with no digits is not a date: both parsers decline it, and never crash.
    func testTextWithoutDigitsIsNeverADate() {
        forAll("garbage", { Gen.string(&$0).filter { !$0.isNumber } }, holds: { text in
            AqiForecastDates.parsePublishTime(text) == nil && AqiForecastDates.daysFromToday(text) == nil
        })
    }

    // MARK: - Pollutant names

    func testDashAndBlankMeanNoPollutant() {
        for raw in ["", " ", "-", " - ", "\t"] {
            for chinese in [true, false] { XCTAssertNil(AqiForecastPollutant.display(raw, chinese: chinese), raw.debugDescription) }
        }
    }

    /// English shows each known pollutant's own symbol, whatever surrounds the name; names it does not know are left as written in both languages.
    func testEnglishSymbolsForKnownNamesAndUnknownNamesUnchanged() {
        let symbols = ["細懸浮微粒": "PM2.5", "懸浮微粒": "PM10", "臭氧8小時": "O₃ (8h)", "臭氧八小時": "O₃ (8h)",
                       "臭氧": "O₃", "二氧化氮": "NO₂", "二氧化硫": "SO₂", "一氧化碳": "CO"]
        forAll("pollutant", { rng in
            (Gen.element(Array(symbols.keys), &rng), Gen.element(["", " ", "\t"], &rng), Gen.string(maxLength: 6, &rng))
        }, holds: { name, padding, other in
            guard AqiForecastPollutant.display(padding + name + padding, chinese: false) == symbols[name] else { return false }
            let unknown = other.filter { $0.isASCII && $0.isLetter }
            guard !unknown.isEmpty else { return true }
            return AqiForecastPollutant.display(unknown, chinese: false) == unknown
                && AqiForecastPollutant.display(unknown, chinese: true) == unknown
        })
    }

}
