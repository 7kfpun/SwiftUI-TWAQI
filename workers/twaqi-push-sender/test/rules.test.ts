import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { decide, isInZone, isQuiet, localMinutes, minutesOfDay, publishedAt } from '../src/rules.ts'

// Property-based: each test states an invariant of rules.ts and lets fast-check
// search for a counter-example. Boundary cases are pinned with `examples`, so
// the FOX-13 edges (≥ / ≤, start inclusive, end exclusive) are always run.

const direction = fc.constantFrom('above' as const, 'below' as const)
const aqi = fc.integer({ min: 0, max: 500 })
// Whole minutes within 2020–2030, so Date maths stays exact.
const instant = fc.integer({ min: 1_577_836_800, max: 1_893_456_000 }).map((s) => new Date(s * 1000))
const hhmm = fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })).map(
  ([h, m]) => ({ text: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, minutes: h * 60 + m }),
)
const zones = fc.constantFrom('Asia/Taipei', 'Asia/Hong_Kong', 'Europe/London', 'America/New_York', 'Not/AZone', null)

const decision = fc.record({
  direction,
  threshold: aqi,
  value: aqi,
  wasInZone: fc.constantFrom(true, false, null, undefined),
  lastFiredAt: fc.option(instant.map((d) => d.toISOString()), { nil: null }),
  quiet: fc.boolean(),
  now: instant,
  cooldownMinutes: fc.integer({ min: 0, max: 24 * 60 }),
})

describe('isInZone', () => {
  it('"above" is value ≥ threshold and "below" is value ≤ threshold, edge included', () => {
    fc.assert(
      fc.property(aqi, aqi, (t, v) => {
        assert.equal(isInZone('above', t, v), v >= t)
        assert.equal(isInZone('below', t, v), v <= t)
      }),
      { examples: [[100, 100], [100, 99], [30, 30], [30, 31]] },
    )
  })

  it('the threshold itself is always in the zone', () => {
    fc.assert(fc.property(direction, aqi, (d, t) => assert.equal(isInZone(d, t, t), true)))
  })

  it('NaN (a station with no reading) is never in the zone', () => {
    fc.assert(fc.property(direction, aqi, (d, t) => assert.equal(isInZone(d, t, NaN), false)))
  })
})

describe('decide', () => {
  it('outside the zone is always "out" and clears in_zone', () => {
    fc.assert(
      fc.property(decision, (i) => {
        fc.pre(!isInZone(i.direction, i.threshold, i.value))
        assert.deepEqual(decide(i), { outcome: 'out', inZone: false })
      }),
    )
  })

  it('inside the zone always records in_zone, whatever the outcome', () => {
    fc.assert(
      fc.property(decision, (i) => {
        fc.pre(isInZone(i.direction, i.threshold, i.value))
        assert.equal(decide(i).inZone, true)
      }),
    )
  })

  it('never fires while already in the zone, so one crossing sends one alert', () => {
    fc.assert(
      fc.property(decision, (i) => {
        fc.pre(isInZone(i.direction, i.threshold, i.value))
        assert.equal(decide({ ...i, wasInZone: true }).outcome, 'still-in')
      }),
    )
  })

  it('never fires in quiet hours, and never holds the alert for later', () => {
    fc.assert(
      fc.property(decision, (i) => {
        fc.pre(isInZone(i.direction, i.threshold, i.value) && i.wasInZone !== true)
        const quiet = decide({ ...i, quiet: true })
        assert.deepEqual(quiet, { outcome: 'quiet', inZone: true })
        // The next run, after quiet hours, sees it as still-in.
        assert.equal(decide({ ...i, quiet: false, wasInZone: quiet.inZone }).outcome, 'still-in')
      }),
    )
  })

  it('a crossing is held back exactly while inside the cool-down', () => {
    fc.assert(
      fc.property(decision, fc.integer({ min: 0, max: 24 * 60 }), (i, ageMinutes) => {
        fc.pre(isInZone(i.direction, i.threshold, i.value) && i.wasInZone !== true)
        const lastFiredAt = new Date(i.now.getTime() - ageMinutes * 60_000).toISOString()
        const out = decide({ ...i, quiet: false, lastFiredAt }).outcome
        assert.equal(out, ageMinutes < i.cooldownMinutes ? 'cooldown' : 'fire')
      }),
    )
  })

  it('"fire" only happens for a fresh crossing, outside quiet hours and the cool-down', () => {
    fc.assert(
      fc.property(decision, (i) => {
        if (decide(i).outcome !== 'fire') return
        assert.equal(isInZone(i.direction, i.threshold, i.value), true)
        assert.notEqual(i.wasInZone, true)
        assert.equal(i.quiet, false)
      }),
    )
  })

  it('a value that bounces across the threshold fires at most once per cool-down', () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 40 }), (inside) => {
        let wasInZone: boolean | null = null
        let lastFiredAt: string | null = null
        let now = Date.UTC(2026, 9, 31)
        let fires = 0
        for (const isIn of inside) {
          now += 20 * 60_000 // the sender runs every 20 minutes
          const d = decide({
            direction: 'above', threshold: 100, value: isIn ? 120 : 80, wasInZone, lastFiredAt,
            quiet: false, now: new Date(now), cooldownMinutes: 180,
          })
          if (d.outcome === 'fire') {
            fires++
            lastFiredAt = new Date(now).toISOString()
          }
          wasInZone = d.inZone
        }
        // 40 runs span 800 minutes, so a 180-minute cool-down allows at most 5.
        assert.ok(fires <= 5, `fired ${fires} times`)
      }),
    )
  })
})

