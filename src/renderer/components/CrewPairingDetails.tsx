import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../stores/appStore';
import type { CrewPairedDevice } from '../types';

/**
 * The state behind the pairing code: how long the invite on screen still pairs,
 * and which phones hold a credential.
 *
 * The card, the Crew dock and Settings all show the same link, so they all show
 * the same two things about it — one component, rendered wherever the code is,
 * rather than three copies of a countdown that could disagree. The invite is
 * renewed from here, so a code left on a projector overnight is still scannable
 * in the morning, and renewing updates the drawn link too (it arrives with the
 * display status, which this writes back to the store).
 *
 * A phone that is not connected still holds a key, so it is listed: the list is
 * what the desk revokes from, not a live-socket view.
 */

/** How long ago a phone that is not connected was last heard from. */
function lastSeen(at: number) {
  if (!at) return 'not seen yet';
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'seen just now';
  if (minutes < 60) return `seen ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `seen ${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'seen yesterday' : `seen ${days} days ago`;
}

/* Two of these are mounted at once whenever the floating card sits open behind
   Settings, and two renewals racing would mint two invites and leave the drawn
   code pointing at the losing one. One process, one renewal. */
let renewing = false;

export function CrewPairingDetails() {
  const setOutputStatus = useAppStore((s) => s.setOutputStatus);
  const [devices, setDevices] = useState<CrewPairedDevice[]>([]);
  /* The invite's window, as the main process reports it: `crew:paired` on mount
     and the change event after every mint, revoke or lock. It is deliberately
     not read from `display:getStatus` as well — one invite, one carrier, or the
     two copies disagree the moment one of them is refreshed. */
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [lockArmed, setLockArmed] = useState(false);
  const lockTimer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    window.BSP?.crew?.paired?.()
      .then((res) => {
        if (!alive || !res?.ok) return;
        setDevices(res.devices || []);
        setExpiresAt(res.expiresAt ?? null);
      })
      .catch(() => {});
    const off = window.BSP?.crew?.onPairedChanged?.((payload) => {
      if (!alive) return;
      setDevices(payload.devices || []);
      setExpiresAt(payload.expiresAt ?? null);
    });
    return () => {
      alive = false;
      off?.();
      if (lockTimer.current) window.clearTimeout(lockTimer.current);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  /* A new invite, and the link that carries it. The mint announces itself, so
     this window's new expiry arrives with that event; the drawn link is the
     main process's own URL and has to be re-read. */
  const renew = useCallback(async () => {
    if (renewing) return;
    renewing = true;
    try {
      /* Ordered: a status read racing the mint can answer with the invite
         being replaced, and then the drawn code and the live invite differ. */
      await window.BSP?.crew?.newInvite?.();
      const status = await window.BSP?.display?.getStatus?.();
      if (status) setOutputStatus(status);
      setNow(Date.now());
    } finally {
      renewing = false;
    }
  }, [setOutputStatus]);

  /* A code on screen has to pair when it is looked at: once its window is over
     it is replaced instead of sitting there refusing every phone. Timed to the
     window itself rather than noticed on the next countdown tick, which could
     leave the code refusing phones for a quarter of a minute after it lapsed. */
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => void renew(), Math.max(0, expiresAt - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [expiresAt, renew]);

  const minutesLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 60000)) : 0;

  const revoke = async (device: CrewPairedDevice) => {
    const res = await window.BSP?.crew?.revokeDevice?.(device.key);
    if (res?.devices) setDevices(res.devices);
  };

  /* Ending every phone's access is not a thing to do on one stray click, so it
     asks twice — the same pocket of time the End button uses. */
  const lockAll = async () => {
    if (!lockArmed) {
      setLockArmed(true);
      if (lockTimer.current) window.clearTimeout(lockTimer.current);
      lockTimer.current = window.setTimeout(() => setLockArmed(false), 4000);
      return;
    }
    if (lockTimer.current) window.clearTimeout(lockTimer.current);
    setLockArmed(false);
    const res = await window.BSP?.crew?.lock?.();
    if (res?.devices) setDevices(res.devices);
    await renew();
  };

  return (
    <div className="crewpair-details">
      <style>{CREW_PAIR_DETAILS_CSS}</style>
      <div className="crewpair-expiry">
        <span>
          {expiresAt
            ? (minutesLeft > 0
              ? `This code stops pairing in ${minutesLeft} min.`
              : 'Minting a new code…')
            : 'This code pairs for 10 minutes.'}
        </span>
        <button type="button" onClick={() => void renew()} title="Get a new code; paired phones keep their access">
          New code
        </button>
      </div>

      <section className="crewpair-devices">
        <div className="crewpair-devhead">
          <span>Paired phones{devices.length ? ` (${devices.length})` : ''}</span>
          {devices.length > 0 && (
            <button
              type="button"
              className={lockArmed ? 'on' : ''}
              onClick={() => void lockAll()}
              title="Revoke every paired phone and issue a new code"
            >
              {lockArmed ? 'Lock all?' : 'Lock crew link'}
            </button>
          )}
        </div>
        {devices.length === 0 ? (
          <p className="crewpair-hint">
            No phone has paired yet. One that scans the code appears here, and stays paired after
            the app restarts.
          </p>
        ) : (
          <ul className="crewpair-list">
            {devices.map((device) => (
              <li key={device.key}>
                <i className={device.connected ? 'on' : ''} aria-hidden />
                <span className="crewpair-name" title={device.name}>{device.name}</span>
                <span className="crewpair-when">{device.connected ? 'Connected' : lastSeen(device.lastSeenAt)}</span>
                <button
                  type="button"
                  onClick={() => void revoke(device)}
                  aria-label={`Revoke ${device.name}`}
                  title="Forget this phone's key and disconnect it"
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const CREW_PAIR_DETAILS_CSS = `
.crewpair-details{display:flex;flex-direction:column;gap:8px;width:100%;text-align:left}
.crewpair-hint{margin:0;max-width:320px;font-size:11.5px;line-height:1.55;color:var(--text-dim,#8e8686)}
.crewpair-expiry{
  display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;
  font-size:10.5px;color:var(--text-dim,#8e8686);
}
.crewpair-expiry button{
  height:22px;padding:0 9px;flex:0 0 auto;
  border:1px solid var(--border-primary,#2a2626);border-radius:7px;
  background:var(--bg-secondary,#1c1919);color:var(--text-secondary,#cfc8c8);
  font-family:inherit;font-size:10.5px;font-weight:600;cursor:pointer;
}
.crewpair-expiry button:hover{color:var(--text-primary,#eee)}
.crewpair-devices{
  width:100%;padding-top:9px;border-top:1px solid var(--border-primary,#2a2626);
  display:flex;flex-direction:column;gap:6px;
}
.crewpair-devhead{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  font-size:10.5px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;
  color:var(--text-dim,#8e8686);
}
.crewpair-devhead button{
  height:22px;padding:0 9px;flex:0 0 auto;text-transform:none;letter-spacing:0;
  border:1px solid var(--border-primary,#2a2626);border-radius:7px;
  background:var(--bg-secondary,#1c1919);color:var(--text-secondary,#cfc8c8);font-family:inherit;
  font-size:10.5px;font-weight:600;cursor:pointer;
}
.crewpair-devhead button:hover{color:var(--text-primary,#eee)}
.crewpair-devhead button.on{background:var(--tally-fault,#FFB4B4);border-color:var(--tally-fault,#FFB4B4);color:#2a0f0f}
.crewpair-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.crewpair-list li{display:flex;align-items:center;gap:7px}
.crewpair-list li i{
  width:6px;height:6px;flex:none;border-radius:50%;background:var(--text-dim,#8e8686);opacity:.5;
}
.crewpair-list li i.on{background:var(--tally-preview,#9BE8A5);opacity:1}
.crewpair-name{
  flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-size:11.5px;color:var(--text-primary,#eee);
}
.crewpair-when{flex:none;font-size:10.5px;color:var(--text-dim,#8e8686)}
.crewpair-list button{
  height:22px;padding:0 9px;flex:none;
  border:1px solid var(--border-primary,#2a2626);border-radius:7px;
  background:var(--bg-secondary,#1c1919);color:var(--text-secondary,#cfc8c8);
  font-family:inherit;font-size:10.5px;font-weight:600;cursor:pointer;
}
.crewpair-list button:hover{color:var(--tally-fault,#FFB4B4);border-color:var(--tally-fault,#FFB4B4)}
`;
