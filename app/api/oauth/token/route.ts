import { OAuthError, exchangeCode, refreshTokens } from '@/lib/mcp/oauth'
import { formParams, oauthEndpoint } from '@/lib/mcp/oauth-http'

// The limit is per address, and ChatGPT and Claude share a few addresses between users.
export const POST = oauthEndpoint('token', { count: 120, seconds: 60 }, async (request) => {
  const get = await formParams(request)
  const clientId = get('client_id')
  if (!clientId) throw new OAuthError('invalid_client', 'client_id is required', 401)
  const resource = get('resource') || null
  switch (get('grant_type')) {
    case 'authorization_code':
      return Response.json(
        await exchangeCode({ code: get('code'), clientId, redirectUri: get('redirect_uri'), codeVerifier: get('code_verifier'), resource })
      )
    case 'refresh_token':
      return Response.json(await refreshTokens({ refreshToken: get('refresh_token'), clientId, resource }))
    default:
      throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token')
  }
})
