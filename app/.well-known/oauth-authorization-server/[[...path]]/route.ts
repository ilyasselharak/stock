import { baseUrl } from '@/lib/mcp/config'
import { SCOPES } from '@/lib/mcp/scopes'

export const dynamic = 'force-dynamic'

// RFC 8414. The issuer has no path, so only the root document exists.
export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  if ((await params).path) return Response.json({ error: 'Not found' }, { status: 404 })
  const issuer = baseUrl()
  return Response.json(
    {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/api/oauth/token`,
      registration_endpoint: `${issuer}/api/oauth/register`,
      revocation_endpoint: `${issuer}/api/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: SCOPES,
    },
    { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' } }
  )
}
