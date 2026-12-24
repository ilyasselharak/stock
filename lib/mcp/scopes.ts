// Permission scopes of the AI integration. No server imports: also used by the dashboard.

export const SCOPES = [
  'products:read',
  'prices:read',
  'stock:read',
  'costs:read',
  'purchases:read',
  'suppliers:read',
  'reports:read',
  'financial:read',
  'stock:write',
  'purchases:write',
] as const

export type Scope = (typeof SCOPES)[number]

// What a user gets when an admin first authorizes them: read-only, nothing financial.
export const DEFAULT_SCOPES: Scope[] = ['products:read', 'prices:read', 'stock:read']

// Purchase costs, supplier terms, turnover, profit.
export const SENSITIVE_SCOPES: Scope[] = ['costs:read', 'purchases:read', 'suppliers:read', 'reports:read', 'financial:read']

// Like everywhere else in the app, only admins can change data.
export const WRITE_SCOPES: Scope[] = ['stock:write', 'purchases:write']

export const SCOPE_LABELS: Record<Scope, { fr: string; ar: string }> = {
  'products:read': { fr: 'Voir les produits', ar: 'عرض المنتجات' },
  'prices:read': { fr: 'Voir les prix de vente pratiqués', ar: 'عرض أسعار البيع' },
  'stock:read': { fr: 'Voir le stock et ses mouvements', ar: 'عرض المخزون وحركاته' },
  'costs:read': { fr: 'Voir les prix d’achat', ar: 'عرض أسعار الشراء' },
  'purchases:read': { fr: 'Voir les factures d’achat', ar: 'عرض فواتير الشراء' },
  'suppliers:read': { fr: 'Voir les fournisseurs', ar: 'عرض الموردين' },
  'reports:read': { fr: 'Voir les ventes et le chiffre d’affaires', ar: 'عرض المبيعات ورقم المعاملات' },
  'financial:read': { fr: 'Voir les bénéfices et les marges', ar: 'عرض الأرباح والهوامش' },
  'stock:write': { fr: 'Ajuster et transférer le stock', ar: 'تعديل ونقل المخزون' },
  'purchases:write': { fr: 'Enregistrer des factures d’achat (augmente le stock)', ar: 'تسجيل فواتير الشراء (يزيد المخزون)' },
}

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value)
}

export function parseScopes(value: string | null | undefined): Scope[] {
  return [...new Set((value ?? '').split(/\s+/).filter(isScope))]
}

/** The scopes a user of this role may hold at most. */
export function scopesForRole(role: string, scopes: readonly string[]): Scope[] {
  const valid = scopes.filter(isScope)
  return role === 'ADMIN' ? valid : valid.filter((s) => !WRITE_SCOPES.includes(s))
}
