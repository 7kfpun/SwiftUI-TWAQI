import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { HISTORY_ROUTE, hourKey, parseHourKey, shouldWriteHour, staleHourKeys, sweepDue, sweepHour } from '../src/history.ts'

// Property-based companions to history.test.ts, which keeps the readable
// examples. Wall-clock minutes 2020–2035 are read off an ISO string, never off
// a local zone, so the suite behaves the same on any machine.

const MIN = Date.UTC(2020, 0, 1) / 60_000
const MAX = Date.UTC(2035, 0, 1) / 60_000
const wallClock = fc.integer({ min: MIN, max: MAX }).map((m) => new Date(m * 60_000))
const stampOf = (d: Date) => d.toISOString().slice(0, 16).replace(/[-T:]/g, '')
const stamp = wallClock.map(stampOf)
const site = fc.stringMatching(/^[0-9A-Za-z]{1,6}$/)
const HOUR_MS = 3_600_000

describe('hourKey / parseHourKey', () => {
  it('round-trips: the key names the same site and the same hour as the stamp', () => {
    fc.assert(fc.property(site, wallClock, (s, d) => {
      const parsed = parseHourKey(hourKey(s, stampOf(d))!)
      assert.equal(parsed?.siteId, s)
      assert.equal(parsed?.hour, Math.floor(d.getTime() / HOUR_MS))
    }))
  })

  it('every minute of one hour gives one key', () => {
    fc.assert(fc.property(site, wallClock, fc.integer({ min: 0, max: 59 }), (s, d, minute) => {
      const top = new Date(Math.floor(d.getTime() / HOUR_MS) * HOUR_MS)
      const later = new Date(top.getTime() + minute * 60_000)
      assert.equal(hourKey(s, stampOf(later)), hourKey(s, stampOf(top)))
    }))
  })

  it('later wall-clock hours get larger hour numbers, and consecutive hours differ by one (no DST, year ends)', () => {
    fc.assert(fc.property(wallClock, wallClock, (a, b) => {
      const ha = parseHourKey(hourKey('1', stampOf(a))!)!.hour
      const hb = parseHourKey(hourKey('1', stampOf(b))!)!.hour
      assert.equal(Math.sign(ha - hb), Math.sign(Math.floor(a.getTime() / HOUR_MS) - Math.floor(b.getTime() / HOUR_MS)))
    }))
    fc.assert(fc.property(wallClock, (d) => {
      const next = new Date(d.getTime() + HOUR_MS)
      const diff = parseHourKey(hourKey('1', stampOf(next))!)!.hour - parseHourKey(hourKey('1', stampOf(d))!)!.hour
      assert.equal(diff, 1)
    }))
  })

  it('a key is always accepted by the public route, and the route captures exactly the key', () => {
    fc.assert(fc.property(site, stamp, (s, st) => {
      const key = hourKey(s, st)!
      assert.equal(HISTORY_ROUTE.exec(`/station-cams/${key}`)?.[1], key)
    }))
  })

  it('never throws, and anything that is not 12 digits is not a stamp', () => {
    fc.assert(fc.property(site, fc.string(), (s, text) => {
      const key = hourKey(s, text)
      if (!/^\d{12}$/.test(text)) assert.equal(key, null)
      parseHourKey(text)
    }))
  })

  it('a key that is not an hourly key parses to null', () => {
    fc.assert(fc.property(site, (s) => {
      assert.equal(parseHourKey(`stations/${s}.jpg`), null)
      assert.equal(parseHourKey(`manifest/${s}.json`), null)
    }))
  })
})

