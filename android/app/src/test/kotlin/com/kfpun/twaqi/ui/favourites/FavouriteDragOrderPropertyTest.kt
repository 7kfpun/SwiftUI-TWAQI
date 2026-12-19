package com.kfpun.twaqi.ui.favourites

import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.map
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class FavouriteDragOrderPropertyTest {
    private val orders = Gens.lists(Arb.int(0..40), 0..12).map { it.distinct() }

    /** Dragging reorders the same stations: nothing appears, vanishes or duplicates. */
    @Test
    fun movingIsAPermutation() = prop {
        checkAll(pbt, orders, Arb.int(0..40), Arb.int(0..40)) { order, id, target ->
            val moved = FavouriteDragOrder.moveOnto(order, id, target)
            assertEquals(order.sorted(), moved.sorted())
        }
    }

    @Test
    fun theDraggedRowTakesTheTargetsPlace() = prop {
        checkAll(
            pbt,
            orders.map {
                it.ifEmpty { listOf(1, 2) } + listOf(100, 101)
            },
            Arb.int(0..100),
            Arb.int(0..100)
        ) { order, a, b ->
            val id = order[a % order.size]
            val target = order[b % order.size]
            val moved = FavouriteDragOrder.moveOnto(order, id, target)
            assertEquals(order.indexOf(target), moved.indexOf(id))
            // everyone else keeps their relative order
            assertEquals(order.filter { it != id }, moved.filter { it != id })
        }
    }

    @Test
    fun unknownRowsAndSelfDropsChangeNothing() = prop {
        checkAll(pbt, orders, Arb.int(41..99), Arb.int(0..40)) { order, stranger, other ->
            assertSame(order, FavouriteDragOrder.moveOnto(order, stranger, other))
            assertSame(order, FavouriteDragOrder.moveOnto(order, other, stranger))
            if (order.isNotEmpty()) assertSame(order, FavouriteDragOrder.moveOnto(order, order[0], order[0]))
        }
    }

    /** A drop only counts when the row ended up somewhere new, and then it reports the new order. */
    @Test
    fun dropReportsOnlyRealMoves() = prop {
        checkAll(pbt, orders.map { it + listOf(100, 101, 102) }, Arb.int(0..100), Arb.int(0..100)) { order, a, b ->
            val id = order[a % order.size]
            val target = order[b % order.size]
            val after = FavouriteDragOrder.moveOnto(order, id, target)
            val dropped = FavouriteDragOrder.drop(order, after, id)
            if (order.indexOf(id) == after.indexOf(id)) assertNull(dropped) else assertEquals(after, dropped)
            assertTrue(FavouriteDragOrder.drop(order, order, id) == null)
        }
    }
}
