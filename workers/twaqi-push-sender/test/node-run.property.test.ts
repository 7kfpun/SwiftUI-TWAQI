import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { parseEvents } from '../src/events.ts'
import type { RunResult } from '../src/index.ts'
import { SECRETS, eventCollector, failure, forwardEvents, nodeEnv, parseArgs, parseJsonc, runThenForward } from '../scripts/run.ts'

// Property-based companions to node-run.test.ts (the GitHub Actions runner's
// pure parts). No network: the Worker's endpoint is a fake fetch.

describe('parseJsonc', () => {
  const json = fc.dictionary(fc.string({ maxLength: 8 }).filter((k) => k !== '__proto__'), fc.jsonValue({ maxDepth: 3 }), { maxKeys: 5 })

  /** The text, with a line comment on every line, block comments between lines and trailing commas. */
  function decorate(value: unknown): string {
    const lines = JSON.stringify(value, null, 2).split('\n')
    return lines.map((line, i) => {
      const next = lines[i + 1]?.trim()
      const comma = next !== undefined && /^[}\]]/.test(next) && !/[{[]$/.test(line) ? ',' : ''
      return `/* b ${i} */ ${line}${comma} // c ${i}, "x" /* y */`
    }).join('\n')
  }

  it('reads what JSON.stringify wrote, however many comments and trailing commas are added — strings (even ones holding // or /*) untouched', () => {
    fc.assert(fc.property(json, (v) => assert.deepEqual(parseJsonc(decorate(v)), v)))
    fc.assert(fc.property(fc.constantFrom('http://x.test/a', '/* not a comment */', 'a,}', 'x // y', '"quoted"'), (s) => {
      assert.deepEqual(parseJsonc(`{ "k": ${JSON.stringify(s)}, // c\n }`), { k: s })
    }))
  })

  it('plain JSON is a fixed point', () => {
    fc.assert(fc.property(json, (v) => assert.deepEqual(parseJsonc(JSON.stringify(v)), v)))
  })
})

describe('parseArgs', () => {
  it('accepts any number of --dry-run and nothing else; the unknown arguments are named in the error', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('--dry-run', '--dry', '-n', '--send', 'x'), { maxLength: 6 }), (argv) => {
      const unknown = argv.filter((a) => a !== '--dry-run')
      if (unknown.length === 0) return assert.deepEqual(parseArgs(argv), { dryRun: argv.length > 0 })
      assert.throws(() => parseArgs(argv), (e: Error) => unknown.every((u) => e.message.includes(u)))
    }))
  })
})

describe('failure', () => {
  const count = fc.integer({ min: 0, max: 5000 })
  it('only failed sends fail the job; dead tokens, deferrals and sends never do', () => {
    fc.assert(fc.property(count, count, count, count, (sent, failed, dead, deferred) => {
      const out = failure({ counts: { sent, failed, 'dead-token': dead, deferred } } as unknown as RunResult)
      assert.equal(out === null, failed === 0)
      if (out) assert.ok(out.startsWith(`${failed} alert(s) failed to send`))
    }))
  })
})

describe('nodeEnv', () => {
  const config = '{ // c\n "vars": { "A": "1", "DIRECTUS_URL": "https://cms.test", "SYNC_TOKEN": "from-config", }, }'
  const value = fc.string({ minLength: 1, maxLength: 10 })
  const source = fc.record({ FCM_SERVICE_ACCOUNT: value, DIRECTUS_PUSH_TOKEN: value, AQI_API_BASE: value, SYNC_TOKEN: value })

  it('with every secret present: the config\'s vars, the secrets on top, no limit, nothing else from the process', () => {
    fc.assert(fc.property(source, fc.dictionary(fc.constantFrom('HOME', 'PATH', 'X'), value), (s, other) => {
      const env = nodeEnv(config, { ...other, ...s }) as unknown as Record<string, unknown>
      for (const name of SECRETS) assert.equal(env[name], s[name])
      assert.equal(env.A, '1')
      assert.equal(env.DIRECTUS_URL, 'https://cms.test')
      assert.equal(Number(env.SUBREQUEST_LIMIT), Infinity)
      for (const k of Object.keys(other)) assert.equal(k in env, false)
    }))
  })

  it('with any secret missing or empty it refuses, naming every one that is', () => {
    fc.assert(fc.property(source, fc.subarray([...SECRETS], { minLength: 1 }), fc.constantFrom('', undefined), (s, gone, how) => {
      const partial: Record<string, string | undefined> = { ...s }
      for (const g of gone) partial[g] = how
      assert.throws(() => nodeEnv(config, partial), (e: Error) => gone.every((g) => e.message.includes(g)) && SECRETS.filter((x) => !gone.includes(x)).every((x) => !e.message.includes(x)))
    }))
  })
})

