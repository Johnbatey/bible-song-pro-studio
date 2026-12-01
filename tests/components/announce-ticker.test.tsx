import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import React from 'react';
import { NoticeStack } from '../../src/renderer/components/NoticeStack';
import { useAppStore } from '../../src/renderer/stores/appStore';

/* A ticker exactly as the Announce panel sends a continuous one: no loop
   count, so it has no expiry and stays up until it is taken down. */
const continuousTicker = {
  id: 'alert-continuous',
  text: 'Welcome to Sunday Service',
  type: 'announcement' as const,
  duration: 0,
  cycles: 0,
  speed: 1,
  direction: 'horizontal' as const,
  animation: 'crawl',
};

const reset = () => act(() => {
  useAppStore.setState({ activeAlert: null, notices: [] });
});

beforeEach(reset);
afterEach(() => {
  // Unmount before resetting the store, or the reset re-renders a component
  // that no longer belongs to a test.
  cleanup();
  reset();
});

/* The row reporting the message on screen is a standing statement, not a
   toast. It used to expire on the four-second fallback and take the message
   off the projector with it, which is why a continuous ticker vanished
   seconds after it appeared. */
describe('on-screen announcement row', () => {
  it('shows the message without a countdown that would take it down', () => {
    act(() => {
      useAppStore.getState().triggerAlert(continuousTicker);
    });
    render(<NoticeStack />);

    expect(screen.getByText('Welcome to Sunday Service')).toBeInTheDocument();
    expect(screen.getByText('On screen')).toBeInTheDocument();
    // The drain line is a toast's clock; a standing row has none.
    expect(document.querySelector('.notice--onscreen .notice__timer')).toBeNull();
  });
});

describe('announce ticker timing', () => {
  /* Only the clocks the alert uses. Faking React's scheduling as well leaves
     its renders queued, which mounts nothing. */
  const useAlertClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('keeps a continuous ticker on air instead of expiring it', () => {
    useAlertClock();
    act(() => {
      useAppStore.getState().triggerAlert(continuousTicker);
    });
    expect(useAppStore.getState().activeAlert?.id).toBe('alert-continuous');

    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(useAppStore.getState().activeAlert?.id).toBe('alert-continuous');
  });

  it('takes a looped ticker down after its last full pass', () => {
    useAlertClock();
    // One pass is 18s at 1x, so two loops is 36s — the animation's own length,
    // not a shorter guess that would cut the second pass off.
    act(() => {
      useAppStore.getState().triggerAlert({ ...continuousTicker, id: 'alert-loops', cycles: 2, duration: 32 });
    });

    act(() => {
      vi.advanceTimersByTime(35000);
    });
    expect(useAppStore.getState().activeAlert?.id).toBe('alert-loops');

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(useAppStore.getState().activeAlert).toBeNull();
  });
});
