package com.kfpun.twaqi.review

import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewPolicyPropertyTest {
    /** Exactly one open in every run of twenty asks for a review, and never before the first open. */
    @Test
    fun oneRequestPerInterval() = prop {
        checkAll(pbt, Arb.int(0..5000)) { start ->
            val window = (start + 1..start + ReviewPolicy.REVIEW_REQUEST_INTERVAL)
            assertEquals(1, window.count(ReviewPolicy::shouldRequestReview))
        }
        checkAll(pbt, Arb.int(-100..0)) { count -> assertFalse(ReviewPolicy.shouldRequestReview(count)) }
    }

    /** The open counter climbs by one each time, even from a corrupt negative value. */
    @Test
    fun counterAlwaysClimbsByOne() = prop {
        checkAll(pbt, Arb.int(-50..500), Arb.int(1..30)) { initial, opens ->
            val store = object : AppOpenStore {
                override var appOpenedCount = initial
            }
            val counter = AppOpenCounter(store)
            val seen = List(opens) { counter.recordAppOpen() }
            seen.zipWithNext { previous, next -> assertEquals(previous + 1, next) }
            if (initial <= 0) assertEquals(1, seen.first())
            assertEquals(seen.last(), store.appOpenedCount)
        }
    }
}
