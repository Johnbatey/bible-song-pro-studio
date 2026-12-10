import type { Alert, Scene, SourceDocument, FullScreenTheme, LowerThirdTheme, Theme, VideoTransport, AppSettings, Background } from '../../types';
import type { SceneTransitionType } from '../../types/transition';
import { memo, useEffect, useLayoutEffect, useRef, useState, useMemo, Fragment } from 'react';
import type React from 'react';
import { SlideStage } from './SlideStage';
import { attachAudioOutputSink } from '../../utils/audio-output';
import { formatBibleReference } from '../../utils/bible-abbreviations';
import { assetUrl, parseYouTubeId } from '../../utils/asset-url';
import { passSeconds } from '../../utils/alert-ticker';
import { resolveBgVideoLoop } from '../../utils/background';
import { resolveFxTransition } from '../../utils/fxTransition';
import { useAppStore } from '../../stores/appStore';
import './ProgramSurface.css';

export { assetUrl, parseYouTubeId };

export interface TypedWordTextProps {
  text: string;
  duration: number; // in seconds
  style?: React.CSSProperties;
  className?: string;
  textAlign?: 'left' | 'center' | 'right';
}

export function TypedWordText({ text, duration, style, className, textAlign }: TypedWordTextProps) {
  const [visibleCount, setVisibleCount] = useState(0);

  const lines = useMemo(() => {
    if (!text) return [];
    return text.replace(/<br\s*\/?>/gi, '\n').split('\n').map((line) => {
      const parts = line.split(/(\s+)/);
      return parts.map((part) => ({
        text: part,
        isSpace: /^\s+$/.test(part),
      }));
    });
  }, [text]);

  const totalWords = useMemo(() => {
    let count = 0;
    lines.forEach((line) => {
      line.forEach((part) => {
        if (!part.isSpace && part.text.length > 0) count++;
      });
    });
    return count;
  }, [lines]);

  useEffect(() => {
    if (totalWords === 0) {
      setVisibleCount(0);
      return;
    }
    const durationMs = Math.max(100, (duration || 0.8) * 1000);
    const startTime = performance.now();
    let rafId: number;

    const tick = (now: number) => {
      const elapsed = Math.max(0, now - startTime);
      const progress = Math.min(1, elapsed / durationMs);
      const count = Math.ceil(progress * totalWords);
      setVisibleCount(count);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [text, duration, totalWords]);

  let currentWordIdx = 0;

  return (
    <div className={`typed-words-wrapper ${className || ''}`} style={{ width: '100%', textAlign, ...style }}>
      {lines.map((line, lineIdx) => (
        <div key={lineIdx} className="type-line" style={{ display: 'block', margin: 0, lineHeight: 'inherit', textAlign }}>
          {line.map((part, partIdx) => {
            if (part.isSpace) {
              return <Fragment key={partIdx}>{part.text}</Fragment>;
            }
            const wordIdx = currentWordIdx++;
            const isRevealed = wordIdx < visibleCount;
            return (
              <span
                key={partIdx}
                className={`type-word ${isRevealed ? 'revealed-word' : 'hidden-word'}`}
                style={{
                  display: 'inline-block',
                  whiteSpace: 'pre',
                  opacity: isRevealed ? 1 : 0,
                  visibility: isRevealed ? 'visible' : 'hidden',
                  transition: 'opacity 0.22s ease',
                }}
              >
                {part.text}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export interface SlideTransitionContainerProps {
  currentSlide: any;
  sceneId: string;
  transition?: { type?: string; duration?: number; animateBackground?: boolean } | null;
  defaultDuration?: number;
}

export function SlideTransitionContainer({
  currentSlide,
  sceneId,
  transition,
  defaultDuration = 0.5,
}: SlideTransitionContainerProps) {
  const [activeSlide, setActiveSlide] = useState<{ id: string; projection: any }>({
    id: sceneId,
    projection: currentSlide,
  });
  const [outgoingSlide, setOutgoingSlide] = useState<{
    id: string;
    projection: any;
    transitionType: string;
    durationSec: number;
  } | null>(null);

  const prevSceneIdRef = useRef<string | null>(sceneId);
  const prevSlideRef = useRef<any>(currentSlide);

  useEffect(() => {
    if (sceneId !== prevSceneIdRef.current) {
      /* The operator's settings keep the choice in `transitionType` and a scene
         keeps it in `type`; reading only one spelling made Cut fade for the
         duration slider's time. */
      const { type, duration: durationSec } = resolveFxTransition(transition, defaultDuration);

      if (type === "cut" || !prevSlideRef.current) {
        setActiveSlide({ id: sceneId, projection: currentSlide });
        setOutgoingSlide(null);
      } else {
        setOutgoingSlide({
          id: prevSceneIdRef.current || "prev-slide",
          projection: prevSlideRef.current,
          transitionType: type,
          durationSec,
        });
        setActiveSlide({ id: sceneId, projection: currentSlide });

        const timer = setTimeout(() => {
          setOutgoingSlide(null);
        }, Math.max(100, Math.round(durationSec * 1000) + 40));

        prevSceneIdRef.current = sceneId;
        prevSlideRef.current = currentSlide;
        return () => clearTimeout(timer);
      }

      prevSceneIdRef.current = sceneId;
      prevSlideRef.current = currentSlide;
    } else {
      setActiveSlide({ id: sceneId, projection: currentSlide });
      prevSlideRef.current = currentSlide;
    }
  }, [sceneId, currentSlide, transition, defaultDuration]);

  const incoming = resolveFxTransition(transition, defaultDuration);
  const transType = outgoingSlide ? outgoingSlide.transitionType : incoming.type;
  const durSec = outgoingSlide ? outgoingSlide.durationSec : incoming.duration;
  const timing = `${durSec}s cubic-bezier(0.16, 1, 0.3, 1) both`;

  let incomingAnim = "none";
  let outgoingAnim = "none";

  if (outgoingSlide) {
    switch (transType) {
      case "fade":
        incomingAnim = `bsp-slide-fade-in ${durSec}s ease-in-out both`;
        outgoingAnim = "none";
        break;
      case "slide-left":
      case "push-left":
        incomingAnim = `bsp-slide-push-in-left ${timing}`;
        outgoingAnim = `bsp-slide-push-out-left ${timing}`;
        break;
      case "slide-right":
      case "push-right":
        incomingAnim = `bsp-slide-push-in-right ${timing}`;
        outgoingAnim = `bsp-slide-push-out-right ${timing}`;
        break;
      case "slide-up":
      case "push-up":
        incomingAnim = `bsp-slide-push-in-up ${timing}`;
        outgoingAnim = `bsp-slide-push-out-up ${timing}`;
        break;
      case "slide-down":
      case "push-down":
        incomingAnim = `bsp-slide-push-in-down ${timing}`;
        outgoingAnim = `bsp-slide-push-out-down ${timing}`;
        break;
      case "zoom":
        incomingAnim = `bsp-slide-zoom-in ${timing}`;
        outgoingAnim = "none";
        break;
      default:
        incomingAnim = `bsp-slide-fade-in ${durSec}s ease-in-out both`;
        outgoingAnim = "none";
        break;
    }
  }

  return (
    <div className="program-slide-transition-container">
      {outgoingSlide && (
        <div
          key={`out-${outgoingSlide.id}`}
          className="program-slide-layer outgoing"
          style={{ animation: outgoingAnim }}
        >
          <SlideStage projection={outgoingSlide.projection} className="program-slide-stage" />
        </div>
      )}

      <div
        key={`in-${activeSlide.id}`}
        className="program-slide-layer incoming"
        style={{ animation: outgoingSlide ? incomingAnim : "none" }}
      >
        <SlideStage projection={activeSlide.projection} className="program-slide-stage" />
      </div>
    </div>
  );
}


function getTransitionStyle(
  type: SceneTransitionType | string,
  progress: number,
): { incoming: React.CSSProperties; outgoing?: React.CSSProperties } {
  switch (type) {
    case 'cut':
      return {
        incoming: { opacity: 1 },
        outgoing: { opacity: 0 },
      };
    case 'fade':
    case 'crossfade':
      return {
        incoming: { opacity: progress },
        outgoing: { opacity: 1 - progress },
      };
    case 'slide-left':
      return {
        incoming: { transform: `translateX(${(1 - progress) * 100}%)` },
        outgoing: { transform: `translateX(${-progress * 100}%)` },
      };
    case 'slide-right':
      return {
        incoming: { transform: `translateX(${-(1 - progress) * 100}%)` },
        outgoing: { transform: `translateX(${progress * 100}%)` },
      };
    case 'slide-up':
      return {
        incoming: { transform: `translateY(${(1 - progress) * 100}%)` },
        outgoing: { transform: `translateY(${progress * -100}%)` },
      };
    case 'slide-down':
      return {
        incoming: { transform: `translateY(${(1 - progress) * -100}%)` },
        outgoing: { transform: `translateY(${progress * 100}%)` },
      };
    case 'push-left':
      return {
        incoming: { transform: `translateX(${(1 - progress) * 100}%)` },
        outgoing: { transform: `translateX(${progress * -100}%)` },
      };
    case 'push-right':
      return {
        incoming: { transform: `translateX(${(1 - progress) * -100}%)` },
        outgoing: { transform: `translateX(${progress * 100}%)` },
      };
    case 'zoom-in':
      return {
        incoming: {
          transform: `scale(${0.8 + progress * 0.2})`,
          opacity: progress,
        },
        outgoing: {
          transform: `scale(${1 + progress * 0.2})`,
          opacity: 1 - progress,
        },
      };
    case 'zoom-out':
      return {
        incoming: {
          opacity: progress,
          transform: `scale(${1.5 - progress * 0.5})`,
          transformOrigin: 'center center',
          mixBlendMode: 'plus-lighter',
        },
        outgoing: {
          opacity: 1 - progress,
        },
      };
    case 'luma-wipe':
      return {
        incoming: {
          opacity: progress,
          mixBlendMode: 'plus-lighter',
        },
        outgoing: {
          opacity: 1 - progress,
        },
      };
    default:
      return {
        incoming: {
          opacity: progress,
          mixBlendMode: 'plus-lighter',
        },
        outgoing: {
          opacity: 1 - progress,
        },
      };
  }
}

export function resolveFxAnimation(
  transition?: { type?: string; duration?: number; animateBackground?: boolean } | null,
  sceneAnimateBg?: boolean,
  stateAnimateBg?: boolean
) {
  /* Cut resolves to no duration at all, and the settings spelling
     (`transitionType`) is read as well as the scene's. */
  const { type, duration: durationSec } = resolveFxTransition(transition);
  const animateBg = transition?.animateBackground ?? sceneAnimateBg ?? stateAnimateBg ?? false;

  if (type === 'cut') {
    return {
      name: 'none',
      durationSec: 0,
      duration: '0s',
      css: 'none',
      animateBg: false,
      isWordType: false,
    };
  }

  if (type === 'type-words') {
    return {
      name: 'type-words',
      durationSec,
      duration: `${durationSec}s`,
      css: 'none',
      animateBg,
      isWordType: true,
    };
  }

  if (type === 'zoom-type-words') {
    return {
      name: 'zoom-type-words',
      durationSec,
      duration: `${durationSec}s`,
      css: `bsp-anim-zoom ${durationSec}s cubic-bezier(0.16, 1, 0.3, 1) both`,
      animateBg,
      isWordType: true,
    };
  }

  let animName = 'bsp-anim-fade';
  if (type === 'zoom') animName = 'bsp-anim-zoom';
  else if (type === 'slide-up') animName = 'bsp-anim-slide-up';
  else if (type === 'slide-down') animName = 'bsp-anim-slide-down';
  else if (type === 'slide-left') animName = 'bsp-anim-slide-left';
  else if (type === 'slide-right') animName = 'bsp-anim-slide-right';
  else if (type === 'type') animName = 'bsp-anim-type';
  else if (type === 'zoom-type') animName = 'bsp-anim-zoom-type';

  return {
    name: animName,
    durationSec,
    duration: `${durationSec}s`,
    css: `${animName} ${durationSec}s cubic-bezier(0.16, 1, 0.3, 1) both`,
    animateBg,
    isWordType: false,
  };
}

export interface ProgramSurfaceState {
  scene?: Scene | null;
    sources?: Record<string, SourceDocument>;
  transition?: { active: boolean; type: string; progress: number } | null;
  animateBackground?: boolean;
  fxAnimation?: { transitionType: string; duration: number; animateBackground: boolean; stageDisplayFxEnabled?: boolean; };
    outputMode?: 'fullscreen' | 'lowerThird';
  theme?: Theme | null;
  activeAlert?: Alert | null;
  transcription?: string;
  blackout?: boolean;
  settings?: Partial<AppSettings>;
  /**
   * Whether an idle screen shows standby media. Turn off to leave screens black between items.
   */
  showStandbyBrand?: boolean;
  standbyMedia?: { url: string; type: 'image' | 'video'; name?: string } | null;
  /**
   * The logo screen is holding the display. The scene is deliberately not
   * painted, so whatever was sent while the logo is up waits behind it and is
   * revealed — unchanged, without re-sending — when the logo comes down.
   */
  logoActive?: boolean;
  mode?: 'fullscreen' | 'lowerThird';
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontColor?: string;
  textAlign?: 'left' | 'center' | 'right';
  referenceColor?: string;
  referenceFontSize?: number;
  showTranslation?: boolean;
  showReference?: boolean;
  dualVersionTextAlign?: 'left' | 'center' | 'right';
  dualLayout?: 'vertical' | 'horizontal';
  bgVideo?: string;
  bgCustomImage?: string;
  bgFill?: string;
  bgFit?: 'cover' | 'contain' | 'fill';
  bgOpacity?: number;
  bgVideoLoop?: boolean;
  /** The operator's transport for this surface's video background. */
  videoTransport?: VideoTransport | null;
}

interface ProgramSurfaceProps {
  state: ProgramSurfaceState;
  preview?: boolean;
  /**
   * This surface is the one the room hears. Exactly one surface may be, or the
   * same clip arrives through two speakers a few milliseconds apart and reads
   * as a doubled, hollow sound. The audience window owns it when it is open;
   * otherwise the operator's Program pane does. Preview panes, thumbnails and
   * theme previews never do.
   */
  audioOwner?: boolean;
  assetBaseUrl?: string;
  className?: string;
  isExternalDisplay?: boolean;
  /** Reports this surface's video clock back to whoever is driving it. Only
      the one pane the transport is pointed at should pass this — every
      surface playing its own copy would otherwise fight over the readout. */
  onVideoClock?: (clock: { currentTime: number; duration: number }) => void;
  /** The element's real play state. The transport holds intent, the element
      holds truth, and this is how they reconcile — without it a video that
      stops for any reason the transport did not ask for leaves the button
      showing Pause over a still frame. */
  onVideoPlayState?: (playing: boolean) => void;
  /** The fit this surface measured, or null when it has no verse to fit.
      Reported rather than deduced: only this surface knows the box. */
  onFitApplied?: (fit: VerseFit | null) => void;
}

const defaultTheme: Pick<ProgramSurfaceState, 'fontFamily' | 'fontSize' | 'fontWeight' | 'fontColor' | 'textAlign' | 'referenceColor' | 'referenceFontSize'> = {
  fontFamily: 'Poppins',
  fontSize: 0,
  fontWeight: 700,
  fontColor: '#ffffff',
  textAlign: 'center',
  referenceColor: '#e8541a',
  referenceFontSize: 0,
};

/** Auto-fit never takes the verse below this, so even a very long passage
    stays legible (and a theme set to a huge size can still shrink far enough). */
const MIN_FIT_PX = 6;

/** Below these, the verse is on the frame but no longer read from the back of
    a room at 1080p: the fit kept it from overflowing, and the passage is still
    too long for one frame. In the surface's own 1920×1080 space, so the
    operator's Program pane and the projector are talking about one number. */
export const READABLE_TEXT_PX = { fullscreen: 20, lowerThird: 14 } as const;

/** The size auto-fit settled on, reported to whoever hosts the surface. The
    dock is a few hundred pixels wide, so a verse that is unreadable on the
    wall only looks small there — it cannot measure this for itself. */
export interface VerseFit {
  mode: 'fullscreen' | 'lowerThird';
  scale: number;
  /** What the projector renders: the configured size after the fit. */
  textPx: number;
  /** The size the theme asked for, before the fit reduced it. Reported rather
      than reconstructed from textPx / scale: the fit rounds its scale, so the
      division comes back a hair off and a caller comparing it against the
      readable floor would need a tolerance to avoid blaming the wrong cause. */
  basePx: number;
}

/** A lower third may use three fifths of the frame before auto-fit starts
    reducing it; past that it has stopped being a lower third. */
const LOWER_THIRD_MAX_HEIGHT = '60%';

/**
 * The largest font scale at which the verse, its translation and its reference
 * all fit inside the surface, on both axes: height so a long passage does not
 * run past the top and bottom, width so a word with nowhere to break cannot
 * run past the sides. Neither axis is optional — a verse that leaves the frame
 * is unreadable, not a size preference.
 *
 * Measured rather than estimated: line wrapping is discrete, so one ratio tells
 * you roughly where to look but not the biggest size that still fits. Each
 * candidate is applied to the real text nodes and the surface is re-measured;
 * the search keeps the largest candidate that fits. The winning size is left on
 * the nodes, which is also the size React renders into its props, so the frame
 * the browser paints is the frame that was measured.
 */
function fitScaleForVerse(
  container: HTMLElement,
  inner: HTMLElement,
  textNodes: HTMLElement[],
  referenceNodes: HTMLElement[],
  baseTextPx: number,
  baseReferencePx: number,
): number {
  if (textNodes.length === 0 || baseTextPx <= 0) return 1;

  const apply = (scale: number) => {
    for (const node of textNodes) node.style.fontSize = `${baseTextPx * scale}px`;
    for (const node of referenceNodes) node.style.fontSize = `${baseReferencePx * scale}px`;
  };

  /* A lower-third band is as tall as its text until its own ceiling stops it,
     so the room it reports is only the room there is while the text is at its
     fullest. Measure the box before trying anything smaller. */
  apply(1);
  const computed = getComputedStyle(container);
  const horizontalPadding = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.paddingRight) || 0);
  const verticalPadding = (parseFloat(computed.paddingTop) || 0) + (parseFloat(computed.paddingBottom) || 0);
  const availableWidth = container.clientWidth - horizontalPadding;
  const availableHeight = container.clientHeight - verticalPadding;
  if (availableHeight <= 0 || availableWidth <= 0) return 1;

  const fits = () =>
    inner.scrollHeight <= availableHeight + 0.5
    && inner.scrollWidth <= availableWidth + 0.5;

  if (fits()) return 1;

  const floor = Math.min(1, MIN_FIT_PX / baseTextPx);
  let low = floor;
  apply(low);
  if (!fits()) return floor;

  let high = 1;
  while (high - low > 0.002) {
    const middle = (low + high) / 2;
    apply(middle);
    if (fits()) low = middle;
    else high = middle;
  }

  const best = Math.floor(low * 1000) / 1000;
  apply(best);
  return best;
}

export function resolveEffectiveTheme(theme: Theme | null | undefined, sceneType?: string): Theme | undefined {
  if (!theme) return undefined;
  if (theme.linkBibleSong === false) {
    if (sceneType === 'song') {
      return {
        ...theme,
        fullScreen: theme.songFullScreen || theme.fullScreen,
        lowerThird: theme.songLowerThird || theme.lowerThird,
      };
    }
    if (sceneType === 'bible') {
      return {
        ...theme,
        fullScreen: theme.bibleFullScreen || theme.fullScreen,
        lowerThird: theme.bibleLowerThird || theme.lowerThird,
      };
    }
  }
  return theme;
}

function backgroundStyle(state: ProgramSurfaceState, mode: 'fullscreen' | 'lowerThird', assetBaseUrl?: string): React.CSSProperties {
  if (mode === 'lowerThird') {
    return { backgroundColor: 'transparent', backgroundImage: 'none' };
  }
  // When cleared or taken down (no active scene), keep background completely transparent/blank
  if (!state.scene && !state.bgCustomImage && (!state.bgFill || state.bgFill === 'transparent')) {
    return { backgroundColor: 'transparent', backgroundImage: 'none' };
  }
  const activeTheme = resolveEffectiveTheme(state.theme, state.scene?.type);
  if (!state.scene && !activeTheme) {
    return { backgroundColor: 'transparent', backgroundImage: 'none' };
  }
  const rawFit = state.bgFit || state.scene?.background?.fit || (state.scene?.type === 'media' ? 'contain' : 'cover');
  const fit = rawFit === 'fill' ? '100% 100%' : rawFit;
  const opacity = typeof state.bgOpacity === 'number' ? state.bgOpacity : 1;
  const style: React.CSSProperties = {
    backgroundColor: 'transparent',
    backgroundSize: fit,
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
    opacity,
  };

  if (state.bgCustomImage) {
    style.backgroundImage = `url("${assetUrl(state.bgCustomImage, assetBaseUrl).replace(/"/g, '%22')}")`;
  } else if (state.bgFill) {
    if (state.bgFill === 'transparent') {
      style.backgroundColor = 'transparent';
      style.backgroundImage = 'none';
    } else if (state.bgFill.includes('gradient')) {
      style.backgroundImage = state.bgFill;
    } else {
      style.backgroundColor = state.bgFill;
    }
  } else {
    /* The scene's own background wins over the theme's.
     *
     * These were the other way round, and because a theme always carries a
     * fullScreen.backgroundColor, the scene branch below was unreachable: send
     * an image from the media library and the surface painted the theme's flat
     * colour instead. The screen appeared to clear to a colour nobody had
     * picked. Video escaped it only because videoSource() reads the scene
     * directly and never consults the theme — which is why video played and
     * images did not.
     *
     * The theme is the ground a scene sits on when it brings none of its own.
     * A scene that names a background has been given one by the operator, on
     * purpose, and that is the more specific instruction.
     */
    const bg = state.scene?.background;
    const sceneImage = bg?.type === 'image' && bg.mediaUrl;
    const sceneGradient = bg?.type === 'gradient' && bg.gradient;
    const sceneSolid = (bg?.type === 'solid' || (bg?.type as string) === 'color') && bg?.color;
    const sceneTransparent = bg?.type === 'transparent';
    const themeFs = activeTheme?.fullScreen;

    if (sceneImage && bg?.mediaUrl) {
      style.backgroundImage = `url("${assetUrl(bg.mediaUrl as string, assetBaseUrl).replace(/"/g, '%22')}")`;
      if (typeof bg.opacity === 'number') {
        style.opacity = bg.opacity;
      }
    } else if (sceneGradient && bg?.gradient) {
      style.backgroundImage = bg.gradient as string;
      if (typeof bg.opacity === 'number') {
        style.opacity = bg.opacity;
      }
    } else if (sceneSolid && bg?.color) {
      style.backgroundColor = bg.color as string;
      if (typeof bg.opacity === 'number') {
        style.opacity = bg.opacity;
      }
    } else if (sceneTransparent) {
      style.backgroundColor = 'transparent';
      style.backgroundImage = 'none';
      /* A video scene paints no colour here — videoSource() supplies the frame
         and a fill underneath it would only show during the load. */
    } else if (bg?.type === 'video' && bg?.mediaUrl) {
      style.backgroundColor = '#000';
    } else if (themeFs?.backgroundMediaType === 'image' && themeFs.backgroundMediaUrl) {
      style.backgroundImage = `url("${assetUrl(themeFs.backgroundMediaUrl, assetBaseUrl).replace(/"/g, '%22')}")`;
      if (themeFs.backgroundFit) {
        style.backgroundSize = themeFs.backgroundFit === 'fill' ? '100% 100%' : themeFs.backgroundFit;
      }
      if (typeof themeFs.backgroundOpacity === 'number') {
        style.opacity = themeFs.backgroundOpacity;
      }
    } else if (themeFs?.backgroundMediaType === 'video' && themeFs.backgroundMediaUrl) {
      style.backgroundColor = '#000';
      if (typeof themeFs.backgroundOpacity === 'number') {
        style.opacity = themeFs.backgroundOpacity;
      }
    } else if (themeFs?.backgroundType === 'transparent' || themeFs?.background === 'transparent' || themeFs?.backgroundColor === 'transparent') {
      style.backgroundColor = 'transparent';
      style.backgroundImage = 'none';
      if (typeof themeFs?.backgroundOpacity === 'number') {
        style.opacity = themeFs.backgroundOpacity;
      }
    } else if (themeFs?.background) {
      if (themeFs.background.includes('gradient')) style.backgroundImage = themeFs.background;
      else style.backgroundColor = themeFs.background;
      if (typeof themeFs.backgroundOpacity === 'number') {
        style.opacity = themeFs.backgroundOpacity;
      }
    } else if (themeFs?.backgroundColor) {
      style.backgroundColor = themeFs.backgroundColor;
      if (typeof themeFs.backgroundOpacity === 'number') {
        style.opacity = themeFs.backgroundOpacity;
      }
    } else {
      style.backgroundColor = '#000000';
    }
  }

  return style;
}

function lowerThirdBandStyle(lt: LowerThirdTheme | undefined, sceneBg?: Background, assetBaseUrl?: string): React.CSSProperties {
  let style: React.CSSProperties = {};
  if (sceneBg && sceneBg.type && (sceneBg.type as string) !== 'theme') {
    if (sceneBg.type === 'solid' || (sceneBg.type as string) === 'color') {
      style = {
        backgroundColor: sceneBg.color || '#000000',
        backgroundImage: 'none',
      };
    } else if (sceneBg.type === 'gradient' && sceneBg.gradient) {
      style = {
        backgroundImage: sceneBg.gradient,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      };
    } else if (sceneBg.type === 'image' && sceneBg.mediaUrl) {
      const mediaUrl = assetUrl(sceneBg.mediaUrl, assetBaseUrl);
      const fit = sceneBg.fit === 'fill' ? '100% 100%' : (sceneBg.fit || 'cover');
      style = {
        backgroundColor: '#000000',
        backgroundImage: `url("${mediaUrl.replace(/"/g, '%22')}")`,
        backgroundSize: fit,
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      };
    } else if (sceneBg.type === 'video' && sceneBg.mediaUrl) {
      style = {
        backgroundColor: '#000000',
        backgroundImage: 'none',
      };
    } else if (sceneBg.type === 'transparent') {
      style = { background: 'transparent', backgroundColor: 'transparent', backgroundImage: 'none' };
    }
    if (typeof sceneBg.opacity === 'number') {
      style.opacity = sceneBg.opacity;
    }
    return style;
  }

  const mediaUrl = lt?.backgroundMediaUrl ? assetUrl(lt.backgroundMediaUrl, assetBaseUrl) : '';
  const hasImage = Boolean(mediaUrl && lt?.backgroundMediaType === 'image');
  const hasVideo = Boolean(mediaUrl && lt?.backgroundMediaType === 'video');
  const fit = lt?.backgroundFit === 'fill' ? '100% 100%' : (lt?.backgroundFit || 'cover');

  if (hasImage) {
    style = {
      backgroundColor: '#000000',
      backgroundImage: `url("${mediaUrl.replace(/"/g, '%22')}")`,
      backgroundSize: fit,
      backgroundPosition: 'center',
      backgroundRepeat: 'no-repeat',
    };
  } else if (hasVideo) {
    style = { backgroundColor: '#000000', backgroundImage: 'none' };
  } else if (lt?.backgroundType === 'transparent' || lt?.background === 'transparent' || lt?.backgroundColor === 'transparent') {
    style = { background: 'transparent', backgroundColor: 'transparent', backgroundImage: 'none' };
  } else if (lt?.background) {
    if (lt.background.includes('gradient')) style = { backgroundImage: lt.background, backgroundSize: 'cover', backgroundPosition: 'center' };
    else style = { backgroundColor: lt.background };
  } else if (lt?.backgroundColor) {
    style = { backgroundColor: lt.backgroundColor };
  } else {
    style = { background: 'linear-gradient(135deg, rgba(10, 18, 32, .94), rgba(37, 52, 78, .94))' };
  }

  if (typeof lt?.backgroundOpacity === 'number') {
    style.opacity = lt.backgroundOpacity;
  }

  return style;
}

function lowerThirdBandMedia(
  lt: LowerThirdTheme | undefined,
  sceneBg?: Background,
  assetBaseUrl?: string,
  animateBg?: boolean,
  animCss?: string
) {
  const animStyle = animateBg ? { animation: animCss } : { animation: 'none' };
  if (sceneBg && sceneBg.type === 'video' && sceneBg.mediaUrl) {
    const ytId = parseYouTubeId(sceneBg.mediaUrl);
    if (ytId) {
      return (
        <iframe
          key={animateBg ? `${sceneBg.mediaUrl}-lt-yt` : 'static-lt-yt'}
          className="program-lt-media"
          src={`https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1&mute=1&loop=1&playlist=${ytId}&controls=0`}
          title="Motion Background"
          style={{ border: 'none', pointerEvents: 'none', opacity: typeof sceneBg.opacity === 'number' ? sceneBg.opacity : 1, ...animStyle }}
        />
      );
    }
    const mediaUrl = assetUrl(sceneBg.mediaUrl, assetBaseUrl);
    const fit = sceneBg.fit === 'contain' ? 'contain' : sceneBg.fit === 'fill' ? 'fill' : 'cover';
    return (
      <video
        key={animateBg ? `${sceneBg.mediaUrl}-lt-video` : 'static-lt-video'}
        className="program-lt-media"
        src={mediaUrl}
        autoPlay
        preload="auto"
        muted
        loop={sceneBg.loop !== false}
        playsInline
        onCanPlay={(e) => { void e.currentTarget.play().catch(() => {}); }}
        style={{ objectFit: fit, opacity: typeof sceneBg.opacity === 'number' ? sceneBg.opacity : 1, ...animStyle }}
      />
    );
  }

  if (sceneBg && sceneBg.type && (sceneBg.type as string) !== 'theme') {
    return null;
  }

  const rawUrl = lt?.backgroundMediaUrl ? assetUrl(lt.backgroundMediaUrl, assetBaseUrl) : '';
  if (!rawUrl || lt?.backgroundMediaType !== 'video') return null;
  const ytId = parseYouTubeId(rawUrl);
  if (ytId) {
    return (
      <iframe
        key={animateBg ? `${rawUrl}-lt-yt` : 'static-lt-yt'}
        className="program-lt-media"
        src={`https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1&mute=1&loop=1&playlist=${ytId}&controls=0`}
        title="Motion Background"
        style={{ border: 'none', pointerEvents: 'none', opacity: typeof lt?.backgroundOpacity === 'number' ? lt.backgroundOpacity : 1, ...animStyle }}
      />
    );
  }
  const mediaUrl = rawUrl;
  const fit = lt?.backgroundFit === 'contain' ? 'contain' : lt?.backgroundFit === 'fill' ? 'fill' : 'cover';
  return (
    <video
      key={animateBg ? `${mediaUrl}-lt-video` : 'static-lt-video'}
      className="program-lt-media"
      src={mediaUrl}
      autoPlay
      preload="auto"
      muted
      loop={lt?.backgroundLoop !== false}
      playsInline
      onCanPlay={(e) => { void e.currentTarget.play().catch(() => {}); }}
      style={{ objectFit: fit, opacity: typeof lt?.backgroundOpacity === 'number' ? lt.backgroundOpacity : 1, ...animStyle }}
    />
  );
}

function fullscreenJustify(value: FullScreenTheme['verticalAlign'] | undefined) {
  if (value === 'top') return 'flex-start';
  if (value === 'bottom') return 'flex-end';
  return 'center';
}

function alignmentJustify(value: ProgramSurfaceState['textAlign'] | undefined) {
  if (value === 'left') return 'flex-start';
  if (value === 'right') return 'flex-end';
  return 'center';
}

function videoSource(state: ProgramSurfaceState, assetBaseUrl?: string) {
  if (state.bgVideo) return assetUrl(state.bgVideo, assetBaseUrl);
  const bg = state.scene?.background;
  if (bg?.type === 'video' && bg.mediaUrl) return assetUrl(bg.mediaUrl, assetBaseUrl);
  /* A scene that brings any background of its own has answered this — falling
     through to the theme's clip here would run it underneath a still the
     operator deliberately put on screen. Only a scene with no background at all
     takes the theme's.

     Because this src is the theme's, it does not change as scenes do, and the
     <video> below keeps its DOM node: the loop plays unbroken across takes and
     slide advances for as long as the theme holds. */
  if (!bg) {
    const activeTheme = resolveEffectiveTheme(state.theme, state.scene?.type);
    const themeFs = activeTheme?.fullScreen;
    if (themeFs?.backgroundMediaType === 'video' && themeFs.backgroundMediaUrl) {
      return assetUrl(themeFs.backgroundMediaUrl, assetBaseUrl);
    }
  }
  return '';
}

/** Where the programme's clip sits while the logo holds the picture. It keeps
    playing there — a clip that is never unmounted never loses its place — but
    is one pixel, invisible and out of the way: only the logo is seen. */
const HIDDEN_CLIP_STYLE: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 0,
  right: 'auto',
  bottom: 'auto',
  width: 1,
  height: 1,
  opacity: 0,
  pointerEvents: 'none',
};

/** The YouTube player URL for a background clip. One builder, because the
    surface's embed and the audio-only copy the hold mounts must ask for the
    same player — a differing parameter is a silent difference in what plays. */
function youTubeEmbedSrc(id: string, muted: boolean) {
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=${muted ? 1 : 0}`
    + `&loop=1&playlist=${id}&controls=0&modestbranding=1&rel=0&iv_load_policy=3`;
}

function songCredit(scene: Scene) {
  const credit = scene.content?.songCredit;
  if (!credit) return '';
  return [credit.title, credit.author, credit.copyright, credit.ccli ? `CCLI ${credit.ccli}` : ''].filter(Boolean).join(' · ');
}

function contentFromScene(scene: Scene | null | undefined) {
  if (!scene) return null;
  return scene.content || null;
}

/* How long a taken-down alert stays in the DOM: the exit itself, after which
   it has nothing left to show. Equal to the exit durations in the stylesheet. */
const ALERT_EXIT_MS = 300;

/**
 * The alert to paint, and whether it is on its way out.
 *
 * Take Down is the one exit the audience is already watching, so it is the one
 * that must not be a cut: when the store clears `activeAlert` this keeps the
 * last one for the length of its exit and lets the stylesheet lower it out of
 * the frame. Every output gets that for free — the audience window, the OBS
 * page and the stage are handed a null alert and hold their own copy.
 */
function useAlertExit(alert: Alert | null | undefined) {
  const [view, setView] = useState<{ alert: Alert; leaving: boolean } | null>(
    alert ? { alert, leaving: false } : null
  );

  useEffect(() => {
    if (alert) {
      setView({ alert, leaving: false });
      return;
    }
    setView((current) => (current ? { ...current, leaving: true } : current));
    const timer = window.setTimeout(() => setView(null), ALERT_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [alert]);

  return view;
}

/**
 * Paces one pass of the ticker from the text the surface actually draws.
 *
 * A pass is the distance the message must cover — the bar plus the message —
 * covered at a fixed speed, so a long announcement no longer races a short one.
 * Only the surface knows that distance (a scaled preview and a font change move
 * it), so it measures, and hands the number to the store so a loop count is
 * that many real passes rather than an assumption.
 */
function useTickerPass(alert: Alert | null | undefined) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [pass, setPass] = useState<{ seconds: number; start: number } | null>(null);
  const reportPassSeconds = useAppStore((s) => s.setAlertPassSeconds);
  const crawl = alert && alert.animation === 'crawl' ? alert : null;

  useLayoutEffect(() => {
    if (!crawl) {
      setPass(null);
      return;
    }
    const track = trackRef.current;
    const text = textRef.current;
    if (!track || !text) return;
    const measure = () => {
      const vertical = crawl.direction === 'vertical';
      const distance = (vertical ? track.clientHeight : track.clientWidth)
        + (vertical ? text.scrollHeight : text.scrollWidth);
      const next = {
        seconds: passSeconds(distance, crawl),
        start: vertical ? distance / 2 : track.clientWidth,
      };
      setPass((current) => (
        current && Math.abs(current.seconds - next.seconds) < 0.01 && current.start === next.start
          ? current
          : next
      ));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    observer.observe(text);
    return () => observer.disconnect();
  }, [crawl?.id, crawl?.text, crawl?.direction, crawl?.speed]);

  useEffect(() => {
    if (crawl && pass) reportPassSeconds(crawl.id, pass.seconds);
  }, [crawl?.id, pass, reportPassSeconds]);

  const style = pass
    ? ({
        animationDuration: `${pass.seconds}s`,
        '--ticker-start': `${pass.start}px`,
      } as React.CSSProperties)
    : undefined;

  return { trackRef, textRef, style };
}

/**
 * Memoised because the operator's zoom and pan live in PreviewProgramView's
 * state: without this, dragging the scale slider re-rendered both surfaces on
 * every tick even though only the wrapper's transform had changed. Callers must
 * pass a stable `state` object for this to bite.
 */
export const ProgramSurface = memo(function ProgramSurface({ state, preview = false, audioOwner = false, assetBaseUrl = '', className = '', onVideoClock, onVideoPlayState, onFitApplied }: ProgramSurfaceProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /* What this surface's audio should be, as decided by ownership. The play
     fallback mutes only to get past an autoplay block, then reads this to put
     the element back to what the rule said — a fallback that lasted would
     silence the one surface that is supposed to be heard. */
  const shouldMuteRef = useRef(true);
  const [videoLoadError, setVideoLoadError] = useState(false);
  /* The logo screen holds the display: it paints the standby screen and none
     of the scene that was sent while it is up. Dropping the flattened scene
     fields as well as the scene keeps its picture or motion background from
     showing through the logo. */
  const logoHold = Boolean(state.logoActive);
  const surfaceState = logoHold
    ? { ...state, scene: null, bgCustomImage: undefined, bgFill: undefined, bgVideo: undefined, bgMotion: undefined }
    : state;
  const transport = state.videoTransport;
  /* The programme's clip, and the clip the hold paints behind the logo.
   *
   * The hold used to drop the scene from what the surface shows, which took the
   * scene's media element with it: the picture went, and the sound with it.
   * A second, audio-only element playing the same source brought the sound back
   * but started the clip over, and a YouTube background could only be restarted
   * that way, never resumed.
   *
   * So the scene's element is not dropped. It keeps the scene's own source and
   * is taken out of the picture for the length of the hold: an element that is
   * never unmounted never loses its place, so a file clip carries on from where
   * it was and a YouTube player is never told to start again. Only the picture
   * is held.
   *
   * A scene that brings no clip of its own was already playing the theme's, and
   * that is the clip the hold keeps, unchanged. */
  const liveClip = videoSource(state, assetBaseUrl);
  const groundClip = logoHold ? videoSource(surfaceState, assetBaseUrl) : '';
  /* The theme's clip comes up behind the logo only when the scene brought a
     clip of its own; otherwise the programme's clip already is the theme's. */
  const showGroundClip = logoHold && Boolean(groundClip) && groundClip !== liveClip;
  const hideProgramClip = logoHold && Boolean(liveClip) && liveClip !== groundClip;
  const alertView = useAlertExit(state.activeAlert);
  const shownAlert = logoHold ? undefined : alertView?.alert;
  const alertLeaving = alertView?.leaving ?? false;
  const ticker = useTickerPass(shownAlert);

  const fsContainerRef = useRef<HTMLDivElement | null>(null);
  const fsInnerRef = useRef<HTMLDivElement | null>(null);
  const [fsScale, setFsScale] = useState(1);

  const ltRef = useRef<HTMLDivElement | null>(null);
  const ltInnerRef = useRef<HTMLDivElement | null>(null);
  const [ltScale, setLtScale] = useState(1);

  /* The fit is measured against the box the surface has, and two things change
     that box without re-rendering this component: a frame that had no size when
     it was first laid out (a dock panel whose tab is inactive, the stage's
     program pane while it is hidden in confidence mode) and a frame that is
     resized afterwards. Either way the scale fitted for the old box would stay
     put, and a long verse would spill past the frame vertically — the case the
     fit exists for. Watch the surface's own box and re-measure when it changes.

     The surface is watched rather than the text container because a lower third
     is only as tall as its text: measuring that would feed the fit back into
     its own input, and the band would grow to its ceiling on every refit. */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [boxEpoch, setBoxEpoch] = useState(0);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let box = `${el.clientWidth}x${el.clientHeight}`;
    const observer = new ResizeObserver(() => {
      const next = `${el.clientWidth}x${el.clientHeight}`;
      if (next === box) return;
      box = next;
      setBoxEpoch((epoch) => epoch + 1);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* Web fonts land after the first layout, and their metrics decide where the
     lines break. Refit when they do, or a measurement taken in the fallback
     face can leave a long verse one line too tall once the real font arrives. */
  const [fontEpoch, setFontEpoch] = useState(0);
  useEffect(() => {
    let alive = true;
    const refit = () => { if (alive) setFontEpoch((epoch) => epoch + 1); };
    void document.fonts?.ready.then(refit).catch(() => {});
    document.fonts?.addEventListener?.('loadingdone', refit);
    return () => {
      alive = false;
      document.fonts?.removeEventListener?.('loadingdone', refit);
    };
  }, []);

  useEffect(() => {
    setVideoLoadError(false);
  }, [liveClip]);

  /* Play state follows the operator. Ensured video playback for both preview and program */
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (!transport || transport.playing) {
      void el.play().catch(() => {
        // Fallback to muted playback if browser policies block unmuted autoplay,
        // then restore what ownership asked for once it is running.
        if (el.muted) return;
        el.muted = true;
        void el.play()
          .then(() => { el.muted = shouldMuteRef.current; })
          .catch(() => {});
      });
    } else {
      el.pause();
    }
  }, [transport?.playing, transport?.target, liveClip]);

  /* Seeks fire on the nonce, not the value: dropping the playhead on the same
     second twice has to move the video twice. */
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !transport || transport.seekTo === null) return;
    if (Number.isFinite(transport.seekTo)) el.currentTime = transport.seekTo;
  }, [transport?.seekNonce]);

  const scene = surfaceState.scene || null;

  /* Audio output device routing, mute state & master volume. The element is the
     scene's own even while the logo holds the picture, so the scene's own mute
     switch decides: a hold must neither silence a scene nor make a muted one
     audible. */
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    /* A surface that is not the room's output is silent, whatever the scene
       says: the clip is already being heard through the surface that is. The
       one exception is a preview with its own cue device, which is a separate
       output on purpose — the booth listening on headphones while the room
       hears the programme. */
    const sceneMuted = state.scene?.background?.muted;
    const cueOwner = preview && Boolean(state.settings?.audioCueDeviceId);
    /* Ownership decides first. A transport asked to unmute must not turn a copy
       into a second audible element: only the owner consults the mute setting,
       and every other copy is silent regardless of what that setting says. */
    const shouldMute = Boolean((audioOwner || cueOwner) ? (sceneMuted ?? transport?.muted ?? false) : true);
    shouldMuteRef.current = shouldMute;
    el.muted = shouldMute;
    if (!el.muted) {
      attachAudioOutputSink(el, preview ? state.settings?.audioCueDeviceId : state.settings?.audioOutputDeviceId);
    }
    const masterVol = (state.settings?.audioMasterVolume ?? 100) / 100;
    const transportVol = transport?.volume !== undefined ? transport.volume : 1.0;
    el.volume = Math.max(0, Math.min(1, masterVol * transportVol));
  }, [
    preview,
    audioOwner,
    state.scene?.background?.muted,
    transport?.muted,
    transport?.volume,
    state.settings?.audioOutputDeviceId,
    state.settings?.audioCueDeviceId,
    state.settings?.audioMasterVolume,
  ]);

  const mode = state.outputMode || state.mode || 'fullscreen';
  const activeTheme = resolveEffectiveTheme(state.theme, scene?.type);
  const themeSection = mode === 'lowerThird' ? activeTheme?.lowerThird : activeTheme?.fullScreen;
  const content = contentFromScene(scene);
  const secondaryVerse = content?.secondaryVerse;
  const isCompare = Boolean(secondaryVerse?.text);
  const baseRef = (content?.reference || '').replace(/\s*\([^)]*\/[^)]*\)\s*$/, '').trim();
  const primaryVersionTag = content?.version ? content.version.split('/')[0] : '';
  const secondaryVersionTag = secondaryVerse?.version || (content?.version && content.version.includes('/') ? content.version.split('/')[1] : '');

  const bibleOptions = activeTheme?.bibleOptions;
  const showVersion = state.showTranslation !== undefined ? state.showTranslation : (bibleOptions?.showVersion !== false);
  const refOptions = {
    showVersion,
    shortenVersions: bibleOptions?.shortenVersions !== false,
    shortenBooks: Boolean(bibleOptions?.shortenBooks),
  };

  const formattedRef = content?.reference
    ? formatBibleReference(content.reference, primaryVersionTag, refOptions)
    : '';

  const primaryRef = isCompare
    ? formatBibleReference(content?.reference || baseRef, primaryVersionTag, refOptions)
    : formattedRef;

  const secondaryRef = isCompare
    ? formatBibleReference(secondaryVerse?.reference || baseRef, secondaryVersionTag, refOptions)
    : (secondaryVerse?.reference ? formatBibleReference(secondaryVerse.reference, secondaryVersionTag, refOptions) : undefined);
  const fontFamily = state.fontFamily || themeSection?.fontFamily || defaultTheme.fontFamily;
  const fontWeight = state.fontWeight || themeSection?.fontWeight || defaultTheme.fontWeight;
  const fontColor = state.fontColor || themeSection?.fontColor || defaultTheme.fontColor;
  const textAlign = state.textAlign || themeSection?.textAlign || defaultTheme.textAlign;
  
  const syncRefColor = themeSection?.syncRefColor;
  const referenceColor = syncRefColor
    ? fontColor
    : (state.referenceColor || themeSection?.referenceColor || activeTheme?.lowerThird?.accentColor || defaultTheme.referenceColor);

  const shadowEnabled = themeSection?.textShadowEnabled;
  const shadowLevel = themeSection?.textShadowLevel || 'medium';
  const shadowColor = themeSection?.textShadowColor || 'rgba(0,0,0,0.85)';
  const shadowBlur = typeof themeSection?.textShadowBlur === 'number' ? themeSection.textShadowBlur : (shadowLevel === 'heavy' ? 12 : shadowLevel === 'subtle' ? 3 : 6);
  const shadowCss = shadowEnabled ? `0px 2px ${shadowBlur}px ${shadowColor}` : undefined;

  const showReference = state.showReference !== false && scene?.type !== 'presentation' && scene?.type !== 'song';
  const showStageBackground = !scene || mode === 'fullscreen';

  const fsWidth = activeTheme?.fullScreen?.width ?? 92;
  const themeRefFontSize = mode === 'lowerThird' ? activeTheme?.lowerThird?.referenceFontSize : activeTheme?.fullScreen?.referenceFontSize;
  /* Auto-fit is a claim about the whole surface — verse, translation and
     reference. These are the sizes the operator configured; the measured scale
     only ever reduces them, and only as far as the content actually needs. */
  const configuredTextPx = state.fontSize ?? themeSection?.fontSize ?? 0;
  const textBasePx = configuredTextPx > 0 ? configuredTextPx : (mode === 'lowerThird' ? 44 : 76);
  const configuredReferencePx = state.referenceFontSize ?? themeRefFontSize ?? 0;
  const referenceBasePx = configuredReferencePx > 0 ? configuredReferencePx : 28;
  const fitScale = mode === 'lowerThird' ? ltScale : fsScale;
  const textStyle: React.CSSProperties = {
    fontFamily,
    fontSize: `${textBasePx * fitScale}px`,
    fontWeight,
    color: fontColor,
    textAlign,
    textShadow: shadowCss,
    lineHeight: mode === 'fullscreen' ? activeTheme?.fullScreen?.lineHeight : undefined,
    width: '100%',
    maxWidth: '100%',
    boxSizing: 'border-box',
  };
  const refStyle: React.CSSProperties = {
    fontFamily,
    fontSize: `${referenceBasePx * fitScale}px`,
    color: referenceColor,
    fontWeight,
    textShadow: shadowCss,
  };
  const fxAnim = resolveFxAnimation(
    scene?.transition || state.fxAnimation || (state as any).transitionConfig,
    scene?.animateBackground,
    state.animateBackground
  );

  /* Whoever supplies the clip supplies the answer: the scene's own loop flag,
     or the theme's when the scene brings no background. The flattened
     `bgVideoLoop` is false while idle, which stopped a theme motion clip at its
     last frame on the standby and logo screens — the ground stopped moving. */
  /* The loop flag is the sent scene's, not the hold's blank one: while the logo
     holds the picture the element is still the programme's scene playing on. */
  const videoLoop = resolveBgVideoLoop(state.scene?.background, activeTheme);
  const visibleYouTubeId = liveClip ? parseYouTubeId(liveClip) : null;
  const groundYouTubeId = groundClip ? parseYouTubeId(groundClip) : null;
  /* A clip the operator clicked keeps its element across takes of that same
     clip: remounting it re-fetched and re-buffered the file, which is the delay
     between the click and the first frame on the screen. A new scene with a new
     source still gets a new element, and the theme's motion background still
     restarts its animation per scene.

     The key is built from the sent scene and the programme's own clip, not from
     what the surface is showing: a hold blanks the shown scene, and a key that
     followed it would remount the element at the moment of the hold — dropping
     the place in the clip this element is kept mounted to keep. */
  const videoKey = state.scene?.type === 'media'
    ? `${liveClip}-fs-video`
    : (fxAnim.animateBg ? (state.scene?.id ? `${state.scene.id}-fs-video` : 'fs-video') : 'static-fs-video');

  const fsOffsetX = activeTheme?.fullScreen?.offsetX || 0;
  const fsOffsetY = activeTheme?.fullScreen?.offsetY || 0;
  const fullscreenStyle: React.CSSProperties = {
    justifyContent: fullscreenJustify(activeTheme?.fullScreen?.verticalAlign),
    textAlign,
    transform: [
      fsOffsetX ? `translateX(${fsOffsetX}px)` : '',
      fsOffsetY ? `translateY(${fsOffsetY}px)` : '',
    ].filter(Boolean).join(' ') || undefined,
    animation: fxAnim.css,
  };
  const refRowStyle: React.CSSProperties = {
    justifyContent: alignmentJustify(textAlign),
    textAlign,
    width: '100%',
  };

  const ltPos = activeTheme?.lowerThird?.position || 'bottom-center';
  const isTop = ltPos.startsWith('top') || activeTheme?.lowerThird?.anchor === 'top';
  const isLeft = ltPos.includes('left');
  const isRight = ltPos.includes('right');
  const isCentered = !isLeft && !isRight;

  const ltOffsetX = activeTheme?.lowerThird?.offsetX ?? 0;
  const ltOffsetY = activeTheme?.lowerThird?.offsetY ?? 0;
  const ltWidth = activeTheme?.lowerThird?.width ?? 75;

  let ltLeft: string | undefined = undefined;
  let ltRight: string | undefined = undefined;
  let baseTranslateX = '';

  if (isCentered) {
    ltLeft = '50%';
    baseTranslateX = 'translateX(-50%)';
  } else if (isLeft) {
    ltLeft = '4%';
    ltRight = 'auto';
  } else if (isRight) {
    ltRight = '4%';
    ltLeft = 'auto';
  }

  const ltTransform = [
    baseTranslateX,
    ltOffsetX ? `translateX(${ltOffsetX}px)` : '',
    ltOffsetY ? `translateY(${ltOffsetY}px)` : '',
  ].filter(Boolean).join(' ') || undefined;

  const isHorizontalDual = (scene?.content?.dualLayout || state.dualLayout || activeTheme?.bibleOptions?.dualLayout) === 'horizontal';
  /* Scripture is fitted to its box on both axes and there is no switch for it:
     a verse that runs off the frame is one the room cannot read. Two controls
     used to offer to turn that off, and neither described anything real. The
     Bible "Shrink to Fit" toggle held the height but let a long word run off
     the sides. The Auto Resize select's "Grow to Fit" did nothing at all, and
     its "None" was the same sideways overflow by another name. Both are gone;
     a saved theme still carrying autoResize or bibleOptions.autoShrink is
     ignored, so nothing can put the text back outside the frame. */
  const dualTextAlign = state.dualVersionTextAlign || 'left';

  /* The latest callback in a ref: a new identity from the host must not make
     these effects measure again — the fit is eleven passes of reflow. */
  const reportFitRef = useRef(onFitApplied);
  useLayoutEffect(() => {
    reportFitRef.current = onFitApplied;
  });

  useLayoutEffect(() => {
    if (mode !== 'fullscreen') return;
    const container = fsContainerRef.current;
    const inner = fsInnerRef.current;
    if (!container || !inner) {
      reportFitRef.current?.(null);
      return;
    }

    /* A presentation slide is one fixed type specimen rather than a block of
       scripture, so it keeps the ratio fit it has always had: there is no
       single font size in it to shrink. Its type is transformed, not sized,
       so there is no verse size for the dock to judge either. */
    if (content?.html) {
      reportFitRef.current?.(null);
      inner.style.transform = 'none';
      const availableHeight = container.clientHeight - 64;
      const availableWidth = container.clientWidth - 100;
      let next = 1;
      if (
        availableHeight > 0 &&
        availableWidth > 0 &&
        (inner.scrollHeight > availableHeight || inner.scrollWidth > availableWidth)
      ) {
        const factor = Math.min(availableHeight / inner.scrollHeight, availableWidth / inner.scrollWidth, 1);
        next = Math.max(0.35, Math.floor(factor * 96) / 100);
      }
      inner.style.transform = next < 1 ? `scale(${next})` : '';
      setFsScale(next);
      return;
    }

    const textNodes = Array.from(
      inner.querySelectorAll<HTMLElement>('.program-main-text, .typed-words-wrapper'),
    );
    const referenceNodes = Array.from(
      inner.querySelectorAll<HTMLElement>('.program-ref-row span'),
    );
    const scale = fitScaleForVerse(container, inner, textNodes, referenceNodes, textBasePx, referenceBasePx);
    setFsScale(scale);
    reportFitRef.current?.({ mode: 'fullscreen', scale, textPx: textBasePx * scale, basePx: textBasePx });
  }, [
    content?.text,
    content?.html,
    content?.songCredit,
    secondaryVerse?.text,
    formattedRef,
    primaryRef,
    secondaryRef,
    mode,
    isCompare,
    isHorizontalDual,
    textBasePx,
    referenceBasePx,
    fsWidth,
    fontFamily,
    fontWeight,
    textAlign,
    dualTextAlign,
    activeTheme?.fullScreen?.lineHeight,
    state.showReference,
    fontEpoch,
    boxEpoch,
  ]);

  useLayoutEffect(() => {
    if (mode !== 'lowerThird') return;
    const container = ltRef.current;
    const inner = ltInnerRef.current;
    /* A word-study card is not a fitted verse, and a surface with no band has
       nothing whose size the dock should judge. */
    if (!container || !inner) {
      reportFitRef.current?.(null);
      return;
    }

    const textNodes = Array.from(
      inner.querySelectorAll<HTMLElement>('.program-lt-text, .typed-words-wrapper'),
    );
    const referenceNodes = Array.from(
      inner.querySelectorAll<HTMLElement>('.program-lt-ref'),
    );
    const scale = fitScaleForVerse(container, inner, textNodes, referenceNodes, textBasePx, referenceBasePx);
    setLtScale(scale);
    reportFitRef.current?.({ mode: 'lowerThird', scale, textPx: textBasePx * scale, basePx: textBasePx });
  }, [
    content?.text,
    content?.songCredit,
    secondaryVerse?.text,
    formattedRef,
    primaryRef,
    secondaryRef,
    mode,
    isCompare,
    isHorizontalDual,
    textBasePx,
    referenceBasePx,
    fontFamily,
    fontWeight,
    textAlign,
    dualTextAlign,
    state.showReference,
    fontEpoch,
    boxEpoch,
  ]);

  const transStyle = state.transition?.active
    ? getTransitionStyle(state.transition.type, state.transition.progress)
    : null;

  return (
    <div ref={rootRef} className={`program-surface ${mode === 'lowerThird' ? 'program-surface-lt' : 'program-surface-full'} ${preview ? 'program-surface-preview' : ''} ${className}`}>
      {mode === 'fullscreen' && showStageBackground && (
        <div
          key={fxAnim.animateBg ? (scene?.id ? `${scene.id}-fs-bg` : 'fs-bg') : 'static-fs-bg'}
          className="program-surface-bg"
          style={{
            ...backgroundStyle(surfaceState, mode, assetBaseUrl),
            ...(fxAnim.animateBg ? { animation: fxAnim.css } : { animation: 'none' }),
          }}
        />
      )}
      {mode === 'fullscreen' && showStageBackground && liveClip && !videoLoadError && (
        visibleYouTubeId ? (
          <iframe
            key={`program-clip-${liveClip}`}
            className="program-surface-video"
            src={youTubeEmbedSrc(visibleYouTubeId, Boolean(!audioOwner || transport?.muted || state.scene?.background?.muted))}
            title="Motion Background Video"
            allow="autoplay; encrypted-media"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              border: 'none',
              pointerEvents: 'none',
              objectFit: 'cover',
              zIndex: 1,
              ...(fxAnim.animateBg ? { animation: fxAnim.css } : { animation: 'none' }),
              ...(hideProgramClip ? HIDDEN_CLIP_STYLE : null),
            }}
          />
        ) : (
          <video
            key={videoKey}
            ref={videoRef}
            className="program-surface-video"
            src={liveClip}
            autoPlay
            preload="auto"
            loop={videoLoop}
            playsInline
            onCanPlay={(e) => {
              void e.currentTarget.play().catch(() => {});
            }}
            onError={(e) => {
              console.warn('[ProgramSurface] Failed to load background video source, gracefully falling back to theme ground:', liveClip, e);
              setVideoLoadError(true);
            }}
            onPlay={() => onVideoPlayState?.(true)}
            onPause={(e) => {
              const el = e.currentTarget;
              const ranOut = el.ended
                || (Number.isFinite(el.duration) && el.duration > 0 && el.currentTime >= el.duration - 0.25);
              if (ranOut || !transport?.playing) {
                onVideoPlayState?.(false);
                return;
              }
              void el.play().catch(() => {});
            }}
            onLoadedMetadata={(e) => onVideoClock?.({
              currentTime: e.currentTarget.currentTime,
              duration: Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0,
            })}
            onTimeUpdate={(e) => onVideoClock?.({
              currentTime: e.currentTarget.currentTime,
              duration: Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0,
            })}
            style={{
              objectFit: (state.bgFit || state.scene?.background?.fit || (state.scene?.type === 'media' ? 'contain' : 'cover')) === 'contain'
                ? 'contain'
                : (state.bgFit || state.scene?.background?.fit || (state.scene?.type === 'media' ? 'contain' : 'cover')) === 'fill'
                ? 'fill'
                : 'cover',
              ...(fxAnim.animateBg ? { animation: fxAnim.css } : { animation: 'none' }),
              ...(hideProgramClip ? HIDDEN_CLIP_STYLE : null),
            }}
          />
        )
      )}

      {/* The theme's clip comes up behind the logo when the programme's own clip
          is out of the picture: the scenery is not what the hold covers, and the
          standby screen was already moving. It is scenery, so it stays silent —
          the programme is the only sound under a hold. */}
      {mode === 'fullscreen' && showStageBackground && showGroundClip && !videoLoadError && (
        groundYouTubeId ? (
          <iframe
            key={`hold-ground-${groundClip}`}
            className="program-surface-video"
            src={youTubeEmbedSrc(groundYouTubeId, true)}
            title="Motion Background Video"
            allow="autoplay; encrypted-media"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none', pointerEvents: 'none', zIndex: 1 }}
          />
        ) : (
          <video
            key={`hold-ground-${groundClip}`}
            className="program-surface-video"
            src={groundClip}
            autoPlay
            loop
            muted
            playsInline
            style={{ objectFit: 'cover' }}
          />
        )
      )}

      {!scene && Boolean(state.standbyMedia?.url) && (
        state.standbyMedia!.type === 'video' ? (
          <video
            src={assetUrl(state.standbyMedia!.url, assetBaseUrl)}
            autoPlay
            loop
            muted
            playsInline
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              zIndex: 2,
            }}
          />
        ) : (
          <img
            src={assetUrl(state.standbyMedia!.url, assetBaseUrl)}
            alt=""
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              zIndex: 2,
            }}
          />
        )
      )}

      {scene && mode === 'lowerThird' && !content?.wordStudy && (
        <div
          ref={ltRef}
          className="program-lower-third"
          style={{
            borderRadius: typeof activeTheme?.lowerThird?.borderRadius === 'number' ? `${activeTheme.lowerThird.borderRadius}px` : undefined,
            width: ltWidth ? `${ltWidth}%` : undefined,
            left: ltLeft,
            right: ltRight,
            top: isTop ? '5%' : undefined,
            bottom: isTop ? 'auto' : '5%',
            transform: ltTransform,
            textAlign: isCompare ? dualTextAlign : textAlign,
            background: 'transparent',
            padding: typeof activeTheme?.lowerThird?.padding === 'number' ? `${activeTheme.lowerThird.padding}px` : undefined,
            boxSizing: 'border-box',
            /* The band grows with its text; this ceiling is what gives auto-fit
               a finite height to measure against. Without it, a long verse just
               climbs past the top of the frame. */
            maxHeight: LOWER_THIRD_MAX_HEIGHT,
          }}
        >
          <div
            key={fxAnim.animateBg ? (scene?.id ? `${scene.id}-lt-bg` : 'lt-bg') : 'static-lt-bg'}
            className="program-lt-bg-layer"
            style={{
              borderRadius: typeof activeTheme?.lowerThird?.borderRadius === 'number' ? `${activeTheme.lowerThird.borderRadius}px` : undefined,
              ...lowerThirdBandStyle(activeTheme?.lowerThird, scene?.background, assetBaseUrl),
              ...(fxAnim.animateBg ? { animation: fxAnim.css } : { animation: 'none' }),
            }}
          />
          {lowerThirdBandMedia(activeTheme?.lowerThird, scene?.background, assetBaseUrl, fxAnim.animateBg, fxAnim.css)}
          <div
            ref={ltInnerRef}
            key={scene?.id ? `${scene.id}-lt-content` : 'lt-content'}
            className="program-lt-content"
            style={{
              animation: fxAnim.css,
              width: '100%',
              position: 'relative',
              zIndex: 1,
            }}
          >
            {isCompare ? (
              <div
                className={`program-compare-lt ${isHorizontalDual ? 'program-compare-lt-horizontal' : ''}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: isHorizontalDual ? '1fr' : '1fr 1fr',
                  gap: isHorizontalDual ? '0.6cqw' : '2cqw',
                  width: '100%',
                  alignItems: 'start',
                  textAlign: dualTextAlign,
                }}
              >
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.4cqw',
                  borderRight: isHorizontalDual ? 'none' : '1px solid rgba(255,255,255,0.18)',
                  borderBottom: isHorizontalDual ? '1px solid rgba(255,255,255,0.18)' : 'none',
                  paddingRight: isHorizontalDual ? 0 : '1.5cqw',
                  paddingBottom: isHorizontalDual ? '0.5cqw' : 0,
                }}>
                  {showReference && primaryRef && (
                    <div className="program-lt-ref" style={{ color: referenceColor, fontSize: refStyle.fontSize, textAlign: dualTextAlign }}>
                      {primaryRef}
                    </div>
                  )}
                  {fxAnim.isWordType ? (
                    <TypedWordText text={content?.text || ''} duration={fxAnim.durationSec} style={{ ...textStyle, textAlign: dualTextAlign }} textAlign={dualTextAlign} />
                  ) : (
                    <div className="program-lt-text" style={{ ...textStyle, textAlign: dualTextAlign }}>{content?.text || ''}</div>
                  )}
                </div>
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.4cqw',
                  paddingLeft: isHorizontalDual ? 0 : '0.5cqw',
                  paddingTop: isHorizontalDual ? '0.4cqw' : 0,
                }}>
                  {showReference && secondaryRef && (
                    <div className="program-lt-ref" style={{ color: referenceColor, fontSize: refStyle.fontSize, textAlign: dualTextAlign }}>
                      {secondaryRef}
                    </div>
                  )}
                  {fxAnim.isWordType ? (
                    <TypedWordText text={secondaryVerse?.text || ''} duration={fxAnim.durationSec} style={{ ...textStyle, textAlign: dualTextAlign }} textAlign={dualTextAlign} />
                  ) : (
                    <div className="program-lt-text" style={{ ...textStyle, textAlign: dualTextAlign }}>{secondaryVerse?.text || ''}</div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {fxAnim.isWordType ? (
                  <TypedWordText text={content?.text || ''} duration={fxAnim.durationSec} style={textStyle} textAlign={textAlign} />
                ) : (
                  <div className="program-lt-text" style={textStyle}>
                    {content?.text?.includes('\n\n') ? (
                      content.text.split(/\n\n+/).map((para, i) => (
                        <div key={i} className="program-text-paragraph">{para}</div>
                      ))
                    ) : (
                      content?.text || ''
                    )}
                  </div>
                )}
                {showReference && formattedRef && (
                  <div className="program-lt-ref" style={{ color: referenceColor, fontSize: refStyle.fontSize, textAlign }}>
                    {formattedRef}
                  </div>
                )}
                {songCredit(scene) && <div className="program-song-credit" style={{ textAlign }}>{songCredit(scene)}</div>}
              </>
            )}
          </div>
        </div>
      )}

      {scene && content?.wordStudy && (
        <div
          className="program-wordstudy-layout"
          style={{
            position: 'absolute',
            inset: mode === 'lowerThird' ? 'auto 0 0 0' : '0',
            width: '100%',
            height: mode === 'lowerThird' ? 'auto' : '100%',
            maxHeight: mode === 'lowerThird' ? '85%' : '100%',
            background: 'linear-gradient(135deg, rgba(14, 14, 18, 0.98) 0%, rgba(26, 18, 14, 0.98) 100%)',
            borderTop: mode === 'lowerThird' ? '2px solid rgba(255, 85, 0, 0.5)' : 'none',
            padding: mode === 'lowerThird' ? '3cqw 5cqw' : '4cqw 5.5cqw',
            boxShadow: '0 -10px 40px rgba(0, 0, 0, 0.8)',
            backdropFilter: 'blur(30px)',
            color: '#ffffff',
            display: 'grid',
            gridTemplateColumns: mode === 'lowerThird' ? '1fr 1.6fr' : '1fr 1.35fr',
            gap: mode === 'lowerThird' ? '3cqw' : '4.5cqw',
            alignItems: 'center',
            zIndex: 30,
            boxSizing: 'border-box',
            overflow: 'hidden',
          }}
        >
          {/* LEFT COLUMN: Main Focused Word & Translation Usage Panel */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: mode === 'lowerThird' ? '1cqw' : '1.4cqw',
              alignItems: 'flex-start',
              borderRight: '1px solid rgba(255, 255, 255, 0.14)',
              paddingRight: mode === 'lowerThird' ? '3cqw' : '4.5cqw',
              height: '100%',
              justifyContent: 'center',
            }}
          >
            <span
              style={{
                fontSize: mode === 'lowerThird' ? 'clamp(32px, 5cqw, 64px)' : 'clamp(54px, 7.5cqw, 120px)',
                fontWeight: 900,
                color: '#FF5500',
                fontFamily: content.wordStudy.language === 'Hebrew' ? 'serif' : 'inherit',
                lineHeight: 1.02,
                textShadow: '0 4px 30px rgba(255, 85, 0, 0.5)',
              }}
            >
              {content.wordStudy.lemma}
            </span>
            <span
              style={{
                fontSize: mode === 'lowerThird' ? 'clamp(16px, 2.5cqw, 28px)' : 'clamp(24px, 3.2cqw, 42px)',
                fontWeight: 500,
                color: '#f4f4f5',
                fontStyle: 'italic',
              }}
            >
              / {content.wordStudy.transliteration.toLowerCase()} /
            </span>
            <span
              style={{
                fontSize: mode === 'lowerThird' ? 'clamp(13px, 1.8cqw, 22px)' : 'clamp(18px, 2.4cqw, 30px)',
                fontWeight: 800,
                padding: '0.5cqw 1.4cqw',
                borderRadius: '0.6cqw',
                background: 'rgba(255, 85, 0, 0.25)',
                color: '#FF5500',
                border: '1px solid rgba(255, 85, 0, 0.5)',
                letterSpacing: '0.04em',
              }}
            >
              {content.wordStudy.strongs} ({content.wordStudy.language})
            </span>
            <div
              style={{
                fontSize: mode === 'lowerThird' ? 'clamp(16px, 2.5cqw, 28px)' : 'clamp(24px, 3.2cqw, 42px)',
                fontWeight: 800,
                color: '#ffffff',
                lineHeight: 1.2,
              }}
            >
              {content.wordStudy.gloss}
            </div>

            {/* KJV Translation Usage Box on Left Column */}
            {content.wordStudy.kjvUsage && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4cqw', width: '100%', marginTop: '0.8cqw' }}>
                <div style={{ fontSize: mode === 'lowerThird' ? 'clamp(11px, 1.4cqw, 16px)' : 'clamp(14px, 1.8cqw, 24px)', fontWeight: 800, letterSpacing: '0.08em', color: '#FF5500', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                  <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                    <line x1="7" y1="7" x2="7.01" y2="7" />
                  </svg>
                  KJV TRANSLATION USAGE
                </div>
                <div
                  style={{
                    background: 'rgba(255, 85, 0, 0.12)',
                    border: '1px solid rgba(255, 85, 0, 0.35)',
                    borderRadius: '0.8cqw',
                    padding: mode === 'lowerThird' ? '0.8cqw 1.4cqw' : '1.2cqw 1.8cqw',
                    fontSize: mode === 'lowerThird' ? 'clamp(14px, 2cqw, 24px)' : 'clamp(18px, 2.6cqw, 34px)',
                    color: '#ffffff',
                    fontWeight: 600,
                    lineHeight: 1.35,
                  }}
                >
                  {content.wordStudy.kjvUsage}
                </div>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Derivation & Exhaustive Strong's Concordance Definition */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: mode === 'lowerThird' ? '1.5cqw' : '2.5cqw',
              justifyContent: 'center',
              overflowY: 'auto',
              maxHeight: '100%',
              paddingRight: '0.5cqw',
            }}
          >
            {/* Derivation & Etymology */}
            {content.wordStudy.etymology && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5cqw' }}>
                <div style={{ fontSize: mode === 'lowerThird' ? 'clamp(12px, 1.8cqw, 20px)' : 'clamp(16px, 2.4cqw, 30px)', fontWeight: 800, letterSpacing: '0.1em', color: '#a1a1aa', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                  <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                  DERIVATION & ETYMOLOGY
                </div>
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.07)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    borderRadius: '0.8cqw',
                    padding: mode === 'lowerThird' ? '1cqw 1.8cqw' : '1.4cqw 2.2cqw',
                    fontSize: mode === 'lowerThird' ? 'clamp(16px, 2.5cqw, 28px)' : 'clamp(20px, 3cqw, 38px)',
                    fontStyle: 'italic',
                    color: '#ffffff',
                  }}
                >
                  {content.wordStudy.etymology}
                </div>
              </div>
            )}

            {/* Strong's Definition */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5cqw' }}>
              <div style={{ fontSize: mode === 'lowerThird' ? 'clamp(12px, 1.8cqw, 20px)' : 'clamp(16px, 2.4cqw, 30px)', fontWeight: 800, letterSpacing: '0.1em', color: '#a1a1aa', display: 'flex', alignItems: 'center', gap: '0.5cqw' }}>
                <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </svg>
                STRONGS DEFINITION
              </div>
              <div
                style={{
                  fontSize: mode === 'lowerThird' ? 'clamp(16px, 2.8cqw, 32px)' : 'clamp(24px, 3.8cqw, 48px)',
                  lineHeight: 1.45,
                  color: '#ffffff',
                  fontFamily: 'serif',
                  fontWeight: 500,
                }}
              >
                {content.wordStudy.definition}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* A designed slide is the whole picture: it carries its own background,
          type and layout, so it goes edge to edge and the theme's text styling
          sits this one out. Lower third keeps the text — a whole slide crammed
          into a strap across the bottom is nobody's intent. */}
      {scene && mode === 'fullscreen' && content?.slide && !content?.wordStudy && (
        <SlideTransitionContainer
          currentSlide={content.slide}
          sceneId={scene?.id || 'slide'}
          transition={scene?.transition || state.fxAnimation}
        />
      )}

      {scene && mode === 'fullscreen' && !content?.slide && !content?.wordStudy && (
        <div key={scene?.id ? `${scene.id}-fs-content` : 'fs-content'} ref={fsContainerRef} className="program-fullscreen-content" style={fullscreenStyle}>
          <div
            ref={fsInnerRef}
            style={{
              width: `${fsWidth}%`,
              maxWidth: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              /* Presentation HTML keeps the ratio fit: it is one designed type
                 specimen with no single font size to shrink. Scripture and
                 songs are fitted by font size instead, so the text reflows at
                 the largest size that actually fits. */
              transform: content?.html && fsScale < 1 ? `scale(${fsScale})` : undefined,
              transformOrigin: 'center center',
              transition: content?.html ? 'transform 0.12s ease-out' : undefined,
            }}
          >
            {content?.html ? (
              <div className="program-slide-html" dangerouslySetInnerHTML={{ __html: content.html }} />
            ) : isCompare ? (
              <div className={`program-compare ${isHorizontalDual ? 'program-compare-horizontal' : ''}`} style={{ textAlign: dualTextAlign }}>
                <div className="program-compare-pane" style={{ textAlign: dualTextAlign }}>
                  <div className="program-ref-row" style={{ ...refRowStyle, justifyContent: alignmentJustify(dualTextAlign), textAlign: dualTextAlign }}>
                    {showReference && primaryRef && <span style={{ ...refStyle, textAlign: dualTextAlign }}>{primaryRef}</span>}
                  </div>
                  {fxAnim.isWordType ? (
                    <TypedWordText text={content?.text || ''} duration={fxAnim.durationSec} style={{ ...textStyle, textAlign: dualTextAlign }} textAlign={dualTextAlign} />
                  ) : (
                    <div className="program-main-text" style={{ ...textStyle, textAlign: dualTextAlign }}>{content?.text || ''}</div>
                  )}
                </div>
                <div className="program-compare-divider" />
                <div className="program-compare-pane" style={{ textAlign: dualTextAlign }}>
                  <div className="program-ref-row" style={{ ...refRowStyle, justifyContent: alignmentJustify(dualTextAlign), textAlign: dualTextAlign }}>
                    {showReference && secondaryRef && <span style={{ ...refStyle, textAlign: dualTextAlign }}>{secondaryRef}</span>}
                  </div>
                  {fxAnim.isWordType ? (
                    <TypedWordText text={secondaryVerse?.text || ''} duration={fxAnim.durationSec} style={{ ...textStyle, textAlign: dualTextAlign }} textAlign={dualTextAlign} />
                  ) : (
                    <div className="program-main-text" style={{ ...textStyle, textAlign: dualTextAlign }}>{secondaryVerse?.text || ''}</div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {showReference && formattedRef && (
                  <div className="program-ref-row" style={refRowStyle}>
                    <span style={refStyle}>{formattedRef}</span>
                  </div>
                )}
                {fxAnim.isWordType ? (
                  <TypedWordText text={content?.text || ''} duration={fxAnim.durationSec} style={textStyle} textAlign={textAlign} />
                ) : (
                  <div className="program-main-text" style={textStyle}>
                    {content?.text?.includes('\n\n') ? (
                      content.text.split(/\n\n+/).map((para, i) => (
                        <div key={i} className="program-text-paragraph">
                          {para}
                        </div>
                      ))
                    ) : (
                      content?.text || ''
                    )}
                  </div>
                )}
                {songCredit(scene) && <div className="program-song-credit">{songCredit(scene)}</div>}
              </>
            )}
          </div>
        </div>
      )}

      {shownAlert && (
        shownAlert.animation === 'crawl' ? (
          <div
            className={`program-alert program-alert-ticker program-alert-${shownAlert.direction === 'vertical' ? 'vertical' : 'horizontal'} program-alert-${shownAlert.type} program-alert-${shownAlert.position || 'bottom'}${alertLeaving ? ' program-alert--leaving' : ''}`}
          >
            {shownAlert.direction === 'vertical' ? (
              <div className="program-alert-track-vertical" ref={ticker.trackRef}>
                <span className="program-alert-text-vertical" ref={ticker.textRef} style={ticker.style}>
                  {shownAlert.text}
                </span>
              </div>
            ) : (
              <div className="program-alert-track" ref={ticker.trackRef}>
                <span className="program-alert-text" ref={ticker.textRef} style={ticker.style}>
                  {shownAlert.text}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className={`program-alert-badge program-alert-badge-${shownAlert.type} program-alert-badge-${shownAlert.position || 'top'}${alertLeaving ? ' program-alert-badge--leaving' : ''}`}>
            <div className="program-alert-badge-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
            </div>
            <div className="program-alert-badge-content">
              <div className="program-alert-badge-tag">
                {shownAlert.type === 'warning' ? 'URGENT ALERT' : shownAlert.type === 'info' ? 'NOTICE' : 'ALERT'}
              </div>
              <div className="program-alert-badge-text">
                {shownAlert.text}
              </div>
            </div>
          </div>
        )
      )}
      {state.blackout && <div className="program-blackout" />}
    </div>
  );
});
