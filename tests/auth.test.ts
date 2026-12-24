import { createHash, randomBytes } from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { SCOPES, type Scope } from '@/lib/mcp/scopes'
import { TOOLS } from '@/lib/mcp/server'
import { isLoopback, matchesRedirect } from '@/lib/mcp/oauth'
import { sha256 } from '@/lib/mcp/ids'
import * as mcp from '@/app/api/mcp/route'
import * as register from '@/app/api/oauth/register/route'
import * as tokenRoute from '@/app/api/oauth/token/route'
import * as revoke from '@/app/api/oauth/revoke/route'
import * as consent from '@/app/api/oauth/consent/route'
import * as resourceMetadata from '@/app/.well-known/oauth-protected-resource/[[...path]]/route'
import * as serverMetadata from '@/app/.well-known/oauth-authorization-server/[[...path]]/route'
import { checkAuthorizeRequest, signConsent, type AuthorizeParams } from '@/lib/mcp/consent'
import { createProduct, createUser, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

const BASE = 'http://localhost:3000'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) => new Request(`${BASE}${path}`, { method: 'POST', body, headers })
const form = (path: string, data: Record<string, string>) => post(path, new URLSearchParams(data), { 'content-type': 'application/x-www-form-urlencoded' })

let user: Awaited<ReturnType<typeof createUser>>
beforeEach(async () => {
  await resetDatabase()
  user = await createUser('ADMIN')
  session.user = { id: user.id, role: 'ADMIN' }
  await prisma.mcpUserAccess.create({ data: { id: user.id, scopes: [...SCOPES] } })
})

async function registerApp(redirect = CALLBACK) {
  const res = await register.POST(post('/api/oauth/register', JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }), { 'content-type': 'application/json' }))
  return { status: res.status, body: await res.json() }
}

async function authorize(scopes: readonly Scope[], over: Partial<AuthorizeParams> = {}) {
  const verifier = randomBytes(32).toString('base64url')
  const params: AuthorizeParams = {
    client_id: (await registerApp()).body.client_id, redirect_uri: CALLBACK, response_type: 'code', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: SCOPES.join(' '), state: 'xyz', resource: `${BASE}/api/mcp`, ...over,
  }
  const submit = (extra: Record<string, string> = {}, headers: Record<string, string> = { origin: BASE }) => {
    const data = new URLSearchParams({ ...params, consent: signConsent(user.id, params), decision: 'allow', ...extra })
    for (const s of scopes) data.append('scopes', s)
    return consent.POST(post('/api/oauth/consent', data, { 'content-type': 'application/x-www-form-urlencoded', ...headers }))
  }
  return { params, verifier, submit }
}

async function connect(scopes: readonly Scope[] = SCOPES) {
  const { params, verifier, submit } = await authorize(scopes)
  const location = new URL((await submit()).headers.get('location')!)
  const exchange = (over: Record<string, string> = {}) =>
    tokenRoute.POST(form('/api/oauth/token', { grant_type: 'authorization_code', code: location.searchParams.get('code')!, client_id: params.client_id, redirect_uri: CALLBACK, code_verifier: verifier, resource: params.resource, ...over }))
  return { params, location, exchange }
}

const callMcp = (token: string | null, body: object = { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: Record<string, string> = {}) =>
  mcp.POST(post('/api/mcp', JSON.stringify(body), { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }))

/** 2025-era requests are answered as a single server-sent event. */
const rpc = async (res: Response) => {
  const text = await res.text()
  return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
}

/** The official client, wired to the route without a network. */
async function mcpClient(token: string) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (url, init) => {
      const request = new Request(url, init)
      return request.method === 'GET' ? mcp.GET(request) : mcp.POST(request)
    },
  }))
  return client
}

