//
//  PropertyTesting.swift
//  TWAQITests
//
//  A tiny property-based testing helper (PDD): a seeded generator and
//  `forAll`, with no dependency. The example tests stay as the readable spec;
//  the *PropertyTests files add invariants over generated inputs.
//
//  Deterministic by design: every run uses the same seed unless
//  `PBT_SEED` is set in the environment, and a failure prints the seed, the
//  case number and the input, so it can be replayed.
//

import XCTest

/// SplitMix64: small, fast, and the same sequence on every platform.
struct SplitMix64: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed
    }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

enum PBT {
    /// Fixed so CI is reproducible; override with `PBT_SEED=<number>` to explore.
    static let defaultSeed: UInt64 = 0x7A0A_2026
    static let defaultCount = 200

    static var seed: UInt64 {
        ProcessInfo.processInfo.environment["PBT_SEED"].flatMap { UInt64($0) } ?? defaultSeed
    }
}

/// Runs `property` on `count` generated inputs. The first input that makes it
/// return false (or throw) fails the test, naming the seed, the case number
/// and the input.
func forAll<T>(
    _ label: String = "",
    count: Int = PBT.defaultCount,
    seed: UInt64 = PBT.seed,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ generate: (inout SplitMix64) -> T,
    holds property: (T) throws -> Bool
) {
    var rng = SplitMix64(seed: seed)
    for index in 0..<count {
        let input = generate(&rng)
        do {
            if try !property(input) {
                XCTFail("Property \(label) failed (seed \(seed), case \(index)) for input: \(input)", file: file, line: line)
                return
            }
        } catch {
            XCTFail("Property \(label) threw \(error) (seed \(seed), case \(index)) for input: \(input)", file: file, line: line)
            return
        }
    }
}

/// Generators. All take the shared generator so a run is one reproducible stream.
enum Gen {
    static func int(_ range: ClosedRange<Int>, _ rng: inout SplitMix64) -> Int {
        Int.random(in: range, using: &rng)
    }

    static func double(_ range: ClosedRange<Double>, _ rng: inout SplitMix64) -> Double {
        Double.random(in: range, using: &rng)
    }

    static func bool(_ rng: inout SplitMix64) -> Bool {
        Bool.random(using: &rng)
    }

    static func element<C: RandomAccessCollection>(_ collection: C, _ rng: inout SplitMix64) -> C.Element {
        collection[collection.index(collection.startIndex, offsetBy: Int.random(in: 0..<collection.count, using: &rng))]
    }

    /// Mostly values in `range`, with the endpoints and just outside them
    /// over-represented, because boundaries are where logic breaks.
    static func edgy(_ range: ClosedRange<Double>, _ rng: inout SplitMix64) -> Double {
        switch Int.random(in: 0..<10, using: &rng) {
        case 0: return range.lowerBound
        case 1: return range.upperBound
        case 2: return range.lowerBound - 1
        case 3: return range.upperBound + 1
        default: return Double.random(in: range, using: &rng)
        }
    }

    static func array<T>(
        count: ClosedRange<Int>,
        _ rng: inout SplitMix64,
        _ element: (inout SplitMix64) -> T
    ) -> [T] {
        (0..<Int.random(in: count, using: &rng)).map { _ in element(&rng) }
    }

    /// Text drawn from a mixed alphabet (ASCII, CJK, emoji, whitespace, punctuation).
    static func string(maxLength: Int = 24, _ rng: inout SplitMix64) -> String {
        let alphabet = Array("abcXYZ019 _-./:,;'\"\\{}[]<>%&=+?#@!臺北市空氣品質測站🌫️\n\t")
        return String((0..<Int.random(in: 0...maxLength, using: &rng)).map { _ in alphabet[Int.random(in: 0..<alphabet.count, using: &rng)] })
    }

    /// A date `offset` seconds either side of `anchor`.
    static func date(around anchor: Date, within seconds: Double, _ rng: inout SplitMix64) -> Date {
        anchor.addingTimeInterval(Double.random(in: -seconds...seconds, using: &rng))
    }
}

/// Taiwan-local calendar: all Taiwan-local logic in the app uses Asia/Taipei.
let taipeiCalendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Taipei")!
    return calendar
}()

/// Checks the helper itself: the same seed gives the same stream, and every case runs.
final class PropertyTestingTests: XCTestCase {
    func testSameSeedGivesSameStream() {
        var a = SplitMix64(seed: 42)
        var b = SplitMix64(seed: 42)
        XCTAssertEqual((0..<50).map { _ in a.next() }, (0..<50).map { _ in b.next() })
        var c = SplitMix64(seed: 43)
        var d = SplitMix64(seed: 42)
        XCTAssertNotEqual((0..<5).map { _ in d.next() }, (0..<5).map { _ in c.next() })
    }

    func testForAllRunsEveryCase() {
        var runs = 0
        forAll("counts", count: 37, { Gen.int(0...9, &$0) }, holds: { _ in runs += 1; return true })
        XCTAssertEqual(runs, 37)
    }

    func testGeneratorsStayInRange() {
        forAll("ranges", { rng in (Gen.int(-5...5, &rng), Gen.double(1...2, &rng), Gen.edgy(0...10, &rng)) }, holds: { a, b, c in
            (-5...5).contains(a) && (1...2).contains(b) && (-1...11).contains(c)
        })
    }
}
