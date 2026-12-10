import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Block } from './Block';
import { fontWeight } from '../styles/type';
import { CustomDropdown } from './CustomDropdown';
import { StageSettingsPopover } from './StageSettingsPopover';
import { useProgramSurfaceState } from '../hooks/useProgramSurfaceState';
import { useAssetBaseUrl } from '../hooks/useAssetBaseUrl';
import { publishStage, useStageState } from '../services/stage-bus';
import { formatTime, timerSeconds } from '../../stage/stage-state';
import { StageSurface } from '../../stage/StageSurface';
import { getEffectiveLayout, LAYOUTS, LAYOUT_IDS, type StageLayout } from '../../stage/layouts';

import { useLayoutLibrary } from '../../stage/layout-library';
import { isPresetId } from '../../stage/layout-model';
import type { StageTheme } from '../../stage/theme';
import type { StageTimer } from '../../stage/stage-state';
import { useI18n } from '../../i18n/useI18n';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.05;
const STAGE_ASPECT = 16 / 9;
const SAFE_PAD = 76;
const STAGE_LABEL_HEIGHT = 20;

type LayoutId = string;

/** The stage's elapsed timer, ticking, for the operator's own footer. */
function TimerReadout({ timer }: { timer: StageTimer }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timer.running) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [timer.running]);
  return <span style={styles.timerValue}>{formatTime(timerSeconds(timer))}</span>;
}

function clampZoom(v: number) {
  if (!Number.isFinite(v)) return 1;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v));
}

