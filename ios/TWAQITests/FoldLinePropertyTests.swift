//
//  FoldLinePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to FoldLineTests (PDD).
//

import XCTest
@testable import Taiwan_Air

final class FoldLinePropertyTests: XCTestCase {
    private struct Case: CustomStringConvertible {
        let foldX: CGFloat?
        let frame: CGRect
        var description: String { "foldX=\(String(describing: foldX)) frame=\(frame)" }
    }

    /// Whole-number geometry keeps the arithmetic exact.
    private func generate(_ rng: inout SplitMix64) -> Case {
        let frame = CGRect(
            x: CGFloat(Gen.int(-200...800, &rng)), y: 0,
            width: CGFloat(Gen.int(0...1_400, &rng)), height: 668)
        let fold: CGFloat? = Gen.int(0...9, &rng) == 0 ? nil : CGFloat(Gen.int(-200...2_000, &rng))
        return Case(foldX: fold, frame: frame)
    }

    /// A pane is never narrower than the minimum on either side of the fold, and it ends on the fold.
    func testAnAnswerLeavesBothPanesWideEnoughAndEndsOnTheFold() {
        forAll("both panes", generate, holds: { c in
            guard let width = FoldLine.leadingWidth(foldX: c.foldX, in: c.frame) else { return true }
            return width >= FoldLine.minimumPaneWidth
                && c.frame.width - width >= FoldLine.minimumPaneWidth
                && c.frame.minX + width == c.foldX
        })
    }

    /// No fold, no answer.
    func testNoFoldNeverAnswers() {
        forAll("no fold", generate, holds: { FoldLine.leadingWidth(foldX: nil, in: $0.frame) == nil })
    }

    /// Where the container sits in the window does not matter, only the fold's place within it.
    func testAnswerIsInvariantUnderMovingTheWholeScene() {
        forAll("translation", { (self.generate(&$0), CGFloat(Gen.int(-500...500, &$0))) }, holds: { c, dx in
            let moved = c.frame.offsetBy(dx: dx, dy: 0)
            return FoldLine.leadingWidth(foldX: c.foldX, in: c.frame)
                == FoldLine.leadingWidth(foldX: c.foldX.map { $0 + dx }, in: moved)
        })
    }

    /// A container too narrow to hold two panes never follows the fold.
    func testContainerNarrowerThanTwoPanesIgnoresTheFold() {
        forAll("narrow", { rng in
            (CGFloat(Gen.int(0...Int(FoldLine.minimumPaneWidth) * 2 - 1, &rng)), CGFloat(Gen.int(-500...2_000, &rng)))
        }, holds: { width, fold in
            FoldLine.leadingWidth(foldX: fold, in: CGRect(x: 0, y: 0, width: width, height: 668)) == nil
        })
    }

    /// Reference model: the answer exists exactly when the fold lies in the middle band of the container.
    func testAnswerExistsExactlyWhenTheFoldIsInTheMiddleBand() {
        forAll("middle band", generate, holds: { c in
            guard let fold = c.foldX else { return true }
            let inBand = fold >= c.frame.minX + FoldLine.minimumPaneWidth
                && fold <= c.frame.maxX - FoldLine.minimumPaneWidth
            return (FoldLine.leadingWidth(foldX: fold, in: c.frame) != nil) == inBand
        })
    }
}
