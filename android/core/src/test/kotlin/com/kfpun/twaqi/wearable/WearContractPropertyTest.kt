package com.kfpun.twaqi.wearable

import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.boolean
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WearContractPropertyTest {
    private val text = Arb.string(0..12)

    /** Phone state survives the wire; duplicates in the favourites collapse and order is kept. */
    @Test
    fun phoneStateRoundTrips() = prop {
        checkAll(pbt, Arb.list(Arb.int(0..9999), 0..12), Arb.boolean().orNull(), text) { ids, pro, language ->
            val decoded = PhoneState.decode(PhoneState(ids, pro, language).encode())
            assertEquals(PhoneState(ids.distinct(), pro, language), decoded)
        }
    }

    @Test
    fun phoneStateDecodeNeverThrows() = prop {
        checkAll(pbt, Arb.string(0..60).orNull()) { raw ->
            PhoneState.decode(raw) // null or a state, never an exception
        }
    }

    @Test
    fun lockedHitsRoundTripInOrder() = prop {
        val field = Arb.string(0..8)
        val hits = Arb.list(Arb.bind(field, field, field, ::LockedComplicationHit), 0..6)
        checkAll(pbt, hits) { batch ->
            assertEquals(batch, LockedComplicationPayload.decode(LockedComplicationPayload.encode(batch)))
        }
    }

    @Test
    fun lockedDecodeIgnoresGarbageAndNeverThrows() = prop {
        checkAll(pbt, Arb.string(0..60).orNull()) { raw ->
            LockedComplicationPayload.decode(raw)
        }
        assertNull(PhoneState.decode(null))
    }
}
