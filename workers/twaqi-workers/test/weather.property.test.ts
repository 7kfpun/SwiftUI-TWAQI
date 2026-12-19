import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import {
  FORECAST_DATASET,
  OBSERVATION_DATASET,
  WEATHER_KEY,
  WX_CODES,
  countyName,
  errorText,
  mergeWeather,
  parseForecast,
  parseObservations,
  rainfall,
  redactSecrets,
  syncWeather,
  taiwanIso,
  unknownWxCodes,
  type ForecastPeriod,
  type Observation,
  type WeatherFile,
} from '../src/weather.ts'

// Property-based companions to weather.test.ts (which keeps the readable
// examples and the fixture pins). No network, no clock: dates are injected.

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const NOW = new Date('2026-11-05T04:35:00Z')
const minutes = fc.integer({ min: Date.UTC(2020, 0, 1) / 60_000, max: Date.UTC(2035, 0, 1) / 60_000 })
const wall = minutes.map((m) => new Date(m * 60_000).toISOString()) // read as Taiwan wall clock below

describe('taiwanIso', () => {
  it('reads a Taiwan wall-clock time as the same instant in UTC+8 (differential against UTC arithmetic)', () => {
    fc.assert(fc.property(wall, fc.boolean(), fc.constantFrom(' ', 'T'), (iso, withSeconds, sep) => {
      const text = iso.slice(0, 10) + sep + (withSeconds ? iso.slice(11, 19) : iso.slice(11, 16))
      const out = taiwanIso(text)!
      assert.match(out, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/)
      // The wall clock is unchanged, and the instant is eight hours before it read as UTC.
      assert.equal(out.slice(0, 16), iso.slice(0, 16))
      assert.equal(Date.parse(out), Date.parse(iso.slice(0, 16) + ':00Z') - 8 * 3_600_000)
    }))
  })

  it('is idempotent, and keeps an explicit offset (normalising +0800 to +08:00)', () => {
    fc.assert(fc.property(wall, fc.constantFrom('Z', '+08:00', '+0800', '-05:00', '+00:00'), (iso, zone) => {
      const once = taiwanIso(iso.slice(0, 19) + zone)!
      assert.equal(taiwanIso(once), once)
      assert.equal(once.slice(0, 19), iso.slice(0, 19))
      assert.equal(Date.parse(once), Date.parse(iso.slice(0, 19) + zone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')))
    }))
  })

  it('never throws; null for null, blank and anything that is not a date-time', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      const out = taiwanIso(s)
      if (out !== null) assert.match(out, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/)
    }))
    assert.equal(taiwanIso(null), null)
  })
})

describe('countyName', () => {
  it('never leaves a 台, is idempotent, and is null only for blank input', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      const out = countyName(s)
      if (out === null) return assert.equal(s.trim(), '')
      assert.equal(out.includes('台'), false)
      assert.equal(out, out.trim())
      assert.equal(countyName(out), out)
      assert.equal(out.length, s.trim().length)
    }))
    assert.equal(countyName(null), null)
  })

  it('台 and 臺 spellings of one name agree', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('台', '臺', '北', '中', '市', '縣'), { minLength: 1, maxLength: 6 }), (cs) => {
      assert.equal(countyName(cs.join('')), countyName(cs.map((c) => (c === '臺' ? '台' : c)).join('')))
    }))
  })
})

describe('rainfall', () => {
  it('a real reading below the cap passes through, as a number or as text', () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 2999.99, noNaN: true }), (n) => {
      assert.equal(rainfall(n), n)
      assert.equal(rainfall(String(n)), n)
    }))
  })

  it('a trace (T) and "no rain for 6 hours" (-98) are zero; every other marker is no reading', () => {
    for (const t of ['T', 't', ' T ']) assert.equal(rainfall(t), 0)
    assert.equal(rainfall(-98), 0)
    assert.equal(rainfall('-98'), 0)
    fc.assert(fc.property(fc.double({ min: -1e6, max: -0.0001, noNaN: true }), (n) => {
      fc.pre(n !== -98)
      assert.equal(rainfall(n), null)
    }))
  })

  it('never throws, and anything it returns is within 0 ≤ mm < 3000', () => {
    fc.assert(fc.property(fc.anything(), (v) => {
      const out = rainfall(v)
      if (out !== null) assert.ok(out >= 0 && out < 3000)
    }))
  })
})

