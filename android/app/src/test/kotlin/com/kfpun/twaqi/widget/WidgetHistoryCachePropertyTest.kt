package com.kfpun.twaqi.widget

import com.kfpun.twaqi.data.cache.CacheStore
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.nio.file.Files
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WidgetHistoryCachePropertyTest {
    private fun cache(root: java.io.File) =
        WidgetHistoryCache(CacheStore(root) { Instant.ofEpochSecond(1_800_000_000) })

    @Test
    fun savedHistoryReadsBackUnchanged() = prop {
        val root = Files.createTempDirectory("pbt-widget").toFile()
        try {
            checkAll(pbt, Arb.int(1..999), Gens.lists(Gens.historical, 1..10)) { station, readings ->
                cache(root).save(station, readings)
                assertEquals(readings, cache(root).read(station))
            }
        } finally {
            root.deleteRecursively()
        }
    }

    /** A failed (empty) fetch must never wipe the last good copy. */
    @Test
    fun anEmptyFetchNeverReplacesAGoodCopy() = prop {
        val root = Files.createTempDirectory("pbt-widget").toFile()
        try {
            checkAll(pbt, Arb.int(1..999), Gens.lists(Gens.historical, 1..5)) { station, readings ->
                cache(root).save(station, readings)
                cache(root).save(station, emptyList())
                assertEquals(readings, cache(root).read(station))
            }
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun camSiteRoundTripsAndEmptyMeansNone() = prop {
        val root = Files.createTempDirectory("pbt-widget").toFile()
        try {
            checkAll(pbt, Arb.int(1..999), Arb.string(1..5).orNull()) { station, site ->
                cache(root).saveCam(station, site)
                assertEquals(site, cache(root).readCam(station))
            }
            assertNull(cache(root).readCam(100_000))
        } finally {
            root.deleteRecursively()
        }
    }
}
