// Shared Prisma client for pipeline scripts (MySQL via the MariaDB driver adapter).
import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { PrismaClient } from '../api/generated/prisma/client.ts'

import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// .env is optional: in Docker the settings come from the environment (docker-compose.yml).
if (existsSync('.env')) process.loadEnvFile()
export const env = (k: string, d?: string) => process.env[k] ?? d ?? (() => { throw new Error(`${k} missing in .env`) })()
const url = env('DATABASE_URL').replace(/^mysql:/, 'mariadb:')
/** True when this module was started directly (npm run ...), not imported by the API. */
export const isMain = (moduleUrl: string) => !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(moduleUrl)
/** Run a pipeline step from the command line: print its summary, then disconnect. */
export const cli = (step: () => Promise<string>) =>
  step().then(console.log).catch(e => { console.error(e); process.exitCode = 1 }).finally(() => prisma.$disconnect())
// PRISMA_LOG=query prints every SQL statement Prisma sends (for query tuning).
export const prisma = new PrismaClient({
  adapter: new PrismaMariaDb(url + (url.includes('?') ? '&' : '?') + 'allowPublicKeyRetrieval=true'),
  log: process.env.PRISMA_LOG === 'query' ? ['query'] : [],
})
