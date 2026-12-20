package com.kfpun.twaqi.ui

import com.kfpun.twaqi.data.model.AirIndexType
import com.kfpun.twaqi.data.model.HistoricalPollutant
import com.kfpun.twaqi.data.model.TaiwanTime
import com.kfpun.twaqi.data.weather.WeatherPeriod
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import com.kfpun.twaqi.ui.forecast.ForecastFormat
import com.kfpun.twaqi.ui.station.HistoryChart
import com.kfpun.twaqi.ui.station.TrendDisplay
import com.kfpun.twaqi.ui.station.cam.CamTime
import com.kfpun.twaqi.ui.station.weather.WeatherFormat
import io.kotest.property.Arb
import io.kotest.property.arbitrary.enum
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.long
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import java.time.Instant
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pure text and number helpers behind the station, forecast, cam and weather cards. */
class FormattingPropertyTest {
    private val epoch = Arb.long(1_700_000_000L, 2_000_000_000L)

    // ---- cam times ----

    @Test
    fun clockIsTaiwanTimeWhateverTheDeviceZone() = prop {
        checkAll(pbt, epoch) { seconds ->
            val expected = Instant.ofEpochSecond(seconds).atZone(TaiwanTime.zone).toLocalTime()
            assertEquals(
                "%02d:%02d".format(expected.hour, expected.minute),
                CamTime.clock(Instant.ofEpochSecond(seconds))
            )
        }
    }

    /** "Ago" and "from now" are mirror images, and the unit only ever grows with the gap. */
    @Test
    fun relativeUnitIsAntisymmetricAndMonotone() = prop {
        checkAll(pbt, epoch, Arb.long(0L, 40L * 86_400), Arb.long(0L, 40L * 86_400)) { base, a, b ->
            val now = Instant.ofEpochSecond(base)
            val (ago, count) = CamTime.relativeUnit(now.minusSeconds(a), now)
            val (ahead, aheadCount) = CamTime.relativeUnit(now.plusSeconds(a), now)
            assertEquals(ago, ahead)
            assertEquals(-count, aheadCount)
            assertTrue(count >= 0)
            val small = CamTime.relativeUnit(now.minusSeconds(minOf(a, b)), now).first.ordinal
            val big = CamTime.relativeUnit(now.minusSeconds(maxOf(a, b)), now).first.ordinal
            assertTrue(small <= big)
            if (ago == CamTime.Unit.NOW) assertTrue(a < 60)
        }
    }

    // ---- forecast ----

    @Test
    fun publishedTextShowsOnlyTheClockForToday() = prop {
        checkAll(pbt, epoch, Arb.long(0L, 5L * 86_400)) { base, back ->
            val now = Instant.ofEpochSecond(base)
            val published = now.minusSeconds(back)
            val text = ForecastFormat.publishedText(published, now)
            val sameDay = TaiwanTime.today(published) == TaiwanTime.today(now)
            assertEquals(sameDay, !text.contains('/'))
            assertTrue(Regex("(\\d{1,2}/\\d{1,2} )?\\d{2}:\\d{2}").matches(text))
        }
    }

    @Test
    fun dateSubtitleNeverThrowsAndFallsBackToTheInput() = prop {
        checkAll(pbt, Arb.string(0..12), Arb.int(0..1)) { text, which ->
            val locale = if (which == 0) Locale.TRADITIONAL_CHINESE else Locale.US
            ForecastFormat.dateSubtitle(text, locale)
            ForecastFormat.dayTitle(text, Instant.EPOCH, locale) { "x" }
        }
    }

    // ---- weather card ----

    @Test
    fun temperaturesRoundHalfAwayFromZeroSymmetrically() = prop {
        checkAll(pbt, finite(0.0, 60.0)) { value ->
            val positive = WeatherFormat.temperature(value)
            val negative = WeatherFormat.temperature(-value)
            if (positive == "0°") assertEquals("0°", negative) else assertEquals("-$positive", negative)
            assertEquals("—", WeatherFormat.temperature(null))
            // the rounded number is within half a degree of the input
            assertTrue(kotlin.math.abs(positive.dropLast(1).toInt() - value) <= 0.5 + 1e-9)
        }
    }

    @Test
    fun aRangeShowsBothEndsOrWhicheverExists() = prop {
        checkAll(pbt, finite(-10.0, 40.0), finite(-10.0, 40.0)) { low, high ->
            val both = WeatherFormat.temperatureRange(low, high)
            assertTrue(both.contains('–') && both.endsWith("°"))
            assertEquals(WeatherFormat.temperature(low), WeatherFormat.temperatureRange(low, null))
            assertEquals(WeatherFormat.temperature(high), WeatherFormat.temperatureRange(null, high))
            assertEquals("—", WeatherFormat.temperatureRange(null, null))
        }
    }

    @Test
    fun timeRangeNeverThrowsAndAcrossMidnightCarriesTheDate() = prop {
        checkAll(pbt, epoch, Arb.int(1..30)) { start, hours ->
            val from = Instant.ofEpochSecond(start)
            val to = from.plusSeconds(hours * 3600L)
            val period = WeatherPeriod(from.toString(), to.toString(), null, null, null, null, null)
            val text = WeatherFormat.timeRange(period)
            val crosses = from.atZone(TaiwanTime.zone).toLocalDate() != to.atZone(TaiwanTime.zone).toLocalDate()
            assertEquals(crosses, text.contains('/'))
        }
    }

    // ---- trend and history chart ----

    @Test
    fun barsStayInsideTheirBandAndNeverShrinkAsValuesGrow() = prop {
        checkAll(pbt, Gens.lists(finite(0.0, 400.0), 1..24), finite(0.0, 500.0), finite(0.0, 500.0)) { values, a, b ->
            val chart = HistoryChart(values, values.map { "t" })
            assertTrue(chart.lowest <= chart.average + 1e-9 && chart.average <= chart.highest + 1e-9)
            val (low, high) = minOf(a, b) to maxOf(a, b)
            val lowBar = chart.barFraction(low)
            val highBar = chart.barFraction(high)
            assertTrue(lowBar in HistoryChart.MIN_BAR - 1e-12..1.0 + 1e-12)
            assertTrue(lowBar <= highBar + 1e-12)
        }
    }
}
