//
//  LockedComplicationLogPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to LockedComplicationLogTests (PDD): the watch's
//  once-per-setup queue and the payload it sends the phone.
//

import XCTest
@testable import Taiwan_Air

final class LockedComplicationLogPropertyTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!

    override func setUp() {
        super.setUp()
        suiteName = "LockedComplicationLogPropertyTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    private func hit(_ rng: inout SplitMix64) -> LockedComplicationHit {
        LockedComplicationHit(
            style: Gen.element(["labelled", "numberOnly", "face", "status"], &rng),
            family: Gen.element(["accessoryCircular", "accessoryCorner", "accessoryInline", "accessoryRectangular"], &rng),
            index: Gen.element(["aqi", "pm25", "pm10", "o3"], &rng))
    }

    private func reset() { defaults.removePersistentDomain(forName: suiteName) }

    /// Whatever sequence of encounters, each distinct setup is queued once, in first-seen order, and `record` says so.
    func testEachDistinctSetupIsQueuedOnceInFirstSeenOrder() {
        forAll("record", { Gen.array(count: 0...30, &$0) { self.hit(&$0) } }, holds: { hits in
            self.reset()
            var expected: [LockedComplicationHit] = []
            for hit in hits {
                let isNew = !expected.contains(hit)
                if LockedComplicationLog.record(hit, in: self.defaults) != isNew { return false }
                if isNew { expected.append(hit) }
            }
            return LockedComplicationLog.pending(in: self.defaults) == expected
        })
    }

    /// Sending the queue empties it, and sent setups are not counted a second time.
    func testDrainEmptiesTheQueueAndSentSetupsStayCounted() {
        forAll("drain", { Gen.array(count: 0...30, &$0) { self.hit(&$0) } }, holds: { hits in
            self.reset()
            hits.forEach { LockedComplicationLog.record($0, in: self.defaults) }
            let queued = LockedComplicationLog.pending(in: self.defaults)
            guard LockedComplicationLog.drain(from: self.defaults) == queued,
                  LockedComplicationLog.pending(in: self.defaults).isEmpty,
                  LockedComplicationLog.drain(from: self.defaults).isEmpty else { return false }
            return hits.allSatisfy { !LockedComplicationLog.record($0, in: self.defaults) }
        })
    }

    /// The queue never outgrows its cap, however many different setups arrive.
    func testQueueNeverExceedsItsCap() {
        reset()
        for number in 0..<(LockedComplicationLog.maxPending * 2) {
            LockedComplicationLog.record(LockedComplicationHit(style: "s", family: "f", index: "\(number)"), in: defaults)
            XCTAssertLessThanOrEqual(LockedComplicationLog.pending(in: defaults).count, LockedComplicationLog.maxPending)
        }
        XCTAssertEqual(LockedComplicationLog.pending(in: defaults).count, LockedComplicationLog.maxPending)
    }

    /// What the watch sends is what the phone reads, in order, as property-list types, for any text.
    func testPayloadRoundTripsAsAPropertyList() {
        forAll("payload", { Gen.array(count: 0...10, &$0) { LockedComplicationHit(style: Gen.string(&$0), family: Gen.string(&$0), index: Gen.string(&$0)) } }, holds: { hits in
            let info = LockedComplicationLog.userInfo(for: hits)
            _ = try PropertyListSerialization.data(fromPropertyList: info, format: .binary, options: 0)
            return LockedComplicationLog.hits(fromUserInfo: info) == hits
        })
    }

    /// An entry missing any of its three parts is dropped; the others still arrive.
    func testIncompleteEntriesAreDroppedAndTheRestKept() {
        forAll("incomplete", { rng -> ([[String: String]], [LockedComplicationHit]) in
            var entries: [[String: String]] = [], good: [LockedComplicationHit] = []
            for _ in 0..<Gen.int(0...8, &rng) {
                let h = self.hit(&rng)
                var entry = h.parameters
                if Gen.bool(&rng) { entry.removeValue(forKey: Gen.element(["style", "family", "index"], &rng)) } else { good.append(h) }
                entries.append(entry)
            }
            return (entries, good)
        }, holds: { entries, good in
            LockedComplicationLog.hits(fromUserInfo: [LockedComplicationLog.userInfoKey: entries]) == good
        })
    }

    /// Anything else in the payload is not ours and reads as no hits.
    func testForeignPayloadsReadAsNothing() {
        forAll("foreign", { Gen.array(count: 0...4, &$0) { Gen.string(maxLength: 6, &$0) } }, holds: { keys in
            let info = Dictionary(keys.filter { $0 != LockedComplicationLog.userInfoKey }.map { ($0, 1 as Any) }, uniquingKeysWith: { a, _ in a })
            return LockedComplicationLog.hits(fromUserInfo: info).isEmpty
        })
    }
}
