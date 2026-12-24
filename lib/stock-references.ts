// Prefixes of StockMovement.reference for movements this app creates itself. Any other
// reference is an ElectroDarna order received by /api/public/stock-holds.
export const PURCHASE_REFERENCE = 'purchase:'
export const CREDIT_REFERENCE = 'credit:'

export function isExternalOrder(reference: string | null): boolean {
  return reference !== null && !reference.startsWith(PURCHASE_REFERENCE) && !reference.startsWith(CREDIT_REFERENCE)
}
