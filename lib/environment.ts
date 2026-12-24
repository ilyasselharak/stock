/** Staging: a copy of the app for trials, with its own database. */
export function isStaging(env: Record<string, string | undefined> = process.env): boolean {
  return env.APP_ENV === 'staging' || env.VERCEL_GIT_COMMIT_REF === 'staging'
}

/** Stops a staging deployment that was given another database, such as the production one. */
export function checkDatabase(env: Record<string, string | undefined> = process.env): void {
  if (!isStaging(env)) return
  const name = env.DATABASE_URL?.split('?')[0].split('/')[3] ?? ''
  if (!/staging/i.test(name)) throw new Error('Staging refuses to start: the database name in DATABASE_URL must contain "staging"')
  // The real stock system belongs to production.
  if (env.STOCK_API_URL) throw new Error('Staging refuses to start: remove STOCK_API_URL, staging must not be connected to the real stock system')
}
