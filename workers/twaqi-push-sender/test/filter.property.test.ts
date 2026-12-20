import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { crossingFilter } from '../src/directus.ts'
import { decide, isInZone } from '../src/rules.ts'
import { matches, type Row } from './support/directus-filter.ts'

// Property-based companions to filter.test.ts (which keeps the readable
// examples). The filter is Directus's half of the matching and decide() is the
// sender's: they must agree on every row, so this is a differential test.

const direction = fc.constantFrom('above' as const, 'below' as const)
const stationIds = [105, 126, 7, 88]
const device = fc.record({
  archived: fc.boolean(),
  fcm_token: fc.constantFrom('tok', null),
  notifications_allowed: fc.constantFrom(true, false, null),
})
const row = fc.record({
  station_id: fc.constantFrom(...stationIds).map(String),
  direction,
  threshold: fc.integer({ min: 0, max: 500 }),
  in_zone: fc.constantFrom(true, false, null),
  enabled: fc.boolean(),
  archived: fc.boolean(),
  metric: fc.constantFrom('aqi', null, 'pm25'),
  device,
}) as fc.Arbitrary<Row>
const reading = fc.record({ stationId: fc.constantFrom(...stationIds), aqi: fc.double({ min: 0.5, max: 500, noNaN: true }) })
// Distinct stations, as the sender passes them (one reading per station).
const readings = fc.uniqueArray(reading, { selector: (r) => r.stationId, minLength: 1, maxLength: 4 })

const live = (r: Row) => {
  const d = r.device as { archived: boolean; fcm_token: string | null; notifications_allowed: boolean | null }
  return r.enabled === true && r.archived === false && (r.metric === 'aqi' || r.metric === null)
    && d.archived === false && d.fcm_token !== null && d.notifications_allowed === true
}

describe('crossingFilter', () => {
  it('returns a row exactly when it is live, on a station that was read, and decide() says its zone changed', () => {
    fc.assert(fc.property(fc.array(row, { maxLength: 12 }), readings, (rows, rs) => {
      const filter = crossingFilter(rs)
      for (const r of rows) {
        const rd = rs.find((x) => String(x.stationId) === r.station_id)
        let expected = false
        if (rd && live(r)) {
          const value = Math.round(rd.aqi)
          const d = decide({ direction: r.direction as 'above', threshold: r.threshold as number, value, wasInZone: r.in_zone as boolean | null, lastFiredAt: null, quiet: false, now: new Date(0), cooldownMinutes: 0 })
          expected = d.outcome === 'fire' || d.inZone !== (r.in_zone === true)
        }
        assert.equal(matches(filter, r), expected, JSON.stringify({ r, rd }))
      }
    }), { numRuns: 300 })
  })

  it('a row it returns is either about to fire or to be re-armed; a row it skips never needs a write (zone already as stored)', () => {
    fc.assert(fc.property(row.filter(live), reading, (r, rd) => {
      const inZone = isInZone(r.direction as 'above', r.threshold as number, Math.round(rd.aqi))
      const hit = matches(crossingFilter([{ stationId: rd.stationId, aqi: rd.aqi }]), { ...r, station_id: String(rd.stationId) })
      assert.equal(hit, inZone !== (r.in_zone === true))
    }), { numRuns: 300 })
  })

  it('what it says about a station does not depend on the other stations in the request, or their order', () => {
    fc.assert(fc.property(fc.array(row, { maxLength: 8 }), readings, (rows, rs) => {
      const together = crossingFilter(rs)
      const reversed = crossingFilter([...rs].reverse())
      for (const r of rows) {
        assert.equal(matches(together, r), matches(reversed, r))
        const own = rs.find((x) => String(x.stationId) === r.station_id)
        if (own) assert.equal(matches(together, r), matches(crossingFilter([own]), r))
      }
    }))
  })

  it('an alert exactly at the reading counts as in the zone, for both directions (inclusive)', () => {
    fc.assert(fc.property(direction, fc.integer({ min: 1, max: 500 }), fc.constantFrom(false, null), (d, n, inZone) => {
      const r: Row = { station_id: '105', direction: d, threshold: n, in_zone: inZone, enabled: true, archived: false, metric: 'aqi', device: { archived: false, fcm_token: 't', notifications_allowed: true } } as Row
      assert.equal(matches(crossingFilter([{ stationId: 105, aqi: n }]), r), true)
    }))
  })

  it('no stations, no rows', () => {
    fc.assert(fc.property(fc.array(row, { maxLength: 6 }), (rows) => {
      for (const r of rows) assert.equal(matches(crossingFilter([]), r), false)
    }))
  })

  it('survives JSON (it travels in a URL) and rounds the reading the way the sender does', () => {
    fc.assert(fc.property(readings, (rs) => {
      const f = crossingFilter(rs)
      assert.deepEqual(JSON.parse(JSON.stringify(f)), f)
      const half = rs.map((r) => ({ ...r, aqi: Math.round(r.aqi) }))
      assert.deepEqual(crossingFilter(half), f)
    }))
  })
})
