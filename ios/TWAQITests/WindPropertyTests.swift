//
//  WindPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to WindTests (PDD): compass names, Beaufort
//  descriptors and arrow strength for any bearing and speed. Bearings come
//  from JSON numbers, so they are finite.
//

import SwiftUI
import XCTest
@testable import Taiwan_Air

final class WindPropertyTests: XCTestCase {
    private let names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]

    private func bearing(_ rng: inout SplitMix64) -> Double {
        Gen.bool(&rng) ? Gen.double(-1_000...1_000, &rng) : Double(Gen.int(-80...80, &rng)) * 11.25
    }

    /// Any finite bearing names one of the sixteen points; calm names none.
    func testAnyBearingNamesAPointAndCalmNamesNone() {
        forAll("names", { (self.bearing(&$0), Gen.edgy(0...12, &$0)) }, holds: { direction, speed in
            let wind = Wind(direction: direction, speed: speed)
            return wind.isCalm ? wind.compassPoint == "—" : self.names.contains(wind.compassPoint)
        })
    }

    /// The named point is the nearest one: its centre is within half a step (11.25°) of the bearing.
    func testNamedPointIsWithinHalfAStepOfTheBearing() {
        forAll("nearest point", { self.bearing(&$0) }, holds: { direction in
            let name = Wind(direction: direction, speed: 2).compassPoint
            guard let index = self.names.firstIndex(of: name) else { return false }
            let raw = abs(direction - Double(index) * 22.5).truncatingRemainder(dividingBy: 360)
            return min(raw, 360 - raw) <= 11.25 + 1e-9
        })
    }

    /// A full turn changes nothing, and half a turn lands on the opposite point (eight places round the list).
    func testBearingsArePeriodicAndOppositesAreEightApart() {
        forAll("periodic", { (self.bearing(&$0), Gen.int(-3...3, &$0)) }, holds: { direction, turns in
            let point = Wind(direction: direction, speed: 2).compassPoint
            let turned = Wind(direction: direction + 360 * Double(turns), speed: 2).compassPoint
            let opposite = Wind(direction: direction + 180, speed: 2).compassPoint
            guard let a = self.names.firstIndex(of: point), let b = self.names.firstIndex(of: opposite) else { return false }
            // Tolerance for a bearing sitting exactly on the half-step edge, which floating point may tip either way.
            return (turned == point || abs(direction.truncatingRemainder(dividingBy: 22.5).magnitude - 11.25) < 1e-6) && (a + 8) % 16 == b
        })
    }

    /// Arrow strength stays between 0 and 1, never falls as the wind picks up, is zero for calm and one from a strong breeze on.
    func testStrengthIsBoundedAndMonotonic() {
        forAll("strength", { (Gen.edgy(-2...20, &$0), Gen.double(0...20, &$0)) }, holds: { speed, extra in
            let s = Wind(direction: 0, speed: speed).strengthFraction
            let faster = Wind(direction: 0, speed: speed + extra).strengthFraction
            return (0...1).contains(s) && faster >= s
                && (speed > 0 || s == 0) && (speed < Wind.strongBreezeThreshold || s == 1)
        })
    }

}
