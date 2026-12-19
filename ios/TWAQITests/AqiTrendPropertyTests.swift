//
//  AqiTrendPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to AqiTrendTests (PDD): the trend as a function of
//  a series, stated through symmetries rather than the window arithmetic.
//

import XCTest
@testable import Taiwan_Air

final class AqiTrendPropertyTests: XCTestCase {
    /// Whole-number readings keep every sum exact, so equalities can be exact.
    private func series(_ rng: inout SplitMix64, count: ClosedRange<Int> = 0...30) -> [Double] {
        Gen.array(count: count, &rng) { Double(Gen.int(0...300, &$0)) }
    }

    func testNeedsAtLeastTwoReadings() {
        forAll("min history", { self.series(&$0, count: 0...12) }, holds: { values in
            (AqiTrend.from(values: values) == nil) == (values.count < 2)
        })
    }

    /// Steady is exactly "moved less than the threshold"; the size of the move is never negative.
    func testSteadyMeansMovedLessThanTheThreshold() {
        forAll("steady iff small", { (self.series(&$0, count: 2...30), Double(Gen.int(1...40, &$0))) }, holds: { values, threshold in
            guard let trend = AqiTrend.from(values: values, steadyThreshold: threshold) else { return false }
            return trend.magnitude >= 0
                && (trend.direction == .steady) == (trend.magnitude < threshold)
                && trend.change == Int(trend.magnitude.rounded())
        })
    }

    /// A flat series has no trend and its current value is the level.
    func testConstantSeriesIsSteadyAtItsLevel() {
        forAll("constant", { (Double(Gen.int(0...300, &$0)), Gen.int(2...30, &$0)) }, holds: { level, count in
            let trend = AqiTrend.from(values: Array(repeating: level, count: count))
            return trend?.direction == .steady && trend?.magnitude == 0 && trend?.current == level
        })
    }

    /// Mirror the series (high becomes low): improving and worsening swap, the size of the move stays.
    func testMirroringTheSeriesSwapsImprovingAndWorsening() {
        forAll("mirror", { self.series(&$0, count: 2...30) }, holds: { values in
            let mirrored = values.map { 1_000 - $0 }
            guard let a = AqiTrend.from(values: values), let b = AqiTrend.from(values: mirrored) else { return false }
            let swapped: [AqiTrendDirection: AqiTrendDirection] = [.improving: .worsening, .worsening: .improving, .steady: .steady]
            // Thirds are not exact in binary, so a move landing on the threshold may tip either way.
            let onTheEdge = abs(a.magnitude - AqiTrend.steadyThreshold) < 1e-9
            return abs(a.magnitude - b.magnitude) < 1e-9 && (onTheEdge || swapped[a.direction] == b.direction)
        })
    }

    /// Adding the same amount to every reading changes the level, not the trend.
    func testShiftingEveryReadingChangesNothingButTheLevel() {
        forAll("shift", { (self.series(&$0, count: 2...30), Double(Gen.int(-100...100, &$0))) }, holds: { values, shift in
            guard let a = AqiTrend.from(values: values), let b = AqiTrend.from(values: values.map { $0 + shift }) else { return false }
            let onTheEdge = abs(a.magnitude - AqiTrend.steadyThreshold) < 1e-9
            return (onTheEdge || a.direction == b.direction) && abs(a.magnitude - b.magnitude) < 1e-9
                && abs(a.current + shift - b.current) < 1e-9
        })
    }

    /// Units do not matter: scale the readings and the threshold together and the verdict is the same.
    func testScalingReadingsAndThresholdTogetherKeepsTheVerdict() {
        forAll("scale", { (self.series(&$0, count: 2...30), Gen.element([0.25, 0.5, 2, 4, 1_024], &$0), Double(Gen.int(1...20, &$0))) }, holds: { values, k, threshold in
            guard let a = AqiTrend.from(values: values, steadyThreshold: threshold),
                  let b = AqiTrend.from(values: values.map { $0 * k }, steadyThreshold: threshold * k) else { return false }
            let onTheEdge = abs(a.magnitude - threshold) < 1e-9
            return (onTheEdge || a.direction == b.direction) && abs(a.magnitude * k - b.magnitude) < 1e-9 * k
        })
    }

    /// Only the two windows count: readings between them, and before them, cannot change the answer.
    func testReadingsOutsideTheTwoWindowsAreIgnored() {
        forAll("windows only", { rng -> ([Double], Int, Double) in
            let values = self.series(&rng, count: 9...30)
            // Indexes of the earlier window are [n-9, n-6); the recent one is [n-3, n).
            let n = values.count
            let free = Array(0..<(n - 9)) + [n - 6, n - 5, n - 4]
            return (values, Gen.element(free, &rng), Double(Gen.int(0...300, &rng)))
        }, holds: { values, index, replacement in
            var changed = values
            changed[index] = replacement
            return AqiTrend.from(values: values) == AqiTrend.from(values: changed)
        })
    }

    /// A stricter threshold can only turn "steady" into a direction, never the other way round.
    func testRaisingTheThresholdNeverCreatesMovement() {
        forAll("threshold monotonic", { (self.series(&$0, count: 2...30), Double(Gen.int(1...40, &$0)), Double(Gen.int(0...40, &$0))) }, holds: { values, low, extra in
            let strict = AqiTrend.from(values: values, steadyThreshold: low)!
            let lax = AqiTrend.from(values: values, steadyThreshold: low + extra)!
            return strict.magnitude == lax.magnitude && (lax.direction != .steady ? strict.direction == lax.direction : true)
        })
    }

    // MARK: - Relative threshold

    /// A tenth of the average: scales with the units, and is unreachable when there is nothing to scale.
    func testRelativeThresholdScalesWithTheReadings() {
        forAll("relative", { (self.series(&$0, count: 0...12), Gen.element([0.5, 2, 8, 1_000], &$0)) }, holds: { values, k in
            let base = AqiTrend.relativeThreshold(for: values)
            let scaled = AqiTrend.relativeThreshold(for: values.map { $0 * k })
            if values.reduce(0, +) <= 0 { return base == .greatestFiniteMagnitude && scaled == .greatestFiniteMagnitude }
            return base > 0 && abs(scaled - base * k) <= 1e-9 * max(1, scaled)
        })
    }

    /// An all-zero (unmeasured) series is never called a trend, with its own threshold.
    func testZeroSeriesIsNeverATrend() {
        forAll("zeros", { Gen.int(2...20, &$0) }, holds: { count in
            let zeros = [Double](repeating: 0, count: count)
            return AqiTrend.from(values: zeros, steadyThreshold: AqiTrend.relativeThreshold(for: zeros))?.direction == .steady
        })
    }

    /// The per-index entry point is the same function with the right threshold.
    func testAirIndexOverloadPicksTheRightThreshold() {
        forAll("overload", { (self.series(&$0, count: 2...30), Gen.element(AirIndexTypes.allCases, &$0)) }, holds: { values, type in
            let threshold = type == .aqi ? AqiTrend.steadyThreshold : AqiTrend.relativeThreshold(for: values)
            return AqiTrend.from(values: values, airIndexType: type) == AqiTrend.from(values: values, steadyThreshold: threshold)
        })
    }
}
