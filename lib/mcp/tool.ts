import { z } from 'zod'
import type { Principal } from '@/lib/mcp/oauth'
import type { Scope } from '@/lib/mcp/scopes'

export type ToolContext = { principal: Principal; can: (scope: Scope) => boolean }

export type ToolDef = {
  name: string
  title: string
  description: string
  input: z.ZodObject
  output?: z.ZodObject
  // All of them are required.
  scopes: Scope[]
  // read: changes nothing. draft: saves or cancels a preview. commit: changes stock.
  effect: 'read' | 'draft' | 'commit'
  meta?: Record<string, unknown>
  run: (args: never, ctx: ToolContext) => Promise<object>
}

/** Only there to infer `args` from `input`. */
export function defineTool<I extends z.ZodObject>(
  def: Omit<ToolDef, 'input' | 'run' | 'effect'> & {
    input: I
    effect?: ToolDef['effect']
    run: (args: z.output<I>, ctx: ToolContext) => Promise<object>
  }
): ToolDef {
  return { effect: 'read', ...def } as unknown as ToolDef
}

export const pageArgs = {
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(50).default(20),
}

export const productArgs = {
  productId: z.string().optional().describe('From search_products. Preferred.'),
  query: z.string().trim().max(200).optional().describe('Name, reference or words in any language, when productId is unknown.'),
}

export const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
export const locationArg = z.enum(['STORE', 'WAREHOUSE'])
