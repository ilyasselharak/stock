// Runs before each test file, before Prisma is loaded: one database per worker, so test
// files can run in parallel.
const url = new URL(process.env.MCP_TEST_MONGO!)
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Tests only run on the local throwaway database')
url.pathname = `/test_${process.env.VITEST_POOL_ID ?? '0'}`
process.env.DATABASE_URL = url.toString()
