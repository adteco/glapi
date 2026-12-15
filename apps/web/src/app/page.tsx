import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowDown, ArrowRight, ArrowUpRight, Github, ShieldCheck } from 'lucide-react';
import { AccountLink } from './_home/account-link';
import { Workflows } from './_home/workflows';
import { Signup } from './_home/signup';
import styles from './_home/home.module.css';

export const metadata: Metadata = {
  title: 'GLAPI | Public beta',
  description:
    'GLAPI is an API-first general ledger designed for the AI era. Read why we built it and request an invitation to the public beta.',
};

export default function LandingPage() {
  return (
    <div className={styles.home}>
      <main>
        <div className={styles.panels}>
          <section className={styles.hero} data-testid="hero">
            <div className={styles.brand} data-testid="logo">
              <ShieldCheck size={32} aria-hidden="true" /> GLAPI
            </div>
            <h1>
              GLAPI is now in public&nbsp;beta.{' '}
              <span>
                A hyperfast, <span className={styles.noBreak}>API-first</span> general ledger
                designed for the AI&nbsp;era.
              </span>
            </h1>
            <div className={styles.actions}>
              <a href="#vision" className={styles.primary}>
                Read our vision and why we built this <ArrowDown size={16} aria-hidden="true" />
              </a>
              <a href="https://github.com/adteco/glapi" className={styles.source}>
                <Github size={18} aria-hidden="true" />
                Open source on GitHub <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
          </section>
          <section className={styles.product} aria-label="About GLAPI">
            <nav aria-label="Main" className={styles.nav}>
              <a href={process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.glapi.net'}>
                Docs <ArrowUpRight size={15} aria-hidden="true" />
              </a>
              <AccountLink />
            </nav>
            <Workflows />
            <div className={styles.actions}>
              <Link href="/product" className={styles.explore}>
                Explore GLAPI <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <a href="#early-access" className={styles.primary}>
                Request access
              </a>
            </div>
          </section>
        </div>

        <section id="vision" aria-labelledby="vision-title" className={styles.vision}>
          <h2 id="vision-title">Why we built GLAPI</h2>
          <div className={styles.story}>
            <p>
              After 18 years of customizing accounting systems, we realized that most of our
              customizations belonged outside the ledger.
            </p>
            <p>
              Every system promised we could customize almost anything. The catch was that our code
              had to run within the system’s computing limits. We wanted to choose where our code
              ran and how much computing power to give it.
            </p>
            <p>
              Take a vendor bill. An AI model can read the invoice, match it to a purchase order,
              and flag a price difference for review. The finance team decides what to approve. The
              ledger records the approved entry.
            </p>
            <p>
              We built GLAPI so developers can run AI outside the ledger and scale it on their own
              infrastructure. Our job is to make the ledger fast enough to keep up, even when every
              bill for the month lands on the same day.
            </p>
            <div id="early-access" className={styles.access}>
              <Signup />
            </div>
          </div>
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
