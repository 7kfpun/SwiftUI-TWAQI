import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import {
  GLOSSARY,
  SOURCE_LOCALE,
  asI18n,
  buildI18n,
  buildMessages,
  cleanOutput,
  glossaryFor,
  hasHan,
  isMissingFieldError,
  needsTranslation,
  parseCompletion,
  planTranslations,
  translateForecast,
  type TranslatableRow,
} from '../src/translate.ts'

// Property-based companions to translate.test.ts (which keeps the readable
// examples). No network: the model call and the Directus store are fakes.

const han = fc.stringMatching(/^[一-鿿]{1,12}$/)
const plain = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,.]{0,30}[A-Za-z0-9.]$/).filter((s) => !/^(english\s+)?translation/i.test(s))
const nonBlank = fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim() !== '')

describe('hasHan', () => {
  it('is true as soon as one side has a Han character, false for pure ASCII', () => {
    fc.assert(fc.property(fc.string(), fc.string(), (a, b) => assert.equal(hasHan(a + b), hasHan(a) || hasHan(b))))
    fc.assert(fc.property(plain, (s) => assert.equal(hasHan(s), false)))
    fc.assert(fc.property(plain, han, plain, (a, h, b) => assert.equal(hasHan(a + h + b), true)))
  })
})

describe('asI18n / buildI18n', () => {
  it('asI18n never throws and returns only string values, from objects or JSON strings', () => {
    fc.assert(fc.property(fc.anything(), (v) => {
      const out = asI18n(v)
      if (out) for (const s of Object.values(out)) assert.equal(typeof s, 'string')
    }))
  })

  it('a stored map round-trips through JSON text', () => {
    fc.assert(fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 6 }).filter((k) => k !== '__proto__'), fc.string({ maxLength: 12 })), (m) => {
      assert.deepEqual(asI18n(JSON.stringify(m)), m)
      assert.deepEqual(asI18n(m), m)
    }))
  })

  it('buildI18n keeps the trimmed source under zh-Hant, plus every translation', () => {
    fc.assert(fc.property(han, fc.constantFrom('', ' ', '\n ', '\t'), plain, (zh, pad, en) => {
      const built = buildI18n(`${pad}${zh}${pad}`, { en })
      assert.equal(built[SOURCE_LOCALE], zh)
      assert.equal(built.en, en)
    }))
  })
})

describe('needsTranslation', () => {
  it('a translation just built for a text is current, however it is stored', () => {
    fc.assert(fc.property(han, nonBlank, (zh, en) => {
      const built = buildI18n(zh, { en })
      assert.equal(needsTranslation(zh, built), false)
      assert.equal(needsTranslation(zh, JSON.stringify(built)), false)
      assert.equal(needsTranslation(`\n ${zh} `, built), false)
    }))
  })

  it('any change to the source text makes the stored translation stale', () => {
    fc.assert(fc.property(han, han, nonBlank, (zh, extra, en) => {
      fc.pre(!zh.endsWith(extra) || extra.length === 0)
      assert.equal(needsTranslation(zh + extra, buildI18n(zh, { en })), true)
    }))
  })

  it('text with no Han character, or no text, never needs a model', () => {
    fc.assert(fc.property(fc.option(plain, { nil: null }), fc.anything(), (content, i18n) => {
      assert.equal(needsTranslation(content, i18n), false)
    }))
    fc.assert(fc.property(fc.anything(), (i18n) => assert.equal(needsTranslation('   ', i18n), false)))
  })

  it('Han text with junk instead of a translation always needs one (and never throws)', () => {
    fc.assert(fc.property(han, fc.anything(), (zh, junk) => {
      const out = needsTranslation(zh, junk)
      assert.equal(typeof out, 'boolean')
      if (asI18n(junk)?.[SOURCE_LOCALE] !== zh) assert.equal(out, true)
    }))
  })
})

