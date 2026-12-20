package com.kfpun.twaqi.support

import io.kotest.property.Arb
import io.kotest.property.PropTestConfig
import io.kotest.property.arbitrary.double
import io.kotest.property.arbitrary.filter

/** Fixed seed and a bounded run count, so property tests are reproducible in CI. */
const val PBT_SEED = 20261220L
const val PBT_RUNS = 300

val pbt: PropTestConfig = PropTestConfig(seed = PBT_SEED, iterations = PBT_RUNS)

/** Runs a suspend property body (checkAll / forAll) from a plain JUnit `@Test`. */
fun prop(block: suspend () -> Unit) = kotlinx.coroutines.runBlocking { block() }

/** Kotest's double generator mixes NaN and infinities into its edge cases; the app never sees them. */
fun finite(min: Double, max: Double): Arb<Double> = Arb.double(min, max).filter { it.isFinite() }
