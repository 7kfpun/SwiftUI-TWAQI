import assert from 'node:assert/strict'
import { afterEach, before, describe, it } from 'node:test'
import fc from 'fast-check'
import { run } from '../src/index.ts'
import { isInZone } from '../src/rules.ts'
import { matches } from './support/directus-filter.ts'

// Property-based companions to run.test.ts and node-run.test.ts. run() is
// driven against in-memory fakes of the AQI API, Directus and FCM, so the
// whole send loop is checked as a state machine: what it sends, what it saves,
// and that a second run never repeats an alert.

type Dev = { id: number; archived: boolean; fcm_token: string; notifications_allowed: boolean; locale: string; dnd_enabled: boolean; dnd_start: null; dnd_end: null; timezone: string }
type Sub = { id: number; station_id: string; direction: 'above' | 'below'; threshold: number; in_zone: boolean | null; enabled: boolean; archived: boolean; metric: 'aqi' | null; last_fired_at: string | null; last_value: number | null; site_id: null; device: Dev }

let account: string
before(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign'],
  )
  const der = Buffer.from(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))).toString('base64')
  const label = ['PRIVATE', 'KEY'].join(' ')
  account = JSON.stringify({ project_id: 'p', client_email: `prop-${Date.now()}@p.iam.gserviceaccount.com`, private_key: `-----BEGIN ${label}-----\n${der}\n-----END ${label}-----\n` })
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function world(subs: Sub[], aqi: Record<number, number>) {
  const sent: string[] = []
  const dead = (t: string) => t.startsWith('dead')
  const refused = (t: string) => t.startsWith('bad')
  const state = { aqi }
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.hostname === 'aqi.test') {
      return Response.json({ success: true, data: Object.entries(state.aqi).map(([id, v]) => ({ station_id: Number(id), aqi: v, name: { en: `S${id}` }, publish_time: null })) })
    }
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 't', expires_in: 3600 })
    if (url.hostname === 'fcm.googleapis.com') {
      const token = JSON.parse(String(init.body)).message.token as string
      sent.push(token)
      if (dead(token)) return new Response('{"error":{"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}', { status: 404 })
      if (refused(token)) return new Response('{"error":{"status":"PERMISSION_DENIED"}}', { status: 403 })
      return Response.json({ name: `projects/p/messages/${sent.length}` })
    }
    const method = init.method ?? 'GET'
    if (url.pathname.endsWith('/twaqi_push_subscriptions') && method === 'GET') {
      const filter = JSON.parse(url.searchParams.get('filter')!)
      return Response.json({ data: subs.filter((s) => matches(filter, s as never)).map((s) => structuredClone(s)) })
    }
    if (url.pathname.endsWith('/twaqi_push_subscriptions') && method === 'PATCH') {
      for (const u of JSON.parse(String(init.body)) as Array<{ id: number }>) Object.assign(subs.find((s) => s.id === u.id)!, u)
      return Response.json({ data: [] })
    }
    if (url.pathname.endsWith('/twaqi_push_devices') && method === 'PATCH') {
      const { keys, data } = JSON.parse(String(init.body))
      for (const s of subs) if (keys.includes(s.device.id)) Object.assign(s.device, data)
      return Response.json({ data: [] })
    }
    return Response.json({ data: [] })
  }) as typeof fetch
  return { sent, state }
}

const env = () => ({ FCM_SERVICE_ACCOUNT: account, DIRECTUS_URL: 'https://cms.test', DIRECTUS_PUSH_TOKEN: 'w', AQI_API_BASE: 'https://aqi.test/api', SYNC_TOKEN: 'x', COOLDOWN_MINUTES: '0' }) as never
const NOW = new Date('2026-11-05T04:35:00Z')

const sub = (id: number) => fc.record({
  station: fc.constantFrom(105, 126),
  direction: fc.constantFrom('above' as const, 'below' as const),
  threshold: fc.integer({ min: 1, max: 300 }),
  in_zone: fc.constantFrom(true, false, null),
  enabled: fc.constantFrom(true, true, true, false),
  archived: fc.constantFrom(false, false, false, true),
  token: fc.constantFrom('good', 'good', 'good', 'bad', 'dead'),
  allowed: fc.constantFrom(true, true, true, false),
}).map((r): Sub => ({
  id, station_id: String(r.station), direction: r.direction, threshold: r.threshold, in_zone: r.in_zone,
  enabled: r.enabled, archived: r.archived, metric: 'aqi', last_fired_at: null, last_value: null, site_id: null,
  device: { id: 1000 + id, archived: false, fcm_token: `${r.token}-${id}`, notifications_allowed: r.allowed, locale: 'en', dnd_enabled: false, dnd_start: null, dnd_end: null, timezone: 'Asia/Taipei' },
}))
const scenario = fc.record({
  subs: fc.integer({ min: 0, max: 16 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => sub(i + 1)))),
  aqi: fc.record({ 105: fc.integer({ min: 1, max: 400 }), 126: fc.integer({ min: 1, max: 400 }) }),
})

const reachable = (s: Sub) => s.enabled && !s.archived && s.device.notifications_allowed && !s.device.archived
const inZone = (s: Sub, aqi: Record<number, number>) => isInZone(s.direction, s.threshold, aqi[Number(s.station_id) as 105])

