/* =========================================================================
   <StageSurface> — the whole stage screen
   -------------------------------------------------------------------------
   The program output and the confidence zones, in the three modes the operator
   can ask for: zones only, output only, or zones floating over the output.

   The program pane renders <ProgramSurface> — the same component the projector
   and the operator's Program pane use. The old page could not do that: it was
   vanilla JS with no access to the React tree, so it embedded
   http://localhost:8942/display.html in an <iframe>, which is the *legacy*
   WebSocket renderer. That meant the musicians' confidence monitor and the
   screen behind them were two different renderers fed by two different
   transports, free to disagree with nobody watching.

   Rendering the real component in-process also deletes everything that existed
   only to babysit that iframe: the readiness handshake, the five-second
   timeout, the "Program preview unavailable" banner, and the message replay
   queue. There is no longer a load that can fail.
   ========================================================================= */
import type { CSSProperties } from 'react';
import { ProgramSurface, assetUrl, type ProgramSurfaceState } from '../renderer/components/display/ProgramSurface';
import { StageZones, type StageMedia } from './StageZones';
import type { StageState } from './stage-state';
import { SHIPPED_FX_TYPE } from '../renderer/utils/fxDefaults';
import './stage.css';

export interface StageSurfaceProps {
  state: StageState;
  /** What the projector is showing, for the program pane. */
  program: ProgramSurfaceState;
  /** Origin for imported media and fonts, passed through to ProgramSurface. */
  assetBaseUrl?: string;
  /** The standalone stage window shows the watermark footer; the dock panel
      has its own chrome bar and passes false. */
  chrome?: boolean;
  className?: string;
}

export function StageSurface({
  state,
  program,
  assetBaseUrl,
  chrome = true,
  className,
}: StageSurfaceProps) {
  const { theme, layout } = state;
  const cue = [state.songTitle, state.songSubtitle].filter(Boolean).join(' — ');

  /* A projected slide is read off the program feed rather than the stage's own
     message vocabulary. Both feeds carry the same live scene — the stage bus
     publishes `current` from it and the display bus sends the whole thing — so
     asking the stage side to carry the slide as well would put a second copy
     of every embedded image on the wire to say what the program pane was
     already told. */
  const currentSlide = program.scene?.content?.slide || null;

  /* The scene's own picture, read off the same feed and for the same reason.
     Without this a media take reached the stage as its file name in the
     reference line over the theme's ground colour: the one thing on the
     projector the confidence monitor could not show was the thing filling it. */
  const sceneBg = program.scene?.background;
  const currentMedia: StageMedia | null =
    (sceneBg?.type === 'image' || sceneBg?.type === 'video') && sceneBg.mediaUrl
      ? {
          kind: sceneBg.type,
          url: assetUrl(sceneBg.mediaUrl, assetBaseUrl),
          fit: sceneBg.fit,
          loop: sceneBg.loop,
        }
      : null;

  const hasContent = !!(
    state.current?.title || state.current?.body ||
    state.next?.title || state.next?.body ||
    currentSlide || currentMedia || cue
  );

  const rootStyle = {
    '--stage-accent': theme.accent,
    '--stage-text': theme.text,
    '--stage-bg': state.backgroundColor || '#000000',
    '--stage-font-scale': String(theme.fontScale),
  } as CSSProperties;

  const classes = [
    'stage-display',
    `mode-${state.mode}`,
    hasContent ? 'has-content' : '',
    state.clockVisible && theme.showClock ? '' : 'hide-clock',
    state.timerVisible && theme.showTimer ? '' : 'hide-timer',
    theme.showLabels ? '' : 'hide-labels',
    className || '',
  ].filter(Boolean).join(' ');

  const wordStudy = program.scene?.content?.wordStudy || null;
  const secondaryVerse = program.scene?.content?.secondaryVerse || null;

  return (
    <main className={classes} style={rootStyle}>
      {/* Rendered in every mode but hidden by CSS in confidence, so switching
          modes does not remount the output and restart a background video. */}
      {/* Named stage-program, not program-surface: ProgramSurface's own root
          already carries that class, and a descendant selector here would then
          restyle the component's internals from the outside. */}
      <section className="stage-program" aria-label="Program output">
        <ProgramSurface
          state={
            state.stageDisplayFxEnabled === false
              ? {
                  ...program,
                  fxAnimation: {
                    transitionType: SHIPPED_FX_TYPE,
                    duration: 0,
                    animateBackground: false,
                    stageDisplayFxEnabled: false,
                  },
                }
              : program
          }
          preview
          assetBaseUrl={assetBaseUrl}
        />
      </section>

      <section className="stage-stage" aria-label="Confidence content">
        <div className="stage-bg" style={{ background: state.backgroundColor || '#000000' }} />
        <StageZones
          layout={layout}
          theme={theme}
          current={state.current}
          currentSlide={currentSlide}
          currentMedia={currentMedia}
          wordStudy={wordStudy}
          secondaryVerse={secondaryVerse}
          next={state.next}
          songTitle={state.songTitle}
          songSubtitle={state.songSubtitle}
          timer={state.timer}
          messages={state.messages}
          fxAnimation={state.fxAnimation}
          stageDisplayFxEnabled={state.stageDisplayFxEnabled !== false}
        />
        <div className="stage-idle">
          <div className="idle-ring"><div className="idle-dot" /></div>
          <p className="idle-label">Stage Ready</p>
        </div>
      </section>
    </main>
  );
}

export default StageSurface;
