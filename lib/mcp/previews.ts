import type { McpPreview, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { APPROVAL_PREVIEW_TTL_MS, PREVIEW_TTL_MS, baseUrl, getSettings } from '@/lib/mcp/config'
import { ToolError } from '@/lib/mcp/errors'
import { canonicalJson, randomToken, sha256 } from '@/lib/mcp/ids'
import type { Principal } from '@/lib/mcp/oauth'
import { audit } from '@/lib/mcp/audit'
import { runStockTransaction } from '@/lib/stock-service'

export type PreviewKind = 'PURCHASE_INVOICE' | 'INVOICE_REVERSAL' | 'CREDIT_SALE' | 'CREDIT_PAYMENT' | 'CREDIT_CORRECTION' | 'CREDIT_SCHEDULE' | 'CUSTOMER' | 'PRODUCT' | 'PRODUCT_EDIT' | 'INVENTORY' | 'WAREHOUSE_TRANSFER'

/** Opens the approvals directly, for an admin signed in to the app. */
export const approvalUrl = () => `${baseUrl()}/integrations-ia?tab=approvals`

function hashPayload(kind: string, userId: string, payload: unknown): string {
  return sha256(canonicalJson({ kind, userId, payload }))
}

export async function createPreview(input: {
  kind: PreviewKind
  principal: Principal
  title: string
  payload: object
  summary: object
  documentId?: string | null
}) {
  const settings = await getSettings()
  // Through JSON once, so the hash is computed on exactly what the database returns.
  const payload = JSON.parse(JSON.stringify(input.payload))
  const row = await prisma.mcpPreview.create({
    data: {
      id: randomToken('prv_'),
      kind: input.kind,
      userId: input.principal.user.id,
      clientId: input.principal.clientId,
      title: input.title,
      payload,
      payloadHash: hashPayload(input.kind, input.principal.user.id, payload),
      summary: JSON.parse(JSON.stringify(input.summary)),
      documentId: input.documentId ?? null,
      expiresAt: new Date(Date.now() + (settings.requireDashboardApproval ? APPROVAL_PREVIEW_TTL_MS : PREVIEW_TTL_MS)),
      approvedAt: null,
    },
  })
  return {
    previewId: row.id,
    expiresAt: row.expiresAt.toISOString(),
    requiresDashboardApproval: settings.requireDashboardApproval,
    ...(settings.requireDashboardApproval ? { approvalUrl: approvalUrl() } : {}),
  }
}

/** The caller's own preview. Another user's preview is reported as missing. */
export async function ownPreview(id: string, kinds: PreviewKind[], userId: string, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const row = await db.mcpPreview.findUnique({ where: { id } })
  if (!row || row.userId !== userId || !kinds.includes(row.kind as PreviewKind)) {
    throw new ToolError('PREVIEW_NOT_FOUND', 'No such preview for this user. Create a new preview.')
  }
  return row
}

/**
 * Runs `apply` for a preview exactly once. The status change, the business changes and the
 * audit entry are one transaction: either all of them are saved or none. Confirming the
 * same preview again returns the first result.
 */
export async function confirmPreview(
  id: string,
  kind: PreviewKind,
  principal: Principal,
  action: string,
  apply: (tx: Prisma.TransactionClient, preview: McpPreview) => Promise<object>
): Promise<{ result: Prisma.JsonValue; alreadyProcessed: boolean }> {
  const settings = await getSettings()
  return runStockTransaction(async (tx) => {
    const row = await ownPreview(id, [kind], principal.user.id, tx)
    if (row.status === 'CONFIRMED') return { result: row.result, alreadyProcessed: true }
    if (row.status !== 'PENDING') throw new ToolError('PREVIEW_CANCELLED', 'This preview was cancelled. Create a new preview.')
    if (row.expiresAt < new Date()) throw new ToolError('PREVIEW_EXPIRED', 'This preview has expired. Create a new preview.')
    if (hashPayload(row.kind, row.userId, row.payload) !== row.payloadHash) {
      throw new ToolError('PREVIEW_MODIFIED', 'This preview was modified after it was reviewed. Create a new preview.')
    }
    if (settings.requireDashboardApproval && !row.approvedAt) {
      throw new ToolError('APPROVAL_REQUIRED', 'An admin must first approve this preview in the app: Intégrations IA > Approbations. Then confirm again.', { approvalUrl: approvalUrl() })
    }
    // Written first so that two simultaneous confirmations conflict here.
    const claimed = await tx.mcpPreview.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CONFIRMED' } })
    if (claimed.count !== 1) throw new ToolError('PREVIEW_CANCELLED', 'This preview is no longer pending.')

    const auditId = await audit(
      {
        category: 'TOOL',
        action,
        status: 'OK',
        write: true,
        userId: principal.user.id,
        clientId: principal.clientId,
        clientName: principal.clientName,
        grantId: principal.grantId,
        ip: principal.ip,
        details: { previewId: id, title: row.title, summary: row.summary },
      },
      tx
    )
    const result = JSON.parse(JSON.stringify({ ...(await apply(tx, row)), auditLogId: auditId }))
    await tx.mcpPreview.update({ where: { id }, data: { result } })
    return { result, alreadyProcessed: false }
  })
}

export async function cancelPreview(id: string, kinds: PreviewKind[], userId: string) {
  const row = await ownPreview(id, kinds, userId)
  if (row.status === 'CONFIRMED') throw new ToolError('ALREADY_CONFIRMED', 'This operation was already confirmed and can no longer be cancelled.')
  const done = await prisma.mcpPreview.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED' } })
  if (done.count === 0 && row.status !== 'CANCELLED') throw new ToolError('ALREADY_CONFIRMED', 'This operation was just confirmed.')
  return { previewId: id, status: 'CANCELLED', stockChanged: false }
}
