import { createHash, timingSafeEqual } from 'crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import {
  ACCESS_TOKEN_TTL_MS,
  AUTH_CODE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  baseUrl,
  mcpUrl,
  trustedClientHosts,
} from '@/lib/mcp/config'
import { randomToken, sha256 } from '@/lib/mcp/ids'
import { scopesForRole, type Scope } from '@/lib/mcp/scopes'
import { audit } from '@/lib/mcp/audit'

/** An error returned to the OAuth client (RFC 6749 section 5.2). */
export class OAuthError extends Error {
  constructor(
    public error: string,
    message: string,
    public status = 400
  ) {
    super(message)
  }
}

// ---------- Clients ----------

export type OAuthClient = { id: string; name: string; redirectUris: string[]; kind: string }

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLoopback(uri: string): boolean {
  try {
    const u = new URL(uri)
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname)
  } catch {
    return false
  }
}

/** Callbacks may only lead to a trusted AI client, or to a program on the user's machine. */
function isAllowedRedirect(uri: string): boolean {
  let u: URL
  try {
    u = new URL(uri)
  } catch {
    return false
  }
  if (u.hash || u.username || u.password) return false
  if (isLoopback(uri)) return true
  return u.protocol === 'https:' && !u.port && trustedClientHosts().includes(u.hostname)
}

const clientName = z
  .string()
  .transform((s) => s.replace(/[\p{C}<>]/gu, '').trim().slice(0, 80))
  .catch('')

const metadataDocument = z.object({
  client_id: z.string(),
  client_name: clientName.optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(20),
})

/**
 * Resolves a client_id. URLs are Client ID Metadata Documents: they are fetched only from
 * trusted hosts, which also rules out server-side requests to arbitrary addresses.
 */
export async function getClient(clientId: string): Promise<OAuthClient> {
  if (!clientId || clientId.length > 500) throw new OAuthError('invalid_client', 'Unknown client', 401)
  const stored = await prisma.mcpOAuthClient.findUnique({ where: { id: clientId } })
  if (!/^https:\/\//.test(clientId)) {
    if (!stored) throw new OAuthError('invalid_client', 'Unknown client', 401)
    return stored
  }
  const fresh = stored && Date.now() - stored.updatedAt.getTime() < 60 * 60 * 1000
  if (stored && fresh) return stored

  const url = new URL(clientId)
  if (url.port || url.username || url.password || url.pathname === '/' || !trustedClientHosts().includes(url.hostname)) {
    throw new OAuthError('invalid_client', `Client host not allowed: ${url.hostname}`, 401)
  }
  let doc: z.infer<typeof metadataDocument>
  try {
    const res = await fetch(url, {
      redirect: 'error',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    if (text.length > 20_000) throw new Error('document too large')
    doc = metadataDocument.parse(JSON.parse(text))
  } catch (err) {
    console.error('[mcp] client metadata', url.hostname, err)
    throw new OAuthError('invalid_client', 'Could not read the client metadata document', 401)
  }
  if (doc.client_id !== clientId) throw new OAuthError('invalid_client', 'client_id does not match its document', 401)
  const redirectUris = doc.redirect_uris.filter(isAllowedRedirect)
  if (!redirectUris.length) throw new OAuthError('invalid_client', 'No allowed redirect URI', 401)
  const data = { name: doc.client_name || url.hostname, kind: 'CIMD', redirectUris }
  return prisma.mcpOAuthClient.upsert({ where: { id: clientId }, create: { id: clientId, ...data }, update: data })
}

/** Dynamic client registration (RFC 7591), for clients without a metadata document. */
export async function registerClient(body: unknown): Promise<OAuthClient> {
  const parsed = z
    .object({ client_name: clientName.optional(), redirect_uris: z.array(z.string().max(500)).min(1).max(10) })
    .safeParse(body)
  if (!parsed.success) throw new OAuthError('invalid_client_metadata', 'redirect_uris is required')
  if (!parsed.data.redirect_uris.every(isAllowedRedirect)) {
    throw new OAuthError('invalid_redirect_uri', 'Redirect URIs must belong to a supported AI client')
  }
  return prisma.mcpOAuthClient.create({
    data: {
      id: randomToken('mcp_'),
      name: parsed.data.client_name || 'Client MCP',
      kind: 'DCR',
      redirectUris: parsed.data.redirect_uris,
    },
  })
}

/** Exact match, except the port of loopback addresses (RFC 8252 section 7.3). */
export function matchesRedirect(client: OAuthClient, redirectUri: string): boolean {
  if (!isAllowedRedirect(redirectUri)) return false
  if (client.redirectUris.includes(redirectUri)) return true
  if (!isLoopback(redirectUri)) return false
  const u = new URL(redirectUri)
  return client.redirectUris.some((r) => {
    if (!isLoopback(r)) return false
    const x = new URL(r)
    return x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search
  })
}

/** ChatGPT and Claude send the exact MCP URL; some clients send the origin only. */
export function isOurResource(resource: string): boolean {
  const r = resource.replace(/\/$/, '')
  return r === mcpUrl() || r === baseUrl()
}

// ---------- Permissions ----------

/** What the user may do now: granted by an admin, limited by role, active account. */
export async function getAllowedScopes(userId: string): Promise<{ scopes: Scope[]; user: { id: string; name: string; email: string; role: string } } | null> {
  const [user, access] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true, active: true } }),
    prisma.mcpUserAccess.findUnique({ where: { id: userId } }),
  ])
  if (!user?.active || !access) return null
  return { scopes: scopesForRole(user.role, access.scopes), user }
}

