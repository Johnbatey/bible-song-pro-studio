/* =========================================================================
   <StageZones> — the confidence view's percentage-grid zones
   -------------------------------------------------------------------------
   Each zone is absolutely placed on the 100x100 grid its layout defines, and
   draws one kind of thing: the current text, what is next, the clock, the
   elapsed timer, the song cue, or broadcast messages.

   The clock and the timer own their own tick rather than being driven from
   above, so a second passing repaints two small numbers instead of the whole
   stage — which in hybrid mode would mean repainting the program output four
   times a second behind them.

   Ported from buildZone/renderZones/syncContent in the old
   public/stage-display/stage-display.js.
   ========================================================================= */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { StageLayout, StageZone } from './layouts';
import { resolveColor, type StageTheme } from './theme';
import { formatTime, timerSeconds, type StageContent, type StageMessage, type StageTimer } from './stage-state';
import { SlideStage } from '../renderer/components/display/SlideStage';
import { resolveFxTransition } from '../renderer/utils/fxTransition';
import { SHIPPED_FX_TYPE } from '../renderer/utils/fxDefaults';
import {
  resolveFxAnimation,
  TypedWordText,
  SlideTransitionContainer,
} from '../renderer/components/display/ProgramSurface';
import type { SlideProjection, WordStudyEntry } from '../renderer/types';

/** The most messages that fit before the block starts covering the lyrics. */
const MAX_MESSAGES = 3;

/** The live scene's own picture, when it has one. */
export interface StageMedia {
  kind: 'image' | 'video';
  /** Already resolved against the asset origin — the zone just loads it. */
  url: string;
  fit?: 'cover' | 'contain' | 'fill';
  loop?: boolean;
}

export interface StageZonesProps {
  layout: StageLayout;
  theme: StageTheme;
  current: StageContent | null;
  /** The live slide, when what is on screen is a projected slide rather than
      text. The current-text zone draws it in place of the body. */
  currentSlide?: SlideProjection | null;
  /** The live scene's image or video background. Drawn behind the words in the
      current-text and slide zones, so the musicians see the same picture the
      room does — and, when the scene is nothing but that picture, see it whole
      rather than reading its file name off a coloured rectangle. */
  currentMedia?: StageMedia | null;
  /** The live original language Word Study entry, rendered as a structured 2-column view. */
  wordStudy?: WordStudyEntry | null;
  /** Parallel secondary translation verse for dual-version displays. */
  secondaryVerse?: { text: string; reference: string; version?: string } | null;
  next: StageContent | null;
  songTitle?: string;
  songSubtitle?: string;
  timer: StageTimer;
  messages: StageMessage[];
  fxAnimation?: {
    transitionType: string;
    duration: number;
    animateBackground?: boolean;
    stageDisplayFxEnabled?: boolean;
  } | null;
  stageDisplayFxEnabled?: boolean;
}

/**
 * The scene's picture, filling its zone.
 *
 * Muted and looping without exception: this is a confidence monitor at the
 * side of a platform, and a second audio path out of the same clip would
 * arrive a beat behind the one the room is hearing.
 */
function ZoneMedia({ media }: { media: StageMedia }) {
  const objectFit = media.fit === 'contain' ? 'contain' : media.fit === 'fill' ? 'fill' : 'cover';
  if (media.kind === 'video') {
    return (
      <video
        className="zone-media"
        /* Keyed on the url so a change of clip loads the new one rather than
           leaving the element pointed at the old src. */
        key={media.url}
        src={media.url}
        autoPlay
        muted
        playsInline
        loop={media.loop !== false}
        style={{ objectFit }}
      />
    );
  }
  return <img className="zone-media" src={media.url} alt="" style={{ objectFit }} />;
}

/**
 * Only our own verse-number superscripts are allowed through as markup. Body
 * text is escaped upstream, so anything else with an angle bracket in it did
 * not come from the verse formatter and is rendered as literal text.
 */
export function isSafeVerseMarkup(html: string): boolean {
  const stripped = String(html || '')
    .replace(/<sup class="stage-verse-num">/g, '')
    .replace(/<\/sup>/g, '');
  return stripped.indexOf('<') === -1 && stripped.indexOf('>') === -1;
}

