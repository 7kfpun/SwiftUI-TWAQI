import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { MAX_EVENTS_PER_REQUEST, parseEvents, pushEventPoint, writePushEvents } from '../src/events.ts'
import type { PushLog } from '../src/directus.ts'

// Property-based companions to events.test.ts (which keeps the readable examples).

const text = fc.string({ maxLength: 12 })
const log = fc.record<PushLog>({
  token_suffix: text,
  status: fc.constantFrom('sent', 'failed', 'unregistered'),
  station: fc.option(text, { nil: null }),
  trigger: fc.constantFrom('pollution', 'cleanliness', 'test'),
  device: fc.integer({ min: 1, max: 1_000_000 }),
  aqi: fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
  fcm_message_id: fc.option(text, { nil: null }),
  error_code: fc.option(text, { nil: null }),
})

describe('pushEventPoint → parseEvents', () => {
  it('every point the sender makes is accepted by the receiving route, unchanged', () => {
    fc.assert(fc.property(fc.array(log, { maxLength: 30 }), (logs) => {
      const points = logs.map(pushEventPoint)
      assert.deepEqual(parseEvents({ events: JSON.parse(JSON.stringify(points)) }), points)
    }))
  })

  it('has the shape the dataset queries read by position: one index, six blobs, one double', () => {
    fc.assert(fc.property(log, (l) => {
      const p = pushEventPoint(l)
      assert.equal(p.indexes?.length, 1)
      assert.equal(p.blobs?.length, 6)
      assert.equal(p.doubles?.length, 1)
      assert.equal(p.blobs![0], l.status)
      assert.equal(p.blobs![1], l.trigger)
      assert.equal(p.blobs![4], l.token_suffix)
      assert.equal(p.blobs![5], String(l.device))
      assert.equal(p.doubles![0], l.aqi ?? 0)
    }))
  })
})

describe('parseEvents', () => {
  it('never throws on any body, and answers with the points or a one-line reason', () => {
    fc.assert(fc.property(fc.anything(), (body) => {
      const out = parseEvents(body)
      assert.ok(Array.isArray(out) || (typeof out === 'string' && out.length > 0))
    }))
  })

  it('accepts at most 250 points: the limit is the whole rule', () => {
    fc.assert(fc.property(log, fc.integer({ min: 0, max: 300 }), (l, n) => {
      const out = parseEvents({ events: Array.from({ length: n }, () => pushEventPoint(l)) })
      assert.equal(Array.isArray(out), n <= MAX_EVENTS_PER_REQUEST)
    }), { numRuns: 40 })
  })

  it('any one broken point refuses the whole request and names its position', () => {
    const break_ = fc.constantFrom<(p: Record<string, unknown>) => void>(
      (p) => { p.extra = 1 },
      (p) => { p.blobs = (p.blobs as string[]).slice(1) },
      (p) => { (p.blobs as unknown[])[3] = 7 },
      (p) => { (p.blobs as string[])[0] = 'delivered' },
      (p) => { (p.blobs as string[])[1] = 'marketing' },
      (p) => { p.indexes = [] },
      (p) => { p.doubles = [Number.NaN] },
      (p) => { p.doubles = [Infinity] },
      (p) => { p.doubles = ['1'] },
      (p) => { p.indexes = ['x'.repeat(97)] },
    )
    fc.assert(fc.property(fc.array(log, { minLength: 1, maxLength: 6 }), fc.nat(), break_, (logs, at, mutate) => {
      const points = logs.map((l) => JSON.parse(JSON.stringify(pushEventPoint(l))) as Record<string, unknown>)
      const i = at % points.length
      mutate(points[i])
      const out = parseEvents({ events: points })
      assert.equal(typeof out, 'string')
      assert.ok((out as string).startsWith(`events[${i}]: `), String(out))
    }))
  })

  it('index size is counted in bytes, not characters', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 130 }), (chars) => {
      const index = '台'.repeat(chars)
      const out = parseEvents({ events: [{ indexes: [index], blobs: ['sent', 'test', '', '', 'abc', '1'], doubles: [0] }] })
      assert.equal(Array.isArray(out), chars * 3 <= 96)
    }))
  })
})

describe('writePushEvents', () => {
  it('writes every point once, in order, and counts exactly the writes that did not throw', () => {
    fc.assert(fc.property(fc.array(log, { maxLength: 20 }), fc.array(fc.boolean(), { maxLength: 20 }), (logs, failures) => {
      const points = logs.map(pushEventPoint)
      const seen: unknown[] = []
      const warn = console.warn
      console.warn = () => {}
      try {
        let call = 0
        const dataset = { writeDataPoint: (p?: unknown) => { seen.push(p); if (failures[call++]) throw new Error('quota') } } as unknown as AnalyticsEngineDataset
        const written = writePushEvents(dataset, points)
        assert.deepEqual(seen, points)
        assert.equal(written, points.filter((_, i) => !failures[i]).length)
      } finally {
        console.warn = warn
      }
    }))
  })
})
