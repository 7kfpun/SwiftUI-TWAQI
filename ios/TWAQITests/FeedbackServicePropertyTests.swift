//
//  FeedbackServicePropertyTests.swift
//  TWAQITests
//
//  Property-based companion to FeedbackServiceTests (PDD): trimming, rating
//  clamp, e-mail check and the create-only request, over generated text.
//

import XCTest
@testable import Taiwan_Air

final class FeedbackServicePropertyTests: XCTestCase {
    private let whitespace = [" ", "\n", "\t", "  ", " \n "]

    /// Free text with random whitespace round it.
    private func padded(_ rng: inout SplitMix64) -> String {
        Gen.element(whitespace, &rng) + Gen.string(&rng) + Gen.element(whitespace, &rng)
    }

    // MARK: - trimmed

    func testTrimmedIsNilExactlyForBlankAndOtherwiseTrimmedAndIdempotent() {
        forAll("trimmed", { rng in Gen.int(0...4, &rng) == 0 ? nil : self.padded(&rng) }, holds: { text in
            let result = FeedbackSubmission.trimmed(text)
            let isBlank = text?.allSatisfy { $0.isWhitespace || $0.isNewline } ?? true
            guard let value = result else { return isBlank }
            return !isBlank
                && value == value.trimmingCharacters(in: .whitespacesAndNewlines)
                && FeedbackSubmission.trimmed(value) == value
                && (text ?? "").contains(value)
        })
    }

    // MARK: - make

    private func make(_ rating: Int, _ message: String, _ other: String?, _ name: String?, _ email: String, _ interest: Bool) -> FeedbackSubmission {
        FeedbackSubmission.make(rating: rating, message: message, otherFeedback: other, interviewInterest: interest, name: name, email: email)
    }

    /// The rating is always 1...5; a rating already in range is untouched; out of range lands on the nearest end.
    func testRatingIsClampedToTheNearestStar() {
        forAll("rating", { Gen.int(-1_000...1_000, &$0) }, holds: { rating in
            let made = self.make(rating, "m", nil, nil, "a@example.com", false)
            return made.rating == min(5, max(1, rating))
        })
    }

    func testMakeKeepsContentTrimsAndOmitsBlanks() {
        forAll("make", { rng in
            (self.padded(&rng), Gen.int(0...2, &rng) == 0 ? nil : self.padded(&rng), Gen.int(0...2, &rng) == 0 ? nil : self.padded(&rng),
             self.padded(&rng), Gen.bool(&rng))
        }, holds: { message, other, name, email, interest in
            let made = self.make(3, message, other, name, email, interest)
            func clean(_ text: String?) -> String? {
                guard let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
                return t
            }
            return made.message == (clean(message) ?? "")
                && made.otherFeedback == clean(other)
                && made.name == clean(name)
                && made.email == (clean(email) ?? "")
                && made.interviewInterest == interest
        })
    }

    /// Encoded form: the server-owned fields are never sent, absent optionals are omitted (not null, not ""), and the text survives JSON.
    func testEncodingOmitsServerFieldsAndBlankOptionalsAndKeepsText() {
        forAll("encode", { rng in
            (Gen.string(&rng), Gen.int(0...2, &rng) == 0 ? nil : Gen.string(&rng), Gen.int(0...2, &rng) == 0 ? nil : Gen.string(&rng))
        }, holds: { message, other, name in
            let made = self.make(4, message, other, name, "a@example.com", true)
            let data = try JSONEncoder().encode(made)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            guard object["status"] == nil, object["archived"] == nil else { return false }
            if object["other_feedback"] != nil, made.otherFeedback == nil { return false }
            if let value = object["other_feedback"] as? String, value.isEmpty { return false }
            if let name = object["name"] as? String, name.isEmpty { return false }
            return object["message"] as? String == made.message && object["rating"] as? Int == 4
        })
    }

    // MARK: - isValidEmail

    private let atoms = ["a", "b.c", "me", "x_y", "名", "1", "o'brien"]

    func testAddressesBuiltInTheUsualShapeAreValidWhateverTheirPadding() {
        forAll("valid", { rng in
            (Gen.element(self.atoms, &rng), Gen.element(["example.com", "mail.example.co.uk", "a.b"], &rng),
             Gen.element(["", " ", "\n", " \t "], &rng))
        }, holds: { local, domain, pad in
            FeedbackSubmission.isValidEmail("\(pad)\(local)@\(domain)\(pad)")
        })
    }

    /// Whatever else it looks like, text without exactly one "@", with inner whitespace, or with a dot only at the domain's edge is rejected.
    func testMalformedAddressesAreRejected() {
        forAll("invalid", { rng in
            (Gen.element(self.atoms, &rng), Gen.element(["example.com", "x.y"], &rng), Gen.int(0...5, &rng))
        }, holds: { local, domain, kind in
            let bad: String
            switch kind {
            case 0: bad = "\(local)\(domain)"                    // no @
            case 1: bad = "\(local)@@\(domain)"                  // two @
            case 2: bad = "\(local)@x@\(domain)"                 // three parts
            case 3: bad = "@\(domain)"                           // no local part
            case 4: bad = "\(local) x@\(domain)"                 // inner whitespace
            default: bad = "\(local)@.\(domain)"                 // domain starts with a dot
            }
            return !FeedbackSubmission.isValidEmail(bad)
        })
    }

    /// Nothing the user can type makes the check crash, and a valid answer survives surrounding whitespace.
    func testValidityIgnoresOuterWhitespaceForAnyText() {
        forAll("outer whitespace", { rng in (self.padded(&rng), Gen.element(self.whitespace, &rng)) }, holds: { text, pad in
            FeedbackSubmission.isValidEmail(text) == FeedbackSubmission.isValidEmail(pad + text + pad)
        })
    }

    // MARK: - Request

}
