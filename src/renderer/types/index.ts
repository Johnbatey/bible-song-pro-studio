export * from './source';
export * from './scene';
export * from './transition';
export * from './fx';
export * from './recording';

export interface Scene {
  id: string;
  name: string;
  type: 'bible' | 'song' | 'media' | 'presentation' | 'custom';
  content: SceneContent;
  background?: Background;
  transition?: Transition;
  animateBackground?: boolean;
}

export interface QueueItem {
  id: string;
  reference: string;
  text: string;
  type: 'bible' | 'song' | 'slide' | 'media' | 'ticker' | 'nursery';
  source?: 'Manual' | 'Auto';
  scene: Scene;
  timestamp: number;
  alertConfig?: Alert;
  songId?: string;
  slideId?: string;
  linesPerSlide?: number | 'auto';
}

export interface SceneContent {
  text?: string;
  reference?: string;
  version?: string;
  html?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'youtube';
  slides?: Slide[];
  slideId?: string;
  /** Second translation, rendered side by side or stacked with the primary text. */
  secondaryVerse?: SecondaryVerse;
  /** Layout orientation for dual parallel bible translations ('vertical' = side-by-side, 'horizontal' = stacked rows). */
  dualLayout?: 'vertical' | 'horizontal';
  /** Shown as a small footer on song scenes — required by most CCLI licences. */
  songCredit?: SongCredit;
  /** The slide itself, for scenes that project a designed slide rather than
      text. Every surface paints this instead of `text` when it is present. */
  slide?: SlideProjection;
  /** Detailed original language Word Study entry for audience display projection. */
  wordStudy?: WordStudyEntry;
  /** Line-by-line progressive reveal count for slide paragraphs. */
  revealCount?: number;
}

/**
 * A slide, packed so it survives the trip to a display.
 *
 * The Program pane, the audience window and the web display are three separate
 * documents; a scene reaches the last two through structured clone over IPC and
 * through JSON over the wire. Neither carries a live XML node, so a projection
 * holds only data — a parsed PowerPoint slide with its DOM references stripped,
 * or a native slide's elements — and the board that paints it is the same
 * component in all three.
 */
export interface SlideProjection {
  kind: 'pptx' | 'native';
  /** Board aspect. Absent means 16:9. */
  sizeEmu?: { cx: number; cy: number };
  /** kind 'pptx': the parsed slide, stripped of xmlDoc and run node refs. */
  parsed?: Record<string, unknown>;
  /** kind 'pptx': the deck theme's tx1, resolved while the package was open.
      The display never parsed the package, so it cannot look this up itself,
      and guessing it wrong puts white text on a white slide. */
  textFallbackColor?: string;
  /** kind 'pptx': a rendered preview, for slides that failed to parse. */
  previewDataUrl?: string;
  /** kind 'native': the slide's own layers, in percent-of-board geometry. */
  elements?: SlideElement[];
  /** kind 'native': the slide's background. */
  background?: SlideBackground;
  /** Line-by-line progressive reveal count for slide paragraphs. */
  revealCount?: number;
}

export interface SecondaryVerse {
  text: string;
  reference: string;
  version: string;
}

export interface SongCredit {
  title?: string;
  author?: string;
  copyright?: string;
  ccli?: string;
}

export interface BezierNode {
  x: number;
  y: number;
  h1x: number;
  h1y: number;
  h2x: number;
  h2y: number;
}

export interface SlideElement {
  id: string;
  /* 'video' is a clip placed on the slide like a picture: content is its
     library URL, geometry is percent of the board, and mediaFit says how the
     source fills that box. It plays muted and looping, like a clip
     background, because a slide has no transport. */
  type: 'text' | 'image' | 'video' | 'shape' | 'pencil' | 'bezier';
  /* Geometry is PERCENT of the slide, not pixels — the canvas writes these
     straight into left/top/width/height as `%`, and dragging converts pointer
     pixels back through the board size. Passing pixel values here puts the
     element somewhere off the board with no error anywhere. */
  x: number;
  y: number;
  width: number;
  height: number;
  content: string;
  /* Vector drawing & Bezier node properties */
  points?: (number[] | BezierNode)[];
  closed?: boolean;
  isLoopFilled?: boolean;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  strokeEnabled?: boolean;
  vbW?: number;
  vbH?: number;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
  fontStyle?: 'normal' | 'italic';
  color?: string;
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  vAlign?: 'top' | 'middle' | 'bottom';
  textShadow?: string;
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowOpacity?: number;
  boxShadow?: string;
  boxShadowEnabled?: boolean;
  boxShadowColor?: string;
  boxShadowBlur?: number;
  boxShadowOffsetX?: number;
  boxShadowOffsetY?: number;
  boxShadowOpacity?: number;
  textDecoration?: 'none' | 'underline' | 'line-through';
  textTransform?: 'none' | 'uppercase' | 'capitalize' | 'lowercase';
  lineHeight?: number;
  letterSpacing?: number;
  backgroundColor?: string;
  fillOpacity?: number;
  borderColor?: string;
  strokeOpacity?: number;
  borderWidth?: number;
  borderRadius?: number;
  /* Pictures and clips: how the source fills its element box. Absent means
     'cover', which is how every deck built before the choice existed renders. */
  mediaFit?: 'contain' | 'cover' | 'fill';
  /* Pictures and clips: the source's own pixel size, kept so "reset to natural
     size" does not have to load the file again. */
  mediaNatural?: { w: number; h: number };
  opacity?: number;
  rotation?: number;
  zIndex?: number;
  locked?: boolean;
  hidden?: boolean;
}

export interface StandbyMedia {
  url: string;
  type: 'image' | 'video';
  name?: string;
}

export interface SlideBackground {
  type: 'color' | 'gradient' | 'image' | 'video' | 'transparent';
  value: string;
  /* Pictures and clips only: how the source fills the board. Absent is
     'cover', which is how every slide built before the choice existed
     renders. Read by the editor canvas, the projected board and every
     thumbnail, so the three cannot disagree. */
  fit?: 'cover' | 'contain' | 'fill';
  overlayColor?: string;
  overlayOpacity?: number;
}

export interface Slide {
  id: string;
  text: string;
  html?: string;
  notes?: string;
  title?: string;
  label?: string;
  transition?: 'cut' | 'fade' | 'crossfade' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down' | 'zoom-in' | 'zoom-out';
  durationMs?: number;
  hidden?: boolean;
  buildCount?: number;
  buildStep?: number;
  previewDataUrl?: string;
  thumbDataUrl?: string;
  thumbText?: string;
  elements?: SlideElement[];
  background?: SlideBackground;
  aspectRatio?: '16:9' | '4:3' | 'lower-third';
  gridX?: number;
  gridY?: number;
}