describe('glossary and prompt', () => {
  const textWithTerms = fc.array(fc.oneof(fc.constantFrom(...GLOSSARY.map(([zh]) => zh)), han, plain), { maxLength: 6 }).map((p) => p.join(''))

  it('glossaryFor returns exactly the entries whose Chinese occurs, in glossary order', () => {
    fc.assert(fc.property(textWithTerms, (t) => {
      const got = glossaryFor(t)
      assert.deepEqual(got, GLOSSARY.filter(([zh]) => t.includes(zh)))
    }))
  })

  it('more text can only add terms', () => {
    fc.assert(fc.property(textWithTerms, textWithTerms, (a, b) => {
      const more = new Set(glossaryFor(a + b).map(([zh]) => zh))
      for (const [zh] of glossaryFor(a)) assert.equal(more.has(zh), true)
    }))
  })

  it('the prompt is a system then a user message; the user message is the text untouched; each term in the text is spelled out', () => {
    fc.assert(fc.property(textWithTerms, (t) => {
      const [system, user, ...rest] = buildMessages(t)
      assert.equal(rest.length, 0)
      assert.equal(system.role, 'system')
      assert.deepEqual(user, { role: 'user', content: t })
      for (const [zh, en] of glossaryFor(t)) assert.ok(system.content.includes(`${zh} = ${en}`))
    }))
  })

  it('the glossary has no duplicate Chinese terms and no Chinese in its English', () => {
    assert.equal(new Set(GLOSSARY.map(([zh]) => zh)).size, GLOSSARY.length)
    for (const [, en] of GLOSSARY) assert.equal(hasHan(en), false)
  })
})

describe('cleanOutput / parseCompletion', () => {
  it('cleanOutput never throws and always returns trimmed text', () => {
    fc.assert(fc.property(fc.string({ maxLength: 80 }), (raw) => {
      const out = cleanOutput(raw)
      assert.equal(out, out.trim())
    }))
  })

  it('plain text comes back unchanged; each wrapper models add is peeled off', () => {
    fc.assert(fc.property(plain, (s) => {
      assert.equal(cleanOutput(s), s)
      assert.equal(cleanOutput(`  ${s}\n`), s)
      assert.equal(cleanOutput('```\n' + s + '\n```'), s)
      assert.equal(cleanOutput('```text\n' + s + '\n```'), s)
      assert.equal(cleanOutput(`Translation: ${s}`), s)
      assert.equal(cleanOutput(`English translation: ${s}`), s)
      assert.equal(cleanOutput(`"${s}"`), s)
      assert.equal(cleanOutput(`“${s}”`), s)
      assert.equal(cleanOutput(`<think>${s}</think>\n${s}`), s)
    }))
  })

  it('parseCompletion never throws on any JSON-like value', () => {
    fc.assert(fc.property(fc.anything(), (body) => {
      const out = parseCompletion(body)
      assert.ok('text' in out !== 'error' in out)
    }))
  })

  const completion = (content: unknown, finish: string | null = 'stop') => ({ choices: [{ finish_reason: finish, message: { content } }] })

  it('a clean completion yields the cleaned text, and a text it yields is never blank or Chinese', () => {
    fc.assert(fc.property(plain, (s) => assert.deepEqual(parseCompletion(completion(s)), { text: s })))
    fc.assert(fc.property(fc.string({ maxLength: 40 }), (raw) => {
      const out = parseCompletion(completion(raw))
      if ('text' in out) {
        assert.notEqual(out.text.trim(), '')
        assert.equal(hasHan(out.text), false)
      }
    }))
  })

  it('output that still has Chinese, or was cut off, is an error', () => {
    fc.assert(fc.property(plain, han, (s, h) => {
      assert.ok('error' in parseCompletion(completion(`${s} ${h}`)))
      assert.deepEqual(parseCompletion(completion(s, 'length')), { error: 'output truncated' })
    }))
  })
})

