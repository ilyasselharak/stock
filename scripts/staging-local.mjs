// Runs the app on this computer with its own database, kept in .staging/ between runs.
// Never reads the DATABASE_URL of the shell or of .env.  Usage: yarn staging:local
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

const port = process.env.PORT || '3100'
const dbPath = new URL('../.staging/db', import.meta.url).pathname
mkdirSync(dbPath, { recursive: true })
const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ port: 27117, dbPath }] })

const url = `http://localhost:${port}`
const env = {
  ...process.env,
  APP_ENV: 'staging',
  DATABASE_URL: mongo.getUri('stock_staging'),
  NEXTAUTH_URL: url,
  NEXTAUTH_SECRET: randomBytes(32).toString('hex'),
  // No connection to the real services.
  MCP_PUBLIC_URL: '', STOCK_API_URL: '', STOCK_API_KEY: '', STOCK_SHARE_KEY: '', CRON_SECRET: '',
  CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
}
const run = (command, args) =>
  new Promise((resolve, reject) => {
    child = spawn(command, args, { env, stdio: 'inherit' })
    child.on('exit', (code) => (code === 0 || stopping ? resolve() : reject(new Error(`${args.join(' ')} failed`))))
  })
let child
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true
    child?.kill()
  })
}

try {
  await run('npx', ['prisma', 'db', 'push', '--skip-generate'])
  if (!stopping) await run(process.execPath, ['scripts/staging-seed.mjs'])
  if (!stopping) await run('npx', ['next', 'build'])
  if (!stopping) await run('npx', ['next', 'start', '-p', port])
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  await mongo.stop({ doCleanup: false })
}
