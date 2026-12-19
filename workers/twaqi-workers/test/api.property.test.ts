import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { API_ROUTES, canonicalQuery, handleApi, isApiPath, type ApiEnv } from '../src/api.ts'

// Property-based companions to api.test.ts (which keeps the readable examples).

const routes = [...API_ROUTES]
const route = fc.constantFrom(...routes)
const knownParams = ['country', 'country_id', 'station_id', 'station', 'limit']
// A query as a list of pairs: known names, noise names, and arbitrary values.
const name = fc.oneof(fc.constantFrom(...knownParams), fc.constantFrom('_', 'utm_source', 'cb'), fc.string({ maxLength: 6 }))
const pairs = fc.array(fc.tuple(name, fc.string({ maxLength: 8 })), { maxLength: 10 })
const toParams = (p: [string, string][]) => new URLSearchParams(p)

describe('canonicalQuery', () => {
  it('ignores the order of the parameters', () => {
    fc.assert(fc.property(route, pairs, (r, p) => {
      // Reorder whole names, keeping each name's own values in order (first wins).
      const byName = new Map<string, [string, string][]>()
      for (const pair of p) byName.set(pair[0], [...(byName.get(pair[0]) ?? []), pair])
      const shuffled = [...byName.values()].reverse().flat()
      assert.equal(canonicalQuery(r, toParams(p)), canonicalQuery(r, toParams(shuffled)))
    }))
  })

  it('is idempotent: feeding its own output back changes nothing', () => {
    fc.assert(fc.property(route, pairs, (r, p) => {
      const once = canonicalQuery(r, toParams(p))
      assert.equal(canonicalQuery(r, new URLSearchParams(once.slice(1))), once)
    }))
  })

  it('adding parameters the route does not read, or repeats of one it does, never changes the key', () => {
    fc.assert(fc.property(route, pairs, fc.string({ maxLength: 6 }), (r, p, v) => {
      const base = canonicalQuery(r, toParams(p))
      const noisy = toParams([...p, ['zzz_not_a_param', v]])
      assert.equal(canonicalQuery(r, noisy), base)
      // A repeat appended after the existing ones loses to the first value.
      const repeated = toParams([...p, ...p.filter(([n]) => knownParams.includes(n)).map(([n]): [string, string] => [n, `${v}x`])])
      assert.equal(canonicalQuery(r, repeated), base)
    }))
  })

  it('only emits names the route reads, each at most once, in one fixed order; empty or "?…"', () => {
    fc.assert(fc.property(route, pairs, (r, p) => {
      const q = canonicalQuery(r, toParams(p))
      assert.ok(q === '' || q.startsWith('?'))
      const names = [...new URLSearchParams(q.slice(1)).keys()]
      assert.equal(new Set(names).size, names.length)
      assert.deepEqual(names, [...names].sort((a, b) => canonicalQuery(r, toParams([[a, '1'], [b, '1']])).indexOf(a) - canonicalQuery(r, toParams([[a, '1'], [b, '1']])).indexOf(b)))
    }))
  })

  it('values survive intact', () => {
    fc.assert(fc.property(fc.string({ maxLength: 12 }), (v) => {
      const q = canonicalQuery('/v1/stations', new URLSearchParams({ country: v }))
      assert.equal(new URLSearchParams(q.slice(1)).get('country'), v)
    }))
  })

  it('/v1/countries takes no parameters at all; an unknown path has an empty key', () => {
    // Pathnames always start with "/". (A bare "__proto__" would throw, but handleApi
    // only canonicalises paths already in API_ROUTES, so that is not reachable.)
    fc.assert(fc.property(pairs, fc.string().map((s) => `/${s}`), (p, path) => {
      assert.equal(canonicalQuery('/v1/countries', toParams(p)), '')
      fc.pre(!API_ROUTES.has(path))
      assert.equal(canonicalQuery(path, toParams(p)), '')
    }))
  })
})
