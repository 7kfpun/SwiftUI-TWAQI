package com.kfpun.twaqi.ui.navigation

import com.kfpun.twaqi.pro.ProScreenSource
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.enum
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeepLinkPropertyTest {
    private fun parse(uri: String): DeepLink? {
        val u = URI(uri)
        val query = u.rawQuery.orEmpty().split('&').filter { '=' in it }.associate {
            it.substringBefore('=') to
                it.substringAfter('=')
        }
        return DeepLink.parse(u.scheme, u.host, u.path, query::get)
    }

    /** Every link the app itself builds (widgets, tiles, shortcuts) is understood by its own parser. */
    @Test
    fun builtLinksParseBackToTheirParts() = prop {
        checkAll(pbt, Arb.int(1..100_000), Arb.enum<StationLinkSource>(), Arb.enum<ProScreenSource>()) {
                id,
                source,
                pro
            ->
            assertEquals(DeepLink.Station(id, source), parse(DeepLink.stationUri(id, source)))
            assertEquals(DeepLink.AirQuality(id), parse(DeepLink.airQualityUri(id)))
            assertEquals(DeepLink.AirQuality(null), parse(DeepLink.airQualityUri()))
            assertEquals(DeepLink.Pro(pro), parse(DeepLink.proUri(pro)))
        }
    }

    /** A station link needs a positive id; anything else is dropped rather than opening the wrong place. */
    @Test
    fun invalidStationIdsAreRejected() = prop {
        checkAll(pbt, Arb.int(-50..0), Arb.string(0..5).orNull()) { id, junk ->
            assertNull(DeepLink.parse("twaqi", "station", null) { if (it == "id") id.toString() else null })
            assertNull(
                DeepLink.parse("twaqi", "station", null) {
                    if (it ==
                        "id"
                    ) {
                        junk
                    } else {
                        null
                    }
                }.takeIf { junk?.toIntOrNull()?.let { n -> n > 0 } != true }
            )
        }
    }

    @Test
    fun anyInputParsesWithoutThrowing() = prop {
        checkAll(
            pbt,
            Arb.string(0..8).orNull(),
            Arb.string(0..8).orNull(),
            Arb.string(0..8).orNull(),
            Arb.string(0..8).orNull()
        ) {
                s,
                h,
                p,
                q
            ->
            DeepLink.parse(s, h, p) { q }
        }
    }

    /** Routing never opens a station the app doesn't know, and a Pro link is moot once the reader is Pro. */
    @Test
    fun routingChecksStationsAndEntitlement() = prop {
        checkAll(pbt, Arb.int(1..50), Arb.int(1..50), Arb.enum<StationLinkSource>(), Arb.enum<ProScreenSource>()) {
                id,
                known,
                source,
                pro
            ->
            val knownCheck = { it: Int -> it == known }
            assertEquals(id == known, DeepLink.route(DeepLink.Station(id, source), false, knownCheck) != null)
            assertNull(DeepLink.route(DeepLink.Pro(pro), true, knownCheck))
            assertEquals(DeepLink.Pro(pro), DeepLink.route(DeepLink.Pro(pro), false, knownCheck))
            assertEquals(DeepLink.AirQuality(null), DeepLink.route(DeepLink.AirQuality(null), false, knownCheck))
        }
    }
}