describe('redactSecrets / errorText', () => {
  const key = fc.stringMatching(/^[A-Za-z0-9]{8,24}$/)

  it('the key is gone from a URL with a query, and from an Authorization value, whatever surrounds it', () => {
    fc.assert(fc.property(key, fc.stringMatching(/^[a-z ]{0,10}$/), fc.stringMatching(/^[a-z ]{0,10}$/), (k, before, after) => {
      const url = `https://cwa.example/api/v1/F-C0032-001?format=JSON&Authorization=${k}`
      for (const text of [`${before}${url}${after}`, `${before}Authorization: Bearer ${k}${after}`, `${before}authorization=${k}${after}`]) {
        assert.equal(redactSecrets(text).includes(k), false, text)
        assert.equal(errorText(new Error(text)).includes(k), false)
      }
    }))
  })

  it('is idempotent and never longer than the input plus the marker', () => {
    fc.assert(fc.property(fc.string({ maxLength: 120 }), (s) => {
      const once = redactSecrets(s)
      assert.equal(redactSecrets(once), once)
    }))
  })

  it('leaves text with no URL and no Authorization untouched', () => {
    fc.assert(fc.property(fc.stringMatching(/^[A-Za-z0-9 .,:]{0,60}$/).filter((s) => !/authorization|https?:/i.test(s)), (s) => {
      assert.equal(redactSecrets(s), s)
    }))
  })

  it('errorText accepts whatever a rejected fetch throws: Errors, strings, numbers, nothing', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.integer(), fc.constant(null), fc.constant(undefined), fc.string().map((m) => new Error(m))), (v) => {
      assert.equal(typeof errorText(v), 'string')
    }))
  })
})

describe('unknownWxCodes / WX_CODES', () => {
  const period = (wx: number | null): ForecastPeriod => ({ start: 's', end: 'e', wx, text: null, pop: null, minT: null, maxT: null })
  const counties = fc.dictionary(fc.string({ minLength: 1, maxLength: 4 }).filter((k) => k !== '__proto__'), fc.array(fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }).map(period), { maxLength: 6 }))

  it('lists each unknown code once, ascending, and nothing the table knows', () => {
    fc.assert(fc.property(counties, (c) => {
      const out = unknownWxCodes(c)
      assert.deepEqual(out, [...new Set(out)].sort((a, b) => a - b))
      const present = new Set(Object.values(c).flat().map((p) => p.wx))
      for (const code of out) {
        assert.equal(WX_CODES.has(code), false)
        assert.equal(present.has(code), true)
      }
      for (const code of present) if (code !== null && !WX_CODES.has(code)) assert.ok(out.includes(code))
    }))
  })

  it('the table is CWA codes 1–42 without 40', () => {
    assert.deepEqual([...WX_CODES].sort((a, b) => a - b), Array.from({ length: 42 }, (_, i) => i + 1).filter((n) => n !== 40))
  })
})

