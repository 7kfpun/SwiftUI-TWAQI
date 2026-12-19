package com.kfpun.twaqi.ui.main

import com.kfpun.twaqi.data.model.TaiwanTime
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MapTimelinePropertyTest {
    @Test
    fun hoursRunOldestToNewestOneHourApart() = prop {
        checkAll(pbt, Gens.publishTime) { anchor ->
            val hours = MapTimeline.hours(anchor)
            assertEquals(MapTimeline.HOURS + 1, hours.size)
            assertEquals(MapTimeline.hourKey(anchor), hours.last())
            val instants = hours.map { TaiwanTime.parsePublishTime(it.replace('T', ' '))!! }
            instants.zipWithNext { a, b -> assertEquals(3600L, b.epochSecond - a.epochSecond) }
            assertEquals(hours.sorted(), hours) // the keys sort the same way as time
        }
    }

    /** The slider's index and "hours ago" are two views of one number and convert both ways. */
    @Test
    fun indexAndHoursAgoAreInverse() = prop {
        checkAll(pbt, Arb.int(-10..40)) { ago ->
            val clamped = ago.coerceIn(0, MapTimeline.HOURS)
            assertEquals(clamped, MapTimeline.hoursAgo(MapTimeline.index(ago)))
            assertTrue(MapTimeline.index(ago) in 0..MapTimeline.HOURS)
            assertEquals(MapTimeline.HOURS - clamped, MapTimeline.index(ago))
        }
    }

    @Test
    fun theKeyForNHoursAgoIsTheNthEntryFromTheEnd() = prop {
        checkAll(pbt, Gens.publishTime, Arb.int(0..MapTimeline.HOURS)) { anchor, ago ->
            assertEquals(MapTimeline.hours(anchor)[MapTimeline.index(ago)], MapTimeline.publishTime(anchor, ago))
        }
    }

    @Test
    fun describeMarksYesterdayExactlyWhenTheDateRollsBack() = prop {
        checkAll(pbt, Gens.publishTime, Arb.int(0..MapTimeline.HOURS)) { anchor, ago ->
            val shown = MapTimeline.describe(anchor, ago)!!
            assertEquals(ago, shown.hoursAgo)
            val latestDay = MapTimeline.hour(anchor)!!.toLocalDate()
            val shownDay = MapTimeline.hour(anchor)!!.minusHours(ago.toLong()).toLocalDate()
            assertEquals(shownDay != latestDay, shown.yesterday)
            assertTrue(Regex("\\d{2}:00").matches(shown.clock))
        }
    }

    @Test
    fun tickLabelsLandOnSixHourMarksInsideTheSlider() = prop {
        checkAll(pbt, Gens.publishTime) { anchor ->
            val ticks = MapTimeline.tickLabels(anchor)
            assertTrue(ticks.all { it.index in 3..MapTimeline.HOURS - 3 })
            assertEquals(ticks.map { it.index }.sorted(), ticks.map { it.index })
            assertEquals(ticks.size, ticks.map { it.index }.toSet().size)
            // 24 hours always contain 3 or 4 of the 6-hourly marks (4 in 21 steps)
            assertTrue(ticks.size in 3..4)
        }
    }

    @Test
    fun garbageAnchorsGiveNothing() = prop {
        checkAll(pbt, Arb.int(0..5)) { n ->
            val bad = "x".repeat(n)
            assertNull(MapTimeline.hour(bad))
            assertTrue(MapTimeline.hours(bad).isEmpty())
            assertTrue(MapTimeline.tickLabels(bad).isEmpty())
            assertNull(MapTimeline.describe(bad, 3))
        }
        assertNotNull(MapTimeline.hour("2026-10-31 12:34:56"))
    }

    /** The anchor is the newest reading's own time string. */
    @Test
    fun anchorIsTheNewestPublishTime() = prop {
        checkAll(pbt, Gens.lists(Gens.pollutant, 1..8)) { list ->
            val anchor = MapTimeline.anchor(list)!!
            val newest = list.maxOf { it.publishedAt!! }
            assertEquals(newest, TaiwanTime.parsePublishTime(anchor))
        }
    }
}
