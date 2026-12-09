import type { CSSProperties } from 'react';
import { closeMatchAge, type CloseMatch } from '../services/close-match-history';

/*
 * Close Match has two parts: the verses the current window ranked second, and
 * the ones that used to be best. This is the second part. A row stays until
 * the cap pushes it out, so a verse that almost disappeared is one click away
 * for as long as it matters.
 */

type Props = {
  rows: CloseMatch[];
  /** Read once a second by the panel, so the age on each row moves. */
  now: number;
  onPick: (row: CloseMatch) => void;
};

export function CloseMatchHistory({ rows, now, onPick }: Props) {
  if (!rows.length) return null;
  return (
    <div style={styles.wrap} data-testid="close-match-history">
      <div style={styles.heading}>Seen earlier</div>
      {rows.map((row) => (
        <button
          key={row.reference}
          type="button"
          style={styles.row}
          onClick={() => onPick(row)}
          title={`Open ${row.reference}`}
          data-testid={`close-match-${row.reference}`}
        >
          <div style={styles.topRow}>
            <strong style={styles.reference}>{row.reference}</strong>
            <span style={styles.meta}>
              {row.score != null && <span style={styles.score}>{Math.round(row.score * 100)}%</span>}
              <span style={styles.age}>{closeMatchAge(row.seenAt, now)}</span>
              <span style={styles.version}>{row.version}</span>
            </span>
          </div>
          <span style={styles.text}>{row.text}</span>
        </button>
      ))}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 8 },
  heading: {
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: 'var(--text-dim)',
    padding: '2px 2px 0',
  },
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
