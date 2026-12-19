package com.kfpun.twaqi.data

import com.kfpun.twaqi.data.model.AqiForecast
import com.kfpun.twaqi.data.model.Pollutant
import com.kfpun.twaqi.data.remote.ApiFormatException
import com.kfpun.twaqi.data.remote.ApiParser
import com.kfpun.twaqi.support.Gens
import com.kfpun.twaqi.support.pbt
import com.kfpun.twaqi.support.prop
import io.kotest.property.Arb
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.orNull
import io.kotest.property.arbitrary.string
import io.kotest.property.checkAll
import org.junit.Assert.assertEquals
import org.junit.Test

/** The parser is the API boundary: round-trips against a reference encoder, and never fails the wrong way. */
class ApiParserPropertyTest {
    private fun q(text: String) = "\"" + text.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\""

    /** A reference encoder written independently of the parser: the wire shape the API documents. */
    private fun encode(p: Pollutant, drop: String? = null): String {
        val fields = linkedMapOf(
            "station_id" to "${p.stationId}", "code" to q(p.code), "lat" to "${p.lat}", "lon" to "${p.lon}",
            "aqi" to "${p.aqi}", "pm25" to "${p.pm25}", "pm10" to "${p.pm10}", "no2" to "${p.no2}",
            "so2" to "${p.so2}", "co" to "${p.co}", "o3" to "${p.o3}",
            "wind_direction" to "${p.windDirection}", "wind_speed" to "${p.windSpeed}",
            "publish_time" to q(p.publishTime),
            "name" to """{"en":${q(p.name)},"zh":${q(p.nameLocal)}}""",
            "unknown_extra" to """{"anything":[1,2,3]}"""
        )
        if (drop != null) fields.remove(drop)
        return fields.entries.joinToString(",", "{", "}") { "${q(it.key)}:${it.value}" }
    }

    private fun body(rows: List<String>) = """{"success":true,"data":[${rows.joinToString(",")}]}"""

    @Test
    fun pollutantsRoundTripThroughTheWireFormat() = prop {
        checkAll(pbt, Gens.lists(Gens.pollutant, 0..6)) { list ->
            assertEquals(list, ApiParser.pollutants(body(list.map(::encode))))
        }
    }

    private val required = listOf(
        "station_id", "lat", "lon", "aqi", "pm25", "pm10", "no2", "so2", "co", "o3",
        "wind_direction", "wind_speed", "publish_time"
    )

    /** A reading missing any one number is dropped alone; its neighbours survive in order. */
    @Test
    fun aRowMissingARequiredFieldIsDroppedAlone() = prop {
        checkAll(pbt, Gens.lists(Gens.pollutant, 1..6), Arb.int(0..100), Arb.int(0..100)) { list, pickRow, pickField ->
            val row = pickRow % list.size
            val field = required[pickField % required.size]
            val rows = list.mapIndexed { i, p -> if (i == row) encode(p, drop = field) else encode(p) }
            assertEquals(list.filterIndexed { i, _ -> i != row }, ApiParser.pollutants(body(rows)))
        }
    }

    /** Whatever the bytes, a parser call either returns or throws the one documented exception. */
    @Test
    fun arbitraryTextNeverEscapesAsAnotherException() = prop {
        val noise = Arb.string(0..80)
        checkAll(pbt, noise) { text ->
            for (parse in listOf<(String) -> Any>(
                ApiParser::pollutants,
                ApiParser::stations,
                ApiParser::countries,
                ApiParser::history,
                ApiParser::forecasts
            )) {
                try {
                    parse(text)
                } catch (_: ApiFormatException) {
                }
            }
        }
    }

    /** Valid JSON of the wrong shape is rejected with the same exception, not a ClassCast or NPE. */
    @Test
    fun wrongShapedJsonIsAFormatError() {
        for (text in listOf("[]", "3", "null", "\"x\"", """{"success":false,"data":[]}""", """{"success":true}""")) {
            try {
                ApiParser.pollutants(text)
                throw AssertionError("expected a format error for $text")
            } catch (_: ApiFormatException) {
            }
        }
    }

    @Test
    fun forecastRowsKeepTheirFieldsOrAreDroppedWhole() = prop {
        val day = Arb.int(1..28).orNull()
        checkAll(pbt, Arb.string(1..4), day, Arb.string(0..8).orNull()) { area, aqi, content ->
            val row = buildString {
                append("""{"area":${q(area)},"forecast_date":"2026-11-01"""")
                if (aqi != null) append(""","aqi":$aqi""")
                if (content != null) append(""","content":${q(content)}""")
                append("}")
            }
            val parsed = ApiParser.forecasts("""{"data":[$row,{"forecast_date":"2026-11-01"},{"area":"x"}]}""")
            assertEquals(listOf(AqiForecast(area, "2026-11-01", aqi = aqi, content = content)), parsed)
        }
    }
}
