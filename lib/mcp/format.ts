export const CURRENCY = 'MAD'

export const LOCATION_NAMES = { STORE: 'Magasins', WAREHOUSE: 'Entrepôt' } as const
export type Location = keyof typeof LOCATION_NAMES

/** Rounds to centimes, without 1.005 becoming 1. */
export function money(n: number): number {
  return Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100
}

export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null
}

export type Page = { page: number; pageSize: number; total: number; totalPages: number }

export function paginate<T>(items: T[], page: number, pageSize: number): { items: T[]; pagination: Page } {
  return { items: items.slice((page - 1) * pageSize, page * pageSize), pagination: pageInfo(items.length, page, pageSize) }
}

export function pageInfo(total: number, page: number, pageSize: number): Page {
  return { page, pageSize, total, totalPages: Math.ceil(total / pageSize) }
}