describe('staleHourKeys', () => {
  // One site, a spread of hours around its anchor.
  const scenario = fc.record({
    site,
    anchor: wallClock,
    offsets: fc.uniqueArray(fc.integer({ min: -200, max: 30 }), { maxLength: 40 }),
    days: fc.integer({ min: 1, max: 5 }),
  })
  const keyAt = (s: string, anchor: Date, offset: number) => hourKey(s, stampOf(new Date(anchor.getTime() + offset * HOUR_MS)))!

  it('never deletes the anchor hour or anything newer, and always deletes what is a full window older', () => {
    fc.assert(fc.property(scenario, ({ site: s, anchor, offsets, days }) => {
      const keys = offsets.map((o) => keyAt(s, anchor, o))
      const stale = new Set(staleHourKeys(keys, { [s]: keyAt(s, anchor, 0) }, days))
      offsets.forEach((o, i) => {
        if (o >= 0) assert.equal(stale.has(keys[i]), false)
        if (o <= -24 * days) assert.equal(stale.has(keys[i]), true)
        if (o > -24 * days) assert.equal(stale.has(keys[i]), false)
      })
    }))
  })

  it('is idempotent: after deleting the stale keys, nothing more is stale', () => {
    fc.assert(fc.property(scenario, ({ site: s, anchor, offsets, days }) => {
      const keys = offsets.map((o) => keyAt(s, anchor, o))
      const anchors = { [s]: keyAt(s, anchor, 0) }
      const gone = new Set(staleHourKeys(keys, anchors, days))
      assert.deepEqual(staleHourKeys(keys.filter((k) => !gone.has(k)), anchors, days), [])
    }))
  })

  it('a longer window never deletes more', () => {
    fc.assert(fc.property(scenario, ({ site: s, anchor, offsets, days }) => {
      const keys = offsets.map((o) => keyAt(s, anchor, o))
      const anchors = { [s]: keyAt(s, anchor, 0) }
      const short = new Set(staleHourKeys(keys, anchors, days))
      for (const k of staleHourKeys(keys, anchors, days + 1)) assert.equal(short.has(k), true)
    }))
  })

  it('is a subset of the input, ignores key order, and keeps keys that are not hourly', () => {
    fc.assert(fc.property(scenario, fc.array(fc.string(), { maxLength: 5 }), ({ site: s, anchor, offsets, days }, junk) => {
      const keys = offsets.map((o) => keyAt(s, anchor, o))
      const anchors = { [s]: keyAt(s, anchor, 0) }
      const forward = staleHourKeys([...keys, ...junk], anchors, days)
      const backward = staleHourKeys([...keys, ...junk].reverse(), anchors, days)
      assert.deepEqual([...forward].sort(), [...backward].sort())
      for (const k of forward) assert.equal(parseHourKey(k) !== null, true)
      for (const k of forward) assert.equal(keys.includes(k), true)
    }))
  })

  it('a site with no anchor is measured against the newest anchor of all', () => {
    fc.assert(fc.property(scenario, ({ site: s, anchor, offsets, days }) => {
      const other = s === 'zz' ? 'yy' : 'zz'
      const keys = offsets.map((o) => keyAt(other, anchor, o))
      const viaNewest = staleHourKeys(keys, { [s]: keyAt(s, anchor, 0) }, days)
      const viaOwn = staleHourKeys(keys, { [other]: keyAt(other, anchor, 0) }, days)
      assert.deepEqual(viaNewest, viaOwn)
    }))
  })

  it('no anchors at all deletes nothing', () => {
    fc.assert(fc.property(scenario, ({ site: s, anchor, offsets }) => {
      assert.deepEqual(staleHourKeys(offsets.map((o) => keyAt(s, anchor, o)), {}), [])
    }))
  })
})

describe('sweepHour / sweepDue', () => {
  const anchors = fc.dictionary(site, wallClock.map((d) => d), { maxKeys: 8 }).map((m) => {
    const out: Record<string, string> = {}
    for (const [s, d] of Object.entries(m)) out[s] = hourKey(s, stampOf(d))!
    return { out, dates: Object.values(m) }
  })

  it('names the newest anchor hour as yyyy-MM-dd/HH, whatever order the sites are in', () => {
    fc.assert(fc.property(anchors, ({ out, dates }) => {
      const hour = sweepHour(out)
      if (dates.length === 0) return assert.equal(hour, null)
      const newest = new Date(Math.max(...dates.map((d) => d.getTime())))
      assert.equal(hour, `${newest.toISOString().slice(0, 10)}/${newest.toISOString().slice(11, 13)}`)
      const reversed = Object.fromEntries(Object.entries(out).reverse())
      assert.equal(sweepHour(reversed), hour)
    }))
  })

  it('an anchor older than the newest does not change it; undefined and junk entries are ignored', () => {
    fc.assert(fc.property(anchors, wallClock, (a, extra) => {
      const hour = sweepHour(a.out)
      fc.pre(hour !== null)
      const noise = { ...a.out, gone: undefined, junk: 'not-a-key' }
      assert.equal(sweepHour(noise), hour)
      const newest = Math.max(...a.dates.map((d) => d.getTime()))
      if (extra.getTime() <= newest) assert.equal(sweepHour({ ...a.out, extra: hourKey('extra', stampOf(extra))! }), hour)
    }))
  })

  it('a sweep is owed exactly when the last swept hour is not the newest anchor hour', () => {
    fc.assert(fc.property(anchors, fc.option(fc.string(), { nil: undefined }), ({ out }, swept) => {
      const due = sweepDue(out, swept)
      const hour = sweepHour(out)
      assert.equal(due === null, hour === null || hour === swept)
      if (due !== null) assert.equal(due, hour)
      // Once swept for that hour, nothing is owed until a newer one shows up.
      assert.equal(sweepDue(out, hour ?? undefined), null)
    }))
  })
})

describe('shouldWriteHour', () => {
  it('writes the first frame of each hour only: one object per distinct hour of a frame stream', () => {
    fc.assert(fc.property(fc.array(wallClock, { minLength: 1, maxLength: 60 }), (dates) => {
      const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime())
      let last: string | undefined
      let written = 0
      for (const d of sorted) {
        const key = hourKey('1', stampOf(d))
        if (shouldWriteHour(key, last)) {
          written++
          last = key
        }
      }
      assert.equal(written, new Set(sorted.map((d) => Math.floor(d.getTime() / HOUR_MS))).size)
    }))
  })

  it('never writes a malformed stamp, and never rewrites the hour just written', () => {
    fc.assert(fc.property(fc.option(fc.string(), { nil: undefined }), site, stamp, (last, s, st) => {
      assert.equal(shouldWriteHour(null, last), false)
      const key = hourKey(s, st)!
      assert.equal(shouldWriteHour(key, key), false)
    }))
  })
})
