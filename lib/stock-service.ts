import { Prisma, type StockLocation, type StockMovementType } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'

type Tx = Prisma.TransactionClient

/**
 * Runs a transaction again when it lost a write conflict to a concurrent one, so that
 * two simultaneous stock changes are applied one after the other.
 */
export async function runStockTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { maxWait: 10_000, timeout: 30_000 })
    } catch (err) {
      if (attempt >= 8 || !isWriteConflict(err)) throw err
      await new Promise((r) => setTimeout(r, Math.random() * Math.min(1500, 30 * 2 ** attempt)))
    }
  }
}

function isWriteConflict(err: unknown): boolean {
  // P2002: a concurrent transaction just created the same document. Running again lets the
  // caller's own "already exists" check report it properly.
  if (err instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(err.code)) return true
  // Conflicts met by raw commands or on commit are not always mapped to P2034.
  return err instanceof Error && /WriteConflict|write conflict|TransientTransactionError/i.test(err.message)
}

export type StockChange = {
  productId: string
  quantity: number
  type: StockMovementType
  // For TRANSFER this is the destination.
  location: StockLocation
  reason?: string | null
  reference?: string | null
  source?: string | null
  userId: string
}

/**
 * Applies one stock movement: IN adds, OUT removes, ADJUSTMENT sets the absolute stock of
 * `location`, TRANSFER moves units to `location` from the other stock. The stock never
 * goes below 0. Must run in a transaction, so the stock checked is the stock changed.
 */
export async function applyStockChange(tx: Tx, change: StockChange) {
  const { productId, quantity, type, location, reason, reference, source, userId } = change
  if (quantity <= 0 && type !== 'ADJUSTMENT') throw new ApiError(400, 'Quantity must be positive')
  if (quantity < 0) throw new ApiError(400, 'Quantity must not be negative')

  const product = await tx.product.findUnique({ where: { id: productId } })
  if (!product) throw new ApiError(404, 'Product not found')

  let store = product.quantity
  let warehouse = product.warehouseQuantity
  const current = location === 'STORE' ? store : warehouse
  let next = current
  if (type === 'IN') next = current + quantity
  else if (type === 'OUT') {
    if (quantity > current) throw new ApiError(400, `Insufficient stock: ${current} left`)
    next = current - quantity
  } else if (type === 'ADJUSTMENT') next = quantity

  if (type === 'TRANSFER') {
    const source = location === 'STORE' ? warehouse : store
    if (quantity > source) throw new ApiError(400, `Insufficient stock: ${source} left`)
    next = current + quantity
    if (location === 'STORE') {
      warehouse -= quantity
      store += quantity
    } else {
      store -= quantity
      warehouse += quantity
    }
  } else if (location === 'STORE') store = next
  else warehouse = next

  const updated = await tx.product.update({
    where: { id: productId },
    data: { quantity: store, warehouseQuantity: warehouse },
  })
  const movement = await tx.stockMovement.create({
    data: {
      productId,
      quantity,
      type,
      location,
      reason,
      ...(reference ? { reference } : {}),
      source: source ?? 'App',
      previousQuantity: current,
      newQuantity: next,
      userId,
    },
  })
  return { before: product, product: updated, movement }
}
