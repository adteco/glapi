'use client';

import { Pause, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import styles from './home.module.css';

const audiences = ['finance teams', 'developers', 'controllers', 'accountants', 'founders', 'CFOs'];

export function Audiences() {
  const [first, setFirst] = useState(0);
  const [paused, setPaused] = useState(true);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setPaused(motion.matches);
    sync();
    motion.addEventListener('change', sync);
    return () => motion.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (paused || hovered) return;
    const timer = window.setInterval(() => {
      setFirst((index) => (index + 1) % audiences.length);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [paused, hovered]);

  return (
    <div className={styles.audiences}>
      <h2>An API-first general ledger for</h2>
      <ul onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        {audiences.map((_, offset) => {
          const label = audiences[(first + offset) % audiences.length];
          return <li key={label}>{label}</li>;
        })}
      </ul>
      <button
        type="button"
        aria-label={paused ? 'Play audience rotation' : 'Pause audience rotation'}
        onClick={() => setPaused(!paused)}
        className={styles.pause}
      >
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </button>
    </div>
  );
}
