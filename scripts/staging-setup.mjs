// Prepares the ONLINE staging database: collections, indexes and test data.
// Reads only STAGING_DATABASE_URL from .env.staging, never DATABASE_URL, so a production
// address left in the shell or in .env cannot be used by mistake.  Usage: yarn staging:setup
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { parseEnv } from 'node:util'

const read = (file) => (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {})
const parts = (url) => {
  const [, host, name] = url.match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)\/([^?]*)/) ?? []
  return { host, name }
}
function refuse(message) {
  console.error(`Refused: ${message}`)
  process.exit(1)
}

const { STAGING_DATABASE_URL: url = '', STAGING_ADMIN_PASSWORD: password = '' } = read('.env.staging')
const { host, name } = parts(url)
if (!host) refuse('put STAGING_DATABASE_URL="mongodb+srv://…/stock_staging?retryWrites=true" in the file .env.staging')
if (!/staging/i.test(name)) refuse('the database name in STAGING_DATABASE_URL must contain "staging"')
for (const file of readdirSync('.').filter((f) => f.startsWith('.env') && f !== '.env.staging' && f !== '.env.example')) {
  if (parts(read(file).DATABASE_URL ?? '').host === host) refuse(`this is the same server as DATABASE_URL in ${file}. Create a separate Atlas cluster for staging`)
}

console.log(`Staging database "${name}" on ${host}`)
const env = { ...process.env, DATABASE_URL: url, STAGING_ADMIN_PASSWORD: password }
for (const [command, ...args] of [['npx', 'prisma', 'db', 'push', '--skip-generate'], [process.execPath, 'scripts/staging-seed.mjs']]) {
  if (spawnSync(command, args, { env, stdio: 'inherit' }).status !== 0) process.exit(1)
}
