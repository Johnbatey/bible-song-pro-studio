import { useEffect, useState, type CSSProperties } from 'react';
import { closeMatchAge } from '../services/close-match-history';

/*
 * One verse in Close Match.
 *
 * The column holds two kinds of row: the verses the current window ranked
 * second, and the ones that used to be best. They are the same thing to the
 * operator — a verse to click — so they are the same row: reference and score
 * on one line, the verse under it, one row per line down the column. The verse
 * text gets the width of the column instead of half of it.
 */

type Props = {
  reference: string;
  text: string;
  /** How well the verse matched, 0 to 1. */
  score?: number | null;
  version?: string | null;
  /** When the verse was seen. Only the rows that are history have one. */
  seenAt?: number | null;
  onPick: () => void;
  testId?: string;
};

export function MatchRow({ reference, text, score, version, seenAt, onPick, testId }: Props) {
  return (
    <button
      type="button"
      style={styles.row}
      onClick={onPick}
      title={`Open ${reference}`}
      data-testid={testId}
    >
      <div style={styles.topRow}>
        <strong style={styles.reference}>{reference}</strong>
        <span style={styles.meta}>
          {score != null && <span style={styles.score}>{Math.round(score * 100)}%</span>}
          {seenAt != null && <SeenAgo seenAt={seenAt} />}
          {version && <span style={styles.version}>{version}</span>}
        </span>
      </div>
      <span style={styles.text}>{text}</span>
    </button>
  );
}

/*
 * How long ago the verse was seen, on its own clock.
 *
 * The words "8 s ago" are the only thing on the panel that changes with no
 * speech behind it, so the tick that moves them lives here. The clock is this
 * component's state, not the panel's: a second passing redraws this text and
 * nothing else. Held in the panel, the tick redrew every match row, the best
 * match and both toolbars once a second, which is the stutter the operator saw
 * while paraphrases were arriving.
 */
function SeenAgo({ seenAt }: { seenAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span style={styles.age}>{closeMatchAge(seenAt, now)}</span>;
}

const styles: Record<string, CSSProperties> = {
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    width: '100%',
    textAlign: 'left',
    padding: '7px 9px',
    borderRadius: 8,
    border: '1px solid var(--border-primary)',
    background: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)',
  },
  topRow: { display: 'flex', alignItems: 'center', gap: 6 },
  reference: { fontSize: 12, fontWeight: 650, color: 'var(--text-primary)' },
  meta: { display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto', flexShrink: 0 },
  score: { fontSize: 10, fontWeight: 600, color: 'var(--text-secondary)' },
  age: { fontSize: 10, color: 'var(--text-dim)' },
  version: { fontSize: 9, fontWeight: 700, color: 'var(--text-dim)' },
  text: {
    fontSize: 11,
    lineHeight: 1.35,
    color: 'var(--text-secondary)',
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
};
