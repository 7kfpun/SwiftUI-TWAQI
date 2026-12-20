package com.kfpun.twaqi.data

import com.kfpun.twaqi.data.cache.CacheStore
import com.kfpun.twaqi.data.cache.OfflineCacheRetention
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.nio.file.Files
import java.time.Duration
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineCachePropertyTest {
    private val epoch = Arb.long(1_600_000_000L, 2_000_000_000L)

    /** Expiry only ever moves one way as time passes, and its edge is exactly the retention age. */
    @Test
    fun expiryIsMonotoneInTime() = prop {
        checkAll(pbt, epoch, Arb.long(0L, 30L * 86_400), Arb.long(0L, 30L * 86_400)) { saved, a, b ->
            val date = Instant.ofEpochSecond(saved)
            val (early, late) = minOf(a, b) to maxOf(a, b)
            if (OfflineCacheRetention.isExpired(date, date.plusSeconds(early))) {
                assertTrue(OfflineCacheRetention.isExpired(date, date.plusSeconds(late)))
            }
        }
        val date = Instant.ofEpochSecond(1_700_000_000)
        assertFalse(OfflineCacheRetention.isExpired(date, date.plus(OfflineCacheRetention.maxAge)))
        assertTrue(OfflineCacheRetention.isExpired(date, date.plus(OfflineCacheRetention.maxAge).plusSeconds(1)))
        assertTrue(OfflineCacheRetention.isExpired(null))
    }

    /** What the store writes it reads back verbatim, stamped with the injected clock, until it expires. */
    @Test
    fun storeRoundTripsAnyTextUntilItExpires() = prop {
        val root = Files.createTempDirectory("pbt-cache").toFile()
        try {
            checkAll(pbt, Arb.string(0..40), epoch, Arb.int(0..14)) { text, start, days ->
                var now = Instant.ofEpochSecond(start)
                val store = CacheStore(root) { now }
                store.write("entry.json", text)
                now = now.plus(Duration.ofDays(days.toLong()))
                val read = store.read("entry.json")
                if (days <= 7) {
                    assertEquals(text, read?.value)
                    assertEquals(Instant.ofEpochSecond(start).toEpochMilli(), read?.savedAt?.toEpochMilli())
                } else {
                    assertNull(read)
                }
            }
        } finally {
            root.deleteRecursively()
        }
    }

    /** Purge removes exactly the expired files, anywhere below the root, and a second run finds nothing. */
    @Test
    fun purgeRemovesExactlyTheExpiredFilesAndIsIdempotent() = prop {
        checkAll(pbt, Gens.lists(Arb.int(0..14), 0..8)) { ages ->
            val root = Files.createTempDirectory("pbt-purge").toFile()
            try {
                val now = Instant.ofEpochSecond(1_800_000_000)
                val files = ages.mapIndexed { i, days ->
                    java.io.File(root, if (i % 2 == 0) "f$i" else "sub/f$i").also {
                        it.parentFile.mkdirs()
                        it.writeText("x")
                        it.setLastModified(now.minus(Duration.ofDays(days.toLong())).toEpochMilli())
                    } to days
                }
                val removed = OfflineCacheRetention.purge(root, now)
                assertEquals(files.filter { it.second > 7 }.map { it.first }.toSet(), removed.toSet())
                assertTrue(files.all { (file, days) -> file.exists() == (days <= 7) })
                assertTrue(OfflineCacheRetention.purge(root, now).isEmpty())
            } finally {
                root.deleteRecursively()
            }
        }
    }
}
