import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-handler'
import { clientIp } from '@/lib/mcp/audit'
import { getSoldPrices, loadProducts } from '@/lib/mcp/catalog'
import { searchProducts } from '@/lib/mcp/search'
import { ApiError } from '@/lib/permissions'
import { hitRateLimit } from '@/lib/rate-limit'

const MAX_RESULTS = 20

// Search of the /product page, open to anyone: GET ?q=
// Only the fields below leave the server. Never the purchase price, sales, or customers.
// `price` is the last cash price the product was sold at (the app has no list price), or null.
export const GET = apiHandler(async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 80)
  if (q.length < 2) throw new ApiError(400, 'q must have at least 2 characters')
  if (await hitRateLimit('public-products', clientIp(request) ?? 'unknown', 60, 60)) throw new ApiError(429, 'Too many requests')

  const hits = searchProducts(await loadProducts(), q)
  const found = hits.slice(0, MAX_RESULTS).map((h) => h.product)
  const prices = await getSoldPrices(found.map((p) => p.id))
  return NextResponse.json({
    products: found.map((p) => ({
      name: p.name,
      brand: p.brand,
      sku: p.sku,
      imageUrl: p.imageUrl,
      price: prices.get(p.id)?.[0]?.price ?? null,
      stores: p.quantity,
      warehouse: p.warehouseQuantity,
    })),
    more: hits.length > found.length,
  })
})
