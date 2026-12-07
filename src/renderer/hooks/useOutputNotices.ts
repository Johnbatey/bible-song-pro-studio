/* =========================================================================
   useOutputNotices — the desk's word on an output that lost its monitor
   -------------------------------------------------------------------------
   The projector and the stage screen both follow their cable (see
   createCableFollower in src/electron/main.cjs), so an unplug can take one of
   them off the screens and put it back with nobody touching the app. That is
   the right behaviour and a bad surprise: the only other sign is a dark
   projector, which the room notices before the desk does.

   The main process reports what happened; the wording lives here, next to the
   rest of the operator's copy.
   ========================================================================= */
import { useEffect } from 'react';
import { useAppStore } from '../stores/appStore';

const OUTPUT_NAME = { audience: 'Audience output', stage: 'Stage display' } as const;

export function useOutputNotices() {
  useEffect(() => {
    const off = window.BSP?.outputs?.onNotice?.((notice) => {
      if (!notice) return;
      const output = OUTPUT_NAME[notice.target] || OUTPUT_NAME.audience;
      const back = notice.state === 'restored';
      useAppStore.getState().notify({
        /* One notice per output and state: a service that loses the cable twice
           replaces the earlier warning rather than stacking duplicates. */
        id: `output-${notice.target}-${notice.state}`,
        text: back
          ? `${output} is back on ${notice.display}.`
          : `${output} suspended — ${notice.display} was disconnected. It returns when the monitor does.`,
        type: back ? 'info' : 'warning',
        duration: back ? 4 : 8,
        animation: 'slideDown',
      });
    });
    return () => off?.();
  }, []);
}
