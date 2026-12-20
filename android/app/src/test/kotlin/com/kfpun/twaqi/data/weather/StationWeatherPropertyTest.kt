package com.kfpun.twaqi.data.weather

import com.kfpun.twaqi.data.model.TaiwanTime
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.time.Duration
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StationWeatherPropertyTest {
    private val now = Instant.parse("2026-11-04T06:00:00Z")
    private val offsets = Arb.long(-86_400L, 86_400L * 3)

    private fun iso(instant: Instant) = instant.atZone(TaiwanTime.zone).toOffsetDateTime().toString().let {
        if (it.length == 22) it.replace("+08:00", ":00+08:00") else it
    }

    private val period = Arb.bind(offsets, Arb.int(1..24), Arb.int(0..42).orNull()) { start, hours, wx ->
        val from = now.plusSeconds(start)
        WeatherPeriod(iso(from), iso(from.plus(Duration.ofHours(hours.toLong()))), wx, null, null, null, null)
    }
    private val observation = Arb.bind(finite(21.5, 25.5), finite(119.5, 122.5), Arb.long(-20_000L, 20_000L)) {
            lat,
            lon,
            age
        ->
        WeatherObservation("s", "n", "臺北市", lat, lon, iso(now.minusSeconds(age)), 20.0, null, null, null)
    }

    @Test
    fun parserFailsOnlyWithTheDocumentedException() = prop {
        checkAll(pbt, Arb.string(0..70)) { text ->
            try {
                WeatherFile.parse(text)
            } catch (_: WeatherFormatException) {
            }
        }
    }

    /** An offset timestamp and the same wall-clock time without an offset (Taiwan local) read as one instant. */
    @Test
    fun datesAgreeAcrossSpellings() = prop {
        checkAll(pbt, Arb.long(1_700_000_000L, 2_000_000_000L)) { seconds ->
            val instant = Instant.ofEpochSecond(seconds)
            val local = instant.atZone(TaiwanTime.zone).toLocalDateTime()
            val offset = "%s+08:00".format(local)
            assertEquals(instant, WeatherDates.parse(offset.replace(Regex("\\+08:00$"), "").let { "$it+08:00" }))
            assertEquals(instant, WeatherDates.parse(local.toString().let { if (it.length == 16) "$it:00" else it }))
            assertEquals(
                instant,
                WeatherDates.parse(
                    local.toString().replace('T', ' ').let {
                        if (it.length ==
                            16
                        ) {
                            "$it:00"
                        } else {
                            it
                        }
                    }
                )
            )
            assertEquals(TaiwanTime.today(instant), WeatherDates.day(instant))
        }
    }

    @Test
    fun upcomingKeepsOnlyUnfinishedPeriodsSoonestFirstAtMostThree() = prop {
        checkAll(pbt, Gens.lists(period, 0..10)) { periods ->
            val result = StationWeatherMatcher.upcoming(periods, now)
            assertTrue(result.size <= StationWeatherMatcher.PERIOD_COUNT)
            assertTrue(result.all { it.endInstant!! > now })
            assertEquals(result.map { it.start }.sorted(), result.map { it.start })
            // nothing earlier was passed over: every unfinished period is no sooner than the last one returned
            val all = periods.filter { it.endInstant!! > now }.map { it.start }.sorted()
            assertEquals(all.take(StationWeatherMatcher.PERIOD_COUNT), result.map { it.start })
        }
    }

    /** The reading chosen is within range, fresh, and no farther than any other candidate. */
    @Test
    fun nearestMatchesABruteForceScan() = prop {
        checkAll(pbt, Gens.lists(observation, 0..8), finite(21.5, 25.5), finite(119.5, 122.5)) { stations, lat, lon ->
            val found = StationWeatherMatcher.nearest(lat, lon, stations, now)
            val candidates = stations.mapNotNull { s ->
                val km = com.kfpun.twaqi.ui.main.NearestStations.distanceKm(
                    com.kfpun.twaqi.ui.main.GeoPoint(lat, lon),
                    com.kfpun.twaqi.ui.main.GeoPoint(s.lat, s.lon)
                )
                km.takeIf {
                    it <= StationWeatherMatcher.MAX_DISTANCE_KM &&
                        StationWeatherMatcher.isFresh(s.observedAt!!, now)
                }
            }
            if (candidates.isEmpty()) assertNull(found) else assertEquals(candidates.min(), found!!.distanceKm, 1e-9)
        }
        assertNull(StationWeatherMatcher.nearest(0.0, 0.0, emptyList(), now))
    }

    /** Freshness is a window: not older than three hours, not more than ten minutes ahead of the clock. */
    @Test
    fun freshnessIsAContiguousWindow() = prop {
        checkAll(pbt, Arb.long(-3_000L, 20_000L), Arb.long(-3_000L, 20_000L), Arb.long(-3_000L, 20_000L)) { a, b, c ->
            val (x, y, z) = listOf(a, b, c).sorted()
            fun fresh(age: Long) = StationWeatherMatcher.isFresh(now.minusSeconds(age), now)
            if (fresh(x) && fresh(z)) assertTrue(fresh(y))
        }
        assertTrue(StationWeatherMatcher.isFresh(now.minus(StationWeatherMatcher.maxObservationAge), now))
        assertFalse(
            StationWeatherMatcher.isFresh(now.minus(StationWeatherMatcher.maxObservationAge).minusSeconds(1), now)
        )
    }

    @Test
    fun countyNamesNormaliseToTheOfficialCharacter() = prop {
        checkAll(pbt, Arb.string(0..6)) { name ->
            val once = StationWeatherMatcher.normalizeCounty(name)
            assertEquals(once, StationWeatherMatcher.normalizeCounty(once))
            assertFalse("台" in once)
        }
    }
}
