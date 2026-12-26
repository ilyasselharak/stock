import type { Metadata } from 'next'
import { ProductLookup } from '@/components/product-lookup'

export const metadata: Metadata = {
  title: 'Produits et stock',
  description: 'Prix et stock des produits',
  robots: { index: false, follow: false },
}

// Without login. The products only load on a device where the shop's code was typed.
export default function ProductPage() {
  return <ProductLookup />
}
