package com.kfpun.twaqi.push

import com.kfpun.twaqi.data.FavouritesRepositoryTest.MemoryStore
import com.kfpun.twaqi.data.favourites.FavouriteAlertsGateway
import com.kfpun.twaqi.data.favourites.FavouritesRepository
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.element
import io.kotest.property.arbitrary.int
import io.kotest.property.checkAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A random run of the reader's actions against the real favourites and alert code. After every step the
 * invariants from CLAUDE.md hold: an alert means a favourite, at most three alerted stations,
 * and reordering never touches alerts.
 */
class FavouritesAlertsModelPropertyTest {
    private sealed interface Step {
        data class AlertOn(val id: Int) : Step
        data class Unfavourite(val id: Int) : Step
        data class Favourite(val id: Int) : Step
        data class Reorder(val ids: List<Int>) : Step
    }

    private val steps: Arb<Step> = Arb.element(0, 1, 2, 3).let { kind ->
        Arb.bind(kind, Arb.int(1..6), Gens.lists(Arb.int(1..6), 0..6)) { k, id, ids ->
            when (k) {
                0 -> Step.AlertOn(id)
                1 -> Step.Unfavourite(id)
                2 -> Step.Favourite(id)
                else -> Step.Reorder(ids)
            }
        }
    }

    @Test
    fun alertsAndFavouritesStayInStep() = prop {
        checkAll(pbt, Gens.lists(steps, 1..40)) { run ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                val store = FakeAlertStore()
                lateinit var repository: FavouritesRepository
                val alerts = FavouriteAlerts(
                    store,
                    {
                        object : FavouriteStations {
                            override fun contains(stationId: Int) = repository.contains(stationId)
                            override fun add(stationId: Int) = repository.add(stationId)
                        }
                    },
                    { false },
                    RecordingLogger(),
                    scope
                )
                val gateway = object : FavouriteAlertsGateway {
                    override val alertedStationIds = alerts.alertedStationIds
                    override fun clear(stationId: Int) = alerts.clear(stationId)
                }
                repository = FavouritesRepository(MemoryStore(emptyList()), gateway)
                for (step in run) {
                    val before = alerts.alertedStationIds.value
                    when (step) {
                        is Step.AlertOn -> if (alerts.write(
                                StationAlertSetting.from(StationAlerts(above = 120)),
                                step.id,
                                null
                            )
                        ) {
                            alerts.addToFavourites(step.id)
                        }

                        is Step.Unfavourite -> repository.remove(step.id)

                        is Step.Favourite -> repository.add(step.id)

                        is Step.Reorder -> {
                            repository.reorder(step.ids)
                            assertEquals(before, alerts.alertedStationIds.value)
                        }
                    }
                    val alerted = alerts.alertedStationIds.value
                    assertTrue(
                        "alerts $alerted favourites ${repository.favourites.value}",
                        repository.favourites.value.containsAll(alerted)
                    )
                    assertTrue(alerted.size <= FavouriteAlerts.MAX_ALERTED_STATIONS)
                    assertEquals(repository.favourites.value.distinct(), repository.favourites.value)
                }
            } finally {
                scope.cancel()
            }
        }
    }

    /** Reordering with any list, stale ids and duplicates included, is a permutation of what was there. */
    @Test
    fun reorderKeepsTheSameFavourites() = prop {
        checkAll(pbt, Gens.lists(Arb.int(1..9), 0..8), Gens.lists(Arb.int(0..12), 0..10)) { initial, listed ->
            val repository = FavouritesRepository(MemoryStore(initial.distinct()))
            repository.reorder(listed)
            assertEquals(initial.distinct().sorted(), repository.favourites.value.sorted())
        }
    }
}
