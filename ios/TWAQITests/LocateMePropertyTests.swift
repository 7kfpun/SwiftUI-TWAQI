//
//  LocateMePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to LocateMeTests (PDD): the locate-me button's
//  state machine and the map maths (nearest station, zoom, halo).
//

import CoreLocation
import XCTest
@testable import Taiwan_Air

final class LocateMePropertyTests: XCTestCase {
    // MARK: - Button state machine

    // MARK: - Access

    // MARK: - Nearest station

    private typealias Point = (id: Int, latitude: Double, longitude: Double)

    private func points(_ rng: inout SplitMix64, count: ClosedRange<Int> = 0...20) -> [Point] {
        Gen.array(count: count, &rng) { Gen.int(1...10_000, &$0) }.enumerated().map { index, _ in
            (id: index + 1, latitude: Gen.double(21.8...25.4, &rng), longitude: Gen.double(119.3...122.1, &rng))
        }
    }

    private func here(_ rng: inout SplitMix64) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: Gen.double(21.8...25.4, &rng), longitude: Gen.double(119.3...122.1, &rng))
    }

    /// Great-circle distance, written out, as an independent reference for CLLocation.
    private func haversine(_ a: CLLocationCoordinate2D, _ b: Point) -> Double {
        let r = 6_371_000.0, p1 = a.latitude * .pi / 180, p2 = b.latitude * .pi / 180
        let dp = p2 - p1, dl = (b.longitude - a.longitude) * .pi / 180
        let h = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * r * asin(min(1, h.squareRoot()))
    }

    /// Against a plain haversine model: the answer is a real station, no station is meaningfully closer, and the list order is irrelevant.
    func testNearestAgreesWithAHaversineReferenceWhateverTheOrder() {
        forAll("nearest", { rng -> (CLLocationCoordinate2D, [Point], [Point]) in
            let stations = self.points(&rng)
            return (self.here(&rng), stations, stations.shuffled(using: &rng))
        }, holds: { origin, stations, shuffled in
            guard let nearest = LocateMe.nearest(to: origin, in: stations), let again = LocateMe.nearest(to: origin, in: shuffled) else {
                return stations.isEmpty
            }
            guard let chosen = stations.first(where: { $0.id == nearest.id }) else { return false }
            let best = stations.map { self.haversine(origin, $0) }.min()!
            // CLLocation uses an ellipsoid, so allow 0.5 % plus a few metres against the sphere.
            return self.haversine(origin, chosen) <= best * 1.005 + 10
                && abs(nearest.distance - again.distance) <= nearest.distance * 0.005 + 10
        })
    }

    // MARK: - Zoom

    /// Always inside the allowed zoom range, and never zoomed further in for a farther station.
    func testZoomIsClampedAndMonotonicInDistance() {
        forAll("zoom", { (Gen.double(21.8...25.4, &$0), Gen.double(0.5...600_000, &$0), Gen.double(0.5...600_000, &$0)) }, holds: { lat, a, b in
            let (near, far) = (min(a, b), max(a, b))
            let zNear = LocateMe.zoom(latitude: lat, nearestStationDistance: near)
            let zFar = LocateMe.zoom(latitude: lat, nearestStationDistance: far)
            return (LocateMe.minZoom...LocateMe.maxZoom).contains(zNear) && (LocateMe.minZoom...LocateMe.maxZoom).contains(zFar) && zNear >= zFar
        })
    }

    /// No usable distance keeps the default zoom, whatever the latitude.
    func testZoomWithoutADistanceIsTheDefault() {
        forAll("default zoom", { (Gen.double(-80...80, &$0), Gen.element([nil, 0, -5], &$0)) }, holds: { lat, distance in
            LocateMe.zoom(latitude: lat, nearestStationDistance: distance) == 13
        })
    }

    // MARK: - Halo

    /// No fix, no halo; otherwise the radius is clamped to its visible range and never shrinks as accuracy worsens.
    func testHaloIsClampedAndMonotonic() {
        forAll("halo", { (Gen.double(-10...100_000, &$0), Gen.double(0...100_000, &$0)) }, holds: { accuracy, extra in
            guard let radius = LocateMe.haloRadius(horizontalAccuracy: accuracy) else { return accuracy < 0 }
            guard accuracy >= 0, (20.0...1_500.0).contains(radius) else { return false }
            return (LocateMe.haloRadius(horizontalAccuracy: accuracy + extra) ?? 0) >= radius
        })
    }

    // MARK: - Compass orientation

}
