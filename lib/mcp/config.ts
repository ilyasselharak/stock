import { prisma } from '@/lib/prisma'

export const MCP_PATH = '/api/mcp'
export const PREVIEW_TTL_MS = 30 * 60 * 1000
// Longer when an admin has to approve it first.
export const APPROVAL_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000
// Vercel rejects request bodies over 4.5 MB.
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
export const MAX_REMOTE_FILE_BYTES = 15 * 1024 * 1024

function extraHosts(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Public origin of the app, used as OAuth issuer and token audience. Taken from the
 * environment, never from the Host header, which the caller controls.
 */
export function baseUrl(): string {
  const configured =
    process.env.MCP_PUBLIC_URL ||
    process.env.NEXTAUTH_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')
  if (configured) return new URL(configured).origin
  if (process.env.NODE_ENV !== 'production') return `http://localhost:${process.env.PORT || 3000}`
  throw new Error('MCP_PUBLIC_URL or NEXTAUTH_URL must be set')
}

export const mcpUrl = () => `${baseUrl()}${MCP_PATH}`
export const resourceMetadataUrl = () => `${baseUrl()}/.well-known/oauth-protected-resource${MCP_PATH}`

/** Hosts whose OAuth clients (metadata documents and callbacks) are accepted. */
export function trustedClientHosts(): string[] {
  return ['chatgpt.com', 'claude.ai', 'claude.com', ...extraHosts('MCP_EXTRA_CLIENT_HOSTS')]
}

/** Hosts an attached invoice may be downloaded from (ChatGPT's file storage). */
export function isTrustedFileHost(host: string): boolean {
  const h = host.toLowerCase()
  return (
    h === 'oaiusercontent.com' ||
    h.endsWith('.oaiusercontent.com') ||
    extraHosts('MCP_EXTRA_FILE_HOSTS').includes(h)
  )
}

export type McpSettingsValue = {
  enabled: boolean
  requireDashboardApproval: boolean
  costMethod: 'LAST_PRICE' | 'WEIGHTED_AVERAGE' | 'NONE'
  costBasis: 'TTC' | 'HT'
  priceAlertPercent: number
}

export const DEFAULT_SETTINGS: McpSettingsValue = {
  enabled: false,
  requireDashboardApproval: true,
  costMethod: 'WEIGHTED_AVERAGE',
  costBasis: 'TTC',
  priceAlertPercent: 20,
}

export async function getSettings(): Promise<McpSettingsValue> {
  const row = await prisma.mcpSettings.findUnique({ where: { id: 'default' } })
  if (!row) return DEFAULT_SETTINGS
  return {
    enabled: row.enabled,
    requireDashboardApproval: row.requireDashboardApproval,
    costMethod: row.costMethod as McpSettingsValue['costMethod'],
    costBasis: row.costBasis as McpSettingsValue['costBasis'],
    priceAlertPercent: row.priceAlertPercent,
  }
}
