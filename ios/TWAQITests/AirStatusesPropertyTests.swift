//
//  AirStatusesPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to AirStatusesTests (PDD). The examples pin the
//  exact band edges; these state what must hold for any reading.
//

import XCTest
@testable import Taiwan_Air

final class AirStatusesPropertyTests: XCTestCase {
    private func status(_ type: AirIndexTypes, _ value: Double) -> AirStatuses {
        AirStatuses.checkAirStatus(airIndexType: type, value: value)
    }

    /// Whatever the reading (negative, huge, NaN, infinite) there is an answer.
    func testAnyReadingGetsAStatusWithALevelInRange() {
        forAll("level in range", {
            (Gen.element(AirIndexTypes.allCases, &$0), Gen.bool(&$0) ? Gen.edgy(-10...3_000, &$0) : [Double.nan, .infinity, -.infinity, .greatestFiniteMagnitude].randomElement(using: &$0)!)
        }, holds: { type, value in
            let s = self.status(type, value)
            return (0...6).contains(s.level) && (s == .unknown) == (s.level == 0)
        })
    }

    /// Each index's bands tile a stretch of the number line with no gap and no overlap.
    func testBandsAreContiguousAndAscending() {
        for type in AirIndexTypes.allCases {
            let bands = AirStatuses.bands[type] ?? []
            XCTAssertEqual(bands.map(\.status), AirStatuses.getShowAllCases(), "\(type) lists the six bands in order")
            for (lower, upper) in zip(bands, bands.dropFirst()) {
                XCTAssertEqual(lower.range.upperBound, upper.range.lowerBound, "\(type): gap or overlap")
            }
        }
    }

    /// A higher reading never lands in a lower band (among readings that have a band).
    func testStatusIsMonotonicInTheReading() {
        forAll("monotonic", {
            (Gen.element(AirIndexTypes.allCases, &$0), Gen.double(0...3_000, &$0), Gen.double(0...3_000, &$0))
        }, holds: { type, a, b in
            let (low, high) = (min(a, b), max(a, b))
            let (lowStatus, highStatus) = (self.status(type, low), self.status(type, high))
            if lowStatus == .unknown { return true }   // below the first band, or no band
            if highStatus == .unknown { return high >= (AirStatuses.bands[type]?.last?.range.upperBound ?? 0) }
            return lowStatus.level <= highStatus.level
        })
    }

    /// Partition: every reading inside the covered span has exactly one band, and
    /// it is the one whose range contains it. Readings outside the span are unknown.
    func testReadingsInsideTheSpanHaveExactlyOneBand() {
        forAll("partition", {
            (Gen.element(AirIndexTypes.allCases, &$0), Gen.double(-50...3_000, &$0))
        }, holds: { type, value in
            let bands = AirStatuses.bands[type] ?? []
            let containing = bands.filter { $0.range.contains(value) }
            XCTAssertLessThanOrEqual(containing.count, 1)
            let expected = containing.first?.status ?? .unknown
            return self.status(type, value) == expected
        })
    }

    /// Zero and below is "no reading", for every index.
    func testNonPositiveReadingsAreUnknown() {
        forAll("non-positive", { (Gen.element(AirIndexTypes.allCases, &$0), -Gen.double(0...1_000, &$0)) }, holds: { type, value in
            self.status(type, value) == .unknown
        })
    }

}
