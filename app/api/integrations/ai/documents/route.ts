import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { auditAdmin, requireLiveAdmin } from '@/lib/mcp/admin'
import { MAX_UPLOAD_BYTES } from '@/lib/mcp/config'
import { signedDocumentUrl, storeDocument } from '@/lib/mcp/documents'
import { ToolError } from '@/lib/mcp/errors'

type Result = { invoiceId?: string } | null

// Attaches the original file to an invoice, waiting or already recorded.
export const POST = apiHandler(async function POST(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const form = await request.formData()
  const previewId = String(form.get('preview') ?? '')
  const file = form.get('file')
  if (!(file instanceof File) || !file.size) throw new ApiError(400, 'File required')
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(400, 'The file is larger than 4 MB')

  const preview = await prisma.mcpPreview.findUnique({ where: { id: previewId } })
  if (!preview || preview.kind !== 'PURCHASE_INVOICE' || preview.status === 'CANCELLED') throw new ApiError(404, 'Invoice not found')
  if (preview.documentId) throw new ApiError(409, 'This invoice already has a file')

  let documentId: string
  try {
    documentId = (await storeDocument(Buffer.from(await file.arrayBuffer()), file.name, admin.id)).id
  } catch (err) {
    if (err instanceof ToolError) throw new ApiError(400, err.message)
    throw err
  }
  await prisma.mcpPreview.update({ where: { id: previewId }, data: { documentId } })
  // Read again: the invoice may have been confirmed during the upload.
  const invoiceId = ((await prisma.mcpPreview.findUnique({ where: { id: previewId } }))?.result as Result)?.invoiceId
  if (invoiceId) await prisma.purchaseInvoice.updateMany({ where: { id: invoiceId }, data: { documentId } })
  await auditAdmin(admin, 'attach_document', { title: preview.title })
  return NextResponse.json({ ok: true, title: preview.title })
})

// Opens an original file through a link valid for one minute.
export const GET = apiHandler(async function GET(request: NextRequest) {
  await requireLiveAdmin()
  const id = new URL(request.url).searchParams.get('id')
  const doc = id ? await prisma.purchaseDocument.findUnique({ where: { id } }) : null
  if (!doc) throw new ApiError(404, 'File not found')
  return NextResponse.redirect(signedDocumentUrl(doc.publicId))
})
