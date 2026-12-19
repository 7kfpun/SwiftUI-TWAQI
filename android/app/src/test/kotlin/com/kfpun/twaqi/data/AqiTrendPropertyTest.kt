package com.kfpun.twaqi.data

import com.kfpun.twaqi.data.model.AirIndexType
import com.kfpun.twaqi.data.model.AqiTrend
import com.kfpun.twaqi.data.model.AqiTrendDirection
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.enum
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AqiTrendPropertyTest {
    private val series = Gens.lists(finite(0.0, 400.0), 0..20)
    private val tolerance = 1e-6

    @Test
    fun needsTwoReadings() = prop {
        checkAll(pbt, Gens.lists(finite(0.0, 400.0), 0..1)) { values -> assertNull(AqiTrend.from(values)) }
        checkAll(pbt, Gens.lists(finite(0.0, 400.0), 2..20)) { values ->
            assertTrue(AqiTrend.from(values) != null)
        }
    }

    /** With three readings or fewer both windows are the whole series, so there is nothing to compare. */
    @Test
    fun shortSeriesAreSteady() = prop {
        checkAll(pbt, Gens.lists(finite(0.0, 400.0), 2..3)) { values ->
            val trend = AqiTrend.from(values)!!
            assertEquals(AqiTrendDirection.STEADY, trend.direction)
            assertEquals(0.0, trend.magnitude, tolerance)
        }
    }

    @Test
    fun aFlatSeriesIsSteadyAtItsOwnLevel() = prop {
        checkAll(pbt, finite(0.0, 400.0), finite(0.0, 1.0)) { level, fraction ->
            val size = 2 + (fraction * 18).toInt()
            val trend = AqiTrend.from(List(size) { level })!!
            assertEquals(AqiTrendDirection.STEADY, trend.direction)
            assertEquals(level, trend.current, tolerance)
        }
    }

    /** Only the last nine readings can matter (three now, three from six hours before them). */
    @Test
    fun readingsOlderThanNineAreIgnored() = prop {
        checkAll(pbt, Gens.lists(finite(0.0, 400.0), 9..9), Gens.lists(finite(0.0, 400.0), 0..8)) { tail, older ->
            assertEquals(AqiTrend.from(tail), AqiTrend.from(older + tail))
        }
    }

    /** Adding the same amount to every reading moves where we are, never which way we are heading. */
    @Test
    fun shiftingEveryReadingKeepsTheVerdict() = prop {
        checkAll(pbt, series, finite(0.0, 100.0)) { values, shift ->
            val base = AqiTrend.from(values) ?: return@checkAll
            val moved = AqiTrend.from(values.map { it + shift })!!
            assertEquals(base.magnitude, moved.magnitude, tolerance)
            assertEquals(base.current + shift, moved.current, tolerance)
            // Direction can only differ when the magnitude sits on the threshold within rounding.
            if (kotlin.math.abs(base.magnitude - AqiTrend.STEADY_THRESHOLD) > tolerance) {
                assertEquals(base.direction, moved.direction)
            }
        }
    }

    /** Mirroring the readings through a constant turns improving into worsening and back. */
    @Test
    fun negatingTheSeriesFlipsTheDirection() = prop {
        checkAll(pbt, series) { values ->
            val base = AqiTrend.from(values) ?: return@checkAll
            val mirrored = AqiTrend.from(values.map { -it })!!
            assertEquals(base.magnitude, mirrored.magnitude, tolerance)
            if (kotlin.math.abs(base.magnitude - AqiTrend.STEADY_THRESHOLD) > tolerance) {
                val flipped = when (base.direction) {
                    AqiTrendDirection.IMPROVING -> AqiTrendDirection.WORSENING
                    AqiTrendDirection.WORSENING -> AqiTrendDirection.IMPROVING
                    AqiTrendDirection.STEADY -> AqiTrendDirection.STEADY
                }
                assertEquals(flipped, mirrored.direction)
            }
        }
    }

    /** A bigger threshold can only turn a verdict into "steady", never create a trend. */
    @Test
    fun raisingTheThresholdOnlyAddsSteadyVerdicts() = prop {
        checkAll(pbt, series, finite(0.0, 50.0), finite(0.0, 50.0)) { values, a, b ->
            val (low, high) = minOf(a, b) to maxOf(a, b)
            val loose = AqiTrend.from(values, low) ?: return@checkAll
            val strict = AqiTrend.from(values, high)!!
            assertEquals(loose.magnitude, strict.magnitude, tolerance)
            if (strict.direction != AqiTrendDirection.STEADY) assertEquals(loose.direction, strict.direction)
        }
    }

    /** The relative threshold scales with the readings, so units (ppm vs µg/m³) don't change the verdict. */
    @Test
    fun relativeThresholdIsScaleInvariant() = prop {
        checkAll(pbt, series, finite(0.5, 100.0), Arb.enum<AirIndexType>()) { values, factor, type ->
            if (type == AirIndexType.AQI) return@checkAll
            val base = AqiTrend.from(values, type) ?: return@checkAll
            val scaled = AqiTrend.from(values.map { it * factor }, type)!!
            val threshold = AqiTrend.relativeThreshold(values)
            if (kotlin.math.abs(base.magnitude - threshold) > 1e-6 * maxOf(1.0, threshold)) {
                assertEquals(base.direction, scaled.direction)
            }
        }
    }
}
