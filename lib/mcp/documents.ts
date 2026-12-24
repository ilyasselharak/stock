import { cloudinary } from '@/lib/cloudinary'
import { prisma } from '@/lib/prisma'
import { MAX_REMOTE_FILE_BYTES, isTrustedFileHost } from '@/lib/mcp/config'
import { ToolError } from '@/lib/mcp/errors'
import { sha256 } from '@/lib/mcp/ids'

/** The type is read from the content; the declared type and extension are not trusted. */
export function detectType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' }
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' }
  if (buf.subarray(4, 12).toString('latin1').match(/^ftyp(heic|heix|mif1|msf1)$/)) return { mime: 'image/heic', ext: 'heic' }
  return null
}

/** Stores an original invoice privately: it is only readable through a signed link. */
export async function storeDocument(buf: Buffer, fileName: string, userId: string) {
  const type = detectType(buf)
  if (!type) throw new ToolError('UNSUPPORTED_FILE', 'Only PDF, JPEG, PNG, WebP and HEIC files are accepted.')
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_SECRET) {
    throw new ToolError('STORAGE_NOT_CONFIGURED', 'File storage (Cloudinary) is not configured.')
  }
  const hash = sha256(buf)
  // "raw" keeps the file byte for byte and is not subject to Cloudinary's PDF delivery switch.
  const uploaded = await new Promise<{ public_id: string }>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        { resource_type: 'raw', type: 'authenticated', folder: 'stock-invoices', public_id: `${hash.slice(0, 32)}-${Date.now()}.${type.ext}` },
        (err, res) => (err || !res ? reject(err ?? new Error('upload failed')) : resolve(res))
      )
      .end(buf)
  })
  return prisma.purchaseDocument.create({
    data: {
      publicId: uploaded.public_id,
      resourceType: 'raw',
      format: type.ext,
      mimeType: type.mime,
      fileName: fileName.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || `facture.${type.ext}`,
      size: buf.length,
      sha256: hash,
      userId,
    },
  })
}

/** A link that stops working after a minute. */
export function signedDocumentUrl(publicId: string): string {
  return cloudinary.utils.private_download_url(publicId, '', {
    resource_type: 'raw',
    type: 'authenticated',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    attachment: true,
  })
}

/** Downloads a file ChatGPT attached. Only its own storage hosts, over https, no redirect. */
export async function fetchAttachedFile(downloadUrl: string): Promise<Buffer> {
  let url: URL
  try {
    url = new URL(downloadUrl)
  } catch {
    throw new ToolError('INVALID_FILE', 'Invalid file link.')
  }
  if (url.protocol !== 'https:' || url.port || url.username || !isTrustedFileHost(url.hostname)) {
    throw new ToolError('UNTRUSTED_FILE_HOST', 'Files can only be received from the assistant’s own storage.')
  }
  const res = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20_000) })
  if (!res.ok || !res.body) throw new ToolError('FILE_DOWNLOAD_FAILED', `The file could not be downloaded (HTTP ${res.status}).`)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > MAX_REMOTE_FILE_BYTES) throw new ToolError('FILE_TOO_LARGE', 'The file is larger than 15 MB.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
