import { revokeToken } from '@/lib/mcp/oauth'
import { formParams, oauthEndpoint } from '@/lib/mcp/oauth-http'

export const POST = oauthEndpoint('revoke', { count: 60, seconds: 60 }, async (request) => {
  const get = await formParams(request)
  await revokeToken(get('token'))
  return new Response(null, { status: 200 })
})
