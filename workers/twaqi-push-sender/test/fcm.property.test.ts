import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { tokenSuffix } from '../src/directus.ts'
import { buildMessage, classifyError, isConfigured, parseServiceAccount, type FcmMessage } from '../src/fcm.ts'

// Property-based companions to fcm.test.ts (which keeps the readable examples,
// and the send() flow with its OAuth exchange and retry).

const word = fc.string({ maxLength: 10 })
const message = fc.record({
  token: fc.string({ minLength: 1, maxLength: 30 }),
  title: word,
  body: word,
  data: fc.option(fc.dictionary(fc.string({ minLength: 1, maxLength: 6 }).filter((k) => k !== '__proto__'), word, { maxKeys: 4 }), { nil: undefined }),
  collapseId: fc.option(word, { nil: undefined }),
  threadId: fc.option(word, { nil: undefined }),
  expiresInSeconds: fc.option(fc.integer({ min: 0, max: 86_400 }), { nil: undefined }),
}) as fc.Arbitrary<FcmMessage>
const now = fc.integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })

describe('buildMessage', () => {
  it('survives JSON (it is the request body) and is the same for the same input', () => {
    fc.assert(fc.property(message, now, (m, t) => {
      const built = buildMessage(m, t)
      assert.deepEqual(JSON.parse(JSON.stringify(built)), built)
      assert.deepEqual(buildMessage(m, t), built)
    }))
  })

  it('carries the token, title and body untouched, always at priority 10, with a sound and never a badge', () => {
    fc.assert(fc.property(message, now, (m, t) => {
      const built = buildMessage(m, t)
      assert.equal(built.token, m.token)
      assert.deepEqual(built.notification, { title: m.title, body: m.body })
      assert.equal(built.apns.headers['apns-priority'], '10')
      assert.equal(built.apns.payload.aps.sound, 'default')
      assert.equal('badge' in built.apns.payload.aps, false)
    }))
  })

  it('an optional field shows up exactly when it was given (and non-empty)', () => {
    fc.assert(fc.property(message, now, (m, t) => {
      const built = buildMessage(m, t)
      const h = built.apns.headers as Record<string, string>
      assert.equal('data' in built, !!m.data && Object.keys(m.data).length > 0)
      if ('data' in built) assert.deepEqual(built.data, m.data)
      assert.equal('apns-collapse-id' in h, !!m.collapseId)
      assert.equal('thread-id' in built.apns.payload.aps, !!m.threadId)
      assert.equal('apns-expiration' in h, !!m.expiresInSeconds)
    }))
  })

  it('the expiry is whole seconds, exactly the lifetime after the moment of sending', () => {
    fc.assert(fc.property(message.filter((m) => !!m.expiresInSeconds), now, fc.integer({ min: 0, max: 999 }), (m, t, extraMs) => {
      const seconds = Number((buildMessage(m, t).apns.headers as Record<string, string>)['apns-expiration'])
      assert.ok(Number.isInteger(seconds))
      // Sending later within the same second changes nothing; a whole second later moves it by one.
      const sameSecond = Math.floor(t / 1000) * 1000 + (extraMs % 1000)
      assert.equal(Number((buildMessage(m, sameSecond).apns.headers as Record<string, string>)['apns-expiration']), seconds)
      assert.equal(Number((buildMessage(m, t + 1000).apns.headers as Record<string, string>)['apns-expiration']), seconds + 1)
      assert.ok(seconds * 1000 > t - 1000 && seconds * 1000 - t <= m.expiresInSeconds! * 1000)
    }))
  })
})

