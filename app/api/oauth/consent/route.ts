import { requireAuth, ApiError } from '@/lib/permissions'
import { AUTHORIZE_KEYS, callbackUrl, checkAuthorizeRequest, offeredScopes, verifyConsent, type AuthorizeParams } from '@/lib/mcp/consent'
import { baseUrl } from '@/lib/mcp/config'
import { clientIp, tryAudit } from '@/lib/mcp/audit'
import { createAuthCode } from '@/lib/mcp/oauth'
import { parseScopes } from '@/lib/mcp/scopes'

// Answer of the consent screen (app/oauth/authorize).
export async function POST(request: Request) {
  try {
    if (request.headers.get('origin') !== baseUrl()) throw new ApiError(403, 'Origin not allowed')
    const session = await requireAuth()
    const form = await request.formData()
    const text = (k: string) => String(form.get(k) ?? '')
    const params = Object.fromEntries(AUTHORIZE_KEYS.map((k) => [k, text(k)])) as AuthorizeParams
    if (!verifyConsent(text('consent'), session.id, params)) throw new ApiError(400, 'This page has expired. Start the connection again.')

    const check = await checkAuthorizeRequest(params)
    if (check.kind === 'page-error') throw new ApiError(400, check.message)
    if (check.kind === 'redirect') return Response.redirect(check.url, 303)

    const log = { category: 'AUTH' as const, action: 'authorize', status: 'DENIED' as const, userId: session.id, clientId: check.client.id, clientName: check.client.name, ip: clientIp(request) }
    if (text('decision') !== 'allow') {
      await tryAudit({ ...log, error: 'Refused by the user' })
      return Response.redirect(callbackUrl(params, { error: 'access_denied', error_description: 'The user refused' }), 303)
    }
    const access = await offeredScopes(session.id, check.requested)
    const chosen = parseScopes(form.getAll('scopes').join(' '))
    const scopes = access?.offered.filter((s) => chosen.includes(s)) ?? []
    if (!scopes.length) {
      await tryAudit({ ...log, error: 'No permission granted' })
      return Response.redirect(callbackUrl(params, { error: 'access_denied', error_description: 'No permission granted' }), 303)
    }
    const code = await createAuthCode({ userId: session.id, client: check.client, redirectUri: params.redirect_uri, codeChallenge: params.code_challenge, scopes, ip: clientIp(request) })
    return Response.redirect(callbackUrl(params, { code }), 303)
  } catch (err) {
    if (err instanceof ApiError) return new Response(err.message, { status: err.status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    console.error('[oauth] consent', err)
    return new Response('Internal server error', { status: 500 })
  }
}
