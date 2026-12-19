//
//  DeepLinkPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to DeepLinkTests (PDD): URL build/parse round
//  trips, routing rules, push payloads and Home Screen quick actions. The
//  router, view-model and SettingsStore examples stay as examples (stateful UI
//  objects).
//

import XCTest
@testable import Taiwan_Air

final class DeepLinkPropertyTests: XCTestCase {
    private let proSources: [ProScreenSource] = [.helpRow, .onboarding, .widgetLocked, .deepLink]
    private let stationSources: [StationLinkSource] = [.control, .shortcut, .widget, .push, .quickAction, .deepLink]

    // MARK: - Round trips

    func testStationURLRoundTripsForEveryPositiveId() {
        forAll("station round trip", { (Gen.int(1...Int(Int32.max), &$0), Gen.element(self.stationSources, &$0)) }, holds: { id, source in
            guard let url = DeepLink.stationURL(stationId: id, source: source) else { return false }
            return DeepLink(url: url) == .station(id: id, source: source)
        })
    }

    func testProURLRoundTripsForEverySource() {
        for source in proSources {
            XCTAssertEqual(DeepLink.proURL(source: source).flatMap(DeepLink.init(url:)), .pro(source: source))
        }
    }

    /// A station link needs a positive id: zero and below are not links, though the URL builds.
    func testNonPositiveStationIdsAreNotLinks() {
        forAll("non-positive", { (-Gen.int(0...1_000_000, &$0), Gen.element(self.stationSources, &$0)) }, holds: { id, source in
            DeepLink.stationURL(stationId: id, source: source).flatMap(DeepLink.init(url:)) == nil
        })
    }

    /// Scheme and host are case-insensitive; an unknown or missing source never loses the link.
    func testCaseAndSourceAreForgiving() {
        forAll("forgiving", { (Gen.int(1...100_000, &$0), Gen.string(maxLength: 8, &$0).filter { $0.isLetter && $0.isASCII }, Gen.bool(&$0)) }, holds: { id, junk, upper in
            let scheme = upper ? "TWAQI" : "twaqi", host = upper ? "STATION" : "station"
            guard let url = URL(string: "\(scheme)://\(host)?id=\(id)&source=zz\(junk)") else { return true }
            return DeepLink(url: url) == .station(id: id, source: .deepLink)
        })
    }

    // MARK: - Arbitrary URLs

    /// Any URL at all: no crash, and nothing outside the twaqi scheme is ever a link.
    func testOnlyTheAppSchemeIsEverALink() {
        let schemes = ["twaqi", "TWAQI", "https", "http", "otherapp", "twaqi2"]
        let hosts = ["pro", "station", "help", "", "Pro"]
        forAll("any url", { rng in
            (Gen.element(schemes, &rng), Gen.element(hosts, &rng), Gen.element(["", "/", "/x", "//"], &rng),
             Gen.element(["", "?id=5", "?id=abc&source=push", "?source=widget_locked", "?id=-1"], &rng))
        }, holds: { scheme, host, path, query in
            guard let url = URL(string: "\(scheme)://\(host)\(path)\(query)") else { return true }
            guard let link = DeepLink(url: url) else { return true }
            return scheme.lowercased() == "twaqi" && ["pro", "station"].contains(host.lowercased()) && !path.contains("x")
                && (link.isPro == (host.lowercased() == "pro"))
        })
    }

    // MARK: - Routing

    /// A routed link is always a parsed link; pro links never route for a Pro reader; station links only for known ids.
    func testRoutingRules() {
        forAll("route", { rng in
            (Gen.int(-2...50, &rng), Gen.bool(&rng), Gen.element(Array(0...3), &rng), Gen.int(0...50, &rng))
        }, holds: { id, isPro, kind, known in
            let url: URL?
            switch kind {
            case 0: url = DeepLink.proURL(source: .widgetLocked)
            case 1: url = DeepLink.stationURL(stationId: id, source: .widget)
            case 2: url = URL(string: "twaqi://nothing")
            default: url = URL(string: "https://taiwanair.wahthefox.com/pro")
            }
            guard let url = url else { return true }
            let routed = DeepLink.route(url, isPro: isPro, isKnownStation: { $0 == known })
            switch kind {
            case 0: return (routed == nil) == isPro
            case 1: return (routed != nil) == (id > 0 && id == known) && (routed == nil || routed == DeepLink(url: url))
            default: return routed == nil
            }
        })
    }

    // MARK: - Push taps

    /// A numeric or string station id in the payload opens that station; the rest of the payload is ignored.
    func testPushPayloadWithAPositiveIdOpensItsStation() {
        forAll("push ok", { rng -> (Int, Int, [AnyHashable: Any]) in
            let id = Gen.int(1...Int(Int32.max), &rng)
            var info: [AnyHashable: Any] = ["gcm.message_id": Gen.string(&rng), "aps": ["alert": Gen.string(&rng)]]
            switch Gen.int(0...2, &rng) {
            case 0: info["station_id"] = String(id)
            case 1: info["station_id"] = NSNumber(value: id)
            default: info["station_id"] = " \(id) "
            }
            return (id, 0, info)
        }, holds: { id, _, info in
            DeepLink.pushTapURL(userInfo: info).flatMap(DeepLink.init(url:)) == .station(id: id, source: .push)
        })
    }

    func testPushPayloadWithoutAUsableIdOpensNothing() {
        let bad: [Any] = ["", "abc", "0", "-3", "1.5", ["x"], NSNull(), 0, -9, " "]
        forAll("push bad", { rng in (Gen.element(bad.indices.map { $0 }, &rng), Gen.bool(&rng)) }, holds: { index, hasKey in
            let info: [AnyHashable: Any] = hasKey ? ["station_id": bad[index]] : ["other": bad[index]]
            return DeepLink.pushTapURL(userInfo: info) == nil
        })
    }

    // MARK: - Quick actions

    private func favourites(_ rng: inout SplitMix64) -> [(id: Int, name: String)] {
        Gen.array(count: 0...10, &rng) { (Gen.int(-1...6, &$0), Gen.string(maxLength: 6, &$0)) }
    }

    /// Closest first, then at most three favourites, each once, in the order given, valid ids only.
    func testQuickActionsAreClosestThenTheFirstThreeValidDistinctFavourites() {
        forAll("quick actions", favourites, holds: { favourites in
            let items = QuickActions.items(favourites: favourites, closestTitle: "Closest")
            guard items.first?.type == QuickActions.closestType, items.count <= 1 + QuickActions.maxFavourites else { return false }
            var seen = Set<Int>()
            let expected = favourites.filter { $0.id > 0 && seen.insert($0.id).inserted }.prefix(QuickActions.maxFavourites)
            let targets = items.dropFirst().compactMap { QuickActions.target(forType: $0.type) }
            return targets == expected.map { .station($0.id) } && items.dropFirst().map(\.title) == expected.map(\.name)
        })
    }

    /// Every item's type reads back to its target; text that is not one of ours reads as nothing.
    func testQuickActionTypesRoundTripAndStrangersAreRejected() {
        forAll("target", { (Gen.int(-5...1_000_000, &$0), Gen.string(&$0)) }, holds: { id, text in
            let item = QuickActions.items(favourites: [(id, "n")], closestTitle: "c")
            let station = item.count > 1 ? QuickActions.target(forType: item[1].type) : nil
            return (id > 0 ? station == .station(id) : item.count == 1)
                && QuickActions.target(forType: QuickActions.closestType) == .closest
                && QuickActions.target(forType: text) == nil
        })
    }
}
