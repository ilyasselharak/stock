import type { Scope } from '@/lib/mcp/scopes'

/** An error whose message is safe and useful to show to the assistant. */
export class ToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: Record<string, unknown>
  ) {
    super(message)
  }
}

export class ScopeError extends ToolError {
  constructor(public scopes: Scope[]) {
    super('FORBIDDEN', `This user is not allowed to do this. Missing permission: ${scopes.join(', ')}. An admin can grant it in the app (Intégrations IA).`, {
      missingScopes: scopes,
    })
  }
}
