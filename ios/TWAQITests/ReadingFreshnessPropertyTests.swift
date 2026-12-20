//
//  ReadingFreshnessPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to ReadingFreshnessTests (PDD): the fresh / stale
//  / offline verdict as a function of the reading's age. The RefreshGate
//  async example stays as an example.
//

import XCTest
@testable import Taiwan_Air

final class ReadingFreshnessPropertyTests: XCTestCase {
    private let publish = "2026-08-07T22:00:00"
    private var published: Date { Date.fromApi(publish)! }

    private func decide(_ seconds: Double, cache: Bool = false) -> ReadingFreshness {
        ReadingFreshness.decide(publishTime: publish, isFromCache: cache, now: published.addingTimeInterval(seconds))
    }

    /// A saved copy is always "offline", whatever the time, and whatever the publish time says (or does not).
    func testASavedCopyIsAlwaysOffline() {
        forAll("cache", { (Gen.double(-86_400...(30 * 86_400), &$0), Gen.element([nil, "", "garbage", "2026-08-07T22:00:00"], &$0)) }, holds: { seconds, time in
            ReadingFreshness.decide(publishTime: time, isFromCache: true, now: self.published.addingTimeInterval(seconds)) == .offline
        })
    }

    /// Live readings never say "offline"; they are fresh up to and including the limit, stale beyond it.
    func testLiveReadingIsFreshUpToTheLimitAndStaleAfter() {
        forAll("limit", { Gen.edgy(-3_600...(3 * 86_400), &$0) }, holds: { seconds in
            let verdict = self.decide(seconds)
            return verdict == (seconds <= ReadingFreshness.staleAfter ? .fresh : .stale)
        })
    }

    /// Time only moves the verdict one way: fresh, then stale, never back.
    func testOnceStaleAlwaysStaleLater() {
        forAll("monotonic", { (Gen.double(-3_600...200_000, &$0), Gen.double(0...200_000, &$0)) }, holds: { seconds, later in
            self.decide(seconds) != .stale || self.decide(seconds + later) == .stale
        })
    }

    /// A reading with no readable time cannot be called fresh.
    func testUnreadableTimeIsNeverFresh() {
        forAll("unreadable", { (Gen.string(&$0), Gen.double(-1e6...1e6, &$0)) }, holds: { text, offset in
            guard Date.fromApi(text) == nil else { return true }
            let now = self.published.addingTimeInterval(offset)
            return ReadingFreshness.decide(publishTime: text, isFromCache: false, now: now) == .stale
                && ReadingFreshness.age(of: text, now: now) == nil && ReadingFreshness.ageText(of: text, now: now) == ""
        })
    }

    /// The age is the difference between now and the Taiwan wall time, whatever zone the instant is thought of in.
    func testAgeIsTheDifferenceFromTheTaipeiWallTime() {
        forAll("age", { (Gen.date(around: self.published, within: 40 * 86_400, &$0), Gen.int(0...86_399, &$0)) }, holds: { now, secondsIntoDay in
            let c = taipeiCalendar.dateComponents([.year, .month, .day], from: now)
            let text = String(format: "%04d-%02d-%02dT%02d:%02d:%02d", c.year!, c.month!, c.day!,
                              secondsIntoDay / 3_600, secondsIntoDay % 3_600 / 60, secondsIntoDay % 60)
            let midnight = taipeiCalendar.startOfDay(for: now)
            guard let age = ReadingFreshness.age(of: text, now: now) else { return false }
            return abs(age - (now.timeIntervalSince(midnight) - Double(secondsIntoDay))) < 1e-6
        })
    }
}
