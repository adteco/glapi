'use server';

import { z } from 'zod';

const emailAddress = z.string().trim().max(254).email().toLowerCase();

export type AccessState = 'idle' | 'invalid' | 'unavailable' | 'joined';

export async function requestAccess(_previous: AccessState, form: FormData): Promise<AccessState> {
  const email = emailAddress.safeParse(form.get('email'));
  if (!email.success) return 'invalid';

  try {
    const { db, earlyAccessSignups } = await import('@glapi/database');
    await db.insert(earlyAccessSignups).values({ email: email.data }).onConflictDoNothing();
    return 'joined';
  } catch {
    // Neither the visitor's address nor connection details belong in the logs.
    console.error('Unable to save an early access request');
    return 'unavailable';
  }
}
