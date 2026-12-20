package com.kfpun.twaqi.forms

import com.kfpun.twaqi.cooperate.CooperateForm
import com.kfpun.twaqi.cooperate.CooperationType
import com.kfpun.twaqi.feedback.FeedbackForm
import com.kfpun.twaqi.feedback.FeedbackSubmission
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.boolean
import io.kotest.property.arbitrary.enum
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.map
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FormsPropertyTest {
    private val client =
        ClientInfo("com.example", "1.0", "1", "Pixel", "15", "phone", "en-US", "en", "en-US", "Asia/Taipei")
    private val word = Arb.int(1000..99999).map { "w$it" }
    private val anyText = Arb.string(0..10)

    @Test
    fun trimmedIsIdempotentAndNeverBlank() = prop {
        checkAll(pbt, anyText.orNull()) { text ->
            val once = FormText.trimmed(text)
            assertEquals(once, FormText.trimmed(once))
            assertTrue(once == null || (once.isNotEmpty() && once == once.trim()))
            assertEquals(text?.isBlank() ?: true, once == null)
        }
    }

    /** Anything shaped name@host.tld is an address, however it is padded; whitespace inside or a missing part is not. */
    @Test
    fun emailShapeAcceptsTheShapeAndRejectsBreakage() = prop {
        checkAll(pbt, word, word, word, Arb.int(0..2)) { local, host, tld, pad ->
            val address = "$local@$host.$tld"
            assertTrue(FormText.isValidEmail(address))
            assertTrue(FormText.isValidEmail(" ".repeat(pad) + address + " ".repeat(pad)))
            assertFalse(FormText.isValidEmail("$local@@$host.$tld"))
            assertFalse(FormText.isValidEmail("$local@$host"))
            assertFalse(FormText.isValidEmail("@$host.$tld"))
            assertFalse(FormText.isValidEmail("$local@.$host"))
            assertFalse(FormText.isValidEmail("$local @$host.$tld"))
            assertFalse(FormText.isValidEmail("$local@$host.$tld."))
        }
    }

    @Test
    fun emailCheckNeverThrows() = prop {
        checkAll(pbt, anyText) { text -> FormText.isValidEmail(text) }
    }

    private val cooperate = Arb.bind(
        Arb.enum<CooperationType>().orNull(),
        anyText,
        anyText,
        anyText,
        anyText,
        anyText,
        anyText,
        anyText
    ) { type, company, name, job, email, phone, site, message ->
        CooperateForm(type, company, name, job, email, phone, site, message)
    }

    /** A submission exists exactly when the form is complete, and it is then trimmed and free of blanks. */
    @Test
    fun cooperateSubmissionExistsIffCompleteAndIsTrimmed() = prop {
        checkAll(pbt, cooperate) { form ->
            val submission = form.submission(client)
            assertEquals(form.isComplete, submission != null)
            if (submission != null) {
                assertEquals(submission.company, submission.company.trim())
                assertTrue(submission.name.isNotEmpty() && submission.message.isNotEmpty())
                assertTrue(
                    listOf(submission.jobTitle, submission.phone, submission.website).all {
                        it == null ||
                            it.isNotBlank()
                    }
                )
                val json = submission.toJson()
                assertTrue(json.values.none { it is JsonNull })
                assertEquals(
                    setOf("cooperation_type", "company", "name", "email", "message", "platform", "archived"),
                    json.keys.filter {
                        it in
                            setOf("cooperation_type", "company", "name", "email", "message", "platform", "archived")
                    }.toSet()
                )
                assertEquals("android", submission.platform)
                assertFalse(submission.archived)
            }
        }
    }

    private val feedback = Arb.bind(
        Arb.int(-2..8).orNull(),
        anyText,
        anyText,
        Arb.boolean(),
        anyText,
        anyText
    ) { rating, message, other, interview, name, email ->
        FeedbackForm(rating, message, other, interview, name, email)
    }

    @Test
    fun feedbackSubmissionExistsIffCompleteWithRatingInRange() = prop {
        checkAll(pbt, feedback, anyText.orNull()) { form, anon ->
            val submission = form.submission(client, anon)
            assertEquals(form.isComplete, submission != null)
            if (submission != null) {
                assertTrue(submission.rating in 1..5)
                assertTrue(submission.message.isNotEmpty())
                assertEquals(anon, submission.metaJson?.get("anonymous_id"))
                assertTrue(submission.toJson().values.none { it is JsonNull })
                assertNotNull(submission.toJson()["rating"])
            } else {
                assertNull(submission)
            }
            assertEquals(form.email.isNotBlank() && !FormText.isValidEmail(form.email), form.showsEmailError)
        }
    }

    /** Whatever rating a caller passes, the stored one is a star count. */
    @Test
    fun ratingsAreClampedToFiveStars() = prop {
        checkAll(pbt, Arb.int(-100..100), Arb.int(-100..100)) { a, b ->
            fun stored(rating: Int) =
                FeedbackSubmission.make(rating, "m", null, false, null, "a@b.c", client, null).rating
            val (low, high) = minOf(a, b) to maxOf(a, b)
            assertTrue(stored(low) in 1..5 && stored(high) in 1..5)
            assertTrue(stored(low) <= stored(high))
        }
    }
}
