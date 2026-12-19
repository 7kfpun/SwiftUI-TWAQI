import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { alertText, isChinese, stationName, testText } from '../src/message.ts'

// Property-based companions to the "alert text" examples in fcm.test.ts.

const hasHan = (s: string) => /\p{Script=Han}/u.test(s)
const direction = fc.constantFrom('above' as const, 'below' as const)
const locale = fc.oneof(fc.constantFrom('zh-Hant', 'zh-TW', 'ZH-hant', 'zh', 'en', 'en-US', 'ja', '', 'Zh'), fc.string({ maxLength: 8 }), fc.constant(null), fc.constant(undefined))
const chinese = fc.constantFrom('zh-Hant', 'zh', 'ZH-tw', 'zh_TW')
const english = fc.constantFrom('en', 'en-US', 'ja', 'fr', '', null, undefined)
const name = fc.stringMatching(/^[A-Za-z0-9 ]{1,12}$/)
const aqi = fc.double({ min: 0, max: 500, noNaN: true })

describe('isChinese', () => {
  it('is "starts with zh", ignoring case, and only that', () => {
    fc.assert(fc.property(fc.string({ maxLength: 10 }), (tail) => {
      assert.equal(isChinese(`zh${tail}`), true)
      assert.equal(isChinese(`ZH${tail}`), true)
      assert.equal(isChinese(`x${tail}`.replace(/^[zZ]/, 'q')), false)
    }))
    assert.equal(isChinese(null), false)
    assert.equal(isChinese(undefined), false)
  })
})

describe('stationName', () => {
  const names = fc.record({ nameZh: fc.option(name, { nil: null }), nameEn: fc.option(name, { nil: null }) })

  it('prefers the reader\'s language, falls back to the other, and only then to "#id"', () => {
    fc.assert(fc.property(locale, names, fc.option(fc.integer({ min: 0, max: 999 }), { nil: null }), (l, n, id) => {
      const out = stationName(l, n, id)
      const [first, second] = isChinese(l) ? [n.nameZh, n.nameEn] : [n.nameEn, n.nameZh]
      assert.equal(out, first ?? second ?? `#${id ?? '?'}`)
      // Whatever it returns is something it was given or the id marker, never blank.
      assert.ok([n.nameZh, n.nameEn, `#${id ?? '?'}`].includes(out))
    }))
  })

  it('swapping the two names swaps the answer between the two languages', () => {
    fc.assert(fc.property(name, name, (zh, en) => {
      assert.equal(stationName('zh-Hant', { nameZh: zh, nameEn: en }, 1), zh)
      assert.equal(stationName('en', { nameZh: zh, nameEn: en }, 1), en)
    }))
  })
})

describe('alertText', () => {
  it('never throws, and always has a title and a body', () => {
    fc.assert(fc.property(direction, locale, fc.string({ maxLength: 10 }), fc.oneof(aqi, fc.constant(NaN)), aqi, (d, l, n, a, t) => {
      const { title, body } = alertText(d, l, n, a, t)
      assert.ok(title.length > 0 && body.length > 0)
    }))
  })

  it('shows the station and the rounded reading in the title, and the rounded threshold in the body', () => {
    fc.assert(fc.property(direction, locale, name, aqi, aqi, (d, l, n, a, t) => {
      const { title, body } = alertText(d, l, n, a, t)
      assert.ok(title.includes(n))
      assert.ok(title.endsWith(String(Math.round(a))))
      assert.ok(body.includes(String(Math.round(t))))
    }))
  })

  it('English text is ASCII-only Latin copy and Chinese text is Chinese: the language never mixes', () => {
    fc.assert(fc.property(direction, english, chinese, name, aqi, aqi, (d, en, zh, n, a, t) => {
      const e = alertText(d, en, n, a, t)
      assert.equal(hasHan(e.title + e.body), false)
      const c = alertText(d, zh, n, a, t)
      assert.equal(hasHan(c.body), true)
    }))
  })

  it('"above" and "below" never read the same, in either language', () => {
    fc.assert(fc.property(locale, name, aqi, aqi, (l, n, a, t) => {
      assert.notEqual(alertText('above', l, n, a, t).body, alertText('below', l, n, a, t).body)
    }))
  })

  it('depends on the locale only through isChinese', () => {
    fc.assert(fc.property(direction, locale, locale, name, aqi, aqi, (d, l1, l2, n, a, t) => {
      fc.pre(isChinese(l1) === isChinese(l2))
      assert.deepEqual(alertText(d, l1, n, a, t), alertText(d, l2, n, a, t))
    }))
  })
})

describe('testText', () => {
  it('follows isChinese: Han copy for Chinese locales, none otherwise', () => {
    fc.assert(fc.property(locale, (l) => {
      const { title, body } = testText(l)
      assert.equal(hasHan(title + body), isChinese(l))
    }))
  })
})
