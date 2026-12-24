import { createHash, randomBytes } from 'crypto'

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export function randomToken(prefix: string): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`
}

/** An ObjectId derived from the content, so that _id uniqueness rejects duplicates. */
export function contentId(...parts: string[]): string {
  return sha256(JSON.stringify(parts)).slice(0, 24)
}

/** JSON with sorted keys, so equal values always hash the same (Mongo may reorder keys). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

export function isObjectId(value: string): boolean {
  return /^[0-9a-f]{24}$/i.test(value)
}
