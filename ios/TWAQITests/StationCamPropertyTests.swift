//
//  StationCamPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to StationCamTests (PDD): hourly cam slots are
//  Taiwan clock hours (Asia/Taipei), rolling 24 h, for any instant.
//

import XCTest
@testable import Taiwan_Air

final class StationCamPropertyTests: XCTestCase {
    private let anchor = Date(timeIntervalSince1970: 1_793_000_000)

    private func instant(_ rng: inout SplitMix64) -> Date {
        Gen.date(around: anchor, within: 3 * 365 * 86_400, &rng)
    }

    /// The key names the Taiwan day and hour of the instant, read independently from a Taipei calendar.
    func testHourKeyIsTheTaiwanDayAndHour() {
        forAll("hour key", instant, holds: { now in
            let slot = StationCamHour(siteId: "001", hour: now)
            let c = taipeiCalendar.dateComponents([.year, .month, .day, .hour], from: now)
            let day = String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
            return slot.objectKey == String(format: "stations/001/%@/%02d.jpg", day, c.hour!)
                && slot.hour == taipeiCalendar.date(from: DateComponents(year: c.year, month: c.month, day: c.day, hour: c.hour))
                && !slot.cacheFileName.contains("/")
        })
    }

    /// Any two instants in the same Taiwan hour are one slot; a different hour is a different slot.
    func testSlotIdentityIsTheClockHour() {
        forAll("same hour", { (self.instant(&$0), Gen.double(-7_200...7_200, &$0)) }, holds: { now, delta in
            let other = now.addingTimeInterval(delta)
            let a = StationCamHour(siteId: "001", hour: now), b = StationCamHour(siteId: "001", hour: other)
            let sameHour = taipeiCalendar.dateInterval(of: .hour, for: now) == taipeiCalendar.dateInterval(of: .hour, for: other)
            return (a == b) == sameHour
        })
    }

    /// A rolling day: 24 distinct hourly slots, an hour apart, the last being the anchor's own hour.
    func testSlotsAreAContiguousRollingDay() {
        forAll("slots", instant, holds: { now in
            let slots = StationCamHour.slots(siteId: "204", anchor: now)
            return slots.count == 24 && Set(slots).count == 24 && slots.last == StationCamHour(siteId: "204", hour: now)
                && zip(slots, slots.dropFirst()).allSatisfy { $1.hour.timeIntervalSince($0.hour) == 3_600 }
        })
    }

    /// The lazy-load window: starts on the slot, holds no repeats, stays inside the day, and is nearest-first.
    func testLoadWindowIsNearestFirstAndInsideTheDay() {
        forAll("window", { (Gen.int(-2...26, &$0), Gen.int(0...4, &$0)) }, holds: { slot, radius in
            let window = StationCamHour.window(around: slot, radius: radius)
            guard Set(window).count == window.count, window.allSatisfy({ (0..<24).contains($0) }) else { return false }
            if !(0..<24).contains(slot) { return window.isEmpty }
            let distances = window.map { abs($0 - slot) }
            return window.first == slot && distances == distances.sorted() && window.count == Set(((slot - radius)...(slot + radius)).filter { (0..<24).contains($0) }).count
        })
    }
}
