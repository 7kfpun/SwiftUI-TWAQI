package com.kfpun.twaqi.data.model

import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class TaiwanTimePropertyTest {
    // 2000-01-01 .. 2040-01-01 in epoch seconds.
    private val instants = Arb.long(946_684_800L, 2_208_988_800L)

    /** Taiwan has no daylight saving: its wall clock is always exactly UTC+8. */
    @Test
    fun taiwanIsAlwaysUtcPlusEight() = prop {
        checkAll(pbt, instants) { seconds ->
            assertEquals(8 * 3600, TaiwanTime.zone.rules.getOffset(Instant.ofEpochSecond(seconds)).totalSeconds)
        }
    }

    /** Formatting the publish time back and parsing it again gives the same instant. */
    @Test
    fun publishTimeRoundTrips() = prop {
        checkAll(pbt, instants) { seconds ->
            val instant = Instant.ofEpochSecond(seconds)
            val text = instant.atZone(TaiwanTime.zone).toLocalDateTime().toString().replace('T', ' ').let {
                if (it.length == 16) "$it:00" else it.take(19)
            }
            assertEquals(instant, TaiwanTime.parsePublishTime(text))
        }
    }

    /** The `T` form, the minute-only form and surrounding blanks all read as the same time. */
    @Test
    fun publishTimeSpellingsAgree() = prop {
        checkAll(pbt, instants) { seconds ->
            val local = Instant.ofEpochSecond(seconds).atZone(TaiwanTime.zone).toLocalDateTime().withNano(0)
            val canonical = local.toString().replace('T', ' ').let { if (it.length == 16) "$it:00" else it }
            val expected = TaiwanTime.parsePublishTime(canonical)
            assertNotNull(expected)
            assertEquals(expected, TaiwanTime.parsePublishTime(canonical.replace(' ', 'T')))
            assertEquals(expected, TaiwanTime.parsePublishTime("  $canonical  "))
            if (local.second == 0) assertEquals(expected, TaiwanTime.parsePublishTime(canonical.dropLast(3)))
        }
    }

    @Test
    fun parsersNeverThrowOnGarbage() = prop {
        checkAll(pbt, Arb.string(0..30)) { text ->
            TaiwanTime.parsePublishTime(text)
            TaiwanTime.parseDay(text)
            TaiwanTime.daysFromToday(text, Instant.EPOCH)
        }
    }

    /** today() is the Taiwan calendar day: it equals the UTC day shifted by eight hours. */
    @Test
    fun todayIsTheUtcDayPlusEightHours() = prop {
        checkAll(pbt, instants) { seconds ->
            val expected = LocalDate.ofEpochDay(Math.floorDiv(seconds + 8 * 3600, 86_400L)).toString()
            assertEquals(expected, TaiwanTime.today(Instant.ofEpochSecond(seconds)))
        }
    }

    /** Day arithmetic: daysFromToday is the signed distance, and zero for today itself. */
    @Test
    fun daysFromTodayIsTheSignedDistance() = prop {
        checkAll(pbt, instants, Arb.int(-400..400)) { seconds, offset ->
            val now = Instant.ofEpochSecond(seconds)
            val today = LocalDate.parse(TaiwanTime.today(now))
            assertEquals(0, TaiwanTime.daysFromToday(today.toString(), now))
            assertEquals(offset, TaiwanTime.daysFromToday(today.plusDays(offset.toLong()).toString(), now))
        }
    }

    @Test
    fun noZoneArgumentsLeakTheDeviceZone() {
        val saved = java.util.TimeZone.getDefault()
        try {
            val instant = Instant.parse("2026-10-30T20:00:00Z") // 04:00 on the 31st in Taipei
            for (id in listOf("UTC", "America/Los_Angeles", "Pacific/Kiritimati")) {
                java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone(id))
                assertEquals("2026-10-31", TaiwanTime.today(instant))
                assertEquals(
                    Instant.parse("2026-10-30T16:30:00Z"),
                    TaiwanTime.parsePublishTime("2026-10-31 00:30:00")
                )
            }
        } finally {
            java.util.TimeZone.setDefault(saved)
        }
    }
}
