import { createHash } from 'node:crypto'
import type { z } from 'zod'

interface JsonRow {
  value_json: string
}

export function parseStored<T>(schema: z.ZodType<T>, row: unknown): T | null {
  if (!isJsonRow(row)) return null
  try {
    const result = schema.safeParse(JSON.parse(row.value_json))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export function hashContent(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function timestamp(): string {
  return new Date().toISOString()
}

function isJsonRow(value: unknown): value is JsonRow {
  return (
    typeof value === 'object' &&
    value !== null &&
    'value_json' in value &&
    typeof (value as JsonRow).value_json === 'string'
  )
}
