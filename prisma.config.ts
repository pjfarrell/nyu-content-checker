// Prisma 7 reads the datasource from here. The schema is introspected from MySQL (db/schema.sql is the
// source of truth); never run Prisma migrations against this database.
import { defineConfig, env } from 'prisma/config'
import { existsSync } from 'node:fs'

// .env is optional: in Docker the settings come from the environment (docker-compose.yml).
if (existsSync('.env')) process.loadEnvFile()

export default defineConfig({
  schema: 'api/prisma/schema.prisma',
  datasource: { url: env('DATABASE_URL') },
})
