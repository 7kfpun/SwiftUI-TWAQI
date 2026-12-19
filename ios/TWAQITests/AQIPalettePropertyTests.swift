//
//  AQIPalettePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to AQIPaletteTests (PDD).
//

import XCTest
@testable import Taiwan_Air

final class AQIPalettePropertyTests: XCTestCase {
    private func freshDefaults() -> (UserDefaults, String) {
        let name = "AQIPalettePropertyTests-\(UUID().uuidString)"
        return (UserDefaults(suiteName: name)!, name)
    }

    private func randomColour(_ rng: inout SplitMix64) -> UInt32 {
        UInt32.random(in: 0...0xFFFFFF, using: &rng)
    }

    // MARK: - Contrast maths (WCAG)

    func testRatioIsSymmetricAndWithinOneToTwentyOne() {
        forAll("ratio bounds", { (self.randomColour(&$0), self.randomColour(&$0)) }, holds: { a, b in
            let r = AQIContrast.ratio(a, b)
            return abs(r - AQIContrast.ratio(b, a)) < 1e-12 && r >= 1 && r <= 21 + 1e-9
        })
    }

    func testRatioOfAColourWithItselfIsOne() {
        forAll("identity", { self.randomColour(&$0) }, holds: { AQIContrast.ratio($0, $0) == 1 })
    }

    func testLuminanceIsWithinZeroAndOne() {
        forAll("luminance", { self.randomColour(&$0) }, holds: { (0...1).contains(AQIContrast.luminance($0)) })
    }

    /// Black or white, the better of the two, and so always at least 4.5:1 on any background:
    /// the best of black and white is never worse than that (about 4.58:1 at the worst grey).
    func testLegibleTextIsBlackOrWhiteAndAlwaysPassesAA() {
        forAll("legible text", { self.randomColour(&$0) }, holds: { background in
            let text = AQIContrast.legibleText(on: background)
            let other: UInt32 = text == 0xFFFFFF ? 0x000000 : 0xFFFFFF
            return [0x000000, 0xFFFFFF].contains(text)
                && AQIContrast.ratio(text, background) >= AQIContrast.ratio(other, background)
                && AQIContrast.ratio(text, background) >= 4.5
        })
    }

    // MARK: - Stored choice and widget mirror

    /// Any stored string reads as a known palette or the default; never a crash, never a surprise.
    func testStoredTextIsAPaletteOrStandard() {
        let (defaults, name) = freshDefaults()
        defer { defaults.removePersistentDomain(forName: name) }
        forAll("stored text", { Gen.string(&$0) }, holds: { text in
            defaults.set(text, forKey: AQIPalette.defaultsKey)
            return AQIPalette.stored(in: defaults) == (AQIPalette(rawValue: text) ?? .standard)
        })
    }

    /// Mirroring any sequence of choices leaves the last one stored; each call reports a change exactly when the stored value moved.
    func testMirrorTracksTheLastChoiceAndReportsChangesExactly() {
        let (defaults, name) = freshDefaults()
        defer { defaults.removePersistentDomain(forName: name) }
        forAll("mirror sequence", { Gen.array(count: 1...8, &$0) { Gen.element(AQIPalette.allCases, &$0) } }, holds: { choices in
            defaults.removePersistentDomain(forName: name)
            var previous = AQIPalette.standard
            for choice in choices {
                let changed = AQIPalette.mirror(choice, to: defaults)
                if changed != (choice != previous) { return false }
                if AQIPalette.stored(in: defaults) != choice { return false }
                // Idempotent: mirroring the same choice again changes nothing.
                if AQIPalette.mirror(choice, to: defaults) { return false }
                previous = choice
            }
            return true
        })
    }

    // MARK: - The band colours

}
