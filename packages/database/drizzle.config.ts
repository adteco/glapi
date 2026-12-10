import type { Config } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { currentSchemaFiles } from './drizzle.schema-files';

// Attempt to load from monorepo root first, then try the package directory
dotenv.config({ path: '../../.env' });
dotenv.config();

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL environment variable is not set. Please check your .env file.');
}

export default {
  // Not a glob: see drizzle.schema-files.ts for the files left out and why.
  schema: currentSchemaFiles(),
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
} satisfies Config;