// ---------- Codes and tokens ----------
// Prisma filters `field: null` match an explicit null, not a missing field, so revokedAt
// and usedAt are always written on create.

export async function createAuthCode(input: {
  userId: string
  client: OAuthClient
  redirectUri: string
  codeChallenge: string
  scopes: Scope[]
  ip?: string | null
}): Promise<string> {
  const code = randomToken('code_')
  await prisma.$transaction(async (tx) => {
    const grant = await tx.mcpGrant.create({
      data: { userId: input.userId, clientId: input.client.id, clientName: input.client.name, scopes: input.scopes, revokedAt: null },
    })
    await tx.mcpAuthCode.create({
      data: {
        id: sha256(code),
        grantId: grant.id,
        clientId: input.client.id,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        resource: mcpUrl(),
        expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
        usedAt: null,
      },
    })
    await audit(
      {
        category: 'AUTH',
        action: 'authorize',
        status: 'OK',
        userId: input.userId,
        clientId: input.client.id,
        clientName: input.client.name,
        grantId: grant.id,
        details: { scopes: input.scopes },
        ip: input.ip,
      },
      tx
    )
  })
  return code
}

type TokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }

async function issueTokens(grantId: string, scopes: string[]): Promise<TokenResponse> {
  const access = randomToken('mcpat_')
  const refresh = randomToken('mcprt_')
  const now = Date.now()
  await prisma.mcpToken.createMany({
    data: [
      { id: sha256(access), grantId, kind: 'ACCESS', resource: mcpUrl(), expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS), usedAt: null },
      { id: sha256(refresh), grantId, kind: 'REFRESH', resource: mcpUrl(), expiresAt: new Date(now + REFRESH_TOKEN_TTL_MS), usedAt: null },
    ],
  })
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_MS / 1000,
    refresh_token: refresh,
    scope: scopes.join(' '),
  }
}

export async function revokeGrant(grantId: string): Promise<void> {
  await prisma.mcpGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: new Date() } })
  await prisma.mcpToken.deleteMany({ where: { grantId } })
}

async function activeGrant(grantId: string) {
  const grant = await prisma.mcpGrant.findUnique({ where: { id: grantId } })
  if (!grant || grant.revokedAt) throw new OAuthError('invalid_grant', 'Access was revoked')
  const allowed = await getAllowedScopes(grant.userId)
  if (!allowed) throw new OAuthError('invalid_grant', 'The user is no longer authorized')
  return grant
}

function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

export async function exchangeCode(p: {
  code: string
  clientId: string
  redirectUri: string
  codeVerifier: string
  resource: string | null
}): Promise<TokenResponse> {
  const id = sha256(p.code)
  const row = await prisma.mcpAuthCode.findUnique({ where: { id } })
  if (!row) throw new OAuthError('invalid_grant', 'Invalid authorization code')
  if (row.usedAt) {
    // A code presented twice was probably intercepted (OAuth 2.1 section 4.1.3).
    await revokeGrant(row.grantId)
    throw new OAuthError('invalid_grant', 'Authorization code already used')
  }
  if (row.expiresAt < new Date()) throw new OAuthError('invalid_grant', 'Authorization code expired')
  if (row.clientId !== p.clientId || row.redirectUri !== p.redirectUri) {
    throw new OAuthError('invalid_grant', 'Authorization code was issued to another client')
  }
  if (p.resource && !isOurResource(p.resource)) throw new OAuthError('invalid_target', 'Unknown resource')
  if (!verifyPkce(p.codeVerifier, row.codeChallenge)) throw new OAuthError('invalid_grant', 'Invalid code_verifier')
  const claimed = await prisma.mcpAuthCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } })
  if (claimed.count !== 1) throw new OAuthError('invalid_grant', 'Authorization code already used')
  const grant = await activeGrant(row.grantId)
  return issueTokens(grant.id, grant.scopes)
}

