//
//  WidgetPagingPropertyTests.swift
//  TWAQITests
//
//  Property-based companion to WidgetPagingTests (PDD): the pager's page
//  list, wrap-around stepping and the 30-minute reset, for any state.
//

import XCTest
@testable import Taiwan_Air

final class WidgetPagingPropertyTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_793_000_000)

    /// Pages: the widget's own station first, then favourites in order, nobody twice.
    func testPageListIsFirstThenFavouritesWithoutRepeats() {
        forAll("pages", { rng in
            (Gen.int(0...3, &rng) == 0 ? nil : Gen.int(1...6, &rng), Gen.array(count: 0...8, &rng) { Gen.int(1...6, &$0) })
        }, holds: { defaultId, favourites in
            let pages = WidgetPaging.pageIds(defaultId: defaultId, favouriteIds: favourites)
            var seen = Set<Int>()
            let expected = (defaultId.map { [$0] } ?? []) + favourites
            return Set(pages).count == pages.count && pages == expected.filter { seen.insert($0).inserted }
                && (defaultId == nil || pages.first == defaultId)
        })
    }

    /// Stepping always lands on a real page, and a full lap (count steps) returns to the start, either way round.
    func testSteppingWrapsAndALapReturns() {
        forAll("wrap", { (Gen.int(1...12, &$0), Gen.int(0...11, &$0), Gen.element([-1, 1], &$0)) }, holds: { count, start, step in
            let page = start % count
            var cursor = page
            for _ in 0..<count {
                cursor = WidgetPaging.page(from: cursor, step: step, count: count)
                if !(0..<count).contains(cursor) { return false }
            }
            return cursor == page && WidgetPaging.page(from: WidgetPaging.page(from: page, step: 1, count: count), step: -1, count: count) == page
        })
    }

    private func state(_ rng: inout SplitMix64, pages: [Int]) -> WidgetPageState {
        WidgetPageState(
            stationId: Gen.int(0...3, &rng) == 0 ? nil : Gen.int(1...8, &rng),
            tappedAt: Gen.int(0...3, &rng) == 0 ? nil : now.addingTimeInterval(-Gen.double(-60...7_200, &rng)))
    }

    /// The page shown is always a valid one; once the reset interval has passed, it is the default page.
    func testCurrentPageIsValidAndResetsWhenOld() {
        forAll("current", { rng -> ([Int], WidgetPageState) in
            let pages = WidgetPaging.pageIds(defaultId: Gen.int(1...8, &rng), favouriteIds: Gen.array(count: 0...5, &rng) { Gen.int(1...8, &$0) })
            return (pages, self.state(&rng, pages: pages))
        }, holds: { pages, state in
            let page = WidgetPaging.currentPage(state, pageIds: pages, now: self.now)
            guard pages.indices.contains(page) else { return false }
            if let tapped = state.tappedAt, self.now.timeIntervalSince(tapped) >= WidgetPaging.resetInterval { return page == 0 }
            return true
        })
    }

    /// Tapping to any page and reading it back shows that page (while fresh); a reset date, when there is one, is a reset interval after the tap.
    func testPagingToAPageShowsIt() {
        forAll("page to", { rng -> ([Int], Int) in
            let pages = WidgetPaging.pageIds(defaultId: Gen.int(1...8, &rng), favouriteIds: Gen.array(count: 0...5, &rng) { Gen.int(1...8, &$0) })
            return (pages, Gen.int(0...(pages.count - 1), &rng))
        }, holds: { pages, page in
            let moved = WidgetPaging.paged(WidgetPageState(), to: WidgetPaging.target(ofPage: page, in: pages), now: self.now)
            let later = self.now.addingTimeInterval(WidgetPaging.resetInterval - 1)
            guard WidgetPaging.currentPage(moved, pageIds: pages, now: later) == page else { return false }
            let reset = WidgetPaging.resetDate(moved, pageIds: pages, now: self.now)
            return page == 0 ? reset == nil : reset == self.now.addingTimeInterval(WidgetPaging.resetInterval)
        })
    }

    /// Cycling the index visits every index once per lap, from wherever it starts.
    func testIndexCycleIsOneLapOfEveryIndex() {
        forAll("index cycle", { Gen.element(AirIndexTypes.allCases, &$0) }, holds: { start in
            var seen = [start], cursor = start
            for _ in 1..<AirIndexTypes.allCases.count { cursor = WidgetPaging.nextIndex(after: cursor); seen.append(cursor) }
            return Set(seen).count == AirIndexTypes.allCases.count && WidgetPaging.nextIndex(after: cursor) == start
        })
    }
}
