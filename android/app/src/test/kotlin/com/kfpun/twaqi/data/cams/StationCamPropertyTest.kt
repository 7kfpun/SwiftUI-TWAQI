package com.kfpun.twaqi.data.cams

import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.map
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StationCamPropertyTest {
    private val instants =
        Arb.bind(Arb.long(1_700_000_000L, 2_000_000_000L), Arb.int(0..999)) { s, ms ->
            Instant.ofEpochSecond(
                s,
                ms * 1_000_000L
            )
        }
    private val sites = Arb.int(1..99).map { "%03d".format(it) }

    // ---- hours ----

    @Test
    fun anHourIsTheStartOfItsTaiwanClockHour() = prop {
        checkAll(pbt, sites, instants) { site, instant ->
            val hour = StationCamHour(site, instant)
            assertEquals(0, hour.hour.epochSecond % 3600)
            assertTrue(!hour.hour.isAfter(instant) && instant.epochSecond - hour.hour.epochSecond < 3600)
            assertEquals(hour.hour, StationCamHour.startOfHour(hour.hour))
            // equal whatever minute it was made from
            assertEquals(hour, StationCamHour(site, hour.hour.plusSeconds(3599)))
            assertEquals(hour.hashCode(), StationCamHour(site, hour.hour.plusSeconds(1)).hashCode())
        }
    }

    /** The object key spells the Taiwan date and hour; parsing it back finds the same hour. */
    @Test
    fun objectKeyRoundTripsToTheSameHour() = prop {
        checkAll(pbt, sites, instants) { site, instant ->
            val hour = StationCamHour(site, instant)
            val match = Regex("stations/(\\d{3})/(\\d{4}-\\d{2}-\\d{2})/(\\d{2})\\.jpg").matchEntire(hour.objectKey)!!
            val (parsedSite, day, h) = match.destructured
            assertEquals(site, parsedSite)
            val back = LocalDateTime.of(LocalDate.parse(day), java.time.LocalTime.of(h.toInt(), 0))
                .atZone(StationCamHour.ZONE).toInstant()
            assertEquals(hour.hour, back)
            assertTrue(hour.cacheFileName.startsWith("$site-") && '/' !in hour.cacheFileName)
        }
    }

    @Test
    fun slotsAreTwentyFourConsecutiveHoursEndingAtTheAnchorsHour() = prop {
        checkAll(pbt, sites, instants) { site, anchor ->
            val slots = StationCamHour.slots(site, anchor)
            assertEquals(StationCamHour.COUNT, slots.size)
            assertEquals(StationCamHour(site, anchor), slots.last())
            slots.zipWithNext { a, b -> assertEquals(3600L, b.hour.epochSecond - a.hour.epochSecond) }
            assertEquals(slots.size, slots.map { it.cacheFileName }.toSet().size) // no two collide on disk
            assertEquals(slots.size, slots.map { it.objectKey }.toSet().size)
        }
    }

    @Test
    fun windowIsNearestFirstUniqueAndInRange() = prop {
        checkAll(pbt, Arb.int(-5..30), Arb.int(0..30), Arb.int(0..4)) { index, count, radius ->
            val window = StationCamHour.window(index, count, radius)
            if (index !in 0 until count) {
                assertTrue(window.isEmpty())
            } else {
                assertEquals(index, window.first())
                assertEquals(window.distinct(), window)
                assertTrue(window.all { it in 0 until count && kotlin.math.abs(it - index) <= radius })
                val distances = window.map { kotlin.math.abs(it - index) }
                assertEquals(distances.sorted(), distances)
                // exactly the in-range neighbours, nothing skipped
                assertEquals((index - radius..index + radius).filter { it in 0 until count }.toSet(), window.toSet())
            }
        }
    }

    // ---- matcher ----

    private val cam = Arb.bind(sites, Gens.smallText, finite(21.0, 26.0), finite(118.0, 123.0)) { id, name, lat, lon ->
        StationCam(id, "$name$id", lat, lon, null)
    }
    private val cams = Gens.lists(cam, 0..8).map { it.distinctBy { c -> c.siteId } }

    @Test
    fun distanceIsAMetric() = prop {
        val point = Arb.bind(finite(-80.0, 80.0), finite(-180.0, 180.0)) { a, b -> a to b }
        checkAll(pbt, point, point, point) { a, b, c ->
            fun d(x: Pair<Double, Double>, y: Pair<Double, Double>) =
                StationCamMatcher.distanceKm(x.first, x.second, y.first, y.second)
            assertEquals(0.0, d(a, a), 1e-6)
            assertEquals(d(a, b), d(b, a), 1e-6)
            assertTrue(d(a, b) in 0.0..20_100.0) // never more than half the Earth
            assertTrue(d(a, c) <= d(a, b) + d(b, c) + 1e-6)
        }
    }

    @Test
    fun normaliseIsIdempotentAndIgnoresWidthAndSpacing() = prop {
        checkAll(pbt, Arb.string(0..10)) { name ->
            val once = StationCamMatcher.normalize(name)
            assertEquals(once, StationCamMatcher.normalize(once))
            assertEquals(once, StationCamMatcher.normalize(" $name ".replace("(", "（").replace(")", "）")))
        }
    }

    @Test
    fun aCamIsFoundByItsOwnNameAndByStandingNextToIt() = prop {
        checkAll(pbt, cams) { list ->
            for (c in list) {
                val byName = StationCamMatcher.match(c.name, 0.0, 0.0, list)
                assertEquals(StationCamMatcher.normalize(c.name), StationCamMatcher.normalize(byName!!.name))
            }
        }
    }

    /** Position matching is the nearest cam inside the limit: a brute-force scan agrees. */
    @Test
    fun positionMatchAgreesWithBruteForce() = prop {
        checkAll(pbt, cams, finite(21.0, 26.0), finite(118.0, 123.0)) { list, lat, lon ->
            val found = StationCamMatcher.match("", lat, lon, list)
            val near = list.filter {
                StationCamMatcher.distanceKm(lat, lon, it.lat, it.lon) <=
                    StationCamMatcher.MAX_DISTANCE_KM
            }
            if (near.isEmpty()) {
                assertNull(found)
            } else {
                val best = near.minOf { StationCamMatcher.distanceKm(lat, lon, it.lat, it.lon) }
                assertEquals(best, StationCamMatcher.distanceKm(lat, lon, found!!.lat, found.lon), 1e-9)
            }
        }
    }

    // ---- manifest and URLs ----

    @Test
    fun manifestRoundTripsSortedBySiteId() = prop {
        checkAll(pbt, cams) { list ->
            val json = list.joinToString(",", """{"updatedAt":"x","stations":{""", "}}") { c ->
                """"${c.siteId}":{"name":${kotlinx.serialization.json.JsonPrimitive(
                    c.name
                )},"lat":${c.lat},"lon":${c.lon},"key":"k"}"""
            }
            val parsed = StationCamManifest.parse(json)!!
            assertEquals(list.sortedBy { it.siteId }, parsed)
        }
    }

    @Test
    fun manifestParsingNeverThrows() = prop {
        checkAll(pbt, Arb.string(0..60)) { text -> StationCamManifest.parse(text) }
    }

    @Test
    fun urlsAreWellFormedOrAbsent() = prop {
        checkAll(pbt, sites, instants, Arb.string(0..8).orNull()) { site, instant, time ->
            val endpoints = StationCamEndpoints("https://cams.example.test")
            val latest = endpoints.latest(StationCam(site, "n", 0.0, 0.0, time))!!
            assertEquals(listOf("stations", "$site.jpg"), latest.pathSegments)
            assertEquals(time, latest.queryParameter("t"))
            val hour = endpoints.hour(StationCamHour(site, instant))!!
            assertEquals(listOf("stations", site), hour.pathSegments.take(2))
            assertTrue(hour.pathSegments.last().endsWith(".jpg"))
        }
        assertNull(StationCamEndpoints("not a url").manifest)
    }
}
