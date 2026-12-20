package com.kfpun.twaqi.data

import com.kfpun.twaqi.R
import com.kfpun.twaqi.data.model.Wind
import com.kfpun.twaqi.support.finite
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WindPropertyTest {
    private val compass = listOf(
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
        "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"
    )
    private val speeds = finite(0.0, 30.0)
    private val degrees = finite(-720.0, 720.0)

    @Test
    fun compassIsOneOfSixteenPointsOrADashWhenCalm() = prop {
        checkAll(pbt, degrees, finite(-5.0, 30.0)) { direction, speed ->
            val point = Wind(direction, speed).compassPoint
            if (speed <= 0) assertEquals("—", point) else assertTrue(point in compass)
        }
    }

    /** A turn of any number of full circles points the same way. */
    @Test
    fun fullTurnsDoNotChangeTheCompassPoint() = prop {
        checkAll(pbt, Arb.int(-720..720), Arb.int(-3..3)) { whole, turns ->
            assertEquals(
                Wind(whole.toDouble(), 3.0).compassPoint,
                Wind(whole + 360.0 * turns, 3.0).compassPoint
            )
        }
    }

    /** The opposite wind is exactly eight of the sixteen points round the compass. */
    @Test
    fun oppositeDirectionIsHalfWayRound() = prop {
        checkAll(pbt, Arb.int(0..359)) { whole ->
            val a = compass.indexOf(Wind(whole.toDouble(), 3.0).compassPoint)
            val b = compass.indexOf(Wind((whole + 180).toDouble(), 3.0).compassPoint)
            assertEquals((a + 8) % 16, b)
        }
    }

    /** Each point owns a 22.5° arc centred on it. */
    @Test
    fun aDirectionNamesTheNearestPoint() = prop {
        checkAll(pbt, finite(0.0, 360.0)) { direction ->
            val named = compass.indexOf(Wind(direction, 3.0).compassPoint) * 22.5
            val gap = kotlin.math.abs(direction - named).let { minOf(it, 360 - it) }
            assertTrue("$direction vs $named", gap <= 11.25 + 1e-9)
        }
    }

    @Test
    fun strengthIsBoundedAndNeverDropsAsTheWindRises() = prop {
        checkAll(pbt, speeds, speeds) { a, b ->
            val (slow, fast) = Wind(0.0, minOf(a, b)) to Wind(0.0, maxOf(a, b))
            assertTrue(slow.strengthFraction in 0.0..1.0)
            assertTrue(fast.strengthLevel in 0..Wind.STRENGTH_STEPS)
            assertTrue(slow.strengthFraction <= fast.strengthFraction)
            assertTrue(slow.strengthLevel <= fast.strengthLevel)
            assertTrue(bandOf(slow) <= bandOf(fast))
        }
    }

    private val bands = listOf(
        R.string.wind_calm,
        R.string.wind_light_air,
        R.string.wind_light_breeze,
        R.string.wind_gentle_breeze,
        R.string.wind_moderate_breeze,
        R.string.wind_strong_breeze
    )

    private fun bandOf(wind: Wind): Int = bands.indexOf(wind.descriptor).also { assertTrue(it >= 0) }
}
