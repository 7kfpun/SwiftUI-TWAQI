import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { ApiError, deviceFields, plan, type SubscriptionRow } from '../src/app-api.ts'

// Property-based companions to app-api.test.ts (which keeps the readable
// examples). No network.

describe('deviceFields', () => {
  const hex = fc.stringMatching(/^[0-9a-f]{16,64}$/)
  const short = fc.string({ maxLength: 20 })
  const valid = fc.record({
    platform: fc.option(fc.constantFrom('ios', 'android'), { nil: undefined }),
    device_token: hex,
    environment: fc.constantFrom('sandbox', 'production'),
    fcm_token: fc.option(short, { nil: undefined }),
    app_version: fc.option(short, { nil: undefined }),
    locale: fc.option(short, { nil: undefined }),
    is_pro: fc.option(fc.boolean(), { nil: undefined }),
    notifications_allowed: fc.option(fc.boolean(), { nil: undefined }),
    dnd_enabled: fc.option(fc.boolean(), { nil: undefined }),
    dnd_start: fc.option(short, { nil: undefined }),
    timezone: fc.option(short, { nil: undefined }),
  }).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)))
  const intruders = fc.dictionary(fc.constantFrom('id', 'archived', 'secret_hash', 'device_id', 'in_zone', 'user_created', 'x'), fc.anything(), { maxKeys: 5 })
  const ALLOWED = new Set(['platform', 'device_token', 'fcm_token', 'environment', 'app_version', 'locale', 'is_pro', 'notifications_allowed', 'last_seen_at', 'dnd_enabled', 'dnd_start', 'dnd_end', 'timezone'])

  it('keeps only the fields a device may set, whatever else the body carries — and cannot be used to reach the sender\'s own state', () => {
    fc.assert(fc.property(valid, intruders, (v, extra) => {
      const out = deviceFields({ ...extra, ...v })
      for (const key of Object.keys(out)) assert.ok(ALLOWED.has(key), key)
      for (const key of Object.keys(extra)) assert.equal(key in out, false)
    }))
  })

  it('is idempotent: what it returns is accepted again unchanged', () => {
    fc.assert(fc.property(valid, (v) => {
      const once = deviceFields(v)
      assert.deepEqual(deviceFields(once), once)
    }))
  })

  it('whatever it refuses is a 400 ApiError, never another exception, on any body', () => {
    fc.assert(fc.property(fc.dictionary(fc.constantFrom(...ALLOWED), fc.anything(), { maxKeys: 8 }), (body) => {
      try {
        deviceFields(body)
      } catch (e) {
        assert.ok(e instanceof ApiError, String(e))
        assert.equal(e.status, 400)
      }
    }))
  })

})

describe('plan', () => {
  const rows = fc.uniqueArray(
    fc.record({
      id: fc.integer({ min: 1, max: 40 }),
      direction: fc.constantFrom('above' as const, 'below' as const),
      threshold: fc.integer({ min: 0, max: 500 }),
      enabled: fc.boolean(),
      site_id: fc.option(fc.constantFrom('s1', 's2'), { nil: null }),
    }),
    { selector: (r) => r.id, maxLength: 8 },
  ).map((rs): SubscriptionRow[] => rs.map((r) => ({ ...r, station_id: '105', metric: 'aqi' })))
  const wanted = fc.option(fc.integer({ min: 0, max: 500 }), { nil: null })
  const alerts = fc.record({ above: wanted, below: wanted })
  const site = fc.option(fc.constantFrom('s1', 's2'), { nil: null })

  /** The rows after the writes, as the route makes them. */
  function apply(existing: SubscriptionRow[], p: ReturnType<typeof plan>, siteId: string | null): SubscriptionRow[] {
    let next = Math.max(100, ...existing.map((r) => r.id)) + 1
    const out = existing.filter((r) => !p.archive.includes(r.id)).map((r) => ({ ...r }))
    for (const item of p.save) {
      const row = item.id ? out.find((r) => r.id === item.id)! : out[out.push({ id: next++, station_id: '105', site_id: null, metric: 'aqi', direction: item.direction, threshold: item.threshold, enabled: true }) - 1]
      row.threshold = item.threshold
      row.enabled = true
      if (item.site_id) row.site_id = item.site_id
    }
    return out
  }

  it('after the writes each direction has exactly the alert asked for — one enabled row, or none — and nothing else survives', () => {
    fc.assert(fc.property(rows, site, alerts, (existing, siteId, a) => {
      const after = apply(existing, plan(existing, '105', siteId, a), siteId)
      for (const direction of ['above', 'below'] as const) {
        const live = after.filter((r) => r.direction === direction)
        if (a[direction] === null) assert.equal(live.length, 0)
        else {
          assert.equal(live.length, 1)
          assert.equal(live[0].threshold, a[direction])
          assert.equal(live[0].enabled, true)
          if (siteId) assert.equal(live[0].site_id, siteId)
        }
      }
    }))
  })

  it('is idempotent: planning again after the writes changes nothing', () => {
    fc.assert(fc.property(rows, site, alerts, (existing, siteId, a) => {
      const after = apply(existing, plan(existing, '105', siteId, a), siteId)
      assert.deepEqual(plan(after, '105', siteId, a), { save: [], archive: [] })
    }))
  })

  it('only ever touches rows that exist, never archives and saves the same row, and never archives twice', () => {
    fc.assert(fc.property(rows, site, alerts, (existing, siteId, a) => {
      const p = plan(existing, '105', siteId, a)
      const ids = new Set(existing.map((r) => r.id))
      for (const id of p.archive) assert.ok(ids.has(id))
      assert.equal(new Set(p.archive).size, p.archive.length)
      for (const s of p.save) if (s.id !== undefined) {
        assert.ok(ids.has(s.id))
        assert.equal(p.archive.includes(s.id), false)
      }
      assert.ok(p.save.length <= 2)
    }))
  })

  it('a row already right is left alone: no writes at all', () => {
    fc.assert(fc.property(fc.record({ above: fc.integer({ min: 0, max: 500 }), below: fc.integer({ min: 0, max: 500 }) }), site, (a, siteId) => {
      const existing: SubscriptionRow[] = [
        { id: 1, station_id: '105', site_id: siteId, metric: 'aqi', direction: 'above', threshold: a.above, enabled: true },
        { id: 2, station_id: '105', site_id: siteId, metric: 'aqi', direction: 'below', threshold: a.below, enabled: true },
      ]
      assert.deepEqual(plan(existing, '105', siteId, a), { save: [], archive: [] })
    }))
  })

  it('turning an alert off archives (soft), it never produces a delete — the plan has no such operation', () => {
    fc.assert(fc.property(rows, site, (existing, siteId) => {
      const p = plan(existing, '105', siteId, { above: null, below: null })
      assert.deepEqual(p.save, [])
      assert.deepEqual([...p.archive].sort((a, b) => a - b), existing.map((r) => r.id).sort((a, b) => a - b))
    }))
  })
})
