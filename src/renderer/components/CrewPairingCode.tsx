import { useCallback, useEffect, useRef, useState } from 'react';
import { RemoteQrCode } from './RemoteQrCode';
import { useAppStore } from '../stores/appStore';
import type { CrewPairedDevice } from '../types';

/**
 * The phone pairing code, wherever the desk already is.
 *
 * The chat card shows it in its QR tab and the Crew dock shows it in its own,
 * because the card's launcher is hidden while that dock is open — the one
 * moment an operator is most likely to be asked for the code. Both render this
 * component, so they cannot drift apart: the barcode, the copyable link and the
 * fallback addresses are the same link the main process built, and the same
 * list Settings reads.
 *
 * The link carries an invite, not the app's launch key. A phone exchanges it
 * once for a credential of its own, so a relaunch leaves the team paired and a
 * photograph of this code stops pairing when its window ends. That is why the
 * panel lists the phones the desk has paired, with a way to revoke one or lock
 * the link for all of them, and why it renews the code rather than leaving a
 * dead barcode on screen.
 */

/** The async clipboard needs a focused document, and a Copy button that does
    nothing when focus went to another window is worse than the legacy path. */
async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the selection path */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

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

export function CrewPairingCode({ size = 168 }: { size?: number }) {
  const outputStatus = useAppStore((s) => s.display.outputStatus);
  const setOutputStatus = useAppStore((s) => s.setOutputStatus);
  /* The https address when the machine made one, because a phone only grants
     its microphone on a secure page, and the http link otherwise. */
  const phoneRemoteUrl = outputStatus.secureRemoteUrl || outputStatus.remoteUrl || '';
  /* The other networks this laptop is on, so a phone that cannot reach the
     address in the code is not left with a code that does nothing. */
  const otherRemoteUrls = (outputStatus.remoteUrls || [])
    .filter((url) => url !== phoneRemoteUrl)
    .slice(0, 2);
  const [copiedUrl, setCopiedUrl] = useState('');
  const [devices, setDevices] = useState<CrewPairedDevice[]>([]);
  const [expiresAt, setExpiresAt] = useState<number | null>(outputStatus.pairExpiresAt ?? null);
  const [now, setNow] = useState(() => Date.now());
  const [lockArmed, setLockArmed] = useState(false);
  const renewing = useRef(false);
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

  useEffect(() => {
    let alive = true;
    window.BSP?.display?.getStatus?.()
      .then((status) => {
        if (!alive || !status) return;
        setOutputStatus(status);
        if (typeof status.pairExpiresAt === 'number') setExpiresAt(status.pairExpiresAt);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [setOutputStatus]);

  /** A new invite, and the links that carry it. */
  const renew = useCallback(async () => {
    if (renewing.current) return;
    renewing.current = true;
    try {
      const res = await window.BSP?.crew?.newInvite?.();
      if (res?.expiresAt) setExpiresAt(res.expiresAt);
      const status = await window.BSP?.display?.getStatus?.();
      if (status) setOutputStatus(status);
      setNow(Date.now());
    } finally {
      renewing.current = false;
    }
  }, [setOutputStatus]);

  /* A code on screen has to pair when it is looked at: once its window is over
     it is replaced instead of sitting there refusing every phone. */
  useEffect(() => {
    if (!expiresAt || expiresAt > now) return;
    void renew();
  }, [expiresAt, now, renew]);

  const minutesLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 60000)) : 0;

  const copyUrl = async (url: string) => {
    if (!url) return;
    if (!(await copyToClipboard(url))) return;
    setCopiedUrl(url);
    /* Cleared only if nothing newer was copied in the meantime, so a second
       press on another row keeps its own confirmation. */
    window.setTimeout(() => setCopiedUrl((current) => (current === url ? '' : current)), 1600);
  };

  const revoke = async (device: CrewPairedDevice) => {
    const res = await window.BSP?.crew?.revokeDevice?.(device.key);
    if (res?.devices) setDevices(res.devices);
  };

  /* Ending every phone's access is not a thing to do on one stray click, so it
     asks twice — the same three-second window the End button uses. */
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
    <div className="crewpair">
      <style>{CREW_PAIR_CSS}</style>
      {phoneRemoteUrl ? (
        <>
          <RemoteQrCode url={phoneRemoteUrl} size={size} />
          <p className="crewpair-hint">
            Scan this with a phone on the same network. It pairs that phone once, and the
            phone stays paired across restarts until it is revoked.
          </p>
          <div className="crewpair-link">
            <input
              type="text"
              readOnly
              value={phoneRemoteUrl}
              aria-label="Phone remote link"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className={copiedUrl === phoneRemoteUrl ? 'on' : ''}
              onClick={() => void copyUrl(phoneRemoteUrl)}
              aria-label={copiedUrl === phoneRemoteUrl ? 'Link copied' : 'Copy the phone remote link'}
            >
              {copiedUrl === phoneRemoteUrl ? 'Copied' : 'Copy'}
            </button>
          </div>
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
          {!outputStatus.secureRemoteUrl && (
            <p className="crewpair-warn">
              The secure link a phone needs for voice notes could not be made on this machine
              {outputStatus.secureError ? `: ${outputStatus.secureError}` : ''}. Everything else works over this one.
            </p>
          )}
          {otherRemoteUrls.length > 0 && (
            <div className="crewpair-alt">
              <p className="crewpair-hint">Or use the address for the phone&rsquo;s network:</p>
              {otherRemoteUrls.map((url) => (
                <div key={url} className="crewpair-altrow">
                  <span title={url}>{url}</span>
                  <button
                    type="button"
                    className={copiedUrl === url ? 'on' : ''}
                    onClick={() => void copyUrl(url)}
                    aria-label={copiedUrl === url ? 'Link copied' : `Copy ${url}`}
                  >
                    {copiedUrl === url ? 'Copied' : 'Copy'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="crewpair-empty">
          The output server is not running, so there is no code to show. Check the port in Settings, then reopen this.
        </p>
      )}

      {/* Who holds a key, so the answer to "who is on this?" is on the same
          panel as the code rather than in a log. */}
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
            No phone has paired yet. One that scans the code above appears here, and stays paired
            after the app restarts.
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

/* The panel's own stylesheet, kept here so the card and the dock draw it the
   same way. Colours are the app's tokens rather than the card's chat palette,
   because the dock has no chat palette to inherit. */
const CREW_PAIR_CSS = `
.crewpair{
  flex:1;min-height:0;overflow-y:auto;padding:14px 12px 12px;
  display:flex;flex-direction:column;align-items:center;gap:9px;text-align:center;
}
.crewpair svg{flex:none}
.crewpair-hint{margin:0;max-width:300px;font-size:11.5px;line-height:1.55;color:var(--text-dim,#8e8686)}
.crewpair-link{display:flex;align-items:center;gap:6px;width:100%}
.crewpair-link input{
  flex:1;min-width:0;padding:7px 9px;
  background:var(--bg-primary,#141212);border:1px solid var(--border-primary,#2a2626);border-radius:8px;
  color:var(--text-secondary,#cfc8c8);font-family:var(--mono,ui-monospace,monospace);font-size:10.5px;
  outline:none;
}
.crewpair-link input:focus{border-color:var(--accent,#FF5500)}
.crewpair-link button{
  height:30px;padding:0 13px;flex:0 0 auto;
  border:1px solid var(--border-primary,#2a2626);border-radius:8px;
  background:var(--bg-secondary,#1c1919);color:var(--text-primary,#eee);
  font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;
}
.crewpair-link button.on{background:var(--accent,#FF5500);border-color:var(--accent,#FF5500);color:#1a0f0a}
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
.crewpair-warn{margin:0;max-width:300px;font-size:10.5px;line-height:1.5;color:var(--tally-fault,#FFB4B4)}
.crewpair-alt{display:flex;flex-direction:column;gap:5px;width:100%;padding-top:2px}
.crewpair-altrow{display:flex;align-items:center;gap:6px}
.crewpair-altrow span{
  flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--text-secondary,#cfc8c8);font-family:var(--mono,ui-monospace,monospace);
  font-size:10.5px;text-align:left;
}
.crewpair-altrow button{
  height:24px;padding:0 9px;flex:0 0 auto;
  border:1px solid var(--border-primary,#2a2626);border-radius:7px;
  background:var(--bg-secondary,#1c1919);color:var(--text-secondary,#cfc8c8);
  font-family:inherit;font-size:10.5px;font-weight:600;cursor:pointer;
}
.crewpair-altrow button:hover{color:var(--text-primary,#eee)}
.crewpair-altrow button.on{background:var(--accent,#FF5500);border-color:var(--accent,#FF5500);color:#1a0f0a}
.crewpair-empty{margin:auto;padding:16px;text-align:center;font-size:11.5px;line-height:1.6;color:var(--text-dim,#8e8686)}
.crewpair-devices{
  width:100%;margin-top:4px;padding-top:9px;border-top:1px solid var(--border-primary,#2a2626);
  display:flex;flex-direction:column;gap:6px;text-align:left;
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
