import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import {
  CLOSE_MATCH_CAP,
  closeMatchAge,
  closeMatchColumnCount,
  handoffOnReplacement,
  rememberCloseMatch,
  type BestSlot,
  type CloseMatch,
} from '../../src/renderer/services/close-match-history';
import { CloseMatchHistory } from '../../src/renderer/components/CloseMatchHistory';
import { MatchRow } from '../../src/renderer/components/MatchRow';

/*
 * When a paraphrase loses the best slot the next one takes its place, and
 * without a memory the first verse is gone. These are the rules that put it in
 * Close Match instead: hand one over on a replacement, newest first, one row
 * per verse, a fixed cap, and a click that still opens the verse.
 */

const slot = (reference: string, over: Partial<BestSlot> = {}): BestSlot => ({
  reference,
  book: reference.split(' ')[0],
  chapter: Number(reference.split(' ')[1]?.split(':')[0] || 1),
  verse: Number(reference.split(':')[1] || 1),
  text: `${reference} text`,
  version: 'KJV',
  score: 0.74,
  mode: 'semantic',
  at: 1_000,
  ...over,
});

const row = (reference: string, over: Partial<CloseMatch> = {}): CloseMatch => ({
  reference,
  book: reference.split(' ')[0],
  chapter: Number(reference.split(' ')[1]?.split(':')[0] || 1),
  verse: Number(reference.split(':')[1] || 1),
  text: `${reference} text`,
  version: 'KJV',
  score: 0.74,
  mode: 'semantic',
  seenAt: 1_000,
  ...over,
});

describe('Close Match history', () => {
  it('moves the outgoing best match in when a new one takes the slot', () => {
    const handoff = handoffOnReplacement(slot('Psalms 23:1', { score: 0.71 }), 'John 3:16');
    expect(handoff?.reference).toBe('Psalms 23:1');
    expect(handoff?.score).toBe(0.71);
    expect(handoff?.mode).toBe('semantic');
    expect(handoff?.seenAt).toBe(1_000);
    expect(rememberCloseMatch([], handoff!)).toEqual([handoff]);
  });

  it('keeps both when two replacements follow each other', () => {
    let list: CloseMatch[] = [];
    const first = handoffOnReplacement(slot('Psalms 23:1'), 'John 3:16');
    if (first) list = rememberCloseMatch(list, first);
    const second = handoffOnReplacement(slot('John 3:16', { at: 2_000 }), 'Romans 8:28');
    if (second) list = rememberCloseMatch(list, second);
    /* Newest first, and the paraphrase that started it is still there. */
    expect(list.map((entry) => entry.reference)).toEqual(['John 3:16', 'Psalms 23:1']);
  });

  it('does not duplicate the same verse, it bumps the existing row', () => {
    let list = rememberCloseMatch([], row('Psalms 23:1', { score: 0.6, seenAt: 1_000 }));
    list = rememberCloseMatch(list, row('Psalms 23:1', { score: 0.82, seenAt: 5_000 }));
    expect(list).toHaveLength(1);
    expect(list[0].score).toBe(0.82);
    expect(list[0].seenAt).toBe(5_000);
  });

  it('drops the oldest row when the cap is reached', () => {
    let list: CloseMatch[] = [];
    for (let index = 0; index < CLOSE_MATCH_CAP + 2; index += 1) {
      list = rememberCloseMatch(list, row(`Psalms 23:${index + 1}`, { seenAt: 1_000 + index }));
    }
    expect(list).toHaveLength(CLOSE_MATCH_CAP);
    expect(list[0].reference).toBe(`Psalms 23:${CLOSE_MATCH_CAP + 2}`);
    expect(list.some((entry) => entry.reference === 'Psalms 23:1')).toBe(false);
  });

  it('keeps the list through a window where nothing was detected', () => {
    const list = rememberCloseMatch([], row('Psalms 23:1'));
    /* Nothing detected: the best slot did not change hands, so nothing is
       handed over and nothing is dropped. */
    expect(handoffOnReplacement(slot('Psalms 23:1'), null)).toBeNull();
    expect(handoffOnReplacement(slot('Psalms 23:1'), 'Psalms 23:1')).toBeNull();
    expect(list).toHaveLength(1);
    expect(list[0].reference).toBe('Psalms 23:1');
  });

  it('counts every row the column shows, and not the best match', () => {
    /* Three verses seen earlier and six detections: the best match has its own
       panel, so the column holds three plus five. */
    expect(closeMatchColumnCount(3, 6)).toBe(8);
    expect(closeMatchColumnCount(0, 1)).toBe(0);
    expect(closeMatchColumnCount(2, 0)).toBe(2);
  });

  it('says how long ago a row was seen', () => {
    expect(closeMatchAge(1_000, 1_500)).toBe('just now');
    expect(closeMatchAge(1_000, 13_000)).toBe('12 s ago');
    expect(closeMatchAge(1_000, 121_000)).toBe('2 min ago');
  });
});

describe('the Close Match list on screen', () => {
  it('shows the score and the age on each row', () => {
    vi.useFakeTimers();
    vi.setSystemTime(13_000);
    render(<CloseMatchHistory rows={[row('Psalms 23:1', { score: 0.71, seenAt: 1_000 })]} onPick={() => {}} />);
    expect(screen.getByText('Psalms 23:1')).toBeTruthy();
    expect(screen.getByText('71%')).toBeTruthy();
    expect(screen.getByText('12 s ago')).toBeTruthy();
    vi.useRealTimers();
  });

  it('moves the age on the tick without redrawing the list around it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    /* The panel is the thing that must not redraw: this stands in for it, and
       counts its own renders. */
    let panelRenders = 0;
    function Panel() {
      panelRenders += 1;
      return <CloseMatchHistory rows={[row('Psalms 23:1', { seenAt: 1_000 })]} onPick={() => {}} />;
    }
    render(<Panel />);
    const before = panelRenders;
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByText('5 s ago')).toBeTruthy();
    expect(panelRenders).toBe(before);
    vi.useRealTimers();
  });

  it('draws a current candidate the same way as a row seen earlier', () => {
    const onPick = vi.fn();
    render(
      <MatchRow
        reference="Psalms 23:1"
        text="The LORD is my shepherd; I shall not want."
        score={0.88}
        version="KJV"
        onPick={onPick}
        testId="candidate-Psalms 23:1"
      />,
    );
    expect(screen.getByText('Psalms 23:1')).toBeTruthy();
    expect(screen.getByText('88%')).toBeTruthy();
    expect(screen.getByText('KJV')).toBeTruthy();
    expect(screen.getByText('The LORD is my shepherd; I shall not want.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('candidate-Psalms 23:1'));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('still opens the verse when a row is clicked', () => {
    const onPick = vi.fn();
    const picked = row('Psalms 23:1', { score: 0.71 });
    render(<CloseMatchHistory rows={[picked]} onPick={onPick} />);
    fireEvent.click(screen.getByTestId('close-match-Psalms 23:1'));
    expect(onPick).toHaveBeenCalledTimes(1);
    /* The row carries the verse the panel sends to the wall: same book, same
       chapter, same verse, same reference as the row shows. */
    expect(onPick.mock.calls[0][0]).toMatchObject({
      reference: 'Psalms 23:1',
      book: 'Psalms',
      chapter: 23,
      verse: 1,
      text: 'Psalms 23:1 text',
    });
  });
});
