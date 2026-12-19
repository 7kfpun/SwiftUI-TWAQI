package com.kfpun.twaqi.data.model

import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.enum
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Property tests beside [AirLevelTest]: the examples stay the spec, these state the invariants. */
class AirLevelPropertyTest {
    private val types = Arb.enum<AirIndexType>()
    private val readings = finite(-100.0, 7000.0)

    /** A level is a pure function of the value: it is exactly the band that contains the value. */
    @Test
    fun levelAgreesWithTheBandThatContainsTheValue() = prop {
        checkAll(pbt, types, readings) { type, value ->
            val containing = AirLevel.bands.getValue(type).filter { value in it }
            assertTrue(containing.size <= 1) // bands never overlap
            assertEquals(containing.singleOrNull()?.level ?: AirLevel.UNKNOWN, AirLevel.of(type, value))
        }
    }

    /** Worse air never gets a better level: the level is monotone in the reading while it is in range. */
    @Test
    fun levelNeverImprovesAsTheReadingRises() = prop {
        checkAll(pbt, types, readings, readings) { type, a, b ->
            val (low, high) = minOf(a, b) to maxOf(a, b)
            val lowLevel = AirLevel.of(type, low)
            val highLevel = AirLevel.of(type, high)
            if (lowLevel != AirLevel.UNKNOWN && highLevel != AirLevel.UNKNOWN) {
                assertTrue(lowLevel.ordinal <= highLevel.ordinal)
            }
        }
    }

    /** Past the last edge and below the first there is no level; the bands are a partition of one interval. */
    @Test
    fun outsideTheCoveredRangeIsUnknown() = prop {
        checkAll(pbt, types, finite(0.0, 1.0e6)) { type, offset ->
            val bands = AirLevel.bands.getValue(type)
            assertEquals(AirLevel.UNKNOWN, AirLevel.of(type, bands.first().from - 1e-9 - offset))
            assertEquals(AirLevel.UNKNOWN, AirLevel.of(type, bands.last().until + offset))
        }
    }

    @Test
    fun everyBandEdgeBelongsToTheUpperBand() {
        for ((type, bands) in AirLevel.bands) {
            bands.forEach { assertEquals(it.level, AirLevel.of(type, it.from)) }
        }
    }
}
