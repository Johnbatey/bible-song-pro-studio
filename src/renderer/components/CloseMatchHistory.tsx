import type { CSSProperties } from 'react';
import { closeMatchAge, type CloseMatch } from '../services/close-match-history';
import { MatchRow } from './MatchRow';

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
        <MatchRow
          key={row.reference}
          reference={row.reference}
          text={row.text}
          score={row.score}
          version={row.version}
          age={closeMatchAge(row.seenAt, now)}
          onPick={() => onPick(row)}
          testId={`close-match-${row.reference}`}
        />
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
};