describe('eventCollector', () => {
  it('keeps every point, in order', () => {
    fc.assert(fc.property(fc.array(fc.record({ indexes: fc.array(fc.string(), { maxLength: 1 }) }), { maxLength: 20 }), (pts) => {
      const c = eventCollector()
      for (const p of pts) c.dataset.writeDataPoint(p)
      assert.deepEqual(c.points, pts)
    }))
  })
})

describe('forwardEvents', () => {
  const point = (i: number) => ({ indexes: [String(i)], blobs: ['sent', 'test', '', '', 'abc', '1'], doubles: [i] })
  // A scripted endpoint: each request's outcome in turn, then healthy.
  const outcome = fc.constantFrom('ok', 'http500', 'network')

  it('sends every point once or counts it failed — in chunks within the Worker\'s limit, in order, each chunk tried twice at most', () =>
    fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 700 }), fc.integer({ min: 1, max: 300 }), fc.array(outcome, { maxLength: 12 }), async (n, chunkSize, script) => {
      const points = Array.from({ length: n }, (_, i) => point(i))
      const posted: Array<{ url: string; events: unknown[]; ok: boolean }> = []
      let call = 0
      const fetchImpl = (async (url: string, init: RequestInit) => {
        const step = script[call++] ?? 'ok'
        const events = JSON.parse(String(init.body)).events as unknown[]
        posted.push({ url, events, ok: step === 'ok' })
        if (step === 'network') throw new Error('down')
        return step === 'ok' ? Response.json({ written: events.length }) : new Response('no', { status: 500 })
      }) as unknown as typeof fetch
      const r = await forwardEvents(points, { url: 'https://worker.test/', token: 't', fetch: fetchImpl, retryDelayMs: 0, chunkSize })
      assert.equal(r.events, n)
      assert.equal(r.forwarded + r.failed, n)
      assert.equal(r.written, r.forwarded)
      assert.ok(posted.every((p) => p.url === 'https://worker.test/internal/events' && p.events.length >= 1 && p.events.length <= chunkSize))
      // What the Worker accepted: each point at most once, in input order.
      const accepted = posted.filter((p) => p.ok).flatMap((p) => p.events as Array<{ doubles: number[] }>).map((e) => e.doubles[0])
      assert.equal(accepted.length, r.forwarded)
      assert.deepEqual(accepted, [...new Set(accepted)].sort((x, y) => x - y))
      assert.ok(posted.length <= 2 * Math.ceil(n / chunkSize))
      if (r.failed > 0) assert.ok(r.lastError === 'network' || /^HTTP 500$/.test(r.lastError ?? ''))
    }), { numRuns: 100 }))

  it('with the default chunk size every request is one the Worker will accept', () =>
    fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 600 }), async (n) => {
      const points = Array.from({ length: n }, (_, i) => point(i))
      let ok = true
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        ok &&= Array.isArray(parseEvents(JSON.parse(String(init.body))))
        return Response.json({ written: 1 })
      }) as unknown as typeof fetch
      await forwardEvents(points, { url: 'https://worker.test', token: 't', fetch: fetchImpl, retryDelayMs: 0 })
      assert.equal(ok, true)
    }), { numRuns: 20 }))

  it('never throws, whatever the endpoint does', () =>
    fc.assert(fc.asyncProperty(fc.array(outcome, { minLength: 1, maxLength: 6 }), async (script) => {
      let call = 0
      const fetchImpl = (async () => {
        const step = script[call++ % script.length]
        if (step === 'network') throw new Error('down')
        return step === 'ok' ? new Response('not json') : new Response('x', { status: 503 })
      }) as unknown as typeof fetch
      const r = await forwardEvents([point(1), point(2)], { url: 'u', token: 't', fetch: fetchImpl, retryDelayMs: 0 })
      assert.equal(r.forwarded + r.failed, 2)
    }), { numRuns: 40 }))
})

describe('runThenForward', () => {
  it('forwards exactly once whether the run finished or threw, and the run\'s own outcome comes through', () =>
    fc.assert(fc.asyncProperty(fc.boolean(), fc.integer(), async (throws, value) => {
      let forwarded = 0
      const out = runThenForward(async () => { if (throws) throw new Error(`boom ${value}`); return value }, async () => { forwarded++ })
      if (throws) await assert.rejects(out, new Error(`boom ${value}`))
      else assert.equal(await out, value)
      assert.equal(forwarded, 1)
    })))
})