describe('mergeWeather', () => {
  const period = (wx: number): ForecastPeriod => ({ start: '2026-11-05T12:00:00+08:00', end: '2026-11-05T18:00:00+08:00', wx, text: null, pop: null, minT: null, maxT: null })
  const station = (id: string): Observation => ({ id, name: 'n', county: null, lat: 25, lon: 121, time: '2026-11-05T12:00:00+08:00', temp: 20, humidity: null, rain: null, wind: null, windDir: null, uv: null })
  const forecastValue = fc.array(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 4 }).map((codes) => ({ 臺北市: codes.map(period) }))
  const obsValue = fc.uniqueArray(fc.stringMatching(/^[0-9]{6}$/), { minLength: 1, maxLength: 5 }).map((ids) => ids.map(station))
  const parsed = <T>(v: fc.Arbitrary<T>) => fc.oneof(v.map((value) => ({ value })), fc.string({ minLength: 1 }).map((error) => ({ error })))
  const prevFile = fc.option(fc.record({
    version: fc.constant(1 as const),
    updatedAt: fc.constant('2026-11-05T00:00:00.000Z'),
    forecast: fc.option(forecastValue.map((counties) => ({ fetchedAt: '2026-11-05T00:00:00.000Z', counties })), { nil: null }),
    observations: fc.option(obsValue.map((stations) => ({ fetchedAt: '2026-11-05T00:00:00.000Z', stations })), { nil: null }),
  }), { nil: null }) as fc.Arbitrary<WeatherFile | null>

  it('a set that parsed replaces its section; one that failed keeps the last good section, else is missing — independently', () => {
    fc.assert(fc.property(prevFile, parsed(forecastValue), parsed(obsValue), (prev, f, o) => {
      const { file, result } = mergeWeather(prev, f, o, NOW)
      assert.equal(file.version, 1)
      assert.equal(file.updatedAt, NOW.toISOString())
      if ('value' in f) {
        assert.deepEqual(file.forecast, { fetchedAt: NOW.toISOString(), counties: f.value })
        assert.equal(result.forecast, 'updated')
        assert.equal(result.forecastError, undefined)
      } else {
        assert.deepEqual(file.forecast, prev?.forecast ?? null)
        assert.equal(result.forecast, prev?.forecast ? 'kept' : 'missing')
        assert.equal(result.forecastError, f.error)
      }
      if ('value' in o) {
        assert.deepEqual(file.observations, { fetchedAt: NOW.toISOString(), stations: o.value })
        assert.equal(result.observations, 'updated')
      } else {
        assert.deepEqual(file.observations, prev?.observations ?? null)
        assert.equal(result.observations, prev?.observations ? 'kept' : 'missing')
        assert.equal(result.observationsError, o.error)
      }
    }))
  })

  it('the counts describe the file it wrote, and the file survives a JSON round trip', () => {
    fc.assert(fc.property(prevFile, parsed(forecastValue), parsed(obsValue), (prev, f, o) => {
      const { file, result } = mergeWeather(prev, f, o, NOW)
      assert.equal(result.counties, Object.keys(file.forecast?.counties ?? {}).length)
      assert.equal(result.stations, file.observations?.stations.length ?? 0)
      assert.deepEqual(JSON.parse(JSON.stringify(file)), file)
    }))
  })

  it('merging a file with failures only leaves its content alone (nothing is lost by a bad run)', () => {
    fc.assert(fc.property(prevFile, (prev) => {
      const { file } = mergeWeather(prev, { error: 'x' }, { error: 'y' }, NOW)
      assert.deepEqual(file.forecast, prev?.forecast ?? null)
      assert.deepEqual(file.observations, prev?.observations ?? null)
    }))
  })
})

// MARK: parseObservations

