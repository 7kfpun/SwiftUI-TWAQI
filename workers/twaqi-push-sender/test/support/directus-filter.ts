// Just enough of Directus's filter rules to run crossingFilter against rows,
// shared by the property tests. (filter.test.ts keeps its own copy beside its
// examples.)
export type Row = Record<string, unknown>

export function matches(filter: Record<string, unknown>, row: Row): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '_and') return (cond as Record<string, unknown>[]).every((f) => matches(f, row))
    if (key === '_or') return (cond as Record<string, unknown>[]).some((f) => matches(f, row))
    const value = row[key]
    const ops = cond as Record<string, unknown>
    return Object.entries(ops).every(([op, arg]) => {
      switch (op) {
        case '_eq': return value === arg
        case '_lt': return (value as number) < (arg as number)
        case '_lte': return (value as number) <= (arg as number)
        case '_gt': return (value as number) > (arg as number)
        case '_gte': return (value as number) >= (arg as number)
        case '_null': return (value === null || value === undefined) === arg
        case '_nnull': return (value !== null && value !== undefined) === arg
        default:
          // A relation: { device: { archived: { _eq: false } } }
          return matches({ [op]: arg }, (value ?? {}) as Row)
      }
    })
  })
}
