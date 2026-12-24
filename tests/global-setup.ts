import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

// Transactions need a replica set. The database lives in a temporary folder and is
// deleted at the end; a DATABASE_URL set in the shell is overwritten on purpose.
export default async function setup() {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
  process.env.DATABASE_URL = mongo.getUri('test')
  process.env.MCP_TEST_MONGO = mongo.getUri('')
  process.env.NEXTAUTH_URL = 'http://localhost:3000'
  process.env.NEXTAUTH_SECRET = 'test-only-secret'
  delete process.env.MCP_PUBLIC_URL
  delete process.env.STOCK_API_URL
  return async () => {
    await mongo.stop()
  }
}
