package com.kfpun.twaqi.ui.main

import com.kfpun.twaqi.data.model.Country
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Nearest-station ordering and the station search box. */
class StationQueriesPropertyTest {
    private val point = Arb.bind(finite(21.0, 26.0), finite(118.0, 123.0), ::GeoPoint)
    private val stations = Gens.lists(Gens.pollutant, 0..10)

    @Test
    fun distanceIsSymmetricNonNegativeAndZeroAtTheSamePoint() = prop {
        checkAll(pbt, point, point) { a, b ->
            assertEquals(0.0, NearestStations.distanceKm(a, a), 1e-9)
            assertEquals(NearestStations.distanceKm(a, b), NearestStations.distanceKm(b, a), 1e-9)
            assertTrue(NearestStations.distanceKm(a, b) >= 0)
        }
    }

    @Test
    fun theClosestStationIsNoFartherThanAnyOther() = prop {
        checkAll(pbt, stations, point) { list, center ->
            val closest = NearestStations.closest(list, center)
            if (list.isEmpty()) {
                assertNull(closest)
            } else {
                // Compared in degrees, as the implementation promises; the same ranking holds in km at this scale.
                fun deg(p: com.kfpun.twaqi.data.model.Pollutant) =
                    (p.lat - center.lat) * (p.lat - center.lat) + (p.lon - center.lon) * (p.lon - center.lon)
                assertTrue(list.all { deg(closest!!) <= deg(it) })
            }
        }
    }

    @Test
    fun sortedByNearestIsAPermutationInAscendingDistance() = prop {
        checkAll(pbt, stations, point.orNull()) { list, from ->
            val sorted = NearestStations.sortedByNearest(list, from)
            assertEquals(list.map { it.stationId }.sorted(), sorted.map { it.first.stationId }.sorted())
            if (from == null) {
                assertEquals(list, sorted.map { it.first }) // untouched when we don't know where we are
                assertTrue(sorted.all { it.second == null })
            } else {
                val km = sorted.map { it.second!! }
                assertEquals(km.sorted(), km)
            }
        }
    }

    @Test
    fun closestCountryIgnoresNullIsland() = prop {
        checkAll(pbt, point, Gens.lists(Arb.int(1..9), 0..5)) { center, ids ->
            val countries = ids.map { Country(it, "c$it", 0.0, 0.0, 1f, "n", "n") }
            assertNull(NearestStations.closestCountry(countries, center))
        }
    }

    // ---- search ----

    @Test
    fun anEmptyQueryKeepsEverythingAndFilteringKeepsOrder() = prop {
        checkAll(pbt, stations, Arb.string(0..3)) { list, query ->
            assertEquals(list, StationSearch.filter(list, "  "))
            val hits = StationSearch.filter(list, query)
            assertEquals(list.filter { it in hits }, hits) // a subsequence, order preserved
            assertTrue(hits.all { StationSearch.matches(it, query) })
        }
    }

    @Test
    fun searchIgnoresCaseAndTheTaiwanCharacterVariant() = prop {
        checkAll(pbt, stations, Arb.string(1..3)) { list, query ->
            val upper = query.uppercase()
            assertEquals(StationSearch.filter(list, query), StationSearch.filter(list, upper))
        }
        val p =
            com.kfpun.twaqi.data.model.Pollutant(
                1, "c", 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 0.0, "t", "Taipei", "臺北"
            )
        assertTrue(StationSearch.matches(p, "台北"))
        assertTrue(StationSearch.matches(p, "臺北"))
    }

    /** A station is always found by any slice of its own name, and a longer query can only narrow the list. */
    @Test
    fun aNameSliceFindsItsStationAndLongerQueriesNarrow() = prop {
        checkAll(pbt, stations, Arb.int(0..3), Arb.int(0..3)) { list, from, len ->
            for (p in list) {
                val name = p.name
                val start = minOf(from, name.length)
                val slice = name.substring(start, minOf(name.length, start + len))
                if (slice.isNotBlank()) assertTrue(StationSearch.matches(p, slice))
            }
            val short = StationSearch.filter(list, "a")
            val long = StationSearch.filter(list, "ab")
            assertTrue(long.all { it in short })
        }
    }
}