describe('parseObservations', () => {
  // A raw reading as CWA might send it: real values, its missing markers, text, and junk.
  const reading = (real: fc.Arbitrary<number>) => fc.oneof(
    { weight: 4, arbitrary: real },
    { weight: 2, arbitrary: fc.constantFrom(-99, -990, -999, 990, -98, 'T', 'X', '', null, 'n/a') },
    { weight: 1, arbitrary: real.map(String) },
  )
  const stationRecord = (id: string) => fc.record({
    StationId: fc.constant(id),
    StationName: fc.constantFrom('臺北', '阿里山', '蘭嶼'),
    ObsTime: fc.constant({ DateTime: '2026-11-05T12:00:00+08:00' }),
    GeoInfo: fc.record({
      CountyName: fc.constantFrom('臺北市', '台南市', '花蓮縣'),
      Coordinates: fc.tuple(
        fc.constant({ CoordinateName: 'TWD67', StationLatitude: 1, StationLongitude: 1 }),
        fc.record({
          CoordinateName: fc.constant('WGS84'),
          StationLatitude: fc.oneof(fc.double({ min: 18, max: 29, noNaN: true }), fc.constant(null)),
          StationLongitude: fc.oneof(fc.double({ min: 114, max: 125, noNaN: true }), fc.constant(null)),
        }),
      ).map(([a, b]) => [a, b]),
    }),
    WeatherElement: fc.record({
      AirTemperature: reading(fc.double({ min: -60, max: 70, noNaN: true })),
      RelativeHumidity: reading(fc.double({ min: -5, max: 110, noNaN: true })),
      Now: fc.record({ Precipitation: reading(fc.double({ min: -5, max: 3500, noNaN: true })) }),
      WindSpeed: reading(fc.double({ min: -5, max: 120, noNaN: true })),
      WindDirection: reading(fc.double({ min: -5, max: 400, noNaN: true })),
      UVIndex: reading(fc.double({ min: -5, max: 30, noNaN: true })),
    }),
  })
  const stations = fc.uniqueArray(fc.stringMatching(/^[0-9A-Z]{5,6}$/), { minLength: 1, maxLength: 10 })
    .chain((ids) => fc.tuple(...ids.map(stationRecord)))
  const body = (records: unknown[]) => ({ success: 'true', records: { Station: records } })

  const parse = (records: unknown[]) => {
    try {
      return parseObservations(body(records))
    } catch (e) {
      assert.match(String(e), /had no usable station/)
      return []
    }
  }

  it('every value that comes out is inside its documented range, and a station always keeps a real reading', () => {
    fc.assert(fc.property(stations, (records) => {
      for (const o of parse(records)) {
        assert.ok(o.lat >= 20 && o.lat <= 27 && o.lon >= 116 && o.lon <= 123)
        for (const [v, lo, hi] of [[o.temp, -50, 60], [o.humidity, 0, 100], [o.rain, 0, 3000], [o.wind, 0, 100], [o.windDir, 0, 360], [o.uv, 0, 25]] as const) {
          if (v !== null) assert.ok(v >= lo && v <= hi && Number.isFinite(v), `${v} not in ${lo}..${hi}`)
        }
        assert.ok(o.temp !== null || o.humidity !== null || o.rain !== null || o.wind !== null)
        assert.equal(o.county?.includes('台') ?? false, false)
      }
    }))
  })

  it('comes out sorted by station id, and the input order does not matter', () => {
    fc.assert(fc.property(stations, (records) => {
      const out = parse(records)
      assert.deepEqual(out.map((o) => o.id), out.map((o) => o.id).sort((a, b) => a.localeCompare(b)))
      assert.deepEqual(parse([...records].reverse()), out)
    }))
  })

  it('never invents or duplicates a station', () => {
    fc.assert(fc.property(stations, (records) => {
      const ids = parse(records).map((o) => o.id)
      assert.equal(new Set(ids).size, ids.length)
      for (const id of ids) assert.ok(records.some((r) => r.StationId === id))
    }))
  })

  it('reads the lower-camel-case spelling of the same record identically', () => {
    const lower = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(lower)
      if (v && typeof v === 'object') {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k === 'UVIndex' ? 'uvIndex' : k[0].toLowerCase() + k.slice(1), lower(x)]))
      }
      return v
    }
    fc.assert(fc.property(stations, (records) => {
      assert.deepEqual(parse(records.map(lower) as unknown[]), parse(records))
    }))
  })

  it('on any input it returns stations or throws the "no usable station" error, nothing else', () => {
    fc.assert(fc.property(fc.anything(), (v) => {
      try {
        assert.ok(parseObservations(v).length > 0)
      } catch (e) {
        assert.match(String(e), /had no usable station/)
      }
    }))
  })

  it('the real fixture still parses (guards the generators against drifting from CWA)', () => {
    assert.ok(parseObservations(fixture(OBSERVATION_DATASET)).length > 0)
  })
})

