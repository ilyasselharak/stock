import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { apiHandler } from '@/lib/api-handler'
import { requireLiveAdmin } from '@/lib/mcp/admin'
import { baseUrl, getSettings, mcpUrl, resourceMetadataUrl } from '@/lib/mcp/config'

type Check = { key: string; ok: boolean; detail?: string }

// Reaches the server the way ChatGPT does: through its public address, without a token.
export const POST = apiHandler(async function POST() {
  await requireLiveAdmin()
  const get = (url: string, init?: RequestInit) => fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(8000), ...init })
  const run = async (key: string, fn: () => Promise<string | void>): Promise<Check> => {
    try {
      return { key, ok: true, detail: (await fn()) || undefined }
    } catch (err) {
      return { key, ok: false, detail: err instanceof Error ? err.message.slice(0, 200) : 'Error' }
    }
  }
  const expect = (ok: boolean, message: string) => {
    if (!ok) throw new Error(message)
  }
  const checks = await Promise.all([
    run('enabled', async () => expect((await getSettings()).enabled, 'MCP est désactivé')),
    run('https', async () => {
      expect(baseUrl().startsWith('https://'), `${baseUrl()} : ChatGPT exige une adresse HTTPS publique`)
    }),
    // Confirmations need transactions, which need a replica set (always the case on Atlas).
    run('database', async () => {
      await prisma.$transaction((tx) => tx.mcpSettings.findFirst())
    }),
    run('resource', async () => {
      const res = await get(resourceMetadataUrl())
      expect(res.status === 200 && (await res.json()).resource === mcpUrl(), `HTTP ${res.status}`)
    }),
    run('oauth', async () => {
      const res = await get(`${baseUrl()}/.well-known/oauth-authorization-server`)
      expect(res.status === 200 && (await res.json()).issuer === baseUrl(), `HTTP ${res.status}`)
    }),
    run('endpoint', async () => {
      const res = await get(mcpUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      expect(res.status === 401 && Boolean(res.headers.get('www-authenticate')), `HTTP ${res.status} au lieu de 401`)
    }),
  ])
  return NextResponse.json({ ok: checks.every((c) => c.ok), checks })
})
