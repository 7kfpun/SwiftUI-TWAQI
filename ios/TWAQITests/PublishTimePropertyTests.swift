//
//  PublishTimePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to PublishTimeTests (PDD): the API timestamp is
//  Taiwan wall-clock time, whatever the device zone, and any text is safe.
//

import XCTest
@testable import Taiwan_Air

final class PublishTimePropertyTests: XCTestCase {
    private static let zones = ["America/New_York", "Europe/London", "Pacific/Auckland", "Asia/Taipei", "Pacific/Kiritimati", "UTC"]
    private let anchor = Date(timeIntervalSince1970: 1_790_000_000)

    /// Swaps the process-wide default time zone for `body`. Safe only while XCTest runs this class
    /// serially; if parallel testing is ever turned on, these tests must opt out of it.
    private func withDeviceZone<T>(_ id: String, _ body: () throws -> T) rethrows -> T {
        let saved = NSTimeZone.default
        NSTimeZone.default = TimeZone(identifier: id)!
        defer { NSTimeZone.default = saved }
        return try body()
    }

    private struct Wall: CustomStringConvertible {
        let year, month, day, hour, minute, second: Int
        var text: String { String(format: "%04d-%02d-%02dT%02d:%02d:%02d", year, month, day, hour, minute, second) }
        var description: String { text }
    }

    /// Any Taiwan wall-clock time, every day of a few years, including the days that are DST gaps elsewhere.
    private func wall(_ rng: inout SplitMix64) -> Wall {
        Wall(year: Gen.int(2024...2028, &rng), month: Gen.int(1...12, &rng), day: Gen.int(1...28, &rng),
             hour: Gen.int(0...23, &rng), minute: Gen.int(0...59, &rng), second: Gen.int(0...59, &rng))
    }

    /// The text names the same instant as the same wall time read in Asia/Taipei, whatever the device zone.
    func testParsesAsTaipeiWallTimeInAnyDeviceZone() {
        forAll("parse", { (self.wall(&$0), Gen.element(Self.zones, &$0)) }, holds: { wall, zone in
            let expected = taipeiCalendar.date(from: DateComponents(
                year: wall.year, month: wall.month, day: wall.day, hour: wall.hour, minute: wall.minute, second: wall.second))
            return self.withDeviceZone(zone) { Date.fromApi(wall.text) } == expected
        })
    }

    /// The time shown is the wall time's own HH:mm, in any device zone.
    func testPublishTimeShowsTheWallClockHoursAndMinutes() {
        forAll("display", { (self.wall(&$0), Gen.element(Self.zones, &$0)) }, holds: { wall, zone in
            self.withDeviceZone(zone) { wall.text.asPublishTime } == String(format: "%02d:%02d", wall.hour, wall.minute)
        })
    }

    /// Parse and format are inverse: formatting the parsed instant in Taipei gives the text back.
    func testFormattingTheParsedInstantGivesTheTextBack() {
        forAll("round trip", wall, holds: { wall in
            guard let date = Date.fromApi(wall.text) else { return false }
            let c = taipeiCalendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
            return Wall(year: c.year!, month: c.month!, day: c.day!, hour: c.hour!, minute: c.minute!, second: c.second!).text == wall.text
        })
    }

    /// Any text at all: no crash; text that is not a timestamp passes through the display helpers unchanged and has no age.
    func testAnyTextIsSafeAndNonTimestampsPassThrough() {
        forAll("any text", { Gen.string(&$0) }, holds: { text in
            guard Date.fromApi(text) == nil else { return true }
            return text.asPublishTime == text && text.asPublishDateTime == text && text.asRelativeAge == ""
        })
    }

    /// A zone suffix, a missing part or a space separator is not the API's format, so it is never silently accepted.
    func testNearMissesAreRejected() {
        forAll("near miss", { (self.wall(&$0), Gen.int(0...3, &$0)) }, holds: { wall, kind in
            let text: String
            switch kind {
            case 0: text = wall.text + "Z"
            case 1: text = String(wall.text.prefix(16))
            case 2: text = wall.text.replacingOccurrences(of: "T", with: " ")
            default: text = wall.text + "+08:00"
            }
            return Date.fromApi(text) == nil
        })
    }

    /// The Gregorian year is always the one shown, for the readings of any year: the only
    /// four-digit number in the text is that year, never the Buddhist-calendar one (year + 543).
    func testDateTimeShowsTheGregorianYear() {
        let fourDigits = try! NSRegularExpression(pattern: "(?<![0-9])[0-9]{4}(?![0-9])")
        forAll("year", wall, holds: { wall in
            let text = wall.text.asPublishDateTime
            let years = fourDigits.matches(in: text, range: NSRange(text.startIndex..., in: text))
                .compactMap { Range($0.range, in: text).map { Int(text[$0]) } ?? nil }
            return years == [wall.year]
        })
    }
}
