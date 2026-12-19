import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { ApiError, credentials, deviceFields, handleApp, plan, sha256, type SubscriptionRow } from '../src/app-api.ts'
import { fakeDirectus } from './support/fake-directus.ts'

// Property-based companions to app-api.test.ts (which keeps the readable
// examples). Directus is an in-memory fake; no network.

const secret = fc.stringMatching(/^[A-Za-z0-9_-]{32,128}$/)
const upper = (s: string) => s.toUpperCase()

describe('sha256', () => {
  it('is SHA-256 as lowercase hex (differential against node:crypto), and never the secret itself', () => {
    fc.assert(fc.asyncProperty(fc.string({ maxLength: 200 }), async (s) => {
      const out = await sha256(s)
      assert.equal(out, createHash('sha256').update(s).digest('hex'))
      assert.match(out, /^[0-9a-f]{64}$/)
    }), { numRuns: 100 })
  })
})

describe('credentials', () => {
  const request = (id: string, auth: string) => new Request('https://push.test/app/v1/device', { headers: { 'X-Device-Id': id, Authorization: auth } })

  it('a well-formed id and secret give the lower-cased id and only the secret\'s hash', () =>
    fc.assert(fc.asyncProperty(fc.uuid(), secret, fc.boolean(), async (id, s, shout) => {
      const out = await credentials(request(shout ? upper(id) : id, `Bearer ${s}`))
      assert.equal(out.deviceId, id.toLowerCase())
      assert.equal(out.secretHash, await sha256(s))
      assert.equal(JSON.stringify(out).includes(s), false)
    }), { numRuns: 60 }))

  it('anything else is a 401 and nothing but a 401', () =>
    fc.assert(fc.asyncProperty(fc.string({ maxLength: 50 }), fc.string({ maxLength: 60 }), async (id, auth) => {
      try {
        await credentials(request(id.replace(/[^\x20-\x7e]/g, ''), auth.replace(/[^\x20-\x7e]/g, '')))
      } catch (e) {
        assert.ok(e instanceof ApiError)
        assert.equal(e.status, 401)
      }
    }), { numRuns: 100 }))

  it('a secret shorter than 32 or longer than 128 characters is refused', () =>
    fc.assert(fc.asyncProperty(fc.uuid(), fc.oneof(fc.stringMatching(/^[A-Za-z0-9_-]{1,31}$/), fc.stringMatching(/^[A-Za-z0-9_-]{129,140}$/)), async (id, s) => {
      await assert.rejects(credentials(request(id, `Bearer ${s}`)), (e: ApiError) => e.status === 401)
    }), { numRuns: 40 }))
})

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

  it('every field it keeps has the value the app sent; platform defaults to ios', () => {
    fc.assert(fc.property(valid, (v) => {
      const out = deviceFields(v)
      for (const [k, x] of Object.entries(v)) assert.equal(out[k], x)
      assert.equal(out.platform, v.platform ?? 'ios')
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

  it('a field with the wrong type or an over-long string is refused', () => {
    fc.assert(fc.property(valid, fc.constantFrom('is_pro', 'dnd_enabled', 'notifications_allowed'), fc.oneof(fc.string(), fc.integer()), (v, key, bad) => {
      assert.throws(() => deviceFields({ ...v, [key]: bad }), (e: ApiError) => e.status === 400)
    }))
    fc.assert(fc.property(valid, fc.constantFrom('fcm_token', 'app_version', 'locale', 'timezone'), fc.integer({ min: 513, max: 600 }), (v, key, n) => {
      assert.throws(() => deviceFields({ ...v, [key]: 'x'.repeat(n) }), (e: ApiError) => e.status === 400)
    }), { numRuns: 20 })
  })

  it('an iOS device needs an APNs-looking token and a known environment; Android may omit the token', () => {
    fc.assert(fc.property(valid, (v) => {
      assert.throws(() => deviceFields({ ...v, platform: 'ios', device_token: undefined }), (e: ApiError) => e.status === 400)
      assert.throws(() => deviceFields({ ...v, device_token: 'not hex!' }), (e: ApiError) => e.status === 400)
      assert.throws(() => deviceFields({ ...v, environment: 'staging' }), (e: ApiError) => e.status === 400)
      assert.doesNotThrow(() => deviceFields({ ...v, platform: 'android', device_token: undefined }))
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

describe('app API against a fake Directus (stateful)', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const A = { id: '6f1c2e7a-0000-4000-8000-00000000000a', secret: 'a'.repeat(43) }
  const B = { id: '6f1c2e7a-0000-4000-8000-00000000000b', secret: 'b'.repeat(43) }
  const env = { DIRECTUS_URL: 'https://cms.test', DIRECTUS_PUSH_TOKEN: 'worker' }
  const deviceBody = (n: number) => ({ device_token: String(n).padStart(2, '0').repeat(16), environment: 'production' })

  async function call(method: string, path: string, who: { id: string; secret: string }, body?: unknown) {
    const res = await handleApp(new Request(`https://push.test${path}`, {
      method,
      headers: { 'X-Device-Id': who.id, Authorization: `Bearer ${who.secret}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env)
    return { status: res!.status, body: (await res!.json()) as Record<string, any> }
  }

  const op = fc.record({
    who: fc.constantFrom('A', 'B'),
    station: fc.constantFrom('105', '126', '7'),
    above: fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
    below: fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
    archiveAll: fc.boolean(),
  })

  it('any sequence of alert changes ends with each device\'s live alerts exactly as last asked, with nothing deleted and no cross-talk', () =>
    fc.assert(fc.asyncProperty(fc.array(op, { maxLength: 12 }), async (ops) => {
      const world = fakeDirectus()
      globalThis.fetch = world.fetch
      const who = { A, B }
      await call('PUT', '/app/v1/device', A, deviceBody(1))
      await call('PUT', '/app/v1/device', B, deviceBody(2))
      // Model: device → station → alerts.
      const model: Record<string, Record<string, { above: number | null; below: number | null }>> = { A: {}, B: {} }
      let maxRows = 0
      for (const o of ops) {
        if (o.archiveAll) {
          assert.equal((await call('POST', '/app/v1/archive-all', who[o.who as 'A'])).status, 200)
          model[o.who] = {}
        } else {
          const res = await call('PUT', `/app/v1/stations/${o.station}`, who[o.who as 'A'], { above: o.above, below: o.below })
          assert.equal(res.status, 200)
          if (o.above === null && o.below === null) delete model[o.who][o.station]
          else model[o.who][o.station] = { above: o.above, below: o.below }
        }
        // Soft delete only: the table never shrinks.
        assert.ok(world.tables.twaqi_push_subscriptions.length >= maxRows)
        maxRows = world.tables.twaqi_push_subscriptions.length
      }
      for (const [name, device] of [['A', 1], ['B', 2]] as const) {
        const live = world.tables.twaqi_push_subscriptions.filter((r) => r.device === device && r.archived === false)
        const seen = new Set<string>()
        for (const r of live) {
          const key = `${r.station_id}/${r.direction}`
          assert.equal(seen.has(key), false, `duplicate live row ${key}`)
          seen.add(key)
          assert.equal(r.enabled, true)
        }
        const expected = new Set(Object.entries(model[name]).flatMap(([st, a]) => (['above', 'below'] as const).filter((d) => a[d] !== null).map((d) => `${st}/${d}`)))
        assert.deepEqual(seen, expected)
        for (const r of live) assert.equal(r.threshold, (model[name] as any)[r.station_id as string][r.direction as 'above'])
        // What the app reads back is the same set.
        const got = await call('GET', '/app/v1/device', who[name])
        assert.equal(got.body.subscriptions.length, live.length)
      }
      // Archived rows stay switched off.
      for (const r of world.tables.twaqi_push_subscriptions.filter((x) => x.archived === true)) assert.notEqual(r.enabled, true)
    }), { numRuns: 60 }))
})
