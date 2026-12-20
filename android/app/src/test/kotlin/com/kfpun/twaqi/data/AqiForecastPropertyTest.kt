package com.kfpun.twaqi.data

import com.kfpun.twaqi.data.model.AqiForecast
import com.kfpun.twaqi.data.model.AqiForecastMatcher
import com.kfpun.twaqi.data.model.AqiForecastPollutant
import com.kfpun.twaqi.data.model.ForecastTabArea
import com.kfpun.twaqi.data.model.ForecastTabOrdering
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.boolean
import io.kotest.property.arbitrary.element
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.map
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AqiForecastPropertyTest {
    private val areaNames = listOf("北部", "竹苗", "中部", "雲嘉南", "高屏", "宜蘭", "花東", "澎湖", "金門", "馬祖")
    private val area = Arb.element(areaNames)
    private val date = Arb.int(1..9).map { "2026-11-0$it" }
    private val today = "2026-11-03"

    private val forecast: Arb<AqiForecast> = Arb.bind(
        area,
        date,
        Arb.int(0..300).orNull(),
        Arb.int(0..59),
        Arb.string(0..5).orNull()
    ) { a, d, aqi, minute, content ->
        AqiForecast(a, d, aqi, publishTime = "2026-11-01 10:%02d:00".format(minute), content = content)
    }
    private val forecasts = Gens.lists(forecast, 0..25)

    @Test
    fun daysAreFutureOnlyDistinctAndSorted() = prop {
        checkAll(pbt, area, forecasts) { chosen, rows ->
            val days = AqiForecastMatcher.days(chosen, rows, today)
            assertTrue(days.all { it.area == chosen && it.forecastDate >= today })
            assertEquals(days.map { it.forecastDate }.sorted().distinct(), days.map { it.forecastDate })
            // nothing is lost: every qualifying date appears
            assertEquals(
                rows.filter {
                    it.area == chosen && it.forecastDate >= today
                }.map { it.forecastDate }.toSortedSet().toList(),
                days.map { it.forecastDate }
            )
        }
    }

    /** For a repeated day the newest publish wins, whatever order the rows arrive in. */
    @Test
    fun newestPublishWinsAndRowOrderDoesNotMatter() = prop {
        checkAll(pbt, area, forecasts) { chosen, rows ->
            val forward = AqiForecastMatcher.days(chosen, rows, today)
            val backward = AqiForecastMatcher.days(chosen, rows.reversed(), today)
            assertEquals(forward.map { it.forecastDate }, backward.map { it.forecastDate })
            forward.zip(backward).forEach { (a, b) -> assertEquals(a.publishTime, b.publishTime) }
            for (day in forward) {
                val newest = rows.filter { it.area == chosen && it.forecastDate == day.forecastDate }
                    .maxOf { it.publishTime ?: "" }
                assertEquals(newest, day.publishTime)
            }
        }
    }

    @Test
    fun forecastIsCappedAtTheLimitAndStartsSoonestFirst() = prop {
        checkAll(pbt, area, forecasts, Arb.int(1..4)) { chosen, rows, limit ->
            val result = AqiForecastMatcher.forecast(chosen + "空品區", null, rows, today = today, limit = limit)
            val earliest = rows.filter { it.area == chosen && it.forecastDate >= today }
                .map { it.forecastDate }.distinct().sorted().take(limit)
            if (result != null) {
                assertTrue(result.days.size in 1..limit)
                assertEquals(earliest, result.days.map { it.forecastDate })
            } else {
                assertTrue(earliest.isEmpty())
            }
        }
    }

    /** The area name normalises the same however the station API dresses it. */
    @Test
    fun normalisingIsIdempotentAndIgnoresDecoration() = prop {
        checkAll(pbt, area, Arb.boolean(), Arb.boolean()) { name, suffix, spaced ->
            val dressed = (if (suffix) "${name}空品區" else name).let { if (spaced) " $it " else it }
            assertEquals(AqiForecastMatcher.normalize(name), AqiForecastMatcher.normalize(dressed))
            val once = AqiForecastMatcher.normalize(dressed)
            assertEquals(once, AqiForecastMatcher.normalize(once))
        }
    }

    @Test
    fun anAreaThatIsListedMatchesItself() = prop {
        checkAll(pbt, area, Arb.boolean()) { name, suffix ->
            val label = if (suffix) "${name}空品區" else name
            assertEquals(name, AqiForecastMatcher.area(label, null, areaNames))
            assertNull(AqiForecastMatcher.area(null, null, areaNames))
        }
    }

    // ---- the Forecast tab's order ----

    @Test
    fun tabOrderHasEachAreaOnceWithTheReaderFirst() = prop {
        checkAll(pbt, forecasts, area.orNull(), Gens.lists(area.orNull(), 0..4), Arb.boolean()) {
                rows,
                reader,
                favourites,
                zh
            ->
            val tab = ForecastTabOrdering.areas(rows, reader, favourites, today, zh)
            val names = tab.map { it.area }
            assertEquals(names.distinct(), names)
            val available = rows.filter { it.forecastDate >= today }.map { it.area }.toSet()
            assertTrue(names.all { it in available })
            assertTrue(tab.all { it.forecast.days.isNotEmpty() })
            if (tab.isNotEmpty() && reader != null && reader in available) {
                assertEquals(reader, names.first())
                assertEquals(ForecastTabArea.Pin.READER, tab.first().pin)
            }
            // The unpinned remainder follows MOENV's region order.
            val rest = tab.filter {
                it.pin == ForecastTabArea.Pin.NONE
            }.map { ForecastTabOrdering.regionOrder.indexOf(it.area) }
            assertEquals(rest.sorted(), rest)
        }
    }

    @Test
    fun areaTitlesNeverBlank() = prop {
        checkAll(pbt, Arb.string(1..4), Arb.boolean()) { name, zh ->
            assertTrue(ForecastTabOrdering.title(name, zh).isNotEmpty())
        }
    }

    @Test
    fun pollutantNamesDisplayOrAreHidden() = prop {
        checkAll(pbt, Arb.string(0..6), Arb.boolean()) { raw, zh ->
            val shown = AqiForecastPollutant.display(raw, zh)
            if (raw.isBlank() || raw.trim() == "-") assertNull(shown) else assertTrue(!shown.isNullOrEmpty())
        }
    }
}