describe('planTranslations', () => {
  const POOL = ['今日北部普通。', '明日中部良好。', '後天竹苗空品區普通。', 'smoke test']
  const row = (id: number) => fc.record({
    id: fc.constant(id),
    content: fc.option(fc.constantFrom(...POOL, '  ' + POOL[0] + ' '), { nil: null }),
    state: fc.constantFrom('none', 'current', 'stale', 'junk'),
  }).map(({ state, ...r }): TranslatableRow => {
    const source = r.content?.trim() ?? ''
    const i18n = state === 'current' ? buildI18n(source, { en: 'English.' })
      : state === 'stale' ? buildI18n(source + '舊', { en: 'Old.' })
      : state === 'junk' ? 'junk' : null
    return { ...r, content_i18n: i18n }
  })
  const rows = fc.integer({ min: 0, max: 14 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => row(i + 1))))
  const cap = fc.integer({ min: -2, max: 6 })
  const needing = (rs: TranslatableRow[]) => rs.filter((r) => needsTranslation(r.content, r.content_i18n))

  it('partitions the rows that need work: each exactly once, none that are already current', () => {
    fc.assert(fc.property(rows, cap, (rs, c) => {
      const plan = planTranslations(rs, c)
      const seen = [...plan.reuse.map((r) => r.id), ...[...plan.rowsByText.values()].flat()]
      assert.equal(new Set(seen).size, seen.length)
      assert.deepEqual([...seen].sort((a, b) => a - b), needing(rs).map((r) => r.id))
    }))
  })

  it('sends distinct texts only, at most `cap`, and counts the rest as deferred', () => {
    fc.assert(fc.property(rows, cap, (rs, c) => {
      const plan = planTranslations(rs, c)
      assert.equal(new Set(plan.texts).size, plan.texts.length)
      assert.ok(plan.texts.length <= Math.max(0, c))
      assert.equal(plan.texts.length + plan.deferred, plan.rowsByText.size)
      for (const t of plan.texts) assert.ok(plan.rowsByText.has(t))
      // Texts are in the order their first row appears.
      const order = needing(rs).map((r) => r.content!.trim())
      const firsts = [...new Set(order)].filter((t) => plan.rowsByText.has(t))
      assert.deepEqual(plan.texts, firsts.slice(0, plan.texts.length))
    }))
  })

  it('reused translations are current for the row they are copied to, and nothing already translated is sent', () => {
    fc.assert(fc.property(rows, (rs) => {
      const plan = planTranslations(rs)
      const byId = new Map(rs.map((r) => [r.id, r]))
      for (const { id, i18n } of plan.reuse) {
        assert.equal(needsTranslation(byId.get(id)!.content, i18n), false)
        assert.equal(plan.rowsByText.has(byId.get(id)!.content!.trim()), false)
      }
    }))
  })

  it('applying a plan completely leaves nothing to plan (idempotent)', () => {
    fc.assert(fc.property(rows, (rs) => {
      const plan = planTranslations(rs, 1000)
      const done = new Map<number, unknown>()
      for (const r of plan.reuse) done.set(r.id, r.i18n)
      for (const [text, ids] of plan.rowsByText) for (const id of ids) done.set(id, buildI18n(text, { en: 'x' }))
      const after = rs.map((r) => (done.has(r.id) ? { ...r, content_i18n: done.get(r.id) } : r))
      const again = planTranslations(after, 1000)
      assert.deepEqual([again.reuse, again.texts, again.deferred], [[], [], 0])
    }))
  })
})

describe('isMissingFieldError', () => {
  it('needs both a 403 and the field name', () => {
    fc.assert(fc.property(fc.string(), fc.string(), (a, b) => {
      assert.equal(isMissingFieldError(`${a} 403 ${b}content_i18n`), true)
      fc.pre(!/\b403\b/.test(a + b))
      assert.equal(isMissingFieldError(`${a}content_i18n${b}`), false)
    }))
  })
})