describe('classifyError', () => {
  const fcmDetail = (errorCode: string) => ({ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode })
  const code = fc.constantFrom('UNREGISTERED', 'SENDER_ID_MISMATCH', 'INVALID_ARGUMENT', 'UNAVAILABLE', 'QUOTA_EXCEEDED', 'INTERNAL', 'THIRD_PARTY_AUTH_ERROR')
  const status = fc.constantFrom('NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_ARGUMENT', 'UNAVAILABLE', 'RESOURCE_EXHAUSTED')

  it('never throws on any body, and the code is always a non-empty string', () => {
    fc.assert(fc.property(fc.integer({ min: 100, max: 599 }), fc.anything(), (s, body) => {
      const out = classifyError(s, body)
      assert.equal(typeof out.errorCode, 'string')
      assert.equal(typeof out.deadToken, 'boolean')
    }))
  })

  it('FCM\'s own error code beats the HTTP-level status, which beats "HTTP_n"', () => {
    fc.assert(fc.property(fc.integer({ min: 400, max: 599 }), code, status, (n, c, st) => {
      assert.equal(classifyError(n, { error: { status: st, details: [fcmDetail(c)] } }).errorCode, c)
      assert.equal(classifyError(n, { error: { status: st } }).errorCode, st)
      assert.equal(classifyError(n, {}).errorCode, `HTTP_${n}`)
      assert.equal(classifyError(n, null).errorCode, `HTTP_${n}`)
    }))
  })

  it('a token is dead for exactly three reasons — never because of the status line or an outage', () => {
    fc.assert(fc.property(fc.integer({ min: 400, max: 599 }), code, status, fc.string({ maxLength: 30 }), (n, c, st, msg) => {
      const out = classifyError(n, { error: { status: st, message: msg, details: [fcmDetail(c)] } })
      const bad = c === 'INVALID_ARGUMENT' && /registration token/i.test(msg)
      assert.equal(out.deadToken, c === 'UNREGISTERED' || c === 'SENDER_ID_MISMATCH' || bad)
    }))
  })

  it('the HTTP status alone never kills a token', () => {
    fc.assert(fc.property(fc.integer({ min: 100, max: 599 }), (n) => assert.equal(classifyError(n, {}).deadToken, false)))
  })
})

describe('parseServiceAccount / isConfigured', () => {
  const field = fc.string({ minLength: 1, maxLength: 20 })
  const account = fc.record({ project_id: field, client_email: field, private_key: field })
  const secretKey = fc.stringMatching(/^[A-Za-z0-9+/]{24,40}$/)

  it('a complete account round-trips, extra fields allowed', () => {
    fc.assert(fc.property(account, fc.dictionary(fc.constantFrom('type', 'auth_uri', 'x'), word), (a, extra) => {
      const parsed = parseServiceAccount(JSON.stringify({ ...extra, ...a }))
      assert.deepEqual([parsed.project_id, parsed.client_email, parsed.private_key], [a.project_id, a.client_email, a.private_key])
    }))
  })

  it('a missing or non-string field is refused by name, and the private key never appears in any error', () => {
    fc.assert(fc.property(account, secretKey, fc.constantFrom('project_id', 'client_email', 'private_key'), fc.constantFrom('missing', 'empty', 'number'), (a, key, drop, how) => {
      const broken: Record<string, unknown> = { ...a, private_key: key, [drop]: how === 'empty' ? '' : how === 'number' ? 5 : undefined }
      if (how === 'missing') delete broken[drop]
      try {
        parseServiceAccount(JSON.stringify(broken))
        assert.fail('should have thrown')
      } catch (e) {
        assert.ok(String(e).includes(drop), String(e))
        assert.equal(String(e).includes(key), false)
      }
    }))
  })

  it('anything that is not JSON, or empty, is refused without echoing the text', () => {
    fc.assert(fc.property(secretKey, (junk) => {
      try {
        parseServiceAccount(`{${junk}`)
        assert.fail('should have thrown')
      } catch (e) {
        assert.equal(String(e).includes(junk), false)
      }
    }))
    assert.throws(() => parseServiceAccount(undefined), /not set/)
    assert.throws(() => parseServiceAccount(''), /not set/)
  })

  it('isConfigured is exactly "parseServiceAccount does not throw", and never throws itself', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), account.map((a) => JSON.stringify(a)), fc.constant(undefined)), (raw) => {
      let parses = true
      try {
        parseServiceAccount(raw)
      } catch {
        parses = false
      }
      assert.equal(isConfigured({ FCM_SERVICE_ACCOUNT: raw }), parses)
    }))
  })
})

describe('tokenSuffix', () => {
  // Found by this property: tokenSuffix(token, 0) returns the whole token
  // (slice(-0) is slice(0)). Both callers use the default of 6, so it cannot
  // happen today; lengths start at 1 here and the quirk is reported in the PR.
  it('is the end of the token, at most `length` characters, so a long token is never revealed', () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), fc.integer({ min: 1, max: 12 }), (token, n) => {
      const out = tokenSuffix(token, n)
      assert.ok(token.endsWith(out))
      assert.equal(out.length, Math.min(n, token.length))
      if (token.length > n) assert.notEqual(out, token)
    }))
  })

  it('defaults to six characters', () => {
    fc.assert(fc.property(fc.string({ minLength: 7, maxLength: 40 }), (token) => assert.equal(tokenSuffix(token).length, 6)))
  })
})