export interface PresentationDeck {
  id: string;
  title: string;
  slides: PresentationSlide[];
  createdAt: number;
  updatedAt: number;
  sourceType?: 'internal' | 'pptx' | 'pdf' | 'image' | 'txt' | 'md';
  sourcePath?: string;
  aspectRatio?: '16:9' | '4:3' | 'lower-third';
}

export interface PresentationSlide {
  id: string;
  title: string;
  body: string;
  label: string;
  notes: string;
  transition: 'cut' | 'fade' | 'crossfade' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down' | 'zoom-in' | 'zoom-out';
  durationMs: number;
  hidden: boolean;
  buildCount: number;
  buildStep: number;
  previewDataUrl?: string;
  thumbDataUrl?: string;
  thumbText?: string;
  elements?: SlideElement[];
  background?: SlideBackground;
  aspectRatio?: '16:9' | '4:3' | 'lower-third';
  /* Edits to an imported PowerPoint slide, kept as the slide part's OOXML.
     Written back into the package when the deck is reopened, so an edited
     slide re-parses through the same pipeline as an untouched one. Only
     slides actually edited carry this. */
  editor?: { filename: string; xml: string };
  gridX?: number;
  gridY?: number;
}

export interface Background {
  type: 'solid' | 'gradient' | 'image' | 'video' | 'transparent';
  color?: string;
  gradient?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  fit?: 'cover' | 'contain' | 'fill';
  loop?: boolean;
  muted?: boolean;
  opacity?: number;
}

export type FxTransitionType =
  | 'fade'
  | 'zoom'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'type'
  | 'zoom-type'
  | 'type-words'
  | 'zoom-type-words'
  | 'cut';

export interface FxAnimationSettings {
  transitionType: FxTransitionType;
  duration: number; // Duration in seconds (0.1 to 5.0)
  animateBackground: boolean;
  stageDisplayFxEnabled?: boolean;
}

export interface Transition {
  type: 'fade' | 'crossfade' | 'slide' | 'zoom' | 'cut' | 'custom' | FxTransitionType;
  duration: number;
  easing?: string;
  animateBackground?: boolean;
}

export interface Theme {
  id: string;
  name: string;
  lowerThird: LowerThirdTheme;
  fullScreen: FullScreenTheme;
  slideTheme: SlideTheme;
  bibleOptions?: BibleDisplayOptions;
  songOptions?: SongDisplayOptions;
  linkBibleSong?: boolean;
  songFullScreen?: FullScreenTheme;
  songLowerThird?: LowerThirdTheme;
  bibleFullScreen?: FullScreenTheme;
  bibleLowerThird?: LowerThirdTheme;
}

export interface LowerThirdTheme {
  background: string;
  backgroundColor: string;
  backgroundType?: string;
  gradientStart?: string;
  gradientEnd?: string;
  gradientDirection?: string;
  savedGradientStart?: string;
  savedGradientEnd?: string;
  savedGradientDir?: string;
  savedSolidColor?: string;
  backgroundOpacity: number;
  accentColor: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontColor: string;
  referenceColor?: string;
  savedRefColor?: string;
  syncRefColor?: boolean;
  textShadowEnabled?: boolean;
  textShadowLevel?: 'subtle' | 'medium' | 'heavy' | 'custom';
  textShadowColor?: string;
  textShadowBlur?: number;
  textShadowOffsetX?: number;
  textShadowOffsetY?: number;
  textAlign: 'left' | 'center' | 'right';
  padding: number;
  borderRadius: number;
  animation: string;
  position: 'bottom-left' | 'bottom-center' | 'bottom-right' | 'top-left' | 'top-center' | 'top-right';
  width?: number;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  anchor?: 'top' | 'bottom';
  referenceFontSize?: number;
  /** Server-relative, e.g. `/media/<id>` — fills the banner only, not the page. */
  backgroundMediaUrl?: string;
  backgroundMediaType?: 'image' | 'video';
  backgroundFit?: 'cover' | 'contain' | 'fill';
  backgroundLoop?: boolean;
}