function BodyText({ content, style }: { content: StageContent | null; style: CSSProperties }) {
  const html = content && typeof content.bodyHtml === 'string' ? content.bodyHtml : '';
  if (html && isSafeVerseMarkup(html)) {
    return <div className="zone-body" style={style} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <div className="zone-body" style={style}>{content?.body || ''}</div>;
}

function ClockValue({ style }: { style: CSSProperties }) {
  const [value, setValue] = useState(() => clockString());
  useEffect(() => {
    // Ten seconds is enough for a minute-resolution clock and keeps the stage
    // idle between ticks.
    const id = window.setInterval(() => setValue(clockString()), 10_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div
      className="zone-value"
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        ...style,
      }}
    >
      {value}
    </div>
  );
}

function clockString(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function TimerValue({ timer, style }: { timer: StageTimer; style: CSSProperties }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timer.running) return;
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, [timer.running]);
  return (
    <div
      className="zone-value"
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        ...style,
      }}
    >
      {formatTime(timerSeconds(timer))}
    </div>
  );
}

function zoneFrame(zone: StageZone): CSSProperties {
  return {
    left: `${zone.x}%`,
    top: `${zone.y}%`,
    width: `${zone.w}%`,
    height: `${zone.h}%`,
    background: zone.bgColor,
    borderRadius: zone.borderRadius ? `${zone.borderRadius}px` : undefined,
    padding: zone.padding ? `${zone.padding}px` : undefined,
    // Cascades to the title/body/value below, so an operator can pick a face
    // for the scripture zone without restyling every child.
    fontFamily: zone.fontFamily,
  };
}