export async function refreshTokens(p: { refreshToken: string; clientId: string; resource: string | null }): Promise<TokenResponse> {
  const id = sha256(p.refreshToken)
  const row = await prisma.mcpToken.findUnique({ where: { id } })
  if (!row || row.kind !== 'REFRESH' || row.expiresAt < new Date()) {
    throw new OAuthError('invalid_grant', 'Invalid refresh token')
  }
  const grant = await activeGrant(row.grantId)
  if (grant.clientId !== p.clientId) throw new OAuthError('invalid_grant', 'Refresh token was issued to another client')
  if (p.resource && !isOurResource(p.resource)) throw new OAuthError('invalid_target', 'Unknown resource')
  const claimed = await prisma.mcpToken.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } })
  if (claimed.count !== 1) {
    // Rotated tokens are single use. Reuse long after the rotation means the token leaked;
    // within a few seconds it is more likely the client sending the same request twice.
    if (row.usedAt && Date.now() - row.usedAt.getTime() > 30_000) {
      await revokeGrant(row.grantId)
      await audit({ category: 'AUTH', action: 'refresh_token_reuse', status: 'DENIED', userId: grant.userId, clientId: grant.clientId, clientName: grant.clientName, grantId: grant.id })
    }
    throw new OAuthError('invalid_grant', 'Refresh token already used')
  }
  return issueTokens(grant.id, grant.scopes)
}

/** RFC 7009: revoking any token ends the whole authorization. Unknown tokens are ignored. */
export async function revokeToken(token: string): Promise<void> {
  const row = await prisma.mcpToken.findUnique({ where: { id: sha256(token) } })
  if (row) await revokeGrant(row.grantId)
}

/** Name written in the stock history. */
export function sourceOf(principal: Principal): string {
  if (principal.clientId === 'dashboard') return 'App'
  const host = principal.clientId.startsWith('https://') ? new URL(principal.clientId).hostname : ''
  if (host === 'chatgpt.com') return 'ChatGPT'
  if (host === 'claude.ai' || host === 'claude.com') return 'Claude'
  return principal.clientName
}

export type Principal = {
  user: { id: string; name: string; email: string; role: string }
  // Granted by the admin and still allowed by the user's role.
  allowed: Scope[]
  // `allowed` limited to what the user accepted for this application.
  scopes: Scope[]
  // Null for an admin acting from the dashboard.
  grantId: string | null
  clientId: string
  clientName: string
  expiresAt: Date
  ip: string | null
}

/** Checks an access token; account, permissions and revocation are read live every time. */
export async function authenticate(token: string, ip: string | null): Promise<Principal | null> {
  if (!token.startsWith('mcpat_')) return null
  const row = await prisma.mcpToken.findUnique({ where: { id: sha256(token) } })
  if (!row || row.kind !== 'ACCESS' || row.expiresAt < new Date() || row.resource !== mcpUrl()) return null
  const grant = await prisma.mcpGrant.findUnique({ where: { id: row.grantId } })
  if (!grant || grant.revokedAt) return null
  const allowed = await getAllowedScopes(grant.userId)
  if (!allowed) return null
  if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > 60_000) {
    await prisma.mcpGrant.updateMany({ where: { id: grant.id }, data: { lastUsedAt: new Date() } })
  }
  return {
    user: allowed.user,
    allowed: allowed.scopes,
    scopes: allowed.scopes.filter((s) => grant.scopes.includes(s)),
    grantId: grant.id,
    clientId: grant.clientId,
    clientName: grant.clientName,
    expiresAt: row.expiresAt,
    ip,
  }
}

/** Disconnects every application of a user. Returns how many there were. */
export async function revokeUserGrants(userId: string): Promise<number> {
  const grants = await prisma.mcpGrant.findMany({ where: { userId, revokedAt: null }, select: { id: true } })
  for (const g of grants) await revokeGrant(g.id)
  return grants.length
}
