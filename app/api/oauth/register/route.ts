import { registerClient } from '@/lib/mcp/oauth'
import { oauthEndpoint } from '@/lib/mcp/oauth-http'

export const POST = oauthEndpoint('register', { count: 20, seconds: 3600 }, async (request) => {
  const client = await registerClient(await request.json().catch(() => null))
  return Response.json(
    {
      client_id: client.id,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
    { status: 201 }
  )
})