describe('run() as a state machine (fake AQI API, Directus and FCM)', () => {
  const quiet = async <T>(fn: () => Promise<T>) => {
    const { warn, error } = console
    console.warn = console.error = () => {}
    try { return await fn() } finally { Object.assign(console, { warn, error }) }
  }

  it('sends exactly one alert to each reachable alert that just entered its zone, and marks only those sent', () =>
    fc.assert(fc.asyncProperty(scenario, async ({ subs, aqi }) => {
      const before = structuredClone(subs)
      const w = world(subs, aqi)
      const result = await quiet(() => run(env(), { now: NOW }))
      const due = before.filter((s) => reachable(s) && inZone(s, aqi) && s.in_zone !== true)
      assert.deepEqual([...w.sent].sort(), due.map((s) => s.device.fcm_token).sort())
      const c = result.counts
      assert.equal((c.sent ?? 0) + (c.failed ?? 0) + (c['dead-token'] ?? 0) + (c.deferred ?? 0), due.length)
      for (const s of subs) {
        const was = before.find((b) => b.id === s.id)!
        const entered = due.some((d) => d.id === s.id)
        const ok = entered && s.device.fcm_token.startsWith('good')
        // A row ends "in zone" only if it already was or its alert really went out.
        if (s.in_zone === true) assert.ok(was.in_zone === true || ok, `row ${s.id} marked sent without a send`)
        if (ok) assert.equal(s.in_zone, true)
        // Failed and dead sends stay unmarked, to be tried again.
        if (entered && !ok) assert.notEqual(s.in_zone, true)
        // Rows nobody could reach are untouched.
        if (!reachable(was)) assert.deepEqual(s, was)
      }
      assert.deepEqual(result.archivedDevices.sort(), due.filter((s) => s.device.fcm_token.startsWith('dead')).map((s) => s.device.id).sort())
    }), { numRuns: 40 }))

  it('a second run with the same readings repeats no delivered alert, and retries only the ones FCM refused', () =>
    fc.assert(fc.asyncProperty(scenario, async ({ subs, aqi }) => {
      const w = world(subs, aqi)
      await quiet(() => run(env(), { now: NOW }))
      w.sent.length = 0
      const second = await quiet(() => run(env(), { now: new Date(NOW.getTime() + 600_000) }))
      for (const token of w.sent) assert.ok(token.startsWith('bad'), `${token} was sent again`)
      assert.equal(second.counts.sent ?? 0, 0)
      assert.equal(second.counts['dead-token'] ?? 0, 0)
    }), { numRuns: 40 }))

  it('an alert that fell back out of its zone is re-armed, and fires again on the next crossing', () =>
    fc.assert(fc.asyncProperty(scenario, async ({ subs, aqi }) => {
      const w = world(subs, aqi)
      await quiet(() => run(env(), { now: NOW }))
      const delivered = new Set(subs.filter((s) => s.in_zone === true && s.device.fcm_token.startsWith('good')).map((s) => s.id))
      // Every station drops to a clean-looking 1 (above alerts leave their zone) …
      w.state.aqi = { 105: 1, 126: 1 }
      await quiet(() => run(env(), { now: new Date(NOW.getTime() + 600_000) }))
      for (const s of subs) if (!inZone(s, { 105: 1, 126: 1 }) && reachable(s)) assert.notEqual(s.in_zone, true, `row ${s.id} still armed-off`)
      // … then comes back: whoever was delivered to and left the zone is alerted again.
      w.sent.length = 0
      w.state.aqi = aqi
      await quiet(() => run(env(), { now: new Date(NOW.getTime() + 1_200_000) }))
      const again = subs.filter((s) => delivered.has(s.id) && reachable(s) && !inZone(s, { 105: 1, 126: 1 }) && inZone(s, aqi))
      for (const s of again) assert.ok(w.sent.includes(s.device.fcm_token), `row ${s.id} not alerted on the second crossing`)
    }), { numRuns: 30 }))

  it('MAX_SENDS_PER_RUN caps a run; everything not sent is deferred, nothing is lost, and later runs finish the job', () =>
    fc.assert(fc.asyncProperty(scenario, fc.integer({ min: 1, max: 4 }), async ({ subs, aqi }, cap) => {
      const good = subs.map((s) => ({ ...s, device: { ...s.device, fcm_token: `good-${s.id}` } }))
      const w = world(good, aqi)
      const due = good.filter((s) => reachable(s) && inZone(s, aqi) && s.in_zone !== true).length
      const capped = { ...(env() as object), MAX_SENDS_PER_RUN: String(cap) } as never
      const first = await quiet(() => run(capped, { now: NOW }))
      assert.equal(first.counts.sent ?? 0, Math.min(due, cap))
      assert.equal(first.counts.deferred ?? 0, Math.max(0, due - cap))
      for (let i = 1; i <= Math.ceil(due / cap) + 1; i++) await quiet(() => run(capped, { now: new Date(NOW.getTime() + i * 600_000) }))
      assert.equal(w.sent.length, due)
      assert.equal(new Set(w.sent).size, due)
    }), { numRuns: 30 }))

  it('a dry run reads and decides but writes and sends nothing', () =>
    fc.assert(fc.asyncProperty(scenario, async ({ subs, aqi }) => {
      const before = JSON.stringify(subs)
      const w = world(subs, aqi)
      const result = await quiet(() => run(env(), { now: NOW, dryRun: true }))
      assert.equal(w.sent.length, 0)
      assert.equal(JSON.stringify(subs), before)
      assert.equal(result.dryRun, true)
      assert.equal(result.decisions?.length, result.subscriptions)
    }), { numRuns: 30 }))
})