describe('translateForecast (fake model and store)', () => {
  const texts = ['一。', '二。', '三。', '四。', '五。', '六。', '七。', '八。']
  const scenario = fc.record({
    rows: fc.array(fc.record({ text: fc.constantFrom(...texts), done: fc.boolean() }), { maxLength: 14 }),
    failing: fc.subarray(texts),
    cap: fc.integer({ min: 0, max: 10 }),
    saveBatch: fc.integer({ min: 1, max: 4 }),
    refuseAfter: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
  })

  function world(s: { rows: { text: string; done: boolean }[]; refuseAfter: number | null }) {
    const rows: TranslatableRow[] = s.rows.map((r, i) => ({ id: i + 1, content: r.text, content_i18n: r.done ? buildI18n(r.text, { en: 'Done.' }) : null }))
    let saves = 0
    const written: number[] = []
    const store = {
      list: async <T>() => rows.map((r) => ({ ...r })) as T[],
      updateBatch: async (items: Array<{ id: number; content_i18n?: unknown }>) => {
        saves++
        if (s.refuseAfter !== null && saves > s.refuseAfter) throw new Error('403 content_i18n')
        for (const item of items) {
          written.push(item.id)
          rows.find((r) => r.id === item.id)!.content_i18n = item.content_i18n
        }
        return {}
      },
    }
    return { rows, store, written }
  }

  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
    const { error, warn } = console
    console.error = console.warn = () => {}
    try { return await fn() } finally { Object.assign(console, { error, warn }) }
  }

  it('never throws, and every distinct pending text ends up translated, failed or deferred, once', () =>
    fc.assert(fc.asyncProperty(scenario, async (s) => {
      const w = world(s)
      const pending = new Set(w.rows.filter((r) => needsTranslation(r.content, r.content_i18n)).map((r) => r.content!.trim()))
      const known = new Set(w.rows.filter((r) => !needsTranslation(r.content, r.content_i18n)).map((r) => r.content!.trim()))
      const modelTexts = [...pending].filter((t) => !known.has(t))
      const r = await quiet(() => translateForecast('key', w.store, ['d'], {
        cap: s.cap,
        saveBatch: s.saveBatch,
        translate: async (t) => {
          if (s.failing.includes(t)) throw new Error('model down')
          return { text: 'English.' }
        },
      }))
      assert.equal(r.translated + r.translationFailed + r.translationDeferred, modelTexts.length)
      assert.equal(new Set(w.written).size, w.written.length)
      // Whatever was written is current for the row it went to.
      for (const id of w.written) {
        const row = w.rows.find((x) => x.id === id)!
        assert.equal(needsTranslation(row.content, row.content_i18n), false)
      }
    }), { numRuns: 200 }))

  it('with a healthy model and store, repeated runs converge and then make no model calls', () =>
    fc.assert(fc.asyncProperty(scenario, async (s) => {
      const w = world({ ...s, refuseAfter: null })
      let calls = 0
      const options = { cap: Math.max(1, s.cap), saveBatch: s.saveBatch, translate: async () => (calls++, { text: 'English.' }) }
      const runs = texts.length + 1
      for (let i = 0; i < runs; i++) await quiet(() => translateForecast('key', w.store, ['d'], options))
      for (const r of w.rows) assert.equal(needsTranslation(r.content, r.content_i18n), false)
      const before = calls
      const last = await quiet(() => translateForecast('key', w.store, ['d'], options))
      assert.equal(calls, before)
      assert.deepEqual(last, { translated: 0, translatedRows: 0, translationFailed: 0, translationDeferred: 0 })
    }), { numRuns: 100 }))

  it('with no API key it does nothing at all', () =>
    fc.assert(fc.asyncProperty(scenario, async (s) => {
      const w = world(s)
      const r = await translateForecast(undefined, w.store, ['d'], { translate: async () => { throw new Error('no') } })
      assert.equal(w.written.length, 0)
      assert.ok(r.translationSkipped)
    }), { numRuns: 20 }))
})
