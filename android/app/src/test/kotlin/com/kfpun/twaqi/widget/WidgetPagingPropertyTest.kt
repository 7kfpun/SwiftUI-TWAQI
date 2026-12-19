package com.kfpun.twaqi.widget

import com.kfpun.twaqi.data.model.AirIndexType
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.enum
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.orNull
import io.kotest.property.checkAll
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetPagingPropertyTest {
    private val base = Instant.ofEpochSecond(1_800_000_000)
    private val ids = com.kfpun.twaqi.support.Gens.lists(Arb.int(1..9), 0..6)
    private val state = Arb.bind(Arb.int(1..9).orNull(), Arb.long(0L, 7200L).orNull()) { id, tapped ->
        WidgetPageState(stationId = id, tappedAt = tapped?.let { base.plusSeconds(it) })
    }

    @Test
    fun pagesWrapAroundAndStepsAreReversible() = prop {
        checkAll(pbt, Arb.int(0..50), Arb.int(-100..100), Arb.int(1..12)) { from, step, count ->
            val next = WidgetPaging.page(from, step, count)
            assertTrue(next in 0 until count)
            assertEquals(WidgetPaging.page(from, 0, count), WidgetPaging.page(from, count * 3, count))
            assertEquals(WidgetPaging.page(from, 0, count), WidgetPaging.page(next, -step, count))
        }
        assertEquals(0, WidgetPaging.page(3, 1, 0))
    }

    @Test
    fun pageIdsAreDistinctWithTheDefaultFirst() = prop {
        checkAll(pbt, Arb.int(1..9).orNull(), ids) { default, favourites ->
            val pages = WidgetPaging.pageIds(default, favourites)
            assertEquals(pages.distinct(), pages)
            if (default != null) assertEquals(default, pages.first())
            assertEquals((listOfNotNull(default) + favourites).toSet(), pages.toSet())
        }
    }

    /** Whatever was tapped, the page shown is a real page, and after the interval the widget is back home. */
    @Test
    fun currentPageIsAlwaysValidAndExpires() = prop {
        checkAll(pbt, state, ids, Arb.long(0L, 7200L)) { s, pageIds, later ->
            val now = base.plusSeconds(later)
            val page = WidgetPaging.currentPage(s, pageIds, now)
            assertTrue(page == 0 || page in pageIds.indices)
            if (WidgetPaging.isExpired(s, now)) assertEquals(0, page)
            val reset = WidgetPaging.resetAt(s, pageIds, now)
            if (page == 0) assertNull(reset) else assertEquals(s.tappedAt!!.plus(WidgetPaging.resetInterval), reset)
        }
    }

    @Test
    fun targetOnlyNamesAPageOtherThanHome() = prop {
        checkAll(pbt, Arb.int(-2..8), ids) { page, pageIds ->
            val target = WidgetPaging.target(page, pageIds)
            if (page <= 0 || page >= pageIds.size) assertNull(target) else assertEquals(pageIds[page], target)
        }
    }

    @Test
    fun theIndexCycleVisitsEveryIndexOnceBeforeRepeating() = prop {
        checkAll(pbt, Arb.enum<AirIndexType>()) { start ->
            var current = start
            val seen = mutableListOf<AirIndexType>()
            repeat(WidgetPaging.indexCycle.size) {
                seen += current
                current = WidgetPaging.nextIndex(current)
            }
            assertEquals(start, current)
            assertEquals(AirIndexType.entries.toSet(), seen.toSet())
            assertEquals(seen.distinct(), seen)
        }
    }

    /** A cycle tap never forgets which index was chosen, and a fresh data refresh always sends the widget home. */
    @Test
    fun stateTransitions() = prop {
        checkAll(pbt, state, Arb.enum<AirIndexType>(), Arb.long(0L, 7200L)) { s, index, later ->
            val now = base.plusSeconds(later)
            val cycled = WidgetPaging.cycled(s, index, now)
            assertEquals(index, WidgetPaging.index(cycled, AirIndexType.AQI))
            assertEquals(now, cycled.tappedAt)
            val refreshed = WidgetPaging.refreshed(s, hasNewData = true, now = now)
            assertNull(refreshed.stationId)
            assertEquals(now, refreshed.refreshedAt)
            assertEquals(s.index, refreshed.index)
        }
    }

    /** A tap that lands while a fetch is in flight is never overwritten by the fetch. */
    @Test
    fun aTapDuringAFetchSurvivesIt() = prop {
        checkAll(pbt, state, state, Arb.long(0L, 7200L)) { current, before, later ->
            val now = base.plusSeconds(later)
            if (current.tappedAt != before.tappedAt) {
                val after = WidgetPaging.afterFetch(current, before, hasNewData = true, now = now)
                assertEquals(current.stationId, after.stationId)
                assertEquals(current.tappedAt, after.tappedAt)
            }
        }
    }
}
