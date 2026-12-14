'use client';

import { Pause, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import styles from './home.module.css';

const workflows = [
  'post labor costs',
  'bill projects',
  'create invoices',
  'track expenses',
  'record payments',
  'track time',
];

export function Workflows() {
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
      setFirst((index) => (index + 1) % workflows.length);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [paused, hovered]);

  return (
    <div className={styles.workflows}>
      <h2>Use the API to</h2>
      <ul onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        {workflows.map((_, offset) => {
          const label = workflows[(first + offset) % workflows.length];
          return <li key={label}>{label}</li>;
        })}
      </ul>
      <button
        type="button"
        aria-label={paused ? 'Play workflow rotation' : 'Pause workflow rotation'}
        onClick={() => setPaused(!paused)}
        className={styles.pause}
      >
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </button>
    </div>
  );
}
