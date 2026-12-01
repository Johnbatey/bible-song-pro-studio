import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import React from 'react';
import { NoticeStack } from '../../src/renderer/components/NoticeStack';
import { ProgramSurface } from '../../src/renderer/components/display/ProgramSurface';
import { programSurfaceFixtures } from '../../src/renderer/components/display/programSurfaceFixtures';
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
    // No surface has measured this message, so a pass is the unmeasured eight
    // seconds and two loops is sixteen.
    act(() => {
      useAppStore.getState().triggerAlert({ ...continuousTicker, id: 'alert-loops', cycles: 2, duration: 0 });
    });

    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(useAppStore.getState().activeAlert?.id).toBe('alert-loops');

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(useAppStore.getState().activeAlert).toBeNull();
  });

  /* A pass is a measured distance, so the surface's number replaces the guess:
     three loops are three real passes, not three eight-second assumptions. */
  it('times a loop count from the pass the surface measured', () => {
    useAlertClock();
    act(() => {
      useAppStore.getState().triggerAlert({ ...continuousTicker, id: 'alert-measured', cycles: 3, duration: 0 });
    });

    act(() => {
      useAppStore.getState().setAlertPassSeconds('alert-measured', 4);
    });
    act(() => {
      vi.advanceTimersByTime(11000);
    });
    expect(useAppStore.getState().activeAlert?.id).toBe('alert-measured');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(useAppStore.getState().activeAlert).toBeNull();
  });
});

/* Take Down is the exit the audience is watching, so it must not be a cut: the
   bar leaves on its own animation and the surface drops it only afterwards. */
describe('take-down exit', () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('holds the bar for its exit before removing it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const base = programSurfaceFixtures[0].state;
    const { container, rerender } = render(
      <ProgramSurface state={{ ...base, activeAlert: { ...continuousTicker, id: 'alert-exit' } }} />
    );
    expect(container.querySelector('.program-alert')).not.toBeNull();

    rerender(<ProgramSurface state={{ ...base, activeAlert: null }} />);
    expect(container.querySelector('.program-alert--leaving')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(container.querySelector('.program-alert')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('.program-alert')).toBeNull();
  });
});