describe('discovery', () => {
  it('leads an unauthenticated client to the login', async () => {
    const res = await callMcp(null)
    expect(res.status).toBe(401)
    const header = res.headers.get('www-authenticate')!
    expect(header).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`)

    const resource = await (await resourceMetadata.GET(new Request(BASE), { params: Promise.resolve({ path: ['api', 'mcp'] }) })).json()
    expect(resource).toMatchObject({ resource: `${BASE}/api/mcp`, authorization_servers: [BASE] })
    const server = await (await serverMetadata.GET(new Request(BASE), { params: Promise.resolve({}) })).json()
    expect(server).toMatchObject({
      issuer: BASE, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
    })
  })
})

describe('OAuth', () => {
  it('goes from consent to a working connection with the official client', async () => {
    await createProduct({ name: 'Daiko Congélateur 105L', quantity: 4 })
    const { location, exchange } = await connect()
    expect(location.origin + location.pathname).toBe(CALLBACK)
    expect(Object.fromEntries(location.searchParams)).toMatchObject({ state: 'xyz', iss: BASE })
    const tokens = await (await exchange()).json()
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })

    const client = await mcpClient(tokens.access_token)
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(TOOLS.length)
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    expect(byName.search_products.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false })
    expect(byName.confirm_purchase_invoice.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true })
    expect(byName.preview_purchase_invoice.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
    expect(byName.preview_purchase_invoice._meta).toMatchObject({ 'openai/fileParams': ['file'] })
    expect(byName.preview_purchase_invoice.inputSchema.properties).toHaveProperty('lines')

    const res = await client.callTool({ name: 'get_product_stock', arguments: { query: 'دايكو 105 لتر' } })
    expect(res.structuredContent).toMatchObject({ totalStock: 4 })
    const bad = await client.callTool({ name: 'search_products', arguments: { query: '' } })
    expect(bad.isError).toBe(true)
    expect(await prisma.mcpAuditLog.count({ where: { action: 'search_products', status: 'ERROR' } })).toBe(1)
    await client.close()
  })

  it('serves the 2026-07-28 protocol too', async () => {
    const { access_token } = await (await (await connect()).exchange()).json()
    const res = await callMcp(access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {},
    } } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' })
    expect(res.status).toBe(200)
    expect((await res.json()).result.tools).toHaveLength(TOOLS.length)
  })

  it('uses a code once, and revokes everything if it is replayed', async () => {
    const { exchange } = await connect()
    expect((await (await exchange({ code_verifier: 'x'.repeat(43) })).json()).error).toBe('invalid_grant')
    expect((await (await exchange({ client_id: 'other' })).json()).error).toBe('invalid_grant')
    expect((await (await exchange({ resource: 'https://other.test' })).json()).error).toBe('invalid_target')
    const { access_token } = await (await exchange()).json()
    expect((await callMcp(access_token)).status).toBe(200)
    expect((await (await exchange()).json()).error).toBe('invalid_grant')
    expect((await callMcp(access_token)).status).toBe(401)
  })

  it('issues one set of tokens for simultaneous exchanges', async () => {
    const { exchange } = await connect()
    const all = await Promise.all(Array.from({ length: 4 }, () => exchange()))
    expect(all.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1)
  })

  it('rotates refresh tokens and detects a stolen one', async () => {
    const { params, exchange } = await connect()
    const first = await (await exchange()).json()
    const refresh = (t: string) => tokenRoute.POST(form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: t, client_id: params.client_id }))
    const second = await (await refresh(first.refresh_token)).json()
    expect(second.refresh_token).not.toBe(first.refresh_token)
    // Repeated immediately: refused, but the connection survives.
    expect((await refresh(first.refresh_token)).status).toBe(400)
    expect((await callMcp(second.access_token)).status).toBe(200)
    await prisma.mcpToken.update({ where: { id: sha256(first.refresh_token) }, data: { usedAt: new Date(Date.now() - 60_000) } })
    expect((await (await refresh(first.refresh_token)).json()).error).toBe('invalid_grant')
    expect((await callMcp(second.access_token)).status).toBe(401)
  })

  it('stores no token or code in clear', async () => {
    const { location, exchange } = await connect()
    const tokens = await (await exchange()).json()
    const dump = JSON.stringify([await prisma.mcpToken.findMany(), await prisma.mcpAuthCode.findMany(), await prisma.mcpAuditLog.findMany(), await prisma.mcpGrant.findMany()])
    for (const secret of [tokens.access_token, tokens.refresh_token, location.searchParams.get('code')!]) expect(dump).not.toContain(secret)
  })

  it('refuses unknown callbacks and clients', async () => {
    expect((await registerApp('https://evil.test/cb')).body.error).toBe('invalid_redirect_uri')
    expect((await registerApp('https://claude.ai.evil.test/cb')).status).toBe(400)
    expect((await registerApp('javascript:alert(1)')).status).toBe(400)
    const { params } = await authorize(SCOPES)
    expect((await checkAuthorizeRequest({ ...params, redirect_uri: 'https://claude.ai/other' })).kind).toBe('page-error')
    expect((await checkAuthorizeRequest({ ...params, client_id: 'https://evil.test/client.json' })).kind).toBe('page-error')
    expect((await checkAuthorizeRequest({ ...params, client_id: 'https://169.254.169.254/x' })).kind).toBe('page-error')
    const noPkce = await checkAuthorizeRequest({ ...params, code_challenge: '' })
    expect(noPkce.kind === 'redirect' && noPkce.url).toContain('error=invalid_request')
  })

  it('accepts any local port, but only on the registered path', () => {
    const client = { id: 'c', name: 'c', kind: 'CIMD', redirectUris: ['http://localhost/callback'] }
    expect(matchesRedirect(client, 'http://localhost:3118/callback')).toBe(true)
    expect(matchesRedirect(client, 'http://localhost:3118/other')).toBe(false)
    expect(matchesRedirect(client, 'http://127.0.0.1:3118/callback')).toBe(false)
    expect(isLoopback('http://localhost.evil.test/')).toBe(false)
  })

  it('protects the consent form', async () => {
    const { submit, params } = await authorize(SCOPES)
    expect((await submit({}, { origin: 'https://evil.test' })).status).toBe(403)
    expect((await submit({}, {})).status).toBe(403)
    expect((await submit({ scope: 'products:read' })).status).toBe(400)
    expect((await submit({ consent: signConsent('f'.repeat(24), params) })).status).toBe(400)
    expect((await submit({ decision: 'deny' })).headers.get('location')).toContain('error=access_denied')
    session.user = null
    expect((await submit()).status).toBe(401)
    expect(await prisma.mcpGrant.count()).toBe(0)
  })

  it('revokes on request', async () => {
    const { exchange } = await connect()
    const { access_token, refresh_token } = await (await exchange()).json()
    expect((await revoke.POST(form('/api/oauth/revoke', { token: refresh_token }))).status).toBe(200)
    expect((await callMcp(access_token)).status).toBe(401)
  })
})

describe('authorization', () => {
  const token = async (scopes: readonly Scope[] = SCOPES) => (await (await (await connect(scopes)).exchange()).json()).access_token as string
  const tools = async (t: string) => (await rpc(await callMcp(t))).result.tools.map((x: { name: string }) => x.name) as string[]
  const callTool = (t: string, name: string, args: object = {}) => callMcp(t, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

  it('rejects missing, invalid, expired and refresh tokens', async () => {
    const { access_token, refresh_token } = await (await (await connect()).exchange()).json()
    for (const t of ['nope', 'mcpat_nope', refresh_token]) expect((await callMcp(t)).status).toBe(401)
    await prisma.mcpToken.update({ where: { id: sha256(access_token) }, data: { expiresAt: new Date(Date.now() - 1) } })
    expect((await callMcp(access_token)).status).toBe(401)
  })

  it('applies admin changes immediately', async () => {
    const t = await token()
    expect(await tools(t)).toContain('get_profit_report')
    await prisma.mcpUserAccess.update({ where: { id: user.id }, data: { scopes: ['products:read'] } })
    expect((await tools(t)).sort()).toEqual(['compare_products', 'get_product_details', 'get_product_history', 'get_profile', 'identify_product', 'search_products'])
    await prisma.user.update({ where: { id: user.id }, data: { active: false } })
    expect((await callMcp(t)).status).toBe(401)
  })

  it('never lets a non-admin write, whatever was granted', async () => {
    await prisma.user.update({ where: { id: user.id }, data: { role: 'STAFF' } })
    const names = await tools(await token())
    expect(names).toContain('get_profit_report')
    expect(names.filter((n) => /^(preview|confirm|cancel)_/.test(n))).toEqual([])
  })

  it('asks to reconnect when the user did not tick a permission', async () => {
    const t = await token(['products:read'])
    const res = await callTool(t, 'get_profit_report')
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toMatch(/insufficient_scope.*financial:read/)

    // ChatGPT reads the same challenge inside the tool result.
    const chatgpt = 'https://chatgpt.com/oauth/client.json'
    await prisma.mcpGrant.updateMany({ data: { clientId: chatgpt } })
    const { result } = await rpc(await callTool(t, 'get_profit_report'))
    expect(result.isError).toBe(true)
    expect(result._meta['mcp/www_authenticate'][0]).toContain('insufficient_scope')
  })

  it('stops everything when the integration is disabled', async () => {
    const t = await token()
    await prisma.mcpSettings.update({ where: { id: 'default' }, data: { enabled: false } })
    expect((await callMcp(t)).status).toBe(503)
    expect((await registerApp()).status).toBe(503)
    await prisma.mcpSettings.deleteMany()
    expect((await callMcp(t)).status).toBe(503)
  })

  it('refuses requests from unknown websites', async () => {
    const t = await token()
    expect((await callMcp(t, undefined, { origin: 'https://evil.test' })).status).toBe(403)
    expect((await callMcp(t, undefined, { origin: 'https://claude.ai' })).status).toBe(200)
  })
})