export function StagePanel() {
  const { t } = useI18n();
  /* Whether a stage screen is up — asked for once, then kept current by the
     main process. This deliberately does not read `isExternalDisplayActive`:
     that is the projector, and the lamp on this pill answers for the stage.
     A control that lit when a different output came on was reporting the
     wrong signal, which is the one thing a tally may never do. */
  const [stageOpen, setStageOpen] = useState(false);
  const [stageBusy, setStageBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    window.BSP?.isStageDisplayOpen?.().then((open) => { if (alive) setStageOpen(open); }).catch(() => {});
    const off = window.BSP?.onStageDisplayState?.((open) => setStageOpen(open));
    return () => { alive = false; off?.(); };
  }, []);

  /* Guarded, because opening a BrowserWindow is not instant and a second
     click during the gap would ask for a second stage screen. */
  const toggleStageDisplay = useCallback(async () => {
    if (stageBusy) return;
    setStageBusy(true);
    try {
      if (stageOpen) {
        setStageOpen(false);
        await window.BSP?.closeStageDisplay?.();
      } else {
        setStageOpen(true);
        await window.BSP?.openStageDisplay?.();
      }
    } catch {
      /* The broadcast is the source of truth either way — nothing to repair. */
    } finally {
      setStageBusy(false);
    }
  }, [stageOpen, stageBusy]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; ox: number; oy: number } | null>(null);
  const zoomRef = useRef(1);
  const settleTimer = useRef<number | undefined>(undefined);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);
  const [boxSize, setBoxSize] = useState({ w: 800, h: 450 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);

  /* The stage's state and the live program state, both read from where they
     already live. The preview is the same <StageSurface> the stage window
     renders, driven by the same state — not a picture of it. */
  const stage = useStageState();
  const program = useProgramSurfaceState();
  const assetBaseUrl = useAssetBaseUrl();
  const library = useLayoutLibrary();
  const activeLayout = stage.layout.id as LayoutId;

  /* Presets first, then whatever the operator built in the designer. One list,
     because from the desk they are the same decision — the difference between
     "shipped with the app" and "I made this" belongs in the sublabel, not in
     two separate controls. */
  const PRESET_OPTIONS = useMemo(() => LAYOUT_IDS.map((id) => ({ value: id, label: LAYOUTS[id].name, sublabel: t('stage.preset') })), [t]);
  const layoutOptions = useMemo(() => [
    ...PRESET_OPTIONS,
    ...library.layouts.map((item) => ({ value: item.id, label: item.name, sublabel: t('stage.saved') })),
  ], [PRESET_OPTIONS, library.layouts, t]);

  /* ── box size — measured from the viewport ── */
  const measureBox = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const r = vp.getBoundingClientRect();
    const availW = Math.max(240, r.width - SAFE_PAD);
    const availH = Math.max(160, r.height - SAFE_PAD - STAGE_LABEL_HEIGHT);
    const h = Math.min(availH, availW / STAGE_ASPECT);
    const w = Math.round(h * STAGE_ASPECT);
    setBoxSize((c) => Math.abs(c.w - w) < 1 && Math.abs(c.h - h) < 1 ? c : { w, h: Math.round(h) });
  }, []);

  useLayoutEffect(() => {
    let frame = 0;
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measureBox);
    };
    schedule();
    const vp = viewportRef.current;
    const ro = vp && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (vp && ro) ro.observe(vp);
    return () => { window.cancelAnimationFrame(frame); ro?.disconnect(); };
  }, [measureBox]);

  useLayoutEffect(() => () => window.clearTimeout(settleTimer.current), []);

  const markInteracting = useCallback(() => {
    setIsInteracting(true);
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => setIsInteracting(false), 220);
  }, []);

  const updateZoom = useCallback((next: number) => {
    const z = clampZoom(next);
    zoomRef.current = z;
    markInteracting();
    setZoom((c) => (Math.abs(c - z) < 0.001 ? c : z));
  }, [markInteracting]);

  const setZoomAround = useCallback((next: number, cx?: number, cy?: number) => {
    const vp = viewportRef.current;
    const z = clampZoom(next);
    if (!vp || cx === undefined || cy === undefined) { updateZoom(z); return; }
    const r = vp.getBoundingClientRect();
    const fx = cx - r.left - r.width / 2 - pan.x;
    const fy = cy - r.top - r.height / 2 - pan.y;
    const ratio = z / (zoomRef.current || zoom);
    setPan({ x: pan.x + fx * (1 - ratio), y: pan.y + fy * (1 - ratio) });
    updateZoom(z);
  }, [pan, updateZoom, zoom]);

  const fitStage = useCallback(() => {
    measureBox();
    updateZoom(1);
    setPan((c) => c.x === 0 && c.y === 0 ? c : { x: 0, y: 0 });
  }, [measureBox, updateZoom]);

  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest('button,input,select')) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.altKey) {
        setZoomAround(zoomRef.current + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP), e.clientX, e.clientY);
        return;
      }
      markInteracting();
      setPan((c) => ({ x: c.x - e.deltaX, y: c.y - e.deltaY }));
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [setZoomAround, markInteracting]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button,input,select')) return;
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, ox: pan.x, oy: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsPanning(true);
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    markInteracting();
    setPan({ x: d.ox + e.clientX - d.startX, y: d.oy + e.clientY - d.startY });
  }
  function finishPan(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === e.pointerId) { dragRef.current = null; setIsPanning(false); }
  }

  /* Operator controls publish a message rather than setting local state: the
     stage windows have to receive the same one, and the preview below is
     rendered from the result of applying it. */
  /* A preset or saved layout travels with its effective configuration so any
     window or stage display receives customized zone tweaks and colors immediately. */
  const applyLayout = useCallback((id: LayoutId) => {
    const effective = getEffectiveLayout(id, library.layouts);
    if (effective) {
      publishStage({
        layout: id,
        customLayout: {
          id: effective.id,
          name: effective.name,
          bgColor: effective.bgColor,
          zones: effective.zones,
          theme: effective.theme,
        },
      });
    }
    void library.setActive(id);
  }, [library]);

  const applyTheme = useCallback(
    (themePatch: Partial<StageTheme>, layoutPatch?: Partial<StageLayout>) => {
      const payload: Record<string, unknown> = { theme: themePatch };
      if (layoutPatch) {
        payload.customLayout = {
          id: layoutPatch.id || stage.layout.id,
          name: layoutPatch.name || stage.layout.name,
          bgColor: layoutPatch.bgColor || themePatch.background || stage.layout.bgColor,
          zones: layoutPatch.zones || stage.layout.zones,
          theme: layoutPatch.theme,
        };
        if (themePatch.background) {
          payload.backgroundColor = themePatch.background;
        }
      }
      publishStage(payload);
    },
    [stage.layout],
  );

  const timerCommand = useCallback(
    (command: 'start' | 'stop' | 'reset') => publishStage({ kind: 'timer-command', command, atMs: Date.now() }),
    [],
  );

  /* The surface is authored against a 1920x1080 stage and scaled into the box,
     so the preview is geometrically the stage rather than a reflow of it. */
  const outputScale = boxSize.w / 1920;
  const zoomLabel = `${Math.round(zoom * 100)}%`;

  return (
    <Block
      className="stage-panel-dock"
      title={t('stage.title')}
      subtitle={t('stage.subtitle')}
      flush
      bodyStyle={{ display: 'flex', overflow: 'hidden' }}
      footer={(
        <div style={styles.footerGrid}>
          {/* Left: the STAGE lamp, which is also the switch.
              Orange when a stage screen is up — the brand's one rule is that
              if it is orange it is on a screen — and Hold grey when there is
              none, the same pairing the status bar uses for the projector.
              Green is not the off state: in this app green means cued, and a
              stage that is not up is not cued, it is standby. */}
          <div style={styles.footerLeft}>
            <button
              type="button"
              onClick={toggleStageDisplay}
              aria-pressed={stageOpen}
              title={stageOpen ? t('stage.close') : t('stage.open')}
              style={{
                ...styles.stagePill,
                background: stageOpen ? 'rgba(255,85,0,0.15)' : 'var(--chrome-control)',
                borderColor: stageOpen ? 'rgba(255,85,0,0.45)' : 'var(--block-line)',
                cursor: stageBusy ? 'progress' : 'pointer',
                opacity: stageBusy ? 0.7 : 1,
              }}
            >
              <span style={{
                ...styles.pillDot,
                background: stageOpen ? 'var(--tally-program)' : 'var(--tally-hold)',
                boxShadow: stageOpen ? '0 0 6px rgba(255,85,0,0.8)' : 'none',
              }} />
              STAGE
            </button>

            {/* The stage's service timer. The zone has always been on the
                default layout; until now nothing in the app could start it. */}
            <div style={styles.divider} />
            <TimerReadout timer={stage.timer} />
            <button
              style={styles.iconBtn}
              onClick={() => timerCommand(stage.timer.running ? 'stop' : 'start')}
              title={stage.timer.running ? t('stage.timerPause') : t('stage.timerStart')}
            >
              {stage.timer.running ? '❙❙' : '▶'}
            </button>
            <button style={styles.iconBtn} onClick={() => timerCommand('reset')} title={t('stage.timerReset')}>↺</button>
          </div>

          {/* Centre: view scale controls */}
          <div style={styles.footerCentre}>
            <div className="zoombar-pill">
              <input
                type="range" min={ZOOM_MIN} max={ZOOM_MAX} step={0.01} value={zoom}
                onChange={(e) => setZoomAround(Number(e.currentTarget.value))}
                onDoubleClick={() => setZoomAround(1)}
                title={`${t('stage.zoomScale')} (Double-click to reset to 100%)`}
              />
              <span className="zoombar-val">{zoomLabel}</span>
              <div className="zoombar-divider" />
              <button
                type="button"
                className="zoombar-fit"
                data-active={zoom === 1 || undefined}
                onClick={fitStage}
                title={t('stage.fit')}
              >
                Fit
              </button>
            </div>
          </div>

          {/* Right: layout dropdown + appearance settings */}
          <div style={styles.footerRight}>
            {settingsOpen && (
              <StageSettingsPopover
                theme={stage.theme}
                layout={stage.layout}
                onChange={applyTheme}
                onClose={() => setSettingsOpen(false)}
                anchorRef={settingsBtnRef}
              />
            )}

            <span style={styles.footerLabel}>LAYOUT</span>
            <CustomDropdown
              value={activeLayout}
              options={layoutOptions}
              onChange={(v) => applyLayout(v as LayoutId)}
              title={t('stage.switchLayout')}
              buttonStyle={{ height: 26, padding: '0 10px', fontSize: 12, fontWeight: fontWeight.semibold }}
            />

            <button
              style={styles.settingsBtn}
              onClick={() => { void window.BSP?.openStageDesigner?.(); }}
              title={t('stage.openDesigner')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M3 10h18M10 10v10" />
              </svg>
              Design
            </button>

            <div style={styles.divider} />

            <button
              ref={settingsBtnRef}
              style={styles.settingsBtn}
              onClick={() => setSettingsOpen((open) => !open)}
              title={t('stage.appearance')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
              </svg>
              Style
            </button>
          </div>
        </div>
      )}
    >
      <div
        ref={viewportRef}
        style={{ ...styles.viewport, cursor: isPanning ? 'grabbing' : 'grab' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPan}
        onPointerCancel={finishPan}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: boxSize.w,
            height: boxSize.h,
            transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`,
            transformOrigin: 'center center',
            willChange: isPanning || isInteracting ? 'transform' : 'auto',
          }}
        >
          <div style={styles.displayBox}>
            {/* The stage itself, in-process. This was an <iframe> onto the
                legacy display page on http://localhost:8942 — a second
                renderer that could disagree with the stage screen and the
                projector both. Now it is the same component the stage window
                mounts, reading the same state, so the preview cannot drift
                from what it is a preview of. */}
            <div style={{ ...styles.outputFrame, transform: `scale(${outputScale})` }}>
              <StageSurface state={stage} program={program} chrome={false} assetBaseUrl={assetBaseUrl} />
            </div>
          </div>
        </div>
      </div>
    </Block>
  );
}

const styles: Record<string, React.CSSProperties> = {
  /* A wrapping row rather than three fixed columns: at the smallest popout
     (340px) the three groups need more width than the dock has, and the
     right-hand controls used to sit past the edge. Now they move to a second
     line instead. */
  footerGrid: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    width: '100%',
    minWidth: 0,
  },
  footerLeft: { display: 'flex', alignItems: 'center', gap: 6 },
  footerCentre: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 },
  footerRight: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' },
  stagePill: {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: '3px 10px', borderRadius: 6, border: '1px solid',
    fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#ffffff',
    userSelect: 'none', transition: 'background 0.2s ease, border-color 0.2s ease',
    /* A <button> now, so the two properties a button would otherwise supply
       for itself have to be stated. Everything else it inherits or is set
       above. */
    fontFamily: 'var(--font-ui)', lineHeight: 1.6,
  },
  pillDot: {
    width: 6, height: 6, borderRadius: '50%',
    transition: 'background 0.2s ease, box-shadow 0.2s ease',
  },
  footerLabel: {
    fontSize: 10, fontWeight: 700, letterSpacing: '0.08em',
    color: 'var(--text-dim)', userSelect: 'none',
  },
  iconBtn: {
    width: 24, height: 24, border: '1px solid var(--block-line)',
    borderRadius: 5, background: 'var(--block-active)', color: 'var(--text-primary)',
    cursor: 'pointer', fontWeight: fontWeight.semibold, fontSize: 14,
    lineHeight: '1', fontFamily: 'var(--font-ui)',
  },
  wideBtn: {
    height: 24, padding: '0 8px', border: '1px solid var(--block-line)',
    borderRadius: 5, background: 'var(--block-active)', color: 'var(--text-primary)',
    cursor: 'pointer', fontSize: 10, fontWeight: fontWeight.bold,
    letterSpacing: '0.06em', fontFamily: 'var(--font-ui)',
  },
  settingsBtn: {
    display: 'flex', alignItems: 'center', gap: 5,
    height: 26, padding: '0 10px', border: '1px solid var(--block-line)',
    borderRadius: 5, background: 'var(--block-active)', color: 'var(--text-primary)',
    cursor: 'pointer', fontSize: 12, fontWeight: fontWeight.semibold,
    fontFamily: 'var(--font-ui)', whiteSpace: 'nowrap',
  },
  timerValue: {
    minWidth: 42, textAlign: 'center', color: 'var(--text-secondary)',
    fontSize: 11, fontWeight: fontWeight.bold, fontVariantNumeric: 'tabular-nums',
  },
  zoomValue: {
    width: 38, textAlign: 'center', color: 'var(--text-secondary)',
    fontSize: 11, fontWeight: fontWeight.bold,
  },
  zoomSlider: { width: 88, accentColor: 'var(--accent, #FF5500)' },
  divider: { width: 1, height: 18, background: 'var(--block-line)', margin: '0 2px' },
  viewport: {
    position: 'relative', flex: 1, minWidth: 0, minHeight: 0,
    overflow: 'hidden', background: 'var(--bg-primary)', touchAction: 'none',
  },
  outputFrame: {
    position: 'absolute', left: 0, top: 0, width: 1920, height: 1080,
    transformOrigin: 'top left',
    /* The surface owns pointer events for nothing; letting them through here
       would swallow the viewport's drag-to-pan. */
    pointerEvents: 'none',
  },
  displayBox: {
    position: 'relative', width: '100%', height: '100%',
    borderRadius: 6, overflow: 'hidden', background: '#000',
    border: '1px solid rgba(255,255,255,0.1)',
    boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
  },
};
