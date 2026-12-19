package com.kfpun.twaqi.support

import com.kfpun.twaqi.data.model.HistoricalPollutant
import com.kfpun.twaqi.data.model.Pollutant
import io.kotest.property.Arb
import io.kotest.property.arbitrary.bind
import io.kotest.property.arbitrary.double
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.string

/** Generators shared by the property tests. Everything is finite and Taiwan-sized, never NaN. */
object Gens {
    val reading: Arb<Double> = finite(0.0, 500.0)
    val smallText: Arb<String> = Arb.string(0..6)

    /** `yyyy-MM-dd HH:mm:ss`, a Taiwan wall-clock time on the hour. */
    val publishTime: Arb<String> =
        Arb.bind(Arb.int(2024..2027), Arb.int(1..12), Arb.int(1..28), Arb.int(0..23)) { y, m, d, h ->
            "%04d-%02d-%02d %02d:00:00".format(y, m, d, h)
        }

    val pollutant: Arb<Pollutant> = Arb.bind(
        Arb.int(1..999),
        finite(21.0, 26.0),
        finite(118.0, 123.0),
        reading,
        reading,
        publishTime,
        smallText
    ) { id, lat, lon, a, b, time, name ->
        Pollutant(
            stationId = id, code = "c$id", lat = lat, lon = lon,
            aqi = a, pm25 = b, pm10 = a, no2 = b, so2 = a, co = b / 100, o3 = a,
            windDirection = b % 360, windSpeed = a % 20, publishTime = time,
            name = name, nameLocal = name + "中"
        )
    }

    val historical: Arb<HistoricalPollutant> = Arb.bind(reading, reading, publishTime) { a, b, time ->
        HistoricalPollutant(a, b, a, b, a, b / 100, b, a % 360, b % 20, time)
    }

    fun <T> lists(arb: Arb<T>, size: IntRange = 0..12): Arb<List<T>> = Arb.list(arb, size)
}
