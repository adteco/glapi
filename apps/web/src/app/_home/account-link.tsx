'use client';

import { useAuth } from '@/lib/auth-compat.client';
import Link from 'next/link';
import styles from './home.module.css';

export function AccountLink() {
  const { isSignedIn } = useAuth();
  return (
    <Link className={styles.primary} href={isSignedIn ? '/dashboard' : '/sign-in'}>
      {isSignedIn ? 'Dashboard' : 'Sign in'}
    </Link>
  );
}