export function StageZones({
  layout,
  theme,
  current,
  currentSlide,
  currentMedia,
  wordStudy,
  secondaryVerse,
  next,
  songTitle,
  songSubtitle,
  timer,
  messages,
  fxAnimation,
  stageDisplayFxEnabled = true,
}: StageZonesProps) {
  const scale = theme.fontScale;
  const px = (size: number) => `${Math.round(size * scale)}px`;

  const fxEnabled = stageDisplayFxEnabled !== false && fxAnimation?.stageDisplayFxEnabled !== false;
  /* Holding neither a scene transition nor settings, the stage takes the shipped
     look, so this path cannot put a dissolve back on a zone. */
  const rawTrans = current?.transition || (fxAnimation ? { type: fxAnimation.transitionType, duration: fxAnimation.duration, animateBackground: fxAnimation.animateBackground } : { type: SHIPPED_FX_TYPE, duration: 0 });
  /* One reading for every surface, so a Cut chosen in settings cuts here too
     instead of fading for the duration slider's time. */
  const activeTransition = fxEnabled ? resolveFxTransition(rawTrans) : { type: SHIPPED_FX_TYPE, duration: 0 };
  const fxAnim = resolveFxAnimation(activeTransition);

  return (
    <div className="stage-zones">
      {layout.zones.map((zone) => {
        if (zone.visible === false) return null;
        const frame = zoneFrame(zone);
        const align = zone.textAlign || 'left';
        const key = zone.id;

        if (zone.type === 'current-text' || zone.type === 'slide') {
          /* The reference sits directly above the verse and is sized as a
             percentage of it, so the pair scales together. */
          const refScale = Number.isFinite(Number(zone.referenceFontScale))
            ? Number(zone.referenceFontScale)
            : 42;
          const base = zone.fontSize || 48;
          /* A slide zone is a window onto the deck rather than a text cell that
             can hold a picture: when a slide is live it takes the cell whole,
             and the reference line and notes that frame verse text stand down.
             With nothing projected the zone falls back to the same text a
             current-text zone draws, so the Slide layout is not a blank screen
             the moment the service moves off the deck. */
          const activeSlide = currentSlide || current?.slide || null;
          /* A designed slide already carries its own background, so the scene's
             media would only be a second picture underneath one that covers
             it. Media is what this zone falls back to when there is no slide. */
          const activeMedia = activeSlide ? null : currentMedia || null;
          /* Words the stage exists to show. A pure media scene has none — the
             operator sent a picture, not a line — and that is the case where
             the picture may take the cell whole. With lyrics or a verse over
             it, the media stays a backdrop and the text keeps its inset. */
          const hasWords = Boolean(current?.title || current?.body || current?.bodyHtml || wordStudy);
          const fullBleed = !!activeSlide || !!wordStudy || (!!activeMedia && !hasWords);
          const classes = [
            'zone',
            zone.type === 'slide' ? 'zone-slide' : 'zone-current-text',
            fullBleed ? 'zone-slide-full' : '',
            activeMedia ? 'zone-has-media' : '',
          ].filter(Boolean).join(' ');
          return (
            <div key={key} className={classes} data-zone={zone.type} style={frame}>
              {activeMedia && (
                <div
                  key={activeMedia.url}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    animation: fxAnim.animateBg && fxAnim.css !== 'none' ? fxAnim.css : undefined,
                  }}
                >
                  <ZoneMedia media={activeMedia} />
                </div>
              )}
              <div className="zone-inner">
                <div
                  key={current?.title ? `title-${current.title}` : 'no-title'}
                  className="zone-title zone-reference"
                  style={{
                    display: !fullBleed && current?.title && !wordStudy ? undefined : 'none',
                    fontSize: `${Math.max(16, Math.round(base * (refScale / 100) * scale))}px`,
                    fontWeight: 700,
                    textAlign: zone.textAlign || 'center',
                    color: resolveColor('accent', theme),
                    animation: fxAnim.css !== 'none' ? fxAnim.css : undefined,
                  }}
                >
                  {current?.title || ''}
                </div>
                {wordStudy ? (
                  <div
                    key={wordStudy.strongs || wordStudy.lemma}
                    className="stage-wordstudy-card"
                    style={{
                      width: '100%',
                      height: '100%',
                      background: 'linear-gradient(135deg, rgba(14, 14, 18, 0.98) 0%, rgba(26, 18, 14, 0.98) 100%)',
                      border: '1px solid rgba(255, 85, 0, 0.35)',
                      borderRadius: 14,
                      padding: '3cqw 4cqw',
                      display: 'grid',
                      gridTemplateColumns: '1fr 1.35fr',
                      gap: '3.5cqw',
                      alignItems: 'center',
                      boxSizing: 'border-box',
                      color: '#ffffff',
                      overflow: 'hidden',
                      containerType: 'inline-size',
                      animation: fxAnim.css !== 'none' ? fxAnim.css : undefined,
                    }}
                  >
                    {/* LEFT COLUMN: Main Lemma, Transliteration, Badge, Gloss & KJV Usage */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '1.2cqw',
                        alignItems: 'flex-start',
                        borderRight: '1px solid rgba(255, 255, 255, 0.14)',
                        paddingRight: '3.5cqw',
                        height: '100%',
                        justifyContent: 'center',
                      }}
                    >
                      <span
                        style={{
                          fontSize: 'clamp(36px, 7.5cqw, 110px)',
                          fontWeight: 900,
                          color: '#FF5500',
                          fontFamily: wordStudy.language === 'Hebrew' ? 'serif' : 'inherit',
                          lineHeight: 1.02,
                          textShadow: '0 4px 30px rgba(255, 85, 0, 0.5)',
                        }}
                      >
                        {wordStudy.lemma}
                      </span>
                      <span
                        style={{
                          fontSize: 'clamp(18px, 3.2cqw, 38px)',
                          fontWeight: 500,
                          color: '#f4f4f5',
                          fontStyle: 'italic',
                        }}
                      >
                        / {wordStudy.transliteration.toLowerCase()} /
                      </span>
                      <span
                        style={{
                          fontSize: 'clamp(13px, 2.2cqw, 26px)',
                          fontWeight: 800,
                          padding: '0.4cqw 1.2cqw',
                          borderRadius: '0.6cqw',
                          background: 'rgba(255, 85, 0, 0.25)',
                          color: '#FF5500',
                          border: '1px solid rgba(255, 85, 0, 0.5)',
                          letterSpacing: '0.04em',
                        }}
                      >
                        {wordStudy.strongs} ({wordStudy.language})
                      </span>
                      <div
                        style={{
                          fontSize: 'clamp(18px, 3.2cqw, 38px)',
                          fontWeight: 800,
                          color: '#ffffff',
                          lineHeight: 1.2,
                        }}
                      >
                        {wordStudy.gloss}
                      </div>

                      {wordStudy.kjvUsage && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4cqw', width: '100%', marginTop: '0.6cqw' }}>
                          <div style={{ fontSize: 'clamp(11px, 1.6cqw, 20px)', fontWeight: 800, letterSpacing: '0.08em', color: '#FF5500', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                            <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
                            KJV TRANSLATION USAGE
                          </div>
                          <div
                            style={{
                              background: 'rgba(255, 85, 0, 0.12)',
                              border: '1px solid rgba(255, 85, 0, 0.35)',
                              borderRadius: '0.8cqw',
                              padding: '0.8cqw 1.4cqw',
                              fontSize: 'clamp(14px, 2.4cqw, 30px)',
                              color: '#ffffff',
                              fontWeight: 600,
                              lineHeight: 1.35,
                            }}
                          >
                            {wordStudy.kjvUsage}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* RIGHT COLUMN: Derivation & Exhaustive Definition */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2cqw',
                        justifyContent: 'center',
                        overflowY: 'auto',
                        maxHeight: '100%',
                      }}
                    >
                      {wordStudy.etymology && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4cqw' }}>
                          <div style={{ fontSize: 'clamp(12px, 1.8cqw, 22px)', fontWeight: 800, letterSpacing: '0.1em', color: '#a1a1aa', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                            <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                            DERIVATION & ETYMOLOGY
                          </div>
                          <div
                            style={{
                              background: 'rgba(255, 255, 255, 0.07)',
                              border: '1px solid rgba(255, 255, 255, 0.15)',
                              borderRadius: '0.8cqw',
                              padding: '1cqw 1.6cqw',
                              fontSize: 'clamp(15px, 2.6cqw, 32px)',
                              fontStyle: 'italic',
                              color: '#ffffff',
                            }}
                          >
                            {wordStudy.etymology}
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4cqw' }}>
                        <div style={{ fontSize: 'clamp(12px, 1.8cqw, 22px)', fontWeight: 800, letterSpacing: '0.1em', color: '#a1a1aa', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                          <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
                          STRONGS DEFINITION
                        </div>
                        <div
                          style={{
                            fontSize: 'clamp(18px, 3.4cqw, 42px)',
                            lineHeight: 1.45,
                            color: '#ffffff',
                            fontFamily: 'serif',
                            fontWeight: 500,
                          }}
                        >
                          {wordStudy.definition}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : activeSlide ? (
                  <SlideTransitionContainer
                    currentSlide={activeSlide}
                    sceneId={current?.id || (activeSlide as any)?.id || 'stage-slide'}
                    transition={activeTransition}
                    defaultDuration={fxAnim.durationSec || 0.4}
                  />
                ) : secondaryVerse?.text ? (
                  <div
                    key={current?.id || `${current?.title}-${current?.body}`}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 20,
                      width: '100%',
                      height: '100%',
                      alignItems: 'center',
                      animation: fxAnim.css !== 'none' ? fxAnim.css : undefined,
                    }}
                  >
                    {/* LEFT COLUMN: Primary Version */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        height: '100%',
                        justifyContent: 'center',
                        borderRight: '1px solid rgba(255, 255, 255, 0.16)',
                        paddingRight: 14,
                      }}
                    >
                      <div
                        style={{
                          fontSize: `${Math.max(14, Math.round(base * 0.7 * scale))}px`,
                          fontWeight: 800,
                          color: resolveColor('accent', theme),
                          textAlign: zone.textAlign || 'center',
                          marginBottom: 4,
                        }}
                      >
                        {current?.title || ''}
                      </div>
                      {fxAnim.isWordType && current?.body ? (
                        <TypedWordText
                          text={current.body}
                          duration={fxAnim.durationSec}
                          textAlign={zone.textAlign || 'center'}
                          style={{
                            fontSize: px(base * 0.88),
                            fontWeight: zone.fontWeight || 600,
                            color: resolveColor(zone.color || 'text', theme),
                          }}
                        />
                      ) : (
                        <BodyText
                          content={current}
                          style={{
                            fontSize: px(base * 0.88),
                            fontWeight: zone.fontWeight || 600,
                            textAlign: zone.textAlign || 'center',
                            color: resolveColor(zone.color || 'text', theme),
                          }}
                        />
                      )}
                    </div>

                    {/* RIGHT COLUMN: Secondary Version */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        height: '100%',
                        justifyContent: 'center',
                        paddingLeft: 6,
                      }}
                    >
                      <div
                        style={{
                          fontSize: `${Math.max(14, Math.round(base * 0.7 * scale))}px`,
                          fontWeight: 800,
                          color: resolveColor('accent', theme),
                          textAlign: zone.textAlign || 'center',
                          marginBottom: 4,
                        }}
                      >
                        {secondaryVerse.reference}
                      </div>
                      {fxAnim.isWordType && secondaryVerse.text ? (
                        <TypedWordText
                          text={secondaryVerse.text}
                          duration={fxAnim.durationSec}
                          textAlign={zone.textAlign || 'center'}
                          style={{
                            fontSize: px(base * 0.88),
                            fontWeight: zone.fontWeight || 600,
                            color: resolveColor(zone.color || 'text', theme),
                            whiteSpace: 'pre-wrap',
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            fontSize: px(base * 0.88),
                            fontWeight: zone.fontWeight || 600,
                            textAlign: zone.textAlign || 'center',
                            color: resolveColor(zone.color || 'text', theme),
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {secondaryVerse.text}
                        </div>
                      )}
                    </div>
                  </div>
                ) : fxAnim.isWordType && current?.body && !current.bodyHtml ? (
                  <TypedWordText
                    key={current?.id || current?.body}
                    text={current.body}
                    duration={fxAnim.durationSec}
                    textAlign={zone.textAlign || 'center'}
                    style={{
                      fontSize: px(base),
                      fontWeight: zone.fontWeight || 600,
                      color: resolveColor(zone.color || 'text', theme),
                      animation: fxAnim.css !== 'none' ? fxAnim.css : undefined,
                    }}
                  />
                ) : (
                  <div
                    key={current?.id || `${current?.title}-${current?.body}`}
                    style={{
                      width: '100%',
                      animation: fxAnim.css !== 'none' ? fxAnim.css : undefined,
                    }}
                  >
                    <BodyText
                      content={current}
                      style={{
                        fontSize: px(base),
                        fontWeight: zone.fontWeight || 600,
                        textAlign: zone.textAlign || 'center',
                        color: resolveColor(zone.color || 'text', theme),
                      }}
                    />
                  </div>
                )}
                {!fullBleed && !wordStudy && <div className="zone-notes">{current?.notes || ''}</div>}
              </div>
            </div>
          );
        }

        if (zone.type === 'next-item') {
          const base = zone.fontSize || 18;
          const color = resolveColor(zone.color || 'muted', theme);
          return (
            <div key={key} className="zone zone-next-item" data-zone="next-item" style={frame}>
              <div className="zone-inner">
                <div className="section-label">Next</div>
                <div
                  className="zone-title"
                  style={{
                    display: next?.title ? undefined : 'none',
                    fontSize: px(base),
                    fontWeight: zone.fontWeight || 500,
                    textAlign: align,
                    color,
                  }}
                >
                  {next?.title || ''}
                </div>
                <BodyText content={next} style={{ fontSize: px(base * 0.85), textAlign: align, color }} />
              </div>
            </div>
          );
        }

        if (zone.type === 'clock' || zone.type === 'timer') {
          const valueStyle: CSSProperties = {
            fontSize: px(zone.fontSize || 20),
            color: resolveColor(zone.color || (zone.type === 'timer' ? 'accent' : 'faint'), theme),
            textAlign: zone.textAlign || 'center',
            width: '100%',
          };
          return (
            <div key={key} className={`zone zone-${zone.type}`} data-zone={zone.type} style={frame}>
              <div
                className="zone-inner"
                style={{
                  alignItems: zone.textAlign === 'left' ? 'flex-start' : zone.textAlign === 'right' ? 'flex-end' : 'center',
                  justifyContent: 'center',
                  textAlign: zone.textAlign || 'center',
                }}
              >
                {zone.type === 'clock'
                  ? <ClockValue style={valueStyle} />
                  : <TimerValue timer={timer} style={valueStyle} />}
              </div>
            </div>
          );
        }

        if (zone.type === 'playlist') {
          const cue = [songTitle, songSubtitle].filter(Boolean).join(' — ');
          return (
            <div key={key} className="zone zone-playlist" data-zone="playlist" style={frame}>
              <div className="zone-inner">
                <div
                  className="zone-cue"
                  style={{ fontSize: px(zone.fontSize || 16), color: resolveColor(zone.color || 'accent', theme) }}
                >
                  {cue}
                </div>
              </div>
            </div>
          );
        }

        if (zone.type === 'messages') {
          const shown = messages.slice(-MAX_MESSAGES);
          return (
            <div
              key={key}
              className="zone zone-messages"
              data-zone="messages"
              // The zone carries its own red block, so an empty one has to go
              // rather than sit on the layout as a coloured rectangle.
              style={{ ...frame, display: shown.length > 0 ? 'flex' : 'none' }}
            >
              <div className="zone-inner">
                {shown.map((message) => (
                  <div key={message.id} className="stage-message">{message.text}</div>
                ))}
              </div>
            </div>
          );
        }

        return (
          <div key={key} className={`zone zone-${zone.type}`} data-zone={zone.type} style={frame}>
            <div className="zone-inner">
              <div className="section-label">{zone.label || zone.type}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default StageZones;