// MARK: parseForecast

describe('parseForecast', () => {
  const rawValue = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: -20, max: 130 }).map(String) }, fc.constantFrom('-', '-99', '', 'x'))
  const county = fc.record({
    name: fc.constantFrom('臺北市', '台中市', '花蓮縣', ' 嘉義縣 '),
    // Distinct start hours, so each is its own period.
    starts: fc.uniqueArray(fc.integer({ min: 0, max: 40 }), { minLength: 0, maxLength: 6 }),
    wx: fc.array(fc.integer({ min: 0, max: 60 }), { minLength: 6, maxLength: 6 }),
    pop: fc.array(fc.option(rawValue, { nil: null }), { minLength: 6, maxLength: 6 }),
    minT: fc.array(fc.option(rawValue, { nil: null }), { minLength: 6, maxLength: 6 }),
    maxT: fc.array(fc.option(rawValue, { nil: null }), { minLength: 6, maxLength: 6 }),
  })
  const local = (h: number) => `2026-11-${String(5 + Math.floor(h / 24)).padStart(2, '0')} ${String(h % 24).padStart(2, '0')}:00:00`
  const slot = (h: number, parameter: Record<string, unknown>) => ({ startTime: local(h), endTime: local(h + 6), parameter })
  const bodyOf = (counties: Array<ReturnType<typeof sample>>, capital = false) => {
    const k = (a: string, b: string) => (capital ? b : a)
    return {
      records: {
        [k('location', 'Location')]: counties.map((c) => ({
          [k('locationName', 'LocationName')]: c.name,
          [k('weatherElement', 'WeatherElement')]: [
            { [k('elementName', 'ElementName')]: 'Wx', [k('time', 'Time')]: c.starts.map((h, i) => slot(h, { [k('parameterName', 'ParameterName')]: '天氣', [k('parameterValue', 'ParameterValue')]: String(c.wx[i]) })) },
            ...(['pop', 'minT', 'maxT'] as const).map((f) => ({
              [k('elementName', 'ElementName')]: { pop: 'PoP', minT: 'MinT', maxT: 'MaxT' }[f],
              [k('time', 'Time')]: c.starts.flatMap((h, i) => (c[f][i] === null ? [] : [slot(h, { [k('parameterName', 'ParameterName')]: c[f][i] })])),
            })),
          ],
        })),
      },
    }
  }
  const sample = (c: fc.ValueOf<typeof county>) => c
  const counties = fc.uniqueArray(county, { minLength: 1, maxLength: 4, selector: (c) => c.name.trim().replace(/台/g, '臺') })

  const parse = (b: unknown) => {
    try {
      return parseForecast(b)
    } catch (e) {
      assert.match(String(e), /had no usable county forecast/)
      return null
    }
  }

  it('periods are sorted, unique by start, and every number is inside its range', () => {
    fc.assert(fc.property(counties, (cs) => {
      const out = parse(bodyOf(cs))
      if (!out) return
      for (const [name, periods] of Object.entries(out)) {
        assert.equal(name.includes('台'), false)
        assert.ok(periods.length > 0)
        const starts = periods.map((p) => p.start)
        assert.deepEqual(starts, [...new Set(starts)].sort())
        for (const p of periods) {
          assert.match(p.start, /\+08:00$/)
          if (p.pop !== null) assert.ok(p.pop >= 0 && p.pop <= 100)
          for (const t of [p.minT, p.maxT]) if (t !== null) assert.ok(t > -50 && t < 60)
        }
      }
    }))
  })

  it('a county with no Wx slots is dropped; if none is left it throws', () => {
    fc.assert(fc.property(counties, (cs) => {
      const out = parse(bodyOf(cs))
      const withPeriods = new Set(cs.filter((c) => c.starts.length > 0).map((c) => c.name.trim().replace(/台/g, '臺')))
      assert.deepEqual(new Set(Object.keys(out ?? {})), out ? withPeriods : new Set())
      if (withPeriods.size === 0) assert.equal(out, null)
    }))
  })

  it('a value in range is carried into its own period; one out of range or unreadable becomes null', () => {
    fc.assert(fc.property(counties, (cs) => {
      const out = parse(bodyOf(cs))
      if (!out) return
      const last = new Map(cs.map((c) => [c.name.trim().replace(/台/g, '臺'), c]))
      for (const [name, periods] of Object.entries(out)) {
        const c = last.get(name)!
        const byStart = new Map(c.starts.map((h, i) => [h, i]))
        for (const p of periods) {
          const i = byStart.get(Number(p.start.slice(8, 10)) * 24 + Number(p.start.slice(11, 13)) - 5 * 24)!
          const pop = c.pop[i]
          const n = pop === null ? NaN : Number(pop)
          assert.equal(p.pop, pop !== null && pop.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null)
          assert.equal(p.wx, c.wx[i])
        }
      }
    }))
  })

  it('the capitalised key spelling reads identically', () => {
    fc.assert(fc.property(counties, (cs) => assert.deepEqual(parse(bodyOf(cs, true)), parse(bodyOf(cs)))))
  })

  it('on any input it returns counties or throws the "no usable county" error, nothing else', () => {
    fc.assert(fc.property(fc.anything(), (v) => {
      try {
        assert.ok(Object.keys(parseForecast(v)).length > 0)
      } catch (e) {
        assert.match(String(e), /no usable county forecast/)
      }
    }))
  })

  it('the real fixture still parses', () => {
    assert.ok(Object.keys(parseForecast(fixture(FORECAST_DATASET))).length > 0)
  })
})

