import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ProgramSurface, type ProgramSurfaceState } from '../renderer/components/display/ProgramSurface';
import { installFontFaces } from '../shared/display-fonts';
import './style.css';

function DisplayHost() {
  const [displayState, setDisplayState] = useState<ProgramSurfaceState>({});
  const [scale, setScale] = useState(1);
  const [assetBaseUrl, setAssetBaseUrl] = useState('http://localhost:8942');

  useEffect(() => {
    function updateScale() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const s = Math.min(w / 1920, h / 1080);
      setScale(s);
    }
    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, []);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let mounted = true;

    async function init() {
      const baseUrl = await window.BSP?.media?.baseUrl?.().catch(() => null);
      if (baseUrl && mounted) {
        setAssetBaseUrl(baseUrl);
        installFontFaces(baseUrl);
      }

      const displayApi = window.BSP?.display;
      cleanup = displayApi?.onMessage?.((msg: any) => {
        if (!msg) return;
        // Ignore genlock commands or non-display messages so they don't overwrite presentation state
        if (msg.type && (msg.type.startsWith('genlock:') || msg.type === 'stage:message')) {
          return;
        }
        const next = msg.type === 'display:update' ? msg.state : msg;
        if (next && mounted && (next.scene !== undefined || next.outputMode !== undefined || next.theme !== undefined || next.broadcastScene !== undefined)) {
          setDisplayState(next);
        }
      });

      const initialState = await displayApi?.getState?.().catch(() => null);
      if (mounted && initialState) setDisplayState(initialState);
    }

    init();
    return () => {
      mounted = false;
      cleanup?.();
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'F11' || ((e.key === 'f' || e.key === 'F') && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        window.BSP?.display?.toggleFullScreen?.();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div
      onDoubleClick={() => window.BSP?.display?.toggleFullScreen?.()}
      style={{
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: 1920,
        height: 1080,
        transform: `translate(-50%, -50%) scale(${scale})`,
        transformOrigin: 'center center',
        overflow: 'hidden',
        background: 'transparent',
      }}
    >
      <ProgramSurface
        className="audience-program-surface"
        state={displayState}
        assetBaseUrl={assetBaseUrl}
        isExternalDisplay={true}
        /* The audience window is the room's output, so it is the one surface
           allowed to make a clip audible. Every other copy is muted. */
        audioOwner
      />
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Display root missing');
createRoot(root).render(<DisplayHost />);
