import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-handler'
import { clientIp } from '@/lib/mcp/audit'
import { getSoldPrices, loadProducts } from '@/lib/mcp/catalog'
import { searchProducts } from '@/lib/mcp/search'
import { ApiError } from '@/lib/permissions'
import { ACCESS_COOKIE, hasAccess } from '@/lib/product-page-code'
import { hitRateLimit } from '@/lib/rate-limit'

// Table of the /product page, for devices where the shop's code was typed. GET ?q= filters it; without q, every product by name.
// Only the fields below leave the server. Never sales or customers.
// `purchasePrice` is null when none was entered.
// `price` is the last cash price the product was sold at (the app has no list price), or null.
export const GET = apiHandler(async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 80)
  if (await hitRateLimit('public-products', clientIp(request) ?? 'unknown', 60, 60)) throw new ApiError(429, 'Too many requests')

  if (!(await hasAccess(request.cookies.get(ACCESS_COOKIE)?.value))) throw new ApiError(401, 'Code required')

  const all = await loadProducts()
  const found = q ? searchProducts(all, q).map((h) => h.product) : all
  const prices = await getSoldPrices(found.map((p) => p.id))
  return NextResponse.json({
    products: found.map((p) => ({
      name: p.name,
      brand: p.brand,
      sku: p.sku,
      imageUrl: p.imageUrl,
      purchasePrice: p.basePrice > 0 ? p.basePrice : null,
      price: prices.get(p.id)?.[0]?.price ?? null,
      stores: p.quantity,
      warehouse: p.warehouseQuantity,
    })),
  })
})
