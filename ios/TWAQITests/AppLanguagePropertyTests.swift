//
//  AppLanguagePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to AppLanguageTests (PDD): the stored choice, the
//  widget mirror, and the text rules around on-device translation. Only the
//  pure parts; the strings-file and Bundle checks stay as examples.
//

import XCTest
@testable import Taiwan_Air

final class AppLanguagePropertyTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!

    override func setUp() {
        super.setUp()
        suiteName = "AppLanguagePropertyTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    // MARK: - Stored choice and mirror

    /// Whatever text is stored, reading it back never crashes and gives one of the known choices.
    func testAnyStoredTextReadsAsAKnownLanguage() {
        forAll("stored text", { Gen.string(&$0) }, holds: { text in
            self.defaults.set(text, forKey: AppLanguage.defaultsKey)
            return AppLanguage.allCases.contains(AppLanguage.stored(in: self.defaults))
        })
    }

    /// Mirroring a run of choices leaves the last one; each call reports a change only when the value moved; system leaves no key.
    func testMirrorTracksTheLastChoice() {
        forAll("mirror sequence", { Gen.array(count: 1...8, &$0) { Gen.element(AppLanguage.allCases, &$0) } }, holds: { choices in
            self.defaults.removePersistentDomain(forName: self.suiteName)
            var previous = AppLanguage.system
            for choice in choices {
                if AppLanguage.mirror(choice, to: self.defaults) != (choice != previous) { return false }
                if AppLanguage.stored(in: self.defaults) != choice { return false }
                if AppLanguage.mirror(choice, to: self.defaults) { return false }
                previous = choice
            }
            return (self.defaults.object(forKey: AppLanguage.defaultsKey) == nil) == (choices.last! == .system)
        })
    }

    // MARK: - Translation text rules

    private let enders: Set<Character> = ["。", "！", "？", "；", "\n"]

    /// Forecast text in the shapes it arrives in: Chinese sentences, line breaks, digits, stray Latin, nothing.
    private func forecastText(_ rng: inout SplitMix64) -> String {
        let pieces = ["今日", "東北季風", "影響", "。", "！", "？", "；", "\n", "1. ", "O3", "，", " ", "good", "🌫️", "臺北"]
        return (0..<Gen.int(0...30, &rng)).map { _ in Gen.element(pieces, &rng) }.joined()
    }

    func testSegmentsJoinBackToTheOriginalAndSplitOnlyAfterEnders() {
        forAll("segments", forecastText, holds: { text in
            let segments = OnDeviceTranslation.segments(text)
            guard segments.joined() == text, segments.allSatisfy({ !$0.isEmpty }) else { return false }
            // A segment ends at its first ender; only the last may end without one.
            for (index, segment) in segments.enumerated() {
                let firstEnder = segment.firstIndex(where: { self.enders.contains($0) })
                if let firstEnder = firstEnder {
                    if segment.index(after: firstEnder) != segment.endIndex { return false }
                } else if index != segments.count - 1 {
                    return false
                }
            }
            return true
        })
    }

    /// Splitting is stable: splitting a segment again returns it whole.
    func testSegmentsAreIdempotent() {
        forAll("idempotent", forecastText, holds: { text in
            OnDeviceTranslation.segments(text).allSatisfy { OnDeviceTranslation.segments($0) == [$0] }
        })
    }

    func testLeadingSegmentsAreTheShortestCoveringPrefix() {
        forAll("leading", { rng in
            (Gen.array(count: 0...8, &rng) { Gen.string(maxLength: 12, &$0) }, Gen.int(1...80, &rng))
        }, holds: { segments, characters in
            let taken = OnDeviceTranslation.leadingSegments(segments, characters: characters)
            guard Array(segments.prefix(taken.count)) == taken else { return false }
            if segments.isEmpty { return taken.isEmpty }
            guard taken.count >= 1 else { return false }
            let covered = taken.reduce(0) { $0 + $1.count }
            // Never more than needed: without its last segment the prefix is still short of the budget.
            guard covered - taken.last!.count < characters else { return false }
            // Stopping short of the whole list means the budget was reached.
            return taken.count == segments.count || covered >= characters
        })
    }

    /// Whatever the budget, even zero or negative, the first segment is always taken.
    func testLeadingSegmentsAlwaysTakeAtLeastOne() {
        forAll("leading min one", { (Gen.array(count: 1...5, &$0) { Gen.string(maxLength: 6, &$0) }, Gen.int(-5...5, &$0)) }, holds: { segments, characters in
            OnDeviceTranslation.leadingSegments(segments, characters: characters).count >= 1
        })
    }

    func testTranslatableKeepsOnlyChineseOnceEachInOrder() {
        let pool = ["板橋區", "Banqiao", "", "42-6", "新店區", "臺北", "abc 市", "🌫️"]
        forAll("translatable", { Gen.array(count: 0...12, &$0) { Gen.element(pool, &$0) } }, holds: { texts in
            let result = OnDeviceTranslation.translatable(texts)
            guard result.allSatisfy(OnDeviceTranslation.needsTranslation), Set(result).count == result.count else { return false }
            // Order of first appearance, and nothing worth sending was dropped.
            var seen = Set<String>()
            let expected = texts.filter { OnDeviceTranslation.needsTranslation($0) && seen.insert($0).inserted }
            return result == expected && OnDeviceTranslation.translatable(result) == result
        })
    }

    // MARK: - Place names

    /// 台 and 臺 are the same place: normalising is idempotent and leaves no 台 behind.
    func testNormaliseIsIdempotentAndRemovesTheSimplifiedForm() {
        forAll("normalise", { rng in Gen.string(&rng) + (Gen.bool(&rng) ? "台北市" : "") }, holds: { name in
            let once = TaiwanPlaceNames.normalise(name)
            return TaiwanPlaceNames.normalise(once) == once && !once.contains("台")
        })
    }

    /// A name written either way finds the same entry, and surrounding whitespace does not matter.
    func testLookupIgnoresVariantAndWhitespace() {
        let counties = Array(TaiwanPlaceNames.counties.keys)
        forAll("variant lookup", { rng in (Gen.element(counties, &rng), Gen.string(maxLength: 3, &rng).filter(\.isWhitespace)) }, holds: { county, space in
            let variant = county.replacingOccurrences(of: "臺", with: "台")
            return TaiwanPlaceNames.county(variant) == TaiwanPlaceNames.county(county)
                && TaiwanPlaceNames.county(space + county + space) == TaiwanPlaceNames.county(county)
                && TaiwanPlaceNames.county(county) != nil
        })
    }
}
