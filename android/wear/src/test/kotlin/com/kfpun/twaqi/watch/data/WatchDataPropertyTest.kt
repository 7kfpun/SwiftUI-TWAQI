package com.kfpun.twaqi.watch.data

import com.kfpun.twaqi.data.model.AirIndexType
import com.kfpun.twaqi.data.model.AirLevel
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.enum
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchDataPropertyTest {
    private val now = Instant.parse("2026-11-04T06:00:00Z")

    private fun time(minutesAgo: Int): String =
        java.time.LocalDateTime.ofInstant(now.minusSeconds(minutesAgo * 60L), java.time.ZoneId.of("Asia/Taipei"))
            .toString().replace('T', ' ').let { if (it.length == 16) "$it:00" else it }

    private val reading: Arb<WatchReading> = Arb.bind(
        Arb.int(1..5),
        finite(0.0, 400.0),
        finite(0.0, 400.0),
        Arb.int(-60..600),
        Arb.string(0..4).orNull()
    ) { id, aqi, pm, ago, county ->
        WatchReading(
            id, "c$id", "n", "名", aqi, pm, pm, pm, pm / 100, pm, pm, aqi % 360, pm % 20,
            time(
                ago
            ),
            24.0, 121.0, county, county, null
        )
    }

    @Test
    fun readingsSurviveTheWatchWire() = prop {
        checkAll(pbt, Arb.list(reading, 0..8)) { list ->
            assertEquals(list, WatchReading.listFromJson(WatchReading.listToJson(list)))
        }
    }

    @Test
    fun decodingNeverThrowsOnGarbage() = prop {
        checkAll(pbt, Arb.string(0..60).orNull()) { text -> WatchReading.listFromJson(text) }
    }

    /** The score is bounded; stale, locked or unknown readings score nothing; an alert hit scores the maximum. */
    @Test
    fun relevanceScoreRules() = prop {
        checkAll(pbt, reading, reading.orNull(), Arb.enum<AirIndexType>(), Arb.int(0..300).orNull(), Arb.int(0..1)) {
                r,
                prev,
                type,
                threshold,
                lock
            ->
            val score = WidgetRelevance.score(r, type, prev, threshold, isLocked = lock == 1, now = now)
            assertTrue(score in 0f..WidgetRelevance.MAX_SCORE)
            if (lock == 1 || !WidgetRelevance.isFresh(r, now) ||
                r.level(type) == AirLevel.UNKNOWN
            ) {
                assertEquals(0f, score)
            }
            if (lock == 0 && WidgetRelevance.isFresh(r, now) && r.level(type) != AirLevel.UNKNOWN &&
                threshold != null && r.aqi >= threshold
            ) {
                assertEquals(WidgetRelevance.MAX_SCORE, score)
            }
        }
    }

    /** Worse air never scores lower than the same station's better air, other things equal. */
    @Test
    fun worseLevelsNeverScoreLower() = prop {
        checkAll(pbt, reading, finite(1.0, 400.0), finite(1.0, 400.0)) { base, a, b ->
            val fresh = base.copy(publishTime = time(5))
            val low = WidgetRelevance.score(fresh.copy(aqi = minOf(a, b)), AirIndexType.AQI, now = now)
            val high = WidgetRelevance.score(fresh.copy(aqi = maxOf(a, b)), AirIndexType.AQI, now = now)
            assertTrue(low <= high)
        }
    }

    /** History stays bounded, ends with the newest reading, and an older arrival never rewrites it. */
    @Test
    fun recordingKeepsABoundedHistoryAndIgnoresOldNews() = prop {
        checkAll(pbt, Arb.list(reading, 1..30)) { arrivals ->
            var history = emptyList<WatchReading>()
            for (r in arrivals) {
                val next = WidgetRelevance.recording(r, history)
                assertTrue(next.size <= WidgetRelevance.HISTORY_LIMIT)
                val latestSame = history.lastOrNull { it.stationId == r.stationId }
                if (latestSame != null && r.publishedAt!! < latestSame.publishedAt!!) {
                    assertEquals(history, next)
                } else {
                    assertEquals(r, next.last())
                }
                assertTrue(next.groupBy { it.stationId }.values.all { it.size <= 2 })
                history = next
            }
        }
    }

    @Test
    fun previousIsAlwaysAnEarlierReadingOfTheSameStation() = prop {
        checkAll(pbt, Arb.list(reading, 0..10), reading) { history, r ->
            val previous = WidgetRelevance.previous(r, history)
            if (previous == null) return@checkAll
            assertEquals(r.stationId, previous.stationId)
            assertTrue(previous.publishedAt!! < r.publishedAt!!)
        }
        assertNull(WidgetRelevance.previous(WatchReading.placeholder, emptyList()))
    }
}
