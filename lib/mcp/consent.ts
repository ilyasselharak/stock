import { createHmac, timingSafeEqual } from 'crypto'
import { baseUrl, getSettings } from '@/lib/mcp/config'
import { getAllowedScopes, getClient, isLoopback, isOurResource, matchesRedirect, type OAuthClient } from '@/lib/mcp/oauth'
import { DEFAULT_SCOPES, parseScopes, type Scope } from '@/lib/mcp/scopes'

export type AuthorizeParams = {
  client_id: string
  redirect_uri: string
  response_type: string
  code_challenge: string
  code_challenge_method: string
  scope: string
  state: string
  resource: string
}

export const AUTHORIZE_KEYS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'scope', 'state', 'resource'] as const

export type AuthorizeCheck =
  // Nothing is trusted yet: the error is shown, the browser is not redirected.
  | { kind: 'page-error'; message: string }
  // The callback is verified: the client is told what went wrong.
  | { kind: 'redirect'; url: string }
  | { kind: 'ok'; client: OAuthClient; params: AuthorizeParams; requested: Scope[]; loopback: boolean }

/** The callback URL with the answer. `iss` is always included (RFC 9207). */
export function callbackUrl(params: { redirect_uri: string; state: string }, answer: Record<string, string>): string {
  const url = new URL(params.redirect_uri)
  for (const [k, v] of Object.entries(answer)) url.searchParams.set(k, v)
  if (params.state) url.searchParams.set('state', params.state)
  url.searchParams.set('iss', baseUrl())
  return url.toString()
}

export async function checkAuthorizeRequest(params: AuthorizeParams): Promise<AuthorizeCheck> {
  if (!(await getSettings()).enabled) return { kind: 'page-error', message: 'L’intégration IA est désactivée. Un administrateur peut l’activer dans « Intégrations IA ».' }
  let client: OAuthClient
  try {
    client = await getClient(params.client_id)
  } catch {
    return { kind: 'page-error', message: 'Application inconnue ou non autorisée.' }
  }
  if (!matchesRedirect(client, params.redirect_uri)) return { kind: 'page-error', message: 'Adresse de retour non autorisée pour cette application.' }

  const fail = (error: string, error_description: string): AuthorizeCheck => ({ kind: 'redirect', url: callbackUrl(params, { error, error_description }) })
  if (params.response_type !== 'code') return fail('unsupported_response_type', 'Only code is supported')
  if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge)) return fail('invalid_request', 'PKCE with S256 is required')
  if (params.resource && !isOurResource(params.resource)) return fail('invalid_target', 'Unknown resource')
  const requested = parseScopes(params.scope)
  if (params.scope.trim() && !requested.length) return fail('invalid_scope', 'Unknown scope')
  return { kind: 'ok', client, params, requested, loopback: isLoopback(params.redirect_uri) }
}

/** Scopes offered on the consent screen: asked for by the app and allowed by the admin. */
export async function offeredScopes(userId: string, requested: Scope[]) {
  const access = await getAllowedScopes(userId)
  if (!access) return null
  const offered = requested.length ? access.scopes.filter((s) => requested.includes(s)) : access.scopes
  return { user: access.user, offered, preselected: offered.filter((s) => DEFAULT_SCOPES.includes(s)) }
}

// The consent form carries a signature of what was displayed, for this user, so that no
// other site can submit it and no field can be changed.
function sign(userId: string, params: AuthorizeParams, expires: number): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set')
  const data = JSON.stringify(['mcp-consent', userId, expires, ...AUTHORIZE_KEYS.map((k) => params[k])])
  return createHmac('sha256', secret).update(data).digest('base64url')
}

export function signConsent(userId: string, params: AuthorizeParams): string {
  const expires = Date.now() + 10 * 60 * 1000
  return `${expires}.${sign(userId, params, expires)}`
}

export function verifyConsent(value: string, userId: string, params: AuthorizeParams): boolean {
  const [expires, signature = ''] = value.split('.')
  if (!(Number(expires) > Date.now())) return false
  const a = Buffer.from(signature)
  const b = Buffer.from(sign(userId, params, Number(expires)))
  return a.length === b.length && timingSafeEqual(a, b)
}