describe('quiet hours', () => {
  it('minutesOfDay reads every valid HH:mm and HH:mm:ss', () => {
    fc.assert(
      fc.property(hhmm, fc.integer({ min: 0, max: 59 }), ({ text, minutes }, s) => {
        assert.equal(minutesOfDay(text), minutes)
        assert.equal(minutesOfDay(`${text}:${String(s).padStart(2, '0')}`), minutes)
      }),
    )
  })

  it('minutesOfDay rejects out-of-range and non-time text', () => {
    fc.assert(
      fc.property(fc.integer({ min: 24, max: 99 }), fc.integer({ min: 0, max: 59 }), (h, m) => {
        assert.equal(minutesOfDay(`${h}:${String(m).padStart(2, '0')}`), null)
      }),
    )
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 60, max: 99 }), (h, m) => {
        assert.equal(minutesOfDay(`${h}:${m}`), null)
      }),
    )
    for (const bad of [null, undefined, '', 'noon']) assert.equal(minutesOfDay(bad), null)
  })

  it('localMinutes is always a minute of the day, and an unknown zone is Taipei', () => {
    fc.assert(
      fc.property(instant, zones, (now, zone) => {
        const m = localMinutes(now, zone)
        assert.ok(Number.isInteger(m) && m >= 0 && m < 1440)
        if (zone === null || zone === 'Not/AZone') assert.equal(m, localMinutes(now, 'Asia/Taipei'))
      }),
    )
  })

  it('Taipei is UTC+8 all year', () => {
    fc.assert(
      fc.property(instant, (now) => {
        const utc = now.getUTCHours() * 60 + now.getUTCMinutes()
        assert.equal(localMinutes(now, 'Asia/Taipei'), (utc + 8 * 60) % 1440)
      }),
    )
  })

  const window = (start: string, end: string, tz = 'Asia/Taipei') =>
    ({ dnd_enabled: true, dnd_start: start, dnd_end: end, timezone: tz })

  it('a window includes its start, excludes its end, and wraps past midnight', () => {
    fc.assert(
      fc.property(hhmm, hhmm, instant, ({ text: s, minutes: sm }, { text: e, minutes: em }, now) => {
        fc.pre(sm !== em)
        const t = localMinutes(now, 'Asia/Taipei')
        const expected = sm < em ? t >= sm && t < em : t >= sm || t < em
        assert.equal(isQuiet(window(s, e), now), expected)
      }),
    )
  })

  it('a window and its complement partition the day', () => {
    fc.assert(
      fc.property(hhmm, hhmm, instant, ({ text: s, minutes: sm }, { text: e, minutes: em }, now) => {
        fc.pre(sm !== em)
        assert.notEqual(isQuiet(window(s, e), now), isQuiet(window(e, s), now))
      }),
    )
  })

  it('is off when disabled, empty (start = end) or unreadable', () => {
    fc.assert(
      fc.property(hhmm, hhmm, instant, ({ text: s }, { text: e }, now) => {
        assert.equal(isQuiet({ ...window(s, e), dnd_enabled: false }, now), false)
        assert.equal(isQuiet(window(s, s), now), false)
        assert.equal(isQuiet(window(s, 'bad'), now), false)
        assert.equal(isQuiet(window(null as unknown as string, e), now), false)
      }),
    )
  })
})

describe('publishedAt', () => {
  it('reads a bare timestamp as Taiwan time (UTC+8)', () => {
    fc.assert(
      fc.property(instant, (d) => {
        const local = new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 19)
        assert.equal(publishedAt(local)?.getTime(), d.getTime())
      }),
    )
  })

  it('keeps an explicit offset', () => {
    fc.assert(
      fc.property(instant, (d) => {
        assert.equal(publishedAt(d.toISOString())?.getTime(), d.getTime())
      }),
    )
  })

  it('returns null for empty or unparsable text, never throws', () => {
    assert.equal(publishedAt(''), null)
    assert.equal(publishedAt(null), null)
    fc.assert(fc.property(fc.string(), (s) => {
      const r = publishedAt(s)
      assert.ok(r === null || Number.isFinite(r.getTime()))
    }))
  })
})
