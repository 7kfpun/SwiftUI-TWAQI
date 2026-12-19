// An in-memory Directus with just the REST the app API uses, as a value (no
// module state), so each property run starts from an empty world.
export type Row = Record<string, unknown> & { id: number }

export function fakeDirectus() {
  const tables: Record<string, Row[]> = { twaqi_push_devices: [], twaqi_push_subscriptions: [] }
  let nextId = 1
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(String(url))
    const [, , collection, id] = u.pathname.split('/')
    const rows = tables[collection]
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const filters = [...u.searchParams].flatMap(([k, v]) => {
      const m = /^filter\[(\w+)\]\[_eq\]$/.exec(k)
      return m ? [[m[1], v] as const] : []
    })
    const match = (row: Row) => filters.every(([field, value]) => String(row[field]) === value)
    if (method === 'GET' && id) return Response.json({ data: rows.find((r) => r.id === Number(id)) ?? null })
    if (method === 'GET') return Response.json({ data: rows.filter(match).sort((a, b) => a.id - b.id) })
    if (method === 'POST') {
      if (collection === 'twaqi_push_devices' && rows.some((r) => r.device_id === body.device_id || (body.device_token != null && r.device_token === body.device_token))) {
        return new Response('{"errors":[{"message":"unique"}]}', { status: 400 })
      }
      const row = { id: nextId++, ...body }
      rows.push(row)
      return Response.json({ data: { id: row.id } })
    }
    if (method === 'PATCH' && id) {
      Object.assign(rows.find((r) => r.id === Number(id)) as Row, body)
      return Response.json({ data: { id: Number(id) } })
    }
    if (method === 'PATCH') {
      for (const row of rows.filter((r) => body.keys.includes(r.id))) Object.assign(row, body.data)
      return Response.json({ data: [] })
    }
    return new Response('unsupported', { status: 500 })
  }) as unknown as typeof fetch
  return { tables, fetch: fetchImpl }
}
