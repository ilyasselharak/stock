import type { Metadata } from 'next'
import { ProductLookup } from '@/components/product-lookup'

export const metadata: Metadata = {
  title: 'Chercher un produit',
  description: 'Prix et stock des produits',
  robots: { index: false, follow: false },
}

// Open to anyone, without login.
export default function ProductPage() {
  return <ProductLookup />
}