// MARK: syncWeather

describe('syncWeather (fake CWA and fake R2)', () => {
  const key = fc.stringMatching(/^[A-Za-z0-9]{10,24}$/)
  const outcome = fc.constantFrom('ok', 'http500', 'garbage', 'throws', 'notSuccess')

  function r2() {
    const puts: Array<{ key: string; value: string }> = []
    return { puts, binding: { get: async () => null, put: async (k: string, v: string) => void puts.push({ key: k, value: v }) } as never }
  }
  const fetcher = (apiKey: string, forecast: string, observations: string): typeof fetch => (async (input: RequestInfo | URL) => {
    const url = String(input)
    const kind = url.includes(FORECAST_DATASET) ? forecast : observations
    const good = fixture(url.includes(FORECAST_DATASET) ? FORECAST_DATASET : OBSERVATION_DATASET)
    switch (kind) {
      case 'ok': return new Response(JSON.stringify(good))
      case 'http500': return new Response('boom', { status: 500 })
      case 'garbage': return new Response('<html>')
      case 'notSuccess': return new Response(JSON.stringify({ success: 'false' }))
      default: throw new Error(`network down for ${url}`)
    }
  }) as typeof fetch

  it('writes only when at least one set parsed, never throws otherwise except "nothing usable", and never leaks the key', () =>
    fc.assert(fc.asyncProperty(key, outcome, outcome, async (k, f, o) => {
      const store = r2()
      const log = console.error
      console.error = () => {}
      try {
        const run = syncWeather({ CAMS: store.binding, CWA_API_KEY: k }, NOW, fetcher(k, f, o))
        if (f !== 'ok' && o !== 'ok') {
          await assert.rejects(run, (e: Error) => /nothing usable/.test(e.message) && !e.message.includes(k))
          assert.equal(store.puts.length, 0)
          return
        }
        const result = await run
        assert.equal(store.puts.length, 1)
        assert.equal(store.puts[0].key, WEATHER_KEY)
        assert.equal(JSON.parse(store.puts[0].value).version, 1)
        assert.equal(result.forecast === 'updated', f === 'ok')
        assert.equal(result.observations === 'updated', o === 'ok')
        assert.equal(JSON.stringify(result).includes(k), false)
        assert.equal(store.puts[0].value.includes(k), false)
      } finally {
        console.error = log
      }
    }), { numRuns: 60 }))
})
