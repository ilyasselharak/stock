import { clientIp, tryAudit } from '@/lib/mcp/audit'
import { getSettings } from '@/lib/mcp/config'
import { OAuthError } from '@/lib/mcp/oauth'
import { hitRateLimit } from '@/lib/mcp/rate-limit'

/** Shared handling of the OAuth endpoints: switch, rate limit, standard error format. */
export function oauthEndpoint(
  name: string,
  limit: { count: number; seconds: number },
  fn: (request: Request) => Promise<Response>
): (request: Request) => Promise<Response> {
  return async (request) => {
    const headers = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }
    try {
      if (!(await getSettings()).enabled) throw new OAuthError('temporarily_unavailable', 'The AI integration is disabled', 503)
      const wait = await hitRateLimit(name, clientIp(request) ?? 'unknown', limit.count, limit.seconds)
      if (wait) {
        return Response.json({ error: 'slow_down', error_description: 'Too many requests' }, { status: 429, headers: { ...headers, 'Retry-After': String(wait) } })
      }
      const res = await fn(request)
      for (const [k, v] of Object.entries(headers)) res.headers.set(k, v)
      return res
    } catch (err) {
      if (err instanceof OAuthError) {
        await tryAudit({ category: 'AUTH', action: name, status: 'DENIED', error: `${err.error}: ${err.message}`, ip: clientIp(request) })
        return Response.json({ error: err.error, error_description: err.message }, { status: err.status, headers })
      }
      console.error(`[oauth] ${name}`, err)
      return Response.json({ error: 'server_error' }, { status: 500, headers })
    }
  }
}

export async function formParams(request: Request): Promise<(key: string) => string> {
  if (!request.headers.get('content-type')?.includes('application/x-www-form-urlencoded')) {
    throw new OAuthError('invalid_request', 'Content-Type must be application/x-www-form-urlencoded')
  }
  const form = new URLSearchParams(await request.text())
  return (key) => {
    if (form.getAll(key).length > 1) throw new OAuthError('invalid_request', `${key} is repeated`)
    return form.get(key) ?? ''
  }
}