export interface FullScreenTheme {
  background?: string;
  backgroundColor: string;
  backgroundType?: string;
  gradientStart?: string;
  gradientEnd?: string;
  gradientDirection?: string;
  savedGradientStart?: string;
  savedGradientEnd?: string;
  savedGradientDir?: string;
  savedSolidColor?: string;
  backgroundOpacity?: number;
  /** Server-relative, e.g. `/media/<id>` — see MediaItem.url. An absolute url
      would pin the theme to whatever port the server held when it was set. */
  backgroundMediaUrl?: string;
  backgroundMediaType?: 'image' | 'video';
  backgroundFit?: 'cover' | 'contain' | 'fill';
  backgroundLoop?: boolean;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontColor: string;
  referenceColor?: string;
  savedRefColor?: string;
  syncRefColor?: boolean;
  textShadowEnabled?: boolean;
  textShadowLevel?: 'subtle' | 'medium' | 'heavy' | 'custom';
  textShadowColor?: string;
  textShadowBlur?: number;
  textShadowOffsetX?: number;
  textShadowOffsetY?: number;
  textAlign: 'left' | 'center' | 'right';
  animation: string;
  referenceFontSize?: number;
  lineHeight?: number;
  verticalAlign?: 'top' | 'middle' | 'bottom';
  width?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface SlideTheme {
  backgroundColor: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontColor: string;
  accentColor: string;
  transition: string;
}

export interface BibleDisplayOptions {
  showVersion?: boolean;
  shortenVersions?: boolean;
  shortenBooks?: boolean;
  showVerseNumbers?: boolean;
  versionSwitchUpdatesOutput?: boolean;
  /** Layout orientation for dual translation display ('vertical' = side-by-side, 'horizontal' = stacked rows). */
  dualLayout?: 'vertical' | 'horizontal';
}

export interface SongDisplayOptions {
  textTransform: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  showCategoryName: boolean;
  displayBySections: boolean;
}

export interface Song {
  id: string;
  title: string;
  artist?: string;
  key?: string;
  tempo?: number;
  slides: SongSlide[];
  categories?: string[];
  /** Licensing metadata — displayed as a credit footer when projecting. */
  author?: string;
  copyright?: string;
  ccli?: string;
  /** The song's own ground, carried onto every slide it projects. Absent means
      it follows the theme, which is what Scripture does and what a song
      imported from OpenLyrics or ChordPro will always do. */
  background?: Background;
  /** Play order, as slide ids; an id may repeat (V1 C V2 C B C). */
  arrangement?: string[];
  /** Secondary translation metadata */
  translationLang?: string;
  translationTitle?: string;
  isBilingual?: boolean;
  lockTranslation?: boolean;
}

export interface SongSlide {
  id: string;
  label: string;
  text: string;
  translation?: string;
}

/** Shape returned by song-import-service.cjs (OpenLyrics / ChordPro / plain text). */
export interface ImportedSong {
  title: string;
  verses: Array<{ name: string; lines: string[] }>;
  format: 'openlyrics' | 'chordpro' | 'plain';
  author?: string;
  copyright?: string;
  ccli?: string;
  /** Play order as verse *names*, because slide ids do not exist until `toSong`
   *  mints them. Comes from OpenLyrics' own `<verseOrder>` element, or from the
   *  repetition pass on a plain sheet. Empty when the order would just be each
   *  verse once. */
  verseOrder?: string[];
  /** Non-fatal notes from the parser — a `<verseOrder>` naming a verse the file
   *  does not contain, for instance. The import still succeeds. */
  warnings?: string[];
}

/** What the section detector returns for a pasted or imported lyric sheet. */
export interface ArrangeResult {
  ok: boolean;
  sections?: Array<{ name: string; lines: string[] }>;
  verseOrder?: string[];
  /** 1 when the sheet labelled its own sections, down to 0.25 when the split
   *  was guessed from line count. Below 0.6 the UI says so rather than
   *  presenting a guess as a fact. */
  confidence?: number;
  warnings?: string[];
  error?: string;
}

export interface SongImportResult {
  ok: boolean;
  songs?: ImportedSong[];
  format?: string;
  error?: string;
}

export interface AudioOutputDevice {
  deviceId: string;
  label: string;
  /** The physical hardware: `default` and the interface it names share one. */
  groupId?: string;
}

export interface AppSettings {
  /** Secrets never come back from main — only whether one is stored. */
  deepgramApiKeySet?: boolean;
  speechmaticsApiKeySet?: boolean;
  obsPasswordSet?: boolean;
  deepgramModel: string;
  deepgramLanguage: string;
  sttEngine: 'deepgram' | 'local';
  /** Which on-device recogniser runs. Empty means the service's own default. */
  sttLocalModel: string;
  /** Which on-device runtime runs it. */
  sttLocalEngine?: 'onnx' | 'parakeet';
  /** The preacher's language. Only a multilingual model can honour it. */
  sermonLanguage: SermonLanguage;
  obsUrl: string;
  obsAutoConnect: boolean;
  /** Output audio device for Program media audio (e.g. HDMI, Sound Desk, Dante). */
  audioOutputDeviceId?: string;
  /** Cue/Headphones audio device for operator pre-listening. */
  audioCueDeviceId?: string;
  /** Master Program Audio Volume (0-100). */
  audioMasterVolume?: number;
  /** Mix down panned stereo tracks to Mono PA output. */
  audioMonoMixdown?: boolean;
  /** Configured NDI output streams (e.g. Lower-Third OBS, Main Program). */
  ndiFeeds?: NdiOutputFeed[];
  /** Keep standby, its logo and blackout off the NDI feed so an overlay stays clean. */
  ndiSuppressBranding?: boolean;
}

/** 'auto' lets Whisper detect the language per utterance. */
export type SermonLanguage = 'auto' | 'en' | 'fr' | 'es' | 'pt';

export interface AppSettingsPatch {
  deepgramApiKey: string;
  deepgramModel: string;
  deepgramLanguage: string;
  sttEngine: 'deepgram' | 'local';
  sttLocalModel: string;
  sttLocalEngine?: 'onnx' | 'parakeet';
  sermonLanguage: SermonLanguage;
  obsUrl: string;
  obsPassword: string;
  obsAutoConnect: boolean;
  audioOutputDeviceId?: string;
  audioCueDeviceId?: string;
  audioMasterVolume?: number;
  audioMonoMixdown?: boolean;
  ndiFeeds?: NdiOutputFeed[];
  ndiSuppressBranding?: boolean;
}

export interface ObsStatus {
  ok: boolean;
  connected: boolean;
  identified: boolean;
  url: string;
  hasPassword: boolean;
  currentScene: string;
  scenes: string[];
  streaming: boolean;
  recording: boolean;
  obsVersion: string;
  reconnectAttempts: number;
  lastError: string;
}

export type SttState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'stalled' | 'error';

export interface SttStatus {
  ok: boolean;
  provider: string;
  state: SttState;
  running: boolean;
  configured: boolean;
  model: string;
  language: string;
  sampleRate: number;
  bytesSent: number;
  lastResultAt: number;
  reconnectAttempts: number;
  handshakeFailures: number;
  lastError: string;
}

export type SttEvent =
  | { type: 'state'; state: SttState; detail: string; status: SttStatus }
  | { type: 'transcript'; text: string; isFinal: boolean; speechFinal: boolean; confidence: number }
  | { type: 'utterance-end' }
  | { type: 'error'; error: string };

/** A monitor the output window can be sent to. */
export interface DisplayTarget {
  id: string;
  index: number;
  name: string;
  label: string;
  isPrimary: boolean;
  isInternal: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  resolution: string;
  scaleFactor: number;
}

export interface MediaItem {
  id: string;
  /** Where the file actually lives. The library points at it; it is never copied. */
  sourcePath?: string;
  /** Only on entries imported by builds that copied into userData/media. */
  file?: string;
  name: string;
  type: 'image' | 'video';
  size: number;
  addedAt: number;
  /** Server-relative path, e.g. /media/<id>. Prefix with the app server origin to use. */
  url: string;
  /** True when the file is not at its path right now — offer a relink, not a delete. */
  missing?: boolean;
  /** Display transform fit: 'contain' (Fit to Screen), 'cover' (Fill/Zoom & Crop), or 'fill' (Stretch to Fit). */
  fit?: 'cover' | 'contain' | 'fill';
  /** The library folder this entry was filed into. Absent means unfiled. */
  folderId?: string;
}

/** A bin in the media library's sidebar. A label on entries, not a directory:
    the library points at the operator's files and never moves them. */
export interface MediaFolder {
  id: string;
  name: string;
  createdAt: number;
}

export interface MediaImportResult {
  ok: boolean;
  items: MediaItem[];
  errors: string[];
  canceled?: boolean;
}

export interface BibleVersion {
  id: string;
  /** What the operator sees; their own wording when they have renamed it. */
  name: string;
  abbreviation: string;
  language: string;
  books: BibleBook[];
  isUser?: boolean;
  /** A user file shares this built-in id, so it is not the text in use. */
  hasUserCopy?: boolean;
  userPath?: string;
  /** True when the name or abbreviation above is the operator's, not the file's. */
  isRenamed?: boolean;
}

export interface BibleBook {
  name: string;
  chapters: number;
}

export interface BibleVerse {
  book: string;
  chapter: number;
  verse: number;
  text: string;
  version: string;
  reference: string;
}

export interface BibleSearchResult extends BibleVerse {
  score?: number;
}

/** What the shared parser makes of a typed reference. A chapter range ends at
    chapterEnd; verseGiven says whether the operator named a verse at all, so
    'John 3' is not mistaken for 'John 3:1-999'. */
export interface BibleReference {
  book: string;
  chapter: number;
  chapterEnd: number;
  verseGiven: boolean;
  verseStart: number;
  verseEnd: number;
}

/**
 * studio — preview and program side by side; content lands in preview and only reaches
 *          the audience when you Take it (double-click bypasses straight to program).
 * basic  — program only; content goes live the moment you send it.
 */
export type OperatingMode = 'studio' | 'basic';

export interface DisplayState {
  mode: OperatingMode;
  outputMode: 'fullscreen' | 'lowerThird';
  bibleOutputMode?: 'fullscreen' | 'lowerThird';
  songOutputMode?: 'fullscreen' | 'lowerThird';
  outputStatus: {
    isOpen: boolean;
    url: string;
    browserUrl?: string;
    /** Null when this machine has no address a phone could reach. */
    remoteUrl?: string | null;
    /** The same remote over https, the only form a phone grants a mic to. */
    secureRemoteUrl?: string | null;
    /** Every ranked address as an openable link, best first; the first is the one shown. */
    remoteUrls?: string[];
    /** When the pairing code in those links stops working. */
    /** The local server did not bind, so there is nothing to link to. */
    serverError?: boolean;
    securePort?: number | null;
    secureError?: string | null;
    clients: number;
    updatedAt: number;
  };
  currentScene: Scene | null;
  previewScene: Scene | null;
  isTransitioning: boolean;
  isExternalDisplayActive: boolean;
  /** Transport for a video background. See VideoTransport. */
  videoTransport: VideoTransport;
  /** Where the transport's clock has got to. Local only — never sent out. */
  videoClock: VideoClock;
  /** BLACK: every audience surface covered, program held underneath. */
  blackout: boolean;
}

/**
 * The operator's command to whichever surface is playing a video background.
 *
 * `target` says which pane owns the video: a clip cued in Studio is on the
 * preview surface and has not reached the audience, so scrubbing it must not
 * touch what is on air. When the target is `program` this travels out to the
 * audience, stage and browser surfaces with the rest of the display state.
 *
 * A seek is an event rather than a state — scrubbing back to the same second
 * twice has to fire twice — so it carries a nonce and the surfaces act on the
 * change in that, not on the value.
 */
export interface VideoTransport {
  target: 'program' | 'preview' | null;
  playing: boolean;
  seekTo: number | null;
  seekNonce: number;
  muted?: boolean;
  currentTime?: number;
  sourceId?: string;
  speed?: number;
  volume?: number;
}

/** What the playing surface reports back. Duration is 0 until metadata lands. */
export interface VideoClock {
  currentTime: number;
  duration: number;
}

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export interface AudioMeterState {
  level: number;
  peak: number;
  levelL?: number;
  levelR?: number;
  peakL?: number;
  peakR?: number;
  isVoiceActive?: boolean;
  gateGain?: number;
  isMonitoring: boolean;
}

export interface LiveScriptureState {
  isActive: boolean;
  detectionMode: 'bible' | 'song';
  provider: 'webspeech' | 'deepgram' | 'local';
  selectedInputId: string;
  transcript: string;
  bestHit: BibleSearchResult | null;
  suggestions: BibleSearchResult[];
  /**
   * The ranked detections behind `bestHit`, with their mode and confidence.
   * In the store rather than in the panel, because the panel can be in a
   * window of its own: the confidence, the match tier and the two projection
   * switches under the Best Match card all read them, and a popped-out Live
   * dock used to show a card with no numbers and switches that did nothing
   * until a detection happened in that window.
   */
  detections: VerseDetection[];
  detectionsAreFinal: boolean;
  autoProject: boolean;
  autoVersionSwitch: boolean;
  autoProjectQuoted: boolean;
  /**
   * Whether Bible-dock focus follows AI detection on its own. Off by default:
   * the dock stays on the verse the operator put it on, and only moves when
   * they click a detected verse (a spoken direct reference still follows).
   */
  bibleFollowsDetection?: boolean;
  allowParaphrase?: boolean;
  requestedVersion: string | null;
  meter: AudioMeterState;
}

export interface AIProvider {
  id: string;
  name: string;
  type: 'webspeech' | 'deepgram' | 'speechmatics' | 'local';
  enabled: boolean;
  apiKey?: string;
}

export interface TranscriptionState {
  isActive: boolean;
  provider: AIProvider | null;
  /** Finalised speech only. Never rewritten, so it can render as settled text. */
  text: string;
  /**
   * The tail the engine is still revising. Kept apart from `text` because
   * interims rewrite themselves on every packet — folding them into one string
   * is what made the whole paragraph reflow several times a second.
   */
  interimText: string;
  confidence: number;
  /**
   * What the on-device passes have done: how many finished, how many came back
   * empty or short, and the mean words per pass. Diagnostics only — it is
   * never drawn and never part of the transcript. See docs/asr-engines.md.
   */
  passStats?: {
    passes: number;
    empty: number;
    short: number;
    words: number;
    wordsPerPass: number;
  };
}

export interface Alert {
  id: string;
  text: string;
  type: 'info' | 'warning' | 'announcement' | 'custom';
  duration: number;
  animation?: string;
  position?: 'top' | 'bottom';
  speed?: number;
  cycles?: number;
  direction?: 'horizontal' | 'vertical';
}

/**
 * A named dock arrangement the operator saved.
 *
 * `layout` is dockview's own serialised tree, kept opaque on purpose: it is
 * dockview's format to change, and nothing here has any business reading into
 * it. The only contract is that whatever `api.toJSON()` produced goes back
 * into `api.fromJSON()` unaltered.
 */
export interface Workspace {
  id: string;
  name: string;
  layout: unknown;
  createdAt: number;
  updatedAt: number;
}

/** The on-disk shape of an exported workspace. */
export interface WorkspaceFile {
  format: 'bsp.workspace';
  version: 1;
  name: string;
  layout: unknown;
  exportedAt: number;
  app?: string;
}

export interface WordStudyEntry {
  strongs: string;
  language: 'Greek' | 'Hebrew';
  lemma: string;
  transliteration: string;
  pronunciation: string;
  gloss: string;
  definition: string;
  etymology?: string;
  kjvUsage?: string;
  triggers: string[];
}

/** One file a phone sent with a message. Pictures and clips are already in the
    media library; a voice note is a file of the chat and is served from there. */
export interface CrewAttachment {
  name: string;
  type: 'image' | 'video' | 'audio';
  /** Absent on a voice note: the library only carries what a screen can show. */
  mediaId?: string;
  url: string;
  size: number;
  /** Length of a recording, in seconds, so its bubble can say it before it loads. */
  duration?: number;
}

/** The message a reply is answering, snapshotted so the quote still reads
    after the original has been dismissed. */
export interface CrewReply {
  id: string;
  fromName: string;
  text: string;
  attachmentName: string;
}

export interface CrewMessage {
  id: string;
  at: number;
  /** in: a phone speaking to the desk. out: the desk answering. */
  direction: 'in' | 'out';
  fromKey: string;
  fromName: string;
  to: 'desk' | 'all' | 'device' | 'selected';
  toKey: string;
  /** On a desk message addressed to several phones, the keys it names. */
  toKeys?: string[];
  toName: string;
  text: string;
  attachment: CrewAttachment | null;
  attachmentError?: string;
  /** Present when this message answers another one. */
  replyTo?: CrewReply | null;
  read?: boolean;
  /** When the author last changed the words. 0 or absent means never. */
  editedAt?: number;
}

/** A phone currently connected to the remote page. */
export interface CrewDevice {
  key: string;
  name: string;
  connectedAt: number;
}

/**
 * A phone the desk has paired. It keeps this entry — and the credential the
 * entry stands for — across a restart, so `connected` is the live socket while
 * the rest is what the desk can revoke.
 */
export interface CrewPairedDevice {
  key: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  connected: boolean;
}

declare global {
  interface Window {
    BSP: {
      platform: () => Promise<string>;
      userDataPath: () => Promise<string>;
      version: () => Promise<string>;
      /** The window is up and the splash is dissolving over it: the boot screen
          inside the window can go. Returns an unsubscribe. */
      onBootHandOver?: (cb: () => void) => (() => void);
      getDisplayUrl: () => Promise<string>;
      lexicon?: {
        lookup: (query: string) => Promise<WordStudyEntry | null>;
        detect: (text: string) => Promise<WordStudyEntry | null>;
        annotate: (text: string, book?: string) => Promise<Array<{ word: string; strongs?: WordStudyEntry }>>;
        /** The phone's Strong's questions, answered from this window's word table. */
        onRemoteRequest?: (cb: (request: { id: number; kind: 'annotate' | 'lookup'; payload: any }) => void) => () => void;
        replyRemoteRequest?: (id: number, value: unknown) => void;
      };
      /** Cmd+Shift+B and POST /api/display/blackout arrive here. Returns an unsubscribe. */
      onBlackoutToggle?: (cb: () => void) => (() => void);
      /* Refused by the main process unless https and on its allowlist. */
      openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
      window: {
        minimize: () => Promise<void>;
        maximize: () => Promise<void>;
        close: () => Promise<void>;
        isMaximized: () => Promise<boolean>;
        isFullScreen: () => Promise<boolean>;
        onFullScreenChange: (cb: (val: boolean) => void) => void;
      };
      display: {
        open: (target?: { displayId?: string } | string | number) => Promise<{ ok: boolean; displayId?: string; label?: string; error?: string }>;
        close: () => Promise<{ ok: boolean }>;
        toggleFullScreen: () => Promise<boolean>;
        getDisplays: () => Promise<DisplayTarget[]>;
        getActive: () => Promise<{ ok: boolean; displayId: string | null; isOpen: boolean }>;
        onListChanged: (cb: (displays: DisplayTarget[]) => void) => () => void;
        /** The audience output's real state, including open/close that did not
            come from the top bar. Returns an unsubscribe. */
        onOutputChanged: (cb: (state: { isOpen: boolean; displayId: string | null }) => void) => () => void;
        sendState: (state: any) => Promise<any>;
        getState: () => Promise<any>;
        isOpen: () => Promise<boolean>;
        getStatus: () => Promise<{ isOpen: boolean; url: string; browserUrl?: string; remoteUrl?: string | null; remoteUrls?: string[]; secureRemoteUrl?: string | null; securePort?: number | null; secureError?: string | null; serverError?: boolean; clients: number; updatedAt: number }>;
        onMessage: (cb: (message: any) => void) => () => void;
        /** FS/LT for the audience screen, from the phone remote. Returns an unsubscribe. */
        onOutputMode?: (cb: (mode: 'fullscreen' | 'lowerThird') => void) => () => void;
        /** FX from the phone remote, folded into this window's fxSettings. */
        onFxSettings?: (cb: (patch: Record<string, unknown>) => void) => () => void;
        /** Fires when the phone remote projects, so this window can adopt the
            scene it did not create. */
        onRemoteProject: (cb: (scene: any) => void) => () => void;
      };
      /** The stage display's feed — the operator message vocabulary in
          src/stage/stage-state.ts, carried the same way display state is. */
      stage: {
        sendState: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
        getState: () => Promise<Record<string, unknown>>;
        onMessage: (cb: (message: unknown) => void) => () => void;
      };
      /** The operator's saved stage layouts, in userData rather than renderer
          storage — the designer window and the panel share one library. */
      stageLayouts: {
        list: () => Promise<{ ok: boolean; layouts: unknown[]; activeId: string | null }>;
        save: (layout: unknown) => Promise<{ ok: boolean; layout?: unknown; error?: string }>;
        delete: (id: string) => Promise<{ ok: boolean; error?: string }>;
        setActive: (id: string | null) => Promise<{ ok: boolean; activeId: string | null }>;
        onChanged: (cb: (payload: { layouts: unknown[]; activeId: string | null }) => void) => () => void;
      };
      bible: {
        getVersions: () => Promise<BibleVersion[]>;
        getBooks: (versionId: string) => Promise<BibleBook[]>;
        getChapter: (payload: { versionId: string; book: string; chapter: number }) => Promise<BibleVerse[]>;
        search: (payload: { versionId: string; query: string; limit?: number; book?: string }) => Promise<BibleSearchResult[]>;
        parseReference: (payload: { query: string; versionId: string }) => Promise<{ normalized: string; reference: BibleReference | null }>;
        pick: (payload?: any) => Promise<{ ok: boolean; filePaths?: string[]; canceled?: boolean }>;
        importFile: (payload: { filePath: string; overwrite?: boolean }) => Promise<{ ok: boolean; exists?: boolean; imported?: boolean; versionId?: string; versionName?: string; filePath?: string; error?: string }>;
        deleteVersion: (payload: { versionId: string } | string) => Promise<{ ok: boolean; error?: string; versionId?: string; removedUserCopyOnly?: boolean }>;
        /** Label only: the id every saved scene resolves through is untouched. */
        updateVersion: (payload: { versionId: string; name?: string; abbreviation?: string }) => Promise<{ ok: boolean; versions?: BibleVersion[]; error?: string }>;
        /** Hands a dock move to the other windows; the panel's own event is per window. */
        relaySync: (detail: { book?: string; chapter?: number; verse?: number; version?: string }) => void;
        /** A dock move asked for in another window, to be dispatched here. */
        onSync: (cb: (detail: { book?: string; chapter?: number; verse?: number; version?: string }) => void) => () => void;
      };

      verse: {
        detect: (payload: { text: string; options?: { versionId?: string; modes?: string[]; limit?: number; minConfidence?: number; isFinal?: boolean } }) => Promise<VerseDetectionResult>;
        /** Whether the embedding half of the matcher is available. */
        matcherStatus: () => Promise<{ ok: boolean; ready: boolean; reason: string; lastQueryMs?: number }>;
        /** Builds the verse vectors once; later launches read the file. */
        buildEmbeddings: () => Promise<{ ok: boolean; count?: number; ms?: number; error?: string }>;
      };
      ai: {
        // Unified API
        status: () => Promise<TranscriptionStatus>;
        warmup: (payload?: any) => Promise<any>;
        transcribe: (payload?: any) => Promise<TranscriptionResult>;
        dispose: (payload?: any) => Promise<any>;
        setEngine: (engine: string) => Promise<any>;
        setLocalModel: (model: string) => Promise<any>;
        /** Fetches Parakeet's 640 MB archive, unpacks it, then reports progress. */
        downloadParakeet: () => Promise<{ ok: boolean; error?: string; ms?: number; bytes?: number; cancelled?: boolean; status?: TranscriptionStatus }>;
        /** Stops that fetch (or its unpack) where it is; nothing is left behind. */
        cancelParakeetDownload: () => Promise<{ ok: boolean; error?: string; progress?: { phase: string; received: number; total: number }; status?: TranscriptionStatus }>;
      };
      ndi: {
        start: (payload?: { name?: string; fps?: number; width?: number; height?: number }) => Promise<{ ok: boolean; error?: string; source?: string; status?: NdiStatus }>;
        stop: () => Promise<{ ok: boolean; status?: NdiStatus }>;
        status: () => Promise<NdiStatus>;
        startFeed: (feed: NdiOutputFeed) => Promise<{ ok: boolean; error?: string; status?: NdiFeedStatus }>;
        stopFeed: (feedId: string) => Promise<{ ok: boolean; status?: NdiFeedStatus }>;
        saveFeeds: (feeds: NdiOutputFeed[]) => Promise<{ ok: boolean }>;
        getFeeds: () => Promise<{ ok: boolean; feeds: NdiOutputFeed[]; suppressBranding?: boolean }>;
        /** Standby, its logo and blackout clear the NDI feed instead of painting it. */
        setSuppressBranding: (suppress: boolean) => Promise<{ ok: boolean; suppressBranding: boolean }>;
      };
      session: {
        start: (payload?: { name?: string }) => Promise<any>;
        rename: (payload: { name: string }) => Promise<{ ok: boolean; session?: any; error?: string }>;
        armEnd: (payload: { armed: boolean }) => Promise<{ ok: boolean; armed: boolean; expiresAt: number | null }>;
        /** Arming is decided in main, so the desk and the phone always agree. */
        onEndArm: (cb: (payload: { armed: boolean; expiresAt: number | null }) => void) => () => void;
        /** A service started, ended or was renamed, or the end-arm changed. */
        onChanged: (cb: (payload: { status?: any; sessions?: Array<{ id: string; name?: string; startedAt?: number }> }) => void) => () => void;
        end: () => Promise<any>;
        addEntry: (payload: { type: string; reference: string; book?: string; chapter?: number; verse?: number; text: string; version?: string; mode?: string; source?: string; confidence?: number }) => Promise<any>;
        list: () => Promise<{ ok: boolean; sessions: Array<{ id: string; name: string; startedAt: string; endedAt: string | null; entries: number }> }>;
        get: (id: string) => Promise<any>;
        export: (payload: { id: string; format?: 'json' | 'csv' }) => Promise<any>;
        status: () => Promise<any>;
      };
      song: {
        importFile: (payload: { filePath: string }) => Promise<SongImportResult>;
        importText: (payload: { text: string; title?: string }) => Promise<SongImportResult>;
        arrangeText: (payload: { text: string }) => Promise<ArrangeResult>;
        searchOnline: (payload: { query: string }) => Promise<{
          ok: boolean;
          results?: Array<{
            id: number | string;
            title: string;
            artist: string;
            album?: string;
            duration?: number;
            plainLyrics?: string;
            syncedLyrics?: string;
          }>;
          error?: string;
        }>;
        pick: (payload?: any) => Promise<{ ok: boolean; filePaths?: string[]; canceled?: boolean }>;
      };
      deck: {
        /** Reads a .pptx back from disk. Only the path is persisted with a deck. */
        read: (filePath: string) => Promise<{ ok: boolean; data?: Uint8Array; name?: string; size?: number; error?: string }>;
        pick: () => Promise<{ ok: boolean; filePath?: string; canceled?: boolean }>;
        /** Electron 32+ removed File.path; this is the sanctioned replacement. */
        pathForFile: (file: File) => string;
      };
      store: {
        load: () => Promise<{ ok: boolean; state: string | null; error?: string }>;
        save: (value: string) => Promise<{ ok: boolean }>;
        clear: () => Promise<{ ok: boolean }>;
        broadcast?: (snapshot: unknown) => void;
        requestSync?: () => void;
        onRemote?: (cb: (snapshot: any) => void) => () => void;
        onSyncRequest?: (cb: () => void) => () => void;
      };
      settings: {
        get: () => Promise<{ ok: boolean; settings: AppSettings }>;
        set: (patch: Partial<AppSettingsPatch>) => Promise<{ ok: boolean; settings: AppSettings }>;
        clearSecret: (key: string) => Promise<{ ok: boolean; settings?: AppSettings }>;
        onUpdated?: (cb: (settings: AppSettings) => void) => () => void;
      };
      stt: {
        start: (payload?: { model?: string; language?: string }) => Promise<{ ok: boolean; error?: string; status: SttStatus }>;
        stop: () => Promise<{ ok: boolean }>;
        status: () => Promise<SttStatus>;
        sendAudio: (chunk: ArrayBuffer) => void;
        onEvent: (cb: (event: SttEvent) => void) => () => void;
      };
      obs: {
        connect: (payload?: { url?: string; password?: string }) => Promise<{ ok: boolean; error?: string; status: ObsStatus }>;
        disconnect: () => Promise<{ ok: boolean; status: ObsStatus }>;
        status: () => Promise<ObsStatus>;
        setScene: (sceneName: string) => Promise<{ ok: boolean; error?: string }>;
        toggleStream: () => Promise<{ ok: boolean; active?: boolean; error?: string }>;
        toggleRecord: () => Promise<{ ok: boolean; active?: boolean; error?: string }>;
        refresh: () => Promise<unknown>;
        onEvent: (cb: (event: { type: string; status: ObsStatus }) => void) => () => void;
      };
      media: {
        list: () => Promise<{ ok: boolean; items: MediaItem[]; folders?: MediaFolder[] }>;
        /** The chooser; imports land in `folderId` when the sidebar has a bin open. */
        pick: (folderId?: string) => Promise<MediaImportResult>;
        import: (paths: string[], folderId?: string) => Promise<MediaImportResult>;
        createFolder: (name: string) => Promise<{ ok: boolean; folder?: MediaFolder; error?: string }>;
        renameFolder: (id: string, name: string) => Promise<{ ok: boolean; folder?: MediaFolder; error?: string }>;
        /** Removes the bin only: its media goes back to the unfiled list. */
        removeFolder: (id: string) => Promise<{ ok: boolean; freed?: number; error?: string }>;
        move: (id: string, folderId: string | null) => Promise<{ ok: boolean; item?: MediaItem; error?: string }>;
        importOptimized: (filePath: string) => Promise<{ ok: boolean; item?: MediaItem; error?: string }>;
        remove: (id: string) => Promise<{ ok: boolean; error?: string }>;
        rename: (id: string, name: string) => Promise<{ ok: boolean; item?: MediaItem }>;
        relink: (id: string, path: string) => Promise<{ ok: boolean; item?: MediaItem; error?: string }>;
        pickRelink: (id: string, currentPath: string, name: string) => Promise<{ ok: boolean; item?: MediaItem; error?: string; canceled?: boolean }>;
        reveal: (path: string) => Promise<{ ok: boolean; error?: string }>;
        baseUrl: () => Promise<string>;
        pathForFile: (file: File) => string;
      };
      /** The media team's messages to the desk, and the desk's answers. A
          message never goes to air by itself — the operator decides. */
      crew?: {
        list: () => Promise<{ ok: boolean; messages: CrewMessage[]; devices: CrewDevice[] }>;
        /** The phones the desk has paired, connected or not, and when the code
            on screen stops pairing. */
        paired: () => Promise<{ ok: boolean; devices: CrewPairedDevice[]; expiresAt: number | null }>;
        /** A fresh barcode and invite; phones already paired keep their keys. */
        newInvite: () => Promise<{ ok: boolean; devices: CrewPairedDevice[]; expiresAt: number | null }>;
        revokeDevice: (key: string) => Promise<{ ok: boolean; devices: CrewPairedDevice[]; expiresAt: number | null }>;
        /** Every phone at once, and a barcode that pairs nothing until a new
            invite is asked for. */
        lock: () => Promise<{ ok: boolean; removed: number; devices: CrewPairedDevice[]; expiresAt: number | null }>;
        onPairedChanged: (cb: (payload: { devices: CrewPairedDevice[]; expiresAt: number | null }) => void) => () => void;
        /** `toKeys` empty (or absent) means everyone connected; one key is that
            phone; several keys are exactly those phones. `attachmentPath` is a
            local file the desk picks — it is imported into the media library
            and travels as the message's attachment. */
        send: (payload: { toKey?: string; toKeys?: string[]; text: string; replyTo?: CrewReply | null; attachmentPath?: string }) => Promise<{ ok: boolean; error?: string; message?: CrewMessage; messages?: CrewMessage[]; devices?: CrewDevice[] }>;
        /** Rewrites one of the desk's own replies. Phones hear about it on the socket. */
        edit: (id: string, text: string) => Promise<{ ok: boolean; error?: string; message?: CrewMessage; messages?: CrewMessage[]; devices?: CrewDevice[] }>;
        remove: (id: string) => Promise<{ ok: boolean; messages: CrewMessage[] }>;
    saveAttachment: (id: string, name?: string) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
        clear: () => Promise<{ ok: boolean; messages: CrewMessage[] }>;
        onChanged: (cb: (payload: { messages: CrewMessage[]; devices: CrewDevice[] }) => void) => () => void;
        onMessage: (cb: (message: CrewMessage) => void) => () => void;
      };
      /** A monitor taken away under the projector or the stage screen, and the
          output coming back with it. Returns an unsubscribe. */
      outputs: {
        onNotice: (cb: (notice: { target: 'audience' | 'stage'; state: 'suspended' | 'restored'; display: string }) => void) => () => void;
      };
      openStageDisplay: (target?: { displayId?: string } | string | number) => Promise<boolean>;
      closeStageDisplay: () => Promise<{ ok: boolean; open: boolean }>;
      isStageDisplayOpen: () => Promise<boolean>;
      onStageDisplayState: (cb: (open: boolean) => void) => () => void;
      openStageDesigner: () => Promise<boolean>;
      stageDesigner: {
        setDirty: (dirty: boolean) => void;
        close: () => Promise<boolean>;
      };
      dock?: {
        /**
         * Push the current set of open dock ids to the main process so the
         * native Electron menu can update its checkmarks. Fire-and-forget.
         */
        syncMenu: (openIds: string[]) => void;
        /**
         * Subscribe to native-menu "Dock › <panel>" click events. The callback
         * receives the dock id that was toggled. Returns an unsubscribe function.
         */
        onToggle: (cb: (id: string) => void) => () => void;
        /**
         * Subscribe to native-menu "Dock › Reset Layout" click events. Returns
         * an unsubscribe function.
         */
        onResetLayout: (cb: () => void) => () => void;
        popOut: (id: string) => Promise<{ ok: boolean; error?: string }>;
        closePopout: (id: string) => Promise<{ ok: boolean }>;
        /** Close the popout and discard the panel rather than docking it back. */
        discardPopout: (id: string) => Promise<{ ok: boolean }>;
        focusPopout: (id: string) => Promise<{ ok: boolean }>;
        listPopouts: () => Promise<string[]>;
        /** `closed` names the docks whose popout closed and the operator closed
         *  the panel with it, so the operator window must not dock them back. */
        onPopoutsChanged: (cb: (ids: string[], closed?: string[]) => void) => () => void;
        /** Ask the operator window to open a dock this window cannot. */
        reveal: (id: string) => void;
        onReveal: (cb: (id: string) => void) => () => void;
        /** Hands a song move to the other windows; the panel's own event is per window. */
        relaySongSync: (detail: { songId?: string; slideId?: string; linesPerSlide?: number | 'auto'; songTitle?: string; text?: string }) => void;
        /** A song move asked for in another window, to be dispatched here. */
        onSongSync: (cb: (detail: { songId?: string; slideId?: string; linesPerSlide?: number | 'auto'; songTitle?: string; text?: string }) => void) => () => void;
        /** Hands a message move (Queue row, crew note) to the other windows. */
        relayMessageSync: (detail: { title?: string; text?: string; type?: string; alertConfig?: unknown }) => void;
        /** A message move asked for in another window, to be dispatched here. */
        onMessageSync: (cb: (detail: { title?: string; text?: string; type?: string; alertConfig?: unknown }) => void) => () => void;
      };
      /** Keep the native app menu in the same UI locale as the renderer. */
      i18n?: {
        setLocale: (locale: string) => void;
      };
      /** Named dock arrangements. See WorkspaceBridge. */
      workspace?: {
        /** Push the list and the active id so the Workspace menu can rebuild. */
        sync: (payload: { list: Array<{ id: string; name: string }>; activeId: string | null }) => void;
        /** Subscribe to Workspace menu clicks. Returns an unsubscribe function. */
        onCommand: (cb: (payload: { action: string; id: string | null }) => void) => () => void;
        exportFile: (payload: { name: string; json: string }) =>
          Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
        importFile: () =>
          Promise<{ ok: boolean; canceled?: boolean; json?: string; filePath?: string; error?: string }>;
      };
      feedback?: {
        send: (payload: FeedbackPayload) => Promise<{ ok: boolean; issueUrl?: string; error?: string }>;
      };
      updates?: {
        check: () => Promise<UpdateCheckResult>;
        download: () => Promise<UpdateResult>;
        install: () => Promise<UpdateResult>;
        onStatus: (cb: (status: UpdateStatusEvent) => void) => () => void;
      };
      fonts?: {
        getSystemFonts: () => Promise<string[]>;
      };
    };
  }
}

export interface UpdateCheckResult {
  ok: boolean;
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  publishedAt?: string;
  /** 'auto' installs in place; 'manual' hands the operator an installer file. */
  installMode?: 'auto' | 'manual';
  error?: string;
}

/** One step of a download, as the main process streams it. */
export interface UpdateStatusEvent {
  state: 'downloading' | 'downloaded' | 'error';
  percent?: number | null;
  message?: string;
}

/** A download or install request; progress arrives as UpdateStatusEvent. */
export interface UpdateResult {
  ok: boolean;
  error?: string;
}

export interface FeedbackPayload {
  type: 'bug' | 'feature';
  churchName?: string;
  description: string;
  isBlocking?: boolean;
  includeDiag?: boolean;
}

/** One of the on-device recognisers an operator can pick from. */
export interface LocalModelChoice {
  key: string;
  /** The Hugging Face repo it comes from. */
  id: string;
  label: string;
  note: string;
  approxSize?: string;
  family?: 'whisper' | 'moonshine';
  /** Which on-device runtime runs it: the transformer catalogue or Parakeet. */
  engine?: 'onnx' | 'parakeet';
  /** SPDX-style licence name, shown beside the choice. */
  licence?: string;
  /** 'English' or the number of languages the model hears. */
  languages?: string;
  /** Big enough that the download needs a warning before it starts. */
  sizeWarning?: boolean;
  /** Understands more than English, so the sermon language means something. */
  multilingual: boolean;
  /** Already on this computer, so switching to it needs no internet. */
  downloaded: boolean;
}

export interface LocalModelStatus {
  ok: boolean;
  name: string;
  modelId: string;
  modelKey: string;
  modelLabel: string;
  approxSize?: string;
  family: 'whisper' | 'moonshine';
  available: boolean;
  ready: boolean;
  warmupState: string;
  /** 0–100 while the weights are coming down. */
  downloadProgress: number;
  cacheDir: string;
  lastError: string;
  /** Whether the running model can be told a language at all. */
  multilingual: boolean;
  /** Language codes a multilingual model may be locked to. */
  supportedLanguages: string[];
  models: LocalModelChoice[];
}

export interface TranscriptionStatus {
  ok: boolean;
  activeEngine: 'onnx' | 'parakeet';
  /** What the operator picked, which differs from `activeEngine` when that
      engine cannot run and the default answered instead. */
  chosenEngine?: 'onnx' | 'parakeet';
  /** The recogniser that is open now, by name, with the folder it came from. */
  loaded?: {
    engine: 'onnx' | 'parakeet';
    label: string;
    modelType: string;
    modelName: string;
    modelDir: string;
    ready: boolean;
  };
  platform: { os: string; arch: string; isAppleSilicon: boolean };
  engines: {
    onnx: LocalModelStatus;
    parakeet: {
      ok: boolean;
      name: string;
      provider: string;
      label: string;
      modelId: string;
      downloaded: boolean;
      available: boolean;
      ready: boolean;
      warmupState: string;
      modelDir: string;
      loadMs: number;
      lastError: string;
      licence: string;
      attribution: string;
      languages: number;
      /** sherpa-onnx's model type for this folder, and where it was opened. */
      modelType?: string;
      modelName?: string;
      loadedFrom?: string;
    };
  };
  /** Everything an operator can pick, whichever runtime runs it. */
  catalogue?: LocalModelChoice[];
  /** Bytes of Parakeet's 640 MB archive that have arrived. */
  parakeetDownload?: { phase: string; received: number; total: number; error: string };
  /** Set when a chosen engine failed and the default took over. */
  lastFallback?: { from: string; reason: string } | null;
}

export interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface VerseDetection {
  mode: string;
  book: string;
  chapter: number;
  verseStart: number;
  verseEnd: number | null;
  displayRef: string;
  text: string;
  verses: Array<{ verse: number; text: string }>;
  confidence: number;
  hintText?: string;
  wordOverlap?: number;
  semanticScore?: number;
}

export interface VerseDetectionResult {
  ok: boolean;
  text: string;
  detections: VerseDetection[];
  totalFound: number;
  modes: string[];
}

export interface TranscriptionResult {
  ok: boolean;
  provider?: string;
  text: string;
  segments?: TranscriptionSegment[];
  confidence: number;
  isPassthrough?: boolean;
  activeEngine?: string;
  error?: string;
}

export type NdiContentFilter = 'all' | 'bible_songs' | 'bible_only' | 'song_only' | 'presentations_only';

export type NdiRenderMode = 'follow_program' | 'lower_third_only' | 'full_screen_only';

export interface NdiOutputFeed {
  id: string;
  name: string;
  enabled: boolean;
  fps: number;
  width: number;
  height: number;
  contentFilter: NdiContentFilter;
  renderMode: NdiRenderMode;
  transparentBg?: boolean;
}

export interface NdiFeedStatus {
  id: string;
  name: string;
  running: boolean;
  framesSent: number;
  connections: number;
  lastError: string;
  width: number;
  height: number;
  fps: number;
}

export interface NdiStatus {
  ok: boolean;
  available: boolean;
  libraryLoaded: boolean;
  running: boolean;
  source: string;
  instanceActive: boolean;
  framesSent: number;
  width: number;
  height: number;
  connections: number;
  lastError: string;
  feeds?: NdiFeedStatus[];
  activeFeedCount?: number;
}

