import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, ArrowUpRight, ShieldCheck } from 'lucide-react';
import { AccountLink } from './_home/account-link';
import { Audiences } from './_home/audiences';
import { Signup } from './_home/signup';
import styles from './_home/home.module.css';

export const metadata: Metadata = {
  title: 'GLAPI | Public beta',
  description:
    'Request early access to GLAPI, an API-first general ledger for finance teams and developers.',
};

export default function LandingPage() {
  return (
    <div className={styles.home}>
      <main className={styles.panels}>
        <section className={styles.hero} data-testid="hero">
          <div className={styles.brand} data-testid="logo">
            <ShieldCheck size={32} aria-hidden="true" /> GLAPI
          </div>
          <h1>
            GLAPI is now in public&nbsp;beta.{' '}
            <span>Post labor costs and recognize revenue directly from your software.</span>
          </h1>
          <Signup />
        </section>
        <section className={styles.product} aria-label="About GLAPI">
          <nav aria-label="Main" className={styles.nav}>
            <a href={process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.glapi.net'}>
              Docs <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <AccountLink />
          </nav>
          <Audiences />
          <Link href="/product" className={styles.explore}>
            Explore GLAPI <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      </main>
      <footer className={styles.footer}>
        <Link href="/pricing">Pricing</Link>
        <Link href="/contact">Contact</Link>
        <Link href="/security">Security</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/privacy-policy">Privacy</Link>
        <span>© {new Date().getFullYear()} GLAPI</span>
      </footer>
    </div>
  );
}
