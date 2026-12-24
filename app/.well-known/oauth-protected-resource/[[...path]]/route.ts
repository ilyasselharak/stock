import { MCP_PATH, baseUrl, mcpUrl } from '@/lib/mcp/config'
import { SCOPES } from '@/lib/mcp/scopes'

export const dynamic = 'force-dynamic'

// RFC 9728. Served at the root and at the path-specific location of /api/mcp.
export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params
  if (path && `/${path.join('/')}` !== MCP_PATH) return Response.json({ error: 'Not found' }, { status: 404 })
  return Response.json(
    {
      resource: mcpUrl(),
      authorization_servers: [baseUrl()],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Electro Darna — Stock',
    },
    { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' } }
  )
}
