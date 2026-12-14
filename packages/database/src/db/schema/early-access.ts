import { pgTable, timestamp, varchar } from 'drizzle-orm/pg-core';

// Visitors request invitations before they have an organization or account.
export const earlyAccessSignups = pgTable('early_access_signups', {
  email: varchar('email', { length: 254 }).primaryKey(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
});
