import { baseUrl, getSettings, resourceMetadataUrl, trustedClientHosts } from '@/lib/mcp/config'
import { authenticate } from '@/lib/mcp/oauth'
import { clientIp } from '@/lib/mcp/audit'
import { hitRateLimit } from '@/lib/mcp/rate-limit'
import { SCOPES } from '@/lib/mcp/scopes'
import { serveMcp } from '@/lib/mcp/server'

export const maxDuration = 60

function rpcError(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status, headers })
}

// Browsers always send Origin; refusing unknown ones blocks DNS rebinding.
function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin || origin === baseUrl()) return true
  try {
    return trustedClientHosts().includes(new URL(origin).hostname)
  } catch {
    return false
  }
}

async function handle(request: Request): Promise<Response> {
  try {
    if (!originAllowed(request)) return rpcError(403, 'Origin not allowed')
    if (!(await getSettings()).enabled) return rpcError(503, 'The AI integration is disabled')

    const ip = clientIp(request)
    const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    const principal = token ? await authenticate(token, ip) : null
    if (!principal) {
      // Slows down token guessing without affecting signed-in users.
      const wait = token ? await hitRateLimit('bad-token', ip ?? 'unknown', 60, 60) : 0
      if (wait) return rpcError(429, 'Too many requests', { 'Retry-After': String(wait) })
      const error = token ? 'error="invalid_token", error_description="The access token is invalid or expired", ' : ''
      return rpcError(401, 'Unauthorized', {
        'WWW-Authenticate': `Bearer ${error}resource_metadata="${resourceMetadataUrl()}", scope="${SCOPES.join(' ')}"`,
      })
    }
    return await serveMcp(request, token!, principal)
  } catch (err) {
    console.error('[mcp]', err)
    return rpcError(500, 'Internal server error')
  }
}

export { handle as GET, handle as POST, handle as DELETE }
