import { useEffect, useState } from 'react';
import { RemoteQrCode } from './RemoteQrCode';
import { CrewPairingDetails } from './CrewPairingDetails';
import { useAppStore } from '../stores/appStore';

/**
 * The phone pairing code, wherever the desk already is.
 *
 * The chat card shows it in its QR tab, the Crew dock in its own, and Settings
 * → Output beside its own copy of the link — the card's launcher is hidden
 * while the dock is open, which is the moment an operator is most often asked
 * for the code. Every surface renders this component (or the same details
 * below it), so none of them can drift: the barcode, the copyable link and the
 * fallback addresses are the link the main process built.
 *
 * That link carries an invite, not the app's launch key. A phone exchanges it
 * once for a credential of its own, so a relaunch leaves the team paired and a
 * photograph of this code stops pairing when its window ends — which is why the
 * countdown and the paired-phone list travel with it (CrewPairingDetails).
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

  useEffect(() => {
    let alive = true;
    window.BSP?.display?.getStatus?.()
      .then((status) => { if (alive && status) setOutputStatus(status); })
      .catch(() => {});
    return () => { alive = false; };
  }, [setOutputStatus]);

  const copyUrl = async (url: string) => {
    if (!url) return;
    if (!(await copyToClipboard(url))) return;
    setCopiedUrl(url);
    /* Cleared only if nothing newer was copied in the meantime, so a second
       press on another row keeps its own confirmation. */
    window.setTimeout(() => setCopiedUrl((current) => (current === url ? '' : current)), 1600);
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
      <CrewPairingDetails />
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
`;
