'use client';

import { ArrowRight, CircleCheck } from 'lucide-react';
import { useActionState, useState } from 'react';
import { requestAccess } from './request-access';
import styles from './home.module.css';

export function Signup() {
  const [state, submit, pending] = useActionState(requestAccess, 'idle');
  const [email, setEmail] = useState('');

  return (
    <div aria-live="polite">
      {state === 'joined' ? (
        <p className={styles.confirmation}>
          <CircleCheck aria-hidden="true" /> You’re on the list. We’ll email you when your
          invitation is ready.
        </p>
      ) : (
        <form action={submit} className="ph-no-capture">
          <label htmlFor="beta-email" className={styles.label}>
            Sign up for early access
          </label>
          <div className={styles.fields}>
            <input
              id="beta-email"
              aria-label="Email for early access"
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@company.com"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              readOnly={pending}
              aria-describedby="beta-help"
              aria-invalid={state === 'invalid'}
            />
            <button className={styles.primary} type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Request an invite'}{' '}
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
          <p id="beta-help" className={styles.help}>
            {state === 'invalid'
              ? 'Enter a valid email address.'
              : state === 'unavailable'
                ? 'We couldn’t save your email. Please try again.'
                : 'We’ll email you when your invitation is ready.'}
          </p>
        </form>
      )}
    </div>
  );
}
